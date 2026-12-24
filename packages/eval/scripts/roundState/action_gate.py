"""Cross-check paired offline action runs. Write all review leads separately."""
import argparse
from collections import Counter, defaultdict
import json
import re
from math import isclose
from pathlib import Path

from compare_action_cooldowns import action_key, count_checks, keyed, load, window_key


NATIVE_MS = {spell: int(ms) for ms, ids in
             load(Path(__file__).resolve().parents[3] / "analysis/src/actionWindows/actionGcdTimers.json")["byDurationMs"].items()
             for spell in ids}
AREA_ROUTES = load(Path(__file__).resolve().parents[3] / "analysis/src/actionWindows/actionAreaReceipts.json")
SELF_CASTS = frozenset(load(Path(__file__).resolve().parents[3] / "analysis/src/actionWindows/actionEffects.json")["implicitSelfCasts"])


def require(ok, message):
    if not ok:
        raise ValueError(message)


def missing(row):
    if row["status"] != "unknown":
        return set()
    return {c["key"] for c in row["constraints"]
            if c["state"] == "unknown" and c.get("required", True)}


def groups(keys):
    return {"geometry" if k in {"target", "reach", "range", "sight"} else k for k in keys}


# Count required gaps on unknown options only. Keep every existing family
# visible at zero, and include new families automatically. A missing sample
# cannot count toward passing a stage.
FAMILIES = {"gcd", "break-mechanic", "follow-up", "geometry", "cooldown",
            "commitment", "castTime", "life", "resource", "effect"}


def unknown_targets(counts, unclassified):
    require(all(type(n) is int and n >= 0 for n in [*counts.values(), unclassified]),
            "Invalid unknown counts")
    keys = sorted(FAMILIES.union(counts))
    remaining = {k: counts.get(k, 0) for k in keys}
    for limit in (5000, 4000, 3000, 2000, 1000, 500, 0):
        excess = {k: n - limit for k, n in remaining.items() if n > limit}
        if excess or unclassified:
            return dict(limit=limit, remaining=remaining, excess=excess,
                        unclassified=unclassified, complete=False)
    return dict(limit=0, remaining=remaining, excess={}, unclassified=0, complete=True)


def budget_bucket(row, w):
    budget = row["gcdBudget"]
    eligible = sum(p["slots"] for p in row["gapSets"] if p["keys"] == ["gcd"])
    unpriced, best = budget["unpriced"], budget["best"]
    require(eligible == budget["eligible"] > 0 and type(unpriced) is int
            and 0 <= unpriced <= eligible and (best is None) == (eligible == unpriced),
            "Inconsistent GCD slots")
    bucket = "unpriced"
    if best is not None:
        require(all(type(best[k]) is int for k in ("startMs", "atMs", "nativeMs", "line"))
                and best["kind"] in ("instant", "cast-start") and best["line"] >= 0
                and w["fromMs"] <= best["atMs"] < w["toMs"] and best["startMs"] < best["atMs"]
                and NATIVE_MS.get(best["spellId"]) == best["nativeMs"], "Invalid timing source")
        gap = best["startMs"] + best["nativeMs"] - best["atMs"]
        require(gap >= -100, "Expired catalogue timer")
        bucket = ("lag-only" if gap <= 0 else "1-100" if gap <= 100 else "101-250" if gap <= 250
                  else "251-500" if gap <= 500 else "over-500")
    require(bucket == budget["bucket"], "Wrong timing bucket")
    return bucket


def gap_paths(row, w, totals):
    # Legacy artifacts do not carry all sampled combinations.
    if "gapSets" not in row:
        if row["status"] == "unknown":
            totals["pathCoverage"]["legacy"] += 1
        return
    paths = row["gapSets"]
    require(row["status"] == "unknown" and paths, "Empty or misplaced gap paths")
    seen = set()
    for path in paths:
        keys, at = path["keys"], path["firstMs"]
        require(keys and all(isinstance(k, str) and k for k in keys)
                and keys == sorted(set(keys)) and tuple(keys) not in seen
                and type(at) is int and w["fromMs"] <= at < w["toMs"]
                and type(path["slots"]) is int and path["slots"] > 0, "Invalid gap path")
        seen.add(tuple(keys))
    require(tuple(sorted(missing(row))) in seen, "Missing representative path")
    if "gcdBudget" in row:
        totals["nominalGap"][budget_bucket(row, w)] += 1
        if 0 < row["gcdBudget"]["unpriced"] < row["gcdBudget"]["eligible"]:
            totals["nominalCoverage"]["partial"] += 1
    elif ("gcd",) in seen:
        totals["nominalCoverage"]["legacy"] += 1
    grouped = [groups(keys) for keys in seen]
    totals["pathCoverage"]["classified"] += 1
    totals["everySlot"].update(set.intersection(*grouped))
    totals["singleFamilySlot"].update({next(iter(g)) for g in grouped if len(g) == 1})
    totals["minimumFamilies"][str(min(map(len, grouped)))] += 1
    totals["anySlot"].update(set.union(*grouped))


