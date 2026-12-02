/**
 * FT-T02b scan: is damage a deferral shield only DELAYED counted once?
 *
 * Time Dilation and Stretch Time write the delayed half of a hit as a
 * SPELL_ABSORBED by the shield, and write it again as the tick that takes the
 * health (`DEFERRAL_SHIELD_DAMAGE_IDS`, shield id → tick id). The pressure
 * predicate (`incomingPressureEvents`) must hold the damage once — as the
 * tick.
 *
 * Per match / shuffle round, over the player units:
 *   DOUBLE     absorb events of a deferral shield that `incomingPressureEvents`
 *              still returns (amount)                              → must be 0
 *   RECONCILE  per shield over the whole input: delayed (the shield's
 *              SPELL_ABSORBED total) vs came back (its ticks landed + its
 *              ticks a real shield absorbed). The Game-Behaviour Rule's
 *              arithmetic leg, re-runnable: a ratio far below 1 means the
 *              shield → tick pairing no longer describes the game (a tick
 *              still pending at a death or the round's end is the normal
 *              shortfall — 98–99 % on the 2026-10-08 re-eval logs).
 *              FLAG below 0.9, report only.
 *
 * Usage: npx tsx packages/eval/scripts/deferredDamageScan.ts <raw.txt | dir>...
 * Exit code 1 when DOUBLE is non-zero.
 *
 * The scan itself (`scanLegacy`, `reconcile`) is exported for
 * test/deferredDamageScan.test.ts; `scanLegacy` takes the pressure predicate
 * as a parameter so the test can hand in one that still returns the absorb
 * and watch DOUBLE fire. Only the `process.argv` guard at the bottom runs
 * the CLI.
 */

import { ensureAnalysisData } from "@gladlog/analysis";
import * as incomingPressure from "@gladlog/analysis/src/utils/incomingPressure";
import { GladLogParser, type GladMatch } from "@gladlog/parser";
import { type IArenaMatch, toLegacyMatch } from "@gladlog/parser-compat";

import {
  forEachLogLineOf,
  logTag,
  rawLogFiles,
  readLogForScan,
  scanReadProblem,
} from "../src/corpus/logLines";

// The literal is only a stand-in so the scan can print the BEFORE number on a
// commit that predates the table; from FT-T02b on the table is the export.
export const TABLE: Readonly<Record<string, string>> = (
  incomingPressure as { DEFERRAL_SHIELD_DAMAGE_IDS?: Record<string, string> }
).DEFERRAL_SHIELD_DAMAGE_IDS ?? { "357170": "361029", "410355": "413924" };
/** tick id → the shields that land as it (Stagger 124255: Stagger and a
 * Mistweaver's Fortifying Brew, pipeline T303) */
const SHIELDS_OF_TICK = new Map<string, string[]>();
for (const [s, t] of Object.entries(TABLE))
  SHIELDS_OF_TICK.set(t, [...(SHIELDS_OF_TICK.get(t) ?? []), s]);

/** RECONCILE is reported only; a ratio under this is flagged. */
export const RECONCILE_FLAG_BELOW = 0.9;


export interface ShieldTally {
  delayed: number;
  ticksLanded: number;
  ticksAbsorbed: number;
  /** the part of its ticks ANOTHER deferral shield held back again — not a
   * real shield's absorb: it lands later as that shield's own tick (T251
   * review: b74d7bf6 0:36, Time Dilation holding back part of a Refraction
   * tick) */
  ticksRedeferred?: number;
  rounds: number;
}

export interface DeferredTally {
  rounds: number;
  roundsWithDeferral: number;
  double: number;
  doubleEvents: number;
  byShield: Map<string, ShieldTally>;
}

export const newDeferredTally = (): DeferredTally => ({
  rounds: 0,
  roundsWithDeferral: 0,
  double: 0,
  doubleEvents: 0,
  byShield: new Map(),
});

