"""Cross-check unambiguous same-roster casts. Neither recorder is ground truth."""
import argparse
from collections import Counter, defaultdict
from hashlib import sha256
from itertools import combinations
import json
from pathlib import Path
from statistics import median

from action_gate import require
from compare_action_cooldowns import load


def read_rows(root, count):
    report = load(root / "report.json")
    archives = report["archives"]
    require(len(archives) == len(set(archives)) > 0, "Duplicate or empty source list")
    views = {}
    for digest in archives:
        require(len(digest) == 64 and all(c in "0123456789abcdef" for c in digest), "Invalid hash")
        batch = load(root / (digest + ".json"))
        raw = json.dumps(batch["rows"], separators=(",", ":"), ensure_ascii=False).encode()
        require(batch["version"] == report["version"] and batch["hash"] == digest
                and sha256(raw).hexdigest() == batch["checksum"], "Corrupt or stale batch")
        require(batch["rows"], "Empty batch")
        for v in batch["rows"]:
            require(v["identity"] not in views and v["owner"] in v["players"], "Duplicate or missing recorder")
            require(not v["issues"] and v["counts"]["retained"] == len(v["casts"]),
                    "Resolve parser differences before comparing recorders")
            views[v["identity"]] = v
    require(len(views) == report["counts"]["views"] == count, "View count mismatch")
    return views, report["version"]


def in_span(view):
    # A parsed shuffle segment can carry rows outside its own endTime.
    # Preserve them in the raw comparison, but not in recorder alignment.
    return [row for row in view["casts"] if 0 <= row[3] <= view["cut"]]


def by_spell(view):
    groups = defaultdict(list)
    for actor, spell, target, ms, line in view["casts"]:
        groups[actor, spell].append((ms, target, line))
    return groups


def target_status(a, b):
    known = [bool(value and value.strip("0")) for value in (a, b)]
    if not all(known):
        return "one-target-missing" if any(known) else "both-targets-missing"
    return "agree" if a == b else "disagree"


def align(a, b, slack):
    """Median clock shift from equal-count actor/spell sequences, never targets.
    Only compare a target when there is exactly one partner in both directions.
    """
    require(isinstance(slack, int) and slack >= 0, "Invalid tolerance")
    left, right = by_spell(a), by_spell(b)
    samples = [x[0] - y[0] for k in left.keys() & right.keys() if len(left[k]) == len(right[k])
               for x, y in zip(left[k], right[k])]
    if not samples:
        return dict(state="no-clock-anchors")
    offset = median(samples)
    counts = Counter()
    leads = []
    for actor, spell in sorted(left.keys() | right.keys()):
        xs, ys = left[actor, spell], right[actor, spell]
        l, r = defaultdict(list), defaultdict(list)
        for i, x in enumerate(xs):
            for j, y in enumerate(ys):
                if abs(x[0] - y[0] - offset) <= slack:
                    l[i].append(j)
                    r[j].append(i)
        for i, x in enumerate(xs):
            if not l[i]:
                label = "left-only"
            elif len(l[i]) != 1 or len(r[l[i][0]]) != 1:
                label = "left-ambiguous"
            else:
                label = target_status(x[1], ys[l[i][0]][1])
            counts[label] += 1
            if label in {"disagree", "one-target-missing", "left-only"}:
                leads.append([label, actor, spell, x, [ys[j] for j in l[i]]])
        for j, y in enumerate(ys):
            if not r[j]:
                counts["right-only"] += 1
                leads.append(["right-only", actor, spell, None, [y]])
            elif len(r[j]) != 1 or len(l[r[j][0]]) != 1:
                counts["right-ambiguous"] += 1
    matches = sum(counts[k] for k in ("agree", "disagree", "one-target-missing", "both-targets-missing"))
    for side, row in (("left", a), ("right", b)):
        require(matches + counts[side + "-only"] + counts[side + "-ambiguous"] == len(row["casts"]),
                "Lost success")
    return dict(state="aligned", offsetMs=offset, anchors=len(samples), counts=counts, leads=leads)


def compare(inputs, start_ms, slack):
    require(start_ms >= 0 and slack and min(slack) >= 0 and len(set(slack)) == len(slack), "Invalid windows")
    seen = set()
    versions = set()
    roster = defaultdict(list)
    coverage = Counter()
    for root, expected in inputs:
        views, version = read_rows(Path(root), int(expected))
        versions.add(version)
        for identity, v in views.items():
            require(identity not in seen, "Overlapping views")
            seen.add(identity)
            if v["stated"] is None or len(set(v["players"])) != 6 or len(v["players"]) != 6:
                coverage["ineligible"] += 1
                continue
            coverage["eligible"] += 1
            events = in_span(v)
            coverage["outside-span"] += len(v["casts"]) - len(events)
            roster[tuple(sorted(v["players"]))].append((root, dict(v, casts=events)))
    require(len(versions) == 1, "Mixed extraction versions")
    pairs = []
    totals = defaultdict(Counter)
    for rows in roster.values():
        for (root_a, a), (root_b, b) in combinations(rows, 2):
            if abs(a["stated"] - b["stated"]) > start_ms:
                continue
            if a["owner"] == b["owner"]:
                coverage["same-recorder"] += 1
                continue
            coverage["between-groups" if root_a != root_b else "within-group"] += 1
            readings = {t: align(a, b, t) for t in slack}
            for t, result in readings.items():
                totals[t].update(result.get("counts", {"no-clock-anchors": 1}))
            pairs.append(dict(left=a["identity"], right=b["identity"], deltaMs=a["stated"] - b["stated"],
                              readings=readings))
    return dict(version=versions.pop(), startMs=start_ms, coverage=coverage, pairs=pairs, totals=totals)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--group", nargs=2, action="append", required=True)
    cli.add_argument("--start-ms", type=int, default=3000)
    cli.add_argument("--slack", type=int, nargs="+", default=[50, 100, 150, 250, 500])
    cli.add_argument("--out", type=Path, required=True)
    args = cli.parse_args()
    result = compare(args.group, args.start_ms, args.slack)
    with args.out.open("x") as stream:
        json.dump(result, stream, indent=2)
    print(result["coverage"], dict(result["totals"]))
