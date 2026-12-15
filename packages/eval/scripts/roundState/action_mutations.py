"""Seed per-witness damage into conditional actions, without touching cached files."""
import argparse
from collections import Counter
from copy import deepcopy
import json
from pathlib import Path

from action_gate import load, require, validate
from foundation_inventory import checked_views


def exercise(row, window):
    validate(row, window)
    tests = {
        "missing-spell": lambda o: o.update(spellId=None),
        "unknown-status": lambda o: o.update(status="invalid"),
        "wrong-source": lambda o: o["evidence"].update(source="raw-press"),
        "detached-refs": lambda o: o["evidence"].update(refs=["unrelated"]),
        "life-optional": lambda o: next(g for g in o["constraints"] if g["key"] == "life").update(
            state="unknown", required=False),
        "evidence-deleted": lambda o: o["constraints"][0].update(refs=[]),
        "duplicate-input": lambda o: o["constraints"].append(o["constraints"][0]),
        "outside-window": lambda o: o.update(firstEvidenceMs=window["toMs"]),
        "wrong-actor": lambda o: o.update(actorId="injected-actor"),
        "wrong-target": lambda o: o.update(targetId="injected-recipient"),
        "wrong-ability": lambda o: o.update(spellId="injected-spell"),
        "unknown-input": lambda o: o["constraints"][0].update(state="unknown", required=True),
        "blocked-input": lambda o: o["constraints"][0].update(state="restricted"),
    }
    detected = Counter()
    for name, mutate in tests.items():
        damaged = deepcopy(row)
        mutate(damaged)
        try:
            validate(damaged, window)
        except ValueError:
            detected[name] += 1
        else:
            raise ValueError("Undetected " + name)
    return detected


def run(root, expected):
    manifest = load(root / "latest.json")
    require(len(manifest["views"]) == expected and expected > 0, "Incomplete manifest")
    caught = Counter()
    windows = sampled = 0
    for view in checked_views(root, manifest):
        for window in view["alternatives"]["windows"]:
            windows += 1
            # Exactly one positive per eligible window. Verify intact readings first.
            first = next((o for o in window["options"] if o["status"] == "conditional"), None)
            if first:
                sampled += 1
                caught.update(exercise(first, window))
    require(windows == manifest["stats"]["windows"] and sampled > 0
            and sampled == manifest["stats"]["conditionalWindows"], "Incomplete mutation coverage")
    return dict(run=manifest["run"], views=expected, windows=windows, sampled=sampled, caught=caught)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("root", type=Path)
    cli.add_argument("expected", type=int)
    args = cli.parse_args()
    print(json.dumps(run(args.root, args.expected)))
