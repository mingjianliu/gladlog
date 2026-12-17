#!/usr/bin/env python3
"""Validate and optionally merge new healer cells into the peer table.

First run capture_peers.ts on the local public Solo Shuffle download with each
shard. Supply the resulting directory, expected archive count and a report path.
The optional table path is touched only when a healer cell passes validation.
The report contains aggregate diagnostics only.
"""
import argparse
from collections import Counter
from dataclasses import dataclass
from datetime import datetime, timezone
from hashlib import sha256
import json
from math import sqrt
from pathlib import Path
from statistics import mean

from peers import FOLDS, fold_of, MIN_RATING
from publish_peers import MIN_CHARACTERS, MIN_OUTCOME_CHARACTERS


BANDS = ("atMost60", "over60", "all")


@dataclass(frozen=True)
class Window:
    archive: str
    start: int
    player: str
    roster: frozenset[str]
    rating: int
    spec: str
    time: float
    party_min_hp: float
    outcome: bool

    def key(self):
        return self.start, self.player, self.roster, self.time


def read_capture(directory, expected_archives):
    seen = set()
    unique = {}
    counts = Counter(archives=0, raw_windows=0, duplicate_windows=0,
                     parse_errors=0, rounds=0, verifiedRecorder=0, eligibleRating=0)
    for shard in sorted(directory.glob("capture-*.jsonl")):
        with shard.open() as stream:
            for line in stream:
                record = json.loads(line)
                archive = record["archive"]
                if archive in seen:
                    raise ValueError("duplicate capture archive")
                seen.add(archive)
                counts["archives"] += 1
                counts["parse_errors"] += int("error" in record)
                for field in ("rounds", "verifiedRecorder", "eligibleRating"):
                    counts[field] += record[field]
                for item in record["windows"]:
                    row = Window(
                        archive, item["start"], item["player"], frozenset(item["roster"]),
                        item["rating"], item["spec"], item["time"], item["partyMinHp"],
                        item["outcome"],
                    )
                    if (
                        row.rating < MIN_RATING or len(row.roster) != 6
                        or row.player not in row.roster or not isinstance(row.outcome, bool)
                        or not 0 <= row.party_min_hp <= 100 or row.time < 5
                    ):
                        raise ValueError("ineligible healer window")
                    counts["raw_windows"] += 1
                    prior = unique.get(row.key())
                    if prior:
                        if (prior.outcome, prior.party_min_hp) != (row.outcome, row.party_min_hp):
                            raise ValueError("conflicting duplicate healer window")
                        counts["duplicate_windows"] += 1
                    if prior is None or row.archive < prior.archive:
                        unique[row.key()] = row
    return list(unique.values()), dict(counts), (
        counts["archives"] == expected_archives and not counts["parse_errors"]
    )


def witnesses(rows, band):
    selected = {}
    for row in rows:
        if band == "atMost60" and row.party_min_hp > 60:
            continue
        if band == "over60" and row.party_min_hp <= 60:
            continue
        # Choose the witness without looking at its action label.
        rank = sha256(f"{row.player}|{row.start}|{row.time}".encode()).digest()
        prior = selected.get(row.player)
        if prior is None or rank < prior[0]:
            selected[row.player] = rank, row
    return [row for _, row in selected.values()]


def sample(rows):
    positive = sum(row.outcome for row in rows)
    return {"characters": len(rows), "positive": positive, "negative": len(rows) - positive}


def enough(counts):
    return (
        counts["characters"] >= MIN_CHARACTERS
        and min(counts["positive"], counts["negative"]) >= MIN_OUTCOME_CHARACTERS
    )


def wilson_interval(positive, size):
    z = 1.959963984540054
    ratio = positive / size
    divisor = 1 + z * z / size
    mean_adj = ratio + z * z / (2 * size)
    delta = z * sqrt(ratio * (1 - ratio) / size + z * z / (4 * size * size))
    return (mean_adj - delta) / divisor, (mean_adj + delta) / divisor


def published_cell(rows, band):
    n = len(rows)
    return {
        "role": "healer",
        "partyHealth": band,
        "sampleBand": "15–24" if n < 25 else "25–49" if n < 50 else "50+",
        "ratePct": 5 * round(20 * mean(row.outcome for row in rows)),
    }


