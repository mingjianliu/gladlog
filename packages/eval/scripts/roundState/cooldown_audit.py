#!/usr/bin/env python3
"""Compare modeled cooldowns with later raw successes in replay samples.

Usage: python3 packages/eval/scripts/roundState/cooldown_audit.py RUN
The scope is repeated, replay-visible skill successes with a printed kit
recharge. This test only measures predictions contradicted by actual presses.
"""
import argparse
from collections import Counter, defaultdict
import csv
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
import gzip
import json
from pathlib import Path
import re


MEDALLION = "336126"
HALF_SECOND_MS = 500
TIMESTAMP = re.compile(
    r"^(\d+)/(\d+)/(\d+) (\d+):(\d+):(\d+)\.(\d{3})"
    r"(?:\d{1,3}|([+-]\d+(?:\.\d+)?))?  "
)
UNIT = re.compile(r'<unit id="\d+" name="([^"]+)"')
KIT = re.compile(r"(?:^|, )([^\[\]]+?) \[(?:\d+(?:\.\d+)?–)?(\d+(?:\.\d+)?)s(?:, (\d+) Charges)?[^\]]*\]")
COOLDOWN_LINE = re.compile(r"^\s*<cooldowns>(.*)</cooldowns>")
SUCCESS = "  SPELL_CAST_SUCCESS,"
READY = "ready-modeled"
DOWN = "on-cooldown-modeled"


@dataclass(frozen=True)
class Entry:
    player: str
    name: str
    spell: str
    at_ms: int
    relative_time: float
    recharge_ms: int
    charges: int
    previous: tuple[int, ...]
    snapshot_ms: int
    model_state: str
    model_ready_ms: int | None
    basis: str


def read_epoch(line):
    m = TIMESTAMP.match(line)
    if not m:
        return None, False
    month, day, year, hour, minute, sec, millis = map(int, m.groups()[:7])
    tz = timezone(timedelta(hours=float(m[8]))) if m[8] else timezone.utc
    moment = datetime(year, month, day, hour, minute, sec, millis * 1000, tzinfo=tz)
    return round(moment.timestamp() * 1000), m[8] is not None


def kit_from_context(text):
    by_name = {}
    player = None
    for line in text.splitlines():
        if m := UNIT.search(line):
            player = m[1]
        elif "</unit>" in line:
            player = None
        elif player and (m := COOLDOWN_LINE.match(line)):
            by_name[player] = {name: (round(float(s) * 1000), int(charges or 1))
                               for name, s, charges in KIT.findall(m[1])}
    return by_name


def raw_witnesses(archive, requests):
    """Match (round start, ordinal, GUID, spell ID, milliseconds) directly."""
    pending = defaultdict(set)
    by_actor_time = defaultdict(set)
    round_lookup = defaultdict(set)
    for start, ordinal, player, spell, at in requests:
        pending[start].add((player, spell, at))
        by_actor_time[start].add((player, at))
        round_lookup[ordinal].add(start)
    opener = gzip.open if archive.suffix == ".gz" else open
    found = {}
    ordinal = 0
    current = None
    shift = 0
    with opener(archive, "rt", encoding="utf-8", errors="replace") as stream:
        for number, line in enumerate(stream, 1):
            if "  ARENA_MATCH_START," in line:
                ordinal += 1
                stamp, signed = read_epoch(line)
                current = stamp if stamp in pending else None
                if current is None and stamp is not None and not signed:
                    eligible = [s for s in round_lookup[ordinal] if abs(s - stamp) <= 15 * 3600_000
                                and (s - stamp) % (15 * 60_000) == 0]
                    if len(eligible) == 1:
                        current = eligible[0]
                shift = current - stamp if current is not None else 0
                continue
            if current is None or not pending[current] or SUCCESS not in line:
                continue
            payload = line.split(SUCCESS, 1)[1].rstrip()
            player = payload.split(",", 1)[0]
            stamp, _ = read_epoch(line)
            if stamp is None:
                continue
            at = stamp + shift
            if (player, at) not in by_actor_time[current]:
                continue
            row = next(csv.reader([payload]))
            if len(row) <= 9:
                continue
            spell = row[8]
            key = player, spell, at
            if key in pending[current]:
                pending[current].remove(key)
                found[(current, *key)] = number
                if not any(pending.values()):
                    break
    return found


