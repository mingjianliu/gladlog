import { parseLine } from "@gladlog/parser";
import {
  type AtomicArenaCombat, CombatUnitPowerType, type ICombatUnit, type ISpellEvent, LogEvent,
} from "@gladlog/parser-compat";

import { RESYNC_BATCH_SPAN_MS } from "../utils/resyncBatch";
import { parseRawTimestamp } from "../utils/rawStreams";

// Only ordinary foreground instants on the recorder's own clock. A nominal
// cost identifies the path, not the actual debit. In particular, do not
// generalise to free copies, forms, totems, charges or triggered attacks.
export const FLOOR_BUILD = "12.1.7.71319";
const mana: Record<string, Record<string, number>> = {
  "65": { "20473": 5000, "275773": 3000, "853": 1750, "4987": 3250 },
  "70": { "20271": 1500, "853": 1750, "1044": 3500 },
  "256": { "527": 3250, "17": 6500, "589": 4500, "32379": 1250 },
  "257": { "2050": 5938, "33076": 4375, "88625": 1500, "32379": 1250 },
  "258": { "17": 25000, "589": 750, "32379": 1250 },
  "264": { "61295": 3800, "73685": 2000, "77130": 3250 },
  "267": { "445468": 3750 },
  "270": { "115151": 4500, "115450": 3250, "467307": 3125 },
};

export type GcdFloor = { trigger: string; line: number; gainLine?: number; deliveryLine?: number; fromMs: number; untilMs: number };
// Empirical window for immediate execution. Across 477 archives, no
// same-actor 1500/133 start or success followed a screened local source
// in 6..650 ms (170 pairs in 6..900 ms). This cannot bound server lag.
export const MINIMUM_SPAN = 650;

// A batch may contain multiple globals after a client stall. Require
// dense, ordered evidence for a full native interval *before* the row.
// A quiet log also abstains. This is a filter, not proof of latency.
function densePrefix(lines: readonly string[], line: number, timestamp: number) {
  let last = timestamp;
  for (let i = line - 1; i >= 0; i--) {
    const row = lines[i]!;
    const cut = row.indexOf("  ");
    if (cut < 0) return false;
    const t = parseRawTimestamp(row.slice(0, cut));
    if (t == null || !Number.isFinite(t) || t > last || last - t > 100) return false;
    if (timestamp - t >= 1500) return true;
    last = t;
  }
  return false;
}

type Point = { followUpChecks?: readonly number[]; atMs: number; constraints: readonly { code?: string; floor?: GcdFloor }[] };

export function recoverySamples(points: readonly Point[]) {
  return points.flatMap((p) =>
    p.constraints.flatMap((g) => g.floor ? [{ ...g.floor, atMs: p.atMs }] : []),
  );
}

// Expiry ends the estimate only. Re-evaluate all constraints there,
// including a newer timer if one intervened. The deadline is exclusive.
export function sampleRecovery<T extends Point>(
  samples: readonly number[], toMs: number, evaluate: (ms: number) => T,
): T[] {
  const queries = samples.map((ms) => evaluate(ms));
  const scheduled = new Set(samples);
  for (const q of queries) {
    const checks = q.constraints.map(g =>
      g.floor?.untilMs ?? (g.code === "gcd-control-release" ? q.atMs + 1 : undefined));
    for (const next of [...checks, ...(q.followUpChecks ?? [])]) {
      if (next !== undefined && next > q.atMs && next < toMs && !scheduled.has(next)) {
        scheduled.add(next);
        queries.push(evaluate(next));
      }
    }
  }
  if (queries.length > samples.length) queries.sort((a, b) => a.atMs - b.atMs);
  return queries;
}

// The minimum is queried only after this entire interval has elapsed.
// Wither can also spread as a background DoT. Require one positive direct
// hit, not a periodic tick or an application. Purify needs a real dispel.
function directDelivery(lines: readonly string[], unit: ICombatUnit, press: ISpellEvent, line: number) {
  const dispel = press.spellId === "527";
  const event = dispel ? LogEvent.SPELL_DISPEL : LogEvent.SPELL_DAMAGE;
  const rows = dispel ? unit.actionOut : unit.damageOut;
  const hits = rows?.filter(r => r.logLine.event === event && r.srcUnitId === unit.id &&
    r.spellId === press.spellId && r.logLine.timestamp >= press.timestamp &&
    r.logLine.timestamp <= press.timestamp + RESYNC_BATCH_SPAN_MS);
  if (hits?.length !== 1) return;
  const hit = hits[0]!;
  const index = hit.logLine.lineIndex;
  if (index == null || index <= line || hit.timestamp !== hit.logLine.timestamp ||
      hit.destUnitId !== press.destUnitId) return;
  const raw = lines[index] && parseLine(lines[index]!);
  if (!raw || raw.eventName !== event || raw.timestamp !== hit.timestamp ||
      raw.params[0] !== unit.id || raw.params[4] !== press.destUnitId ||
      raw.params[8] !== press.spellId) return;
  const value = dispel ? raw.extraSpell?.extraSpellId : raw.damage?.amount;
  if (value == null || !Number.isSafeInteger(value) || value <= 0 ||
      (dispel && raw.params[11] !== String(value))) return;
  return index;
}

