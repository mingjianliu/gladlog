"""DB2 evidence for ordinary spells and class-specific GCD timings."""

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


def cyclone(cache, build, clocks):
    ids = {"33786"}
    category = collect(cache, build, "SpellCategories", ids, ["StartRecoveryCategory", "DefenseType"])
    flags = collect(cache, build, "SpellMisc", ids, ["Attributes_0", "CastingTimeIndex"])
    if ("33786" not in clocks["byDurationMs"]["1500"] or category["33786"] != [133, 1] or
            flags["33786"][0] & NOT_SPELL or flags["33786"][1] != 90):
        raise ValueError("Unexpected Cyclone clock")
    with (cache / f"SpellEffect-{build}.csv").open(encoding="utf-8-sig") as stream:
        rows = [r for r in csv.DictReader(stream) if r["SpellID"] == "33786" and r["DifficultyID"] == "0"]
    if sorted((int(r["EffectAura"]), r["Effect"], r["ImplicitTarget_0"],
               r["ImplicitTarget_1"], r["EffectChainTargets"]) for r in rows) != [
            (aura, "6", "6", "0", "0") for aura in (12, 39, 118)]:
        raise ValueError("Unexpected Cyclone effects")
    with (cache / f"SpellPower-{build}.csv").open(encoding="utf-8-sig") as stream:
        costs = [r for r in csv.DictReader(stream) if r["SpellID"] == "33786"]
    if (len(costs) != 1 or costs[0]["PowerType"] != "0" or costs[0]["RequiredAuraSpellID"] != "0" or
            not float(costs[0]["PowerCostPct"]) > 0):
        raise ValueError("Unexpected Cyclone cost")
    return {"effect": next(r["ID"] for r in rows if r["EffectAura"] == "12"), "power": costs[0]["ID"]}


def paid_instants(cache, build, clocks):
    ids = {"78674", "197626", "20473", "1256581", "335467", "8122"}
    if not ids.issubset(clocks["byDurationMs"]["1500"]):
        raise ValueError("Unexpected paid spell duration")
    categories = collect(cache, build, "SpellCategories", ids, ["StartRecoveryCategory", "DefenseType"])
    flags = collect(cache, build, "SpellMisc", ids, ["Attributes_0"])
    # Holy Shock has a targeted dummy effect and a separate resource gain.
    # Neither the hit type nor a heal is implied by the press itself.
    effects = collect(cache, build, "SpellEffect", ids - {"20473", "1256581", "335467", "8122"}, [
        "ID", "Effect", "ImplicitTarget_0", "ImplicitTarget_1", "EffectChainTargets"
    ])
    with (cache / f"SpellEffect-{build}.csv").open(encoding="utf-8-sig") as stream:
        special = [row for row in csv.DictReader(stream)
                   if row["SpellID"] in {"20473", "1256581", "335467", "8122"} and row["DifficultyID"] == "0"]
    shock = [r for r in special if r["SpellID"] == "20473"]
    blessing = [r for r in special if r["SpellID"] == "1256581"]
    if sorted((r["Effect"], r["ImplicitTarget_0"], r["ImplicitTarget_1"],
               r["EffectChainTargets"]) for r in blessing) != [
            ("10", "45", "0", "5"), ("3", "0", "0", "0"), ("3", "0", "0", "0")]:
        raise ValueError("Unexpected Merithra's Blessing effects")
    blessing_id = next(r["ID"] for r in blessing if r["Effect"] == "10")
    if sorted((row["Effect"], row["ImplicitTarget_0"], row["ImplicitTarget_1"],
               row["EffectChainTargets"]) for row in shock) != [
            ("3", "25", "0", "0"), ("30", "1", "0", "0")]:
        raise ValueError("Unexpected Holy Shock effects")
    shock_id = next(row["ID"] for row in shock if row["Effect"] == "3")
    # The aura rows are not independent casts or evidence of a hit.
    madness = [r for r in special if r["SpellID"] == "335467"]
    if sorted((r["Effect"], r["EffectAura"], r["ImplicitTarget_0"],
               r["ImplicitTarget_1"], r["EffectChainTargets"]) for r in madness) != [
            ("6", "4", "6", "0", "0"), ("6", "53", "6", "0", "0"), ("9", "0", "6", "0", "0")]:
        raise ValueError("Unexpected Shadow Word: Madness effects")
    madness_id = next(r["ID"] for r in madness if r["Effect"] == "9")
    scream = [r for r in special if r["SpellID"] == "8122"]
    if sorted((r["Effect"], r["EffectAura"], r["ImplicitTarget_0"],
               r["ImplicitTarget_1"], r["EffectChainTargets"]) for r in scream) != [
            ("6", "191", "22", "15", "0"), ("6", "455", "22", "15", "0"), ("6", "7", "22", "15", "0")]:
        raise ValueError("Unexpected Psychic Scream effects")
    scream_id = next(r["ID"] for r in scream if r["EffectAura"] == "7")
    resources = {"78674": 8, "335467": 13}
    payments = {}
    with (cache / f"SpellPower-{build}.csv").open(encoding="utf-8-sig") as stream:
        for row in csv.DictReader(stream):
            sid = row["SpellID"]
            if sid not in ids:
                continue
            if (sid in payments or row["RequiredAuraSpellID"] != "0" or
                    int(row["PowerType"]) != resources.get(sid, 0) or
                    float(row["ManaCost" if sid in resources else "PowerCostPct"]) <= 0):
                raise ValueError(f"Unexpected paid spell cost for {sid}")
            payments[sid] = row["ID"]
    special_ids = {"20473": shock_id, "1256581": blessing_id, "335467": madness_id, "8122": scream_id}
    result = {}
    for sid in sorted(ids, key=int):
        if (categories[sid][0] != 133 or categories[sid][1] not in (0, 1) or
                flags[sid][0] & NOT_SPELL or
                (sid not in special_ids and effects[sid][1:] != [2, 6, 0, 0]) or
                sid not in payments):
            raise ValueError(f"Unexpected paid spell route for {sid}")
        result[sid] = {"effect": special_ids[sid] if sid in special_ids else str(effects[sid][0]), "power": payments[sid]}
    return result