def delayed_batch_near(path, line_number):
    """Check for a long silence followed by a dense raw burst at a cast."""
    opener = gzip.open if path.suffix == ".gz" else open
    prev = None
    candidates = []
    event_ms = None
    with opener(path, "rt", encoding="utf-8", errors="replace") as stream:
        for number, line in enumerate(stream, 1):
            if number < line_number - 2500:
                continue
            if number > line_number + 2500:
                break
            at, _ = read_epoch(line)
            if at is None:
                continue
            if prev is not None and at - prev >= 10_000:
                candidates.append([prev, at, defaultdict(int)])
            if number == line_number:
                event_ms = at
            for _, resumed, bursts in candidates:
                if 0 <= at - resumed <= 3000:
                    bursts[at // 100] += 1
            prev = at
    if event_ms is None:
        return None
    for before, resumed, bursts in candidates:
        peak = max(bursts.values(), default=0)
        if 0 <= event_ms - resumed <= 3000 and peak >= 100:
            return {"gap_ms": resumed - before, "burst_rows_in_100ms": peak,
                    "witness_ms_after_resume": event_ms - resumed}
    return None


def assess_residual_timing(rows, manifest):
    reported = []
    for row in rows:
        if row["state"] != "contradicted":
            continue
        path = Path(manifest[row["index"] - 1][2])
        batch = delayed_batch_near(path, row["raw_previous_line"]) or delayed_batch_near(path, row["raw_line"])
        row["timing_review"] = "timing_uncertain" if batch else "no_dense_batch_near_witness"
        if batch:
            row["raw_batch"] = batch
        reported.append(row)
    return {
        "candidate_residuals": len(reported),
        "witness_timing_uncertain": sum(r["timing_review"] == "timing_uncertain" for r in reported),
        "without_this_timing_warning": sum(r["timing_review"] != "timing_uncertain" for r in reported),
    }


def entries(replay):
    start = replay["start"]
    kit = kit_from_context(replay["text"])
    points = defaultdict(list)
    presses = defaultdict(set)
    for frame in replay["frames"]:
        ms = start + round(frame["t"] * 1000)
        for player, unit in zip(replay["players"], frame["units"]):
            for cd in unit["cooldowns"]:
                key = (player["id"], cd["id"])
                state = (ms, cd["state"], cd["readyMs"], cd["basis"])
                points[key].append(state)
                press = cd["pressMs"]
                if press is not None and press <= ms:
                    presses[key].add((press, cd["name"]))
    trials, firsts, excluded = [], [], Counter()
    by_id = {p["id"]: p for p in replay["players"]}
    for (player, spell), observed in presses.items():
        roster = by_id[player]
        seen = []
        frame_index = 0
        frames = points[player, spell]
        for ms, name in sorted(observed):
            fixed = ((90_000 if roster["healer"] else 120_000), 1) if spell == MEDALLION \
                else kit.get(roster["name"], {}).get(name)
            if ms in seen:
                continue
            while frame_index + 1 < len(frames) and frames[frame_index + 1][0] < ms:
                frame_index += 1
            snapshot_ms, model_state, ready_ms, basis = frames[frame_index]
            if snapshot_ms >= ms or ms - snapshot_ms > HALF_SECOND_MS:
                excluded["pre_press_frame_unavailable"] += 1
            elif not fixed:
                excluded["no_printed_static_cooldown"] += 1
            else:
                candidate = Entry(player, name, spell, ms, (ms - start) / 1000,
                                  *fixed, tuple(seen), snapshot_ms, model_state, ready_ms, basis)
                if seen:
                    trials.append(candidate)
                else:
                    firsts.append(candidate)
            seen.append(ms)
    return trials, firsts, excluded


def static_sequential_ready(previous, recharge_ms, cap):
    """Single recharge queue. A witnessed spend while the model says empty
    reanchors the static queue for the next interval."""
    active = []
    for press in previous:
        active = [ready for ready in active if ready > press]
        if len(active) == cap:
            active = [press + i * recharge_ms for i in range(1, cap + 1)]
        else:
            active.append(max(press, active[-1] if active else press) + recharge_ms)
    return active[0] if len(active) == cap else None


def model_status(entry):
    if entry.model_state == READY:
        return "not_contradicted"
    if entry.model_state != DOWN or entry.model_ready_ms is None:
        return "unknown"
    if entry.model_ready_ms > entry.at_ms + HALF_SECOND_MS:
        return "contradicted"
    return "not_contradicted"


def static_status(ready, witnessed):
    return "contradicted" if ready is not None and ready > witnessed + HALF_SECOND_MS else "not_contradicted"


def measure(rows):
    out = Counter()
    for r in rows:
        out["compared"] += 1
        out["naive_" + r["naive"]] += 1
        out["static_sequential_" + r["sequential"]] += 1
        out["state_" + r["state"]] += 1
        if r["sequential"] == "contradicted":
            out["static_contradiction_state_" + r["state"]] += 1
    for k in ("naive_contradicted", "static_sequential_contradicted", "state_contradicted", "state_unknown"):
        out.setdefault(k, 0)
    return dict(out)


def examine(run):
    manifest = json.loads((run / "manifest.json").read_text())
    per_archive = defaultdict(list)
    counts = Counter()
    for file in sorted((run / "out").glob("*.gz"), key=lambda p: int(p.stem)):
        index = int(file.stem)
        _, match_id, archive, ordinal, owner, _ = manifest[index - 1]
        with gzip.open(file, "rt") as stream:
            replay = json.load(stream)
        trials, firsts, excluded = entries(replay)
        counts.update(excluded)
        counts["views"] += 1
        counts["unverified_repeat_candidates"] += len(trials)
        owner_guid = next((p["id"] for p in replay["players"] if p["name"] == owner), None)
        first_owner_medallion = [a for a in firsts if a.spell == MEDALLION and a.player == owner_guid]
        per_archive[archive].append((index, match_id, ordinal, replay["start"], trials,
                                     first_owner_medallion))

    rows, views, missing = [], defaultdict(list), []
    dedup = set()
    for archive, items in per_archive.items():
        requests = {
            (start, ordinal, entry.player, entry.spell, ms)
            for _, _, ordinal, start, trials, firsts in items
            for entry in trials + firsts
            for ms in (*entry.previous, entry.at_ms)
        }
        found = raw_witnesses(Path(archive), requests) if requests else {}
        for index, match_id, ordinal, start, trials, firsts in items:
            for entry in firsts:
                if line := found.get((start, entry.player, entry.spell, entry.at_ms)):
                    views[str(index)].append(
                        f"{entry.relative_time:.3f} 秒｜实见首次交章，原始日志第 {line} 行。"
                        f"此前 {(entry.snapshot_ms - start) / 1000:.1f} 秒快照状态为 {entry.model_state}，"
                        "没有此回合的再按证据时不能验证实际回转时间。"
                    )
            for entry in trials:
                key = (start, entry.player, entry.spell, entry.at_ms)
                raw_line = found.get(key)
                raw_prior = [ms for ms in entry.previous if (start, entry.player, entry.spell, ms) in found]
                if raw_line is None or len(raw_prior) != len(entry.previous):
                    missing.append({"view": index, "id": match_id, "time": entry.relative_time,
                                    "spell": entry.name, "next_found": raw_line is not None,
                                    "prior_found": len(raw_prior), "prior_required": len(entry.previous)})
                    continue
                naive_ready = raw_prior[-1] + entry.recharge_ms
                static_ready = static_sequential_ready(raw_prior, entry.recharge_ms, entry.charges)
                raw_time = (entry.at_ms - start) / 1000
                record = {
                    "index": index, "match": match_id, "round": ordinal, "spell": entry.name,
                    "spellId": entry.spell, "actor": entry.player, "actual_s": raw_time,
                    "raw_line": raw_line, "raw_previous_line": found[start, entry.player, entry.spell, raw_prior[-1]],
                    "charges": entry.charges, "static_cd_s": entry.recharge_ms / 1000,
                    "naive": static_status(naive_ready, entry.at_ms),
                    "sequential": static_status(static_ready, entry.at_ms),
                    "state": model_status(entry), "state_basis": entry.basis,
                    "model_state": entry.model_state,
                    "snapshot_s": (entry.snapshot_ms - start) / 1000,
                    "static_next_s": (static_ready - start) / 1000 if static_ready is not None else None,
                    "state_next_s": (entry.model_ready_ms - start) / 1000 if entry.model_ready_ms is not None else None,
                }
                if key not in dedup:
                    rows.append(record)
                    dedup.add(key)
                if len(views[str(index)]) < 4 and (
                    record["naive"] == "contradicted" or record["state"] == "contradicted"
                ):
                    state = {"unknown": "状态未知", "not_contradicted": "未与实按冲突",
                             "contradicted": "仍与实按冲突"}[record["state"]]
                    simple = "静态排队无冲突" if record["sequential"] != "contradicted" else "静态排队仍太晚"
                    views[str(index)].append(
                        f"{raw_time:.3f} 秒｜{entry.name} 再按，原始第 {raw_line} 行；"
                        f"{entry.charges} 层，静态每层 {entry.recharge_ms / 1000:g} 秒，"
                        f"{simple}，状态回放{state}。"
                    )

    timing_review = assess_residual_timing(rows, manifest)
    all_measure = measure(rows)
    out = {
        "summary": {
            "criterion": "上一帧距成功再按不超过 0.5 秒，预测仍不可用且预测回转至少晚于实按 0.5 秒算冲突。所有前序按键与当前按键按原始毫秒、GUID 和技能 ID 验证。",
            "baselines": "单计时器使用最近按键加技能栏静态时间；充能基线按技能栏层数依次排队；PvP 章使用治疗 90 秒、其他 120 秒。",
            "scope": "只检查回放可见重复施放与可比的静态技能行，未知不计正确；无按键窗无法衡量错报就绪。自由施放、遮挡、别名与动态机制仍可能造成差异。",
            "source_counts": dict(counts), "missing_raw_candidate": len(missing),
            "all": all_measure, "trinket": measure([r for r in rows if r["spellId"] == MEDALLION]),
            "one_charge": measure([r for r in rows if r["charges"] == 1 and r["spellId"] != MEDALLION]),
            "multi_charge": measure([r for r in rows if r["charges"] > 1]),
            "raw_timing_review": timing_review,
            "state_contradiction_spells": dict(Counter(r["spell"] for r in rows if r["state"] == "contradicted")),
        },
        "views": {k: v for k, v in views.items() if v}, "trials": rows, "unmatched_raw": missing,
    }
    out["views"].setdefault("1", ["本回合没有原始日志可核验的重复冷却样本。"])
    return out


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("run", type=Path)
    args = parser.parse_args()
    result = examine(args.run)
    output = args.run / "components" / "cooldown.json"
    output.parent.mkdir(parents=True, exist_ok=True)
    tmp = output.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(result, indent=2, ensure_ascii=False) + "\n")
    tmp.replace(output)
    print(json.dumps(result["summary"], indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
