import unittest
from dataclasses import replace

from peers import (
    MEDALLION, OWNED_BASIS, Opportunity, average_precision, distance,
    neighbors, no_overlap, opportunities, owner_ratings,
)


def opportunity(file_index=1, player="a", roster=frozenset("abcdef"), archive="match-a"):
    return Opportunity(file_index, archive, player, roster, "Arms Warrior", False, 2210,
                       8.0, 85, 80, 15, False, "stun", "Storm Bolt", 7800, 12, False, None)


def round_fixture(press_at=None):
    start = 100_000
    players = [
        {"name": n, "id": n, "side": int(i >= 3), "spec": "test", "healer": i % 3 == 1}
        for i, n in enumerate("abcdef")
    ]
    frames = []
    for tick in range(25):
        t = tick / 2
        now = start + tick * 500
        states = []
        for p in players:
            spent = p["id"] == "a" and press_at is not None and now >= start + press_at
            cc = [{"source": "d", "id": "1", "name": "Storm Bolt", "from": start + 7750}]
            states.append({
                "hp": 90, "sampleMs": now, "sampleLine": tick, "maxHp": 100,
                "damage": 20, "dead": False,
                "controls": cc if 8 <= t <= 10 and p["id"] == "a" else [],
                "cooldowns": [{"id": MEDALLION, "basis": "spent" if spent else OWNED_BASIS,
                               "pressMs": start + press_at if spent else None}],
            })
        frames.append({"t": t, "units": states})
    return {"start": start, "players": players, "frames": frames}


class PeersTests(unittest.TestCase):
    def test_personal_rating_and_lobby_rating_are_separate(self):
        text = ("Spec: test | Bracket: Rated Solo Shuffle | Result: Win\n"
                "Lobby matchmaking rating (MMR): 2300 / 2300\nyour personal rating in this bracket is 1999")
        self.assertEqual(owner_ratings(text), ("Rated Solo Shuffle", 1999))
        self.assertEqual(owner_ratings(text.split("\nyour")[0]), ("Rated Solo Shuffle", None))

    def test_excludes_any_overlapping_character_or_same_archive(self):
        test = opportunity()
        shares_opponent = opportunity(2, "x", frozenset("xyzfde"), "match-b")
        same_source = opportunity(3, "x", frozenset("xyzpqr"))
        clean = opportunity(4, "p", frozenset("xyzpqr"), "match-c")
        self.assertEqual(no_overlap([test, shares_opponent, same_source, clean], [test]), [clean])

    def test_neighbor_pool_counts_one_window_per_character_and_archive(self):
        test = opportunity()
        pool = [
            opportunity(2, "g", frozenset("ghijkl"), "b"),
            opportunity(3, "g", frozenset("ghijkl"), "c"),
            opportunity(4, "h", frozenset("ghijkl"), "b"),
            replace(opportunity(5, "i", frozenset("ghijkl"), "d"), healer=True),
            opportunity(6, "j", frozenset("ghijkl"), "e"),
        ]
        picked = neighbors(test, pool)
        self.assertEqual([r.index for _, r in picked], [2, 6])

    def test_future_success_changes_label_and_not_prefix_features(self):
        no_cast = opportunities(1, "file", "a", round_fixture(), 2200, {"1": "stun"})
        pressed = opportunities(1, "file", "a", round_fixture(10_200), 2200, {"1": "stun"})
        self.assertEqual(len(no_cast), 1)
        self.assertEqual(len(pressed), 1)
        self.assertTrue(pressed[0].outcome)
        self.assertEqual(pressed[0].time, 8.0)
        self.assertEqual(no_cast[0], replace(pressed[0], outcome=False, press_time=None))
        later = opportunities(1, "file", "a", round_fixture(11_100), 2200, {"1": "stun"})
        self.assertFalse(later[0].outcome)

    def test_ap_ties_do_not_depend_on_input_order(self):
        self.assertEqual(average_precision([1, 0], [0.2, 0.2]), 0.5)
        self.assertEqual(average_precision([0, 1], [0.2, 0.2]), 0.5)
        self.assertEqual(average_precision([0, 1], [0.2, 0.8]), 1)

    def test_expanded_distance_describes_healer_control_and_pressure(self):
        base = opportunity()
        expanded = replace(base, healer_cc=True, damage_pct=50)
        self.assertEqual(distance(base, expanded, False), 0)
        self.assertGreater(distance(base, expanded, True), 0)


if __name__ == "__main__":
    unittest.main()