def check_germination(row, w, matched, receipt):
    proof = receipt.get("germination")
    first = row["firstObservedMs"]
    require(isinstance(proof, dict) and row["kind"] == "heal" and len(matched) == 1
            and all(isinstance(v, str) and v.startswith("Player-") for v in (row["actorId"], row["targetId"]))
            and proof.get("recipient") == row["targetId"] and proof.get("selected") == matched[0]["selectedTargetId"]
            and isinstance(proof.get("selected"), str) and proof["selected"].startswith(("Player-", "Pet-"))
            and type(first) is int and type(matched[0]["line"]) is int and type(matched[0]["atMs"]) is int
            and all(type(proof.get(k)) is int for k in ("originLine", "grantLine", "spentLine", "castLine",
                    "castMs", "companionLine", "companionMs", "selectedAuraLine", "selectedAuraMs")),
            "Invalid Germination identity")
    cast, companion = proof["castMs"], proof["companionMs"]
    require(0 <= proof["originLine"] < proof["grantLine"] < receipt["pressLine"] < proof["spentLine"]
            < proof["castLine"] < proof["companionLine"] < receipt["line"]
            and 0 <= cast - first <= 5 and 0 <= companion - cast <= 5 and companion <= receipt["atMs"]
            and receipt["pressLine"] < proof["selectedAuraLine"] and first <= proof["selectedAuraMs"] < w["toMs"]
            and proof["selectedAuraMs"] - first <= 100, "Invalid Germination chronology")
    order = [(proof["spentLine"], cast), (proof["castLine"], cast), (proof["companionLine"], companion),
             (receipt["line"], receipt["atMs"])]
    line, at = proof["selectedAuraLine"], proof["selectedAuraMs"]
    require(all((line < i and at <= t) or (line > i and at >= t) for i, t in order)
            and not any(p["actorId"] == row["actorId"] and p["spellId"] == "774" and abs(p["atMs"] - cast) <= 100
                        for p in w["actual"])
            and sum(o.get("areaReceipt", {}).get("line") == receipt["line"] for o in w["options"]) <= 1,
            "Ambiguous Germination receipt")


def check_area_refresh(row, w, matched, receipt, max_prior_ms):
    proof = receipt.get("refresh")
    first = row["firstObservedMs"]
    caster, target = row["actorId"], row["targetId"]
    parent, delivery = receipt["pressLine"], receipt["line"]
    require(isinstance(proof, dict) and len(matched) == 1
            and matched[0]["selectedTargetId"] is None
            and all(isinstance(i, str) and i.startswith("Player-") for i in (caster, target, proof.get("peerId")))
            and proof["peerId"] != target
            and all(type(proof.get(k)) is int for k in ("priorLine", "priorMs", "peerLine", "peerMs",
                                                       "anchorLine", "anchorMs"))
            and 0 <= proof["priorLine"] < parent < delivery
            and 0 <= proof["priorMs"] < first - 5 and receipt["atMs"] - proof["priorMs"] < max_prior_ms
            and proof["peerLine"] >= 0 and proof["peerLine"] not in (proof["priorLine"], parent, delivery, proof["anchorLine"])
            and proof["peerMs"] - first <= 100
            and (proof["peerLine"] < delivery and proof["peerMs"] <= receipt["atMs"]
                 or proof["peerLine"] > delivery and proof["peerMs"] >= receipt["atMs"])
            and abs(proof["peerMs"] - receipt["atMs"]) <= 5 and receipt["atMs"] + 100 < w["toMs"]
            and not any(p["actorId"] == caster and p["line"] != parent
                        and first - 100 <= p["atMs"] <= receipt["atMs"] + 100 for p in w["actual"])
            and sum(o.get("areaReceipt", {}).get("line") == delivery for o in w["options"]) <= 1,
            "Invalid area refresh batch")
    anchor = proof["anchorLine"]
    wild_growth = row["spellId"] == "48438"
    require((wild_growth and row["kind"] == "heal" and proof.get("anchorEvent") == "SPELL_CAST_START"
             and proof["priorLine"] < anchor == parent - 1 and 0 <= first - proof["anchorMs"] <= 1)
            or (row["spellId"] == "1253593" and row["kind"] == "defensive"
                and proof.get("anchorEvent") == "SPELL_AURA_REMOVED" and parent < anchor < delivery
                and first + 150 < w["toMs"]
                and first <= proof["anchorMs"] <= receipt["atMs"] and proof["anchorMs"] - first <= 5),
            "Invalid area refresh parent")
    require((proof["peerLine"] > max(parent, anchor) and proof["peerMs"] >= max(first, proof["anchorMs"]))
            or (wild_growth and proof["peerId"] == caster and proof["peerLine"] + 1 == anchor
                and proof["peerMs"] <= proof["anchorMs"] and 0 <= first - proof["peerMs"] <= 1),
            "Invalid separate area application")


