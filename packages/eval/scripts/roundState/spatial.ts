/** Offline component audit. Run `tsx …/spatial.ts <run> s0` … `s3`, then
 * `tsx …/spatial.ts <run> merge`. Reuses the capture parser and game predicates. */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { ensureAnalysisData } from "@gladlog/analysis";
import { arenaObstacles } from "@gladlog/analysis/src/data/arenaGeometry";
import { getEnglishSpellName } from "@gladlog/analysis/src/data/spellEffectData";
import {
  schoolLockedBy,
  spellSchoolMask,
} from "@gladlog/analysis/src/data/spellSchools";
import { isNoPressRow } from "@gladlog/analysis/src/utils/castPress";
import { isStasisReplayCast } from "@gladlog/analysis/src/utils/combatStates";
import { controlRestrictsSpell } from "@gladlog/analysis/src/utils/controlLifecycle";
import {
  getUnitPositionAtTime,
  getUnitRawPositionAtTime,
  hasLineOfSight,
  type IPosition,
} from "@gladlog/analysis/src/utils/losAnalysis";
import { INTERP_MAX_GAP_MS } from "@gladlog/analysis/src/utils/positionSampling";
import { makeReplayControl } from "@gladlog/analysis/src/utils/replayControl";
import { isSchoolLockableCast } from "@gladlog/analysis/src/utils/spellMechanics";
import {
  HEALER_REACH_SPELLS,
  isPlaceholderReach,
  spellRangeForCaster,
  spellReachToAccuse,
} from "@gladlog/analysis/src/utils/spellRange";
import {
  type AtomicArenaCombat,
  type ICombatUnit,
  type ISpellEvent,
  LogEvent,
} from "@gladlog/parser-compat";

import {
  forEachContext,
  type IContext,
  listContextFiles,
} from "../verify/rounds";
import { isMainScan } from "../verify/scan";
import { readCapture } from "./readCapture";

type Position = [number, number];
type FrameUnit = {
  pos: Position | null;
  sampleMs: number | null;
  sampleLine: number | null;
  hp: number | null;
};
type Player = {
  id: string;
  name: string;
  spec: string;
  healer: boolean;
  side: number;
};
type Capture = {
  start: number;
  players: Player[];
  frames: { t: number; units: FrameUnit[] }[];
  deaths: { i: number; t: number }[];
  candidates: { at: number; player: string; spell: string; state: string }[];
};
type Stats = Record<string, number>;
type Audit = { notes: string[]; counts: Stats; evidence: unknown[] };

export function classifyGeometry(
  raw: boolean | null,
  interpolated: boolean | null,
): "clear" | "blocked" | "disagree" | "unknown" {
  if (raw && interpolated) return "clear";
  if (raw === false && interpolated === false) return "blocked";
  if (raw !== null && interpolated !== null) return "disagree";
  return "unknown";
}

/** The polyline of observed positions only. Duplicate samples and gaps do
 * not add distance. No shortest navigable route or travel speed is inferred. */
export function observedPath(
  samples: readonly { ms: number; pos: Position }[],
) {
  let distance = 0;
  let segments = 0;
  let gaps = 0;
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1]!;
    const b = samples[i]!;
    if (b.ms <= a.ms) continue;
    if (b.ms - a.ms > INTERP_MAX_GAP_MS) {
      gaps++;
      continue;
    }
    distance += Math.hypot(b.pos[0] - a.pos[0], b.pos[1] - a.pos[1]);
    segments++;
  }
  return { distance, segments, gaps };
}

function valid(p: IPosition | null): p is IPosition {
  return (
    !!p &&
    Number.isFinite(p.x) &&
    Number.isFinite(p.y) &&
    (p.x !== 0 || p.y !== 0)
  );
}

