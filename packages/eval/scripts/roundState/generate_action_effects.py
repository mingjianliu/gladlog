"""Generate evidence for action timing and effect recipients, not ability ownership."""
import argparse
from collections import defaultdict
import csv
import json
from pathlib import Path
import re


def routes(build, channels, profiles, rows):
    # The observed catalogue already knows which spells heal or absorb.
    # Keep a single hop only, just as genAbilityEffects does.
    relevant = channels | {k for k, v in profiles.items() if v.get("healsSelf") or v.get("absorbs")}
    rows_by_id = defaultdict(list)
    for r in rows:
        if r["DifficultyID"] != "0":
            continue
        if r["SpellID"] in relevant or r["Effect"] in ("10", "136") or r["EffectAura"] in ("8", "20", "69"):
            rows_by_id[r["SpellID"]].append(r)
    pulses, uncertain, triggers, self_casts = {}, [], {}, []
    for sid in sorted(relevant, key=int):
        direct = rows_by_id.get(sid, [])
        if not direct:
            raise ValueError("No default rows for " + sid)
        hops = {r["EffectTriggerSpell"] for r in direct} - {"0", sid}
        expanded = direct + [r for edge in hops for r in rows_by_id.get(edge, [])]
        if profiles.get(sid, {}).get("healsSelf"):
            # A targetless success can establish a self activation only
            # when no direct row selects another unit or a location.
            targets = {(r["ImplicitTarget_0"], r["ImplicitTarget_1"]) for r in direct}
            if targets - {("0", "0")} == {("1", "0")}:
                self_casts.append(sid)
            healing = [r for r in expanded if r["Effect"] in ("10", "136") or r["EffectAura"] in ("8", "20")]
            if healing and all(r["EffectAura"] == "20" and float(r["EffectBasePointsF"]) == 0
                               and float(r["Coefficient"]) == 0 and float(r["BonusCoefficientFromAP"]) == 0
                               for r in healing):
                uncertain.append(sid)
        if profiles.get(sid, {}).get("absorbs") and not any(r["EffectAura"] == "69" for r in direct):
            absorb = sorted({r["SpellID"] for r in expanded if r["EffectAura"] == "69"}, key=int)
            if absorb:
                triggers[sid] = absorb
        if sid not in channels:
            continue
        choices = []
        for r in direct:
            period = int(r["EffectAuraPeriod"])
            if r["Effect"] != "6" or period <= 0:
                continue
            pair = (r["ImplicitTarget_0"], r["ImplicitTarget_1"])
            # Periodic % health (20) needs a real positive budget.
            # Zero-base dummy modifiers are not evidence of a healing tick.
            healing = r["EffectAura"] == "8" or (
                r["EffectAura"] == "20" and float(r["EffectBasePointsF"]) > 0
            )
            if healing and pair in (("21", "0"), ("1", "0")):
                choices.append((period, sid, "self" if pair[0] == "1" else "unit"))
            if r["EffectAura"] == "23" and pair == ("1", "0"):
                child = r["EffectTriggerSpell"]
                if any(h["Effect"] == "10" and (h["ImplicitTarget_0"], h["ImplicitTarget_1"]) == ("22", "30")
                       for h in rows_by_id.get(child, [])):
                    choices.append((period, child, "group"))
        if len(choices) == 1:
            period, effect, target = choices[0]
            pulses[sid] = dict(period=period, effect=effect, target=target)
    return dict(build=build, pulses=pulses, unpricedHealth=uncertain, triggeredAbsorbs=triggers,
                implicitSelfCasts=self_casts)


def initial_periods(pulses, rows):
    # SpellMisc Attributes_5 bit 9, Extra Initial Period (TrinityCore
    # SharedDefines.h SPELL_ATTR5_EXTRA_INITIAL_PERIOD). Never inherit a
    # child's flag, a difficulty override, or an ambiguous default.
    initial = {}
    for row in rows:
        sid = row["SpellID"]
        if sid in pulses and row["DifficultyID"] == "0":
            if sid in initial:
                raise ValueError("Multiple default SpellMisc rows for " + sid)
            initial[sid] = bool(int(row["Attributes_5"]) & 0x200)
    if initial.keys() != pulses.keys():
        raise ValueError("Missing channel flags")
    return sorted((sid for sid, enabled in initial.items() if enabled), key=int)


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("cache", type=Path)
    cli.add_argument("--check", action="store_true")
    args = cli.parse_args()
    root = Path(__file__).resolve().parent
    data = root.parents[2] / "analysis/src/data"
    build = json.loads((root / "../../../analysis/src/actionWindows/actionGcdTimers.json").read_text())["build"]
    text = (data / "channeledGenerated.ts").read_text()
    if f"Build: {build}\n" not in text or f"Build: {build}\n" not in (data / "abilityEffectsGenerated.ts").read_text():
        raise ValueError("Mixed data builds")
    channel = re.search(r"CHANNELED_SPELL_IDS[^=]*= new Set\(\s*(\[[^\]]+\])", text)
    ids = set(json.loads(channel[1]))
    profiles = json.loads((data / "abilityEffectsGenerated.json").read_text())
    with (args.cache / f"SpellEffect-{build}.csv").open(encoding="utf-8-sig", newline="") as stream:
        result = routes(build, ids, profiles, csv.DictReader(stream))
    with (args.cache / f"SpellMisc-{build}.csv").open(encoding="utf-8-sig", newline="") as stream:
        result["initialPeriods"] = initial_periods(result["pulses"], csv.DictReader(stream))
    path = root / "../../../analysis/src/actionWindows/actionEffects.json"
    encoded = json.dumps(result, indent=2) + "\n"
    if args.check:
        if encoded != path.read_text():
            raise ValueError("Stale action effects")
    else:
        path.write_text(encoded)


if __name__ == "__main__":
    main()
