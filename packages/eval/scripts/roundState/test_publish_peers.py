import json
from types import SimpleNamespace
import unittest

from publish_peers import anonymize


def rows(count, positives, band, role=False, base=0):
    return [
        SimpleNamespace(player=f"privatePlayer-{base + i}", healer=role,
                        party_min_hp=band, index=base + i, time=1.123456,
                        outcome=i < positives)
        for i in range(count)
    ]


class PublishTests(unittest.TestCase):
    def test_repeated_windows_from_one_character_do_not_unlock_a_small_cell(self):
        row = rows(1, 1, 90)[0]
        self.assertEqual(anonymize([row] * 35)["cells"], [])

    def test_insufficient_outcome_hides_child_bands_and_uses_only_role_summary(self):
        source = rows(12, 3, 50) + rows(20, 9, 90, base=25)
        cells = anonymize(source)["cells"]
        self.assertEqual(len(cells), 1)
        self.assertEqual(cells[0]["partyHealth"], "all")

    def test_disjoint_cells_contain_only_rounded_and_coarse_fields(self):
        source = rows(21, 10, 50) + rows(23, 8, 90, base=30)
        out = anonymize(source)
        serialized = json.dumps(out)
        self.assertNotIn("privatePlayer", serialized)
        self.assertNotIn("1.123456", serialized)
        self.assertEqual({cell["partyHealth"] for cell in out["cells"]}, {"atMost60", "over60"})
        for cell in out["cells"]:
            self.assertEqual(set(cell), {"role", "partyHealth", "sampleBand", "ratePct"})
            self.assertEqual(cell["ratePct"] % 5, 0)


if __name__ == "__main__":
    unittest.main()