function geometry(zone: string, a: ICombatUnit, b: ICombatUnit, at: number) {
  const aNow = getUnitPositionAtTime(a, at, INTERP_MAX_GAP_MS);
  const bNow = getUnitPositionAtTime(b, at, INTERP_MAX_GAP_MS);
  const aRaw = getUnitRawPositionAtTime(a, at, INTERP_MAX_GAP_MS);
  const bRaw = getUnitRawPositionAtTime(b, at, INTERP_MAX_GAP_MS);
  const gap =
    valid(aNow) && valid(bNow)
      ? Math.hypot(aNow.x - bNow.x, aNow.y - bNow.y)
      : null;
  const rawLos =
    valid(aRaw) && valid(bRaw) ? hasLineOfSight(zone, aRaw, bRaw) : null;
  const interpolatedLos =
    valid(aNow) && valid(bNow) ? hasLineOfSight(zone, aNow, bNow) : null;
  return {
    gap,
    rawLos,
    interpolatedLos,
    los: classifyGeometry(rawLos, interpolatedLos),
    aRaw,
    bRaw,
    aNow,
    bNow,
  };
}

export function restrictions(
  spell: string,
  actor: ICombatUnit,
  onSelf: boolean,
  state: ReturnType<ReturnType<typeof makeReplayControl>>,
) {
  const blockers = state.controls.filter(
    (a) => controlRestrictsSpell(a.id, actor, spell, onSelf) === true,
  );
  const school = spellSchoolMask(spell);
  const locks =
    school !== undefined && isSchoolLockableCast(spell)
      ? state.locks.filter((a) => schoolLockedBy(school, a.schoolMask))
      : [];
  return { blockers, locks };
}

function range(spell: string, actor: ICombatUnit, gap: number | null) {
  const nominal = isPlaceholderReach(spell)
    ? null
    : spellRangeForCaster(actor, spell);
  const upper = nominal === null ? null : spellReachToAccuse(actor, spell);
  return {
    nominal,
    upper,
    beyond: gap !== null && upper !== null && gap > upper,
  };
}

const geomLabel = {
  clear: "二维模型的采样点与插值点均未见遮挡",
  blocked: "二维模型的两种读法均穿过障碍，实际视线待核",
  disagree: "二维视线两种读法不同，实际视线未知",
  unknown: "地图、采样或高度证据不足，视线未知",
};
const relative = (ms: number, start: number) =>
  `${((ms - start) / 1000).toFixed(2)} 秒`;
const sampleLine = (line: number | undefined | null) =>
  line == null ? "行号未知" : `回合内第 ${line + 1} 行`;
const yds = (yards: number | null) =>
  yards === null ? "距离未知" : `${yards.toFixed(1)} 码`;

