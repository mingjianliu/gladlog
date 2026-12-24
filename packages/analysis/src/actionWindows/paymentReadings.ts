import type { parseLine } from "@gladlog/parser";

type Raw = NonNullable<ReturnType<typeof parseLine>>;
export type Pool = { current: number; max: number };

// Same payer-side veto in offline calibration and the live prefix.
export function paymentBarrier(r: Raw) {
  if (/^SPELL_(CAST_|EMPOWER_)/.test(r.eventName)) return r.params[0];
  if (/^(UNIT_DIED|SPELL_RESURRECT|SPELL_(PERIODIC_)?(DRAIN|LEECH|ENERGIZE))$/.test(r.eventName))
    return r.params[4];
}

export function validPool(p: Pool) {
  return Number.isSafeInteger(p.current) && Number.isSafeInteger(p.max) &&
    p.current >= 0 && p.max > 0 && p.current <= p.max;
}

export const observationMs = 1500;

export function singleInteriorStart(alreadySeen: boolean, sample: number, start: number, end: number) {
  return !alreadySeen && start > sample && start < end;
}

// Keep per-start maxima separate so the generator can include all no-row
// IDs before the final zero-cost subset is known, without circular training.
export function dropCensus(startDrops: Record<string, number>) {
  const starts = new Map<string, { at: number; spell: string }>();
  const previous = new Map<string, Pool & { at: number }>();
  const blocked = new Map<string, number>();
  let last = -Infinity;
  let maxDrop = 0;
  return (r: Raw) => {
    const at = r.timestamp;
    if (at < last || r.eventName === "ARENA_MATCH_START") {
      previous.clear();
      blocked.clear();
      starts.clear();
    }
    last = at;
    const id = paymentBarrier(r);
    if (id) {
      const prior = previous.get(id);
      if (prior && r.eventName === "SPELL_CAST_START" && r.spell &&
          singleInteriorStart(starts.has(id), prior.at, at, Infinity))
        starts.set(id, { at, spell: String(r.spell.spellId) });
      else blocked.set(id, at);
    }
    const a = r.advanced;
    if (!a?.actorGuid.startsWith("Player-")) return maxDrop;
    const pools = a.powers.filter(p => p.powerType === 0);
    if (!pools.length) return maxDrop;
    const actor = a.actorGuid;
    const before = previous.get(actor);
    const start = starts.get(actor);
    starts.delete(actor);
    if (start && start.at === at) blocked.set(actor, at);
    const pool = pools[0];
    if (pools.length !== 1 || !validPool(pool)) {
      previous.delete(actor);
      return maxDrop;
    }
    if (before && before.max === pool.max && at > before.at &&
        at - before.at <= observationMs && (blocked.get(actor) ?? -Infinity) < before.at) {
      const drop = before.current - pool.current;
      if (!start) maxDrop = Math.max(maxDrop, drop);
      else if (singleInteriorStart(false, before.at, start.at, at))
        startDrops[start.spell] = Math.max(startDrops[start.spell] ?? 0, drop);
    }
    previous.set(actor, { ...pool, at });
    return maxDrop;
  };
}