def class_haste(cache, build, clocks, passive, line, class_id, expected_specs, expected_family):
    """Follow the class skill line, independently of specialization passives."""
    def rows(table):
        with (cache / f"{table}-{build}.csv").open(encoding="utf-8-sig") as stream:
            yield from csv.DictReader(stream)

    def unique(table, **fields):
        matches = [r for r in rows(table) if all(r[k] == v for k, v in fields.items())]
        if len(matches) != 1:
            raise ValueError(f"Missing or ambiguous class {class_id} {table} evidence")
        return matches[0]

    ability = unique("SkillLineAbility", Spell=passive, SkillLine=line, AcquireMethod="2",
                     ClassMask="0", MinSkillLineRank="1", SupercedesSpell="0",
                     RaceMasks_0="0", RaceMasks_1="0")
    skill = unique("SkillRaceClassInfo", SkillID=ability["SkillLine"], ClassMask=str(1 << (class_id - 1)),
                   Availability="1", MinLevel="0", RaceMasks_0="-1", RaceMasks_1="-1")
    unique("SkillLine", ID=ability["SkillLine"], CategoryID="7", ParentSkillLineID="0")
    specs = sorted(r["ID"] for r in rows("ChrSpecialization")
                   if int(r["ClassID"]) == class_id and r["ID"] in expected_specs)
    flags = collect(cache, build, "SpellMisc", {passive}, ["Attributes_0"])
    if specs != sorted(expected_specs) or not flags[passive][0] & (1 << 6):
        raise ValueError("Invalid class passive")
    effect = unique("SpellEffect", SpellID=passive, DifficultyID="0", Effect="6",
                    EffectAura="417", EffectBasePointsF="100", PvpMultiplier="1",
                    ImplicitTarget_0="1", ImplicitTarget_1="0")
    family = unique("SpellClassOptions", SpellID=passive)["SpellClassSet"]
    if family != expected_family:
        raise ValueError("Unexpected spell family")
    native = set(clocks["byDurationMs"]["1500"])
    targets = {}
    seen = set()
    for r in rows("SpellClassOptions"):
        sid = r["SpellID"]
        if sid not in native:
            continue
        if sid in seen:
            raise ValueError(f"Ambiguous SpellClassOptions for {sid}")
        seen.add(sid)
        if r["SpellClassSet"] == family and any(
                int(r[f"SpellClassMask_{i}"]) & int(effect[f"EffectSpellClassMask_{i}"])
                for i in range(4)):
            targets[sid] = r["ID"]
    categories = collect(cache, build, "SpellCategories", set(targets), ["StartRecoveryCategory"])
    return {"ability": ability["ID"], "skill": skill["ID"], "effect": effect["ID"],
            "specs": specs, "targets": {sid: targets[sid] for sid in sorted(targets, key=int)
                                        if categories[sid] == [133]}}


