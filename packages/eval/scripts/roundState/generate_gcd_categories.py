"""Resolve DB2 start recovery categories for the observed GCD timer catalogue."""

import argparse
import csv
import json
from pathlib import Path


def categories(timers, rows):
    spells = {sid for ids in timers["byDurationMs"].values() for sid in ids}
    seen = {}
    for row in rows:
        sid = row["SpellID"]
        if row["DifficultyID"] != "0" or sid not in spells:
            continue
        group = int(row["StartRecoveryCategory"])
        if group <= 0 or seen.setdefault(sid, group) != group:
            raise ValueError(f"Missing or conflicting category for {sid}")
    if seen.keys() != spells:
        raise ValueError("Incomplete coverage of timestamped GCD buttons")
    return {
        "build": timers["build"],
        "source": "SpellCategories.StartRecoveryCategory (DifficultyID=0)",
        "global": 133,  # SpellCategory.Name_lang = Global
        "exceptions": {sid: seen[sid] for sid in sorted(seen, key=int) if seen[sid] != 133},
    }


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("cache", type=Path)
    cli.add_argument("--check", action="store_true")
    args = cli.parse_args()
    root = Path(__file__).parent
    clocks = json.loads((root / "../../../analysis/src/actionWindows/actionGcdTimers.json").read_bytes())
    build = clocks["build"]
    with (args.cache / f"SpellCategory-{build}.csv").open(encoding="utf-8-sig") as stream:
        if not any(r["ID"] == "133" and r["Name_lang"] == "Global" for r in csv.DictReader(stream)):
            raise ValueError("Unverified Global recovery category")
    with (args.cache / f"SpellCategories-{build}.csv").open(encoding="utf-8-sig") as stream:
        content = json.dumps(categories(clocks, csv.DictReader(stream)), indent=2) + "\n"
    path = root / "../../../analysis/src/actionWindows/actionGcdCategories.json"
    if args.check:
        if content != path.read_text():
            raise SystemExit("Stale actionGcdCategories.json")
    else:
        path.write_text(content)
