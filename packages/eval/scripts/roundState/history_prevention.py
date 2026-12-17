"""Inventory published fixes and score paired historical reverse patches.

Inputs are local audit artifacts. No logs, ticket text or model calls are
required. A module association is not a prediction that a bug is prevented.
"""
import argparse
from collections import Counter
import csv
from hashlib import sha256
import json
from pathlib import Path
import re

from inheritance_gate import collect


# Group by the changed implementation, never by a keyword in a ticket title.
# A ticket can touch several mechanisms. Keep all such associations.
GROUPS = {
    "冷却与资源": "cooldowns talentScriptedCooldowns cooldownTiming offListPress hiddenPress enemyCDs enemyCd ownerCd teamCd ownerCdSetup hasteScaledCooldowns hasteRating spellManaCost mana resourceAt resourceSnapshot cdTriggerPrior pvpTrinketUses trinketType",
    "施法与打断": "castBarOutcomes castPress castCancels castCommitSpans castStopEvidence castMissRows castStopped noHealCast hardCastOutcome kickAudit kickLockout kickPriority kick enemyInterrupts enemyHardCast refusedPress lockLateOverride spellOutcomes spellOutcomeLines pressRow",
    "控制与驱散": "ccTrinketAnalysis cannotCastIntervals drAnalysis drCategories ccTargetState silence dispelAnalysis minorDispels dispelKind backlashDispel massDispel cleanse trinketCcOnTeam ccOnEnemy ccUse aoeCcFolding stealthControl stealthActionEnd controlRejectedPresses purgeFolding brokenRowBreaker",
    "防御与吸收": "enemyDefensives enemyDef selfDefensiveMechanism mitigationComponents mitigationData mitigationVerdicts talentMitigationModifiers ownShieldAbsorb stackedDefensives friendlyCheatDeath allyCopyWall",
    "光环与效果": "auraIntervals auraRebroadcast auraEndCause combatStates auraOnlyActivations auraActivation auraSurelyUp buffDuration talentDurationTooltips castEffectAuras pressEffectChains effectHolder",
    "回合与死亡": "roundEnd arenaLeave unitDeath death deathOutcomeAnalysis deathRecapReasons killingBlow unitDestroyed",
    "血量与伤害": "advancedActions maxHpLag incomingPressure externalDamage dampening healingGaps enemyCausedSelfDamage",
    "距离与位置": "positionAnalysis positionSampling losAnalysis visionObscured spellRange rootReachability summonReachability gapClosers",
    "攻防窗口与判断": "burstAnswered burstLedger burstWindowDecisionPoints burstWindowResponse offensiveWindows offensiveWasteAnalysis offensiveAuraOccurrences killAttempts killWindowFacts killWindowTargetSelection crisisDecisionPoints counterfactual healerExposureAnalysis healerOffenseAnalysis candidateFindings",
}
BY_NAME = {name: group for group, names in GROUPS.items() for name in names.split()}


def classify(paths):
    """Return the actual files behind each tag. Keep gate-only fixes separate."""
    grouped = {}
    for p in sorted(set(paths)):
        if p.startswith("packages/analysis/src/"):
            domain = BY_NAME.get(Path(p).stem)
            if not domain:
                if "/data/" in p:
                    domain = "规则数据"
                elif "/context/" in p or "/prompts/" in p:
                    domain = "上下文与呈现"
                else:
                    domain = "其他分析"
        elif p.startswith(("packages/parser/", "packages/parser-compat/", "packages/log-pipeline/")):
            domain = "日志与解析"
        elif p.startswith("packages/desktop/"):
            domain = "桌面与存储"
        elif p.startswith("packages/eval/"):
            domain = "验证与评测"
        else:
            domain = "工具与生成"
        grouped.setdefault(domain, []).append(p)
    return grouped


def primary(groups):
    product = set(groups) - {"验证与评测", "工具与生成"}
    if not product:
        return "验证与评测" if "验证与评测" in groups else "工具与生成" if groups else "无可比源码"
    specific = product & set(GROUPS)
    candidates = specific or product
    if len(candidates) > 1:
        return "跨机制"
    return next(iter(candidates))


def load(path):
    return json.loads(path.read_text(encoding="utf-8"))


