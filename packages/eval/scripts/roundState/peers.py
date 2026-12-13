#!/usr/bin/env python3
"""Offline peer retrieval for first observed Medallion after hard CC.

Usage: python3 packages/eval/scripts/roundState/peers.py RUN
Only the parsed half-second replay contributes to features and labels. Raw
COMBATANT_INFO serves as a spot check of the parsed personal-rating field.
"""
import argparse
from collections import Counter, defaultdict
import csv
from dataclasses import dataclass
from datetime import datetime, timezone
import gzip
import hashlib
from heapq import nsmallest
import json
from math import ceil
from pathlib import Path
from random import Random
import re
from statistics import mean


HORIZON_MS = 3000
MIN_RATING = 2100
MIN_NEIGHBORS = 10
NEIGHBORS = 15
FOLDS = 5
MEDALLION = "336126"
OWNED_BASIS = "equipped; use state unobserved"
BRACKET = re.compile(r"\bBracket: (.*?)\s+\|")
RATING = re.compile(r"\byour personal rating in this bracket is (\d+)\b")
HARD_CC_GROUPS = ("stun", "incapacitate", "disorient")
DR_TABLE = Path(__file__).resolve().parents[3] / "analysis/src/data/drCategoriesGenerated.ts"


@dataclass(frozen=True)
class Opportunity:
    index: int
    archive: str
    player: str
    roster: frozenset[str]
    team: str
    healer: bool
    rating: int
    time: float
    hp: float
    party_min_hp: float
    damage_pct: float
    healer_cc: bool
    cc_group: str
    cc_name: str
    cc_ms: int
    sample_line: int | None
    outcome: bool
    press_time: float | None


def load_cc(table=DR_TABLE):
    generated = table.read_text()
    categories = json.loads(generated[generated.index(" = {") + 3: generated.rindex("};") + 1])
    return {spell: group for group in HARD_CC_GROUPS for spell in categories[group]}


def owner_ratings(text):
    bracket = BRACKET.search(text)
    personal = RATING.search(text)
    return bracket[1] if bracket else None, int(personal[1]) if personal else None


def medallion(unit):
    return next((c for c in unit["cooldowns"] if c["id"] == MEDALLION), None)


def controls(unit, opponents, categories):
    return [cc for cc in unit["controls"] if cc["source"] in opponents and cc["id"] in categories]


def fresh_hp(unit, at_ms):
    sample = unit["sampleMs"]
    return (unit["hp"] is not None and sample is not None
            and 0 <= at_ms - sample <= 2000 and not unit["dead"])


def opportunities(index, archive, owner, replay, rating, categories):
    players = replay["players"]
    position = next((i for i, p in enumerate(players) if p["name"] == owner), None)
    if position is None or not replay["frames"]:
        return []
    player = players[position]
    teammates = [i for i, p in enumerate(players) if p["side"] == player["side"]]
    if len(teammates) != 3 or len(players) != 6:
        return []
    opponents = {p["id"] for p in players if p["side"] != player["side"]}
    healer_partner = next((i for i in teammates if i != position and players[i]["healer"]), None)
    start = replay["start"]
    frames = replay["frames"]
    final_ms = start + round(frames[-1]["t"] * 1000)
    presses = sorted({
        cd["pressMs"] for frame in frames
        if (cd := medallion(frame["units"][position])) and cd["pressMs"] is not None
    })
    first_press = presses[0] if presses else None
    roster = frozenset(p["id"] for p in players)
    rows = []
    last_observed_frame = start - 1
    last_used_window = -HORIZON_MS
    for frame in frames:
        t = frame["t"]
        at_ms = start + round(t * 1000)
        previous_frame = last_observed_frame
        last_observed_frame = at_ms
        if first_press is not None and at_ms >= first_press:
            break
        if t < 5 or at_ms + HORIZON_MS > final_ms or at_ms - last_used_window < HORIZON_MS:
            continue
        own = frame["units"][position]
        cd = medallion(own)
        if not cd or cd["basis"] != OWNED_BASIS or cd["pressMs"] is not None:
            continue
        if not all(fresh_hp(frame["units"][i], at_ms) for i in teammates):
            continue
        landed = [cc for cc in controls(own, opponents, categories)
                  if previous_frame < cc["from"] <= at_ms]
        if not landed:
            continue
        last_used_window = at_ms
        cc = min(landed, key=lambda c: (c["from"], c["id"], c["source"]))
        ally_locked = (healer_partner is not None
                       and bool(controls(frame["units"][healer_partner], opponents, categories)))
        result = first_press is not None and at_ms < first_press <= at_ms + HORIZON_MS
        rows.append(Opportunity(
            index, archive, player["id"], roster, player["spec"], player["healer"],
            rating, t, own["hp"], min(frame["units"][i]["hp"] for i in teammates),
            min(100, 100 * own["damage"] / own["maxHp"]) if own["maxHp"] else 0,
            ally_locked, categories[cc["id"]], cc["name"], cc["from"], own["sampleLine"],
            result, (first_press - start) / 1000 if result else None,
        ))
    return rows


