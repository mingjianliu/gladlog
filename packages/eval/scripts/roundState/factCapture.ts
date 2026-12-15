import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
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
import {
  GladLogParser,
  type GladMatch,
  parseLine,
  swingLandedTwins,
} from "@gladlog/parser";
import { toLegacyMatch } from "@gladlog/parser-compat";

import { roundRawStreams } from "../../src/corpus/appCandidates";
import { rawStreamsOfLines, readLogLines } from "../../src/corpus/logLines";
import { splitTeams } from "../../src/explore/storeAccess";
import { isMainScan } from "../verify/scan";
import { auditControlId } from "./controlAudit";
import { type HealthRow, healthWitness } from "./healthWitness";
import { rechargeFinding } from "./rechargeAudit";
import { readRoundManifest } from "./roundManifest";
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
  const findings: NonNullable<ReturnType<typeof rechargeFinding>>[] = [];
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
    const u = combat.units[id]!;
    for (const e of u.spellCastEvents) {
      if (
        e.srcUnitId !== id ||
        e.logLine.event !== "SPELL_CAST_SUCCESS" ||
        e.timestamp <= start ||
        e.timestamp > end
      )
        continue;
      const ms = e.timestamp;
      const after = replay.cooldownAt(id, e.spellId, ms, "live");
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
      const prior = replay.cooldownAt(id, e.spellId, ms - 1, "live");
      const finding = rechargeFinding(prior, e.spellId, line!, ms);
      if (finding) findings.push(finding);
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
  const hp = new Map<string, HealthRow[]>();
  const life = new Map<string, {
    deaths: { timestamp: number; lineIndex: number }[];
    resurrected: { timestamp: number; lineIndex: number }[];
  }>();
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
        timestamp: r.timestamp,
        lineIndex: line,
        hp: adv.hp,
        maxHp: adv.maxHp,
      });
    }
    if (!r.base || !ids.has(r.base.destGuid)) continue;
    const { srcGuid: actor, destGuid: target } = r.base;
    if ((r.eventName === "UNIT_DIED" && !r.unitDied?.unconscious) ||
        r.eventName === "SPELL_RESURRECT") {
      const events = life.get(target) ?? { deaths: [], resurrected: [] };
      const timeline = r.eventName === "UNIT_DIED" ? events.deaths : events.resurrected;
      timeline.push({ timestamp: r.timestamp, lineIndex: line });
      life.set(target, events);
    }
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
  const readers = new Map(replay.players.map(({ id }) => [
    id, healthWitness(hp.get(id) ?? [], life.get(id)),
  ]));
  for (const ms of [...times.keys()].sort((a, b) => a - b)) {
    const frame = replay.at((ms - start) / 1000, "live");
    if ((ms - start) % 1000 === 0)
      for (const { id } of replay.players) {
        const { health } = frame.facts(id);
        const expected = readers.get(id)!(ms).value ?? "unknown";
        // This lane compares numeric observations, including the last sample
        // before death. Never reinterpret that historical row as proof of life.
        const reading = health.kind === "death" ? health.lastReading
          : health.kind === "sample" ? health : null;
        const value = reading
          ? [reading.sample.line, reading.sample.ms, reading.percent, reading.maxHp].join("|")
          : health.kind === "death"
            ? ["death", health.event.line, health.event.ms].join("|")
            : null;
        facts.push(["health", id + "@" + (ms - start), expected, value]);
      }
    for (const p of times.get(ms)!) {
      const active = p.from === ms;
      if (!active && lastOpen.has(key(p.actor, p.target, p.id) + "|" + ms))
        continue;
      const rows = p.lane === "defense"
        ? frame.facts(p.target).effects : frame.facts(p.target).control.active;
      const present = rows.some(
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
    findings,
  };
}
export { collect as collectRoundFacts };
export type FactCapture = ReturnType<typeof collect>;
if (isMainScan(import.meta.url)) {
  const [list, out, part] = process.argv.slice(2);
  if (!/^[0-3]$/.test(part)) throw Error("Shard must be 0..3");
  await ensureAnalysisData();
  mkdirSync(out, { recursive: true });
  const files = readRoundManifest(list);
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
