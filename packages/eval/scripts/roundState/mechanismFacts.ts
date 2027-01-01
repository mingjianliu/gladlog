// Offline evidence only. A SUCCESS line is not proof of an independent
// button press. Neither the caller's menu nor its verdict is modified.
import { cooldownEntryExactAt, type IChargeEffects, unitCooldownEntry } from "@gladlog/analysis/src/utils/cooldowns";
import { parseLine } from "@gladlog/parser";
import type { AtomicArenaCombat } from "@gladlog/parser-compat";

import { buildActionCooldown, historyClock } from "./actionCooldown";
import { prefixUnit } from "./actionUnitPrefix";
import type { AlternativeWindow } from "./alternatives";
import { paymentBarrier, validPool } from "./paymentReadings";
import { dynamicWork } from "./rechargeWork";

type Raw = NonNullable<ReturnType<typeof parseLine>>;
type Entry = { line: number; raw: Raw };
type Pool = { type: number; line: number; atMs: number; current: number; max: number; valid: boolean };

export function paymentFacts(rows: readonly Entry[], actor: string, since: number | null, atMs: number) {
  if (since == null || since > atMs) return { since, atMs, pools: [], changes: [], endpoint: [] };
  const pools = new Map<number, Pool>();
  const changes: { line: number; atMs: number; event: string; spellId?: number;
    reported?: { type: number; cost: number }[] }[] = [];
  const endpoint: number[] = [];
  for (const { raw, line } of rows) {
    const t = raw.timestamp;
    if (t < since || t > atMs) continue;
    const own = raw.advanced?.actorGuid === actor ? raw.advanced : undefined;
    const barrier = paymentBarrier(raw) === actor;
    if (!own && !barrier) continue;
    if (t === atMs) {
      endpoint.push(line);
      continue;
    }
    for (const p of own?.powers ?? []) {
      const type = p.powerType;
      const previous = pools.get(type);
      if (previous && previous.atMs > t) continue;
      const conflict = previous?.atMs === t &&
        (!previous.valid || previous.current !== p.current || previous.max !== p.max || previous.line === line);
      pools.set(type, { type, atMs: t, line, current: p.current, max: p.max, valid: validPool(p) && !conflict });
    }
    if (barrier) changes.push({ line, atMs: t, event: raw.eventName, spellId: raw.spell?.spellId,
      ...(own && raw.params[0] === actor && raw.eventName === "SPELL_CAST_SUCCESS" && raw.castCosts?.length
        ? { reported: raw.castCosts.map(c => ({ type: c.powerType, cost: c.cost })) } : {}) });
  }
  // Keep the sample's own spend and every same-ms ambiguity. No balance is
  // imputed after a change, and the reported cost need not be the actual debit.
  const last = [...pools.values()];
  const from = last.length ? Math.min(...last.map(p => p.atMs)) : since;
  return { since, atMs, pools: last, changes: changes.filter(r => r.atMs >= from), endpoint };
}

// A single timer carries event credits on its casts. A charge bank
// carries a shared event list. Never add both or sum them into elapsed time.
export function recordedCredits(entry: {
  chargeEffects?: Pick<IChargeEffects, "reductions">;
  casts: readonly Pick<IChargeEffects, "reductions">[];
}) {
  return entry.chargeEffects?.reductions ?? entry.casts.flatMap(c => c.reductions ?? []);
}

// Replay the detailed ledger without the disputed spend or any later
// evidence. "remainingS" is a model output, never a replacement verdict.
export function compareSpend(combat: AtomicArenaCombat, actor: string, id: string, atMs: number) {
  if (!Number.isSafeInteger(atMs) || atMs <= combat.startTime || atMs > combat.endTime) return;
  const prefix = {
    ...combat,
    endTime: atMs - 1,
    durationInSeconds: (atMs - 1 - combat.startTime) / 1000,
    units: Object.fromEntries(
      Object.entries(combat.units).map(([of, u]) => [of, prefixUnit(u, atMs)]),
    ),
    rawLines: [],
  };
  const unit = prefix.units[actor];
  if (!unit) return;
  const entry = unitCooldownEntry(unit, prefix, id);
  if (!entry) return;
  const elapsed = (atMs - combat.startTime) / 1000;
  const prior = entry.casts.map(c => combat.startTime + Math.round(c.timeSeconds * 1000));
  if (prior.some(ms => !Number.isSafeInteger(ms) || ms >= atMs)) return;
  const exact = cooldownEntryExactAt(entry, elapsed, { pressesBefore: true });
  const credits = recordedCredits(entry);
  return {
    id: entry.spellId, priorMs: prior, capacity: entry.charges ?? 1,
    recoverySeconds: entry.cooldownSeconds,
    remainingS: exact && Number.isFinite(exact.remainingS) ? exact.remainingS : null,
    reading: !exact ? "unknown" : Number.isFinite(exact.remainingS) ? "finite" : "beyond-horizon",
    rateWindows: entry.rateWindows?.length ?? 0,
    reductions: credits.length,
    singleReturns: credits.filter(r => r.seconds === Infinity && r.oneCharge).length,
    fullResets: credits.filter(r => r.seconds === Infinity && !r.oneCharge).length,
    freeRecasts: entry.casts.filter(c => c.freeRecast).length,
    inferred: entry.casts.filter(c => c.timedAtLatest).length,
  };
}