def validate(row, w):
    require(row["status"] in {"conditional", "observed", "blocked", "unknown", "hypothesis"},
            "Unrecognized status")
    require(row["kind"] in {"move", "defensive", "heal", "mobility", "break-control"}
            and ((row["kind"] == "move" and row["spellId"] is None)
                 or (row["kind"] != "move" and isinstance(row["spellId"], str)
                     and row["spellId"].strip())), "Invalid action identity")
    t = row["snapshotMs"]
    for at in (t, row["firstObservedMs"], row["firstEvidenceMs"]):
        require(at is None or w["fromMs"] <= at < w["toMs"], "Time outside window")
    observed = row["firstObservedMs"]
    require((observed is not None) == (row["status"] == "observed"), "Observation mismatch")
    if "firstLethal" in row:
        hit = row["firstLethal"]
        victims = [row["targetId"]] if row["kind"] == "move" else [row["actorId"], row["targetId"]]
        require(isinstance(hit, dict) and hit.get("victim") in victims
                and t is not None and row.get("blockingCounts", {}).get("life", 0) > 0
                and all(type(hit.get(k)) is int for k in ("line", "since", "hitMs", "atMs"))
                and hit["since"] < hit["hitMs"] < hit["atMs"]
                and w["fromMs"] <= hit["atMs"] < w["toMs"] and hit["line"] >= 0
                and "killLine" in hit and (hit["killLine"] is None or
                    (type(hit["killLine"]) is int and 0 <= hit["killLine"] == hit["line"] - 1)),
                "Invalid lethal sample")
    for c in row["constraints"]:
        if "lethal" in c or c.get("code") in ("lethal-overkill", "lethal-party-kill"):
            r = c.get("lethal")
            require(isinstance(r, dict) and c["key"] == "life" and c["state"] == "restricted"
                    and "firstLethal" in row and row["firstLethal"]["atMs"] == t
                    and r == row["firstLethal"] and f"L{r['line']}" in c["refs"]
                    and f"history:{r['since']}" in c["refs"]
                    and (c.get("code") == "lethal-overkill" if r["killLine"] is None else
                         c.get("code") == "lethal-party-kill" and f"L{r['killLine']}" in c["refs"]),
                    "Unbound lethal sample")
    if "areaReceipt" in row:
        receipt = row["areaReceipt"]
        route = AREA_ROUTES.get(row["spellId"], [])
        refreshed = receipt["event"] == "SPELL_AURA_REFRESH"
        require("implicitSelfLine" not in row and observed is not None
                and row["actorId"] != row["targetId"]
                and row["kind"] in ("heal", "defensive")
                and (route[:2] == [receipt["spellId"], receipt["event"]]
                     or (refreshed and len(route) == 4 and
                         receipt["spellId"] == row["spellId"] == route[0] and receipt["event"] == route[2]))
                and all(type(receipt[k]) is int and receipt[k] >= 0 for k in ("pressLine", "line", "atMs"))
                and receipt["pressLine"] != receipt["line"]
                and observed <= receipt["atMs"] < w["toMs"] and receipt["atMs"] - observed <= 100,
                "Invalid area receipt")
        matched = [p for p in w["actual"] if p["actorId"] == row["actorId"]
                   and p["spellId"] == row["spellId"]]
        require(not any(p["selectedTargetId"] == row["targetId"] for p in matched)
                and any(p["atMs"] == observed and p["line"] == receipt["pressLine"]
                        and p["evidence"] == row["evidence"]
                        and f"L{p['line']}" in p["evidence"]["refs"] for p in matched),
                "Unbound area receipt")
        if refreshed:
            check_area_refresh(row, w, matched, receipt, route[3])
        else:
            require("refresh" not in receipt, "Unexpected area refresh proof")
        if row["spellId"] == "155777":
            check_germination(row, w, matched, receipt)
        else:
            require("germination" not in receipt, "Unexpected Germination proof")
        if row["spellId"] == "98008":
            summon = receipt.get("summon")
            require(isinstance(summon, dict) and row["kind"] == "defensive"
                    and row["actorId"] == summon.get("owner") and row["targetId"] == summon.get("recipient")
                    and all(isinstance(v, str) and v.startswith("Player-") for v in (row["actorId"], row["targetId"]))
                    and isinstance(summon.get("creature"), str)
                    and re.fullmatch(r"Creature-[0-9]+-[0-9]+-[0-9]+-[0-9]+-53006-[0-9a-fA-F]+", summon["creature"])
                    and type(summon.get("line")) is int and type(summon.get("atMs")) is int
                    and receipt["pressLine"] < summon["line"] < receipt["line"]
                    and observed <= summon["atMs"] <= receipt["atMs"]
                    and type(observed) is int and len(matched) == 1 and matched[0]["selectedTargetId"] is None
                    and type(matched[0]["line"]) is int and type(matched[0]["atMs"]) is int
                    and sum(o.get("areaReceipt", {}).get("line") == receipt["line"] for o in w["options"]) <= 1,
                    "Invalid Spirit Link summon")
        else:
            require("summon" not in receipt, "Unexpected area summon")
    elif "implicitSelfLine" in row:
        line = row["implicitSelfLine"]
        require(type(line) is int and line >= 0 and observed is not None and row["kind"] == "heal"
                and row["actorId"] == row["targetId"] and row["spellId"] in SELF_CASTS,
                "Invalid implicit self cast")
        matched = next((p for p in w["actual"] if p["actorId"] == row["actorId"]
                        and p["spellId"] == row["spellId"]
                        and p["selectedTargetId"] in (None, row["actorId"])), None)
        require(matched and matched["atMs"] == observed and matched["selectedTargetId"] is None
                and matched["line"] == line and matched["evidence"] == row["evidence"]
                and f"L{line}" in row["evidence"]["refs"], "Unbound implicit self cast")
    elif observed is not None:
        require(any(p["atMs"] == observed and p["actorId"] == row["actorId"]
                    and p["spellId"] == row["spellId"]
                    and (p["selectedTargetId"] == row["targetId"] or
                         (p["selectedTargetId"] is None and row["targetId"] == row["actorId"]
                          and row["kind"] != "heal")) for p in w["actual"]), "Lost press")
    for gate in row["constraints"]:
        code = gate.get("code")
        if code in ("no-control-to-remove", "root-only-follow-up"):
            roots = code == "root-only-follow-up"
            if roots:
                require(any(ref.startswith("root:L") and ref[6:].isdigit() and ref[5:] in gate["refs"]
                            for ref in gate["refs"]), "Unbound root evidence")
            require(row["kind"] == "break-control" and row["actorId"] == row["targetId"]
                    and gate["key"] == ("follow-up" if roots else "break-mechanic")
                    and gate["state"] == "restricted"
                    and row["status"] in ("blocked", "observed") and (roots or row["localChange"] is None)
                    and t is not None and f'{row["actorId"]}@{t}/{row["spellId"]}' in gate["refs"]
                    and any(ref.startswith("L") and ref[1:].isdigit() for ref in gate["refs"])
                    and any(ref.startswith("history:") and ref[8:].isdigit()
                            and int(ref[8:]) < t for ref in gate["refs"]), "Invalid removal exclusion")
    if row["status"] != "conditional":
        return
    gates = row["constraints"]
    require(t is not None and t == row["firstEvidenceMs"] and row["evidence"]["refs"]
            and gates and all(g["state"] == "supported" or
                              (g["state"] == "unknown" and not g.get("required", True))
                              for g in gates), "Unsupported conditional")
    keys = {g["key"] for g in gates}
    require(len(keys) == len(gates), "Duplicate gate")
    require(row["kind"] != "move", "Movement remains hypothetical")
    optional = {"resource", "gcd"}
    if row["kind"] == "break-control":
        optional.add("follow-up")
    require(all(type(g.get("required", True)) is bool
                and (g.get("required", True) or g["key"] in optional) for g in gates),
            "Required prerequisite disabled")
    actor = f'{row["actorId"]}@{t}/{row["spellId"]}'
    target = f'{row["targetId"]}@{t}'
    require(all(isinstance(g.get("refs"), list) and actor in g["refs"] for g in gates),
            "Unbound actor, time or spell")
    require(any(g["key"] == "life" and target in g["refs"] for g in gates),
            "Unbound recipient")
    require({"life", "control", "cooldown", "castTime", "school", "commitment",
             "gcd", "resource"} <= keys and
            ("reach" in keys or {"range", "sight"} <= keys), "Incomplete gates")
    basis = row["evidence"]
    refs = basis["refs"]
    require(basis.get("level") == "bounded" and basis.get("source") == "live-round-state"
            and isinstance(refs, list)
            and all(isinstance(r, str) and r.strip() for r in refs)
            and all(isinstance(r, str) and r.strip() for g in gates for r in g["refs"])
            and len(set(refs)) == len(refs)
            and set(refs) == {r for g in gates for r in g["refs"]}, "Detached conditional evidence")
    if row["kind"] == "break-control":
        require({"break-mechanic", "follow-up"} <= keys and
                row["localChange"]["newlyUnblockedSpellIds"], "Break without follow-up")


