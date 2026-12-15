import unittest

from refusal_delta import compare_row, compare


class RefusalDeltaTest(unittest.TestCase):
    def test_unchanged_counts_can_hide_new_reasons(self):
        before = ("conditional", 1000, [(-500, "busy"), (100, "busy"), (300, "range")])
        after = ("conditional", 1200, [(-100, "busy"), (100, "range"), (-20, "range")])
        with self.assertRaisesRegex(ValueError, "Shared"):
            compare_row(before, after, 500)
        before[2].append((180, "range"))
        self.assertEqual(compare_row(before, after, 500),
                         {"bracket": dict(added=["range"], removed=["busy"])})

    def test_new_conditional_with_exact_hit(self):
        delta = compare_row(("unknown", None, []), ("conditional", 10, [(0, "busy")]), 0)
        self.assertEqual(delta, {k: dict(added=["busy"], removed=[]) for k in ("near", "exact")})

    def test_repeated_shared_rows_cannot_vanish(self):
        before = ("conditional", 1000, [(500, "a"), (500, "a")])
        with self.assertRaisesRegex(ValueError, "Shared"):
            compare_row(before, ("conditional", 2000, [(-500, "a")]), 500)
        self.assertEqual(compare_row(before, before, 500), {})

    def test_no_radius_change(self):
        with self.assertRaisesRegex(ValueError, "radii"):
            compare([], [dict(radius=499), dict(radius=500)], 1)
