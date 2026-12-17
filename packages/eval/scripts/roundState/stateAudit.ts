import {
  CD_INSTANT_SLACK_S,
  IMMEDIATE_EFFECT_MS,
  isAutomaticRoundEffect,
  type roundEvidence,
} from "@gladlog/analysis";
import { parseLine } from "@gladlog/parser";

type Entry = ReturnType<typeof roundEvidence>[number];
type Player = { id: string; side: number; healer: boolean };

/** Check raw successes independently of the rescue menu. A geometry or
 * cooldown disagreement is a model residual, not a failed player action.
 * Only broken provenance or impossible live readings fail the gate. */
export function auditRoundStates(
  raw: readonly string[],
  start: number,
  duration: number,
  players: readonly Player[],
  entries: readonly Entry[],
) {
  if (
    !raw.length ||
    !Number.isFinite(start) ||
    !Number.isFinite(duration) ||
    duration < 0
  )
    throw Error("Invalid state audit input");
  const roster = new Map(players.map((p) => [p.id, p]));
  const end = start + Math.round(duration * 1000);
  const failures: { line: number; rule: string }[] = [];
  const cooldown: number[] = [],
    spatial: number[] = [];
  const byLine = new Map<number, Entry>();
  for (const e of entries) {
    if (e.line === null || byLine.has(e.line))
      failures.push({
        line: e.line ?? -1,
        rule: "missing-or-duplicate-anchor",
      });
    else byLine.set(e.line, e);
  }
  for (const [line, text] of raw.entries()) {
    if (!text.includes("  SPELL_CAST_SUCCESS,")) continue;
    const row = parseLine(text);
    if (
      !row?.base ||
      !row.spell ||
      row.timestamp < start ||
      row.timestamp > end
    )
      continue;
    const { srcGuid: actor, destGuid: target } = row.base;
    const caster = roster.get(actor);
    if (
      !caster?.healer ||
      actor === target ||
      roster.get(target)?.side !== caster.side
    )
      continue;
    const e = byLine.get(line);
    byLine.delete(line);
    const fail = (rule: string) => failures.push({ line, rule });
    if (
      !e ||
      e.actor !== actor ||
      e.target !== target ||
      e.id !== String(row.spell.spellId) ||
      start + Math.round(e.second * 1000) !== row.timestamp
    ) {
      fail("success-anchor");
      continue;
    }
    if (
      isAutomaticRoundEffect(e.id) !== (e.kind === "automatic") ||
      (e.kind !== "cast" && e.observed)
    )
      fail("effect-as-press");
    if (e.auraLine != null) {
      const a = parseLine(raw[e.auraLine] ?? "");
      if (
        !a?.base ||
        a.timestamp < row.timestamp ||
        a.timestamp > Math.min(end, row.timestamp + IMMEDIATE_EFFECT_MS) ||
        (a.timestamp === row.timestamp && e.auraLine <= line) ||
        a.base.srcGuid !== actor ||
        a.base.destGuid !== target ||
        a.spell?.spellId !== row.spell.spellId ||
        !["SPELL_AURA_APPLIED", "SPELL_AURA_REFRESH"].includes(a.eventName)
      )
        fail("aura-anchor");
    }
    if (!e.observed) continue;
    const before = e.beforeRead;
    if (before) {
      const delta =
        before.readyMs === null ? null : before.readyMs - (row.timestamp - 1);
      if (
        before.atMs !== row.timestamp - 1 ||
        before.state !== e.cooldownBefore ||
        (before.pressMs !== null && before.pressMs >= row.timestamp) ||
        before.nextPressMs !== null
      )
        fail("pre-cast-clock");
      if (
        e.withinSlack !==
        (delta !== null && delta > 0 && delta <= CD_INSTANT_SLACK_S * 1000)
      )
        fail("return-tolerance");
    } else if (e.cooldownBefore !== "unknown" && e.cooldownBefore !== null)
      fail("missing-cooldown-read");
    if (e.cooldownBefore === "on-cooldown-modeled") cooldown.push(line);
    if (e.withinSlack && e.cooldownBefore !== "ready-modeled")
      fail("cooldown-boundary");
    if (e.obstacle || e.outside) spatial.push(line);
    if (!e.position) {
      fail("position-absent");
      continue;
    }
    const { actor: a, target: b } = e.position;
    for (const [id, s] of [
      [actor, a],
      [target, b],
    ] as const) {
      if (s.sampleMs !== null && s.sampleMs > row.timestamp)
        fail("future-position");
      if (s.state !== "fresh") continue;
      const p =
        s.sampleLine === null ? null : parseLine(raw[s.sampleLine] ?? "");
      if (
        !p?.advanced ||
        p.advanced.actorGuid !== id ||
        p.timestamp !== s.sampleMs ||
        !s.point ||
        p.advanced.x !== s.point[0] ||
        p.advanced.y !== s.point[1]
      )
        fail("position-anchor");
    }
    const distance =
      a.point && b.point
        ? Math.hypot(a.point[0] - b.point[0], a.point[1] - b.point[1])
        : null;
    if (
      distance !== e.distance ||
      (distance === null && (e.outside || e.obstacle))
    )
      fail("position-distance");
  }
  for (const line of byLine.keys())
    failures.push({ line, rule: "unexpected-anchor" });
  return { failures, cooldown, spatial };
}