def check_direct_heal_repeats(w):
    """Check serialized provenance. The TypeScript trace rebinds each bar using raw rows."""
    if "directHealRepeats" not in w:
        return 0
    pairs = w["directHealRepeats"]
    require(isinstance(pairs, list) and pairs, "Empty or malformed direct heal repeats")
    retained = {p.get("line") for p in w["actual"]}
    options = {(p["actorId"], p["spellId"], p["targetId"]) for p in w["options"] if p["kind"] == "heal"}
    cited = {}
    seconds = set()
    for pair in pairs:
        require(isinstance(pair, dict) and all(key in pair for key in
                ("actorId", "spellId", "confirmedThroughMs", "closedBy", "first", "second")), "Invalid direct heal repeat")
        actor, spell, confirmed = pair["actorId"], pair["spellId"], pair["confirmedThroughMs"]
        require(isinstance(actor, str) and actor.startswith("Player-") and
                isinstance(spell, str) and spell.isascii() and spell.isdecimal() and
                type(confirmed) is int and w["fromMs"] <= confirmed < w["toMs"], "Invalid repeat owner or cutoff")
        closure = pair["closedBy"]
        require(isinstance(closure, dict) and type(closure.get("line")) is int and
                type(closure.get("atMs")) is int and confirmed < closure["atMs"] < w["toMs"],
                "Unclosed direct heal prefix")
        first, second = pair["first"], pair["second"]
        for cast in (first, second):
            require(isinstance(cast, dict) and isinstance(cast.get("targetId"), str) and
                    cast["targetId"].startswith("Player-"), "Invalid direct heal target")
            for key in ("start", "success", "heal"):
                row = cast.get(key)
                require(isinstance(row, dict) and all(type(row.get(k)) is int and row[k] >= 0
                        for k in ("line", "atMs")), "Invalid direct heal reference")
            start, success, heal = (cast[k] for k in ("start", "success", "heal"))
            require(start["line"] < success["line"] < heal["line"] and
                    200 < success["atMs"] - start["atMs"] <= 4000 and
                    0 <= heal["atMs"] - success["atMs"] <= 100 and
                    heal["atMs"] <= confirmed and heal["line"] < closure["line"],
                    "Unproven direct heal completion")
            for name, row in (("start", start), ("success", success), ("heal", heal)):
                origin = (name, actor, spell, cast["targetId"], success["line"], row["atMs"])
                require(cited.setdefault(row["line"], origin) == origin, "Reused direct heal witness")
        opening, first_end = second["start"], first["success"]
        second_end = second["success"]
        require((actor, spell, second["targetId"]) in options and
                w["fromMs"] <= opening["atMs"] < confirmed and
                first_end["line"] < opening["line"] and first_end["atMs"] <= opening["atMs"] and
                first["heal"]["line"] < second_end["line"] and first["heal"]["atMs"] <= second_end["atMs"] and
                0 < second_end["atMs"] - first_end["atMs"] < 1050 and
                confirmed - second_end["atMs"] >= 105 and
                second_end["line"] not in retained and second_end["line"] not in seconds,
                "Unbound direct heal repeat")
        seconds.add(second_end["line"])
    return len(seconds)


