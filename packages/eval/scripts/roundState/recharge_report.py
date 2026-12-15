"""Group early successes, retaining uncertain witnesses alongside hard contradictions."""
import argparse
from collections import Counter
import json
from pathlib import Path

from fact_gate import index, load


def summarize(captures, expected):
    seen = set()
    groups = {}
    counts = Counter()
    for data in captures:
        start = data["start"]
        if start in seen:
            raise ValueError("Repeated round")
        seen.add(start)
        facts = index(data)
        presses = {key: pair for (lane, key), pair in facts.items()
                   if lane == "cooldown" and key.startswith("press:")}
        counts["presses"] += len(presses)
        if "findings" not in data:
            raise ValueError("Regenerate captures with recharge diagnostics")
        for row in data["findings"]:
            anchor = "press:" + str(row["line"])
            status = row["status"]
            pair = presses.pop(anchor, None)
            if (status not in ("blocked", "possible-reduction") or
                    pair != ("available", "blocked") or
                    not data["start"] <= row["prior"] < row["at"] <= data["end"] or
                    row["earlyMs"] <= 0 or (status == "possible-reduction" and not row["evidence"])):
                raise ValueError(f"Invalid finding at {start}/{anchor}")
            counts["totalBlockedWithDeadline"] += 1
            counts[status] += 1
            groups.setdefault(row["spell"], []).append({"start": start, **row})
        # Some timers have no deadline (e.g. a pending save). Keep those
        # visible separately instead of implying every discrepancy was grouped.
        counts["blockedWithoutDeadline"] += sum(pair == ("available", "blocked")
                                                for pair in presses.values())
    if not seen or len(seen) != expected:
        raise ValueError("Unexpected number of rounds")
    return dict(rounds=len(seen), counts=counts, spells={
        key: dict(views=len({r["start"] for r in rows}), count=len(rows), rows=rows)
        for key, rows in sorted(groups.items(), key=lambda item: (-len(item[1]), item[0]))})


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("captures", type=Path)
    parser.add_argument("--expect", type=int, required=True)
    args = parser.parse_args()
    print(json.dumps(summarize((load(p) for p in sorted(args.captures.glob("*.gz"))),
                               args.expect), indent=2))
