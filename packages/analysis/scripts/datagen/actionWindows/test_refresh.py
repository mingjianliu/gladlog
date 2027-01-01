"""Exercise refresh orchestration without the private season cache."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import refresh


class RefreshTest(unittest.TestCase):
    def test_complete_check_compares_bytes_and_never_replaces_stale_files(self):
        build = "12.1.7.71319"
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            data, windows = root / "data", root / "actionWindows"
            for name in ("census-main", "census-held", "witness-main", "witness-held"):
                (root / name).mkdir()
                (root / name / "input").touch()
            (root / f"simc-{build}.gz").touch()
            data.mkdir()
            windows.mkdir()
            for name in ("conditionalCooldownsGenerated", "talentEffectInventoryGenerated"):
                (data / (name + ".json")).write_text(json.dumps({"_meta": {"build": build}}))
            payload = json.dumps({"build": build})
            (data / "datagen-manifest.json").write_text(payload)
            targets = {
                "generate_gcd_timers.py": "actionGcdTimers", "generate_base_timers.py": "baseTimers",
                "generate_action_overrides.py": "actionOverrides", "generate_gcd_categories.py": "actionGcdCategories",
                "generate_gcd_spell_haste.py": "actionGcdSpellHaste", "generate_action_effects.py": "actionEffects",
                "recharge_sources.py": "rechargeSources", "generate_action_power.py": "actionPower",
                "generateStepCosts.mts": "stepCosts", "generateSimcModifiers.mts": "instantProcs",
            }

            def emit(cmd, *, env, check, cwd):
                script = next(x.name for x in cmd if isinstance(x, Path) and x.name in targets)
                (Path(env["ACTION_STAGE"]) / (targets[script] + ".json")).write_text(payload)

            with patch.multiple(refresh, DATA=data, WINDOWS=windows), patch.dict(
                os.environ, DATAGEN_BUILD=build, DATAGEN_CACHE=tmp
            ), patch.object(subprocess, "run", side_effect=emit), patch.object(sys, "argv", ["refresh", tmp]):
                refresh.main()
                sys.argv.append("--check")
                refresh.main()
                stale = windows / "stepCosts.json"
                stale.write_text(payload + "\n")
                with self.assertRaisesRegex(SystemExit, "stepCosts.json"):
                    refresh.main()
                self.assertEqual(stale.read_text(), payload + "\n")
                os.environ["DATAGEN_BUILD"] = "12.1.7.71320"
                with self.assertRaises(SystemExit):
                    refresh.main()