export function auditSpatial(context: IContext, data: Capture): Audit {
  const counts: Stats = {};
  const notes: string[] = [];
  const evidence: unknown[] = [];
  const bump = (key: string, n = 1) => {
    counts[key] = (counts[key] ?? 0) + n;
  };
  const combat = context.legacy as AtomicArenaCombat;
  const zone = combat.startInfo.zoneId;
  const players = data.players;
  const unit = (p: Player) => combat.units[p.id];
  const start = data.start;
  if (start !== context.start || players.some((p) => !unit(p)))
    throw new Error(`mismatched capture ${context.where}`);
  bump("views");
  if (arenaObstacles[zone]?.length) bump("viewsMapped");
  const death = [...data.deaths].sort((a, b) => a.t - b.t)[0];
  const first = death === undefined ? undefined : players[death.i];
  const deathMs =
    death === undefined
      ? Math.min(context.roundEndAt, context.end)
      : start + Math.round(death.t * 1000);
  const cutoff = Math.max(start, deathMs - 1000);
  const healers = players.filter((p) => p.healer);
  let representative:
    | {
        actor: Player;
        target: Player;
        event: ISpellEvent;
        distance: number | null;
        modelConflict: boolean;
      }
    | undefined;
  const healRows = new Map<string, ISpellEvent[]>();
  const evaluators = new Map<string, ReturnType<typeof makeReplayControl>>();
  function evaluate(p: Player) {
    let state = evaluators.get(p.id);
    if (!state) {
      state = makeReplayControl(
        combat,
        unit(p),
        players.filter((q) => p.side !== q.side).map(unit),
      );
      evaluators.set(p.id, state);
    }
    return state;
  }
  for (const healer of healers) {
    const caster = unit(healer);
    const ids = HEALER_REACH_SPELLS[String(caster.spec)] ?? [];
    const allies = new Map(
      players
        .filter((p) => p.side === healer.side && p.id !== healer.id)
        .map((p) => [p.id, p]),
    );
    const casts = caster.spellCastEvents;
    const selected = casts.filter(
      (event) =>
        event.srcUnitId === healer.id &&
        event.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        event.timestamp >= start &&
        event.timestamp < deathMs &&
        ids.includes(event.spellId) &&
        allies.has(event.destUnitId) &&
        !isNoPressRow(event, casts) &&
        !isStasisReplayCast(
          caster,
          event.spellId,
          event.timestamp,
          event.logLine.lineIndex,
        ),
    );
    healRows.set(healer.id, selected);
    for (const event of selected) {
      const target = allies.get(event.destUnitId)!;
      const measurement = geometry(zone, caster, unit(target), event.timestamp);
      const estimate = range(event.spellId, caster, measurement.gap);
      const constraint = restrictions(
        event.spellId,
        caster,
        false,
        evaluate(healer)(event.timestamp, "review"),
      );
      const action =
        constraint.blockers.length > 0 || constraint.locks.length > 0;
      const geo = estimate.beyond || measurement.los === "blocked";
      bump("targetedCoreSuccess");
      const raw =
        event.logLine.lineIndex === undefined
          ? undefined
          : context.rawLines[event.logLine.lineIndex];
      if (
        raw?.includes(`  SPELL_CAST_SUCCESS,${healer.id},`) &&
        raw.includes(`,${target.id},`)
      )
        bump("successRawLineConfirmed");
      else bump("successParsedOnly");
      if (measurement.gap !== null) bump("successDistanceKnown");
      if (estimate.upper !== null && measurement.gap !== null)
        bump("successRangeKnown");
      if (estimate.beyond) bump("successRangeModelConflict");
      if (measurement.los === "blocked") bump("successLosModelConflict");
      if (measurement.los === "clear") bump("successLosModelClear");
      if (measurement.los === "unknown" || measurement.los === "disagree")
        bump("successLosModelUncertain");
      if (action) bump("successControlOrSchoolModelConflict");
      if (geo || action) {
        bump("successCombinedModelConflict");
        evidence.push({
          kind: "observed-success-model-conflict",
          t: event.timestamp - start,
          line: event.logLine.lineIndex,
          source: healer.id,
          target: target.id,
          spell: event.spellId,
          zone,
          measurement,
          estimate,
          constraint,
        });
      }
      if (
        !representative ||
        ((geo || action) && !representative.modelConflict) ||
        (!(geo || action) &&
          !representative.modelConflict &&
          (measurement.gap ?? 0) > (representative.distance ?? 0))
      )
        representative = {
          actor: healer,
          target,
          event,
          distance: measurement.gap,
          modelConflict: geo || action,
        };
    }
  }
  if (representative) {
    const { event, actor, target, distance, modelConflict } = representative;
    notes.push(
      `行动观测 · ${relative(event.timestamp, start)} ${actor.spec} 对 ${target.spec} 成功施放 ${getEnglishSpellName(event.spellId, event.spellName)}（${sampleLine(event.logLine.lineIndex)}，位置估计 ${yds(distance)}）。${modelConflict ? "位置或限制模型与这次成功记录不一致，采信实际施法。" : "这次成功支持该时刻、该技能及该目标的可达性。"}`,
    );
  }
  if (!first) return { notes, counts, evidence };
  bump("deathViews");
  const deceased = unit(first);
  const deathRow = deceased.deathRecords.find((d) => d.timestamp === deathMs);
  const rawDeath =
    deathRow?.lineIndex !== undefined &&
    context.rawLines[deathRow.lineIndex]?.includes(`,${deceased.id},`) &&
    context.rawLines[deathRow.lineIndex]?.includes("UNIT_DIED,");
  if (rawDeath) bump("deathRawLineConfirmed");
  else if (deathRow) bump("deathParsedOnly");
  else bump("deathCaptureMismatch");
  notes.push(
    `死亡证据 · ${first.spec} 在 ${relative(deathMs, start)} 死亡（${rawDeath ? sampleLine(deathRow?.lineIndex) : "解析事件，原始行索引未确认"}）。`,
  );
  const victimIdx = players.indexOf(first);
  const pathSamples = data.frames.flatMap((frame) => {
    if (
      frame.t < (cutoff - start) / 1000 - 3 ||
      frame.t > (cutoff - start) / 1000
    )
      return [];
    const at = frame.units[victimIdx];
    return at?.pos &&
      at.sampleMs !== null &&
      cutoff - 3000 <= at.sampleMs &&
      at.sampleMs <= cutoff
      ? [{ ms: at.sampleMs, pos: at.pos, line: at.sampleLine }]
      : [];
  });
  const path = observedPath(pathSamples);
  if (path.segments) {
    bump("deathPathObserved");
    evidence.push({
      kind: "observed-path",
      target: first.id,
      ...path,
      samples: pathSamples.map((sample) => ({
        ...sample,
        ms: sample.ms - start,
      })),
    });
    notes.push(
      `空间路径 · 截至 ${relative(cutoff, start)} 的前 3 秒，死者有效位置样本折线合计 ${yds(path.distance)}（${path.segments} 段${path.gaps ? `，跳过 ${path.gaps} 个较长采样缺口` : ""}）。`,
    );
  }
  const alliedHealers = healers.filter(
    (p) => p.id !== first.id && p.side === first.side,
  );
  if (alliedHealers.length === 1) {
    const healer = alliedHealers[0]!;
    const caster = unit(healer);
    const geo = geometry(zone, caster, deceased, cutoff);
    bump("deathWithUniqueHealer");
    if (geo.gap !== null) bump("deathHealerDistanceKnown");
    bump(`deathGeom_${geo.los}`);
    const observed = (healRows.get(healer.id) ?? []).filter(
      (c) => c.destUnitId === first.id && c.timestamp >= deathMs - 3000,
    );
    if (observed.length) bump("deathObservedCorePress");
    const effective = deceased.healIn
      .filter(
        (h) =>
          h.srcUnitId === healer.id &&
          h.destUnitId === first.id &&
          h.timestamp >= deathMs - 3000 &&
          h.timestamp < deathMs,
      )
      .reduce((sum, h) => sum + h.effectiveAmount, 0);
    if (effective > 0) bump("deathObservedHealerEffectiveHeal");
    const proposed = HEALER_REACH_SPELLS[String(caster.spec)] ?? [];
    const at = evaluate(healer)(cutoff, "review");
    const dead = caster.deathRecords.some((d) => d.timestamp <= cutoff);
    const rows = proposed.map((spell) => ({
      spell,
      ...range(spell, caster, geo.gap),
      ...restrictions(spell, caster, false, at),
    }));
    let best =
      rows.find((r) => r.blockers.length || r.locks.length || r.beyond) ??
      rows[0];
    const observedLast = observed.at(-1);
    if (observedLast)
      best = rows.find((r) => r.spell === observedLast.spellId) ?? best;
    for (const row of rows) {
      bump("deathSpellQueries");
      const space = row.beyond || geo.los === "blocked";
      const state = dead || row.blockers.length > 0 || row.locks.length > 0;
      if (space) bump("deathSpellSpaceOnlyFlag");
      if (state) bump("deathSpellStateOnlyFlag");
      if (space || state) bump("deathSpellCombinedFlag");
      else bump("deathSpellCombinedUnknown");
    }
    notes.push(
      `治疗空间 · ${relative(cutoff, start)} ${healer.spec} 与死者相距 ${yds(geo.gap)}。${geomLabel[geo.los]}。`,
    );
    if (best) {
      const reasons = [
        dead ? "治疗已死亡" : "",
        ...best.blockers.map((b) => b.name),
        ...best.locks.map((l) => `${l.school} 学派锁定`),
        best.beyond ? `超过模型射程上界 ${best.upper} 码` : "",
      ].filter(Boolean);
      notes.push(
        `救援核对 · ${relative(cutoff, start)} 对该目标的 ${getEnglishSpellName(best.spell, best.spell)}${reasons.length ? ` 有模型限制（${reasons.join("、")}）` : " 未见控制、锁定或超距证据，实际能否按仍未知"}。死亡前 3 秒该治疗的有效治疗 ${effective.toLocaleString("en-US")}。${observedLast ? `${relative(observedLast.timestamp, start)} 有对该目标的 ${getEnglishSpellName(observedLast.spellId, observedLast.spellName)} 成功记录（${sampleLine(observedLast.logLine.lineIndex)}）。` : ""}`,
      );
    }
    evidence.push({
      kind: "death-rescue",
      t: cutoff - start,
      deathMs: deathMs - start,
      deathLine: deathRow?.lineIndex,
      caster: caster.id,
      target: first.id,
      zone,
      geo,
      path,
      rows,
      effective,
      observed: observed.map((o) => ({
        t: o.timestamp - start,
        id: o.spellId,
        line: o.logLine.lineIndex,
      })),
    });
  }
  for (const clue of data.candidates) {
    const actor = players.find((p) => p.id === clue.player);
    if (!actor) continue;
    bump("existingReadyClues");
    const when = start + Math.round(clue.at * 1000);
    const state = restrictions(
      clue.spell,
      unit(actor),
      true,
      evaluate(actor)(when, "review"),
    );
    if (state.blockers.length || state.locks.length)
      bump("readyClueWithControlModelConflict");
    else bump("readyClueUnresolved");
    evidence.push({ kind: "readiness-clue", ...clue, control: state });
  }
  return { notes, counts, evidence };
}