def compare_window(x, y, totals, samples, view, losses=None):
    for field in ("pressure", "actual", "hpPct", "existingResponse"):
        require(x[field] == y[field], "Window changed " + field)
    a, b = [keyed(w["options"], action_key) for w in (x, y)]
    require(a.keys() == b.keys(), "Action inventory changed")
    direct = check_direct_heal_repeats(y)
    if direct:
        totals["paths"]["directHealRepeats"] += direct
    totals["paired"]["windows"] += 1
    totals["paired"]["actions"] += len(b)
    # A replacement has to give up a recorded cast. It never settles the
    # question of inserting an extra action into the existing timeline.
    swaps = {(r["actorId"], r["targetId"], r["substitute"]) for r in y["replacements"] if r.get("refs")}
    for key, row in b.items():
        old = a[key]
        validate(row, y)
        gap_paths(row, y, totals)
        if old["firstObservedMs"] != row["firstObservedMs"]:
            require(old["firstObservedMs"] is None and
                    ("implicitSelfLine" in row or "areaReceipt" in row),
                    "Changed actual press")
            group = "newAreaObservations" if "areaReceipt" in row else "newSelfObservations"
            totals[group][old["status"]] += 1
        if losses is not None and old["status"] == "conditional" and row["status"] != "conditional":
            validate(old, x)
            losses.append(dict(view=view, window=window_key(x), action=key,
                               atMs=old["snapshotMs"], nextMs=row["snapshotMs"],
                               status=row["status"], unknown=sorted(missing(row)),
                               restricted=sorted(g["key"] for g in row["constraints"]
                                                 if g["state"] == "restricted")))
        if row["status"] == "unknown" and key[:3] in swaps:
            totals["swapWhileUnknown"]["actions"] += 1
            for family in groups(missing(row)):
                totals["swapWhileUnknown"][family] += 1
        transition = old["status"] + " -> " + row["status"]
        totals["transitions"][transition] += 1
        for label, item in (("before", old), ("after", row)):
            totals[label][item["status"]] += 1
            keys = missing(item)
            totals[label + "Missing"].update(keys)
            totals[label + "Groups"].update(groups(keys))
            if item["status"] == "unknown" and not keys:
                totals["unclassified"][label] += 1
            if len(keys) == 1:
                totals[label + "Sole"].update(keys)
        for name, added in (("entered", groups(missing(row)) - groups(missing(old))),
                            ("exited", groups(missing(old)) - groups(missing(row)))):
            totals[name].update(added)
        if any(g["key"] == "cooldown" and g["state"] == "unknown" for g in old["constraints"]):
            totals["anyCooldownBefore"][old["status"]] += 1
        if "cooldown" in missing(row) and "cooldown" not in missing(old):
            totals["cooldownEnteredFrom"][old["status"] + "/" +
                "+".join(g["key"] for g in old["constraints"] if g["state"] == "restricted")] += 1
        if old["status"] != row["status"]:
            causes = sorted(missing(row) or {g["key"] for g in row["constraints"]
                                              if g["state"] == "restricted"})
            totals["changes"][transition + "/" + "+".join(causes)] += 1
            samples.setdefault(transition, [view, y["anchorMs"], row["label"], causes])
        if row["kind"] == "break-control":
            totals["breaks"][transition] += 1
            if row.get("blockingCounts", {}).get("break-mechanic", 0):
                totals["noRemovalSlots"][transition] += 1
        for g in row["constraints"]:
            if g["key"] == "cooldown" and g["state"] == "unknown":
                totals["anyCooldownAfter"][row["status"]] += 1
            if g["state"] == "restricted" and g.get("code"):
                totals["restrictions"][transition + "/" + g["code"]] += 1
            if g["key"] in missing(row):
                totals["codes"][g.get("code", g["key"])] += 1
    for c in y["chains"]:
        s = c["step"]
        require(c["removed"] and s["refs"] and y["fromMs"] <= c["atMs"] < y["toMs"]
                and s["delaysMs"] == [d for d in (0, 250, 500) if c["atMs"] + d < y["toMs"]]
                and any(o["kind"] == "break-control" and o["actorId"] == c["actorId"]
                        and o["spellId"] == c["breakId"] and o["status"] in ("observed", "conditional")
                        for o in b.values())
                and any(o["actorId"] == c["actorId"] and o["spellId"] == s["spellId"]
                        and o["targetId"] == s["targetId"] for o in b.values()), "Invalid chain")
        procs = [r for r in s["refs"] if r.startswith("proc-instant:")]
        if procs:
            stamp = f"{c['actorId']}@{c['atMs']}/{s['spellId']}"
            require(procs == ["proc-instant:" + stamp] and stamp in s["refs"]
                    and any(r.startswith("L") and r[1:].isdigit() for r in s["refs"]),
                    "Unbound instant proc")
            totals["paths"]["procChains"] += 1
        totals["paths"]["chains"] += 1
        totals["delayBudget"].update(map(str, s["delaysMs"]))
        if c["observedDelayMs"] is not None:
            own = [p for p in y["actual"] if p["actorId"] == c["actorId"] and p["atMs"] >= c["atMs"]]
            require(any(p["spellId"] == c["breakId"] and q["spellId"] == s["spellId"]
                        and (q["selectedTargetId"] == s["targetId"] or
                             (q["selectedTargetId"] is None and s["targetId"] == c["actorId"]))
                        and q["atMs"] - p["atMs"] == c["observedDelayMs"]
                        and (q["atMs"] > p["atMs"] or
                             (p["atMs"] == q["atMs"] and None not in (p["line"], q["line"])
                              and p["line"] < q["line"]))
                        for p, q in zip(own, own[1:])), "Unwitnessed pair")
            totals["paths"]["observedPairs"] += 1
            samples.setdefault("pair", [view, c])
    seen = set()
    for r in y["replacements"]:
        require(r["refs"] and r["original"] != r["substitute"] and
                r["targetId"] == y["targetId"] and y["fromMs"] < r["atMs"] < y["toMs"]
                and any(p["actorId"] == r["actorId"] and p["atMs"] == r["atMs"]
                        and p["selectedTargetId"] == r["targetId"] and p["line"] == r["line"]
                        and p["spellId"] == r["original"] for p in y["actual"])
                and any(o["actorId"] == r["actorId"] and o["targetId"] == r["targetId"]
                        and o["spellId"] == r["substitute"] and o["kind"] in ("heal", "defensive")
                        for o in b.values()), "Invalid replacement")
        slot = [ref for ref in r["refs"] if ref.startswith(("slot:", "instead:"))]
        if slot:
            base = f'{r["actorId"]}@{r["atMs"]}/'
            require(len(slot) == 2 and set(slot) == {
                "slot:" + base + r["original"], "instead:" + base + r["substitute"],
            } and "L" + str(r["line"]) in r["refs"] and
                all("DB2:StartRecoveryCategory/" + spell + "/133" in r["refs"]
                    for spell in (r["original"], r["substitute"])), "Unbound GCD exchange")
            totals["paths"]["witnessedExchanges"] += 1
        seen.add((r["actorId"], r["line"]))
        samples.setdefault("swap", [view, r])
        totals["paths"]["replacements"] += 1
    totals["paths"]["slots"] += len(seen)


def refusal_identity(row):
    return tuple(row[field] for field in ("index", "actor", "spell", "ms", "line", "reason"))


