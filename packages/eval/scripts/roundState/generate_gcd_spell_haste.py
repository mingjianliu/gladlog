"""DB2 normal spell flags for evidence-backed single-ally GCD timings."""

import argparse
import csv
import json
from pathlib import Path

# SimulationCraft Midnight, engine/dbc/data_enums.hh SX_RANGED_ABILITY
# and SX_ABILITY, engine/action/action.cpp default haste. Intersect with
# TrinityCore Spell::TriggerGlobalCooldown (exclude melee/ranged) and
# exclude passive rows. Runtime also requires observed player timing.
NOT_SPELL = (1 << 1) | (1 << 4) | (1 << 6)


def collect(cache, build, table, spells, fields):
    rows = {}
    with (cache / f"{table}-{build}.csv").open(encoding="utf-8-sig") as stream:
        for row in csv.DictReader(stream):
            sid = row["SpellID"]
            if sid not in spells or row["DifficultyID"] != "0":
                continue
            values = [int(row[field]) for field in fields]
            if rows.setdefault(sid, values) != values:
                raise ValueError(f"Ambiguous {table} for {sid}")
    if rows.keys() != spells:
        raise ValueError(f"Incomplete {table} coverage")
    return rows


def generate(root, cache):
    clocks = json.loads((root / "actionGcdTimers.json").read_bytes())
    ally = json.loads((root.parents[2] / "analysis/src/data/spellAllyTargetKindGenerated.json").read_bytes())
    build = clocks["build"]
    if ally["build"] != build:
        raise ValueError("Mismatched spell targeting and GCD data")
    ids = {sid for sid in clocks["byDurationMs"]["1500"] if ally["spells"].get(sid) == "unit"}
    cats = collect(cache, build, "SpellCategories", ids, ["StartRecoveryCategory", "DefenseType"])
    flags = collect(cache, build, "SpellMisc", ids, ["Attributes_0"])
    return {
        "build": build,
        "source": "Single ally, 1500ms, Global 133, DefenseType 0/1, SpellMisc.Attributes_0 bits 1/4/6 clear",
        "ids": [
            sid for sid in sorted(ids, key=int)
            if cats[sid][0] == 133 and cats[sid][1] in (0, 1) and not flags[sid][0] & NOT_SPELL
        ],
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("cache", type=Path)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    directory = Path(__file__).resolve().parent
    data = json.dumps(generate(directory, args.cache), indent=2) + "\n"
    path = directory / "actionGcdSpellHaste.json"
    if args.check:
        if data != path.read_text():
            raise SystemExit(f"Stale {path.name}")
    else:
        path.write_text(data)