function main(run: string, shard: string) {
  const output = join(run, "components");
  mkdirSync(output, { recursive: true });
  if (shard === "merge") {
    const summary: Stats = {};
    const views: Record<string, string[]> = {};
    const evidence: Record<string, unknown[]> = {};
    for (const file of readdirSync(output).filter((s) =>
      /^space-s\d+\.json$/.test(s),
    )) {
      const values = JSON.parse(
        readFileSync(join(output, file), "utf8"),
      ) as Record<string, Audit>;
      for (const [id, result] of Object.entries(values)) {
        views[id] = result.notes;
        if (result.evidence.length) evidence[id] = result.evidence;
        for (const [key, count] of Object.entries(result.counts))
          summary[key] = (summary[key] ?? 0) + count;
      }
    }
    writeFileSync(
      join(output, "space.json"),
      JSON.stringify({ summary, views, evidence }, null, 2),
    );
    console.log(summary);
    return;
  }
  const files = listContextFiles(join(run, "sample")).filter(
    (f) => f.shard === shard,
  );
  const unmapped: string[] = [];
  const results: Record<string, Audit> = {};
  forEachContext(
    join(run, "sample"),
    files,
    (ctx) => {
      const id = ctx.f.fileNo;
      const data = JSON.parse(readCapture(run, id)) as Capture;
      results[id] = auditSpatial(ctx, data);
    },
    unmapped,
  );
  if (unmapped.length) throw new Error(unmapped.join("\n"));
  writeFileSync(join(output, `space-${shard}.json`), JSON.stringify(results));
  console.log(shard, Object.keys(results).length);
}

if (isMainScan(import.meta.url)) {
  await ensureAnalysisData();
  const [run, shard] = process.argv.slice(2);
  if (!run || !shard)
    throw new Error("Usage: spatial.ts <run> <s0|s1|s2|s3|merge>");
  main(run, shard);
}