def check_resource_drops(event, actor, spell, ms, line):
    drops = event["resourceDrops"]
    require(isinstance(drops, dict) and event["kind"] == "copy-or-duplicate" and event.get("id") == spell
            and type(line) is int and type(event.get("lineIndex")) is int and type(event["gapMs"]) is int
            and all(isinstance(v, str) and v.startswith("Player-") for v in (actor, drops.get("target")))
            and type(drops.get("type")) is int and drops["type"] >= 0 and type(drops.get("max")) is int,
            "Invalid resource drop identity")
    a, b = drops.get("first"), drops.get("second")
    for r in (a, b):
        require(isinstance(r, dict) and all(type(r.get(k)) is int for k in
                ("ms", "sampleMs", "lineIndex", "sampleLineIndex", "before", "after", "net"))
                and 0 <= r["lineIndex"] < r["sampleLineIndex"] and 0 < r["sampleMs"] - r["ms"] <= 150
                and 0 <= r["after"] < r["before"] <= drops["max"] and r["before"] - r["after"] == r["net"],
                "Invalid resource drop")
    require(a["sampleLineIndex"] < b["lineIndex"] == event["lineIndex"] and b["sampleLineIndex"] < line - 1
            and a["sampleMs"] < b["ms"] == ms - event["gapMs"] and b["sampleMs"] < ms
            and 750 <= b["ms"] - a["ms"] < 1050, "Invalid resource drop chronology")


def rate_check(row, flags):
    """Prioritize competing evidence without attributing a server refusal."""
    cd, ms = row["cooldown"], row["ms"]
    proof = cd["rateStock"]
    require(isinstance(proof, dict) and proof.get("kind") in ("retained", "recharge", "credit"),
            "Invalid rate stock origin")
    paid, since, due, cap, stock = (proof.get(k) for k in
                                   ("paidMs", "sinceMs", "withoutRateReadyMs", "capacity", "charges"))
    require(all(type(v) is int for v in (paid, since, due, cap, stock, cd.get("previous")))
            and cd["previous"] == paid <= since < ms <= due and 0 < stock <= cap
            and (proof["kind"] != "retained" or (since == paid and cap > 1)),
            "Invalid rate stock chronology")
    if flags["repeat"]:
        return "repeat"
    if flags["school"] or flags["control"] or flags["global"]:
        return "restricted"
    if flags["casting"]:
        return "casting"
    if flags["targetDependent"]:
        return "targetDependent"
    if row["gcd"]["required"] and row["gcd"]["state"] == "unknown":
        return "gcdUnknown"
    return "unresolved"


