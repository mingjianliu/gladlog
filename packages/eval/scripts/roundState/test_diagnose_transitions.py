import unittest

from diagnose_transitions import audit_window, classify, nearby_replacements


def action(spell, status, cd="unknown", snapshot=1000, observed=None,
           gcd="unknown", target="target", required=True):
    return dict(
        actorId="actor", targetId=target, spellId=spell, kind="heal",
        label=spell, status=status, snapshotMs=snapshot, firstObservedMs=observed,
        constraints=[
            dict(key="cooldown", state=cd, reason="test", required=required),
            dict(key="gcd", state=gcd, reason="test", refs=["L2"]),
        ],
        blockingCounts={"gcd": 1} if gcd == "restricted" else {},
    )


def press(id, at=1100, line=2, target="target", actor="actor"):
    return dict(actorId=actor, selectedTargetId=target, spellId=id, atMs=at, line=line)


def window(options, actual=(), anchor=2000):
    return dict(
        options=options, actual=actual, anchorMs=anchor, fromMs=1000,
        toMs=3000, cause="crisis", targetId="target",
    )


class TestTransitions(unittest.TestCase):
    def test_nearby_replacement_requires_same_actor_and_explicit_target(self):
        old = press("774")
        candidates = [
            press("155777", at=1095),
            press("wild", target=None),
            press("wild", target="other"),
            press("wild", actor="other"),
            press("wild", at=1106),
            press("774"),
        ]
        self.assertEqual(nearby_replacements([old], candidates), candidates[:1])
        self.assertEqual(nearby_replacements([old], candidates, same_target=False), candidates[2:3])

    def test_removed_observation_preserves_prior_unknown_timer(self):
        old, new = action("774", "observed", observed=1100), action("774", "unknown")
        other_spell = press("155777", at=1099)
        d, = audit_window(window([old], [press("774")]), window([new], [other_spell]))
        self.assertEqual(d["category"], "nearby-different-spell")
        self.assertEqual(d["priorTimerState"], "unknown")
        self.assertEqual(d["afterNearbyDifferentSpell"], [other_spell])

    def test_missing_witness_stays_unpaired(self):
        old, new = action("774", "observed", observed=1100), action("774", "unknown")
        self.assertEqual(classify(old, new, [], [press("155777")]),
                         ("prior-observation-unpaired", [], []))

    def test_gcd_and_timer_changes_are_distinct(self):
        blocked = action("33763", "blocked", gcd="restricted")
        result = action("33763", "unknown", snapshot=1500)
        prior_gcd = press("774")
        self.assertEqual(classify(blocked, result, [prior_gcd], [press("155777")]),
                         ("gcd-restriction-removed", [prior_gcd], [press("155777")]))
        blocked_known_cd = action("33763", "blocked", cd="restricted", gcd="restricted")
        self.assertEqual(classify(blocked_known_cd, result, [], [])[0], "gcd-and-timer-changed")
        conditional = action("33763", "conditional", cd="supported")
        self.assertEqual(classify(conditional, result, [], [])[0],
                         "changed-snapshot-and-timer")

    def test_added_option_and_non_required_unknown_use_separate_counts(self):
        day_one = window([action("4", "unknown")])
        day_two = window([action("4", "unknown"), action("5", "unknown"),
                          action("6", "unknown", required=False)])
        d, = audit_window(day_one, day_two)
        self.assertEqual((d["category"], d["action"][2]), ("added-option", "5"))

    def test_duplicate_options_or_shifted_windows_fail_closed(self):
        item = action("33763", "unknown")
        standard = window([item])
        with self.assertRaisesRegex(ValueError, "Duplicate"):
            list(audit_window(standard, window([item, item])))
        with self.assertRaisesRegex(ValueError, "Unpaired windows"):
            list(audit_window(standard, window([item], anchor=2001)))


if __name__ == "__main__":
    unittest.main()
