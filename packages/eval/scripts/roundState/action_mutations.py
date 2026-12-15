"""Seed per-witness damage into conditional actions, without touching cached files."""
import argparse
from collections import Counter
from copy import deepcopy
from hashlib import sha256
import json
from pathlib import Path

from action_gate import keyed, load, require, validate


def exercise(row, window):
    validate(row, window)
    tests = {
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
    views = keyed(manifest["views"], lambda v: v["identity"])
    require(len(views) == expected and expected > 0, "Incomplete manifest")
    archives = keyed(manifest["sources"], lambda s: s["hash"])
    caught = Counter()
    windows = sampled = 0
    for digest, source in archives.items():
        folder = root / "cache" / source["id"]
        stamp = load(folder / "complete.json")
        require(stamp["id"] == source["id"] and stamp["hash"] == digest and stamp["views"], "Bad stamp")
        for item in stamp["views"]:
            identity = item["identity"]
            require(identity in views and item["name"] == identity + ".json", "Duplicate or foreign view")
            entry = views.pop(identity)
            data = (folder / item["name"]).read_bytes()
            require(sha256(data).hexdigest() == item["checksum"], "Bad view checksum")
            view = json.loads(data)
            require(view["identity"] == identity and view["archive"] == digest
                    and view["key"] == item["key"] == entry["key"], "Wrong view")
            for window in view["alternatives"]["windows"]:
                windows += 1
                # Exactly one positive per eligible window. Verify intact readings first.
                first = next((o for o in window["options"] if o["status"] == "conditional"), None)
                if first:
                    sampled += 1
                    caught.update(exercise(first, window))
    require(not views and windows == manifest["stats"]["windows"] and sampled > 0
            and sampled == manifest["stats"]["conditionalWindows"], "Incomplete mutation coverage")
    return dict(run=manifest["run"], views=expected, windows=windows, sampled=sampled, caught=caught)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("root", type=Path)
    cli.add_argument("expected", type=int)
    args = cli.parse_args()
    print(json.dumps(run(args.root, args.expected)))