export function addDeferredTally(into: DeferredTally, t: DeferredTally): void {
  into.rounds += t.rounds;
  into.roundsWithDeferral += t.roundsWithDeferral;
  into.double += t.double;
  into.doubleEvents += t.doubleEvents;
  for (const [shield, s] of t.byShield) {
    const cur = into.byShield.get(shield) ?? {
      delayed: 0,
      ticksLanded: 0,
      ticksAbsorbed: 0,
      rounds: 0,
    };
    cur.delayed += s.delayed;
    cur.ticksLanded += s.ticksLanded;
    cur.ticksAbsorbed += s.ticksAbsorbed;
    if (s.ticksRedeferred)
      cur.ticksRedeferred = (cur.ticksRedeferred ?? 0) + s.ticksRedeferred;
    cur.rounds += s.rounds;
    into.byShield.set(shield, cur);
  }
}

/** The RECONCILE reading of one shield: came-back ÷ delayed (1 with nothing
 * delayed), and whether it is flagged. */
export function reconcile(s: ShieldTally): { ratio: number; flag: boolean } {
  // what another deferral shield took over is accounted for: it is that
  // shield's delayed damage from there on
  const back = s.ticksLanded + s.ticksAbsorbed + (s.ticksRedeferred ?? 0);
  const ratio = s.delayed > 0 ? back / s.delayed : 1;
  return { ratio, flag: ratio < RECONCILE_FLAG_BELOW };
}

/** One match / shuffle round, already converted to the legacy shape.
 * `pressureEventsOf` is the product's `incomingPressureEvents` by default. */
export function scanLegacy(
  legacy: Pick<IArenaMatch, "units">,
  pressureEventsOf: (
    u: incomingPressure.PressureUnit,
  ) => incomingPressure.IPressureEvent[] = (u) =>
    incomingPressure.incomingPressureEvents(u),
): DeferredTally {
  const t = newDeferredTally();
  t.rounds = 1;
  const tally = (shield: string): ShieldTally => {
    let s = t.byShield.get(shield);
    if (!s) {
      s = { delayed: 0, ticksLanded: 0, ticksAbsorbed: 0, rounds: 0 };
      t.byShield.set(shield, s);
    }
    return s;
  };
  const seen = new Set<string>();
  for (const u of Object.values(legacy.units)) {
    if (!u.info) continue;
    // a tick is the shield's only on a unit that held that shield this
    // round: two shields can share a tick id (Stagger 124255 is a
    // Brewmaster's 115069 and a Mistweaver's Fortifying Brew 120954 — T283
    // review: the Mistweaver ticks read as 784,851 of Stagger's came-back on
    // a 605 with no Brewmaster; a unit holding both reads as Stagger's)
    const held = new Set(
      (u.absorbsIn ?? [])
        .map((a) => a.spellId ?? "")
        .filter((id) => id in TABLE),
    );
    const shieldOfTick = (tickId: string | null | undefined) => {
      return (SHIELDS_OF_TICK.get(tickId ?? "") ?? []).find((s) => held.has(s));
    };
    for (const a of u.absorbsIn ?? []) {
      const amount = Math.abs(Number(a.absorbedAmount) || 0);
      if (a.spellId && a.spellId in TABLE) {
        tally(a.spellId).delayed += amount;
        seen.add(a.spellId);
      }
      const shield = shieldOfTick(a.attackSpellId);
      if (!shield) continue;
      const s = tally(shield);
      if (a.spellId && a.spellId in TABLE)
        s.ticksRedeferred = (s.ticksRedeferred ?? 0) + amount;
      else s.ticksAbsorbed += amount;
    }
    for (const d of u.damageIn ?? []) {
      const shield = shieldOfTick(d.spellId);
      if (shield) tally(shield).ticksLanded += Math.abs(d.effectiveAmount);
    }
    for (const e of pressureEventsOf(u)) {
      if (e.isAbsorb && e.spellId in TABLE) {
        t.double += e.amount;
        t.doubleEvents++;
      }
    }
  }
  for (const s of seen) tally(s).rounds++;
  if (seen.size > 0) t.roundsWithDeferral++;
  return t;
}