def report(path):
    """Validate suite collection, counts and command status before scoring."""
    rc, files, checkout = load(path.with_suffix(".meta"))
    data = load(path)
    if rc != (0 if data["success"] else 1) or len(files) != len(set(files)):
        raise ValueError(f"Exit code or file inventory mismatch in {path}")
    prefix = "packages/analysis/"
    expected = {prefix + file for file in files}
    cases = collect(Path(checkout), [path], expected)
    failures = {}
    for suite in data["testResults"]:
        rel = Path(suite["name"]).relative_to(checkout).as_posix()
        seen = Counter()
        for case in suite["assertionResults"]:
            name = case["fullName"]
            seen[name] += 1
            if case["status"] == "failed":
                messages = case.get("failureMessages") or []
                failures[(rel, name, seen[name])] = bool(messages) and all(
                    msg.startswith("AssertionError:") for msg in messages)
    return cases, failures


def score(clean, trial, failures, linked, added):
    """Count only pass-to-assertion-failure transitions on an identical inventory."""
    if not clean or clean.keys() != trial.keys():
        raise ValueError("Unpaired case inventory")
    if any(s not in ("passed", "pending", "todo", "skipped") for s in clean.values()):
        raise ValueError("Baseline has pre-existing errors")
    if {k for k, v in trial.items() if v == "failed"} != failures.keys():
        raise ValueError("Failure details do not match the run")
    if any(clean[k] != v and (clean[k], v) != ("passed", "failed") for k, v in trial.items()):
        raise ValueError("Skip or status drift")
    detected = Counter()
    for (file, name, _), assertion in failures.items():
        uid = sha256(name.encode()).hexdigest()[:20]
        if not assertion:
            detected["runtime"] += 1
        elif file in added:
            detected["added"] += 1
        elif (file, uid) in linked:
            detected["linked"] += 1
        else:
            detected["other"] += 1
    if detected["runtime"]:
        verdict = "运行错误或混合失败"
    elif detected["added"]:
        verdict = "新旧均检出" if detected["linked"] or detected["other"] else "仅新增测试检出"
    else:
        verdict = "仅既有测试检出" if failures else "所选测试未检出"
    return verdict, detected


def read_baseline(root, expected):
    clean = {}
    for path in sorted(root.glob("base-*.json")):
        cases, errors = report(path)
        if errors or set(cases) & set(clean):
            raise ValueError(f"Invalid baseline shard {path}")
        clean.update(cases)
    if {p.stem for p in root.glob("T*.json")} != expected:
        raise ValueError("Incomplete or extra reverse-patch runs")
    if not clean:
        raise ValueError("Missing baseline")
    return clean


def evaluate(root, plan, added, require_all, supplement=None):
    clean = read_baseline(root, set(plan))
    if supplement:
        more = read_baseline(supplement, set(plan))
        if {k[0] for k in clean} & {k[0] for k in more}:
            raise ValueError("Supplement repeats a baseline file")
        clean.update(more)
    results = {}
    for ticket, (sha, paths, links, _) in plan.items():
        path = root / (ticket + ".json")
        trial, failures = report(path)
        if supplement:
            other = supplement / path.name
            if other.with_suffix(".patch").read_bytes() != path.with_suffix(".patch").read_bytes():
                raise ValueError(f"Supplement used a different patch for {ticket}")
            more, errors = report(other)
            if trial.keys() & more.keys():
                raise ValueError(f"Repeated test in supplement for {ticket}")
            trial.update(more)
            failures.update(errors)
        files = {key[0] for key in trial}
        legacy = {row[0] for row in links}
        if not legacy <= files or not files <= legacy | added or (require_all and not added <= files):
            raise ValueError(f"Missing or unexpected tests for {ticket}")
        reference = {k: v for k, v in clean.items() if k[0] in files}
        linked = {(file, uid) for file, _, uid in links}
        missing = len(reference.keys() - trial.keys())
        extra = len(trial.keys() - reference.keys())
        if missing or extra:
            # Table-driven tests can lose their own cases when a row is deleted.
            # This is an inventory failure, never a passing mutation or a kill.
            matched = reference.keys() & trial.keys()
            counts = Counter()
            if matched:
                _, counts = score(
                    {k: reference[k] for k in matched}, {k: trial[k] for k in matched},
                    {k: v for k, v in failures.items() if k in matched}, linked, added,
                )
            verdict = "用例清单变化"
        else:
            verdict, counts = score(reference, trial, failures, linked, added)
        patch = path.with_suffix(".patch").read_bytes()
        changed = set(re.findall(rb"^diff --git a/([^ ]+) b/", patch, re.M))
        if changed != {p.encode() for p in paths} or not re.fullmatch(r"[0-9a-f]{40}", sha):
            raise ValueError(f"Patch inventory mismatch for {ticket}")
        results[ticket] = {
            "反向提交": sha, "反向文件": " | ".join(paths),
            "补丁指纹": sha256(patch).hexdigest(), "配对用例": len(trial) - extra, "丢失用例": missing, "多出用例": extra,
            "工单旧断言失败": counts["linked"], "同文件其他断言失败": counts["other"],
            "新增断言失败": counts["added"], "运行错误": counts["runtime"], "实验": verdict,
        }
    return results