def refusal_counts(report):
    """Independent flags overlap. The four evidence groups partition readable rows."""
    counts = Counter()
    rows = report["rows"]
    require(type(report["available"]) is bool and type(report["total"]) is int
            and report["total"] == len(rows) and (report["available"] or not rows),
            "Incomplete refusal evidence")
    counts["views" if report["available"] else "missingStream"] += 1
    previous = -1
    for row in rows:
        index, actor, spell, ms, line, reason = refusal_identity(row)
        require(type(index) is int and index > previous and actor and spell and reason and type(ms) is int
                and (line is None or type(line) is int and line > 0), "Invalid refusal identity")
        previous = index
        counts["rows"] += 1
        if row["unavailable"] is not None:
            require(row["unavailable"] in ("actor", "time"), "Invalid refusal scope")
            counts["missing/" + row["unavailable"]] += 1
            continue
        cd, gcd = row["cooldown"], row["gcd"]
        kinds = {e["kind"] for e in row["nearby"]}
        require(kinds <= {"automatic", "invocation", "copy-or-duplicate", "press", "unclassified", "rapid-success"}
                and all(e["gapMs"] >= 0 for e in row["nearby"]), "Invalid nearby events")
        for event in row["nearby"]:
            if "resourceDrops" in event:
                check_resource_drops(event, actor, spell, ms, line)
            if event["kind"] != "rapid-success":
                require("rapid" not in event, "Unexpected rapid evidence")
                continue
            proof = event.get("rapid")
            require(isinstance(proof, dict) and event.get("id")
                    and all(isinstance(v, str) and v.startswith("Player-") for v in
                            (actor, proof.get("firstTarget"), proof.get("secondTarget")))
                    and proof["firstTarget"] != proof["secondTarget"], "Invalid rapid delivery")
            a, b = proof.get("firstLineIndex"), event.get("lineIndex")
            t, gap = proof.get("firstMs"), event["gapMs"]
            if "firstReceipt" in proof or "secondReceipt" in proof:
                first, second = proof.get("firstReceipt"), proof.get("secondReceipt")
                spell_id = event["id"]
                require(isinstance(spell_id, str) and spell_id.isascii() and spell_id.isdigit()
                        and not spell_id.startswith("0") and not any("aura" in k.lower() for k in proof)
                        and all(isinstance(r, dict) and r.get("event") in
                                ("SPELL_DAMAGE", "SPELL_MISSED", "SPELL_DISPEL") for r in (first, second)),
                        "Invalid direct receipts")
                x, y = first.get("lineIndex"), second.get("lineIndex")
                u, v = first.get("ms"), second.get("ms")
            else:
                require(proof.get("auraId"), "Missing aura evidence")
                x, y = proof.get("firstAuraLineIndex"), proof.get("secondAuraLineIndex")
                u, v = proof.get("firstAuraMs"), proof.get("secondAuraMs")
            # Failure line is one-based. Cast and aura indices are zero-based.
            require(all(type(n) is int for n in (a, x, b, y, line, t, u, gap, v))
                    and 0 <= a < x < b < y < line - 1 and 0 < gap < 1500
                    and t <= u < ms - gap <= v < ms and ms - gap - t < 1050
                    and u - t <= 100 and v - (ms - gap) <= 100, "Invalid rapid chronology")
        # "ready" may only mean display tolerance. Neither this nor a
        # sibling press establishes the server reason. Preserve the four groups.
        activation = cd.get("activation")
        if "activation" in cd:
            require(isinstance(activation, dict) and spell == activation.get("spell") == "5384"
                    and actor == activation.get("source") == activation.get("beneficiary")
                    and actor.startswith("Player-") and activation.get("auraId") == "202748"
                    and activation.get("kind") == "SPELL_AURA_APPLIED", "Invalid feign activation")
            at, duration = activation.get("ms"), activation.get("durationMs")
            roster, applied = activation.get("rosterLineIndex"), activation.get("lineIndex")
            require(all(type(n) is int for n in (at, duration, roster, applied, line))
                    and 0 <= roster < applied < line - 1 and 5 < ms - at < duration - 500,
                    "Invalid feign chronology")
        pool_history = cd.get("poolHistory")
        if "poolHistory" in cd:
            require(isinstance(pool_history, dict) and actor.startswith("Player-")
                    and actor == pool_history.get("actor") and spell == pool_history.get("spell")
                    and not row["repeat"], "Invalid conditional pool history")
            pool_id = pool_history.get("categoryId")
            cap, duration = pool_history.get("capacity"), pool_history.get("rechargeMs")
            roster, presses = pool_history.get("rosterLineIndex"), pool_history.get("presses")
            require(isinstance(pool_id, str) and pool_id.isascii() and pool_id.isdigit()
                    and not pool_id.startswith("0")
                    and all(type(n) is int for n in (cap, duration, roster, line))
                    and cap > 0 and duration > 500 and 0 <= roster < line - 1
                    and isinstance(presses, list) and len(presses) == cap,
                    "Invalid conditional pool history")
            prev_line, prev_ms = roster, ms + 500 - duration
            for press in presses:
                require(isinstance(press, dict), "Invalid conditional pool press")
                press_line, at = press.get("lineIndex"), press.get("ms")
                require(type(press_line) is int and type(at) is int
                        and prev_line < press_line < line - 1 and prev_ms < at < ms,
                        "Invalid conditional pool chronology")
                prev_line, prev_ms = press_line, at
            require(ms - prev_ms > 300, "Conditional pool context on a repeated key")
        pet_history = cd.get("petHistory")
        pet_command = None
        if "petHistory" in cd:
            require(isinstance(pet_history, dict) and actor.startswith("Player-")
                    and actor == pet_history.get("owner") and spell == pet_history.get("commandSpell")
                    and not row["repeat"], "Invalid pet refusal identity")
            execution, pet_command = pet_history.get("execution"), pet_history.get("command")
            roster, window = pet_history.get("rosterLineIndex"), pet_history.get("windowMs")
            require(isinstance(execution, dict) and isinstance(execution.get("source"), str)
                    and execution["source"].startswith("Pet-")
                    and isinstance(execution.get("spell"), str) and execution["spell"].isascii()
                    and execution["spell"].isdigit() and not execution["spell"].startswith("0")
                    and execution["spell"] != spell, "Invalid pet execution reference")
            pet_line, pet_ms = execution.get("lineIndex"), execution.get("ms")
            require(all(type(n) is int for n in (roster, window, pet_line, pet_ms, line))
                    and 0 <= roster < pet_line < line - 1 and 300 < ms - pet_ms < window,
                    "Invalid pet execution chronology")
            if "command" in pet_history:
                require(isinstance(pet_command, dict) and pet_command.get("source") == actor
                        and pet_command.get("spell") == spell
                        and isinstance(pet_command.get("target"), str) and pet_command["target"]
                        and pet_command["target"] not in {"nil", "0000000000000000"}
                        and pet_command["target"] == execution.get("target"),
                        "Invalid pet command reference")
                cmd_line, cmd_ms = pet_command.get("lineIndex"), pet_command.get("ms")
                require(type(cmd_line) is int and type(cmd_ms) is int
                        and roster < cmd_line < line - 1 and cmd_line != pet_line
                        and (cmd_ms <= pet_ms if cmd_line < pet_line else pet_ms <= cmd_ms)
                        and abs(cmd_ms - pet_ms) <= 500 and ms - max(cmd_ms, pet_ms) > 500,
                        "Invalid pet command chronology")
        sibling = cd.get("sibling")
        if sibling is not None:
            require(sibling["id"] != cd["pool"] and type(sibling["ms"]) is int
                    and type(cd["previous"]) is int and cd["previous"] < sibling["ms"] < ms
                    and type(sibling["lineIndex"]) is int and sibling["lineIndex"] >= 0,
                    "Invalid shared charge context")
        flags = {
            "displaySlack": cd["state"] == "ready-modeled" and cd.get("readyMs") is not None
                            and cd["readyMs"] > ms - 1,
            "sharedChargeContext": sibling is not None,
            "feignContext": activation is not None,
            "conditionalPoolContext": pool_history is not None,
            "petExecutionContext": pet_history is not None,
            "petCommandContext": pet_command is not None,
            "timer": cd["state"] == "on-cooldown-modeled",
            "global": gcd["state"] == "restricted" and gcd["required"],
            "school": bool(row["locks"]),
            "control": any(c["self"] is True and c["other"] is True for c in row["controls"]),
            "targetDependent": any(c["self"] != c["other"] for c in row["controls"]),
            "casting": row["cast"] is not None,
            "repeat": row["repeat"],
            "press": "press" in kinds,
            "rapidSuccess": "rapid-success" in kinds,
            "filtered": bool(kinds - {"automatic", "copy-or-duplicate"}),
            "automatic": bool(kinds & {"automatic", "invocation", "copy-or-duplicate"}),
        }
        if "rateStock" in cd:
            counts["rateCheck/" + rate_check(row, flags)] += 1
            counts["rateStock/" + cd["rateStock"]["kind"]] += 1
        counts["read"] += 1
        counts.update(k for k, present in flags.items() if present)
        if flags["school"] or flags["control"] or flags["global"]:
            group = "otherRestriction"
        elif flags["timer"]:
            group = "timerOnly"
        elif (flags["casting"] or flags["filtered"] or flags["targetDependent"]
              or flags["feignContext"] or flags["conditionalPoolContext"] or flags["petExecutionContext"]):
            group = "contextOnly"
        else:
            group = "unexplained"
        counts["group/" + group] += 1
    return counts


