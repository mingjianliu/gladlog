"""Verify both generated GCD sets against the observed universe before emitting timers."""
import argparse
import csv
import json
from pathlib import Path
import re
from tempfile import NamedTemporaryFile


def catalogue(source, build):
    if not re.search(r"\bBuild:\s*" + re.escape(build) + r"\s", source):
        raise ValueError("Build does not match the generated catalogue")

    def read(name):
        match = re.search(r"export const " + name + r"_GCD_SPELL_IDS\b[^=]*=\s*new Set\(\s*(\[[^\]]*\])", source)
        if not match:
            raise ValueError("Cannot read GCD set " + name)
        ids = json.loads(match[1])
        if (not ids or len(ids) != len(set(ids))
                or any(not isinstance(x, str) or not x.isdecimal() for x in ids)):
            raise ValueError("Empty, duplicate or malformed GCD ids")
        return set(ids)

    on, off = read("ON"), read("OFF")
    if on & off:
        raise ValueError("Overlapping GCD sets")
    return on, off


def validate_tables(build, source, observed, rows):
    on, off = catalogue(source, build)
    relevant = set(map(str, observed))
    durations = {}
    for row in rows:
        spell = row["SpellID"]
        if row["DifficultyID"] != "0" or spell not in relevant:
            continue
        duration = int(row["StartRecoveryTime"])
        if duration < 0 or durations.setdefault(spell, duration) != duration:
            raise ValueError(f"Invalid or conflicting GCD for {spell}")
    expected_on = {k for k, v in durations.items() if v > 0}
    expected_off = {k for k, v in durations.items() if v == 0}
    if on != expected_on or off != expected_off:
        raise ValueError(f"GCD coverage mismatch on={len(on ^ expected_on)}, off={len(off ^ expected_off)}")
    by_duration = {}
    for spell in sorted(on, key=int):
        by_duration.setdefault(durations[spell], []).append(spell)
    return {
        "build": build,
        "source": "SpellCooldowns.StartRecoveryTime (DifficultyID=0, first row per observed spell)",
        "byDurationMs": dict(sorted(by_duration.items())),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("build", help="DB2 build, e.g. 12.1.7.71319")
    parser.add_argument("cooldowns_csv", type=Path)
    parser.add_argument("--check", action="store_true", help="Compare without writing")
    args = parser.parse_args()
    here = Path(__file__).resolve().parent
    data = here / "../../../analysis/src/data"
    source = (data / "offGcdGenerated.ts").read_text()
    observed = json.loads((data / "observedSpellIdsGenerated.json").read_bytes())
    target = here / "../../../analysis/src/actionWindows/actionGcdTimers.json"
    try:
        with args.cooldowns_csv.open(newline="", encoding="utf-8-sig") as stream:
            table = validate_tables(args.build, source, observed, csv.DictReader(stream))
    except (KeyError, TypeError, ValueError) as error:
        parser.error(str(error))
    content = json.dumps(table, separators=(",", ":")) + "\n"
    if args.check:
        if target.read_text() != content:
            parser.error("Generated timers are stale")
    else:
        with NamedTemporaryFile("w", dir=here, delete=False, encoding="utf-8") as tmp:
            tmp.write(content)
        Path(tmp.name).replace(target)
    print(f"Verified {sum(map(len, table['byDurationMs'].values()))} timers for {args.build}")


if __name__ == "__main__":
    main()
