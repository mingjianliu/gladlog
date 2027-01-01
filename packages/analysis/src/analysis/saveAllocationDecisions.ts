import {
  type AtomicArenaCombat,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";

import { getEnglishSpellName } from "../data/spellEffectData";
import { buffFullDurationForCaster } from "../utils/buffDuration";
import {
  canonicalSpellId,
  cdHelpsRecipient,
  cdIsDeathSaveOf,
  cooldownEntryExactAt,
  DIVINE_SHIELD_SPELL_ID,
  extractMajorCooldowns,
  FORBEARANCE_AURA_ID,
  FORBEARANCE_GATED_IDS,
  FORBEARANCE_SECONDS,
  forbearanceBlocks,
  hpAtPress,
  hpTroughInWindow,
  HYPOTHERMIA_AURA_ID,
  HYPOTHERMIA_GATED_IDS,
  HYPOTHERMIA_SECONDS,
  kitSpellNameOf,
  readinessBefore,
} from "../utils/cooldowns";
import { foldSamePressRows } from "../utils/pressRow";
import { castFailedInWindow, type RawStreams } from "../utils/rawStreams";
import { roundEndMs } from "../utils/roundEnd";
import { untold, STANDING } from "../utils/stackReadiness";
import {
  CD_HOARD_RESPONSE_S,
  isSpendableDefensiveCd,
} from "./candidates/cooldownTiming";
import { ownPressRows } from "./controlDecisions";
import { RESPONSE_PRE_MS } from "./crisisDecisionPoints";
import type { DecisionEvidence, DecisionObservation } from "./decisionEvidence";
import type { CandidateEvent } from "./types";

export const SAVE_ALLOCATION = "Save allocation — ";
/** Lay on Hands' live cast id; 633 is its alias (`SPELL_CANONICAL_IDS`). The
 * one save this note covers (user ruling 2026-12-27, question 9). */
const LAY_ON_HANDS_ID = "471195";
/** The one save the note is about, by the name it prints under — the gate
 * (`checkSaveAllocationNote`) holds a note to it. */
export const saveAllocationSpellName = () => getEnglishSpellName(LAY_ON_HANDS_ID);
/** A line number the parser's convention can vouch for: a whole number from
 * 0 up. A missing, negative or non-integer one proves no order. */
const trustedLine = (line: unknown): line is number =>
  typeof line === "number" && Number.isInteger(line) && line >= 0;
/** One press as the log wrote it: its millisecond and the lines its cast
 * row(s) sit on — Lay on Hands writes one success row, or two under its two
 * ids (633 and 471195) for the one cast, so the press is the span from the
 * first to the last. Without a trusted line on every row there is none. */
export interface PressRow {
  ms: number;
  lineMin?: number;
  lineMax?: number;
}
/** Where a row stands against the press, as far as the log proves it: an
 * earlier / later millisecond, or the press's own on a trusted line outside
 * the press's own lines. A row of the press's millisecond without that — no
 * trusted line on either side, or a line inside the press's span — is
 * `unknown`: array order is not evidence. */
function againstPress(
  row: { ts: number; line?: number },
  press: PressRow,
): "before" | "after" | "unknown" {
  if (row.ts !== press.ms) return row.ts < press.ms ? "before" : "after";
  if (!trustedLine(row.line) || press.lineMin === undefined || press.lineMax === undefined)
    return "unknown";
  if (row.line < press.lineMin) return "before";
  return row.line > press.lineMax ? "after" : "unknown";
}
/** A lockout debuff on a unit at a press: on (with the end its own length
 * gives), off, or not shown either way. An `unknown` with `on` is a debuff
 * every order the log leaves open has on at the press, with ends that differ:
 * it stops the press, and no one end is known (two applications of one
 * millisecond with no line order, from sources whose lengths differ). */
export type LockoutAtPress =
  | { state: "off" }
  | { state: "on"; untilS: number }
  | { state: "unknown"; on?: true };
/**
 * Forbearance or Hypothermia on `unit` at a press, from what the log had
 * written BEFORE the press row and nothing else (advice repair Q9, codex
 * rounds 2–4): the unit's own applied / refreshed / removed rows of the
 * debuff — for Forbearance also every gated cast taken on the unit, which
 * puts it on whether or not its aura row is there — each placed against the
 * press by millisecond and line (`againstPress`). Rows after the press are
 * not read at all: a later removal, a later re-application and a later death
 * change nothing here, and no death-teardown reading is needed (a unit dead
 * before the press has its own part of the note). A row of the press's own
 * millisecond whose order against the press the log does not show makes it
 * `unknown`; so do rows of an earlier millisecond with no line order among
 * them, wherever their order would change the reading at the press — never
 * array order. A run still open at the press is on while its own length lasts
 * — the same lengths the shared readers use (`buffFullDurationForCaster`:
 * Holy Reprieve's 20 s Forbearance from the applying paladin, the mage's
 * shortened Hypothermia), counted from the last application for Forbearance
 * and from the run's first for Hypothermia, whose re-written APPLIED rows
 * are not new applications (`hypothermiaUntil`).
 */
export function lockoutAtPress(
  unit: ICombatUnit,
  allUnits: readonly ICombatUnit[],
  debuff: "forbearance" | "hypothermia",
  press: PressRow,
  matchStartMs: number,
): LockoutAtPress {
  const auraId = debuff === "forbearance" ? FORBEARANCE_AURA_ID : HYPOTHERMIA_AURA_ID;
  const rows: { ts: number; line?: number; applies: boolean; srcUnitId?: string }[] = [];
  for (const a of unit.auraEvents ?? []) {
    if (a.spellId !== auraId) continue;
    const ev = a.logLine.event as string;
    const applies = ev === LogEvent.SPELL_AURA_APPLIED || ev === LogEvent.SPELL_AURA_REFRESH;
    if (!applies && ev !== LogEvent.SPELL_AURA_REMOVED) continue;
    rows.push({
      ts: a.timestamp,
      line: (a.logLine as { lineIndex?: number }).lineIndex,
      applies,
      srcUnitId: a.srcUnitId,
    });
  }
  if (debuff === "forbearance")
    for (const u of allUnits)
      for (const c of u.spellCastEvents ?? []) {
        if (c.logLine.event !== LogEvent.SPELL_CAST_SUCCESS) continue;
        if (!c.spellId || !FORBEARANCE_GATED_IDS.has(c.spellId)) continue;
        if ((c.spellId === DIVINE_SHIELD_SPELL_ID ? u.id : c.destUnitId) !== unit.id) continue;
        rows.push({
          ts: c.logLine.timestamp,
          line: (c.logLine as { lineIndex?: number }).lineIndex,
          applies: true,
          srcUnitId: u.id,
        });
      }
  if (rows.some((r) => againstPress(r, press) === "unknown")) return { state: "unknown" };
  const before = rows.filter((r) => againstPress(r, press) === "before");
  // The run on the unit after each millisecond's rows, as a set of the runs
  // the log leaves possible. Rows of one millisecond are applied in line
  // order when every one has a trusted line of its own; otherwise their
  // order is not shown, and every outcome an order could give is kept — a
  // later row whose place is shown (a removal after the unordered pair) can
  // still settle it, and only a difference that survives to the press makes
  // the reading unknown. Bounded: an unordered group's outcomes depend on
  // which row came last and on whether a removal came before it.
  type Run = { ts: number; srcUnitId?: string } | null;
  const key = (r: Run) => (r ? `${r.ts}|${r.srcUnitId ?? ""}` : "");
  const applyRow = (run: Run, r: (typeof rows)[number]): Run =>
    !r.applies
      ? null
      : debuff === "forbearance" || !run
        ? { ts: r.ts, srcUnitId: r.srcUnitId }
        : run;
  let runs = new Map<string, Run>([["", null]]);
  for (const ts of [...new Set(before.map((r) => r.ts))].sort((a, b) => a - b)) {
    const group = before.filter((r) => r.ts === ts);
    const next = new Map<string, Run>();
    const add = (r: Run) => next.set(key(r), r);
    const ordered =
      group.every((r) => trustedLine(r.line)) &&
      new Set(group.map((r) => r.line)).size === group.length;
    if (ordered) {
      const inOrder = [...group].sort((a, b) => a.line! - b.line!);
      for (const run of runs.values()) add(inOrder.reduce<Run>(applyRow, run));
    } else {
      const removed = group.some((r) => !r.applies);
      // a removal last
      if (removed) add(null);
      for (const last of group.filter((r) => r.applies)) {
        if (debuff === "forbearance") add({ ts, srcUnitId: last.srcUnitId });
        // Hypothermia counts from the run's first application: one in this
        // group when a removal came before it, else the run already open
        else if (removed) add({ ts, srcUnitId: last.srcUnitId });
        else for (const run of runs.values()) add(run ?? { ts, srcUnitId: last.srcUnitId });
      }
    }
    runs = next;
  }
  const readings = [...runs.values()].map((run): number | undefined => {
    if (!run) return undefined;
    const lengthS =
      debuff === "forbearance"
        ? (buffFullDurationForCaster(
            FORBEARANCE_AURA_ID,
            allUnits.find((u) => u.id === run.srcUnitId),
            run.ts,
          ) ?? FORBEARANCE_SECONDS)
        : (buffFullDurationForCaster(HYPOTHERMIA_AURA_ID, unit, run.ts) ?? HYPOTHERMIA_SECONDS);
    const untilMs = Math.round(run.ts + lengthS * 1000);
    // whole milliseconds: a length that ends in the press's millisecond stops nothing
    return untilMs > press.ms ? untilMs : undefined;
  });
  // every order the log leaves open has to give the one reading; where each
  // has it on and only the ends differ, that much is known
  if (new Set(readings).size !== 1)
    return readings.every((r) => r !== undefined) ? { state: "unknown", on: true } : { state: "unknown" };
  const untilMs = readings[0];
  return untilMs === undefined
    ? { state: "off" }
    : { state: "on", untilS: Math.round(untilMs - matchStartMs) / 1000 };
}
const seconds = (s: number) => s.toFixed(3).replace(/\.?0+$/, "") + "s";
/** A name inside the note: quoted (a backtick of its own doubled), so the
 * reader (`parseSaveAllocationNote`) never takes a spell's or a unit's own
 * words for the note's structure and reads the name back unchanged. */
const q = (name: string) => "`" + name.replace(/`/g, "``") + "`";

/** The note's words where the teammate's Forbearance rows do not show
 * whether it was on at the press. */
const FORBEARANCE_NOT_READ =
  "not read — the log does not show the order of its rows up to the press";
/** …and where they show it on, with no one end (`LockoutAtPress.on`). */
const FORBEARANCE_END_NOT_READ = "on, its end not read";
/** A death row of the press's own millisecond whose order against the press
 * row(s) the log does not show. */
const DEATH_ORDER_NOT_READ =
  " (the press's own millisecond; the log does not show which came first)";
export const SAVE_ALLOCATION_READ_END = {
  window: "this response window's end",
  roundEnd: "the round's end",
} as const;

export type SelfSaveState = "ready" | "notReady" | "refused" | "notRead";
export interface SelfSaveReading {
  spell: string;
  state: SelfSaveState;
  /** the unit's last press of it before the instant, seconds into the round */
  lastPressS?: number;
}

/**
 * A unit's own saves as the cooldown ledger reads them at `atS`, on the
 * presses logged before that instant: the spendable defensives that help
 * their holder and are a save of theirs (`isSpendableDefensiveCd`,
 * `cdHelpsRecipient`, `cdIsDeathSaveOf`), each under the name of the button
 * the holder has (`kitSpellNameOf`: Ice Cold, not the Ice Block it
 * replaces). "ready" / "notReady" is the exact-instant reading
 * (`cooldownEntryExactAt` — no rendering allowance: a cooldown 0.1 s short
 * is not ready), "notRead" where that reading gives no answer or a lockout
 * debuff's rows do not show whether it was on, "refused" where a lockout
 * debuff stops the press: Forbearance or Hypothermia as the log had written
 * them before the press row (`lockoutAtPress`; `press` carries that row's
 * lines). A cooldown the ledger alone shows still running is "notReady"
 * whatever the lockout rows show — it rests on no lockout reading; a debuff
 * the rows show on with no one end is "refused" all the same. `forbearanceFree` says the unit
 * is known to be free of Forbearance at the instant — the presser, whose
 * gated cast the game just took. A ledger "ready" with no earlier press is
 * the ledger's reading, not a logged fact — the note says which it is.
 * `skipSpellId` leaves out the save being pressed.
 */
export function selfSavesAt(
  unit: ICombatUnit,
  combat: AtomicArenaCombat,
  atS: number,
  opts: { skipSpellId?: string; forbearanceFree?: boolean; press?: PressRow } = {},
): SelfSaveReading[] {
  const all = Object.values(combat.units ?? {});
  const press: PressRow = opts.press ?? { ms: combat.startTime + Math.round(atS * 1000) };
  let forbearance: LockoutAtPress | undefined;
  let hypothermia: LockoutAtPress | undefined;
  return extractMajorCooldowns(unit, combat, { withBaselineOnly: true })
    .filter(
      (cd) =>
        isSpendableDefensiveCd(cd) &&
        cdHelpsRecipient(cd, true) &&
        cdIsDeathSaveOf(cd, unit) &&
        (opts.skipSpellId === undefined ||
          canonicalSpellId(cd.spellId) !== canonicalSpellId(opts.skipSpellId)),
    )
    .map((cd) => {
      const before = cd.casts
        .map((c) => c.timeSeconds)
        .filter((t) => t < atS)
        .sort((a, b) => b - a)[0];
      // the debuffs the game refuses this button under, each read once
      const locks: LockoutAtPress[] = [];
      if (!opts.forbearanceFree && forbearanceBlocks(unit, cd.spellId))
        locks.push((forbearance ??= lockoutAtPress(unit, all, "forbearance", press, combat.startTime)));
      if (HYPOTHERMIA_GATED_IDS.has(cd.spellId))
        locks.push((hypothermia ??= lockoutAtPress(unit, all, "hypothermia", press, combat.startTime)));
      const exact = cooldownEntryExactAt(cd, atS, { pressesBefore: true });
      const read = exact && readinessBefore(cd, atS, exact.remainingS <= 0);
      // (one nobody knows is not read)
      const inHand =
        read && !untold(read) ? STANDING.ready(read) : undefined;
      return {
        spell: kitSpellNameOf(cd, unit),
        state: inHand === undefined
          ? "notRead"
          : !inHand
            ? "notReady"
            : locks.some((l) => l.state === "on" || (l.state === "unknown" && l.on))
              ? "refused"
              : locks.some((l) => l.state === "unknown")
                ? "notRead"
                : "ready",
        ...(before !== undefined ? { lastPressS: Math.round(before * 1000) / 1000 } : {}),
      } satisfies SelfSaveReading;
    });
}

const STATE_WORDS: Record<SelfSaveState, string> = {
  ready: "ready",
  // the ledger's own reading: says nothing of a lockout debuff
  notReady: "cooldown not ready",
  refused: "refused under a lockout debuff",
  notRead: "readiness not read",
};
const STATE_OF_WORDS = new Map(
  (Object.entries(STATE_WORDS) as [SelfSaveState, string][]).map(([k, v]) => [v, k]),
);

function selfSaveWords(list: readonly SelfSaveReading[]): string {
  if (!list.length) return "the cooldown ledger lists none";
  return list
    .map(
      (s) =>
        `${q(s.spell)} ${STATE_WORDS[s.state]} (` +
        (s.lastPressS !== undefined
          ? `last pressed ${seconds(s.lastPressS)}`
          : "no earlier press logged") +
        ")",
    )
    .join(", ");
}

/**
 * User ruling 2026-12-27 (advice repair, question 9, option C: "make it a
 * skill-allocation judgment: keep the candidate, show both units' HP at the
 * time, the self-saves they had, whom Lay on Hands actually went to and what
 * followed, and let the reader judge who should have received it — do not
 * simply say the player held it"). Scope: a TEAMMATE's cd-hoarded row
 * (`facts.own = "no"`) inside whose response window the owner pressed Lay on
 * Hands on themself. The row and every fact on it stay as they were; beside
 * it this states, for each such press:
 *  - when it was pressed against facts.t, and on whom;
 *  - both units' HP up to the press (`hpTroughInWindow`, the press's
 *    millisecond divided at its cast row) and the owner's at the press
 *    (`hpAtPress`);
 *  - each unit's own saves as the ledger read them just before the press
 *    (`selfSavesAt`), and whether Forbearance stopped Lay on Hands on the
 *    teammate — on, off or not shown, from the rows before the press row
 *    only (`lockoutAtPress`);
 *  - what followed, to the response window's end: each unit's lowest HP
 *    after the press and a death inside the reading.
 * No threshold decides whether the owner was "under pressure": the readings
 * are printed and the reader weighs them. What followed is stated as later,
 * never as known at the press or as what the other choice would have done.
 */
export function saveAllocationDecisions(
  combat: AtomicArenaCombat,
  owner: ICombatUnit,
  events: readonly CandidateEvent[],
  raw?: RawStreams,
): DecisionObservation[] {
  const start = combat.startTime;
  const end = roundEndMs(combat);
  const units = Object.values(combat.units ?? {});
  const sec = (ms: number) => Math.round(ms - start) / 1000;
  const rel = (ms: number) => seconds(sec(ms));
  // the recorder's own press only (the desktop asks as every friendly)
  // — and only where the log says who that is: no recorder, no note
  if ((combat as { playerId?: string }).playerId !== owner.id) return [];
  const pressRows = foldSamePressRows(
    ownPressRows(owner).filter(
      (r) =>
        canonicalSpellId(r.spellId ?? "") === LAY_ON_HANDS_ID &&
        r.destUnitId === owner.id,
    ),
  )
    .map((r) => ({
      ms: r.logLine.timestamp,
      line: (r.logLine as { lineIndex?: number }).lineIndex,
      spellId: r.spellId!,
    }));
  // One press, one entry: the rows of one millisecond are the one cast under
  // its two ids. Its lines are the span of those rows — nothing here depends
  // on the order the rows came in.
  const presses = [...new Set(pressRows.map((r) => r.ms))]
    .sort((a, b) => a - b)
    .map((ms) => {
      const rows = pressRows.filter((r) => r.ms === ms);
      const lines = rows.map((r) => r.line);
      const trusted = lines.every(trustedLine);
      return {
        ms,
        // the ids its rows carry, and the one on its first line where the
        // lines show which that is
        rowSpellIds: [...new Set(rows.map((r) => r.spellId))].sort(),
        // one cast row on a line that orders it: the shared reader's own case
        oneTrustedRow: rows.length === 1 && trusted,
        ...(trusted
          ? { firstRowSpellId: [...rows].sort((a, b) => a.line! - b.line!)[0]!.spellId }
          : {}),
        spellId: rows.some((r) => r.spellId === LAY_ON_HANDS_ID)
          ? LAY_ON_HANDS_ID
          : [...rows].sort((a, b) => a.spellId.localeCompare(b.spellId))[0]!.spellId,
        ...(trusted
          ? { lineMin: Math.min(...(lines as number[])), lineMax: Math.max(...(lines as number[])) }
          : {}),
      };
    });
  if (!presses.length) return [];
  const out: DecisionObservation[] = [];
  for (const event of events) {
    if (event.type !== "cd-hoarded" || event.facts.own !== "no") continue;
    // the row's id carries both unit ids; the display name only confirms
    const crisisId = event.id.split(":")[2];
    const mate = units.find(
      (u) =>
        u.id !== owner.id &&
        u.name === event.facts.crisisUnit &&
        (crisisId === undefined || u.id === crisisId),
    );
    if (!mate) continue;
    const anchor = start + Math.round(event.t * 1000);
    const from = Math.max(start, anchor - RESPONSE_PRE_MS);
    const readTo = Math.min(anchor + CD_HOARD_RESPONSE_S * 1000, end);
    const readEnd: keyof typeof SAVE_ALLOCATION_READ_END =
      end < anchor + CD_HOARD_RESPONSE_S * 1000 ? "roundEnd" : "window";
    const parts: string[] = [];
    const evidence: DecisionEvidence[] = [];
    for (const p of presses.filter((x) => x.ms >= from && x.ms <= readTo)) {
      const name = getEnglishSpellName(p.spellId);
      const delta = Math.round(p.ms - anchor);
      const where =
        delta === 0
          ? "at facts.t"
          : `${seconds(Math.abs(delta) / 1000)} ${delta > 0 ? "after" : "before"} facts.t`;
      const low = (unit: ICombatUnit, side: "before" | "after") =>
        side === "before"
          ? hpTroughInWindow(unit, start, Math.floor(sec(from)), Math.floor(sec(p.ms)), undefined, {
              fromMs: from, toMs: p.ms, beforeLine: p.lineMin ?? -Infinity,
            })
          : hpTroughInWindow(unit, start, Math.floor(sec(p.ms)), Math.floor(sec(readTo)), undefined, {
              fromMs: p.ms, toMs: readTo, afterLine: p.lineMax ?? Infinity,
            });
      // The HP at the press is read against the press's FIRST cast row: a
      // reading between the two rows of one cast (633 and 471195) is not
      // known to be from before it (codex review of 86b3f2781, P2-1 — 33 %
      // read as 4 %). Where the lines do not show which row is first, the
      // reading stands only if every row gives the same one.
      // And only readings the log places before that first row are offered
      // to the shared reader at all: one of the press's own millisecond on a
      // line that proves no order — untrusted, inside the press's lines, or
      // with the press's own lines untrusted — is left out, so neither the
      // reader's own-heal cut nor its numeric line comparison can admit it
      // (codex review of 207e3a310: a heal row after both cast rows let the
      // 4 % between them through; so did a line of 101.5 or NaN).
      const ownerUpToPress = {
        ...owner,
        advancedActions: (owner.advancedActions ?? []).filter((a) => {
          const row = a as { timestamp?: number; logLine?: { timestamp?: number; lineIndex?: number } };
          const ts = row.logLine?.timestamp ?? row.timestamp;
          return ts !== p.ms || againstPress({ ts, line: row.logLine?.lineIndex }, p) === "before";
        }),
      } as ICombatUnit;
      // A press with one cast row on a trusted line is the shared reader's
      // own case and is read as everywhere else — a reading after the row
      // and before the press's own heal is the press's HP (review of
      // 83e68d19e: the filter had turned that 4 % into 33 %).
      const atPressBy = (spellId: string) =>
        hpAtPress(p.oneTrustedRow ? owner : ownerUpToPress, p.ms, { spellId, srcUnitId: owner.id });
      const atPressAll = p.rowSpellIds.map(atPressBy);
      const atPress =
        p.firstRowSpellId !== undefined
          ? atPressBy(p.firstRowSpellId)
          : atPressAll.every((v) => v === atPressAll[0])
            ? atPressAll[0]!
            : null;
      const hpWords = (unit: ICombatUnit, own: boolean) => {
        const before = low(unit, "before");
        const after = low(unit, "after");
        return {
          before, after,
          up:
            (before
              ? `lowest from ${rel(from)} to the press ${before.pct}% at ${rel(before.atMs)}`
              : `no reading from ${rel(from)} to the press`) +
            (own ? (atPress !== null ? `, ${atPress}% at the press` : ", no reading at the press") : ""),
          later: after
            ? `lowest from the press to ${rel(readTo)} ${after.pct}% at ${rel(after.atMs)}`
            : `no reading from the press to ${rel(readTo)}`,
        };
      };
      const mine = hpWords(owner, true);
      const theirs = hpWords(mate, false);
      const pressS = (p.ms - start) / 1000;
      /** the unit's death row against the press row(s), as the lockout rows
       * are placed (`againstPress`): before, after, or — a row of the press's
       * own millisecond with no line order against it, or on a line between
       * the two rows of the one cast — not shown (codex review of 86b3f2781,
       * P2-2: such a death was written as after the press) */
      const deathOf = (unit: ICombatUnit) => {
        const rows = [...(unit.deathRecords ?? [])].sort((a, b) => a.timestamp - b.timestamp);
        const place = (r: { timestamp: number; lineIndex?: number }) =>
          againstPress({ ts: r.timestamp, line: r.lineIndex }, p);
        return {
          before: rows.filter((r) => place(r) === "before").pop()?.timestamp,
          atPress: rows.find((r) => place(r) === "unknown")?.timestamp,
          after: rows.find((r) => place(r) === "after" && r.timestamp <= readTo)?.timestamp,
        };
      };
      const ownDeaths = deathOf(owner);
      const ownDeathNotPlaced = ownDeaths.atPress !== undefined;
      const ownDeath = ownDeaths.atPress ?? ownDeaths.after;
      const mateDeaths = deathOf(mate);
      const mateDeath = mateDeaths.after;
      if (mateDeaths.before !== undefined) {
        // no choice between the two at this press: the teammate was dead
        evidence.push({
          kind: "saveAllocation", spellId: p.spellId, presser: owner.name, crisisUnit: mate.name,
          atS: sec(p.ms), fromCrisisMs: delta, fromS: sec(from), readToS: sec(readTo),
          presserHp: {}, crisisHp: {}, presserSaves: [], crisisSaves: [],
          crisisDiedBeforeS: sec(mateDeaths.before), readEnd,
        });
        parts.push(
          `${q(owner.name)} pressed ${q(name)} on ${q(owner.name)} at ${rel(p.ms)} (${where}); ` +
            `${q(mate.name)} had died at ${rel(mateDeaths.before)}, before the press: there was no choice between the two at this press`,
        );
        continue;
      }
      if (mateDeaths.atPress !== undefined) {
        // whether the teammate was alive at this press is not shown: neither
        // "no choice" nor a choice to weigh is stated
        evidence.push({
          kind: "saveAllocation", spellId: p.spellId, presser: owner.name, crisisUnit: mate.name,
          atS: sec(p.ms), fromCrisisMs: delta, fromS: sec(from), readToS: sec(readTo),
          presserHp: {}, crisisHp: {}, presserSaves: [], crisisSaves: [],
          crisisDiedAtPressS: sec(mateDeaths.atPress), readEnd,
        });
        parts.push(
          `${q(owner.name)} pressed ${q(name)} on ${q(owner.name)} at ${rel(p.ms)} (${where}); ` +
            `${q(mate.name)} died at ${rel(mateDeaths.atPress)}, the press's own millisecond, and the log does not show which came first: whether there was a choice between the two at this press is not shown`,
        );
        continue;
      }
      // the game took this gated cast on the presser: no Forbearance on them
      const ownSaves = selfSavesAt(owner, combat, pressS, {
        skipSpellId: p.spellId, forbearanceFree: true, press: p,
      });
      const mateSaves = selfSavesAt(mate, combat, pressS, { press: p });
      const mateLock: LockoutAtPress = forbearanceBlocks(owner, p.spellId)
        ? lockoutAtPress(mate, units, "forbearance", p, start)
        : { state: "off" };
      // Presses of the save the game refused after this one, to the reading's
      // end. A refused press has no target in the log: it shows a key
      // pressed, not whom it was meant for.
      const refused = raw?.available
        ? [633, Number(LAY_ON_HANDS_ID)]
            .flatMap((id) => castFailedInWindow(raw, owner.id, sec(p.ms), sec(readTo), id))
            .map((f) => Math.round(start + f.tSeconds * 1000))
            .filter((ms, i, all) => ms > p.ms && ms <= readTo && all.indexOf(ms) === i)
            .sort((x, y) => x - y)
        : [];
      const pair = (r: { pct: number; atMs: number } | null) =>
        r ? { pct: r.pct, atS: sec(r.atMs) } : undefined;
      evidence.push({
        kind: "saveAllocation", spellId: p.spellId, presser: owner.name, crisisUnit: mate.name,
        atS: sec(p.ms), fromCrisisMs: delta, fromS: sec(from), readToS: sec(readTo),
        presserHp: {
          ...(pair(mine.before) ? { before: pair(mine.before)! } : {}),
          ...(atPress !== null ? { atPress } : {}),
          ...(pair(mine.after) ? { after: pair(mine.after)! } : {}),
          ...(ownDeath !== undefined ? { diedS: sec(ownDeath) } : {}),
          ...(ownDeathNotPlaced ? { diedOrderNotRead: true as const } : {}),
        },
        crisisHp: {
          ...(pair(theirs.before) ? { before: pair(theirs.before)! } : {}),
          ...(pair(theirs.after) ? { after: pair(theirs.after)! } : {}),
          ...(mateDeath !== undefined ? { diedS: sec(mateDeath) } : {}),
        },
        presserSaves: ownSaves, crisisSaves: mateSaves,
        ...(mateLock.state === "on" ? { crisisForbearanceUntilS: mateLock.untilS } : {}),
        ...(mateLock.state === "unknown" && mateLock.on ? { crisisForbearanceEndNotRead: true as const } : {}),
        ...(mateLock.state === "unknown" && !mateLock.on ? { crisisForbearanceNotRead: true as const } : {}),
        ...(refused.length ? { refusedAfterS: refused.map(sec) } : {}),
        readEnd,
      });
      parts.push(
        `${q(owner.name)} pressed ${q(name)} on ${q(owner.name)} at ${rel(p.ms)} (${where}), not on ${q(mate.name)}` +
          `; HP up to the press — ${q(owner.name)}: ${mine.up}; ${q(mate.name)}: ${theirs.up}` +
          `; self-saves just before the press, by the cooldown ledger — other than this one, ${q(owner.name)}: ${selfSaveWords(ownSaves)}; ${q(mate.name)}: ${selfSaveWords(mateSaves)}` +
          `; Forbearance on ${q(mate.name)} just before the press: ` +
          (mateLock.state === "on"
            ? `until ${seconds(mateLock.untilS)} — ${q(name)} could not be cast on ${q(mate.name)}`
            : mateLock.state === "unknown"
              ? mateLock.on
                ? `${FORBEARANCE_END_NOT_READ} — ${q(name)} could not be cast on ${q(mate.name)}`
                : FORBEARANCE_NOT_READ
              : "none read") +
          (refused.length
            ? `; presses of ${q(name)} the game refused after it: ${refused.map((ms) => `at ${rel(ms)} (${Math.round(ms - p.ms)} ms after)`).join(", ")} — the log names no target for a refused press`
            : "") +
          `; after the press, not known at the press — ${q(owner.name)}: ${mine.later}` +
          (ownDeath !== undefined ? `, died at ${rel(ownDeath)}${ownDeathNotPlaced ? DEATH_ORDER_NOT_READ : ""}` : "") +
          `; ${q(mate.name)}: ${theirs.later}` +
          (mateDeath !== undefined ? `, died at ${rel(mateDeath)}` : "") +
          ` (read to ${SAVE_ALLOCATION_READ_END[readEnd]})`,
      );
    }
    if (parts.length)
      out.push({ eventId: event.id, evidence, note: SAVE_ALLOCATION + parts.join(" | ") });
  }
  return out;
}

const N = String.raw`([\d.]+)s`;
const NM = String.raw`\uE000(\d+)`;
const UP = String.raw`(?:lowest from ${N} to the press (\d+)% at ${N}|no reading from ${N} to the press)`;
const esc = (words: string) => words.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const LATER = String.raw`(?:lowest from the press to ${N} (\d+)% at ${N}|no reading from the press to ${N})(?:, died at ${N}(${esc(DEATH_ORDER_NOT_READ)})?)?`;
const STATE = [...STATE_OF_WORDS.keys()].join("|");
const SAVE = String.raw`\uE000\d+ (?:${STATE}) \((?:last pressed [\d.]+s|no earlier press logged)\)`;
const SAVES = String.raw`(the cooldown ledger lists none|${SAVE}(?:, ${SAVE})*)`;
const HEAD = String.raw`^${NM} pressed ${NM} on ${NM} at ${N} \((?:at facts\.t|${N} (after|before) facts\.t)\)`;
const SAVE_ALLOCATION_PART = new RegExp(
  HEAD +
    String.raw`, not on ${NM}` +
    String.raw`; HP up to the press — ${NM}: ${UP}, (?:(\d+)% at the press|no reading at the press); ${NM}: ${UP}` +
    String.raw`; self-saves just before the press, by the cooldown ledger — other than this one, ${NM}: ${SAVES}; ${NM}: ${SAVES}` +
    String.raw`; Forbearance on ${NM} just before the press: (?:(none read|${FORBEARANCE_NOT_READ})|(?:until ${N}|(${FORBEARANCE_END_NOT_READ})) — ${NM} could not be cast on ${NM})` +
    String.raw`(?:; presses of ${NM} the game refused after it: ((?:at [\d.]+s \(\d+ ms after\)(?:, )?)+) — the log names no target for a refused press)?` +
    String.raw`; after the press, not known at the press — ${NM}: ${LATER}; ${NM}: ${LATER} \(read to (.+)\)$`,
);
const SAVE_ALLOCATION_DEAD_PART = new RegExp(
  HEAD +
    String.raw`; ${NM} had died at ${N}, before the press: there was no choice between the two at this press$`,
);

const SAVE_ALLOCATION_AT_PRESS_PART = new RegExp(
  HEAD +
    String.raw`; ${NM} died at ${N}, the press's own millisecond, and the log does not show which came first: whether there was a choice between the two at this press is not shown$`,
);

export interface SaveAllocationPart {
  presser: string; crisisUnit: string; spell: string; pressS: number;
  /** press − facts.t, seconds */
  fromCrisisS: number;
  /** the crisis unit was dead before the press: the part states only that */
  crisisDiedBeforeS?: number;
  /** the crisis unit died in the press's own millisecond, the order not
   * shown: the part states only that */
  crisisDiedAtPressS?: number;
  fromS?: number; readToS?: number;
  presserBefore?: { pct: number; atS: number }; presserAtPress?: number;
  crisisBefore?: { pct: number; atS: number };
  presserAfter?: { pct: number; atS: number }; crisisAfter?: { pct: number; atS: number };
  presserDiedS?: number; crisisDiedS?: number;
  /** the presser's death is of the press's own millisecond, the order not shown */
  presserDeathOrderNotRead?: true;
  presserSaves: SelfSaveReading[]; crisisSaves: SelfSaveReading[];
  forbearanceUntilS?: number;
  /** the teammate's Forbearance rows do not show whether it was on */
  forbearanceNotRead?: true;
  /** …or show it on, with no one end */
  forbearanceEndNotRead?: true;
  /** each refused press after this one: its instant and the printed ms after */
  refused: { atS: number; afterMs: number }[];
  readEnd?: string;
}
/** A save-allocation note read back, one entry a press; `undefined` for a
 * note of another family, `null` entries for a part the grammar does not
 * read — one that names a third unit or another spell in a place the
 * presser, the crisis unit or the pressed save belongs is one. Names are
 * quoted in the note and taken out before the structure is read. The gate
 * (`checkSaveAllocationNote`) re-parses with this: one owner. */
export function parseSaveAllocationNote(note: string): (SaveAllocationPart | null)[] | undefined {
  if (!note.startsWith(SAVE_ALLOCATION)) return undefined;
  const names: string[] = [];
  const bare = note
    .slice(SAVE_ALLOCATION.length)
    .replace(/`((?:[^`]|``)*)`/g, (_, name: string) => `\uE000${names.push(name.replace(/``/g, "`")) - 1}`);
  const saves = (list: string): SelfSaveReading[] =>
    list === "the cooldown ledger lists none"
      ? []
      : [...list.matchAll(new RegExp(String.raw`\uE000(\d+) (${STATE}) \((?:last pressed ([\d.]+)s|no earlier press logged)\)`, "g"))].map((m) => ({
          spell: names[Number(m[1])]!,
          state: STATE_OF_WORDS.get(m[2]!)!,
          ...(m[3] !== undefined ? { lastPressS: Number(m[3]) } : {}),
        }));
  return bare.split(" | ").map((part) => {
    const dead = SAVE_ALLOCATION_DEAD_PART.exec(part);
    const atPressDeath = dead ? null : SAVE_ALLOCATION_AT_PRESS_PART.exec(part);
    const m = dead ?? atPressDeath ?? SAVE_ALLOCATION_PART.exec(part);
    if (!m) return null;
    const g = m.slice(1);
    let i = 0;
    const take = () => g[i++];
    const num = (v: string | undefined) => (v === undefined ? undefined : Number(v));
    const nm = () => names[Number(take())]!;
    const low = () => {
      const [a, pct, at, b] = [take(), take(), take(), take()];
      return { fromS: num(a ?? b)!, ...(pct !== undefined ? { low: { pct: Number(pct), atS: Number(at) } } : {}) };
    };
    const later = () => {
      const [a, pct, at, b, died, notPlaced] = [take(), take(), take(), take(), take(), take()];
      return {
        toS: num(a ?? b)!,
        ...(pct !== undefined ? { low: { pct: Number(pct), atS: Number(at) } } : {}),
        ...(died !== undefined ? { diedS: Number(died) } : {}),
        ...(notPlaced !== undefined ? { notPlaced: true as const } : {}),
      };
    };
    const presser = nm(), spell = nm(), target = nm();
    const pressS = Number(take());
    const [off, dir] = [take(), take()];
    const fromCrisisS = off === undefined ? 0 : (dir === "after" ? 1 : -1) * Number(off);
    const crisisUnit = nm();
    if (target !== presser || crisisUnit === presser) return null;
    if (dead)
      return {
        presser, crisisUnit, spell, pressS, fromCrisisS,
        crisisDiedBeforeS: Number(take()),
        presserSaves: [], crisisSaves: [], refused: [],
      };
    if (atPressDeath)
      return {
        presser, crisisUnit, spell, pressS, fromCrisisS,
        crisisDiedAtPressS: Number(take()),
        presserSaves: [], crisisSaves: [], refused: [],
      };
    const p1 = nm(), up1 = low(), atPress = num(take());
    const p2 = nm(), up2 = low();
    const s1 = nm(), list1 = take()!, s2 = nm(), list2 = take()!, f1 = nm();
    const fWords = take();
    const until = num(take());
    const endNotRead = take();
    const [fSpell, fUnit] = [take(), take()];
    const rSpell = take(), rList = take();
    const a1 = nm(), l1 = later(), a2 = nm(), l2 = later();
    const readEnd = take()!;
    const same = (list: (string | undefined)[], want: string) => list.every((x) => x === undefined || x === want);
    const named = (v: string | undefined) => (v === undefined ? undefined : names[Number(v)]);
    if (
      !same([p1, s1, a1], presser) ||
      !same([p2, s2, f1, a2, named(fUnit)], crisisUnit) ||
      !same([named(fSpell), named(rSpell)], spell) ||
      up1.fromS !== up2.fromS ||
      l1.toS !== l2.toS ||
      // a crisis unit's death of the press's millisecond has its own part
      l2.notPlaced
    )
      return null;
    return {
      presser, crisisUnit, spell, pressS, fromCrisisS,
      fromS: up1.fromS, readToS: l1.toS,
      ...(up1.low ? { presserBefore: up1.low } : {}),
      ...(atPress !== undefined ? { presserAtPress: atPress } : {}),
      ...(up2.low ? { crisisBefore: up2.low } : {}),
      ...(l1.low ? { presserAfter: l1.low } : {}),
      ...(l2.low ? { crisisAfter: l2.low } : {}),
      ...(l1.diedS !== undefined ? { presserDiedS: l1.diedS } : {}),
      ...(l2.diedS !== undefined ? { crisisDiedS: l2.diedS } : {}),
      ...(l1.notPlaced ? { presserDeathOrderNotRead: true as const } : {}),
      presserSaves: saves(list1), crisisSaves: saves(list2),
      ...(until !== undefined ? { forbearanceUntilS: until } : {}),
      ...(fWords === FORBEARANCE_NOT_READ ? { forbearanceNotRead: true as const } : {}),
      ...(endNotRead !== undefined ? { forbearanceEndNotRead: true as const } : {}),
      refused: [...(rList ?? "").matchAll(/at ([\d.]+)s \((\d+) ms after\)/g)].map((r) => ({
        atS: Number(r[1]), afterMs: Number(r[2]),
      })),
      readEnd,
    };
  });
}
