"""Rebuild the complete action and recharge bundle without touching the checkout in check mode."""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent
SRC = HERE.parents[2] / "src"
DATA = SRC / "data"
ROOT = SRC.parents[2]
WINDOWS = SRC / "actionWindows"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--db2-only", action="store_true", help="Check only the seven outputs without private cohorts")
    parser.add_argument("inputs", nargs="?", type=Path, help="Private directory of disjoint census and witness cohorts")
    args = parser.parse_args()
    build = os.environ.get("DATAGEN_BUILD", "")
    if not re.fullmatch(r"\d+\.\d+\.\d+\.\d+", build):
        parser.error("Pin DATAGEN_BUILD to a numeric live build")
    if not os.environ.get("DATAGEN_CACHE"):
        parser.error("Set DATAGEN_CACHE to the same-build DB2 directory")
    cache = Path(os.environ["DATAGEN_CACHE"]).resolve()
    if args.db2_only and not args.check:
        parser.error("--db2-only is limited to read-only checks")
    if not args.db2_only:
        if not args.inputs:
            parser.error("Supply private census and witness inputs")
        inputs = args.inputs.resolve()
        query = inputs / f"simc-{build}.gz"
        census = [inputs / name for name in ("census-main", "census-held")]
        witnesses = [inputs / name for name in ("witness-main", "witness-held")]
        for folder in census + witnesses:
            if not folder.is_dir() or not any(folder.iterdir()):
                parser.error(f"Missing or empty {folder}")
        if not query.is_file():
            parser.error(f"Missing {query}")
    for name in ("conditionalCooldownsGenerated", "talentEffectInventoryGenerated"):
        if json.loads((DATA / (name + ".json")).read_bytes())["_meta"]["build"] != build:
            parser.error(f"{name} must match DATAGEN_BUILD={build}")
    if args.check and json.loads((DATA / "datagen-manifest.json").read_bytes())["build"] != build:
        parser.error("Manifest does not match DATAGEN_BUILD")

    with tempfile.TemporaryDirectory() as tmp:
        stage = Path(tmp)
        env = dict(os.environ, ACTION_STAGE=tmp)
        targets = []

        def run(script, target, *params):
            runner = [sys.executable, "-B"] if script.endswith(".py") else ["node", "--import", "tsx"]
            subprocess.run([*runner, HERE / script, *params], check=True, env=env, cwd=ROOT)
            fresh = stage / target.name
            if json.loads(fresh.read_bytes())["build"] != build:
                raise SystemExit(f"Wrong build in {fresh.name}")
            targets.append((target, fresh.read_bytes()))

        run("generate_gcd_timers.py", WINDOWS / "actionGcdTimers.json", build, cache / f"SpellCooldowns-{build}.csv")
        for script, name in [
            ("base_timers", "baseTimers"), ("action_overrides", "actionOverrides"),
            ("gcd_categories", "actionGcdCategories"), ("gcd_spell_haste", "actionGcdSpellHaste"),
            ("action_effects", "actionEffects"),
        ]:
            run(f"generate_{script}.py", WINDOWS / (name + ".json"), cache)
        run("recharge_sources.py", DATA / "rechargeSources.json")
        if not args.db2_only:
            run("generate_action_power.py", WINDOWS / "actionPower.json", cache, *census)
            run("generateStepCosts.mts", WINDOWS / "stepCosts.json", cache, *witnesses)
            run("generateSimcModifiers.mts", WINDOWS / "instantProcs.json", query, cache, *witnesses)
        changed = [p.name for p, buf in targets if not p.exists() or p.read_bytes() != buf]
        if args.check and changed:
            raise SystemExit("Stale action data: " + ", ".join(changed))
        if not args.check:
            for path, buf in targets:
                path.write_bytes(buf)
        print(f"{build}: {len(targets)} outputs, {len(changed)} changed")


if __name__ == "__main__":
    main()
