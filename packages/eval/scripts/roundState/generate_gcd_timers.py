"""Generate per-button GCD metadata from a supplied official SpellCooldowns CSV."""

import argparse
import csv
import json
import re
from pathlib import Path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("build", help="DB2 build, e.g. 12.1.7.71319")
    parser.add_argument("cooldowns_csv", type=Path)
    args = parser.parse_args()

    here = Path(__file__).resolve().parent
    catalogue = (here / "../../../analysis/src/data/offGcdGenerated.ts").read_text()
    on_gcd = catalogue.split("export const ON_GCD_SPELL_IDS", 1)[1]
    observed = set(map(int, re.findall(r'"(\d+)"', on_gcd)))
    durations = {}
    with args.cooldowns_csv.open(newline="", encoding="utf-8-sig") as csv_file:
        for row in csv.DictReader(csv_file):
            if row["DifficultyID"] != "0" or not row["SpellID"]:
                continue
            spell = int(row["SpellID"])
            if spell in observed:
                durations.setdefault(spell, int(row["StartRecoveryTime"]))
    by_duration = {}
    for spell, duration in sorted(durations.items()):
        if duration > 0:
            by_duration.setdefault(duration, []).append(str(spell))
    missing = observed - set(durations)
    if missing:
        parser.exit(message=f"{len(missing)} catalogue spells have no matching DB2 row\n")
    content = {
        "build": args.build,
        "source": "SpellCooldowns.StartRecoveryTime (DifficultyID=0, first row per observed spell)",
        "byDurationMs": dict(sorted(by_duration.items())),
    }
    (here / "actionGcdTimers.json").write_text(
        json.dumps(content, separators=(",", ":")) + "\n", encoding="utf-8"
    )


if __name__ == "__main__":
    main()
