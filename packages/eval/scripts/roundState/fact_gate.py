"""Compare captured witnesses from the same private logs. No player names in summary."""
import argparse
import gzip
import json
from collections import Counter
from pathlib import Path

LANES = ("cooldown", "defense", "control", "health", "damage")
BAD = {"new_conflict", "lost_reading", "lost_anchor", "witness_changed", "changed_conflict"}


def index(capture):
    facts = {}
    for lane, key, expected, actual in capture["facts"]:
        anchor = lane, key
        if lane not in LANES or not key or anchor in facts:
            raise ValueError(f"Invalid or duplicate {lane} anchor in {capture['start']}")
        if not isinstance(expected, str) or not (actual is None or isinstance(actual, str)):
            raise ValueError("Malformed fact")
        facts[anchor] = (expected, actual)
    return facts


def state(pair):
    expected, actual = pair
    if actual is None:
        return "unknown"
    return "match" if actual == expected else "conflict"


def compare_round(before, after, totals, changes):
    for field in ("hash", "start", "end"):
        if before[field] != after[field]:
            raise ValueError(f"Different {field} at {before['start']}")
    old = index(before)
    new = old if before is after else index(after)
    for lane, key in old.keys() | new.keys():
        a, b = old.get((lane, key)), new.get((lane, key))
        counter = totals[lane]
        if b:
            counter[state(b)] += 1
        if a == b:
            if state(b) != "conflict":
                continue
            kind = "existing_conflict"
        elif b is None:
            kind = "lost_anchor"
        elif a is None:
            kind = "new_conflict" if state(b) == "conflict" else "new_anchor"
        elif a[0] != b[0]:
            kind = "witness_changed"
        elif state(b) == "unknown":
            kind = "lost_reading"
        elif state(b) == "conflict":
            kind = "changed_conflict" if state(a) == "conflict" else "new_conflict"
        elif state(a) == "conflict":
            kind = "corrected"
        else:
            kind = "new_reading"
        counter[kind] += 1
        changes.append(dict(start=after["start"], lane=lane, key=key, kind=kind,
                            before=a, after=b))


def load(path):
    with gzip.open(path, "rt") as f:
        capture = json.load(f)
    if str(capture["start"]) != path.stem or not capture["facts"]:
        raise ValueError(f"Invalid or empty capture {path.name}")
    return capture


def run(groups, inventory=False):
    seen = set()
    totals = {lane: Counter() for lane in LANES}
    changes = []
    for count, base, trial in groups:
        old = {p.name for p in base.glob("*.gz")}
        if count < 1 or len(old) != count or old != {p.name for p in trial.glob("*.gz")}:
            raise ValueError(f"Round count or identity mismatch in {trial}")
        if seen & old:
            raise ValueError("Overlapping rounds")
        seen.update(old)
        if not inventory and base.samefile(trial):
            raise ValueError("Use --inventory for a single capture")
        for name in sorted(old):
            first = load(base / name)
            compare_round(first, first if inventory else load(trial / name), totals, changes)
    if not seen or not all(sum(c[s] for s in ("match", "conflict")) for c in totals.values()):
        raise ValueError("No decidable witnesses for one or more modules")
    changes.sort(key=lambda r: (r["start"], r["lane"], r["key"]))
    return dict(rounds=len(seen), totals=totals, changes=changes,
                regressions=sum(r["kind"] in BAD for r in changes))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--inventory", action="store_true")
    parser.add_argument("--group", nargs="+", action="append", required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    groups = []
    for group in args.group:
        if len(group) != (2 if args.inventory else 3):
            parser.error("Each --group needs count, baseline directory and (unless inventory) candidate directory")
        groups.append((int(group[0]), Path(group[1]), Path(group[-1])))
    report = run(groups, args.inventory)
    args.out.write_text(json.dumps(report, indent=2))
    print(json.dumps({k: v for k, v in report.items() if k != "changes"}))
    raise SystemExit(int(bool(report["regressions"])))
