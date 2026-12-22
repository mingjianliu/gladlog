"""Inventory a completed audit, keeping row checks separate from gameplay judgments."""
import argparse
from collections import Counter, defaultdict
from hashlib import sha256
import json
from pathlib import Path

from action_gate import groups, missing, require, validate
from compare_action_cooldowns import action_key, keyed, load, window_key

# These are investigation routes. Missing evidence is not a claim that a
# particular input can or cannot ever be reconstructed.
def route(gate, gaps):
    k, code = gate["key"], gate.get("code")
    if k == "effect" and code == "health-amount-unverified":
        return "unverified-heal-amount"
    if k == "target" and code == "hostile-anchor":
        return "missing-enemy-selection"
    if k == "target" and code in {"area-recipient-control", "unit-recipient-control"}:
        return "recipient-under-control"
    if k == "follow-up" and "break-mechanic" in gaps:
        return "upstream-control"
    if code in {"noTable", "no-cast-time", "notTracked", "gcd-disputed-button",
                "gcd-unknown-button", "ally-copy-talent"}:
        return "mechanism-data"
    if k == "gcd" and code in {"gcd-proc-repeat", "gcd-control-release"}:
        return "queue-unobserved"
    if code in {"gcd-recent-confirmed-press", "gcd-recent-press"}:
        return "queue-unobserved"
    if k == "cooldown" and code == "shared-form-unverified":
        return "model-or-modifier"
    if k == "cooldown" and code == "display-slack-only":
        return "before-modeled-return"
    if code in {"variable", "early-return-unverified", "shared-spend", "press-identity",
                "channel-effects", "modeled-completion-too-late", "empower-release"}:
        return "model-or-modifier"
    # Never recover a decision from translated display text. Historical
    # untyped rows remain unattributed until replayed with structured codes.
    if k == "reach" and code in {"unmodeled-target", "missing-rescue-model"}:
        return code
    if k == "reach" and code == "area-coverage-unresolved":
        if gate.get("areaGap") == "aura-branch":
            return "area-aura-branch"
        return "area-placement-or-coverage"
    if k == "resource" and code == "below-prior-cost":
        return "resource-cost-or-regeneration"
    if k == "cooldown":
        if code == "lockout":
            return "opening-lockout"
        if code == "possible-hidden-use":
            return "aura-without-press"
        if code == "unmatched":
            return "replay-alignment"
    if k in {"range", "sight"}:
        return "position-or-geometry"
    if k == "life":
        return "life-sample"
    if k == "commitment":
        return "overlap-or-cancel"
    if k == "break-mechanic":
        return "no-proven-removal"
    if k == "follow-up":
        return "no-supported-next-step"
    if code in {"unseen", "opening", "opening-aura", "missing-events", "trinket-opening"}:
        return "history-or-loadout"
    return "unattributed"


def bracket(hits):
    before = {h["reason"] for h in hits if h["offsetMs"] < 0}
    after = {h["reason"] for h in hits if h["offsetMs"] > 0}
    return sorted(before & after)


def checked_views(root, run):
    views = keyed(run["views"], lambda v: v["identity"])
    require(views and run["sources"], "Empty corpus")
    for digest, src in keyed(run["sources"], lambda s: s["hash"]).items():
        directory = root / "cache" / src["id"]
        marker = load(directory / "complete.json")
        require(marker["id"] == src["id"] and marker["hash"] == digest and marker["views"], "Bad stamp")
        for item in marker["views"]:
            identity = item["identity"]
            require(identity in views and item["name"] == identity + ".json", "Unknown or duplicate view")
            entry = views.pop(identity)
            raw = (directory / item["name"]).read_bytes()
            require(sha256(raw).hexdigest() == item["checksum"], "View checksum mismatch")
            view = json.loads(raw)
            require(view["identity"] == identity and view["archive"] == digest
                    and view["key"] == item["key"] == entry["key"] and view["digest"] == entry["digest"],
                    "Archive, owner or output drift")
            yield view
    require(not views, "Missing cached views")


def independent(run, previous):
    archives = {s["hash"] for s in run["sources"]}
    keys = {v["identity"] for v in run["views"]}
    for other in previous:
        require(not archives.intersection(s["hash"] for s in other["sources"]), "Repeated archive")
        require(not keys.intersection(v["identity"] for v in other["views"]), "Repeated recorder view")


