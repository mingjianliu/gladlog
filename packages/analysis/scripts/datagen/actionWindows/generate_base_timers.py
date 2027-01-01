"""Offline replay only. Keep the exact provenance of DB2 GCD-only rows."""
import argparse
import csv
import json
from pathlib import Path
from staging import output

ROOT = Path(__file__).resolve().parent
DATA = Path(__file__).resolve().parents[3] / "src/data"


def unique(rows):
    by_id = {}
    for row in rows:
        key = row["SpellID"]
        by_id[key] = None if key in by_id else row
    return by_id


def gcd_only(timers, categories, observed):
    timers, categories = unique(timers), unique(categories)
    result = []
    for spell in sorted(observed):
        timer, cat = timers.get(str(spell)), categories.get(str(spell))
        if not timer or not cat:
            continue
        if not all(timer[k] == "0" for k in
                   ("RecoveryTime", "CategoryRecoveryTime", "DifficultyID", "AuraSpellID")):
            continue
        if not all(cat[k] == "0" for k in ("ChargeCategory", "Category", "DifficultyID")):
            continue
        if int(timer["StartRecoveryTime"]) > 0 and int(cat["StartRecoveryCategory"]) > 0:
            result.append(str(spell))
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("cache", type=Path)
    args = parser.parse_args()
    build = json.loads((DATA / "conditionalCooldownsGenerated.json").read_text())["_meta"]["build"]
    observed = json.loads((DATA / "observedCastSpellIdsGenerated.json").read_text())["ids"]
    with (args.cache / f"SpellCooldowns-{build}.csv").open() as timers, (
            args.cache / f"SpellCategories-{build}.csv").open() as categories:
        ids = gcd_only(csv.DictReader(timers), csv.DictReader(categories), observed)
    if not ids:
        raise ValueError("No matching rows")
    (output / "baseTimers.json").write_text(json.dumps(dict(build=build, ids=ids), indent=2)+"\n")


if __name__ == "__main__":
    main()
