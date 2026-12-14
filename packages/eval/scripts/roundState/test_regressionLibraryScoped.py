import unittest

from regressionLibraryScoped import assess_manual, current_lines_by_exact_assertion


class HistoricalSelectors(unittest.TestCase):
    def test_historical_line_normalization_does_not_match_another_target_or_time(self):
        old = [{"text": "0:46   [PRESS]   4(BMage): Sample (no press logged)"}]
        current = "\n".join((
            "0:45  [PRESS] 4(BMage): Sample (no press logged)",
            "0:46  [PRESS] 5(BMage): Sample (no press logged)",
            "0:46  [PRESS] 4(BMage): Sample (no press logged)",
        ))
        self.assertEqual(current_lines_by_exact_assertion(current, old, "no press"),
                         ["0:46  [PRESS] 4(BMage): Sample (no press logged)"])

    def test_shortened_aura_needs_the_same_actor_and_an_explicit_duration(self):
        recipe = {"recipe": "shortened-aura", "name": "Camouflage"}
        raw = {"actor": "Hunter", "start": 1, "durationMs": 2103}
        roster = '<unit id="4" name="Hunter">\n'
        wrong = "0:01 [PRESS] 4(BMHunter): Camouflage (lasts 60s)"
        right = "0:01 [PRESS] 4(BMHunter): Camouflage (lasts 2.1s)"
        self.assertTrue(assess_manual(recipe, roster+wrong, raw)["bad"])
        self.assertFalse(assess_manual(recipe, roster+right, raw)["bad"])
        self.assertIsNone(assess_manual(recipe, roster+wrong.replace("4(BM", "5(BM"), raw))
        self.assertIsNone(assess_manual(recipe, roster+right.replace("lasts 2.1s", "ready"), raw))

    def test_shield_requires_same_source_and_recipient_and_quantity(self):
        recipe = {"recipe": "shield-pool", "name": "Anti-Magic Shell"}
        raw = {"absorbs": [{"second": 12, "source": "Caster", "recipient": "Ally", "absorbed": 131069}]}
        roster = '<unit id="5" name="Caster">\n<unit id="4" name="Ally">\n'
        correct = "0:12 [ENEMY DEF] 5(UDKnight): Anti-Magic Shell → 4(AWarrior) (absorb 131k, 6.0s)"
        self.assertFalse(assess_manual(recipe, roster+correct, raw)["bad"])
        self.assertTrue(assess_manual(recipe, roster+correct.replace("131k", "120k"), raw)["bad"])
        self.assertIsNone(assess_manual(recipe, roster+correct.replace("4(AW", "2(AW"), raw))


if __name__ == "__main__":
    unittest.main()
