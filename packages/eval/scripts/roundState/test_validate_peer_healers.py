import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from peers import FOLDS, fold_of
from validate_peer_healers import Window, read_capture, validate


def cohort():
    for band, party_hp in enumerate((40, 80)):
        for fold in range(FOLDS):
            names = (
                f"band{band}-fold{fold}-player{i}" for i in range(1000)
                if fold_of(f"band{band}-fold{fold}-player{i}") == fold
            )
            for example, player in zip(range(10), names):
                yield Window(
                    archive=f"archive-{player}",
                    start=1_800_000_000_000,
                    player=player,
                    roster=frozenset([player, *(f"{player}-peer{i}" for i in range(5))]),
                    rating=2150,
                    spec="65",
                    time=10,
                    party_min_hp=party_hp,
                    outcome=example < (7 if band == 0 else 3),
                )


class ValidatePeerHealers(unittest.TestCase):
    def test_publishes_hp_bands_only_when_both_beat_the_pooled_baseline(self):
        cells, report = validate(list(cohort()))
        self.assertEqual([cell["partyHealth"] for cell in cells], ["atMost60", "over60"])
        self.assertEqual([cell["ratePct"] for cell in cells], [70, 30])
        self.assertTrue(all(cell["role"] == "healer" for cell in cells))
        self.assertLess(report["split_minus_pooled_brier"], 0)
        for fold in report["folds"]:
            self.assertEqual(fold["overlapping_roster_guids"], 0)
            self.assertEqual(fold["overlapping_archives"], 0)

    def test_retains_the_pooled_cell_when_one_outcome_is_too_rare(self):
        from dataclasses import replace
        rows = [replace(row, outcome=False) if row.party_min_hp > 60 else row
                for row in cohort()]
        cells, report = validate(rows)
        self.assertEqual([cell["partyHealth"] for cell in cells], ["all"])
        self.assertFalse(report["cohorts"]["over60"]["pass"])

    def test_shared_opponents_do_not_cross_the_holdout_split(self):
        from dataclasses import replace
        rows = [replace(row, roster=frozenset(list(row.roster) + ["shared-opponent"]))
                for row in cohort()]
        cells, report = validate(rows)
        self.assertEqual(cells, [])
        self.assertEqual(report["cohorts"]["all"]["held_out"]["characters"], 0)
        self.assertEqual(report["cohorts"]["all"]["production"]["characters"], 100)

    def test_duplicate_perspectives_do_not_inflate_witness_count(self):
        rows = list(cohort())[:7]
        cells, report = validate(rows * 10)
        self.assertEqual(cells, [])
        self.assertEqual(report["cohorts"]["all"]["production"]["characters"], 7)

    def test_input_dedup_and_incomplete_capture(self):
        with TemporaryDirectory() as temp:
            path = Path(temp)
            window = {
                "start": 1794000000000,
                "player": "a",
                "roster": ["a", "b", "c", "d", "e", "f"],
                "rating": 2100,
                "spec": "105",
                "time": 6.5,
                "partyMinHp": 42,
                "outcome": False,
            }
            records = [dict(archive=archive, rounds=1, verifiedRecorder=1,
                            eligibleRating=1, windows=[window])
                       for archive in ["a.txt", "b.txt"]]
            (path / "capture-0.jsonl").write_text(
                "\n".join(json.dumps(record) for record in records) + "\n"
            )
            rows, counts, complete = read_capture(path, 3)
            self.assertFalse(complete)
            self.assertEqual(len(rows), 1)
            self.assertEqual(counts["duplicate_windows"], 1)
            self.assertTrue(read_capture(path, 2)[2])


if __name__ == "__main__":
    unittest.main()