def boundary_status(entries, landed):
    """Net sites per file across all revisions of one ticket, not the union.

    A later commit can undo a trial reader added on the same ticket. Compare
    statement fingerprints separately from actual site counts. A signature
    change can trip a gate while preserving the number of reads.
    """
    signatures, sites = Counter(), Counter()
    touched = False
    for entry in entries:
        if entry["sha"] not in landed or entry["baselineViolations"]:
            raise ValueError("Unrelated change or invalid boundary reference")
        touched |= bool(entry["reverseViolations"])
        for field, delta in (("priorStatements", 1), ("fixedStatements", -1)):
            for site in entry[field]:
                if site["file"] != entry["file"]:
                    raise ValueError("Boundary site belongs to another file")
                key = (entry["file"], site["rule"], site["symbol"])
                sites[key] += delta
                signatures[key + (site["signature"],)] += delta
    if +sites:
        status = "回退增加访问"
    elif -sites:
        status = "回退减少访问"
    elif +signatures or -signatures:
        status = "仅签名变化"
    elif touched:
        status = "工单内抵消"
    else:
        status = "访问不变" if entries else "范围外"
    return {
        "回退边界": status, "受检文件版本": len(entries),
        "增加点": sum((+sites).values()), "减少点": sum((-sites).values()),
        "复查位置": " | ".join(f"{f} {rule} {symbol} {count:+d}"
                              for (f, rule, symbol), count in sorted(sites.items()) if count),
    }


def inventory(impacts, plan, results, boundaries):
    pub = {k: v for k, v in impacts.items() if v["state"] == "published"}
    if not set(plan) <= pub.keys() or set(plan) != set(results) or set(boundaries) != pub.keys():
        raise ValueError("Ticket inventory mismatch")
    rows = []
    for ticket, item in pub.items():
        if not re.fullmatch(r"T[0-9]+[a-z]?", ticket):
            raise ValueError("Invalid ticket identifier")
        groups = classify(item["source"])
        row = {
            "工单": ticket, "归类": primary(groups), "机制": " | ".join(sorted(groups)),
            "文件证据": json.dumps(groups, ensure_ascii=False), "历史范围": item["impact"],
            "实验": "未实验",
        }
        row.update(boundary_status(boundaries[ticket], item["landed"]))
        if ticket in results:
            sha, paths, _, _ = plan[ticket]
            if sha not in item["landed"] or not set(paths) <= set(item["source"]):
                raise ValueError(f"Unrelated historical patch for {ticket}")
            row.update(results[ticket])
        rows.append(row)
    return sorted(rows, key=lambda r: (int(re.match(r"T([0-9]+)", r["工单"])[1]), r["工单"]))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ("impacts", "boundaries", "plan", "reports", "added", "output"):
        parser.add_argument(arg, type=Path)
    parser.add_argument("--require-all", action="store_true", help="Require every added file on each mutant")
    parser.add_argument("--supplement", type=Path,
                        help="Additional test-only reports on the same runtime and reverse patches")
    args = parser.parse_args()
    plan = load(args.plan)
    added = set(args.added.read_text().splitlines())
    if not added or not plan:
        raise ValueError("Empty plan or added-test manifest")
    results = evaluate(args.reports, plan, added, args.require_all, args.supplement)
    rows = inventory(load(args.impacts), plan, results, load(args.boundaries))
    with args.output.open("w", encoding="utf-8-sig", newline="") as out:
        writer = csv.DictWriter(out, fieldnames=list(dict.fromkeys(k for row in rows for k in row)))
        writer.writeheader()
        writer.writerows(rows)
    print(len(rows), Counter(r["实验"] for r in rows))


if __name__ == "__main__":
    main()
