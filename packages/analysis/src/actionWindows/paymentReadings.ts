import type { parseLine } from "@gladlog/parser";

type Raw = NonNullable<ReturnType<typeof parseLine>>;
export type Pool = { current: number; max: number };

// Same payer-side veto in offline calibration and the live prefix.
function payer(event: string, source?: string, target?: string) {
  if (/^SPELL_(CAST_|EMPOWER_)/.test(event)) return source;
  if (/^(UNIT_DIED|SPELL_RESURRECT|SPELL_(PERIODIC_)?(DRAIN|LEECH|ENERGIZE))$/.test(event))
    return target;
}

export function paymentBarrier(r: Raw) {
  return payer(r.eventName, r.params[0], r.params[4]);
}

// A SUCCESS sample is pre-debit only for its own payer. The stated
// price can exceed the actual debit after discounts, so this gives a
// conservative balance. Never infer a debit from a different cast.
export function statedManaDebit(
  event: string, source: string | undefined, actor: string, cost?: number,
): number {
  return event === "SPELL_CAST_SUCCESS" && payer(event, source) === actor &&
    cost !== undefined && Number.isSafeInteger(cost) && cost > 0 ? cost : 0;
}

export function manaAfterPayment(current: number, debit = 0): number {
  return debit > 0 ? Math.max(0, current - debit) : current;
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
