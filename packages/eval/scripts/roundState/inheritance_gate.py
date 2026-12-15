"""Pair frozen Vitest JSON reports by file, full name and duplicate occurrence.

Both sides must run the same frozen tests. Differences are always reported,
including previously known failures. Do not treat this as a gameplay oracle.
"""
import argparse
from collections import Counter
import json
from pathlib import Path


def collect(root, reports, files):
    cases = {}
    seen = set()
    for report in reports:
        data = json.loads(report.read_text(encoding="utf-8"))
        if not data["testResults"] or data.get("unhandledErrors"):
            raise ValueError(f"Empty run or unhandled errors in {report}")
        failures = total = 0
        for suite in data["testResults"]:
            path = Path(suite["name"]).relative_to(root).as_posix()
            if path in seen:
                raise ValueError(f"Repeated test file {path}")
            seen.add(path)
            occurrences = Counter()
            rows = suite["assertionResults"]
            failed = sum(row["status"] == "failed" for row in rows)
            if (suite["status"] == "failed") != bool(failed):
                raise ValueError(f"Unaccounted suite failure in {path}")
            failures += failed
            total += len(rows)
            for row in rows:
                name = row["fullName"]
                occurrences[name] += 1
                key = (path, name, occurrences[name])
                cases[key] = row["status"]
        if (total != data["numTotalTests"] or failures != data["numFailedTests"]
                or bool(data["success"]) != (failures == 0)):
            raise ValueError(f"Partial or inconsistent report {report}")
    if not cases or seen != files:
        raise ValueError(f"Frozen file inventory mismatch: {sorted(seen ^ files)}")
    return cases


def compare(base, trial):
    if not base or base.keys() != trial.keys():
        raise ValueError(f"Unpaired tests: {len(base.keys() ^ trial.keys())}")
    counts = Counter()
    changes = []
    for key, before in sorted(base.items()):
        after = trial[key]
        counts[f"{before} -> {after}"] += 1
        if before != after or after == "failed":
            path, name, occurrence = key
            changes.append(dict(file=path, name=name, occurrence=occurrence,
                                before=before, after=after))
    return dict(paired=len(base), counts=counts, changes=changes)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path, help="One repository-relative test file per line")
    parser.add_argument("output", type=Path)
    for side in ("base", "trial"):
        parser.add_argument("--" + side, type=Path, nargs="+", required=True,
                            help="Absolute checkout root followed by Vitest JSON reports")
    args = parser.parse_args()
    files = args.manifest.read_text(encoding="utf-8").splitlines()
    if len(set(files)) != len(files) or not all(files):
        raise ValueError("Invalid frozen test manifest")
    result = compare(*(collect(root, reports, set(files))
                       for root, *reports in (args.base, args.trial)))
    args.output.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(result["paired"], dict(result["counts"]))
    return int(bool(result["changes"]))


if __name__ == "__main__":
    raise SystemExit(main())
