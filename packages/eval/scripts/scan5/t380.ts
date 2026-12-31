/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units, auraEvents) */
/**
 * scan5/t380.ts — ticket T380 (codex 85-tk-L1-T325-4 #4): which damage
 * schools a KILL ATTEMPTS immunity covers. No gate read it: a line's
 * `forced a full immunity` resting on a Blessing of Protection, Blessing of
 * Spellwarding or Cloak of Shadows was accepted by id and time, whatever was
 * aimed at the target (605 493 lines / 175 facts, 1215 474 / 158 at
 * 806d1e28e).
 *
 *  - `killAttemptImmunityCoverage`: a FAILED line of an attempt the
 *    producer's own bounds place (`extractKillAttempts` over the capture's
 *    `splitTeams` sides, the unique attempt of the printed bracket on that
 *    target — its `targetUnitId`, its [from, `killCreditEndMs`]) reads
 *    `forced a full immunity` exactly when the attempt's own attribution
 *    says so (`attributeFailure`'s `immunityBaited` — the producer's
 *    selection, never re-derived: codex 85-tk-L1-T380-1 #2). A line that
 *    disagrees is named by what the window holds, read through the
 *    producer's predicates: its immunities (`saveAuraIntervals` with the
 *    enemies as the team, a logged application, `isImmunitySaveAura`,
 *    `killAttemptImmunityInWindow`), whether each covers the attempt's
 *    damage (`killAttemptImmunityUpTimeReadingOf`, A30 as R133 reads it:
 *    over the immunity's own up-time inside the attempt, its schools at least
 *    `SCHOOL_SAVE_MIN_SHARE` of the damage aimed at the target, landed and
 *    absorbed, an attack it refused no cover of its own, R162; with nothing
 *    landed it covers only when it refused an attack there, R165) and
 *    whether it held (a stealth-kind one a hit, `stealthEndedByHitInRound`,
 *    or its holder's own action, `stealthOwnActionEndS`, ended inside the
 *    round did not). Kinds:
 *     - `forced, no immunity in the window` / `forced, uncovered` (every
 *       immunity there is a school-limited one that does not cover) /
 *       `forced, none held` (every one that covers broke) / `forced, not
 *       baited` (one held, the attribution still has none): the line reads
 *       forced, the attribution does not;
 *     - `held, not forced`: the attribution forced an immunity, the line
 *       does not read so;
 *     - `forced, names not the held immunities` (R162): both read forced,
 *       and the immunities the clause names are not the ones that cover
 *       and held.
 *  - `killAttemptCloakLanded` (FIX-CLOAK-SHARE review, 2026-12-30): the check
 *    above asks the producer's own reading, so a hole in it passes. This one
 *    adds up, from the target's hit rows alone, the magic that landed through
 *    a Cloak of Shadows a second or more after its real press
 *    (`cloakLandedHits`) and holds it against what the reading took out of the
 *    covered part (`landedThrough`). The press (`cloakPressMs`) and the
 *    share's edges (`killAttemptImmunityRowBounds`) are the producer's; whose
 *    an absorb row is, and the sum, are read here on their own. Kinds in
 *    `cloakLandedProblems`.
 *  - `killAttemptImmunityEmptyShare` (R165, measured only): the attempts
 *    with an immunity nothing landed under, split by whether it refused an
 *    attack there (`refused ≥ 1 (covers)` / `none refused (no cover)`).
 *    fact11's `immunityBaitedSelfBroken` reads the stealth side of the same
 *    fact. Counted: every FAILED line with a unique attempt that reads
 *    forced, is baited, or whose window holds an immunity. A bracket two
 *    attempts on the target share is not placed and not counted.
 */