def fold_of(guid):
    return int.from_bytes(hashlib.sha256(guid.encode()).digest()[:4], "big") % FOLDS


def no_overlap(pool, withheld):
    blocked_roster = set().union(*(row.roster for row in withheld))
    blocked_archives = {row.archive for row in withheld}
    return [row for row in pool if not row.roster & blocked_roster and row.archive not in blocked_archives]


def distance(a, b, expanded):
    delta = abs(a.hp - b.hp) / 25 + abs(min(a.time, 120) - min(b.time, 120)) / 60
    if expanded:
        delta += (abs(a.party_min_hp - b.party_min_hp) / 25
                  + abs(a.damage_pct - b.damage_pct) / 25
                  + 0.75 * (a.healer_cc != b.healer_cc)
                  + 0.75 * (a.cc_group != b.cc_group))
    return delta


def neighbors(row, pool, expanded=True):
    """At most one training window per character and source archive."""
    best = {}
    for other in pool:
        if row.healer != other.healer:
            continue
        d = distance(row, other, expanded)
        key = (d, other.index, other.time)
        if other.player not in best or key < best[other.player][0]:
            best[other.player] = (key, other)
    ordered = nsmallest(NEIGHBORS * 2, best.values(), key=lambda entry: entry[0])
    picked, archives = [], set()
    for key, other in ordered:
        if other.archive in archives:
            continue
        archives.add(other.archive)
        picked.append((key[0], other))
        if len(picked) == NEIGHBORS:
            break
    return picked


def average_precision(labels, scores):
    """Threshold-group ties so ranking has no accidental order advantage."""
    positives = sum(labels)
    if not positives:
        return None
    ranked = sorted(zip(scores, labels), reverse=True)
    previous_tp = tp = seen = 0
    area = 0.0
    for i, (score, label) in enumerate(ranked):
        tp += label
        seen += 1
        if i + 1 == len(ranked) or ranked[i + 1][0] != score:
            area += (tp - previous_tp) / positives * tp / seen
            previous_tp = tp
    return area


def metrics(labels, scores):
    if not labels:
        return None
    budget = max(1, ceil(len(labels) / 10))
    threshold = sorted(scores, reverse=True)[budget - 1]
    above = [y for y, score in zip(labels, scores) if score > threshold]
    tied = [y for y, score in zip(labels, scores) if score == threshold]
    hits = sum(above) + (budget - len(above)) * mean(tied)
    return {"ap": average_precision(labels, scores),
            "brier": mean((s - y) ** 2 for s, y in zip(scores, labels)),
            "top10_expected_hits": hits, "top10_budget": budget}


def bootstrap_difference(predictions, count=300):
    clusters = defaultdict(list)
    for row, base, simple, expanded in predictions:
        clusters[row.player].append((row.outcome, simple, expanded))
    if len(clusters) < 2:
        return None
    grouped = list(clusters.values())
    rand = Random(33)
    deltas = []
    for _ in range(count):
        sample = [v for group in rand.choices(grouped, k=len(grouped)) for v in group]
        y, simple, expanded = zip(*sample)
        if not any(y):
            continue
        deltas.append(average_precision(y, expanded) - average_precision(y, simple))
    if not deltas:
        return None
    deltas.sort()
    return [deltas[int((len(deltas) - 1) * q)] for q in (0.025, 0.975)]