def inventory(root, expected, refusals, previous, stream, *, collect=None):
    run = load(root / "latest.json")
    require(len(run["views"]) == expected > 0, "Wrong view count")
    independent(run, previous)
    require(refusals["run"] == run["run"], "Stale refusal report")
    near = keyed(refusals["cases"], lambda c: (c["identity"], tuple(c["window"]), tuple(c["action"])))
    counts = defaultdict(Counter)
    spells = defaultdict(Counter)
    for v in checked_views(root, run):
        scope = "personal" if "WoWCombatLog" in v["key"] else "public"
        totals = counts["coverage"]
        totals["views"] += 1
        totals[scope] += 1
        alt = v["alternatives"]
        counts["controls"].update(alt["actionChecks"]["counts"])
        counts["conflicts"].update(o["context"] for o in alt["pressChecks"]["conflicts"])
        for wk, w in keyed(alt["windows"], window_key).items():
            totals["windows"] += 1
            require(v["start"] <= w["fromMs"] < w["toMs"] <= alt["endMs"], "Invalid window")
            for key, o in keyed(w["options"], action_key).items():
                validate(o, w)
                counts["states"][o["status"]] += 1
                counts[scope][o["status"]] += 1
                case = near.pop((v["identity"], wk, key), None)
                if collect is not None:
                    collect((v["identity"], wk, key), v["archive"], o, case)
                if case:
                    require(o["status"] == "conditional" and case["at"] == o["firstEvidenceMs"]
                            and case["hits"] and all(abs(h["offsetMs"]) <= refusals["radius"]
                            and w["fromMs"] <= case["at"] + h["offsetMs"] < w["toMs"]
                            for h in case["hits"]), "Unmatched refusal")
                    totals["near"] += 1
                    totals["exact"] += any(h["offsetMs"] == 0 for h in case["hits"])
                    reasons = bracket(case["hits"])
                    if reasons:
                        totals["bracketed"] += 1
                        counts["bracketReasons"].update(reasons)
                        stream.write(json.dumps(dict(case, view=v["key"], reasons=reasons),
                                                ensure_ascii=False) + "\n")
                if o["status"] != "unknown":
                    continue
                gaps = missing(o)
                counts["groups"].update(groups(gaps))
                counts["combinations"]["+".join(sorted(gaps)) or "no-sample"] += 1
                if len(gaps) == 1:
                    counts["sole"].update(gaps)
                by_key = keyed(o["constraints"], lambda g: g["key"])
                for label in sorted(gaps):
                    g = by_key[label]
                    tag = route(g, gaps)
                    if label == "reach" and g.get("code") == "area-coverage-unresolved":
                        counts["areaGaps"][g.get("areaGap") or "unspecified"] += 1
                    counts["gaps"][label] += 1
                    counts["routes"][tag] += 1
                    counts["detail"][f"{label}/{g.get('code', '-')}/{tag}"] += 1
                    spells[label][o["spellId"]] += 1
                if not gaps:
                    totals["unknownNoRequiredGate"] += 1
    require(not near and counts["states"]["conditional"] == refusals["options"], "Incomplete refusal join")
    require(counts["states"] == Counter(run["stats"]["options"])
            and counts["coverage"]["windows"] == run["stats"]["windows"], "Truncated action coverage")
    return dict(run=run["run"], revision=run["revision"], version=run["version"],
                snapshots=bool(run.get("snapshots")), radius=refusals["radius"], counts=counts,
                top={k: v.most_common(10) for k, v in spells.items()})


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("expected", type=int)
    parser.add_argument("refusals", type=Path)
    parser.add_argument("out", type=Path)
    parser.add_argument("--exclude", action="append", default=[], type=Path)
    args = parser.parse_args()
    with args.out.with_suffix(".bracketed.jsonl").open("w") as stream:
        result = inventory(args.root, args.expected, load(args.refusals), [load(p) for p in args.exclude], stream)
    args.out.write_text(json.dumps(result, indent=2, ensure_ascii=False) + "\n")
    print(result["counts"]["coverage"], result["counts"]["routes"])
