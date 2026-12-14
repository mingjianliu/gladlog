"""Summarize paired rendering arms, preserving distinct view and fact counts."""
import json
import sys
from collections import Counter
from pathlib import Path


def compare(root):
    manifest = json.loads((root / "manifest.json").read_text())
    out = root / "components"
    data = []
    for i, row in enumerate(manifest, 1):
        record = json.loads((out / "arms" / f"{i}.json").read_text())
        if record.get("readerDrift"):
            raise ValueError(f"Read-only queries changed context at view {i}")
        if record["id"] != i or record["baselineDrift"] or record["trialDrift"]:
            raise ValueError(f"Frozen context mismatch at view {i}")
        data.append((record["start"], row[4], record["arms"]))
    report = {}
    for name in ["normal", "defense", "cooldown", "control", "both"]:
        changed, hits, added, removed = set(), set(), set(), set()
        size = files = 0
        for start, owner, arms in data:
            base, arm = arms["normal"], arms[name]
            if arm["changed"]:
                files += 1
                changed.add((start, owner))
            size += arm["bytes"] - base["bytes"]
            hits.update((start, key) for key in arm["hits"])
            added.update((start, owner, key) for key in set(arm["hits"]) - set(base["hits"]))
            removed.update((start, owner, key) for key in set(base["hits"]) - set(arm["hits"]))
        if name == "normal":
            reference = hits
        report[name] = dict(files=len(data), changedFiles=files, changedViews=len(changed),
                            byteDelta=size, total=len(hits),
                            rules=Counter(key.split("|")[0] for _, key in hits),
                            added=len(hits-reference), removed=len(reference-hits),
                            addedAcrossViews=len(added), removedAcrossViews=len(removed))
    return report


if __name__ == "__main__":
    run = Path(sys.argv[1])
    result = json.dumps(compare(run), indent=2)
    (run / "components" / "arms.json").write_text(result)
    print(result)
