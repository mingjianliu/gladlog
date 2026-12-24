"""Export default-difficulty DB2 button edges for offline observation, never cooldown equivalence."""
import argparse
import csv
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def generate(cache):
    build = json.loads((ROOT / "../../../analysis/src/actionWindows/baseTimers.json").read_text())["build"]
    def rows(table):
        with (cache / f"{table}-{build}.csv").open() as source:
            yield from csv.DictReader(source)

    edges = set()
    with (cache / f"SpellEffect-{build}.csv").open() as f:
        for row in csv.DictReader(f):
            if row["EffectAura"] != "332" or row["DifficultyID"] != "0":
                continue
            variant = float(row["EffectBasePointsF"])
            if variant <= 0:
                continue
            if not variant.is_integer():
                raise ValueError(row["ID"])
            edges.add((int(row["SpellID"]), int(row["EffectMiscValue_0"]), int(variant)))
    if not edges:
        raise ValueError("No override edges")
    # Zero means no explicit base ID. Do not guess the class-mask target.
    lines = [json.dumps([str(a), str(b) if b > 0 else None, str(v)]) for a, b, v in sorted(edges)]
    # Separate raw category evidence from the narrower dated timer aliases.
    ids = {str(i) for edge in edges for i in edge[1:] if i > 0}
    def defaults(table):
        by_id = {}
        for r in rows(table):
            if r["DifficultyID"] == "0" and r["SpellID"] in ids:
                by_id.setdefault(r["SpellID"], r)
        return by_id

    cats = defaults("SpellCategories")
    timers = defaults("SpellCooldowns")
    charged = {r["ID"] for r in rows("SpellCategory")
               if int(r["MaxCharges"]) >= 1 and int(r["ChargeRecoveryTime"]) > 0}
    replacements = {(r["OverridesSpellID"], r["SpellID"])
                    for table in ("TraitDefinition", "PvpTalent") for r in rows(table)}
    hints = {}
    for base, variant in sorted({(b, v) for _, b, v in edges if b > 0 and b != v}):
        b, v = str(base), str(variant)
        pair = {}
        if (b, v) in replacements:
            pair["talentPair"] = True
        if b in cats and v in cats:
            cat, charge = cats[b]["Category"], cats[b]["ChargeCategory"]
            if (int(cat) > 0 and cat == cats[v]["Category"] and
                    all(i in timers and int(timers[i]["CategoryRecoveryTime"]) > 0 for i in (b, v))):
                pair["category"] = cat
            if charge in charged and charge == cats[v]["ChargeCategory"]:
                pair["charge"] = charge
        if pair:
            hints[f"{b}/{v}"] = pair
    entries = [json.dumps(k) + ": " + json.dumps(v) for k, v in hints.items()]
    (ROOT / "../../../analysis/src/actionWindows/actionOverrides.json").write_text(
        '{"build": "' + build + '", "edges": [\n  ' + ',\n  '.join(lines) +
        '\n], "pairs": {\n  ' + ',\n  '.join(entries) + '\n}}\n')


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("cache", type=Path)
    generate(parser.parse_args().cache)
