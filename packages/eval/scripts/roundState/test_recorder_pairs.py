from unittest import TestCase, main
from unittest.mock import patch

from recorder_pairs import align, compare, in_span


def view(owner, *events):
    return dict(owner=owner, identity=owner, stated=100, cut=500, players=list("abcdef"), casts=list(events))


class RecorderPairs(TestCase):
    def test_span_does_not_modify_raw_evidence(self):
        v = view("a", *(("a", "17", "t", t, i) for i, t in enumerate([-1, 0, 500, 501])))
        self.assertEqual([e[3] for e in in_span(v)], [0, 500])
        self.assertEqual(len(v["casts"]), 4)

    def test_target_is_not_a_matching_key(self):
        a = view("a", ("a", "17", "dest", 300, 1), ("b", "18", "000", 400, 2))
        b = view("b", ("a", "17", "other", 100, 12), ("b", "18", "dest", 200, 13))
        out = align(a, b, 0)
        self.assertEqual(out["offsetMs"], 200)
        self.assertEqual(out["counts"], {"disagree": 1, "one-target-missing": 1})

    def test_never_pair_ambiguous_spends(self):
        a = view("a", ("a", "17", "t", 1, 1), ("a", "17", "t", 2, 2), ("b", "1", "0", 10, 3))
        b = view("b", ("a", "17", "t", 1, 11), ("c", "17", "t", 1, 12), ("b", "1", None, 10, 13))
        self.assertEqual(align(a, b, 1)["counts"], {
            "left-ambiguous": 2, "right-ambiguous": 1, "right-only": 1, "both-targets-missing": 1})
        self.assertEqual(align(a, b, 0)["counts"]["agree"], 1)
        self.assertEqual(align(a, view("b"), 0)["state"], "no-clock-anchors")

    def test_cross_group_identity_and_opportunity(self):
        a, b = view("a"), view("b")
        with patch("recorder_pairs.read_rows", side_effect=[({"a": a}, "v"), ({"b": b}, "v")]):
            result = compare([("x", 1), ("y", 1)], 5, [0])
            self.assertEqual(result["coverage"]["between-groups"], 1)
            self.assertEqual(result["totals"][0]["no-clock-anchors"], 1)
        with patch("recorder_pairs.read_rows", return_value=({"a": a}, "v")):
            with self.assertRaisesRegex(ValueError, "Overlapping"):
                compare([("x", 1), ("y", 1)], 5, [0])


if __name__ == "__main__":
    main()
