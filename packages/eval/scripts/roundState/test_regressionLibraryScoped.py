import unittest

from regressionLibraryEvidence import compare_traces, match_trace, verify_fixtures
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

    def test_replay_binds_absorb_to_source_recipient_and_amount(self):
        from types import SimpleNamespace
        apply=SimpleNamespace(n=10, t=1000, kind="APPLIED", a=["APPLIED", "caster", "ally"],
                             src="caster", dst="ally", spell="shield")
        absorbed=SimpleNamespace(n=11, t=1010, kind="ABSORBED", a=["ABSORBED", "enemy", "ally"],
                                src="enemy", dst="ally", spell="hit", absorb=lambda: ("caster", "shield", 9))
        recipe={"events":{"apply":{"event":"APPLIED", "ms":1000},
                          "hit":{"event":"ABSORBED", "ms":1010, "absorb":["caster","shield",9]}},
                "relations":[{"between":["apply","hit"],"deltaMs":[0,20],"shieldRecipient":True}]}
        self.assertEqual(len(verify_fixtures([apply,absorbed],recipe)),2)
        absorbed.dst="someone-else"
        with self.assertRaisesRegex(ValueError,"beneficiary"):
            verify_fixtures([apply,absorbed],recipe)

    def test_old_phrase_removed_is_not_same_assertion_pass(self):
        recipe={"probes":[{"anchor":"^0:12 Caster.*$", "forbidden":"shield was ready"}]}
        self.assertEqual(compare_traces("0:12 Caster shield was ready",
                                        "0:12 Caster used a shield",recipe,[])[0],"assertion-absent")
        recipe["probes"][0]={"anchor":"^0:12 Caster.*$", "required":"^0:12 Caster shield absorbed 9$"}
        self.assertEqual(compare_traces("0:12 Caster cast", "0:12 Caster shield absorbed 9",recipe,[])[0],"cleared")
        self.assertEqual(compare_traces("0:12 Caster cast", "0:14 Caster shield absorbed 9",recipe,[])[0],"assertion-absent")
        self.assertEqual(compare_traces("0:12 Caster cast", "0:12 Caster cast\n0:12 Caster cast",recipe,[])[0],"evidence-limited")

    def test_numeric_probe_rechecks_same_field_and_keeps_a_bound_distinct(self):
        recipe={"probes":[{"anchor":"^0:12 Caster .+$", "numeric":r"low (\d+)%"}]}
        old="0:12 Caster low 56%"
        self.assertEqual(compare_traces(old,"0:12 Caster low 70%",recipe,[],{"value":70})[0],"cleared")
        self.assertEqual(compare_traces(old,"0:12 Caster low 69%",recipe,[],{"value":70})[0],"present")
        recipe["probes"][0]["lowerBound"] = True
        self.assertEqual(compare_traces(old,"0:12 Caster low 70%",recipe,[],{"value":70})[0],"assertion-absent")
        self.assertEqual(compare_traces(old,"0:12 Caster low 70%",recipe,[],None)[0],"evidence-limited")
        self.assertEqual(compare_traces(old,"0:12 Caster mentioned no HP",recipe,[],{"value":70})[0],"evidence-limited")

    def test_signed_measurement_matching_old_line_refutes_only_opted_in_cases(self):
        recipe={"probes":[{"anchor":"^0:12 Caster .+$", "numeric":r"at (\d+)% HP"}]}
        old="0:12 Caster at 25% HP"
        self.assertEqual(compare_traces(old,old,recipe,[],{"value":25})[0],"positive-control-missed")
        recipe["refuteOnConsistent"] = True
        self.assertEqual(compare_traces(old,old,recipe,[],{"value":25})[0],"historical-claim-refuted")

    def test_output_role_is_reidentified_when_snapshot_pid_changes(self):
        probe={"anchor":r"^0:12 <<target>>:.*$", "required":r"^0:12 <<target>>: named shield$"}
        old='<unit id="1" name="Target">\n0:12 1: no shield\n'
        current='<unit id="3" name="Target">\n0:12 3: named shield\n'
        self.assertEqual(match_trace(old,probe,{"target":"Target"})["state"],"bad")
        self.assertEqual(match_trace(current,probe,{"target":"Target"})["state"],"consistent")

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
