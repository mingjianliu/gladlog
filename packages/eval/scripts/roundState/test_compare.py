"""Check separate record, perspective and incident counts and frozen controls."""
import json
import shutil
import tempfile
import unittest
from pathlib import Path

from compare import compare
from production import summarize


class RenderingArms(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.folder = self.root / "components" / "arms"
        self.folder.mkdir(parents=True)
        rows = [["sample", str(i), "", 1, owner, 100] for i, owner in enumerate(["A", "A", "B"])]
        (self.root / "manifest.json").write_text(json.dumps(rows))
        for i in range(1, 4):
            arms = {}
            for name in ["normal", "defense", "cooldown", "control", "both"]:
                change = i != 3 and name in ("defense", "both")
                arms[name] = dict(hits=[] if change else ["shield|a"], changed=change, bytes=23 + change)
            self.save(i, arms)

    def save(self, i, arms, drift=False):
        record = dict(id=i, start=100, baselineDrift=False, trialDrift=drift, arms=arms)
        (self.folder / f"{i}.json").write_text(json.dumps(record))

    def test_queries_cannot_change_the_legacy_render(self):
        path = self.folder / "2.json"
        record = json.loads(path.read_text())
        record["readerDrift"] = True
        path.write_text(json.dumps(record))
        with self.assertRaisesRegex(ValueError, "Read-only queries changed context at view 2"):
            compare(self.root)

    def test_perspective_correction_does_not_close_shared_alert(self):
        result = compare(self.root)["defense"]
        self.assertEqual(result["changedFiles"], 2)
        self.assertEqual(result["changedViews"], 1)
        self.assertEqual(result["removedAcrossViews"], 1)
        self.assertEqual(result["removed"], 0)
        self.assertEqual(result["total"], 1)

    def test_frozen_output_drift_aborts(self):
        self.save(2, {}, True)
        with self.assertRaisesRegex(ValueError, "view 2"):
            compare(self.root)

    def test_timing_is_counted_once_and_conflicting_observers_are_flagged(self):
        product = self.root / "product"
        shutil.copytree(self.root / "components", product / "components")
        shutil.copy(self.root / "manifest.json", product)
        (product / "text").mkdir()
        for i in range(1, 4):
            path = product / "components" / "arms" / f"{i}.json"
            record = json.loads(path.read_text())
            record["health"] = dict(variants=3, checkedHits=40, castAlerts=0,
                                    stateFailures=0, cooldownConflicts=0, positionConflicts=0)
            record["stateAudit"] = dict(failures=[], cooldown=[], spatial=[])
            record["castFindings"] = []
            path.write_text(json.dumps(record))
            (product / "text" / f"{i}.txt").write_bytes(b"x" * record["arms"]["both"]["bytes"])
        summary = summarize(self.root)
        self.assertEqual(summary["viewTotals"]["variants"], 9)
        self.assertEqual(summary["timingByStart"], dict(
            starts=1, withVariants=1, variants=3, checkedHits=40, conflictingViews=[]))
        self.assertEqual(summary["castFindings"], [])
        record["castFindings"] = [dict(rule="missing-proven-friendly-cast", line=4)]
        path.write_text(json.dumps(record))
        with self.assertRaisesRegex(ValueError, "raw cast check"):
            summarize(self.root)
        record["health"]["castAlerts"] = 1
        path.write_text(json.dumps(record))
        self.assertEqual(summarize(self.root)["castFindings"],
                         [dict(view=3, rule="missing-proven-friendly-cast", line=4)])
        record["castFindings"] = [dict(rule="unresolved-stasis-cast", line=6)]
        path.write_text(json.dumps(record))
        summary = summarize(self.root)
        self.assertEqual(summary["castFindings"], [])
        self.assertEqual(summary["unresolvedCasts"],
                         [dict(view=3, rule="unresolved-stasis-cast", line=6)])
        record["stateAudit"]["failures"] = [dict(rule="future-position", line=2)]
        path.write_text(json.dumps(record))
        with self.assertRaisesRegex(ValueError, "state check"):
            summarize(self.root)
        record["health"]["stateFailures"] = 1
        path.write_text(json.dumps(record))
        self.assertEqual(summarize(self.root)["stateFailures"],
                         [dict(view=3, rule="future-position", line=2)])
        record["health"]["variants"] = 2
        path.write_text(json.dumps(record))
        self.assertEqual(summarize(self.root)["timingByStart"]["conflictingViews"], [3])
        (product / "text" / "2.txt").write_bytes(b"")
        with self.assertRaisesRegex(ValueError, "output for 2"):
            summarize(self.root)

    def test_missing_view_aborts(self):
        (self.folder / "2.json").unlink()
        with self.assertRaises(FileNotFoundError):
            compare(self.root)


if __name__ == "__main__":
    unittest.main()