def pair_refusals(old, new, totals):
    # Historical archives predate this evidence. Do not invent zero refusals.
    if new is None:
        require(old is None, "Missing refusal review")
        totals["legacyViews"] += 1
        return
    totals.update(refusal_counts(new))
    if old is not None:
        refusal_counts(old)
        require(old["available"] == new["available"] and
                list(map(refusal_identity, old["rows"])) == list(map(refusal_identity, new["rows"])),
                "Unpaired refusal rows")


def compare(left, right, leads, *, exact=False):
    losses = []
    totals = defaultdict(Counter)
    samples = {}
    # Source id also hashes the implementation, so it must change across versions.
    def sources(run):
        by_hash = keyed(run["sources"], lambda s: s["hash"])
        return {h: s["file"] for h, s in by_hash.items()}
    require(sources(left) and sources(left) == sources(right)
            and left.get("snapshots") == right.get("snapshots"), "Different archives or snapshot policy")
    a, b = [keyed(run["views"], lambda v: v["identity"]) for run in (left, right)]
    require(a and a.keys() == b.keys(), "Unpaired views")
    for key in a:
        old, new = load(a[key]["path"]), load(b[key]["path"])
        require(old["identity"] == key and all(old[k] == new[k] for k in
                ("identity", "archive", "key", "start", "owner", "digest", "counts", "findings")),
                "Product or reconciliation drift " + key)
        totals["paired"]["views"] += 1
        alt = new["alternatives"]
        if exact:
            require(old["alternatives"] == alt, "Changed alternatives " + key)
        require("pressChecks" in alt, "Missing cooldown controls")
        count_checks(alt, totals)
        totals["cache"].update(alt["cacheReads"])
        controls = alt["actionChecks"]
        pair_refusals(old["alternatives"]["actionChecks"].get("refusals"),
                      controls.get("refusals"), totals["refusals"])
        counts = controls["counts"]
        require(all(type(v) is int and v >= 0 for v in counts.values()), "Invalid control counts")
        expected = Counter()
        for name, n in counts.items():
            if name in ("completion/excluded", "completion/later-than-model"):
                expected[name] += n
            elif name == "not-ready/both-clear":
                expected["not-ready"] += n
            elif name.endswith("/restricted") and not name.startswith("not-ready/"):
                expected[name.rsplit("/", 1)[0]] += n
        require(Counter(i["test"] for i in controls["leads"]) == expected, "Missing control leads")
        totals["controls"].update(counts)
        for lead in controls["leads"]:
            leads.write(json.dumps(dict(view=new["key"], **lead), ensure_ascii=False) + "\n")
            totals["leads"][lead["test"]] += 1
            samples.setdefault(lead["test"], [new["key"], lead])
        mitigation = alt["mitigation"]
        totals["timing"].update(mitigation["counts"])
        variants = sum(len(r["variants"]) for r in mitigation["results"])
        require(variants == mitigation["counts"].get("variants", 0)
                == mitigation["counts"].get("verifiedVariants", 0), "Incomplete shift verification")
        for r in mitigation["results"]:
            require(r["baseline"] and len({v["movement"] for v in r["variants"]}) == len(r["variants"]),
                    "Unpaired shift")
            for v in r["variants"]:
                require(abs(v["movement"]) in (1000, 2000) and v["at"] == r["at"] + v["movement"]
                        and v["n"] == len(v["events"]) > 0 and v["excluded"] >= v["unknown"] >= 0
                        and isclose(sum(e["delta"] for e in v["events"]), v["delta"], abs_tol=1e-6)
                        and isclose(v["lostProtection"] - v["gainedProtection"], v["delta"], abs_tol=1e-6),
                        "Unreconciled timing shift")
                direction = "less" if v["delta"] < 0 else "more" if v["delta"] > 0 else "same"
                label = f'{v["status"]}/{v["movement"]}/{direction}'
                totals["shifts"][label] += 1
                if not v["excluded"]:
                    totals["completeShifts"][label] += 1
        x, y = [keyed(m["windows"], window_key) for m in (old["alternatives"], alt)]
        require(x.keys() == y.keys(), "Window inventory changed")
        for wk in x:
            compare_window(x[wk], y[wk], totals, samples, new["key"], losses)
    for label, run in (("before", left), ("after", right)):
        require(totals[label] == Counter(run["stats"]["options"]) and
                totals["paired"]["windows"] == run["stats"]["windows"], "Truncated options")
    require(totals["paired"]["actions"] > 0, "Empty run")
    targets = {label: unknown_targets(totals[label + "Groups"], totals["unclassified"][label])
               for label in ("before", "after")}
    return dict(totals, samples=samples, baseline=left["run"], run=right["run"],
                unknownTargets=targets, lostConditional=losses)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("before")
    cli.add_argument("after")
    cli.add_argument("output")
    cli.add_argument("--preserve-conditional", action="store_true",
                     help="Fail on each lost positive even if many other actions improved")
    cli.add_argument("--exact-alternatives", action="store_true",
                     help="Require identical alternatives, including timing, chains and evidence")
    args = cli.parse_args()
    out = Path(args.output)
    with out.with_suffix(".leads.jsonl").open("w") as stream:
        data = compare(load(args.before), load(args.after), stream, exact=args.exact_alternatives)
    out.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n")
    print(data["paired"], data["after"], data["leads"])
    if args.preserve_conditional and data["lostConditional"]:
        raise SystemExit(f"{len(data['lostConditional'])} conditional actions lost. See {out}")