def score(pool):
    predictions = []
    splits = []
    for fold in range(FOLDS):
        test = [r for r in pool if fold_of(r.player) == fold]
        train = no_overlap(pool, test)
        train_roster = set().union(*(r.roster for r in train))
        test_roster = set().union(*(r.roster for r in test))
        assert not train_roster & test_roster
        assert not {r.archive for r in train} & {r.archive for r in test}
        scored = 0
        for row in test:
            simple = neighbors(row, train, expanded=False)
            expanded = neighbors(row, train)
            if min(len(simple), len(expanded)) < MIN_NEIGHBORS:
                continue
            prevalence = mean(r.outcome for r in train if r.healer == row.healer)
            predictions.append((row, prevalence, mean(r.outcome for _, r in simple),
                                mean(r.outcome for _, r in expanded)))
            scored += 1
        splits.append({"fold": fold, "train_windows": len(train), "test_windows": len(test),
                       "scored_windows": scored, "train_characters": len({r.player for r in train}),
                       "test_characters": len({r.player for r in test}),
                       "overlapping_roster_guids": len(train_roster & test_roster)})
    labels = [r.outcome for r, *_ in predictions]
    models = {name: metrics(labels, [r[pos] for r in predictions])
              for pos, name in enumerate(("role_rate", "hp_and_time", "context_neighbors"), 1)}
    return {
        "windows": len(labels), "positive": sum(labels),
        "characters": len({r.player for r, *_ in predictions}), "models": models,
        "expanded_minus_simple_ap_character_bootstrap_95": bootstrap_difference(predictions),
        "folds": splits,
    }


def raw_personal_rating(path, round_no, guid):
    opener = gzip.open if path.suffix == ".gz" else open
    per_round = {}
    active = 0
    with opener(path, "rt", encoding="utf-8", errors="replace") as stream:
        for line_number, line in enumerate(stream, 1):
            if "  ARENA_MATCH_START," in line:
                active += 1
                if active > round_no:
                    break
            if f"  COMBATANT_INFO,{guid}," in line:
                row = next(csv.reader([line.split("  ", 1)[1].strip()]))
                if row[-2].isdigit():
                    per_round[active] = (int(row[-2]), line_number)
                    if active == round_no:
                        break
    return per_round[max(per_round)] if per_round else (None, None)


def example(row, pool):
    reference = neighbors(row, no_overlap(pool, [row]))
    supporting = []
    if row.healer_cc:
        supporting.append("队医同时受硬控")
    suffix = "，" + "，".join(supporting) if supporting else ""
    lines = [
        f"{row.time:.1f} 秒｜{row.team}，个人分 {row.rating}，观察到 {row.cc_name}；"
        f"自身 {row.hp:.0f}%、队内最低 {row.party_min_hp:.0f}%、近 3 秒自身承伤约最大生命 {row.damage_pct:.0f}%{suffix}。",
        (f"本局原始成功施放时间 {row.press_time:.3f} 秒。"
         if row.outcome else "本局接下来 3 秒窗口未观察到首次成功交章。"),
    ]
    if row.sample_line is not None:
        lines.append(f"血量样本对应回合原始日志第 {row.sample_line + 1} 行，控制施加绝对毫秒 {row.cc_ms}。")
    if len(reference) < MIN_NEIGHBORS:
        lines.append("排除本回合全部角色与相同归档后，相似参照不足。")
        return lines
    lines.append(
        f"{len(reference)} 位不同角色、不同归档的相似窗口中，{sum(r.outcome for _, r in reference)} 位在 3 秒内交章。"
        "相似度比较血量、承伤、时间、控制类别及队医控制。这里只描述实际选择。"
    )
    for _, peer in reference[:3]:
        action = f"{peer.press_time:.3f} 秒交章" if peer.outcome else "接下来 3 秒未观察到交章"
        lines.append(f"参照回放 #{peer.index}，{peer.team} {peer.rating} 分，{peer.time:.1f} 秒 "
                     f"{peer.cc_name}，自身 {peer.hp:.0f}% / 队内最低 {peer.party_min_hp:.0f}%，{action}。")
    return lines