// A generator can have the same zero-cost field as a proc. Require its
// own positive, non-overcapped resource receipt immediately before the
// local success, then independently check the direct delivery below.
// The last four ENERGIZE fields are gain, overflow, power type and cap.
function generatorReceipt(lines: readonly string[], unit: ICombatUnit, press: ISpellEvent, line: number) {
  const gains = unit.actionOut?.filter(r => r.logLine.event === LogEvent.SPELL_ENERGIZE &&
    r.srcUnitId === unit.id && r.destUnitId === unit.id && r.spellId === press.spellId &&
    Math.abs(r.logLine.timestamp - press.timestamp) <= RESYNC_BATCH_SPAN_MS);
  if (gains?.length !== 1 || line < 1) return;
  const gain = gains[0]!;
  if (gain.logLine.lineIndex !== line - 1 || gain.logLine.timestamp !== gain.timestamp ||
      gain.timestamp > press.timestamp) return;
  const text = lines[line - 1];
  const raw = text && parseLine(text);
  if (!raw || raw.eventName !== LogEvent.SPELL_ENERGIZE || raw.timestamp !== gain.timestamp ||
      raw.params[0] !== unit.id || raw.params[4] !== unit.id || raw.advanced?.actorGuid !== unit.id ||
      raw.params[8] !== press.spellId || (Number(raw.params[2]) & 7) !== 1 ||
      raw.params.length !== 34) return;
  // DB2 267536 grants one Holy Power, Holy Blade can add one.
  const [amount, overflow, type, cap] = raw.params.slice(-4);
  if (!/^[12](?:\.0+)?$/.test(amount!) || !/^0(?:\.0+)?$/.test(overflow!) ||
      type !== String(CombatUnitPowerType.HolyPower) || cap !== "5") return;
  return line - 1;
}

// The caller has already checked instant ownership, live history,
// recovery categories and collisions. Never infer a local timestamp
// from a remote player's advanced resource block.
export function localFloorReceipt(
  combat: AtomicArenaCombat, unit: ICombatUnit, press: ISpellEvent,
): GcdFloor | undefined {
  const { timestamp: fromMs, spellId: trigger, powerCosts: costs } = press;
  const line = press.logLine.lineIndex;
  if (combat.playerId !== unit.id || unit.id !== press.srcUnitId ||
      press.logLine.event !== LogEvent.SPELL_CAST_SUCCESS || press.logLine.timestamp !== fromMs ||
      line == null || !costs?.length || !unit.spec) return;
  // Guided Prayer can grant a self heal and Freedom has automatic
  // self copies. Nominal cost alone cannot identify the input.
  if (press.destUnitId === unit.id &&
      (trigger === "85673" || trigger === "156322" || trigger === "1044")) return;
  const generator = unit.spec === "70" && trigger === "184575";
  const primary = costs[0]!;
  if (unit.spec === "65" && (trigger === "85673" || trigger === "156322")) {
    if (costs.length !== 2 || primary.type !== CombatUnitPowerType.HolyPower || primary.cost !== 3 ||
        costs[1]!.type !== CombatUnitPowerType.Mana || costs[1]!.cost !== 1500) return;
  } else if (generator) {
    if (press.destUnitId === unit.id || costs.length !== 1 ||
        primary.type !== CombatUnitPowerType.Mana || primary.cost !== 0) return;
  } else if (unit.spec === "70" && trigger === "383328") {
    if (costs.length !== 1 || primary.type !== CombatUnitPowerType.HolyPower || primary.cost !== 3) return;
  } else if (costs.length !== 1 || primary.type !== CombatUnitPowerType.Mana ||
      !Number.isFinite(primary.cost) || primary.cost !== mana[unit.spec]?.[trigger]) return;
  if (trigger === "467307" ? press.destUnitId !== "0000000000000000" :
    !press.destUnitId?.startsWith("Player-")) return;
  const text = combat.rawLines?.[line];
  const raw = text && parseLine(text);
  if (!raw || raw.eventName !== "SPELL_CAST_SUCCESS" || raw.timestamp !== fromMs ||
      raw.params[0] !== unit.id || (Number(raw.params[2]) & 7) !== 1 ||
      raw.params[4] !== press.destUnitId || raw.advanced?.actorGuid !== unit.id ||
      String(raw.spell?.spellId) !== trigger || raw.castCosts?.length !== costs.length ||
      raw.castCosts.some((c, i) => c.powerType !== costs[i]!.type || c.cost !== costs[i]!.cost)) return;
  if (!combat.rawLines || !densePrefix(combat.rawLines, line, fromMs)) return;
  const floor = { trigger, line, fromMs, untilMs: fromMs + MINIMUM_SPAN };
  if (!generator && trigger !== "445468" && trigger !== "527") return floor;
  if (raw.params[8] !== trigger) return;
  const deliveryLine = directDelivery(combat.rawLines, unit, press, line);
  if (deliveryLine == null) return;
  if (!generator) return { ...floor, deliveryLine };
  const gainLine = generatorReceipt(combat.rawLines, unit, press, line);
  return gainLine == null ? undefined : { ...floor, deliveryLine, gainLine };
}
