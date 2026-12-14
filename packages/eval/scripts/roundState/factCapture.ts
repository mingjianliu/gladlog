import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

import {
  createRoundDefense,
  ensureAnalysisData,
  roundEvidence,
  roundState,
} from "@gladlog/analysis";
import { abilityProfile } from "@gladlog/analysis/src/data/abilityProfile";
import { isAuraCloseEvent } from "@gladlog/analysis/src/utils/auraIntervals";
import { INTERP_MAX_GAP_MS } from "@gladlog/analysis/src/utils/positionSampling";
import { makeReplayCooldown } from "@gladlog/analysis/src/utils/replayCooldown";
import { replayHpPercent } from "@gladlog/analysis/src/utils/roundState";
import {
  GladLogParser,
  type GladMatch,
  parseLine,
  swingLandedTwins,
} from "@gladlog/parser";
import { laggingMaxHpCorrected, toLegacyMatch } from "@gladlog/parser-compat";

import { roundRawStreams } from "../../src/corpus/appCandidates";
import { rawStreamsOfLines, readLogLines } from "../../src/corpus/logLines";
import { splitTeams } from "../../src/explore/storeAccess";
import { isMainScan } from "../verify/scan";
import { auditControlId } from "./controlAudit";
import { auditRoundStates } from "./stateAudit";

