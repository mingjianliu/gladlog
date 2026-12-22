import unittest

from generate_action_effects import initial_periods, routes


def effect(spell, aura="8", effect="6", t0="21", t1="0", period=1000, child="0", amount=0):
    return dict(SpellID=spell, Effect=effect, EffectAura=aura, ImplicitTarget_0=t0, ImplicitTarget_1=t1,
                EffectTriggerSpell=child, DifficultyID="0", EffectAuraPeriod=str(period),
                Coefficient="0", BonusCoefficientFromAP="0", EffectBasePointsF=str(amount))


class TestEffects(unittest.TestCase):
    def test_first_period_requires_unique_routed_heal(self):
        rows = [effect("1"), effect("2", t0="6"), effect("3", t0="1", aura="23", child="5"),
                effect("4", t0="1", aura="23", child="6"),
                effect("5", t0="22", t1="30", effect="10"), effect("6", t0="6", effect="10"),
                effect("7"), effect("7", period=800), effect("8", period=0)]
        result = routes("x", set("123478"), {}, rows)
        self.assertEqual(result["pulses"], {
            "1": dict(target="unit", period=1000, effect="1"),
            "3": dict(target="group", period=1000, effect="5"),
        })

    def test_positive_periodic_percent_requires_unit_or_self_and_unique_tick(self):
        rows = [effect("1", aura="20", amount=3), effect("2", aura="20", amount=0),
                effect("3", aura="20", amount=-1), effect("4", aura="20", amount=2, t0="6"),
                effect("5", aura="20", amount=1), effect("5")]
        self.assertEqual(routes("x", set("12345"), {}, rows)["pulses"],
                         {"1": dict(target="unit", period=1000, effect="1")})

    def test_direct_target_must_include_self_and_no_other_selection(self):
        rows = [effect("1", t0="1"), effect("1", t0="0"), effect("2", t0="0"),
                effect("3", t0="1"), effect("3"), effect("4", t0="1", t1="30")]
        result = routes("x", set(), {i: {"healsSelf": True} for i in "1234"}, rows)
        self.assertEqual(result["implicitSelfCasts"], ["1"])

    def test_initial_period_uses_parent_flags(self):
        row = dict(SpellID="1", Attributes_5="8192", DifficultyID="0")
        extra = dict(row, SpellID="2", Attributes_5="8704")
        pulses = {"1": {}, "2": {}}
        self.assertEqual(initial_periods(pulses, [row, extra, dict(extra, SpellID="1", DifficultyID="1")]), ["2"])
        for rows in ([row], [row, extra, extra]):
            with self.assertRaises(ValueError):
                initial_periods(pulses, rows)

    def test_no_positive_base_and_absorb_provenance(self):
        rows = [effect("1", aura="20"), effect("2", aura="20", amount=1),
                effect("3", aura="4", child="4"), effect("4", aura="69"),
                effect("5", aura="69", child="4")]
        result = routes("x", set(), {k: {"healsSelf": True, "absorbs": True} for k in "12345"}, rows)
        self.assertEqual(result["unpricedHealth"], ["1"])
        self.assertEqual(result["triggeredAbsorbs"], {"3": ["4"]})
        with self.assertRaises(ValueError):
            routes("x", {"missing"}, {}, rows)


if __name__ == "__main__":
    unittest.main()
