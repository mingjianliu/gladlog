"""Classify paired alternatives that became cooldown-unknown, without inferring
individual readiness from a changed result or the saved representative instant."""
import argparse
from collections import Counter
import json
from pathlib import Path

from compare_action_cooldowns import action_key, keyed, load, missing, timer, window_key

# Small enough to find same-tick sibling witnesses, without claiming causation.
NEARBY_MS = 5


def constraint(option, key):
    return next((c for c in option["constraints"] if c["key"] == key), {})


def raw_lines(reading):
    return {
        int(ref[1:]) for ref in reading.get("refs", ())
        if ref.startswith("L") and ref[1:].isdigit()
    }


def observed_press(option, actual):
    t = option.get("firstObservedMs")
    if t is None:
        return []
    return [
        press for press in actual
        if press["atMs"] == t
        and press["actorId"] == option["actorId"]
        and press["spellId"] == option["spellId"]
        and (
            press["selectedTargetId"] == option["targetId"]
            or ("areaReceipt" in option and option["areaReceipt"]["pressLine"] == press.get("line"))
            or (
                press["selectedTargetId"] is None
                and option["actorId"] == option["targetId"]
                and (option["kind"] != "heal" or
                     ("implicitSelfLine" in option and press.get("line") == option["implicitSelfLine"]))
            )
        )
    ]


def nearby_replacements(previous_actual, after_actual, *, same_target=True):
    """Return different spells by the same actor with two explicit targets.

    Compare equal selections by default. The other-recipient search provides
    a diagnostic lead and does not serve as a match.
    A nearby action is an observational relationship, not enough to certify
    that an ability is a companion or that a cooldown was available.
    """
    return [
        after for after in after_actual
        if any(
            after["spellId"] != before["spellId"]
            and after["actorId"] == before["actorId"]
            and after["selectedTargetId"] is not None
            and before["selectedTargetId"] is not None
            and (after["selectedTargetId"] == before["selectedTargetId"]) == same_target
            and abs(after["atMs"] - before["atMs"]) <= NEARBY_MS
            for before in previous_actual
        )
    ]


def timer_state(option):
    return timer(option).get("state", "absent") if option is not None else None


def classify(previous, current, before_actual, after_actual):
    if not missing(current) or (previous is not None and missing(previous)):
        return None
    if previous is None:
        return "added-option", [], []

    if previous["status"] == "observed":
        before_presses = observed_press(previous, before_actual)
        rebound = nearby_replacements(before_presses, after_actual)
        return (
            "nearby-different-spell" if rebound else "prior-observation-unpaired",
            before_presses,
            rebound,
        )

    before_gcd = constraint(previous, "gcd")
    after_gcd = constraint(current, "gcd")
    old_timer = timer_state(previous)
    if (
        previous["status"] == "blocked"
        and before_gcd.get("state") == "restricted"
        and after_gcd.get("state") != "restricted"
    ):
        prior_gcd_lines = raw_lines(before_gcd)
        gcd_witnesses = [
            press for press in before_actual
            if press.get("line") in prior_gcd_lines
            and press["actorId"] == previous["actorId"]
        ]
        category = (
            "gcd-and-timer-changed"
            if old_timer in ("supported", "restricted")
            else "gcd-restriction-removed"
        )
        return category, gcd_witnesses, nearby_replacements(gcd_witnesses, after_actual)

    if old_timer == "unknown":
        return "existing-timer-unknown-exposed", [], []
    if current["snapshotMs"] != previous["snapshotMs"]:
        return "changed-snapshot-and-timer", [], []
    return "same-snapshot-timer-changed", [], []


def audit_window(before, after):
    if window_key(before) != window_key(after):
        raise ValueError("Unpaired windows")
    old = keyed(before["options"], action_key)
    new = keyed(after["options"], action_key)
    before_actual = before["actual"]
    after_actual = after["actual"]
    for key, current in new.items():
        previous = old.get(key)
        reason = classify(previous, current, before_actual, after_actual)
        if reason is None:
            continue
        category, witnesses, rebound = reason
        yield {
            "window": window_key(after),
            "action": key,
            "label": current["label"],
            "category": category,
            "priorStatus": previous["status"] if previous else None,
            "priorTimerState": timer_state(previous),
            "beforeSnapshot": previous["snapshotMs"] if previous else None,
            "afterSnapshot": current["snapshotMs"],
            "beforeObserved": previous.get("firstObservedMs") if previous else None,
            "beforeCooldown": timer(previous) if previous else None,
            "afterCooldown": timer(current),
            "beforeGcd": constraint(previous, "gcd") if previous else None,
            "afterGcd": constraint(current, "gcd"),
            "beforeBlocks": previous["blockingCounts"] if previous else None,
            "afterBlocks": current["blockingCounts"],
            "beforeWitnesses": witnesses,
            "afterNearbyDifferentSpell": rebound,
            "afterNearbyOtherRecipient": nearby_replacements(
                witnesses, after_actual, same_target=False
            ),
        }


def audit_runs(before, after):
    a, b = [keyed(run["views"], lambda v: v["identity"]) for run in (before, after)]
    if not a or a.keys() != b.keys():
        raise ValueError("Unpaired views")
    details = []
    counts = Counter()
    for identity, left_view in a.items():
        right_view = b[identity]
        left, right = load(left_view["path"]), load(right_view["path"])
        if left["identity"] != identity or any(
            left[k] != right[k] for k in ("key", "identity", "archive", "owner", "start", "round")
        ):
            raise ValueError(f"Unmatched source {identity}")
        x, y = [keyed(view["alternatives"]["windows"], window_key) for view in (left, right)]
        if x.keys() != y.keys():
            raise ValueError(f"Unpaired windows {identity}")
        counts["views"] += 1
        counts["windows"] += len(x)
        for window_id in x:
            for detail in audit_window(x[window_id], y[window_id]):
                details.append({
                    **detail,
                    "identity": identity,
                    "key": left["key"],
                    "archive": left["archive"],
                    "round": left["round"],
                    "start": left["start"],
                    "beforePath": left_view["path"],
                    "afterPath": right_view["path"],
                })
    matched = [d for d in details if d["priorStatus"] is not None]
    counts.update(pairedNewUnknown=len(matched), addedUnknown=len(details) - len(matched))
    return {
        "baseline": before["run"],
        "run": after["run"],
        "counts": counts,
        "category": Counter(d["category"] for d in matched),
        "priorStatus": Counter(d["priorStatus"] for d in matched),
        "priorTimer": Counter(d["priorTimerState"] for d in matched),
        "skill": Counter(d["label"] for d in matched),
        "newReading": Counter(d["afterCooldown"].get("code", "other") for d in matched),
        "unchangedSnapshot": sum(d["beforeSnapshot"] == d["afterSnapshot"] for d in matched),
        "details": details,
    }


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("before", type=Path)
    cli.add_argument("after", type=Path)
    cli.add_argument("output", type=Path)
    args = cli.parse_args()
    report = audit_runs(load(args.before), load(args.after))
    args.output.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n")
    print(json.dumps({k: v for k, v in report.items() if k != "details"}, ensure_ascii=False))


if __name__ == "__main__":
    main()