import { damageSpellIdsForCast } from "@gladlog/analysis/src/data/castDamageSpells";
import { CLOAK_OF_SHADOWS_ID } from "@gladlog/analysis/src/data/cloakOfShadowsLabel";
import {
  damageClassAsked,
  isWeaponClassAttackRow,
} from "@gladlog/analysis/src/data/spellDamageClass";
import { isLoggedOutsideAuraRows } from "@gladlog/analysis/src/utils/burstLedger";
import { cloakPressMs } from "@gladlog/analysis/src/utils/cloakLandedMagic";
import { CLOAK_FIRST_PART_S } from "@gladlog/analysis/src/utils/cloakOfShadows";
import {
  type ISaveAuraInterval,
  isImmunitySaveAura,
  limitedImmunitySchoolMask,
  saveAuraIntervals,
} from "@gladlog/analysis/src/utils/enemyDefensives";
import {
  hitSchoolId,
  isAttackerSideAbsorb,
  logSchoolMask,
} from "@gladlog/analysis/src/utils/incomingPressure";
import {
  extractKillAttempts,
  type IKillAttemptImmunityUpTimeReading,
  killAttemptDamageBySchoolOf,
  killAttemptImmunityInWindow,
  killAttemptImmunityRowBounds,
  killAttemptImmunityShareCovers,
  killAttemptImmunityUpSpanMs,
  killAttemptImmunityUpTimeReadingOf,
  killCreditEndMs,
  stealthEndedByHitInRound,
  stealthOwnActionEndS,
  wholeHitMedian,
} from "@gladlog/analysis/src/utils/killAttempts";
import { roundEndMs } from "@gladlog/analysis/src/utils/roundEnd";

import { splitTeams } from "../../src/explore/storeAccess";
import { archiveHitKey } from "../verify/rounds";
import { type IRoundCtx, nameOf, secOf } from "./ctx";

export const CHECKS = [
  "killAttemptImmunityCoverage",
  "killAttemptCloakLanded",
  "killAttemptImmunityEmptyShare",
  "killAttemptImmunityRefusalEstimate",
  "killAttemptRefusalNoneEstimate",
  "killAttemptRefusalNoneVerdict",
] as const;
/** R165 (user ruling 2026-12-05): an inventory of the attempts whose
 * immunity had nothing land over its up-time — the ones R165 decides by a
 * refusal. No row of it says a line is false. */
export const MEASURED_ONLY: ReadonlySet<string> = new Set([
  "killAttemptImmunityEmptyShare",
  "killAttemptImmunityRefusalEstimate",
  "killAttemptRefusalNoneEstimate",
  "killAttemptRefusalNoneVerdict",
]);

/** T623: the landed whole hits of `refused`'s attack (`refusedHitKey`) in
 * the rounds of this round's shuffle other than this one, on any unit —
 * `refusedHitEstimate`'s round reading over the other rounds */
function otherRoundHits(
  ctx: IRoundCtx,
  refused: { srcUnitId: string; kind: string; spellKey: string },
): number[] {
  const all = ctx.archiveRoundHits();
  const mine = all[ctx.round - 1];
  if (!mine) return [];
  const matchingRounds = all.filter((r, i) => i !== ctx.round - 1 && r.group === mine.group);
  const exact = matchingRounds.flatMap((r) => [...(r.hits.get(archiveHitKey(refused)) ?? [])]);
  if (exact.length > 0) return exact;
  return damageSpellIdsForCast(refused.spellKey).flatMap((spellKey) => {
    const key = archiveHitKey({ ...refused, spellKey });
    return matchingRounds.flatMap((r) => [...(r.hits.get(key) ?? [])]);
  });
}

/** 1 = from m:ss, 2 = to m:ss, 3 = target, 4 = the FAILED segment */
const KILL_ATTEMPT_FAILED =
  /^\s*\[(\d+:\d\d)–(\d+:\d\d)\] on (\S.*?) — .*? \| FAILED: ([^|]*)/;
const FORCED = "forced a full immunity";
/** R162: `forced a full immunity[ [up since m:ss]] (A/B, a win — …)` — 1 =
 * the immunities it names */
