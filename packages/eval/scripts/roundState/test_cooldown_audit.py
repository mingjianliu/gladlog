import unittest
from dataclasses import replace
from pathlib import Path
from tempfile import TemporaryDirectory

from cooldown_audit import (
    Entry, delayed_batch_near, kit_from_context, model_status, raw_witnesses, read_epoch,
    static_sequential_ready, static_status,
)


class CooldownAuditTests(unittest.TestCase):
    def test_signed_and_unsigned_raw_timestamps(self):
        self.assertEqual(read_epoch("12/13/2026 01:00:00.013-5  ARENA_MATCH_START,")[0],
                         read_epoch("12/13/2026 06:00:00.0131  ARENA_MATCH_START,")[0])

    def test_raw_witnesses_check_character_time_and_spell(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "arena"
            path.write_text(
                "12/13/2026 01:00:00.000-5  ARENA_MATCH_START,1\n"
                '12/13/2026 01:00:02.015-5  SPELL_CAST_SUCCESS,Player-1,"Caster",0,0,0,nil,0,0,'
                '336126,"Medallion"\n'
                "12/13/2026 01:01:00.000-5  ARENA_MATCH_START,1\n"
            )
            start = read_epoch("12/13/2026 01:00:00.000-5  ARENA_MATCH_START,")[0]
            exact = (start, 1, "Player-1", "336126", start + 2015)
            wrong = (start, 1, "Player-2", "336126", start + 2015)
            self.assertEqual(raw_witnesses(path, {exact, wrong}),
                             {(start, "Player-1", "336126", start + 2015): 2})

    def test_gaps_only_flag_witnesses_inside_the_following_dense_batch(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "arena"
            first = "12/13/2026 01:00:00.000-5  SPELL_DAMAGE,x\n"
            burst = "12/13/2026 01:00:12.047-5  SPELL_DAMAGE,x\n" * 110
            late = "12/13/2026 01:00:17.300-5  SPELL_CAST_SUCCESS,x\n"
            path.write_text(first + burst + late)
            self.assertEqual(delayed_batch_near(path, 49), {
                "gap_ms": 12047, "burst_rows_in_100ms": 110, "witness_ms_after_resume": 0,
            })
            self.assertIsNone(delayed_batch_near(path, 112))

    def test_static_two_charge_queue_preserves_second_charge(self):
        self.assertIsNone(static_sequential_ready((10_000,), 45_000, 2))
        self.assertEqual(static_sequential_ready((10_000, 18_000), 45_000, 2), 55_000)
        self.assertEqual(static_sequential_ready((10_000, 18_000, 28_000), 45_000, 2), 73_000)

    def test_modeled_unknown_and_margin_are_not_credited_as_ready(self):
        entry = Entry("p", "spell", "1", 10_000, 10, 10_000, 1, (0,), 9500,
                      "on-cooldown-modeled", 11_000, "model")
        self.assertEqual(model_status(entry), "contradicted")
        self.assertEqual(model_status(replace(entry, model_state="unknown")), "unknown")
        self.assertEqual(model_status(replace(entry, model_ready_ms=None)), "unknown")
        self.assertEqual(model_status(replace(entry, model_ready_ms=10_500)), "not_contradicted")
        self.assertEqual(static_status(10_500, 10_000), "not_contradicted")

    def test_kit_reads_upper_bound_and_charge_cap(self):
        self.assertEqual(kit_from_context(
            '<unit id="1" name="Player">\n <cooldowns>Blur [45–60s, 2 Charges, lasts 10s], '
            'Kick [24s]</cooldowns>\n</unit>'
        ), {"Player": {"Blur": (60_000, 2), "Kick": (24_000, 1)}})


if __name__ == "__main__":
    unittest.main()
