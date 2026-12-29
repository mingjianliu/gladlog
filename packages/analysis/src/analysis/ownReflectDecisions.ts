import {
  type AtomicArenaCombat,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";

import { getEnglishSpellName } from "../data/spellEffectData";
import { isCountedReflectRow } from "../utils/castMissRows";
import { hpAtPress, hpTroughInWindow } from "../utils/cooldowns";
import { foldSamePressRows } from "../utils/pressRow";
import { roundEndMs } from "../utils/roundEnd";
import { REFLECT_ANSWER_IDS } from "./burstWindowDecisionPoints";
import { CD_HOARD_RESPONSE_S } from "./candidates/cooldownTiming";
import { ownPressRows } from "./controlDecisions";
import { RESPONSE_PRE_MS } from "./crisisDecisionPoints";
import type { DecisionEvidence, DecisionObservation } from "./decisionEvidence";
import type { CandidateEvent } from "./types";

export const OWN_REFLECT = "Own reflect — ";
/** How near its press a reflect aura's logged start has to be to be that
 * press's (the cast row and its APPLIED share a batch). */
export const REFLECT_AURA_PAIR_MS = 300;
/** What the "read to" clause of an own-reflect note says, by what cut it. */
export const OWN_REFLECT_READ_END = {
  window: "this response window's end",
  reflectEnd: "the end of the reflect's own aura",
  death: "'s death",
  roundEnd: "the round's end",
} as const;

/** An interval's seconds back in milliseconds are the row's own millisecond
 * to within float error. */
const SAME_MS = 0.5;

const seconds = (s: number) => s.toFixed(3).replace(/\.?0+$/, "") + "s";
/** A name inside the note: quoted (a backtick of its own doubled), so the
 * reader (`parseOwnReflectNote`) never takes a spell's or a unit's own words
 * for the note's structure and reads the name back unchanged. */
const q = (name: string) => "`" + name.replace(/`/g, "``") + "`";

type Row = { ms: number; line?: number; spell: string; caster: string; src: string };

/** One spell from one caster turned back twice is one entry with both
 * instants; two casters the roster cannot name stay two entries. */
function rowList(rows: readonly Row[], rel: (ms: number) => string): string {
  const groups = new Map<string, { spell: string; caster: string; ms: number[] }>();
  for (const r of rows) {
    const key = `${r.spell}\u0000${r.src}`;
    const g = groups.get(key) ?? { spell: r.spell, caster: r.caster, ms: [] };
    g.ms.push(r.ms);
    groups.set(key, g);
  }
  return [...groups.values()]
    .map(
      (g) =>
        `${q(g.spell)} from ${q(g.caster)} at ${g.ms.map(rel).join(", ")}` +
        (g.ms.length > 1 ? ` (${g.ms.length} rows)` : ""),
    )
    .join(", ");
}

/** The words for a press whose aura had REFLECT rows logged under it, none
 * of them this press's alone (two presses could each claim them): not "none
 * logged" — the rows are listed just after, as not attributed (codex review
 * of d167649bd, P2). */
const NONE_ALONE = "none attributed to this press alone";
/** The reflects the note covers, by the names it prints them under — the
 * gate (`checkOwnReflectNote`) holds a named next press to them. */
export const ownReflectSpellNames = (): string[] =>
  [...REFLECT_ANSWER_IDS].map((id) => getEnglishSpellName(id));

/**
 * User ruling 2026-12-27 (advice repair 01b, option C: "keep the candidate,
 * add the reflect facts and the HP after, let the reader judge"): beside the
 * owner's OWN cd-hoarded candidate (`facts.own = "yes"`), what the log shows
 * of the owner's reflect presses (`REFLECT_ANSWER_IDS`) inside its response
 * window [t − `RESPONSE_PRE_MS`, t + `CD_HOARD_RESPONSE_S`], cut at the
 * round's end and the owner's death at their own instants (not the rounded
 * `facts.windowS`):
 *  - where each press sits against facts.t, and the press's own aura as the
 *    log has it (applied by the owner within `REFLECT_AURA_PAIR_MS` of the
 *    press, its end seen);
 *  - the counted REFLECT rows on the owner while that aura was up — the only
 *    rows the note gives to the press. Rows after the aura ended, or every
 *    row when the aura is not read, are listed as logged and not attributed.
 *    None logged is said: a press alone is no success;
 *  - the owner's HP before, at and after the press, each at its own instant
 *    (`hpTroughInWindow` over the span, `hpAtPress`). The press's own
 *    millisecond is divided by log order at the cast row, so a low logged
 *    before the press is printed as before it.
 * The reading ends at the later of the window's end and the aura's logged
 * end, cut at the round's end and the owner's death, and the note says
 * which. Observations only: the candidate, `spent` and every threshold are
 * as they were, and nothing here says what the reflect or anything else did
 * for the HP.
 */
export function ownReflectDecisions(
  combat: AtomicArenaCombat,
  owner: ICombatUnit,
  events: readonly CandidateEvent[],
): DecisionObservation[] {
  const start = combat.startTime;
  const end = roundEndMs(combat);
  const death = owner.deathRecords?.[0]?.timestamp ?? Infinity;
  const units = Object.values(combat.units ?? {});
  const sec = (ms: number) => Math.round(ms - start) / 1000;
  const rel = (ms: number) => seconds(sec(ms));
  const presses = foldSamePressRows(
    ownPressRows(owner).filter((r) => REFLECT_ANSWER_IDS.has(r.spellId ?? "")),
  )
    .map((r) => ({
      ms: r.logLine.timestamp,
      line: (r.logLine as { lineIndex?: number }).lineIndex,
      spellId: r.spellId!,
    }))
    .sort((a, b) => a.ms - b.ms);
  if (!presses.length) return [];
  const rows: Row[] = (owner.missesIn ?? [])
    .filter(
      (m) =>
        isCountedReflectRow(m) &&
        (m.destUnitId === undefined || m.destUnitId === owner.id),
    )
    .map((m) => ({
      ms: m.logLine?.timestamp ?? m.timestamp,
      line: (m.logLine as { lineIndex?: number } | undefined)?.lineIndex,
      spell: getEnglishSpellName(m.spellId!, m.spellName ?? undefined),
      src: m.srcUnitId ?? "",
      caster: units.find((u) => u.id === m.srcUnitId)?.name ?? "unknown",
    }))
    .sort((a, b) => a.ms - b.ms || (a.line ?? 0) - (b.line ?? 0));
  /** logged after the press's cast row: a later millisecond, or the same one
   * on a later line — with no line order to go by, not after */
  const afterPress = (
    p: { ms: number; line?: number },
    r: { ms: number; line?: number },
  ) =>
    r.ms > p.ms ||
    (r.ms === p.ms &&
      r.line !== undefined &&
      p.line !== undefined &&
      r.line > p.line);
  // The owner's own aura rows of a reflect, as logged. The note reads the
  // rows themselves, not the shared interval builder: an interval backdates a
  // re-stated application to its cast (`restatedPressS`) and joins a life
  // re-applied in its closing millisecond, and either would hand one life's
  // rows to another press.
  // An application is the owner's own. A REMOVED row of the same aura on the
  // owner closes it when it names the owner; one that names no usable source
  // (a removal's source is often missing or inconsistent — the shared builder
  // closes on any source too) closes it only where no other unit's aura of
  // that name was put on the owner by then (`closingOf`).
  const auraRows = (ev: LogEvent) =>
    (owner.auraEvents ?? [])
      .filter(
        (e) =>
          REFLECT_ANSWER_IDS.has(e.spellId ?? "") &&
          e.destUnitId === owner.id &&
          e.logLine.event === ev,
      )
      .map((e) => ({
        spellId: e.spellId!,
        ms: e.logLine.timestamp,
        line: (e.logLine as { lineIndex?: number }).lineIndex,
        src: e.srcUnitId,
      }))
      .sort((x, y) => x.ms - y.ms || (x.line ?? 0) - (y.line ?? 0));
  /** a source id that names a unit: present, and not the log's all-zero id */
  const named = (src: string | undefined): src is string =>
    !!src && src !== "0000000000000000";
  const appliedAll = auraRows(LogEvent.SPELL_AURA_APPLIED);
  const applied = appliedAll.filter((e) => e.src === owner.id);
  const appliedByOthers = appliedAll.filter((e) => e.src !== owner.id);
  // Removals of one millisecond the log does not order (a line missing) are
  // taken in a fixed order — the owner's own, then one that names another
  // unit, then one that names none — so the answer does not hang on the
  // order the rows arrive in.
  const rank = (src: string | undefined) => (src === owner.id ? 0 : named(src) ? 1 : 2);
  const removedRaw = auraRows(LogEvent.SPELL_AURA_REMOVED);
  const unordered = new Set(removedRaw.filter((r) => r.line === undefined).map((r) => r.ms));
  const removed = [...removedRaw].sort(
    (x, y) =>
      x.ms - y.ms ||
      (unordered.has(x.ms) ? rank(x.src) - rank(y.src) : 0) ||
      (x.line ?? 0) - (y.line ?? 0),
  );
  type AuraRow = (typeof applied)[number];
  /** `b` is logged after `a`: a later millisecond, or the same one on a later line */
  const rowAfter = (a: AuraRow, b: AuraRow) =>
    b.ms > a.ms ||
    (b.ms === a.ms && a.line !== undefined && b.line !== undefined && b.line > a.line);
  /** `b` is not shown to be before `a`: after it, or in its millisecond with no line order to go by */
  const notBefore = (a: AuraRow, b: AuraRow) => b !== a && !rowAfter(b, a);
  // One logged application belongs to one press: an application two presses
  // both sit within `REFLECT_AURA_PAIR_MS` of is given to neither. Its end is
  // the first REMOVED row of the same aura not shown to be before it, and is
  // read only when the log orders the rows: a removal in the application's
  // own millisecond with no line order, or another application not shown to
  // be after that removal, leaves the end unread (never the next removal).
  // A life whose REMOVED row is logged before the press's cast row was over
  // when the key went down.
  type Paired = { fromMs: number; line?: number; end?: AuraRow };
  const auraOf = new Map<(typeof presses)[number], Paired>();
  /** The REMOVED row that closes the owner's application `row`: the first
   * one not shown to be before it that is the owner's own aura's. While
   * another unit's aura of the same name is on the owner (applied, not shown
   * to be after the removal, and not already taken off by a removal of its
   * own), a removal that names that unit is its aura's and is passed over —
   * one application answers for one removal — and one that does not leaves
   * the end unread: it ends one of the two, and the log does not say which
   * (codex review of d167649bd, P1: a teammate's Spell Reflection removed at
   * 66.5 s closed the owner's own and credited a row to it; review of
   * 2c1cdd313: two removals passed over on one application, and an
   * application naming no unit matched to a removal naming none). */
  const closingOf = (row: AuraRow): AuraRow | undefined => {
    const spent = new Set<AuraRow>();
    // a removal that has taken an application off takes no second one
    const used = new Set<AuraRow>();
    for (const r of removed) {
      if (r.spellId !== row.spellId || used.has(r)) continue;
      const counts = notBefore(row, r);
      if (counts && r.src === owner.id) return r;
      const up = appliedByOthers.filter(
        (x) => x.spellId === row.spellId && !spent.has(x) && !rowAfter(r, x),
      );
      const its = named(r.src) ? up.find((x) => x.src === r.src) : undefined;
      if (its) {
        spent.add(its);
        used.add(r);
        continue;
      }
      if (!counts) continue;
      // Removals of this same millisecond the log does not order against
      // this one that name a unit with an application still up are that
      // unit's, whichever of the rows comes first in the array (review of
      // a91bc3b01): they take their applications before this one is read.
      if (unordered.has(r.ms))
        for (const r2 of removed) {
          if (r2 === r || used.has(r2) || r2.ms !== r.ms || r2.spellId !== row.spellId || !named(r2.src) || r2.src === owner.id) continue;
          const match = up.find((x) => !spent.has(x) && x.src === r2.src);
          if (match) {
            spent.add(match);
            used.add(r2);
          }
        }
      return up.some((x) => !spent.has(x)) ? undefined : r;
    }
    return undefined;
  };
  for (const row of applied) {
    const closing = closingOf(row);
    const again = applied.find((x) => x.spellId === row.spellId && notBefore(row, x));
    const end =
      closing && rowAfter(row, closing) && !(again && !rowAfter(closing, again))
        ? closing
        : undefined;
    const near = presses.filter(
      (p) =>
        p.spellId === row.spellId &&
        Math.abs(row.ms - p.ms) <= REFLECT_AURA_PAIR_MS &&
        // a life already closed when the press was logged is not the press's
        !(closing && !afterPress(p, closing)),
    );
    if (near.length !== 1) continue;
    const held = auraOf.get(near[0]!);
    const gap = (ms: number) => Math.abs(ms - near[0]!.ms);
    if (held && gap(row.ms) >= gap(held.fromMs)) continue;
    auraOf.set(near[0]!, { fromMs: row.ms, line: row.line, ...(end ? { end } : {}) });
  }
  // Every press's REFLECT rows are worked out first, for all presses at
  // once, and only then told apart: a row two presses could both claim (cast
  // rows the log does not order) is credited to neither, whichever press is
  // looked at first. One logged row is one event — rows are never merged by
  // their time — and a row left uncredited stays listed with each press as
  // not attributed.
  const roundEnd = Math.min(end, death);
  /** the owner's next reflect press takes the rows from its own row on */
  const nextOf = (p: (typeof presses)[number]) => presses.find((x) => afterPress(p, x));
  /** inside the press's own aura: after its APPLIED row and before its
   * closing row, each boundary millisecond by log order */
  const underAura = (p: (typeof presses)[number], r: Row) => {
    const paired = auraOf.get(p);
    const closing = paired?.end;
    if (!paired || !closing) return false;
    return (
      (r.ms > paired.fromMs + SAME_MS ||
        (Math.abs(r.ms - paired.fromMs) <= SAME_MS &&
          paired.line !== undefined &&
          r.line !== undefined &&
          r.line > paired.line)) &&
      (r.ms < closing.ms ||
        (r.ms === closing.ms &&
          closing.line !== undefined &&
          r.line !== undefined &&
          r.line < closing.line))
    );
  };
  const claims = new Map<Row, number>();
  for (const p of presses) {
    const next = nextOf(p);
    for (const r of rows)
      if (
        afterPress(p, r) &&
        r.ms <= roundEnd &&
        !(next && !afterPress(r, next)) &&
        underAura(p, r)
      )
        claims.set(r, (claims.get(r) ?? 0) + 1);
  }
  const out: DecisionObservation[] = [];
  for (const event of events) {
    if (
      event.type !== "cd-hoarded" ||
      event.facts.own !== "yes" ||
      event.facts.crisisUnit !== owner.name
    )
      continue;
    const anchor = start + Math.round(event.t * 1000);
    const from = Math.max(start, anchor - RESPONSE_PRE_MS);
    const windowEnd = anchor + CD_HOARD_RESPONSE_S * 1000;
    const inWindow = presses.filter(
      (p) => p.ms >= from && p.ms <= Math.min(windowEnd, end, death),
    );
    const parts: string[] = [];
    const evidence: DecisionEvidence[] = [];
    for (const p of inWindow) {
      const name = getEnglishSpellName(p.spellId);
      const paired = auraOf.get(p);
      const auraFrom = paired?.fromMs;
      // no REMOVED row of its own: the end was not seen
      const auraEnd = paired?.end?.ms;
      const wanted = Math.max(windowEnd, auraEnd ?? -Infinity);
      const readTo = Math.min(wanted, end, death);
      const readEnd: keyof typeof OWN_REFLECT_READ_END =
        readTo === death && death <= wanted
          ? "death"
          : readTo === end && end < wanted
            ? "roundEnd"
            : (auraEnd ?? -Infinity) > windowEnd
              ? "reflectEnd"
              : "window";
      // the owner's next reflect press, inside this window or not, takes the
      // rows from its own row on (a refresh keeps one aura across both)
      const next = nextOf(p);
      const mine = rows.filter(
        (r) => afterPress(p, r) && r.ms <= readTo && !(next && !afterPress(r, next)),
      );
      const rowsTo = next ? Math.min(readTo, next.ms) : readTo;
      // the next press cut the reading short of the aura's own end: the
      // sentence about the aura's rows says so
      const cutByNext =
        next !== undefined &&
        auraEnd !== undefined &&
        next.ms <= Math.min(auraEnd, readTo);
      const credited = (r: Row) => underAura(p, r) && claims.get(r) === 1;
      const up = mine.filter(credited);
      const other = mine.filter((r) => !credited(r));
      const delta = Math.round(p.ms - anchor);
      const where =
        delta === 0
          ? "at facts.t"
          : `${seconds(Math.abs(delta) / 1000)} ${delta > 0 ? "after" : "before"} facts.t`;
      const before = hpTroughInWindow(
        owner,
        start,
        Math.floor(sec(from)),
        Math.floor(sec(p.ms)),
        undefined,
        { fromMs: from, toMs: p.ms, beforeLine: p.line ?? -Infinity },
      );
      const atPress = hpAtPress(owner, p.ms, {
        spellId: p.spellId,
        srcUnitId: owner.id,
      });
      const after = hpTroughInWindow(
        owner,
        start,
        Math.floor(sec(p.ms)),
        Math.floor(sec(readTo)),
        undefined,
        { fromMs: p.ms, toMs: readTo, afterLine: p.line ?? Infinity },
      );
      const endWords =
        readEnd === "death"
          ? `${q(owner.name)}${OWN_REFLECT_READ_END.death}`
          : OWN_REFLECT_READ_END[readEnd];
      const bare = (r: Row) => ({ spell: r.spell, caster: r.caster, atS: sec(r.ms) });
      evidence.push({
        kind: "ownReflect", spellId: p.spellId, unit: owner.name, atS: sec(p.ms), fromCrisisMs: delta,
        ...(auraEnd !== undefined ? { aura: { fromS: sec(auraFrom!), toS: sec(auraEnd) } } : {}),
        rows: up.map(bare), otherRows: other.map(bare),
        ...(before ? { before: { pct: before.pct, atS: sec(before.atMs) } } : {}),
        ...(atPress !== null ? { atPress } : {}),
        ...(after ? { after: { pct: after.pct, atS: sec(after.atMs) } } : {}),
        fromS: sec(from), readToS: sec(readTo), readEnd,
      });
      parts.push(
        `${q(owner.name)} pressed ${q(name)} at ${rel(p.ms)} (${where}); ` +
          (auraEnd !== undefined
            ? `its aura on ${q(owner.name)} is logged from ${rel(auraFrom!)} to ${rel(auraEnd)}; ` +
              `REFLECT rows on ${q(owner.name)} while that aura was up${cutByNext ? `, before the next press of ${q(getEnglishSpellName(next!.spellId))} at ${rel(next!.ms)}` : ""}: ${up.length ? rowList(up, rel) : other.some((r) => underAura(p, r)) ? NONE_ALONE : "none logged"}`
            : "its aura is not read in the log") +
          (auraEnd === undefined || other.length || auraEnd < rowsTo
            ? `; other REFLECT rows on ${q(owner.name)} from the press to ${rel(rowsTo)}, not attributed to this press: ${other.length ? rowList(other, rel) : "none logged"}`
            : "") +
          `; HP of ${q(owner.name)}: ` +
          (before
            ? `lowest from ${rel(from)} to the press ${before.pct}% at ${rel(before.atMs)}`
            : `no reading from ${rel(from)} to the press`) +
          "; " +
          (atPress !== null ? `${atPress}% at the press` : "no reading at the press") +
          "; " +
          (after
            ? `lowest from the press to ${rel(readTo)} ${after.pct}% at ${rel(after.atMs)}`
            : `no reading from the press to ${rel(readTo)}`) +
          ` (read to ${endWords})`,
      );
    }
    if (parts.length)
      out.push({ eventId: event.id, evidence, note: OWN_REFLECT + parts.join(" | ") });
  }
  return out;
}

const N = String.raw`([\d.]+)s`;
const NAME = String.raw`\uE000(\d+)`;
const ROWS = String.raw`(none logged|\uE000\d+ from \uE000\d+ at .+?)`;
/** the rows given to the press: its list, or — only here — `NONE_ALONE` */
const OWN_ROWS = ROWS.replace("(none logged|", `(none logged|${NONE_ALONE}|`);
const OWN_REFLECT_PART = new RegExp(
  String.raw`^${NAME} pressed ${NAME} at ${N} \((?:at facts\.t|${N} (after|before) facts\.t)\); ` +
    String.raw`(?:its aura on ${NAME} is logged from ${N} to ${N}; REFLECT rows on ${NAME} while that aura was up(?:, before the next press of ${NAME} at ${N})?: ${OWN_ROWS}|its aura is not read in the log)` +
    String.raw`(?:; other REFLECT rows on ${NAME} from the press to ${N}, not attributed to this press: ${ROWS})?` +
    String.raw`; HP of ${NAME}: (?:lowest from ${N} to the press (\d+)% at ${N}|no reading from ${N} to the press); ` +
    String.raw`(?:(\d+)% at the press|no reading at the press); ` +
    String.raw`(?:lowest from the press to ${N} (\d+)% at ${N}|no reading from the press to ${N}) \(read to (?:${NAME}('s death)|(.+))\)$`,
);
const ROW_ENTRY = /\uE000\d+ from \uE000\d+ at ((?:[\d.]+s(?:, (?=[\d.]+s))?)+)(?: \((\d+) rows\))?(?:, |$)/y;

export interface OwnReflectPart {
  unit: string; spell: string; pressS: number;
  /** press − facts.t, seconds */
  fromCrisisS: number;
  aura?: { fromS: number; toS: number };
  /** the instants of the rows given to the press (while its aura was up) */
  rowTimesS: number[];
  /** the note says rows were logged under the aura, none this press's alone */
  rowsNotAlone?: true;
  /** the presser's next press of a reflect, when it cut the rows short, and
   * the name the note gives it */
  nextPressS?: number;
  nextPressSpell?: string;
  /** the rows listed as not attributed, and where their reading ended */
  other?: { toS: number; timesS: number[] };
  fromS: number; readToS: number;
  before?: { pct: number; atS: number }; atPress?: number; after?: { pct: number; atS: number };
  readEnd: string;
}
/** An own-reflect note read back, one entry a press; `undefined` for a note
 * of another family, `null` entries for a part the grammar does not read —
 * a part that names two different units, or whose "(N rows)" is not the
 * number of instants listed, is one. Names are quoted in the note and taken
 * out before the structure is read, so no spell's or unit's words are read
 * as a field or an instant. The gate (`checkOwnReflectNote`) re-parses with
 * this: one owner. */
export function parseOwnReflectNote(note: string): (OwnReflectPart | null)[] | undefined {
  if (!note.startsWith(OWN_REFLECT)) return undefined;
  const names: string[] = [];
  const bare = note
    .slice(OWN_REFLECT.length)
    .replace(/`((?:[^`]|``)*)`/g, (_, name: string) => `\uE000${names.push(name.replace(/``/g, "`")) - 1}`);
  /** the instants of a row list, or null when an entry does not read */
  const times = (list: string | undefined): number[] | null => {
    if (!list || list === "none logged" || list === NONE_ALONE) return [];
    const all: number[] = [];
    ROW_ENTRY.lastIndex = 0;
    while (ROW_ENTRY.lastIndex < list.length) {
      const m = ROW_ENTRY.exec(list);
      if (!m) return null;
      const own = m[1]!.split(", ").map((x) => Number(x.slice(0, -1)));
      if ((m[2] === undefined ? 1 : Number(m[2])) !== own.length) return null;
      all.push(...own);
    }
    return all;
  };
  return bare.split(" | ").map((part) => {
    const m = OWN_REFLECT_PART.exec(part);
    if (!m) return null;
    const n = (v: string | undefined) => Number(v);
    // every unit the part names is the presser
    const unitRefs = [m[6], m[9], m[13], m[16], m[26]].filter((x) => x !== undefined);
    if (unitRefs.some((x) => names[n(x)] !== names[n(m[1])])) return null;
    const up = times(m[12]);
    const other = times(m[15]);
    if (!up || !other) return null;
    return {
      unit: names[n(m[1])]!, spell: names[n(m[2])]!, pressS: n(m[3]),
      fromCrisisS: m[4] === undefined ? 0 : (m[5] === "after" ? 1 : -1) * n(m[4]),
      ...(m[7] !== undefined ? { aura: { fromS: n(m[7]), toS: n(m[8]) } } : {}),
      rowTimesS: up,
      ...(m[12] === NONE_ALONE ? { rowsNotAlone: true as const } : {}),
      ...(m[11] !== undefined ? { nextPressS: n(m[11]), nextPressSpell: names[n(m[10])]! } : {}),
      ...(m[14] !== undefined ? { other: { toS: n(m[14]), timesS: other } } : {}),
      fromS: n(m[17] ?? m[20]), readToS: n(m[22] ?? m[25]),
      ...(m[18] !== undefined ? { before: { pct: n(m[18]), atS: n(m[19]) } } : {}),
      ...(m[21] !== undefined ? { atPress: n(m[21]) } : {}),
      ...(m[23] !== undefined ? { after: { pct: n(m[23]), atS: n(m[24]) } } : {}),
      readEnd: m[27] !== undefined ? `${names[n(m[26])]}${m[27]}` : m[28]!,
    };
  });
}
