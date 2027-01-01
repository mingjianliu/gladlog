"""Extract base power shapes. Never interpret a missing spell as a free cast."""
from collections import Counter
import csv
import json
from pathlib import Path
from staging import output
import sys

ROOT = Path(__file__).resolve().parent
DATA = Path(__file__).resolve().parents[3] / "src/data"


def classify(observed, buttons, rows):
    powers = {}
    for row in rows:
        powers.setdefault(row["SpellID"], []).append(row)
    shapes = {"noRow": [], "manaOnly": [], "multiple": []}
    for spell in sorted(observed, key=int):
        costs = powers.get(spell, [])
        if not costs:
            if spell in buttons:
                shapes["noRow"].append(spell)
            continue
        types = {r["PowerType"] for r in costs}
        if len(types) > 1:
            shapes["multiple"].append(spell)
        elif types == {"0"} and all(
            all(float(r[k]) == 0 for k in (
                "ManaCostPerLevel", "ManaPerSecond", "PowerDisplayID", "AltPowerBarID",
                "PowerCostMaxPct", "OptionalCostPct", "PowerPctPerSecond", "OptionalCost"))
            and (float(r["PowerCostPct"]) > 0) != (int(r["ManaCost"]) > 0)
            for r in costs
        ):
            shapes["manaOnly"].append(spell)
    return shapes


def read_census(directory, no_row):
    files = Counter()
    conflicts = set()
    drops = []
    archives = set()
    for path in directory.rglob("*"):
        if not path.is_file():
            continue
        if len(path.name) != 64 or path.name in archives:
            raise ValueError("Missing or repeated archive hash")
        archives.add(path.name)
        seen = set()
        census = json.loads(path.read_text())
        if census["observationMs"] != 1500:
            raise ValueError("Recalibrate the observation horizon")
        drops.append(census["maxDrop"])
        drops.extend(value for spell, value in census["startDrops"].items() if spell in no_row)
        for key, count in census["counts"].items():
            spell, raw = key.split("/")
            if count <= 0:
                raise ValueError("Invalid census")
            seen.add(spell)
            pairs = [] if raw == "absent" else json.loads(raw)
            if not pairs or any(cost != 0 for _, cost in pairs):
                conflicts.add(spell)
        files.update(seen)
    return archives, files, conflicts, drops


if __name__ == "__main__":
    build = json.loads((DATA / "conditionalCooldownsGenerated.json").read_text())["_meta"]["build"]
    observed = set(map(str, json.loads((DATA / "observedCastSpellIdsGenerated.json").read_text())["ids"]))

    def table(name):
        with (Path(sys.argv[1]) / f"{name}-{build}.csv").open(encoding="utf-8-sig") as f:
            return list(csv.DictReader(f))

    costs = table("SpellPower")
    if len(costs) < 1000:
        raise ValueError("Incomplete SpellPower table")
    buttons = {r["SpellID"] for r in table("SpellCooldowns") if r["DifficultyID"] == "0"}
    shapes = classify(observed, buttons, costs)
    # A missing base row needs independent corroboration. Reject even one
    # unpriced or non-zero success. Reserve the extra cohorts for validation.
    main, files, conflicts, drops = read_census(Path(sys.argv[2]), set(shapes["noRow"]))
    reserve, _, rejected, challenges = read_census(Path(sys.argv[3]), set(shapes["noRow"]))
    if main & reserve:
        raise ValueError("Holdout archive in calibration")
    shapes["reserve"] = max(drops)
    shapes["observationMs"] = 1500
    shapes["zeroObserved"] = [s for s in shapes["noRow"] if files[s] >= 2 and s not in conflicts]
    if rejected.intersection(shapes["zeroObserved"]) or max(challenges) > max(drops):
        raise ValueError("Unseen payment or larger drop in holdout")
    print(len(main), len(reserve), len(shapes["zeroObserved"]), max(drops), max(challenges))
    if not all(shapes.values()):
        raise ValueError("Incomplete power shapes")
    (output / "actionPower.json").write_text(json.dumps(dict(build=build, **shapes)) + "\n")
