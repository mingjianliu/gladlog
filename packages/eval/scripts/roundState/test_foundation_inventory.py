import json
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase, main

from foundation_inventory import bracket, checked_views, independent, route


class TestFoundation(TestCase):
    def test_shared_form_is_a_cooldown_gap(self):
        gate = dict(key="cooldown", code="shared-form-unverified")
        self.assertEqual(route(gate, {"cooldown"}), "model-or-modifier")
        self.assertEqual(route(dict(gate, key="new"), set()), "unattributed")

    def test_recipient_and_effect_gaps_stay_separate(self):
        for key, code, reason in [
            ("effect", "health-amount-unverified", "unverified-heal-amount"),
            ("target", "hostile-anchor", "missing-enemy-selection"),
            ("target", "area-recipient-control", "recipient-under-control"),
        ]:
            self.assertEqual(route(dict(key=key, code=code), {key}), reason)
            self.assertEqual(route(dict(key="new", code=code), {key}), "unattributed")

    def test_ambiguous_gcd_history_does_not_prove_an_extra_input(self):
        for code in ["gcd-proc-repeat", "gcd-control-release"]:
            self.assertEqual(route(dict(key="gcd", code=code), {"gcd"}), "queue-unobserved")
            self.assertEqual(route(dict(key="new", code=code), set()), "unattributed")

    def test_both_sides_need_same_reason(self):
        before = dict(offsetMs=-79, reason="sight")
        after = dict(offsetMs=63, reason="sight")
        self.assertEqual(bracket([after, before]), ["sight"])
        for hit in [dict(after, reason="motion"), dict(after, offsetMs=0), before]:
            self.assertFalse(bracket([hit, before]))

    def test_exclusion_requires_disjoint_bytes_and_view(self):
        run = dict(views=[dict(identity="v")], sources=[dict(hash="a")])
        independent(run, [dict(views=[dict(identity="y")], sources=[dict(hash="b")])])
        for change in [dict(views=[]), dict(sources=[])]:
            with self.assertRaisesRegex(ValueError, "Repeated"):
                independent(run, [dict(run, **change)])

    def test_gate_combinations_are_not_one_cause(self):
        step = dict(key="follow-up")
        self.assertEqual(route(step, {"break-mechanic"}), "upstream-control")
        self.assertEqual(route(step, set()), "no-supported-next-step")
        self.assertEqual(route(dict(key="new"), set()), "unattributed")

    def test_distinguish_missing_model_from_unobserved_application(self):
        for code, label in [("unmatched", "replay-alignment"), ("lockout", "opening-lockout"),
                            ("possible-hidden-use", "aura-without-press")]:
            self.assertEqual(route(dict(key="cooldown", code=code), set()), label)
            self.assertEqual(route(dict(key="new", code=code), set()), "unattributed")
        self.assertEqual(route(dict(key="reach", code="area-coverage-unresolved"), set()),
                         "area-placement-or-coverage")
        self.assertEqual(route(dict(key="reach", reason="new"), set()), "unattributed")
        self.assertEqual(route(dict(key="resource", reason="new"), set()), "unattributed")

    def test_no_decoding_from_english_or_localized_labels(self):
        for key, code, label in [
            ("reach", "unmodeled-target", "unmodeled-target"),
            ("reach", "missing-rescue-model", "missing-rescue-model"),
            ("resource", "below-prior-cost", "resource-cost-or-regeneration"),
        ]:
            for text in ("", "数据不足", "Unmodeled targeting or area footprint"):
                self.assertEqual(route(dict(key=key, code=code, reason=text), set()), label)
                self.assertEqual(route(dict(key=key, reason=text), set()), "unattributed")
        self.assertEqual(route(dict(key="reach", code="area-coverage-unresolved",
                                    areaGap="aura-branch"), set()), "area-aura-branch")

    def test_corrupt_missing_duplicate_or_misassigned(self):
        with TemporaryDirectory() as folder:
            root = Path(folder)
            cache = root / "cache" / "s"
            cache.mkdir(parents=True)
            view = dict(identity="v", key="x", digest=dict(output=1), archive="h")
            data = json.dumps(view).encode()
            row = dict(identity="v", name="v.json", key="x", checksum=sha256(data).hexdigest())
            stamp = dict(id="s", hash="h", views=[row])
            run = dict(sources=[dict(id="s", hash="h")], views=[view])
            (cache / "v.json").write_bytes(data)

            def check(record, collection):
                (cache / "complete.json").write_text(json.dumps(record))
                return list(checked_views(root, collection))

            self.assertEqual(check(stamp, run), [view])
            for bad in [[], [row, row], [dict(row, checksum="bad")], [dict(row, key="y")]]:
                with self.assertRaises(ValueError):
                    check(dict(stamp, views=bad), run)
            with self.assertRaises(ValueError):
                check(stamp, dict(run, views=[view, dict(view, identity="extra")]))


if __name__ == "__main__":
    main()
