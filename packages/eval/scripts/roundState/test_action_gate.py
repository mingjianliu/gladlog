from collections import Counter, defaultdict
from copy import deepcopy
from io import StringIO
from unittest import TestCase, main
from unittest.mock import patch

from action_mutations import exercise
from action_gate import pair_refusals, budget_bucket, compare, compare_window, groups, unknown_targets, validate


def window():
    gates = [dict(key=k, state="supported", refs=["a@1/1", "b@1"]) for k in (
        "life", "control", "school", "cooldown", "commitment", "castTime", "resource",
        "gcd", "sight", "range")]
    o = dict(status="conditional", kind="heal", actorId="a", spellId="1", targetId="b",
             constraints=gates, firstObservedMs=None, firstEvidenceMs=1, snapshotMs=1,
             evidence=dict(level="bounded", source="live-round-state", refs=["a@1/1", "b@1"]), label="example")
    return dict(options=[o], fromMs=1, anchorMs=10, toMs=20, cause="death", targetId="b",
                pressure={}, actual=[], hpPct=10, existingResponse=None, chains=[], replacements=[])


class ActionGate(TestCase):
    def test_lethal_sample_while_snapshot_stays_earlier(self):
        w = window()
        row = w["options"][0]
        row["blockingCounts"] = {"life": 1}
        hit = dict(victim="b", line=3, killLine=2, since=1, hitMs=8, atMs=9)
        row["firstLethal"] = hit
        validate(row, w)
        for bad in (dict(victim="c"), dict(line=2), dict(killLine=1), dict(since=8),
                    dict(atMs=8), dict(atMs=20), dict(killLine=True)):
            row["firstLethal"] = {**hit, **bad}
            with self.assertRaises(ValueError):
                validate(row, w)

    def test_lost_positive_is_not_offset_by_another_gain(self):
        old = window()
        a = old["options"][0]
        b = deepcopy(a)
        b["spellId"] = "2"
        b["status"] = "unknown"
        b["constraints"][0]["state"] = "unknown"
        old["options"].append(b)
        new = deepcopy(old)
        for o, status, state in zip(new["options"], ("unknown", "conditional"),
                                    ("unknown", "supported")):
            o["status"] = status
            o["constraints"][0]["state"] = state
        row = new["options"][1]
        for gate in row["constraints"]:
            gate["refs"][0] = "a@1/2"
        row["evidence"]["refs"][0] = "a@1/2"
        losses = []
        totals = defaultdict(Counter)
        compare_window(old, new, totals, {}, "sample", losses)
        self.assertEqual(totals["before"], totals["after"])
        self.assertEqual(len(losses), 1)
        self.assertEqual(losses[0]["action"], ("a", "b", "1", "heal"))
        self.assertEqual(losses[0]["unknown"], ["life"])

    def test_nominal_gap_reconciles_slots_and_timer(self):
        best = dict(startMs=100, atMs=1500, spellId="774", line=0, kind="instant", nativeMs=1500)
        w = dict(fromMs=1000, toMs=1800)
        row = dict(gapSets=[dict(keys=["gcd"], slots=2)],
                   gcdBudget=dict(eligible=2, unpriced=1, best=best, bucket="1-100"))
        self.assertEqual(budget_bucket(row, w), "1-100")
        for change in (dict(eligible=1), dict(unpriced=2), dict(bucket="lag-only"),
                       dict(best=dict(best, nativeMs=1400)), dict(best=dict(best, atMs=1701))):
            with self.assertRaises(ValueError):
                budget_bucket(dict(row, gcdBudget=dict(row["gcdBudget"], **change)), w)

    def test_joint_unknown_targets(self):
        first = unknown_targets({"gcd": 5001, "cooldown": 4001}, 0)
        self.assertEqual(first["limit"], 5000)
        self.assertEqual(first["excess"], {"gcd": 1})
        self.assertEqual(first["remaining"]["geometry"], 0)
        self.assertEqual(unknown_targets({"gcd": 5000}, 0)["limit"], 4000)
        self.assertEqual(unknown_targets({"new": 3001}, 0)["limit"], 3000)
        self.assertEqual(unknown_targets({"gcd": 501}, 0)["limit"], 500)
        self.assertEqual(unknown_targets({"gcd": 500}, 0)["limit"], 0)
        self.assertEqual(unknown_targets({"gcd": 1}, 0)["limit"], 0)
        self.assertFalse(unknown_targets({}, 1)["complete"])
        self.assertTrue(unknown_targets({}, 0)["complete"])
        for bad in (-1, True, 1.5):
            with self.assertRaises(ValueError):
                unknown_targets({"gcd": bad}, 0)

    def test_swap_never_supplies_an_extra_press(self):
        old = window()
        option = old["options"][0]
        option["status"] = "unknown"
        option["constraints"][7]["state"] = "unknown"
        old["actual"].append(dict(actorId="a", selectedTargetId="b", spellId="2", atMs=5, line=8))
        new = deepcopy(old)
        refs = ["L8", "slot:a@5/2", "instead:a@5/1",
                "DB2:StartRecoveryCategory/2/133", "DB2:StartRecoveryCategory/1/133"]
        new["replacements"].append(dict(actorId="a", targetId="b", original="2", substitute="1",
                                        line=8, atMs=5, refs=refs))
        totals = defaultdict(Counter)
        compare_window(old, new, totals, {}, "sample")
        self.assertEqual(totals["paths"]["witnessedExchanges"], 1)
        self.assertEqual(totals["swapWhileUnknown"]["actions"], 1)
        self.assertEqual(totals["after"]["unknown"], 1)
        for ref in refs:
            new["replacements"][0]["refs"] = [x for x in refs if x != ref]
            with self.assertRaisesRegex(ValueError, "Unbound"):
                compare_window(old, new, defaultdict(Counter), {}, "sample")

    def test_removal_needs_history_and_self(self):
        w = window()
        row = w["options"][0]
        gate = dict(code="no-control-to-remove", key="break-mechanic", state="restricted",
                    refs=["a@1/1", "history:0", "L12"])
        row.update(kind="break-control", targetId="a", status="blocked", localChange=None,
                   constraints=[gate])
        validate(row, w)
        for change in [dict(kind="heal"), dict(targetId="b"), dict(localChange={}),
                       dict(constraints=[dict(gate, refs=["a@1/1", "L12", "history:1"])])]:
            with self.assertRaisesRegex(ValueError, "Invalid removal"):
                validate(dict(row, **change), w)

    def test_root_filter_needs_an_opening_reference(self):
        w = window()
        row = w["options"][0]
        gate = dict(code="root-only-follow-up", key="follow-up", state="restricted",
                    refs=["a@1/1", "history:0", "L12", "root:L7"])
        row.update(kind="break-control", targetId="a", status="blocked", constraints=[gate])
        with self.assertRaisesRegex(ValueError, "Unbound root"):
            validate(row, w)
        gate["refs"].append("L7")
        validate(row, w)

    def test_alternative_times_are_never_combined(self):
        w = window()
        o = w["options"][0]
        o["status"] = "unknown"
        o["constraints"][7]["state"] = "unknown"
        o["gapSets"] = [dict(firstMs=1, keys=["gcd"], slots=2),
                        dict(firstMs=3, keys=["range", "sight"], slots=1)]
        totals = defaultdict(Counter)
        compare_window(w, w, totals, {}, "sample")
        self.assertEqual(totals["afterGroups"], {"gcd": 1})
        self.assertEqual(totals["everySlot"], {})
        self.assertEqual(totals["singleFamilySlot"], {"gcd": 1, "geometry": 1})
        self.assertEqual(totals["minimumFamilies"], {"1": 1})
        for bad in [dict(firstMs=20), dict(slots=0), dict(keys=["range"]), dict(keys=[])]:
            other = deepcopy(w)
            other["options"][0]["gapSets"][0].update(bad)
            with self.assertRaises(ValueError):
                compare_window(w, other, defaultdict(Counter), {}, "sample")

    def test_group(self):
        self.assertEqual(groups(["sight", "range", "reach", "gcd"]), {"geometry", "gcd"})

    def test_mutations(self):
        for mutate in (
            lambda w: w["options"].clear(),
            lambda w: w["options"].append(w["options"][0]),
            lambda w: w["pressure"].update(attackers=5),
            lambda w: w["actual"].append({}),
            lambda w: w["options"][0].update(snapshotMs=20),
            lambda w: w["options"][0]["constraints"].pop(),
            lambda w: w["options"][0]["constraints"][0].update(state="unknown"),
            lambda w: w["options"][0]["constraints"][1].update(state="restricted", required=False),
            lambda w: w["chains"].append(dict(step={}, removed=[])),
            lambda w: w["replacements"].append(dict(refs=[])),
        ):
            w = window()
            mutate(w)
            with self.assertRaises(ValueError):
                compare_window(window(), w, defaultdict(Counter), {}, "x")

    def test_implicit_self_requires_unchanged_raw_press_and_direct_caster_route(self):
        w = window()
        o = w["options"][0]
        o.update(status="observed", firstObservedMs=1, targetId="a", spellId="45438",
                 implicitSelfLine=0, evidence=dict(refs=["L0"], level="observed"))
        w["actual"] = [dict(actorId="a", spellId="45438", selectedTargetId=None,
                            atMs=1, line=0, evidence=o["evidence"])]
        validate(o, w)
        for change in (dict(implicitSelfLine=1), dict(implicitSelfLine=False),
                       dict(targetId="b"), dict(spellId="2061"), dict(firstObservedMs=2)):
            with self.assertRaises(ValueError):
                validate(dict(o, **change), w)
        w["actual"][0]["selectedTargetId"] = "b"
        with self.assertRaises(ValueError):
            validate(o, w)

    def test_germination_keeps_selection_and_checks_the_whole_batch(self):
        w = window()
        o = w["options"][0]
        proof = dict(selected="Player-3", recipient="Player-2", originLine=0, grantLine=1, spentLine=3,
                     castLine=4, castMs=2, companionLine=5, companionMs=3, selectedAuraLine=6, selectedAuraMs=3)
        receipt = dict(pressLine=2, line=7, atMs=10, event="SPELL_AURA_APPLIED", spellId="155777",
                       germination=proof)
        o.update(actorId="Player-1", targetId="Player-2", spellId="155777", status="observed",
                 firstObservedMs=1, areaReceipt=receipt, evidence=dict(refs=["L2"], level="observed"))
        press = dict(actorId="Player-1", spellId="155777", selectedTargetId="Player-3",
                     atMs=1, line=2, evidence=o["evidence"])
        w.update(actual=[press], targetId=o["targetId"])
        validate(o, w)
        for change in (dict(selected="Player-4"), dict(recipient="Player-3"), dict(originLine=1),
                       dict(grantLine=2), dict(spentLine=4), dict(castLine=5), dict(castMs=4),
                       dict(companionLine=7), dict(companionMs=8), dict(selectedAuraLine=7),
                       dict(selectedAuraMs=2), dict(selectedAuraMs=20), dict(castMs=True)):
            with self.assertRaises(ValueError):
                validate(dict(o, areaReceipt=dict(receipt, germination=dict(proof, **change))), w)
        for actual in ([press, press], [dict(press, selectedTargetId="Player-4")],
                       [press, dict(press, spellId="774", atMs=3, line=5)]):
            with self.assertRaises(ValueError):
                validate(o, dict(w, actual=actual))
        with self.assertRaises(ValueError):
            validate(o, dict(w, options=[o, deepcopy(o)]))
        with self.assertRaises(ValueError):
            validate(dict(o, areaReceipt=dict(receipt, germination=None)), w)

    def test_link_binds_empty_press_summon_and_new_buff(self):
        w = window()
        o = w["options"][0]
        pet = dict(owner="Player-1", recipient="Player-2", creature="Creature-0-1-2-3-53006-00AB",
                   line=1, atMs=1)
        receipt = dict(pressLine=0, line=3, atMs=10, event="SPELL_AURA_APPLIED", spellId="325174", summon=pet)
        o.update(actorId=pet["owner"], targetId=pet["recipient"], kind="defensive", spellId="98008",
                 status="observed", firstObservedMs=1, areaReceipt=receipt, evidence=dict(refs=["L0"], level="observed"))
        press = dict(actorId=pet["owner"], spellId="98008", selectedTargetId=None, atMs=1, line=0, evidence=o["evidence"])
        w.update(actual=[press], targetId=pet["recipient"])
        validate(o, w)
        with self.assertRaises(ValueError):
            validate(o, dict(w, options=[o, deepcopy(o)]))
        for bad in (None, dict(pet, owner="Player-3"), dict(pet, recipient="Player-3"), dict(pet, line=0),
                    dict(pet, line=3), dict(pet, atMs=0), dict(pet, atMs=11), dict(pet, creature="Pet-1")):
            with self.assertRaises(ValueError):
                validate(dict(o, areaReceipt=dict(receipt, summon=bad)), w)
        for actual in ([press, press], [dict(press, selectedTargetId="Player-3")]):
            with self.assertRaises(ValueError):
                validate(o, dict(w, actual=actual))

    def test_area_activation_and_receipt_are_distinct(self):
        w = window()
        o = w["options"][0]
        receipt = dict(pressLine=0, line=3, atMs=10, event="SPELL_HEAL", spellId="64844")
        o.update(status="observed", firstObservedMs=1, spellId="64843",
                 areaReceipt=receipt, evidence=dict(refs=["L0"], level="observed"))
        w["actual"] = [dict(actorId="a", spellId="64843", selectedTargetId=None,
                            atMs=1, line=0, evidence=o["evidence"])]
        validate(o, w)
        for change in (dict(pressLine=1), dict(line=0), dict(atMs=20), dict(atMs=0),
                       dict(event="SPELL_PERIODIC_HEAL"), dict(spellId="64843")):
            with self.assertRaises(ValueError):
                validate(dict(o, areaReceipt=dict(receipt, **change)), w)
        with self.assertRaises(ValueError):
            validate(dict(o, targetId="a"), w)

    def test_area_refresh_requires_separate_ordered_and_same_button_evidence(self):
        w = window()
        w.update(fromMs=2500, anchorMs=2800, toMs=3200)
        o = w["options"][0]
        actor, target, peer = "Player-1", "Player-2", "Player-3"
        proof = dict(priorLine=10, priorMs=2100, peerLine=30, peerMs=3001, peerId=peer,
                     anchorLine=19, anchorMs=3000, anchorEvent="SPELL_CAST_START")
        r = dict(pressLine=20, line=31, atMs=3001, event="SPELL_AURA_REFRESH", spellId="48438", refresh=proof)
        o.update(actorId=actor, targetId=target, kind="heal", snapshotMs=3000, firstEvidenceMs=3000,
                 status="observed", firstObservedMs=3000, spellId="48438", areaReceipt=r,
                 evidence=dict(refs=["L20"], level="observed"))
        w["actual"] = [dict(actorId=actor, spellId="48438", selectedTargetId=None,
                            atMs=3000, line=20, evidence=o["evidence"])]
        validate(o, w)
        for edit in (dict(priorLine=20), dict(priorMs=2999), dict(peerLine=31),
                     dict(peerMs=3050), dict(peerId=target), dict(anchorLine=17),
                     dict(anchorEvent="SPELL_AURA_REMOVED"), dict(peerMs=3002)):
            with self.assertRaises(ValueError):
                validate(dict(o, areaReceipt=dict(r, refresh=dict(proof, **edit))), w)
        for edit in (dict(refresh=None), dict(event="SPELL_AURA_APPLIED"),
                     dict(atMs=3101), dict(spellId="1253593")):
            with self.assertRaises(ValueError):
                validate(dict(o, areaReceipt=dict(r, **edit)), w)
        with self.assertRaises(ValueError):
            validate(o, dict(w, actual=[dict(w["actual"][0], selectedTargetId=peer)]))
        with self.assertRaises(ValueError):
            validate(o, dict(w, actual=[*w["actual"], dict(w["actual"][0], spellId="33786", line=17)]))
        late = dict(r, atMs=13001, refresh=dict(proof, peerMs=13001, anchorMs=13000))
        with self.assertRaises(ValueError):
            validate(dict(o, firstObservedMs=13000, firstEvidenceMs=13000, snapshotMs=13000, areaReceipt=late),
                     dict(w, fromMs=12900, toMs=13200, actual=[dict(w["actual"][0], atMs=13000)]))

        void = dict(r, spellId="1253593", refresh=dict(proof, anchorLine=22, anchorMs=3001,
                                                       anchorEvent="SPELL_AURA_REMOVED"))
        shield = dict(o, kind="defensive", spellId="1253593", areaReceipt=void)
        check = dict(w, options=[shield], actual=[dict(w["actual"][0], spellId="1253593")])
        validate(shield, check)
        with self.assertRaises(ValueError):
            validate(shield, dict(check, toMs=3150))
        with self.assertRaises(ValueError):
            validate(dict(shield, areaReceipt=dict(void, refresh=dict(void["refresh"], peerLine=21))), check)

    def test_direct_heal_repeat_is_bound_without_changing_actual_or_observed(self):
        old = window()
        caster, target = "Player-1-A", "Player-1-B"
        old.update(fromMs=1980, anchorMs=3000, toMs=3200, targetId=target)
        action = old["options"][0]
        action.update(actorId=caster, targetId=target, spellId="8004", snapshotMs=2000,
                      firstEvidenceMs=2000, evidence=dict(level="bounded",
                          source="live-round-state", refs=[f"{caster}@2000/8004", f"{target}@2000"]))
        for gate in action["constraints"]:
            gate["refs"] = [f"{caster}@2000/8004", f"{target}@2000"]
        def stamp(line, at):
            return dict(line=line, atMs=at)
        first = dict(targetId=target, start=stamp(0, 1000), success=stamp(1, 1970), heal=stamp(2, 1971))
        second = dict(targetId=target, start=stamp(3, 2000), success=stamp(4, 2960), heal=stamp(5, 2962))
        series = dict(actorId=caster, spellId="8004", confirmedThroughMs=3065, closedBy=stamp(6, 3070),
                      first=first, second=second)
        new = dict(old, directHealRepeats=[series])
        totals = defaultdict(Counter)
        compare_window(old, new, totals, {}, "x")
        self.assertEqual(totals["paths"]["directHealRepeats"], 1)
        for bad in (dict(series, spellId="2061"),
                    dict(series, closedBy=stamp(5, 3070)),
                    dict(series, closedBy=stamp(6, 3200)),
                    dict(series, first=dict(first, heal=second["heal"])),
                    dict(series, second=dict(second, targetId="Player-1-C")),
                    dict(series, second=dict(second, start=first["start"])),
                    dict(series, second=dict(second, start=stamp(3, 1979))),
                    dict(series, second=dict(second, start=stamp(3, 2960))),
                    dict(series, second=dict(second, success=stamp(True, 2960))),
                    dict(series, second=dict(second, heal=stamp(5, 3200)))):
            with self.assertRaises(ValueError):
                compare_window(old, dict(old, directHealRepeats=[bad]), defaultdict(Counter), {}, "x")
        for invalid in (None, [], [series, series]):
            with self.assertRaises(ValueError):
                compare_window(old, dict(old, directHealRepeats=invalid), defaultdict(Counter), {}, "x")

    def test_observed_wrong_target(self):
        w = window()
        o = w["options"][0]
        o.update(status="observed", firstObservedMs=1)
        w["actual"] = [dict(actorId="a", spellId="1", selectedTargetId="c", atMs=1)]
        with self.assertRaisesRegex(ValueError, "Lost press"):
            validate(o, w)

    def test_real_shape_mutations_preserve_original(self):
        w = window()
        original = deepcopy(w)
        result = exercise(w["options"][0], w)
        self.assertEqual(len(result), 13)
        self.assertEqual(set(result.values()), {1})
        self.assertEqual(w, original)
        with patch("action_mutations.validate", return_value=None):
            with self.assertRaisesRegex(ValueError, "Undetected"):
                exercise(w["options"][0], w)

    def test_gate_binding(self):
        for mutate in (
            lambda o: o.update(actorId="changed"),
            lambda o: o.update(targetId="changed"),
            lambda o: o.update(spellId="other"),
            lambda o: o.update(snapshotMs=2, firstEvidenceMs=2),
            lambda o: o["constraints"][2].update(refs=[]),
            lambda o: o["constraints"][2].update(refs="a@1/1"),
            lambda o: o["constraints"].append(o["constraints"][0]),
        ):
            w = window()
            o = w["options"][0]
            mutate(o)
            with self.assertRaises(ValueError):
                validate(o, w)

    def test_cannot_promote_or_unbind_conditional_evidence(self):
        for change in (dict(level="observed"), dict(source="raw-press"), dict(refs=["a@1/1"]),
                       dict(refs=["a@1/1", "b@1", "b@1"]), dict(refs=["a@1/1", "b@1", "L4"])):
            w = window()
            o = w["options"][0]
            o["evidence"].update(change)
            with self.assertRaisesRegex(ValueError, "Detached"):
                validate(o, w)

    def test_optional_inputs(self):
        w = window()
        w["options"][0]["constraints"][6].update(state="unknown", required=False)
        validate(w["options"][0], w)

    def test_refusal_evidence(self):
        one = dict(index=0, actor="u", spell="467307", ms=100, line=5, reason="尚未恢复",
                   unavailable=None, repeat=False, cooldown={"state": "on-cooldown-modeled"},
                   gcd={"required": True, "state": "unknown"}, cast=None, controls=[],
                   locks=[{"id": "147362"}], nearby=[dict(kind="automatic", gapMs=10)])
        data = dict(available=True, total=1, rows=[one])
        counts = Counter()
        pair_refusals(None, data, counts)
        self.assertEqual((counts["timer"], counts["school"], counts["automatic"], counts["filtered"]),
                         (1, 1, 1, 0))
        self.assertEqual(counts["group/otherRestriction"], 1)
        proof = dict(firstLineIndex=0, firstMs=100, firstTarget="Player-2", secondTarget="Player-3",
                     auraId="589", firstAuraLineIndex=1, firstAuraMs=101, secondAuraLineIndex=3, secondAuraMs=1100)
        event = dict(kind="rapid-success", gapMs=100, id="589", lineIndex=2, rapid=proof)
        rapid = dict(one, cooldown={"state": "unknown"}, actor="Player-1", line=5, ms=1200, locks=[], nearby=[event])
        first = dict(lineIndex=0, sampleLineIndex=1, ms=100, sampleMs=101, before=80, after=60, net=20)
        second = dict(first, lineIndex=2, sampleLineIndex=3, ms=1100, sampleMs=1150)
        drops = dict(target="Player-2", type=0, max=100, first=first, second=second)
        folded = dict(kind="copy-or-duplicate", id=one["spell"], lineIndex=2, gapMs=100)
        def check_drop(e):
            result = Counter()
            pair_refusals(None, dict(data, rows=[dict(rapid, nearby=[e])]), result)
            return result
        self.assertEqual(check_drop(folded), check_drop(dict(folded, resourceDrops=drops)))
        for bad in (dict(drops, target="Pet-2"), dict(drops, first=dict(first, net=21)),
                    dict(drops, second=dict(second, sampleLineIndex=4)),
                    dict(drops, second=dict(second, sampleMs=1200))):
            with self.assertRaises(ValueError):
                check_drop(dict(folded, resourceDrops=bad))
        for bad in (dict(folded, id="589"), dict(folded, kind="press")):
            with self.assertRaises(ValueError):
                check_drop(dict(bad, resourceDrops=drops))
        audit = Counter()
        pair_refusals(None, dict(data, rows=[rapid]), audit)
        self.assertEqual((audit["rapidSuccess"], audit["filtered"], audit["press"], audit["group/contextOnly"]),
                         (1, 1, 0, 1))
        for invalid in (dict(event, kind="press"), dict(event, rapid=None), dict(event, lineIndex=1),
                        dict(event, rapid=dict(proof, secondAuraLineIndex=4)),
                        dict(event, rapid=dict(proof, secondAuraMs=1200)),
                        dict(event, rapid=dict(proof, secondTarget="Player-2"))):
            with self.assertRaises(ValueError):
                pair_refusals(None, dict(data, rows=[dict(rapid, nearby=[invalid])]), Counter())
        direct = dict(firstLineIndex=0, firstMs=100, firstTarget="Player-2", secondTarget="Player-3",
                      firstReceipt=dict(event="SPELL_MISSED", lineIndex=1, ms=101),
                      secondReceipt=dict(event="SPELL_DAMAGE", lineIndex=3, ms=1100))
        def check_direct(receipts, spell_id="589"):
            row = dict(rapid, nearby=[dict(event, id=spell_id, rapid=receipts)])
            pair_refusals(None, dict(data, rows=[row]), Counter())

        check_direct(direct)
        with self.assertRaises(ValueError):
            check_direct(direct, "589oops")
        for invalid in (dict(direct, auraId="589"), dict(direct, secondReceipt=None),
                        dict(direct, secondReceipt=dict(direct["secondReceipt"], ms=1200)),
                        dict(direct, firstReceipt=dict(direct["firstReceipt"], lineIndex=2)),
                        dict(direct, firstReceipt=dict(direct["firstReceipt"], event="SWING_DAMAGE"))):
            with self.assertRaises(ValueError):
                check_direct(invalid)
        context = dict(state="ready-modeled", readyMs=100, previous=10, pool="467307",
                       sibling=dict(id="107428", ms=80, lineIndex=2))
        sample = dict(one, cooldown=context, nearby=[], locks=[])
        audit = Counter()
        pair_refusals(None, dict(data, rows=[sample]), audit)
        self.assertEqual((audit["displaySlack"], audit["sharedChargeContext"], audit["group/unexplained"]),
                         (1, 1, 1))
        stock = dict(kind="recharge", paidMs=10, sinceMs=99, capacity=2, charges=1, withoutRateReadyMs=250)
        def classify(proof, **kwargs):
            report = Counter()
            row = dict(sample, cooldown=dict(context, rateStock=proof), **kwargs)
            pair_refusals(None, dict(data, rows=[row]), report)
            return report
        rooted = classify(stock, controls=[dict(self=False, other=False)])
        self.assertEqual((rooted["rateStock/recharge"], rooted["rateCheck/gcdUnknown"],
                          rooted["group/unexplained"], rooted["displaySlack"]), (1, 1, 1, 1))
        self.assertEqual(classify(stock, controls=[dict(self=True, other=True)])["rateCheck/restricted"], 1)
        self.assertEqual(classify(stock, cast={"id": "17"})["rateCheck/casting"], 1)
        self.assertEqual(classify(stock, repeat=True)["rateCheck/repeat"], 1)
        held = dict(stock, kind="retained", sinceMs=10)
        self.assertEqual(classify(held)["rateStock/retained"], 1)
        for bad in (None, dict(stock, kind="ready"), dict(stock, paidMs=9), dict(stock, sinceMs=100),
                    dict(stock, sinceMs=9), dict(stock, withoutRateReadyMs=99), dict(held, capacity=1),
                    dict(held, sinceMs=11), dict(stock, charges=True), dict(stock, charges=3)):
            with self.assertRaises(ValueError):
                classify(bad)
        context["readyMs"] = 99
        audit = Counter()
        pair_refusals(None, dict(data, rows=[sample]), audit)
        self.assertEqual(audit["displaySlack"], 0)
        context["sibling"]["ms"] = 100
        with self.assertRaises(ValueError):
            pair_refusals(None, dict(data, rows=[sample]), Counter())
        for broken in (None, dict(data, total=0), dict(data, rows=[dict(one, spell="17")]),
                       dict(data, available=False), dict(data, rows=[one, one], total=2)):
            with self.assertRaises(ValueError):
                pair_refusals(data, broken, Counter())

    def test_feign_context(self):
        proof = dict(spell="5384", kind="SPELL_AURA_APPLIED", auraId="202748", source="Player-1",
                     beneficiary="Player-1", ms=1000, durationMs=20000, rosterLineIndex=1, lineIndex=2)

        def count(activation, ms=1076, spell="5384", state="unknown"):
            row = dict(index=0, actor="Player-1", spell=spell, ms=ms, line=4, reason="尚未恢复",
                       unavailable=None, repeat=False, cooldown=dict(state=state, activation=activation),
                       gcd=dict(required=False, state="unknown"), cast=None, controls=[], locks=[], nearby=[])
            audit = Counter()
            pair_refusals(None, dict(available=True, total=1, rows=[row]), audit)
            return audit

        audit = count(proof)
        self.assertEqual((audit["feignContext"], audit["group/contextOnly"], audit["timer"],
                          audit["repeat"], audit["press"], audit["filtered"]), (1, 1, 0, 0, 0, 0))
        self.assertEqual(count(proof, state="on-cooldown-modeled")["group/timerOnly"], 1)
        for bad in (None, dict(proof, beneficiary="Player-2"), dict(proof, source="Player-2"),
                    dict(proof, auraId="5384"), dict(proof, kind="SPELL_AURA_REFRESH"),
                    dict(proof, rosterLineIndex=2), dict(proof, lineIndex=3), dict(proof, durationMs=None)):
            with self.assertRaises(ValueError):
                count(bad)
        for ms in (999, 1005, 20500, 21000):
            with self.assertRaises(ValueError):
                count(proof, ms)
        with self.assertRaises(ValueError):
            count(proof, spell="17")

    def test_conditional_pool_history_is_context_only(self):
        evidence = dict(actor="Player-1", spell="36554", categoryId="1206",
                        capacity=2, rechargeMs=24000, rosterLineIndex=1,
                        presses=[dict(lineIndex=2, ms=2000), dict(lineIndex=3, ms=5000)])

        def count(proof, state="unknown", repeat=False):
            row = dict(index=0, actor="Player-1", spell="36554", ms=6500, line=6,
                       reason="尚未恢复", unavailable=None, repeat=repeat,
                       cooldown=dict(state=state, poolHistory=proof),
                       gcd=dict(required=False, state="unknown"), cast=None, controls=[],
                       locks=[], nearby=[])
            audit = Counter()
            pair_refusals(None, dict(available=True, total=1, rows=[row]), audit)
            return audit

        result = count(evidence)
        self.assertEqual((result["conditionalPoolContext"], result["group/contextOnly"],
                          result["timer"], result["repeat"], result["press"]), (1, 1, 0, 0, 0))
        self.assertEqual(count(evidence, state="on-cooldown-modeled")["group/timerOnly"], 1)
        for bad in (None, dict(evidence, capacity=1), dict(evidence, rosterLineIndex=2),
                    dict(evidence, spell="5394"), dict(evidence, actor="Player-2"),
                    dict(evidence, presses=evidence["presses"][::-1]),
                    dict(evidence, presses=[evidence["presses"][0], dict(lineIndex=5, ms=5000)]),
                    dict(evidence, presses=[evidence["presses"][0], dict(lineIndex=3, ms=6500)])):
            with self.assertRaises(ValueError):
                count(bad)
        with self.assertRaises(ValueError):
            count(evidence, repeat=True)

    def test_pet_execution_and_command_are_independent_context(self):
        execution = dict(source="Pet-1", target="Player-2", spell="19647", ms=4000, lineIndex=2)
        command = dict(source="Player-1", target="Player-2", spell="119910", ms=4001, lineIndex=3)
        evidence = dict(owner="Player-1", commandSpell="119910", rosterLineIndex=1,
                        windowMs=23500, execution=execution)

        def count(proof, state="unknown", repeat=False):
            row = dict(index=0, actor="Player-1", spell="119910", ms=4505, line=6,
                       reason="尚未恢复", unavailable=None, repeat=repeat,
                       cooldown=dict(state=state, petHistory=proof),
                       gcd=dict(required=False, state="unknown"), cast=None, controls=[], locks=[], nearby=[])
            audit = Counter()
            pair_refusals(None, dict(available=True, total=1, rows=[row]), audit)
            return audit

        bare = count(evidence)
        paired = count(dict(evidence, command=command))
        self.assertEqual((bare["petExecutionContext"], bare["petCommandContext"], bare["group/contextOnly"],
                          bare["timer"], bare["repeat"], bare["press"]), (1, 0, 1, 0, 0, 0))
        self.assertEqual((paired["petExecutionContext"], paired["petCommandContext"],
                          paired["group/contextOnly"]), (1, 1, 1))
        # Either event can lead. A shared timestamp still needs distinct lines.
        for cmd_line, cmd_ms in ((2, 3999), (2, 4000), (4, 4000), (4, 4001)):
            with self.subTest(cmd_line=cmd_line, cmd_ms=cmd_ms):
                proof = dict(evidence, execution=dict(execution, lineIndex=3),
                             command=dict(command, lineIndex=cmd_line, ms=cmd_ms))
                self.assertEqual(count(proof), paired)
        for cmd_line, cmd_ms in ((2, 4001), (4, 3999), (3, 3999), (3, 4000), (3, 4001)):
            with self.subTest(cmd_line=cmd_line, cmd_ms=cmd_ms):
                proof = dict(evidence, execution=dict(execution, lineIndex=3),
                             command=dict(command, lineIndex=cmd_line, ms=cmd_ms))
                with self.assertRaisesRegex(ValueError, "Invalid pet command chronology"):
                    count(proof)
        self.assertEqual(count(evidence, state="on-cooldown-modeled")["group/timerOnly"], 1)
        for bad in (None, dict(evidence, owner="Player-2"), dict(evidence, commandSpell="132409"),
                    dict(evidence, command=command, execution=dict(execution, source="Player-1")),
                    dict(evidence, execution=dict(execution, spell="119910")),
                    dict(evidence, execution=dict(execution, lineIndex=5)),
                    dict(evidence, command=None),
                    dict(evidence, command=dict(command, lineIndex=2)),
                    dict(evidence, command=dict(command, target="Player-3")),
                    dict(evidence, command=dict(command, ms=4005)),
                    dict(evidence, command=dict(command, ms=3499))):
            with self.assertRaises(ValueError):
                count(bad)
        with self.assertRaises(ValueError):
            count(evidence, repeat=True)

    def test_product_and_controls(self):
        view = dict(identity="v", archive="a", key="v", start=0, owner="a",
                    digest=dict(prompt="p"), counts={}, findings=[],
                    alternatives=dict(windows=[window()], cacheReads={}, pressChecks=dict(counts={}, conflicts=[]),
                                      actionChecks=dict(counts={}, leads=[]), mitigation=dict(counts={}, results=[])))
        run = dict(run="r", views=[dict(identity="v", path="p")], sources=[dict(id="s", file="f", hash="a")],
                   stats=dict(windows=1, options=dict(conditional=1)))

        def read(new, *, exact=False):
            with patch("action_gate.load", side_effect=[view, new]):
                return compare(run, dict(run, sources=[dict(id="new", file="f", hash="a")]), StringIO(), exact=exact)
        with self.assertRaisesRegex(ValueError, "Different archives"):
            compare(run, dict(run, sources=[dict(id="s", file="f", hash="b")]), StringIO())
        self.assertEqual(read(view)["paired"]["actions"], 1)
        self.assertEqual(read(view, exact=True)["paired"]["actions"], 1)
        touched = deepcopy(view)
        touched["alternatives"]["cacheReads"]["additional"] = 1
        self.assertEqual(read(touched)["paired"]["actions"], 1)
        with self.assertRaisesRegex(ValueError, "Changed alternatives"):
            read(touched, exact=True)
        for k in ("digest", "counts", "findings", "owner"):
            with self.assertRaises(ValueError):
                read(dict(view, **{k: None}))
        changed = deepcopy(view)
        changed["alternatives"]["actionChecks"]["counts"]["not-ready/both-clear"] = 1
        with self.assertRaisesRegex(ValueError, "Missing control"):
            read(changed)


if __name__ == "__main__":
    main()