/** Calls `onItem` with each round of a log as the parser finishes it, so a
 * scan holds one round at a time: a wide archive's 66 rounds held at once
 * ran out of heap (codex 85-gladlog-99-T422-1b #1). */
export function eachItemOfRawText(
  text: string | Buffer,
  onItem: (item: IArenaMatch) => void,
): void {
  // the parser catches what a listener throws (packages/parser api.ts): a
  // tally that throws is kept here and rethrown once the log is read, so the
  // scan fails instead of reporting the rounds before it (codex
  // 85-gladlog-99-T422-1c)
  let failed: { error: unknown } | undefined;
  const one = (m: GladMatch): void => {
    if (failed) return;
    let item: IArenaMatch;
    try {
      item = toLegacyMatch({ ...m, rawLines: [] } as GladMatch);
    } catch {
      return;
    }
    try {
      onItem(item);
    } catch (error) {
      failed = { error };
    }
  };
  const p = new GladLogParser();
  p.on("match", (m: GladMatch) => one(m));
  p.on("shuffle", (sh) => {
    for (const r of sh.rounds) one(r as never);
  });
  forEachLogLineOf(text, (line) => {
    if (!failed) p.push(line);
  });
  p.end();
  if (failed) throw failed.error;
}

export function itemsOfRawText(text: string | Buffer): IArenaMatch[] {
  const out: IArenaMatch[] = [];
  eachItemOfRawText(text, (item) => out.push(item));
  return out;
}

async function main(): Promise<void> {
  await ensureAnalysisData();
  const args = process.argv.slice(2);
  if (args.length === 0) {
    console.error("usage: deferredDamageScan.ts <raw.txt | archive.gz | manifest | dir>...");
    process.exit(2);
  }

  const total = newDeferredTally();
  let files = 0;
  for (const file of args.flatMap(rawLogFiles)) {
    files++;
    const ft = newDeferredTally();
    eachItemOfRawText(readLogForScan("deferredDamageScan", file), (legacy) =>
      addDeferredTally(ft, scanLegacy(legacy)),
    );
    addDeferredTally(total, ft);
    if (ft.rounds === 0) console.error(`WARN ${file}: 0 rounds parsed`);
    const fileDelayed = [...ft.byShield.values()].reduce(
      (n, s) => n + s.delayed,
      0,
    );
    if (fileDelayed > 0)
      console.log(
        `${logTag(file)} delayed=${Math.round(fileDelayed)} DOUBLE=${Math.round(ft.double)}`,
      );
  }

  const unread = scanReadProblem(files, total.rounds);
  if (unread) {
    console.error(`deferredDamageScan: ${unread}`);
    process.exit(2);
  }

  console.log(
    `\n=== ${files} files, ${total.rounds} matches / rounds (${total.roundsWithDeferral} with a deferral shield) ===`,
  );
  for (const [shield, s] of total.byShield) {
    const back = s.ticksLanded + s.ticksAbsorbed + (s.ticksRedeferred ?? 0);
    const { ratio, flag } = reconcile(s);
    console.log(
      `RECONCILE shield ${shield} → tick ${TABLE[shield]}: delayed ${Math.round(s.delayed)} · came back ${Math.round(back)} ` +
        `(landed ${Math.round(s.ticksLanded)} + absorbed by a real shield ${Math.round(s.ticksAbsorbed)} + held back again by a deferral shield (the same one or another) ${Math.round(s.ticksRedeferred ?? 0)}) = ${(ratio * 100).toFixed(1)}% ` +
        `over ${s.rounds} rounds${flag ? "  FLAG" : ""}`,
    );
  }
  console.log(
    `DOUBLE ${Math.round(total.double)} damage in ${total.doubleEvents} deferral-shield absorb events still counted as pressure`,
  );
  process.exit(total.double > 0 ? 1 : 0);
}

if (process.argv[1]?.includes("deferredDamageScan")) void main();
