import unittest

from generate_base_timers import gcd_only


class TestBaseTimers(unittest.TestCase):
    timer = dict(SpellID="42", RecoveryTime="0", CategoryRecoveryTime="0",
                 StartRecoveryTime="1500", DifficultyID="0", AuraSpellID="0")
    cat = dict(SpellID="42", Category="0", ChargeCategory="0",
               StartRecoveryCategory="133", DifficultyID="0")

    def test_only_unambiguous_positive_gcd(self):
        self.assertEqual(gcd_only([self.timer], [self.cat], [42, 41]), ["42"])
        self.assertFalse(gcd_only([self.timer], [self.cat], [41]))
        for count, ncat in ((0, 1), (1, 0), (2, 1), (1, 2)):
            self.assertFalse(gcd_only([self.timer]*count, [self.cat]*ncat, [42]))

    def test_excludes_short_shared_aura_and_charge(self):
        for k in ("RecoveryTime", "CategoryRecoveryTime", "DifficultyID", "AuraSpellID"):
            for v in ("1000", ""):
                self.assertFalse(gcd_only([{**self.timer, k: v}], [self.cat], [42]))
        for k in ("ChargeCategory", "Category", "DifficultyID"):
            self.assertFalse(gcd_only([self.timer], [{**self.cat, k: "1"}], [42]))
        self.assertFalse(gcd_only([dict(self.timer, StartRecoveryTime="0")], [self.cat], [42]))
        self.assertFalse(gcd_only([self.timer], [dict(self.cat, StartRecoveryCategory="0")], [42]))


if __name__ == "__main__":
    unittest.main()