def validate(rows):
    train_splits = []
    fold_summary = []
    for fold in range(FOLDS):
        test = [row for row in rows if fold_of(row.player) == fold]
        test_ids = set().union(*(row.roster for row in test))
        test_archives = {row.archive for row in test}
        train = [
            row for row in rows
            if row.roster.isdisjoint(test_ids) and row.archive not in test_archives
        ]
        train_ids = set().union(*(row.roster for row in train))
        train_archives = {row.archive for row in train}
        if train_ids & test_ids or train_archives & test_archives:
            raise AssertionError("holdout leak")
        train_splits.append({band: witnesses(train, band) for band in BANDS})
        fold_summary.append({
            "fold": fold,
            "train_characters": len({row.player for row in train}),
            "test_characters": len({row.player for row in test}),
            "train_archives": len(train_archives),
            "test_archives": len(test_archives),
            "overlapping_roster_guids": len(train_ids & test_ids),
            "overlapping_archives": len(train_archives & test_archives),
        })

    diagnostics = {}
    eligible_cells = {}
    losses = {}
    for band in BANDS:
        full = witnesses(rows, band)
        scored = []
        for row in full:
            cohorts = train_splits[fold_of(row.player)]
            if enough(sample(cohorts[band])) and enough(sample(cohorts["all"])):
                # Use the same display rounding as the released estimate.
                p = published_cell(cohorts[band], band)["ratePct"] / 100
                base = published_cell(cohorts["all"], "all")["ratePct"] / 100
                scored.append((row, p, base))
        held_out = sample([row for row, _, _ in scored])
        full_sample = sample(full)
        detail = {
            "production": full_sample,
            "held_out": held_out,
            "unscored_holdout_characters": len(full) - len(scored),
            "pass": False,
        }
        diagnostics[band] = detail
        if not enough(full_sample) or not enough(held_out):
            continue
        observed_ci = wilson_interval(held_out["positive"], held_out["characters"])
        predicted = mean(p for _, p, _ in scored)
        detail |= {
            "observed_rate": held_out["positive"] / held_out["characters"],
            "observed_wilson_95": observed_ci,
            "predicted_rate": predicted,
            "brier": mean((p - row.outcome) ** 2 for row, p, _ in scored),
            "pooled_brier_same_rows": mean((p - row.outcome) ** 2 for row, _, p in scored),
        }
        released = published_cell(full, band)
        losses[band] = [(p - row.outcome) ** 2 - (base - row.outcome) ** 2
                        for row, p, base in scored]
        if (
            observed_ci[0] <= predicted <= observed_ci[1]
            and observed_ci[0] <= released["ratePct"] / 100 <= observed_ci[1]
        ):
            detail["pass"] = True
            eligible_cells[band] = released

    cells = []
    split_delta = None
    if all(band in eligible_cells for band in BANDS[:2]):
        split_delta = mean(losses["atMost60"] + losses["over60"])
        if split_delta <= 0:
            cells = [eligible_cells[band] for band in BANDS[:2]]
    if not cells and "all" in eligible_cells:
        cells = [eligible_cells["all"]]
    return cells, {
        "minimum_personal_rating": MIN_RATING,
        "minimum_characters": MIN_CHARACTERS,
        "minimum_each_outcome": MIN_OUTCOME_CHARACTERS,
        "folds": fold_summary,
        "cohorts": diagnostics,
        "split_minus_pooled_brier": split_delta,
        "selected_bands": [cell["partyHealth"] for cell in cells],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("expected_archives", type=int)
    parser.add_argument("report", type=Path)
    parser.add_argument("--table", type=Path,
                        help="Merge passing healer cells into this existing table")
    args = parser.parse_args()
    rows, counts, complete = read_capture(args.directory, args.expected_archives)
    cells, detail = validate(rows)
    report = {
        "source": counts,
        "expected_archives": args.expected_archives,
        "complete": complete,
        "window_dates_utc": None,
        "spec_character_counts": {
            spec: len({r.player for r in rows if r.spec == spec})
            for spec in sorted({r.spec for r in rows})
        },
        "validated": complete and bool(cells),
        "validation": detail,
        "cells": cells if complete else [],
    }
    if rows:
        report["window_dates_utc"] = [
            datetime.fromtimestamp(value / 1000, timezone.utc).date().isoformat()
            for value in (min(r.start for r in rows), max(r.start for r in rows))
        ]
    args.report.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n")
    if not complete:
        raise SystemExit("incomplete public capture, see report")
    if args.table:
        if not cells:
            raise SystemExit("insufficient validated healer data, see report")
        table = json.loads(args.table.read_text())
        if table["version"] != 1 or table["minimumPersonalRating"] != MIN_RATING:
            raise ValueError("unexpected aggregate contract")
        table["cells"] = cells + [cell for cell in table["cells"] if cell["role"] != "healer"]
        pending = args.table.with_suffix(".json.tmp")
        pending.write_text(json.dumps(table, ensure_ascii=False, indent=2) + "\n")
        pending.replace(args.table)


if __name__ == "__main__":
    main()