const IMMUNITY_NAMES =
  /forced a full immunity(?: \[up since \d+:\d\d\])? \(([^()]*?), a win — /;

const isSwing = (event: string): boolean => event.startsWith("SWING");

/** An absorb row this close to its hit's row is that hit's. */
const ABSORB_ROW_SLACK_MS = 50;

/** The pure-magic direct hits on `target` a second or more after the Cloak's
 * press, with what the share counts of each: its own row and the absorb rows
 * that are its, whichever of them lie inside the aura's rows and the attempt.
 * Undefined when the log has no press of this aura.
 *
 * Whose an absorb row is comes from the log's order alone: the rows between
 * the previous hit of that attacker and spell and this one. When they add up
 * to what the hit states they are its; when they do not, how much of them is
 * its stays open (`unsure`). */
export function cloakLandedHits(
  iv: Pick<
    ISaveAuraInterval,
    "spellId" | "fromS" | "toS" | "untargetableToS" | "toRow" | "srcUnitId"
  >,
  target: any,
  startMs: number,
  fromMs: number,
  creditToMs: number,
): ICloakLandedHit[] | undefined {
  const press = cloakPressMs(target, startMs + iv.fromS * 1000);
  const span = killAttemptImmunityUpSpanMs(iv, startMs, fromMs, creditToMs);
  if (press === undefined || !span) return undefined;
  // the share's own edges (R133): a row of the aura's first or last
  // millisecond is in or out by its place in the log
  const { openRow, closeRow, up } = killAttemptImmunityRowBounds(
    iv,
    target,
    startMs,
    span,
  );
  const inShare = (row: any): boolean =>
    row.logLine.timestamp >= up.fromMs &&
    row.logLine.timestamp <= up.toMs &&
    !isLoggedOutsideAuraRows(row, openRow, closeRow);

  const hits: Array<{
    row: any;
    school: number;
    landed: number;
    absorbed: number;
  }> = [];
  for (const d of target.damageIn ?? [])
    hits.push({
      row: d,
      school: logSchoolMask(hitSchoolId(d)),
      landed: Math.abs(d.effectiveAmount ?? 0),
      absorbed: d.absorbed ?? 0,
    });
  for (const m of target.missesIn ?? [])
    if (m.missType === "ABSORB")
      hits.push({
        row: m,
        // a miss row's school is only in its raw fields
        school: logSchoolMask(String(m.logLine.parameters?.[10])),
        landed: 0,
        absorbed: m.amount ?? 0,
      });

  const out: ICloakLandedHit[] = [];
  for (const { row, school, landed, absorbed } of hits) {
    const { event, timestamp: ms, lineIndex: line } = row.logLine;
    if (
      ms < press + CLOAK_FIRST_PART_S * 1000 ||
      school === 0 ||
      school & 1 ||
      // a swing can be magic: Shadowfiend's are Shadow (56e4dea3 r1, 4:15)
      !/^((SPELL|RANGE|SWING)_DAMAGE(_LANDED)?|(SPELL|RANGE)_MISSED)$/.test(
        event,
      )
    )
      continue;
    const previous = Math.max(
      -1,
      ...hits
        .filter(
          (h) =>
            h.row.spellId === row.spellId &&
            h.row.srcUnitId === row.srcUnitId &&
            h.row.logLine.lineIndex < line,
        )
        .map((h) => h.row.logLine.lineIndex as number),
    );
    const near = (target.absorbsIn ?? []).filter(
      (a: any) =>
        absorbed > 0 &&
        a.attackSpellId &&
        a.attackSpellId === row.spellId &&
        a.attackerId === row.srcUnitId &&
        Math.abs(a.logLine.timestamp - ms) <= ABSORB_ROW_SLACK_MS &&
        // an old stored document has no log lines: any row near may be its
        (line === undefined ||
          (a.logLine.lineIndex > previous && a.logLine.lineIndex < line)),
    );
    const sum = (rows: any[]): number =>
      rows.reduce((n, a) => n + Math.abs(a.absorbedAmount ?? 0), 0);
    // 442808 states 13,544 absorbed and no SPELL_ABSORBED row has it
    // (51ff6e52 r4, 1:50): the share counts that amount nowhere
    // What an aura on the attacker ate never reached the target: it counts
    // towards what the hit states (`known`), not towards what landed.
    const onTarget = near.filter((a: any) => !isAttackerSideAbsorb(a));
    const eaten = Math.min(absorbed, sum(onTarget.filter(inShare)));
    const whole = (inShare(row) ? landed : 0) + eaten;
    const known =
      line !== undefined && Math.abs(sum(near) - absorbed) < 1;
    if (whole > 0)
      out.push({
        event,
        spellId: isSwing(event) ? "" : String(row.spellId),
        ms,
        whole,
        unsure: known ? 0 : eaten,
      });
  }
  return out;
}

interface ICloakLandedHit {
  event: string;
  /** "" on a swing */
  spellId: string;
  ms: number;
  whole: number;
  /** of it, absorb rows that do not add up to what the hit states: Scourge
   * Strike states 2,461 and one shield's 879 is logged (3585afd8 r4, 2:08).
   * The reading may leave them covered. */
  unsure: number;
}

/** What is wrong with a Cloak reading, by the target's own hit rows:
 *  - `hit of an id never asked for its class`: DB2 was not asked, so the hit
 *    counted as covered for want of an answer (Divine Arbiter 1306923);
 *  - `more taken out than landed`: the reading took out damage no melee- or
 *    ranged-class hit accounts for;
 *  - `landed, still covered`: it left in some of a hit that landed. */
export function cloakLandedProblems(
  hits: ReturnType<typeof cloakLandedHits>,
  reading: Pick<IKillAttemptImmunityUpTimeReading, "landedThrough">,
): Array<{ kind: string; detail: string }> {
  const out: Array<{ kind: string; detail: string }> = [];
  const taken = reading.landedThrough ?? 0;
  const unasked = [
    ...new Set((hits ?? []).map((h) => h.spellId)),
  ].filter((id) => id !== "" && !damageClassAsked(id));
  if (unasked.length > 0)
    out.push({
      kind: "hit of an id never asked for its class",
      detail: unasked.map((id) => `${nameOf(id, "")} ${id}`).join(", "),
    });
  const through = (hits ?? []).filter((h) =>
    isWeaponClassAttackRow(h.event, h.spellId),
  );
  const landed = through.reduce((a, h) => a + h.whole, 0);
  const unsure = through.reduce((a, h) => a + h.unsure, 0);
  if (taken - landed >= 1 || landed - unsure - taken >= 1)
    out.push({
      kind:
        taken > landed ? "more taken out than landed" : "landed, still covered",
      detail: `${Math.round(landed)} landed by the hit rows, ${Math.round(taken)} out of the covered part`,
    });
  return out;
}

export function run(ctx: IRoundCtx): void {
  const C = "killAttemptImmunityCoverage";
  // the capture's own sides (`splitTeams`, what acceptanceCapture hands
  // `buildMatchContext`), not a reading of `ctx.owner` (codex
  // 85-tk-L1-T380-1 #3: a hostile pet named like the owner)
  let sides: ReturnType<typeof splitTeams> | undefined;
  let attempts: ReturnType<typeof extractKillAttempts> | undefined;
  let roundEnd: number | undefined;
  let units: any[] | undefined;
  for (const l of ctx.lines) {
    const m = KILL_ATTEMPT_FAILED.exec(l);
    if (!m) continue;
    sides ??= splitTeams(ctx.legacy);
    const { enemies } = sides;
    attempts ??= extractKillAttempts(sides.friends, enemies, ctx.legacy);
    const fromSec = secOf(m[1]!);
    const toSec = secOf(m[2]!);
    const same = attempts.filter(
      (a) =>
        a.targetName === m[3] &&
        Math.floor(a.fromSeconds) === fromSec &&
        Math.floor(a.toSeconds) === toSec,
    );
    if (same.length !== 1) continue;
    const attempt = same[0]!;
    const target = enemies.find((u: any) => u.id === attempt.targetUnitId);
    if (!target || !attempt.attribution) continue;
    // the verdict is the producer's own (`attributeFailure`'s
    // `immunityBaited`, codex 85-tk-L1-T380-1 #2); the window's immunities,
    // their coverage and the break test below only name the kind
    const baited = attempt.attribution.immunityBaited;
    const fromMs = ctx.start + attempt.fromSeconds * 1000;
    const creditToMs = killCreditEndMs(
      ctx.legacy,
      ctx.start,
      attempt.toSeconds,
    );
    const immunities = saveAuraIntervals(target, enemies, ctx.legacy).filter(
      (iv) =>
        !iv.inferredStart &&
        isImmunitySaveAura(iv.spellId) &&
        killAttemptImmunityInWindow(iv, ctx.start, fromMs, creditToMs),
    );
    const forced = m[4]!.includes(FORCED);
    if (!forced && !baited && immunities.length === 0) continue;
    ctx.bump(C);
    let damage: Record<string, number> | undefined;
    const damageBySchool = (): Record<string, number> =>
      (damage ??= killAttemptDamageBySchoolOf(
        target,
        fromMs,
        creditToMs,
        ctx.legacy,
      ));
    // R133 / R162 / R165: each immunity over its own up-time inside the
    // attempt — the share of what landed, or with nothing landed a refusal
    const readings = new Map(
      immunities.map((iv) => [
        iv,
        killAttemptImmunityUpTimeReadingOf(
          iv,
          target,
          sides!.friends,
          fromMs,
          creditToMs,
          ctx.legacy,
        ),
      ]),
    );
    for (const iv of immunities) {
      const rd = readings.get(iv)!;
      // an empty share has no covered part to take anything out of
      if (iv.spellId !== CLOAK_OF_SHADOWS_ID || !rd.share) continue;
      ctx.bump("killAttemptCloakLanded");
      for (const p of cloakLandedProblems(
        cloakLandedHits(iv, target, ctx.start, fromMs, creditToMs),
        rd,
      ))
        ctx.violate(
          "killAttemptCloakLanded",
          p.kind,
          Math.round(fromMs),
          `${target.name}:${m[1]}:${iv.fromS.toFixed(3)}`,
          `${target.name} [${m[1]}–${m[2]}] Cloak of Shadows ${iv.fromS.toFixed(3)}: ${p.detail}`,
          l,
        );
    }
    const covers = immunities.filter((iv) => readings.get(iv)!.covers);
    const empty = immunities.filter((iv) => readings.get(iv)!.emptyShare);
    if (empty.length > 0) {
      ctx.bump("killAttemptImmunityEmptyShare");
      const refused = empty.filter((iv) => readings.get(iv)!.refused);
      ctx.violate(
        "killAttemptImmunityEmptyShare",
        refused.length > 0 ? "refused ≥ 1 (covers)" : "none refused (no cover)",
        Math.round(fromMs),
        `${target.name}:${m[1]}`,
        `${target.name} [${m[1]}–${m[2]}]: nothing landed while ${empty.map((iv) => `${nameOf(iv.spellId, iv.spellName ?? "")} ${iv.fromS.toFixed(3)}`).join(", ")} was up; refused an attack: ${refused.length > 0 ? "yes" : "no"}`,
        l,
      );
    }
    // T623 (R175 = c, measured only): the immunities with damage landed
    // that refused attacks, whether the estimates turned the verdict, and
    // where each estimate came from (`refusedHitEstimate`)
    for (const iv of immunities) {
      const rd = readings.get(iv)!;
      const est = rd.refusedEstimates ?? [];
      if (est.length === 0) continue;
      ctx.bump("killAttemptImmunityRefusalEstimate");
      const n = (k: string) => est.filter((e) => e.source === k).length;
      ctx.violate(
        "killAttemptImmunityRefusalEstimate",
        rd.covers === rd.coversWithoutRefusals
          ? `same verdict (${rd.covers ? "covers" : "no cover"})`
          : rd.covers
            ? "turns to covers"
            : "turns to no cover",
        Math.round(fromMs),
        `${target.name}:${m[1]}:${iv.spellId}:${iv.fromS.toFixed(3)}`,
        `${target.name} [${m[1]}–${m[2]}] ${nameOf(iv.spellId, iv.spellName ?? "")} ${iv.fromS.toFixed(3)}: ${est.length} refused (${n("round")} round, ${n("corpus")} corpus, ${n("none")} none) ≈ ${Math.round(est.reduce((a, e) => a + e.amount, 0) / 1000)}k: ${est.map((e) => `${nameOf(e.spellId, "") || "melee"} ${Math.round(e.amount / 1000)}k ${e.source}`).join(", ")}`,
        l,
      );
    }
    // T623 (measured only): would the source's landed hits of the same
    // spell in the shuffle's OTHER rounds fill a 'none' estimate, and would
    // that turn the verdict — the match-level fallback the prompt builder
    // cannot read (it sees one round); swings apart
    for (const iv of immunities) {
      const rd = readings.get(iv)!;
      const none = (rd.refusedEstimates ?? []).filter(
        (e) => e.source === "none",
      );
      if (none.length === 0 || !rd.share) continue;
      let filled = 0;
      for (const e of none) {
        const hits = otherRoundHits(ctx, {
          srcUnitId: e.srcUnitId,
          kind: e.kind,
          spellKey: e.spellId,
        });
        ctx.bump("killAttemptRefusalNoneEstimate");
        ctx.violate(
          "killAttemptRefusalNoneEstimate",
          `${e.spellId === "" ? "swing" : "spell"}: ${hits.length > 0 ? "another round fills it" : "no other round has it"}`,
          e.atMs,
          `${target.name}:${m[1]}:${iv.spellId}:${e.srcUnitId}:${e.atMs}`,
          `${target.name} [${m[1]}–${m[2]}] ${nameOf(iv.spellId, iv.spellName ?? "")}: refused ${nameOf(e.spellId, "") || "melee"} from ${e.srcUnitId}${hits.length > 0 ? ` — other rounds' median ${Math.round(wholeHitMedian(hits) / 1000)}k over ${hits.length} hits` : ""}`,
          l,
        );
        if (hits.length > 0) filled += wholeHitMedian(hits);
      }
      const base = (rd.refusedEstimates ?? []).reduce(
        (a, e) => a + e.amount,
        0,
      );
      const would = killAttemptImmunityShareCovers(
        rd.share.covered + base + filled,
        rd.share.total + base + filled,
      );
      ctx.bump("killAttemptRefusalNoneVerdict");
      ctx.violate(
        "killAttemptRefusalNoneVerdict",
        would === rd.covers
          ? "same verdict with other rounds"
          : `other rounds would turn it to ${would ? "covers" : "no cover"}`,
        Math.round(fromMs),
        `${target.name}:${m[1]}:${iv.spellId}:${iv.fromS.toFixed(3)}`,
        `${target.name} [${m[1]}–${m[2]}] ${nameOf(iv.spellId, iv.spellName ?? "")}: ${none.length} 'none' estimates, verdict ${rd.covers ? "covers" : "no cover"} (${rd.coversWithoutRefusals ? "covers" : "no cover"} before the estimates)`,
        l,
      );
    }
    // the producer's own break test (`attributeFailure`'s `brokeItself`):
    // a stealth-kind immunity a hit or its holder's own action ended
    // inside the round; every other immunity holds
    roundEnd ??= roundEndMs(ctx.legacy);
    units ??= Object.values(ctx.legacy.units ?? {});
    const held = covers.filter(
      (iv) =>
        !stealthEndedByHitInRound(iv, ctx.start, roundEnd!) &&
        stealthOwnActionEndS(target, iv, ctx.start, roundEnd!, units!) ===
          undefined,
    );
    const named = (ivs: typeof immunities): string =>
      ivs
        .map(
          (iv) =>
            `${nameOf(iv.spellId, iv.spellName ?? "")} ${iv.fromS.toFixed(3)}`,
        )
        .join(", ");
    const schools = (): string =>
      Object.entries(damageBySchool())
        .filter(([, v]) => v > 0)
        .map(([k, v]) => `${k}:${Math.round(v)}`)
        .join(" ");
    const factId = `${target.name}:${m[1]}`;
    if (forced && baited) {
      // R162: the clause names the immunities that counted — the ones that
      // cover and held (codex 85-tk-L9-T505-4 #1)
      const printed = (IMMUNITY_NAMES.exec(m[4]!)?.[1] ?? "")
        .split("/")
        .filter(Boolean);
      const want = [
        ...new Set(held.map((iv) => nameOf(iv.spellId, iv.spellName ?? ""))),
      ];
      const key = (xs: string[]) => [...new Set(xs)].sort().join("/");
      if (key(printed) !== key(want))
        ctx.violate(
          C,
          "forced, names not the held immunities",
          Math.round(fromMs),
          factId,
          `${target.name} [${m[1]}–${m[2]}]: names ${printed.join("/") || "no immunity"}; the immunities that cover and held: ${want.join("/") || "none"}`,
          l,
        );
      continue;
    }
    if (!forced && !baited) continue;
    if (forced && immunities.length === 0)
      ctx.violate(
        C,
        "forced, no immunity in the window",
        Math.round(fromMs),
        factId,
        `${target.name} [${m[1]}–${m[2]}]: reads ${FORCED}, no immunity applied in [${attempt.fromSeconds.toFixed(3)}, ${((creditToMs - ctx.start) / 1000).toFixed(3)}] or up at its start`,
        l,
      );
    else if (forced && covers.length === 0)
      ctx.violate(
        C,
        "forced, uncovered",
        Math.round(fromMs),
        factId,
        `${target.name} [${m[1]}–${m[2]}]: reads ${FORCED}; ${named(immunities)} cover too little of the attempt's damage (${schools()})`,
        l,
      );
    else if (forced && held.length === 0)
      ctx.violate(
        C,
        "forced, none held",
        Math.round(fromMs),
        factId,
        `${target.name} [${m[1]}–${m[2]}]: reads ${FORCED}; ${named(covers)} covers but did not hold (a hit or its holder's own action ended it)${covers.length < immunities.length ? `, the rest cover too little (${schools()})` : ""}`,
        l,
      );
    else if (forced)
      ctx.violate(
        C,
        "forced, not baited",
        Math.round(fromMs),
        factId,
        `${target.name} [${m[1]}–${m[2]}]: reads ${FORCED}; the producer's attribution has no forced immunity (${named(held)} in the window held)`,
        l,
      );
    else
      ctx.violate(
        C,
        "held, not forced",
        Math.round(fromMs),
        factId,
        `${target.name} [${m[1]}–${m[2]}]: the producer's attribution forced ${(attempt.attribution.immunityNames ?? []).join(", ") || "an immunity"}${held.some((iv) => limitedImmunitySchoolMask(iv.spellId) !== undefined) ? ` (covers the attempt's damage: ${schools()})` : ""}; the line does not read ${FORCED}`,
        l,
      );
  }
}
