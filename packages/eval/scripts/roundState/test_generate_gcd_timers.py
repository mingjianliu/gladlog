import unittest

from generate_gcd_timers import validate_tables


class GcdCatalogue(unittest.TestCase):
    source = """/* Build: 1.2.3 */
    export const OFF_GCD_SPELL_IDS: ReadonlySet<string> = new Set(["1"]);
    export const ON_GCD_SPELL_IDS: ReadonlySet<string> = new Set(["2"]);"""
    rows = [dict(SpellID=str(i), DifficultyID="0", StartRecoveryTime=str(duration))
            for i, duration in [(1, 0), (2, 1500)]]

    def test_exact_observed_universe(self):
        rows = self.rows + [dict(self.rows[1], SpellID="4"), dict(self.rows[1], DifficultyID="1")]
        result = validate_tables("1.2.3", self.source, [1, 2, 3], rows)
        self.assertEqual(result["byDurationMs"], {1500: ["2"]})

    def test_missing_reclassified_conflicting_and_stale(self):
        for rows in (self.rows[1:], self.rows[:1], self.rows + [dict(self.rows[1], SpellID="3")],
                     [self.rows[0], dict(self.rows[1], StartRecoveryTime="0")],
                     self.rows + [dict(self.rows[1], StartRecoveryTime="500")]):
            with self.assertRaises(ValueError):
                validate_tables("1.2.3", self.source, [1, 2, 3], rows)
        for text in ("", self.source.replace("1.2.3", "1.2.4"),
                     self.source.replace('["2"]', '["1"]'), self.source.replace('["2"]', '["2","2"]')):
            with self.assertRaises(ValueError):
                validate_tables("1.2.3", text, [1, 2], self.rows)


if __name__ == "__main__":
    unittest.main()
