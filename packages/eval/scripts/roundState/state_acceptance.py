"""Release checks for two completed offline runs. Keep evidence in a new private directory."""
import argparse
from collections import Counter
from hashlib import sha256
import json
import re
from pathlib import Path
import subprocess

from action_gate import compare, load, require
from action_mutations import run as challenge
from foundation_inventory import checked_views


def pinned_pair(left, right, pins):
    """Bind a refactor comparison to two specific live rebuilds, never a cached snapshot."""
    if pins is None:
        return None
    require(len(pins) == 2, "Expected two pins")
    result = {}
    for side, run, pin in zip(("before", "after"), (left, right), pins):
        require(re.fullmatch(r"[0-9a-f]{40}:[0-9a-f]{64}", pin), "Expected revision:sourceHash")
        revision, version = pin.split(":")
        require(run.get("revision") == revision and run.get("version") == version,
                "Wrong revision or source hash: " + side)
        # JSON omits undefined on a live run. Check each archive id against
        # auditSystem.mjs plan() too, so deleting the flag cannot bless snapshots.
        require(run.get("snapshots") is None and run.get("sources"), "Expected live rebuild: " + side)
        for source in run["sources"]:
            key = [version, source["file"], source["hash"], "live", {}]
            encoded = json.dumps(key, ensure_ascii=False, separators=(",", ":")).encode()
            require(source["id"] == sha256(encoded).hexdigest(), "Not a live archive: " + side)
        result[side] = dict(revision=revision, version=version)
    require(result["before"]["version"] != result["after"]["version"], "Same source on both sides")
    return result


def bind(root, index, expected):
    """Pair only the cache entries verified by checked_views, not arbitrary index paths."""
    require(len(index["views"]) == expected and expected > 0, "Unexpected view count")
    folders = {s["hash"]: root / "cache" / s["id"] for s in index["sources"]}
    paths = {v["identity"]: Path(v["path"]).resolve() for v in index["views"]}
    for view in checked_views(root, index):
        identity = view["identity"]
        expected_file = folders[view["archive"]] / (identity + ".json")
        require(paths.pop(identity) == expected_file.resolve(), "Detached view path")
    require(not paths, "Incomplete cache inventory")


def verdict(after, paired, mutations, trace):
    require(after["run"] == paired["run"] == mutations["run"] == trace["run"]
            and trace["scope"] == "all" and after["version"] == trace["version"]
            and after["revision"] == trace["revision"], "Different runs or partial trace")
    require(trace["counts"]["views"] == paired["paired"]["views"] == mutations["views"]
            and trace["counts"]["windows"] == paired["paired"]["windows"] == mutations["windows"]
            and trace["statuses"] == after["stats"]["options"]
            and sum(trace["statuses"].values()) == paired["paired"]["actions"], "Coverage mismatch")
    require(mutations["sampled"] > 0 and mutations["caught"] and
            all(n == mutations["sampled"] for n in mutations["caught"].values()), "Missed mutation")
    lost = paired["lostConditional"]
    require(len(lost) == sum(n for k, n in paired["transitions"].items()
                             if k.startswith("conditional -> ") and k != "conditional -> conditional"),
            "Missing lost-positive details")
    return dict(passed=not lost and not trace["failures"], revision=after["revision"],
                baseline=paired["baseline"], run=after["run"], coverage=paired["paired"],
                statusChanges={k: n for k, n in paired["transitions"].items()
                               if len(set(k.split(" -> "))) > 1},
                lost=len(lost), lostTo=Counter(row["status"] for row in lost),
                injected=sum(mutations["caught"].values()), failures=trace["failures"])


def write(path, data):
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("before", type=Path)
    parser.add_argument("after", type=Path)
    parser.add_argument("out", type=Path)
    parser.add_argument("--expect", required=True, type=int)
    parser.add_argument("--jobs", type=int, default=1, choices=range(1, 17))
    parser.add_argument("--exact", action="store_true", help="Refactor only: reject any alternative change")
    parser.add_argument("--pins", nargs=2, metavar=("BEFORE", "AFTER"),
                        help="Require live rebuilds matching each SHA:sourceHash, implies --exact")
    args = parser.parse_args()
    roots = [args.before, args.after]
    manifests = [root / "latest.json" for root in roots]
    left, right = map(load, manifests)
    pins = pinned_pair(left, right, args.pins)
    require(left["run"] != right["run"], "Comparing the same run")
    args.out.mkdir(parents=True, exist_ok=False)
    for root, index in zip(roots, [left, right]):
        bind(root, index, args.expect)
    with (args.out / "leads.jsonl").open("w", encoding="utf-8") as stream:
        paired = compare(left, right, stream, exact=args.exact or pins is not None)
    write(args.out / "comparison.json", paired)
    mutations = challenge(args.after, args.expect)
    write(args.out / "mutations.json", mutations)
    script = Path(__file__).resolve().with_name("mechanismReviewTrace.ts")
    with (args.out / "trace.json").open("w", encoding="utf-8") as stream:
        result = subprocess.run(["node", "--import", "tsx", str(script), str(args.after),
                                 "--verify", "--jobs", str(args.jobs)], stdout=stream)
    trace = load(args.out / "trace.json")
    require([left, right] == list(map(load, manifests)), "Manifest changed during verification")
    report = verdict(right, paired, mutations, trace)
    require(result.returncode == 0 or (result.returncode == 1 and trace["failures"]),
            "Trace process failed")
    if pins:
        report["exactRebuilds"] = pins
    write(args.out / "summary.json", report)
    print(json.dumps(report))
    return int(not report["passed"])


if __name__ == "__main__":
    raise SystemExit(main())
