import unittest
from collections import defaultdict, Counter

from compare_action_cooldowns import pair_window


def action(spell, status, reading):
    return dict(actorId="a", targetId="b", spellId=spell, kind="heal", label=spell,
                snapshotMs=12000, firstObservedMs=None, status=status,
                constraints=[dict(key="cooldown", state=reading, reason="test")])


def window(*options):
    return dict(options=options, anchorMs=13000)


class TestComparison(unittest.TestCase):
    def test_absent_option_does_not_count_as_a_resolution(self):
        counts = defaultdict(Counter)
        old = window(action("1", "unknown", "unknown"), action("2", "unknown", "unknown"))
        new = window(action("2", "unknown", "supported"), action("3", "unknown", "unknown"))
        pair_window(old, new, counts, {}, "match")
        self.assertEqual(counts["inventory"]["missingUnknown"], 1)
        self.assertEqual(counts["inventory"]["addedUnknown"], 1)
        self.assertEqual(counts["oldUnknownNow"], {"unknown": 1})
        self.assertEqual(counts["before"]["cooldownUnknown"], 2)
        self.assertEqual(counts["after"]["cooldownUnknown"], 1)

    def test_duplicate_action_fails(self):
        item = action("4", "unknown", "unknown")
        with self.assertRaisesRegex(ValueError, "Duplicate"):
            pair_window(window(item, item), window(item), defaultdict(Counter), {}, "match")

    def test_do_not_accept_an_unsupported_conditional(self):
        with self.assertRaisesRegex(ValueError, "Unsupported"):
            pair_window(window(action("4", "unknown", "unknown")),
                        window(action("4", "conditional", "unknown")),
                        defaultdict(Counter), {}, "match")


if __name__ == "__main__":
    unittest.main()
