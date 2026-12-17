import unittest
from recharge_report import summarize


def capture(start, candidate=False):
    return dict(start=start, end=start+100,
                facts=[["cooldown", "press:7", "available", "blocked"]],
                findings=[dict(spell="8143", line=7, at=start+75, prior=start+10, earlyMs=2,
                               status="possible-reduction" if candidate else "blocked",
                               evidence=[1, 2, 3, 4] if candidate else [])])


class RechargeTest(unittest.TestCase):
    def test_keep_both(self):
        result = summarize([capture(0), capture(101, True)], 2)
        self.assertEqual(result["spells"]["8143"]["views"], 2)
        self.assertEqual(result["counts"]["blocked"], 1)
        self.assertEqual(result["counts"]["possible-reduction"], 1)

    def test_missing_or_duplicate(self):
        self.assertRaises(ValueError, summarize, [capture(0)], 2)
        self.assertRaises(ValueError, summarize, [capture(0), capture(0)], 2)
        row = capture(0, True)
        row["findings"][0]["evidence"] = []
        self.assertRaises(ValueError, summarize, [row], 1)
        row = capture(0)
        row["findings"] *= 2
        self.assertRaises(ValueError, summarize, [row], 1)
