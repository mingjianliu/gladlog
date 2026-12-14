"""Pair two offline audit runs by exact view, window and action. Never infer a
clearance from an omitted option. The result concerns replay samples only."""
import argparse
from collections import Counter, defaultdict
from pathlib import Path
import json


def load(path):
    return json.loads(Path(path).read_bytes())


def keyed(items, key):
    result = {}
    for item in items:
        k = key(item)
        if k in result:
            raise ValueError(f"Duplicate identity {k}")
        result[k] = item
    return result


def timer(option):
    return next((row for row in option["constraints"] if row["key"] == "cooldown"), {})


def missing(option):
    cd = timer(option)
    return (option["status"] == "unknown" and cd.get("state") == "unknown"
            and cd.get("required", True))


def window_key(w):
    return tuple(w[k] for k in ("anchorMs", "fromMs", "toMs", "cause", "targetId"))


def action_key(o):
    return tuple(o[k] for k in ("actorId", "targetId", "spellId", "kind"))


def pair_window(before, after, totals, examples, view):
    old = keyed(before["options"], action_key)
    new = keyed(after["options"], action_key)
    totals["inventory"].update({"paired": len(old.keys() & new.keys()),
                                "added": len(new.keys() - old.keys()),
                                "missing": len(old.keys() - new.keys())})
    for label, side in [("before", old), ("after", new)]:
        for o in side.values():
            totals[label][o["status"]] += 1
            if missing(o):
                totals[label]["cooldownUnknown"] += 1
    for key in old.keys() - new.keys():
        if missing(old[key]):
            totals["inventory"]["missingUnknown"] += 1
    for key in new.keys() - old.keys():
        if missing(new[key]):
            totals["inventory"]["addedUnknown"] += 1
    for key, current in new.items():
        cd = timer(current)
        code = cd.get("code", "other")
        if missing(current):
            totals["remaining"][code] += 1
        previous = old.get(key)
        if not previous:
            continue
        transition = previous["status"] + " -> " + current["status"]
        totals["transitions"][transition] += 1
        if previous["firstObservedMs"] != current["firstObservedMs"]:
            totals["actualChanges"][current["label"]] += 1
        if not missing(previous):
            if missing(current):
                totals["inventory"]["newlyUnknown"] += 1
            continue
        if missing(current):
            totals["inventory"]["stillUnknown"] += 1
            continue
        state = current["status"]
        totals["oldUnknownNow"][state] += 1
        totals["reasonToStatus"][code + " -> " + state] += 1
        totals["oldReason"][timer(previous)["reason"]] += 1
        totals["changedSpells"][current["label"]] += 1
        if cd.get("state") == "unknown":
            totals["inventory"]["stillMissingAtRepresentative"] += 1
        if current["snapshotMs"] != previous["snapshotMs"]:
            totals["inventory"]["changedRepresentative"] += 1
        if state == "conditional":
            if any(c["state"] == "restricted" or
                   (c.get("required", True) and c["state"] == "unknown")
                   for c in current["constraints"]):
                raise ValueError(f"Unsupported conditional action at {view} {key}")
        brief = (code, state)
        if brief not in examples:
            examples[brief] = dict(view=view, anchor=after["anchorMs"],
                                   skill=current["label"], actor=current["actorId"],
                                   beforeMs=previous["snapshotMs"], afterMs=current["snapshotMs"],
                                   beforeReason=timer(previous)["reason"], after=cd, status=state)


def count_checks(alternatives, counts):
    checks = alternatives.get("pressChecks")
    if checks is None:
        counts["controlViews"]["absent"] += 1
        return
    states = checks["counts"]
    if any(type(v) is not int or v < 0 for v in states.values()):
        raise ValueError("Invalid control count")
    expected = Counter({k: v for k, v in states.items() if k.endswith("/restricted")})
    conflicts = checks["conflicts"]
    if Counter(c["code"] + "/restricted" for c in conflicts) != expected:
        raise ValueError("Incomplete negative controls")
    counts["controlViews"]["present"] += 1
    counts["pressChecks"].update(states)
    for c in conflicts:
        counts["pressConflicts"][(c["code"] + "/" + c["spell"] + "/" +
                                  c.get("context", "unclassified"))] += 1


def compare(before, after):
    a, b = [keyed(run["views"], lambda v: v["identity"]) for run in (before, after)]
    if not a or a.keys() != b.keys():
        raise ValueError("Unpaired views")
    totals = defaultdict(Counter)
    examples = {}
    split = defaultdict(lambda: defaultdict(Counter))
    for key in a:
        left, right = load(a[key]["path"]), load(b[key]["path"])
        if any(left[k] != right[k] for k in ("key", "identity", "archive", "owner", "start")) or left["identity"] != key:
            raise ValueError(f"Unmatched source {key}")
        totals["views"]["paired"] += 1
        if left["digest"] != right["digest"]:
            totals["views"]["productDifferences"] += 1
        x, y = [keyed(v["alternatives"]["windows"], window_key) for v in (left, right)]
        if x.keys() != y.keys():
            raise ValueError(f"Unpaired windows {key}")
        scope = "personal" if "WoWCombatLog" in left["key"] else "public"
        local = defaultdict(Counter)
        count_checks(right["alternatives"], local)
        for wk in x:
            pair_window(x[wk], y[wk], local, examples, left["key"])
        for k, counts in local.items():
            totals[k].update(counts)
            if k in ("before", "after", "oldUnknownNow", "pressChecks", "pressConflicts"):
                split[scope][k].update(counts)
    return dict(totals, samples=list(examples.values()), splits=split,
                baseline=before["run"], run=after["run"])


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("before")
    cli.add_argument("after")
    cli.add_argument("output")
    args = cli.parse_args()
    report = compare(load(args.before), load(args.after))
    Path(args.output).write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n")
