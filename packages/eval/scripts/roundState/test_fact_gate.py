import gzip
import json
import tempfile
import unittest
from collections import Counter
from pathlib import Path

from fact_gate import LANES, compare_round, run


def capture(*rows):
    return dict(hash="raw", start=30, end=50, facts=rows)


class GateTests(unittest.TestCase):
    def diff(self, a, b):
        changes = []
        compare_round(a, b, {lane: Counter() for lane in LANES}, changes)
        return Counter(c["kind"] for c in changes)

    def test_equal_totals_do_not_hide_different_failures(self):
        for lane in LANES:
            old = capture([lane, "11", "a", "a"], [lane, "12", "a", "b"])
            new = capture([lane, "11", "a", "b"], [lane, "12", "a", "a"])
            self.assertEqual(self.diff(old, new), {"new_conflict": 1, "corrected": 1})

    def test_gaps_are_not_corrections(self):
        old = capture(["control", "4-", "false", "true"], ["health", "p@0", "0", "0"])
        new = capture(["control", "4-", "false", None])
        self.assertEqual(self.diff(old, new), {"lost_anchor": 1, "lost_reading": 1})

    def test_drift_in_witness_even_if_it_agrees_with_the_model(self):
        old = capture(["damage", "2", "A|10", "A|10"])
        new = capture(["damage", "2", "B|10", "B|10"])
        self.assertEqual(self.diff(old, new), {"witness_changed": 1})
        with self.assertRaises(ValueError):
            self.diff(old, dict(new, hash="other"))
        with self.assertRaises(ValueError):
            self.diff(old, dict(new, facts=new["facts"] * 2))

    def test_new_and_existing_unknown(self):
        old = capture(["cooldown", "7", "available", None])
        new = capture(["cooldown", "7", "available", "available"])
        self.assertEqual(self.diff(old, new), {"new_reading": 1})
        self.assertEqual(self.diff(new, old), {"lost_reading": 1})
        self.assertEqual(self.diff(old, old), {})

    def test_directory_checks_and_regressions(self):
        with tempfile.TemporaryDirectory() as temp:
            a, b = Path(temp) / "a", Path(temp) / "b"
            for path in (a, b):
                path.mkdir()
                data = capture(*[[k, "1", "true", "true" if path == a else "false"] for k in LANES])
                with gzip.open(path / "30.gz", "wt") as f:
                    json.dump(data, f)
            self.assertEqual(run([(1, a, b)])["regressions"], 5)
            for groups in ([(1, a, a)], [(2, a, b)], [(1, a, b)] * 2):
                with self.assertRaises(ValueError):
                    run(groups)