export type Lane = "health" | "damage" | "defense" | "control" | "cooldown";
export type Fact = [Lane, string, string, string | null];
type Combat = ReturnType<typeof toLegacyMatch>;
function collect(
  combat: Combat,
  raw: string[],
  streams: Parameters<typeof roundState>[4],
) {
  const { friends, enemies } = splitTeams(combat);
  const replay = roundState(
    combat,
    friends,
    enemies,
    createRoundDefense(combat, friends, enemies),
    streams,
  );
  const start = combat.startTime,
    end = start + Math.round(replay.duration * 1000);
  const facts: Fact[] = [];
  const entries = roundEvidence(combat, replay);
  const audit = auditRoundStates(
    raw,
    start,
    replay.duration,
    replay.players,
    entries,
  );
  for (const f of audit.failures)
    throw Error("Invalid witness " + f.rule + " at " + f.line);
  for (const e of entries)
    if (e.observed)
      facts.push([
        "cooldown",
        String(e.line),
        "available",
        e.cooldownBefore === "ready-modeled"
          ? "available"
          : e.cooldownBefore === "on-cooldown-modeled"
            ? "blocked"
            : null,
      ]);
  // A success is a usable cooldown witness only if the replay also
  // records the press. Keep healer observations above as a separate scope.
  for (const { id } of replay.players) {
    const u = combat.units[id]!,
      cd = makeReplayCooldown(combat, u);
    for (const e of u.spellCastEvents) {
      if (
        e.srcUnitId !== id ||
        e.logLine.event !== "SPELL_CAST_SUCCESS" ||
        e.timestamp <= start ||
        e.timestamp > end
      )
        continue;
      const ms = e.timestamp;
      const after = cd(ms, "live").find((x) => x.id === e.spellId);
      if (after?.pressMs !== ms) continue;
      const line = e.logLine.lineIndex;
      const witness = line == null ? null : parseLine(raw[line]);
      if (
        !witness ||
        witness.base?.srcGuid !== id ||
        String(witness.spell?.spellId) !== e.spellId ||
        witness.timestamp !== ms ||
        witness.eventName !== "SPELL_CAST_SUCCESS"
      )
        throw Error("Missing press witness");
      const prior = cd(ms - 1, "live").find((x) => x.id === e.spellId);
      facts.push([
        "cooldown",
        "press:" + line,
        "available",
        prior?.state === "ready-modeled"
          ? "available"
          : prior?.state === "on-cooldown-modeled"
            ? "blocked"
            : null,
      ]);
    }
  }
  const ids = new Set(replay.players.map((p) => p.id));
  const rows = raw.flatMap((text, lineIndex) => {
    const r = parseLine(text);
    if (!r) return [];
    r.lineIndex = lineIndex;
    return [r];
  });
  const twins = new Set(swingLandedTwins(rows).values());
  const hits = new Map<number, string>();
  const delta = new Map<
    string,
    { timestamp: number; lineIndex: number; amount: number }[]
  >();
  const hp = new Map<
    string,
    { ms: number; line: number; hp: number; max: number }[]
  >();
  const opened = new Map<string, number | null>();
  const pairs: {
    lane: "control" | "defense";
    actor: string;
    target: string;
    id: string;
    from: number;
    to: number;
    line: number;
  }[] = [];
  const lastOpen = new Map<string, number>();
  const key = (src: string, dest: string, id: string) =>
    [src, dest, id].join("|");
  for (const r of rows) {
    if (r.timestamp < start || r.timestamp > end) continue;
    const adv = r.advanced,
      line = r.lineIndex!;
    if (adv && ids.has(adv.actorGuid)) {
      if (!hp.has(adv.actorGuid)) hp.set(adv.actorGuid, []);
      hp.get(adv.actorGuid)!.push({
        ms: r.timestamp,
        line,
        hp: adv.hp,
        max: adv.maxHp,
      });
    }
    if (!r.base || !ids.has(r.base.destGuid)) continue;
    const { srcGuid: actor, destGuid: target } = r.base;
    const id = String(r.spell?.spellId ?? 0);
    // Expected destination appears twice: the owning damageIn list and
    // the event destination must independently match the logged victim.
    if (
      r.damage &&
      !twins.has(r) &&
      !(r.eventName === "SWING_DAMAGE_LANDED" && !(r.damage.amount > 0))
    )
      hits.set(
        line,
        [actor, target, target, id, r.timestamp, r.damage.effectiveAmount].join(
          "|",
        ),
      );
    if (hits.has(line) || r.heal) {
      if (!delta.has(target)) delta.set(target, []);
      delta.get(target)!.push({
        timestamp: r.timestamp,
        lineIndex: line,
        amount: r.heal
          ? Math.abs(r.heal.effectiveAmount)
          : -Math.abs(r.damage!.effectiveAmount),
      });
    }
    if (!r.aura || !r.spell) continue;
    const k = key(actor, target, id);
    if (
      r.eventName === "SPELL_AURA_APPLIED" ||
      r.eventName === "SPELL_AURA_REFRESH"
    ) {
      lastOpen.set(k + "|" + r.timestamp, line);
      if (r.eventName === "SPELL_AURA_APPLIED")
        opened.set(k, opened.has(k) ? null : line);
      else opened.set(k, null);
    } else if (isAuraCloseEvent(r.eventName)) {
      const first = opened.get(k);
      opened.delete(k);
      if (first == null || r.eventName !== "SPELL_AURA_REMOVED") continue;
      const from = parseLine(raw[first])!.timestamp;
      if (from >= r.timestamp) continue;
      const profile = abilityProfile(id);
      const lane =
        r.aura.auraType === "DEBUFF"
          ? auditControlId(id)
            ? "control"
            : null
          : profile.immuneSchools || profile.absorbs || profile.mitigationPct
            ? "defense"
            : null;
      if (lane)
        pairs.push({
          lane,
          actor,
          target,
          id,
          from,
          to: r.timestamp,
          line: first,
        });
    }
  }
  const seen = new Set<number>();
  for (const { id } of replay.players) {
    for (const e of combat.units[id]!.damageIn) {
      if (e.timestamp < start || e.timestamp > end) continue;
      // The compatibility layer may also supply pet rows to their owner.
      if (!ids.has(e.destUnitId) && !e.effectiveAmount) continue;
      const l = e.logLine.lineIndex;
      if (l == null) throw Error("Unanchored damage");
      const observed = [
        e.srcUnitId,
        id,
        e.destUnitId,
        e.spellId,
        e.timestamp,
        -e.effectiveAmount,
      ].join("|");
      facts.push(["damage", String(l), hits.get(l) ?? "absent", observed]);
      if (seen.has(l)) throw Error("Duplicate damage " + l);
      seen.add(l);
    }
  }
  for (const [l, expected] of hits)
    if (!seen.has(l)) facts.push(["damage", String(l), expected, "missing"]);
  const times = new Map<number, typeof pairs>();
  for (const pair of pairs)
    for (const ms of [pair.from, pair.to]) {
      if (!times.has(ms)) times.set(ms, []);
      times.get(ms)!.push(pair);
    }
  for (let ms = start; ms <= end; ms += 1000)
    if (!times.has(ms)) times.set(ms, []);
  for (const [id, samples] of hp) {
    samples.sort((a, b) => a.ms - b.ms || a.line - b.line);
    const corrected = laggingMaxHpCorrected(
      samples.map((s) => ({
        timestamp: s.ms,
        lineIndex: s.line,
        hp: s.hp,
        maxHp: s.max,
      })),
      (delta.get(id) ?? []).sort(
        (a, b) => a.timestamp - b.timestamp || a.lineIndex - b.lineIndex,
      ),
    );
    samples.forEach((s, i) => {
      s.max = corrected[i];
    });
  }
  const at = new Map<string, number>();
  for (const ms of [...times.keys()].sort((a, b) => a - b)) {
    const frame = replay.at((ms - start) / 1000, "live");
    if ((ms - start) % 1000 === 0)
      for (const { id } of replay.players) {
        const samples = hp.get(id) ?? [];
        let i = at.get(id) ?? 0;
        while (i < samples.length && samples[i].ms <= ms) i++;
        at.set(id, i);
        const a = samples[i - 1],
          u = frame.unit(id);
        const expected =
          a &&
          ms - a.ms <= INTERP_MAX_GAP_MS &&
          a.max > 0 &&
          a.hp >= 0 &&
          a.hp <= a.max
            ? [a.line, a.ms, replayHpPercent(a.hp / a.max), a.max].join("|")
            : "unknown";
        const value =
          u.hp === null
            ? null
            : [u.sampleLine, u.sampleMs, u.hp, u.maxHp].join("|");
        facts.push(["health", id + "@" + (ms - start), expected, value]);
      }
    for (const p of times.get(ms)!) {
      const active = p.from === ms;
      if (!active && lastOpen.has(key(p.actor, p.target, p.id) + "|" + ms))
        continue;
      const u = frame.unit(p.target);
      const present = (p.lane === "defense" ? u.effects : u.controls).some(
        (x) => x.id === p.id && x.source === p.actor,
      );
      facts.push([
        p.lane,
        p.line + (active ? "+" : "-"),
        String(active),
        String(present),
      ]);
    }
  }
  return {
    start,
    end,
    hash: createHash("sha256").update(raw.join("\n")).digest("hex"),
    facts,
  };
}
export type FactCapture = ReturnType<typeof collect>;
if (isMainScan(import.meta.url)) {
  const [list, out, part] = process.argv.slice(2);
  if (!/^[0-3]$/.test(part)) throw Error("Shard must be 0..3");
  await ensureAnalysisData();
  mkdirSync(out, { recursive: true });
  const files = new Map<string, Set<number>>();
  if (list.endsWith(".json")) {
    for (const row of JSON.parse(readFileSync(list, "utf8"))) {
      if (typeof row[2] !== "string" || !Number.isSafeInteger(row[5]))
        throw Error("Invalid round manifest");
      if (!files.has(row[2])) files.set(row[2], new Set());
      if (files.get(row[2])!.has(row[5]))
        throw Error("Duplicate manifest round");
      files.get(row[2])!.add(row[5]);
    }
  } else
    for (const file of readFileSync(list, "utf8").trim().split(/\r?\n/)) {
      if (!file || files.has(file))
        throw Error("Missing or duplicate log path");
      files.set(file, new Set());
    }
  for (const [i, [file, selected]] of [...files].entries()) {
    if (i % 4 !== Number(part)) continue;
    const lines = readLogLines(file, { crlf: true }),
      streams = rawStreamsOfLines(lines);
    const parser = new GladLogParser();
    const matches: GladMatch[] = [];
    parser.on("match", (m) => matches.push(m));
    parser.on("shuffle", (s) => matches.push(...(s.rounds as never[])));
    for (const line of lines) parser.push(line);
    parser.end();
    if (!matches.length) throw Error("No rounds in file " + i);
    const missing = new Set(selected);
    for (const m of matches) {
      const c = toLegacyMatch({ ...m, rawLines: [] });
      if (selected.size && !selected.has(c.startTime)) continue;
      missing.delete(c.startTime);
      const data = collect(c, m.rawLines, roundRawStreams(c, streams));
      writeFileSync(
        join(out, data.start + ".gz"),
        gzipSync(JSON.stringify(data)),
        { flag: "wx" },
      );
    }
    if (missing.size) throw Error("Missing requested rounds in file " + i);
  }
}
