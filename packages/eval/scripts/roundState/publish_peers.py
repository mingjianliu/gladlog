#!/usr/bin/env python3
"""Export only disjoint, smoothed display aggregates from parsed peer trials.

Usage: python3 publish_peers.py RUN OUTPUT.json
The source is a local experiment directory. Its rows and identifiers are never
part of OUTPUT.json. Both outcomes must meet the minimum-cell privacy guard.
"""
import argparse
from collections import defaultdict
import gzip
import hashlib
import json
from pathlib import Path

from peers import MIN_RATING, load_cc, opportunities, owner_ratings


MIN_CHARACTERS = 15
MIN_OUTCOME_CHARACTERS = 5


def anonymize(rows):
    def summarize(role, band, items):
        ordered = sorted(items, key=lambda row: hashlib.sha256(
            f"{row.player}|{row.index}|{row.time}".encode()).digest())
        witnesses = {}
        for row in ordered:
            witnesses.setdefault(row.player, row.outcome)
        size = len(witnesses)
        positive = sum(witnesses.values())
        if size < MIN_CHARACTERS or min(positive, size - positive) < MIN_OUTCOME_CHARACTERS:
            return None
        return {
            "role": role,
            "partyHealth": band,
            "sampleBand": "15–24" if size < 25 else "25–49" if size < 50 else "50+",
            "ratePct": 5 * round(20 * positive / size),
        }

    by_role = defaultdict(list)
    for row in rows:
        by_role["healer" if row.healer else "other"].append(row)
    cells = []
    for role in ("healer", "other"):
        group = by_role[role]
        lower = summarize(role, "atMost60", [r for r in group if r.party_min_hp <= 60])
        upper = summarize(role, "over60", [r for r in group if r.party_min_hp > 60])
        if lower and upper:
            cells.extend([lower, upper])
        elif fallback := summarize(role, "all", group):
            cells.append(fallback)
    return {"version": 1, "minimumPersonalRating": MIN_RATING, "cells": cells}


def generate(run):
    manifest = json.loads((run / "manifest.json").read_text())
    cc = load_cc()
    files = sorted((run / "out").glob("*.gz"), key=lambda f: int(f.stem))
    if [int(file.stem) for file in files] != list(range(1, len(manifest) + 1)):
        raise ValueError("publish from a complete manifest and replay capture")
    rows = []
    seen = set()
    for file in files:
        index = int(file.stem)
        _, _, archive, _, owner, _ = manifest[index - 1]
        with gzip.open(file, "rt") as stream:
            match = json.load(stream)
        bracket, rating = owner_ratings(match["text"])
        if bracket != "Rated Solo Shuffle" or rating is None or rating < MIN_RATING:
            continue
        for row in opportunities(index, archive, owner, match, rating, cc):
            key = (match["start"], row.roster, row.player, row.time)
            if key not in seen:
                seen.add(key)
                rows.append(row)
    return anonymize(rows)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("run", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    result = generate(args.run)
    if not result["cells"]:
        raise ValueError("no cohort has enough independent samples for publication")
    args.output.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n")


if __name__ == "__main__":
    main()