def examine(run):
    manifest = json.loads((run / "manifest.json").read_text())
    categories = load_cc()
    counts = Counter()
    rating_checks = []
    pool = []
    viewed = {}
    sessions = {}
    dedup = set()
    for file in sorted((run / "out").glob("*.gz"), key=lambda f: int(f.stem)):
        index = int(file.stem)
        group, _, raw, rnd, owner, _ = manifest[index - 1]
        with gzip.open(file, "rt") as stream:
            replay = json.load(stream)
        counts["available_views"] += 1
        bracket, rating = owner_ratings(replay["text"])
        if bracket != "Rated Solo Shuffle":
            counts["non_shuffle"] += 1
            continue
        if rating is None:
            counts["missing_personal_rating"] += 1
            continue
        if index == 1 or len(rating_checks) < 12 and counts["available_views"] % 7 == 0:
            p = next((p for p in replay["players"] if p["name"] == owner), None)
            raw_rating, raw_line = raw_personal_rating(Path(raw), rnd, p["id"]) if p else (None, None)
            rating_checks.append({"view": index, "parsed": rating, "raw": raw_rating,
                                  "raw_line": raw_line, "match": raw_rating == rating})
        if rating < MIN_RATING:
            counts["below_personal_rating"] += 1
            continue
        counts["high_personal_rating_views"] += 1
        rows = opportunities(index, raw, owner, replay, rating, categories)
        viewed[index] = rows
        if rows:
            sessions[index] = replay["start"]
        # Keep source round and actor only once, including duplicate perspectives.
        for r in rows:
            signature = (replay["start"], r.roster, r.player, r.time)
            if signature not in dedup:
                pool.append(r)
                dedup.add(signature)

    dates = sorted(datetime.fromtimestamp(t / 1000, timezone.utc).date().isoformat()
                   for t in sessions.values())
    views = {}
    for index, rows in viewed.items():
        if rows:
            first_observed_use = next((r for r in rows if r.outcome), None)
            views[str(index)] = example(first_observed_use or rows[0], pool)
    if "1" not in views:
        views["1"] = ["高分对照任务在本回放没有符合条件的首次章窗口。"]
    return {"summary": {
        "task": "个人分至少 2100 的单排记录者，观察到新硬控后未来 3 秒是否首次成功交章。",
        "eligibility": "装备 Medallion、当前未见使用、组三位仍存活且过去 2 秒有血量；只纳入首个可见控后半秒帧，窗口互不重叠。",
        "sources": "已解析真实单排回放，个人分取记录者 COMBATANT_INFO 解析结果，不以队伍或大厅 MMR 筛选。",
        "window_dates_utc": [dates[0], dates[-1]] if dates else [],
        "previous_research": (
            "先前公共 3v3 奶龙研究预测首发时间膨胀。新角色上最低血量及时间基线 AP 34.4%，"
            "丰富信号模型 30.9%；目标关联追加实验亦未证实稳定收益。该任务与本轮首交章不同。"
        ),
        "source_counts": dict(counts), "eligible_windows": len(pool),
        "eligible_positive": sum(r.outcome for r in pool),
        "eligible_characters": len({r.player for r in pool}),
        "eligible_archives": len({r.archive for r in pool}),
        "rating_raw_spot_checks": rating_checks,
        "evaluation": score(pool),
        "limits": "仅覆盖可见的首次交章行为。极快已解控的按键、潜在隐蔽按键、缺读数和宠物控不进入窗口。GUID 无法合并同一账号跨角色，训练和测试横跨补丁。个人分是固定试验筛选条件，历史样本具选择偏差。相似行为不能证明最佳决策。",
    }, "views": views}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("run", type=Path)
    args = parser.parse_args()
    artifact = examine(args.run)
    output = args.run / "components" / "peers.json"
    output.parent.mkdir(parents=True, exist_ok=True)
    temp = output.with_suffix(".json.tmp")
    temp.write_text(json.dumps(artifact, ensure_ascii=False, indent=2) + "\n")
    temp.replace(output)
    print(json.dumps(artifact["summary"], ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
