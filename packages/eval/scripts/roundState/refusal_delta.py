"""Pair rejection evidence on fixed action identities. A proximity lead is not a verdict."""
import argparse
from collections import Counter
from io import StringIO
import json
from pathlib import Path

from action_gate import require
from compare_action_cooldowns import load
from foundation_inventory import bracket, inventory


def record(row, case):
    return (row["status"], row.get("firstEvidenceMs"),
            [(h["offsetMs"], h["reason"]) for h in case["hits"]] if case else [])


def signals(read):
    _, _, hits = read
    return {
        "near": sorted({r for _, r in hits}),
        "exact": sorted({r for d, r in hits if d == 0}),
        "bracket": bracket([dict(offsetMs=d, reason=r) for d, r in hits]),
    }


def compare_row(left, right, radius):
    if left[0] == right[0] == "conditional":
        # Same underlying log, actor, button and window. Shared portions
        # of the two searches must reproduce all rows, including repeats.
        def common(one, other):
            return Counter((one[1] + d, reason) for d, reason in one[2]
                           if abs(one[1] + d - other[1]) <= radius)
        require(common(left, right) == common(right, left), "Shared refusal rows differ")
    a, b = signals(left), signals(right)
    return {k: {"added": sorted(set(b[k]) - set(a[k])),
                "removed": sorted(set(a[k]) - set(b[k]))} for k in a if a[k] != b[k]}


def compare(roots, reports, expected):
    left, right = reports
    radius = left["radius"]
    require(type(radius) is int and radius >= 0 and radius == right["radius"], "Unequal radii")
    rows = {}
    counts = Counter()
    changes = []

    def before(key, archive, row, case):
        rows[key] = (archive, record(row, case))

    def after(key, archive, row, case):
        require(key in rows, "Unpaired action")
        digest, old = rows.pop(key)
        require(archive == digest, "Archive drift")
        new = record(row, case)
        counts["paired"] += 1
        if not (old[2] or new[2]):
            return
        diff = compare_row(old, new, radius)
        for label, read in (("before", old), ("after", new)):
            for level, reasons in signals(read).items():
                counts[label + "-" + level] += bool(reasons)
        if diff:
            counts["moved" if old[0] == new[0] else "reclassified"] += 1
            for level, delta in diff.items():
                for change, reasons in delta.items():
                    counts[change + "-" + level] += bool(reasons)
            changes.append(dict(identity=key[0], window=key[1], action=key[2],
                                before=old, after=new, changes=diff))

    metadata = [inventory(root, expected, report, [], StringIO(), collect=collect)
                for root, report, collect in zip(roots, reports, (before, after), strict=True)]
    require(counts["paired"] and not rows and metadata[0]["snapshots"] == metadata[1]["snapshots"],
            "Unpaired options or snapshot policy")
    return dict(runs=[m["run"] for m in metadata], radius=radius,
                passed=not (counts["added-exact"] or counts["added-bracket"]),
                counts=counts, changes=changes)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("roots", type=Path, nargs=2)
    parser.add_argument("reports", type=Path, nargs=2)
    parser.add_argument("out", type=Path)
    parser.add_argument("--expect", type=int, required=True)
    args = parser.parse_args()
    result = compare(args.roots, list(map(load, args.reports)), args.expect)
    with args.out.open("x") as out:
        json.dump(result, out, ensure_ascii=False, indent=2)
    print(result["counts"])
    if not result["passed"]:
        raise SystemExit("Review new exact or bracketed refusal leads")