def solar_grace(cache, build):
    """Follow the talent and the spec's flat Effect 1 modifier via its label."""
    def one(table, **keys):
        with (cache / f"{table}-{build}.csv").open(encoding="utf-8-sig") as stream:
            found = [r for r in csv.DictReader(stream) if all(r[k] == v for k, v in keys.items())]
        if len(found) != 1:
            raise ValueError(f"Expected one {table} row for {keys}")
        return found[0]

    spell = "431404"
    definition = one("TraitDefinition", SpellID=spell)
    with (cache / f"TraitDefinitionEffectPoints-{build}.csv").open(encoding="utf-8-sig") as stream:
        if any(r["TraitDefinitionID"] == definition["ID"] for r in csv.DictReader(stream)):
            raise ValueError("Recheck Solar Grace rank curve")
    entry = one("TraitNodeEntry", TraitDefinitionID=definition["ID"])
    if entry["MaxRanks"] != "1":
        raise ValueError("Unexpected Solar Grace rank")
    node = one("TraitNodeXTraitNodeEntry", TraitNodeEntryID=entry["ID"])
    misc = one("SpellMisc", SpellID=spell, DifficultyID="0", DurationIndex="0")
    base = one("SpellEffect", SpellID=spell)
    if (base["DifficultyID"], base["EffectIndex"], base["Effect"], base["EffectAura"],
            base["EffectMiscValue_0"], base["PvpMultiplier"]) != ("0", "0", "6", "193", "0", "1"):
        raise ValueError("Unexpected Solar Grace base effect")
    holy = one("SpecializationSpells", SpellID="137029")
    spec = one("SpecializationSpells", SpellID="137027")
    if (holy["SpecID"], spec["SpecID"]) != ("65", "70"):
        raise ValueError("Recheck Solar Grace specialization ownership")
    # The target currently has no class bits. Reject new family masks
    # until direct flat and percent spell modifiers have been audited.
    family = one("SpellClassOptions", SpellID=spell)
    if any(int(family[f"SpellClassMask_{i}"]) for i in range(4)):
        raise ValueError("Recheck class modifiers of Solar Grace")
    with (cache / f"SpellLabel-{build}.csv").open(encoding="utf-8-sig") as stream:
        labels = [r for r in csv.DictReader(stream) if r["SpellID"] == spell]
    label_ids = {r["LabelID"] for r in labels}
    label = one("SpellLabel", SpellID=spell, LabelID="6331")
    # Shared labels also carry unrelated operations such as cast time and range.
    # Check every source and difficulty for effect-value modifications.
    with (cache / f"SpellEffect-{build}.csv").open(encoding="utf-8-sig") as stream:
        modifiers = [r for r in csv.DictReader(stream)
                     if r["EffectAura"] in ("218", "219") and r["EffectMiscValue_1"] in label_ids
                     and r["EffectMiscValue_0"] not in ("5", "10", "22")]
    if len(modifiers) != 1:
        raise ValueError("Unexpected Solar Grace modifiers")
    change = modifiers[0]
    if (change["SpellID"], change["DifficultyID"], change["Effect"], change["EffectAura"],
            change["EffectMiscValue_0"], change["EffectMiscValue_1"], change["PvpMultiplier"]) != (
            spec["SpellID"], "0", "6", "219", "3", label["LabelID"], "1"):
        raise ValueError("Recheck Retribution modifier")
    if (not int(misc["Attributes_0"]) & 64 or float(base["EffectBasePointsF"]) != 5 or
            float(change["EffectBasePointsF"]) != -3 or
            any(int(base[f"EffectSpellClassMask_{i}"]) for i in range(4))):
        raise ValueError("Recheck Solar Grace and its Retribution override")
    return {"spell": spell, "node": int(node["TraitNodeID"]), "entry": int(entry["ID"]),
            "effect": base["ID"], "pct": int(base["EffectBasePointsF"]), "holySpec": holy["SpecID"],
            "ret": {"spec": spec["SpecID"], "effect": change["ID"], "labelRow": label["ID"],
                    "labelId": label["LabelID"],
                    "delta": int(change["EffectBasePointsF"])}}


def generate(root, cache):
    clocks = json.loads((root / "../../../analysis/src/actionWindows/actionGcdTimers.json").read_bytes())
    ally = json.loads((root.parents[2] / "analysis/src/data/spellAllyTargetKindGenerated.json").read_bytes())
    build = clocks["build"]
    if ally["build"] != build:
        raise ValueError("Mismatched spell targeting and GCD data")
    ids = {sid for sid in clocks["byDurationMs"]["1500"] if ally["spells"].get(sid) == "unit"}
    cats = collect(cache, build, "SpellCategories", ids, ["StartRecoveryCategory", "DefenseType"])
    flags = collect(cache, build, "SpellMisc", ids, ["Attributes_0"])
    return {
        "build": build,
        "solarGrace": solar_grace(cache, build),
        "cyclone": cyclone(cache, build, clocks),
        "paidInstants": paid_instants(cache, build, clocks),
        "warrior": class_haste(cache, build, clocks, "137047", "840", 1, ["71", "72", "73"], "4"),
        "deathKnight": class_haste(cache, build, clocks, "137005", "796", 6, ["250", "251", "252"], "15"),
        "enhancement": class_haste(cache, build, clocks, "137038", "924", 7, ["263"], "11"),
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
    path = directory / "../../../analysis/src/actionWindows/actionGcdSpellHaste.json"
    if args.check:
        if data != path.read_text():
            raise SystemExit(f"Stale {path.name}")
    else:
        path.write_text(data)
