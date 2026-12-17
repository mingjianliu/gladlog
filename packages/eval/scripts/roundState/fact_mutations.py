"""Exercise the comparator with altered model readings on captured witnesses."""
import argparse
import copy
import json
from collections import Counter
from pathlib import Path

from fact_gate import LANES, compare_round, load, state


def alter(lane, actual):
    if lane == "cooldown":
        return "blocked"
    if lane in ("control", "defense"):
        return "false" if actual == "true" else "true"
    fields = actual.split("|")
    if lane == "damage":
        # Keep skill, destination, timestamp and damage amount intact.
        fields[0] = "different-source"
    else:
        fields[2] = "0" if float(fields[2]) > 0 else "1"
    return "|".join(fields)


def probe(path):
    original = load(path)
    changed = copy.deepcopy(original)
    plan = {}
    for row in changed["facts"]:
        lane, key, expected, actual = row
        if lane in plan or state((expected, actual)) != "match":
            continue
        row[3] = alter(lane, actual)
        plan[lane] = key
    totals = {lane: Counter() for lane in LANES}
    changes = []
    compare_round(original, changed, totals, changes)
    caught = {(x["lane"], x["key"]) for x in changes if x["kind"] == "new_conflict"}
    if caught != set(plan.items()):
        raise ValueError(f"Mutation set did not match the new conflicts at {path.stem}")
    return list(plan)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("rounds", type=int)
    args = parser.parse_args()
    files = sorted(args.directory.glob("*.gz"))
    if len(files) != args.rounds:
        raise ValueError("Wrong round count")
    counts = Counter(lane for path in files for lane in probe(path))
    if set(counts) != set(LANES):
        raise ValueError("Missing test lane")
    print(json.dumps({"rounds": len(files), "injected_and_caught": counts}))