export function mechanismFacts(combat: AtomicArenaCombat, windows: readonly AlternativeWindow[]) {
  const lines = combat.rawLines ?? [];
  const clock = historyClock(combat.startTime, lines);
  const rows = new Map<string, Entry[]>();
  const clocks = new Map<string, ReturnType<typeof buildActionCooldown>>();
  for (const [line, text] of lines.entries()) {
    const raw = parseLine(text);
    if (!raw) continue;
    for (const actor of new Set([raw.advanced?.actorGuid, paymentBarrier(raw)])) {
      if (!actor || !combat.units[actor]) continue;
      const entries = rows.get(actor) ?? [];
      entries.push({ line, raw });
      rows.set(actor, entries);
    }
  }
  const checks = new Map<string, ReturnType<typeof compareSpend>>();
  function timer(actor: string, id: string, atMs: number) {
    const unit = combat.units[actor];
    if (!unit) return;
    let get = clocks.get(actor);
    if (!get) {
      get = buildActionCooldown(combat, unit, clock);
      clocks.set(actor, get);
    }
    const reading = get.ledgerAt(id, atMs);
    const times = new Set(reading.trace?.spendsMs);
    // Return all actor SUCCESS witnesses at the modeled timestamp. Do not
    // assign a shared, copied or restated spend by timestamp alone.
    const coincident = (rows.get(actor) ?? []).flatMap(({ line, raw }) =>
      raw.eventName === "SPELL_CAST_SUCCESS" && raw.params[0] === actor && times.has(raw.timestamp)
        ? [{ line, atMs: raw.timestamp, spellId: raw.spell?.spellId, targetId: raw.params[4] }] : []);
    function detailAt(spendMs: number) {
      const key = JSON.stringify([actor, reading.id, spendMs]);
      if (!checks.has(key)) checks.set(key, compareSpend(combat, actor, reading.id, spendMs));
      return checks.get(key) ?? null;
    }
    const comparisons = reading.trace?.history.flatMap(event => {
      if (event.kind !== "reanchor") return [];
      const spendMs = combat.startTime + Math.round(event.atSeconds * 1000);
      const detail = detailAt(spendMs);
      const prior = reading.trace!.spendsMs.filter(ms => ms < spendMs);
      return [{ spendMs, detail: detail ?? null, sameSpendTimes: detail
        ? prior.length === detail.priorMs.length && prior.every((ms, i) => ms === detail.priorMs[i])
        : null }];
    });
    return { ...reading, coincident, comparisons,
      recoveryEstimate: reading.resolved && reading.hasteScaled && reading.trace
        ? dynamicWork(combat, unit, reading.trace, reading.cleanSince) : undefined,
      candidateBefore: reading.trace ? detailAt(atMs) : undefined };
  }
  function power(actor: string, atMs: number) {
    return paymentFacts(rows.get(actor) ?? [], actor, clock(atMs), atMs);
  }
  return windows.map((w, window) => ({
    window, anchorMs: w.anchorMs, targetId: w.targetId,
    unresolved: w.options.flatMap((o, option) => {
      if (o.status !== "unknown") return [];
      const { actorId, targetId, spellId, snapshotMs: at } = o;
      const missing = o.constraints.filter(g => g.required !== false && g.state === "unknown");
      const needs = (key: string) => missing.some(g => g.key === key);
      return [{ option, actorId, targetId, spellId, at,
        gaps: missing.map(g => ({ key: g.key, code: g.code, refs: g.refs, areaGap: g.areaGap })),
        ...(at != null && spellId && needs("cooldown") ? { timer: timer(actorId, spellId, at) } : {}),
        ...(at != null && needs("resource") ? { power: power(actorId, at) } : {}),
        ...(needs("follow-up") ? { controls: o.localChange?.controlIds ?? [],
          inventory: w.options.flatMap((p, i) => p.actorId === actorId && p.spellId && p.kind !== "break-control"
            ? [i] : []) } : {}),
      }];
    }),
    outstanding: (w.chains ?? []).flatMap((c, chain) => c.step.openInputs.includes("resource")
      ? [{ chain, actorId: c.actorId, spellId: c.step.spellId, targetId: c.step.targetId, power: power(c.actorId, c.atMs) }]
      : []),
  }));
}
