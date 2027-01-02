/**
 * `slow-defensive-response` — the enemy opened a burst window, nobody answered
 * inside 8 s, and the person under it went somewhere bad.
 *
 * GH #60 phase 2 (2026-09-01). The type name is unchanged; everything behind
 * it is. The retired predicate asked a per-OWNER question over the UNBOUNDED
 * builder windows ("did the healer react within 8 s of a window whose
 * `damageRatio` ≥ 1.5"); this one is decision-point shaped, exactly like
 * `crisisNoResponse.ts`:
 *
 *   decision point  the START of a bounded enemy burst window
 *                   (`burstWindowDecisionPoints`)
 *   behaviour       any friendly answering within 8 s — wall / external /
 *                   major healing CD / control on a caster / kite
 *   feasibility     the PRESSURED friendly could have saved themselves, or a
 *                   teammate had an ally-reaching tool ready (correction 1)
 *   triage          the pressured friendly reached the crisis HP line, or a
 *                   friendly died in the window (correction 2)
 *   outcome         never asserted — only the corpus reference
 *                   (`lookupBurstWindowPrior`) is cited, per lead CD and
 *                   bracket, as a descriptive contrast
 *
 * Every one of those predicates lives in the engine, which is also what the
 * corpus scan consumes, so the accused window and the quoted reference are
 * about the same population by construction (CLAUDE.md shared-predicate rule).
 * This module only selects, caps and renders.
 */
import type { BurstWindowPriorRef } from "../../data/burstWindowPrior";
import { burstRefClearsMinContrast } from "../../data/burstWindowPrior";
import { getEnglishSpellName } from "../../data/spellEffectData";
import {
  type DecisionRecord,
  isDecisionTraceActive,
  traceDecision,
} from "../../facts/decisionTrace";
import {
  type CastFailedEvent,
  castFailedInWindow,
  type RawStreams,
} from "../../utils/rawStreams";
import { roomFor } from "../../utils/wholeLists";
import { accusing } from "../accusedButtons";
import type { BurstWindowDecisionPoint } from "../burstWindowDecisionPoints";
import {
  BURST_RESPONSE_WINDOW_SEC,
  burstExtrasItems,
  burstResponseSpanMs,
} from "../burstWindowDecisionPoints";
import { fmtFactTime } from "../factFormat";
import { type PhrasePart, renderPhraseEn, splitNoPress } from "../phraseParts";
import type { CandidateEvent } from "../types";
import { filterIntentGuardEvidence, formatAttemptedFact } from "./shared";

/** At most this many windows per round reach the menu. Same cap as
 * `crisisNoResponse` / the retired predicate — two is what a coach can act on
 * and what every sibling producer in this directory uses. */
export const BURST_WINDOW_RESPONSE_CAP = 2;

/**
 * A window shorter than the response horizon it is judged against never
 * fires. Carried over from the retired predicate, whose own fairness gate
 * read "a no-reaction verdict requires the window itself to have lasted at
 * least the delay threshold — a player given a 6 s window is not held to an
 * 8 s standard"; the rewrite dropped it and this puts it back, as the SAME
 * number (`BURST_RESPONSE_WINDOW_SEC`, imported, never a second 8) compared
 * against the engine's already-render-grid `durationSec`.
 *
 * Measured on the 2026-09-01 archive scan (36,649 rounds, 62,298 feasible
 * windows): of the 7,301 windows that would otherwise fire, 1,009 (13.8%)
 * were shorter than the 8 s they were being judged over — 385 of them under
 * 4 s. Fire rate 11.7% → 10.1% of feasible windows, 0.199 → 0.172 per round.
 * The cut is in the "don't accuse" direction, not a volume knob.
 */
export const BURST_WINDOW_MIN_JUDGED_S = BURST_RESPONSE_WINDOW_SEC;

/**
 * User ruling R103 (2026-11-20, pipeline T234): a window that is short
 * because the PRESSURED unit itself died inside it is judged all the same —
 * dying to an unanswered burst is the outcome the line is about, not a window
 * too short to answer — provided the death came at least this many seconds
 * after the window opened. A new number the user chose (3 s, over reusing
 * `REACTION_WINDOW_S` = 1 s): a death sooner than that left no time to
 * answer. A window short for any other reason keeps the 8 s rule.
 *
 * The case that asked: once the bounded segments stop reading damage at the
 * round's end (T234), a burst opened 4 s before the pressured unit's death
 * — the round's deciding death — is a 4 s window (605: an unanswered
 * Ascendance, the pressured hunter dead 4 s in).
 */
export const BURST_WINDOW_MIN_JUDGED_DEATH_S = 3;

/** Is the window long enough to hold "nobody answered within 8 s" against
 * the team: `BURST_WINDOW_MIN_JUDGED_S` of window, or (R103) the pressured
 * unit's own death inside the window's rendered span at least
 * `BURST_WINDOW_MIN_JUDGED_DEATH_S` after it opened. Render-grid seconds on
 * both sides, as `durationSec` is. ONE predicate for the candidate, its
 * decision trace and the offline opportunity counts. */
export function burstWindowLongEnoughToJudge(
  p: Pick<
    BurstWindowDecisionPoint,
    "durationSec" | "tSec" | "endSec" | "pressured"
  >,
): boolean {
  if (p.durationSec >= BURST_WINDOW_MIN_JUDGED_S) return true;
  const diedSec = p.pressured?.diedSec;
  return (
    diedSec !== undefined &&
    diedSec <= p.endSec &&
    diedSec - p.tSec >= BURST_WINDOW_MIN_JUDGED_DEATH_S
  );
}

export function burstWindowResponseEvents(
  points: BurstWindowDecisionPoint[],
  owner: { id: string; name: string },
  probes: { lookup: (leadCdSpellId: string) => BurstWindowPriorRef | null },
  overrides?: { cap?: number },
  /** Intent guard (triage 2026-09-29 S1, BACKLOG #26's "pressed but rejected
   * ≠ never pressed"): the owner's ally-reaching save tools and their
   * rejected presses inside the judged window (`burstResponseSpanMs`: from
   * BURST_RESPONSE_PRE_MS before the opener's ms to leadMs +
   * BURST_RESPONSE_WINDOW_MS) become `facts.attempted`, through the
   * same `castFailedInWindow` + `filterIntentGuardEvidence` cd-hoarded uses.
   * The verdict (`responded`) is untouched. Absent ⇒ no fact. */
  ownerAttempts?: {
    rawStreams: RawStreams;
    ownerId: string;
    tools: ReadonlyArray<{
      spellId: string;
      casts: ReadonlyArray<{ timeSeconds: number }>;
      /** was the tool ready at that second — ruling C1 keeps a GCD-refused
       * press of a READY tool; absent = the refusal is dropped as before */
      /** `target`: the unit the press would have gone to */
      readyAt?: (
        tSeconds: number,
        target: string | undefined,
        row: CastFailedEvent,
      ) => boolean;
    }>;
    ownCastSuccessSeconds?: number[];
    /** the owner's unit (`filterIntentGuardEvidence`'s `presser`) */
    presser?: object;
  },
): CandidateEvent[] {
  const cap = overrides?.cap ?? roomFor(BURST_WINDOW_RESPONSE_CAP);
  // The reference lookup happens BEFORE the cap, not after: a window with no
  // cell, or with a cell whose contrast does not clear
  // `BURST_REF_MIN_CONTRAST_PP`, is not a candidate at all and must not eat
  // one of the two slots a window that IS one would have had. (Measured on
  // the 309-prompt corpus this freed no slot — 17 lines removed, 0 added —
  // because no round there had a third eligible window. It is still the
  // correct order: the alternative silently costs a real finding whenever a
  // round does.)
  const eligible = points
    .filter(
      (p) =>
        p.feasible &&
        p.triaged &&
        !p.responded &&
        p.pressured !== null &&
        burstWindowLongEnoughToJudge(p),
    )
    .map((p) => ({ p, ref: probes.lookup(p.leadCd.spellId) }))
    // no baseline → no accusation; a flat/reversed baseline → no accusation
    // either (the quoted numbers would argue against the sentence quoting
    // them — the door and the gate share `burstRefClearsMinContrast`)
    .filter(
      (e): e is { p: BurstWindowDecisionPoint; ref: BurstWindowPriorRef } =>
        e.ref !== null && burstRefClearsMinContrast(e.ref),
    );
  // Danger order: a window somebody died in first, then the deepest HP dip.
  // This is the SELECTION order only — the emitted order is time (see below),
  // the same split every sibling producer makes (spec §4, 2026-08-29 ruling).
  const ranked = [...eligible].sort(
    (a, b) =>
      Number(b.p.anyFriendlyDeath) - Number(a.p.anyFriendlyDeath) ||
      (a.p.pressured!.minHpPct ?? 101) - (b.p.pressured!.minHpPct ?? 101),
  );
  // GH #96 D6 decision trace: every bounded burst window is an opportunity.
  if (isDecisionTraceActive()) {
    const trace: DecisionRecord[] = [];
    const oppId = (p: BurstWindowDecisionPoint) =>
      `slow-defensive-response:${owner.id}:${p.tSec}`;
    const facts = (p: BurstWindowDecisionPoint) => ({
      tSec: p.tSec,
      leadCdId: p.leadCd.spellId,
      durationSec: p.durationSec,
      feasible: p.feasible,
      feasibleUnits: p.feasibleUnits,
      triaged: p.triaged,
      responses: p.responses,
      pressured: p.pressured?.unitId ?? null,
      pressuredMinHp: p.pressured?.minHpPct ?? null,
    });
    const kept = new Set(ranked.slice(0, cap).map((e) => e.p));
    const inEligible = new Set(eligible.map((e) => e.p));
    for (const p of points) {
      const base = {
        type: "slow-defensive-response",
        opportunityId: oppId(p),
        ownerId: owner.id,
        facts: facts(p),
      };
      if (!p.feasible || !p.triaged || p.pressured === null)
        trace.push({
          ...base,
          verdict: "ineligible",
          reason: !p.feasible
            ? "not-feasible"
            : p.pressured === null
              ? "no-pressured-friendly"
              : "not-triaged",
          candidateIds: [],
        });
      else if (p.responded)
        trace.push({
          ...base,
          verdict: "suppressed",
          reason: "responded",
          candidateIds: [],
        });
      else if (!burstWindowLongEnoughToJudge(p))
        trace.push({
          ...base,
          verdict: "ineligible",
          reason: "window-shorter-than-judged",
          candidateIds: [],
        });
      else if (!inEligible.has(p))
        trace.push({
          ...base,
          verdict: "suppressed",
          reason: "no-reference-or-flat-contrast",
          candidateIds: [],
        });
      else if (!kept.has(p))
        trace.push({
          ...base,
          verdict: "suppressed",
          reason: "capped",
          candidateIds: [],
        });
      else
        trace.push({ ...base, verdict: "emitted", candidateIds: [oppId(p)] });
    }
    trace.forEach(traceDecision);
  }
  const out: CandidateEvent[] = [];
  for (const { p, ref } of ranked.slice(0, cap)) {
    // Only the CDs inside the 8 s this sentence judges, each offset from the
    // opener — one helper with the [BURST ANSWERED] line.
    const extrasPart: PhrasePart = {
      kind: "extras",
      params: { items: burstExtrasItems(p) },
    };
    const extras = renderPhraseEn(extrasPart);
    const leadCdPart: PhrasePart = {
      kind: "leadCd",
      params: splitNoPress(p.leadCd.spellName),
    };
    const refTopPart: PhrasePart = {
      kind: "refTop",
      params: {
        items: ref.topResponses.map(([response, pct]) => ({ response, pct })),
      },
    };
    // The window the sentence judges: the engine's own response span
    // (`burstResponseSpanMs` — both bounds from the opener's own ms,
    // R113 and N12, never past
    // the round's end, pipeline T431).
    const span = burstResponseSpanMs(p.tMs, p.leadMs, p.roundDamageEndAtMs);
    // round seconds from the round's own start ms: one division, so the
    // span's inclusive start is the same number an event at that ms has
    // (codex 85-tk-L2-T258-2 #3: 10.024 − 1.5 read 8.524000000000001)
    const roundStartMs = p.tMs - p.tSec * 1000;
    const attempted = ownerAttempts
      ? formatAttemptedFact(
          ownerAttempts.tools.flatMap((tool) =>
            filterIntentGuardEvidence(
              castFailedInWindow(
                ownerAttempts.rawStreams,
                ownerAttempts.ownerId,
                (span.w0 - roundStartMs) / 1000,
                (span.w1 - roundStartMs) / 1000,
                Number(tool.spellId),
              ),
              tool.casts.map((c) => c.timeSeconds),
              // ruling C1's reading, extended by the user 2026-10-25 (fact5
              // D6): a GCD-refused press of a ready tool, never cast later in
              // the window, is an attempt
              {
                presser: ownerAttempts.presser,
                ownCastSuccessSeconds: ownerAttempts.ownCastSuccessSeconds,
                ...(tool.readyAt
                  ? {
                      // the span's own end (T431: a success after the
                      // round's end is no later cast "in the window")
                      keepGcdLockedUntilS: (span.w1 - roundStartMs) / 1000,
                      readyAt: (s: number, row: CastFailedEvent) =>
                        tool.readyAt!(s, p.pressured?.unitId, row),
                    }
                  : {}),
              },
            ),
          ),
        )
      : undefined;
    out.push({
      id: `slow-defensive-response:${owner.id}:${p.tSec}`,
      type: "slow-defensive-response",
      t: p.tSec,
      unitNames: [owner.name],
      spell: p.leadCd.spellName,
      spellId: p.leadCd.spellId,
      // the card says somebody could have answered: whoever could, with what
      ...accusing(() =>
        (p.heldBy ?? []).map((e) => ({
          holderId: e.unitId,
          spellId: e.spellId,
          name: getEnglishSpellName(e.spellId),
          atS: e.sec,
          ...(p.pressured && { targetId: p.pressured.unitId }),
          proven: e.proven,
        })),
      ),
      facts: {
        // `tSec` is already a whole rendered second (the engine floors the
        // lead cast onto `fmtTime`'s grid); `fmtFactTime` keeps it there.
        t: fmtFactTime(p.tSec),
        leadCd: renderPhraseEn(leadCdPart),
        // The reference cell is keyed by this id, so the gate
        // (`checkBurstWindowRefConsistency`) needs it in the rendered text to
        // redo the lookup: `cellKey` alone cannot name it once the lookup fell
        // back to a `bracket|*` cell.
        leadCdId: p.leadCd.spellId,
        casterSpec: p.leadCd.casterSpec,
        caster: p.leadCd.casterName,
        ...(extras ? { extras } : {}),
        pressured: p.pressured!.name,
        // FT-T03 (user ruling 2026-10-10, D7): "fell to N% inside the
        // window" is a TROUGH — the engine's `troughHpPct` / `troughHpSec`
        // (`hpTroughInWindow`, the true minimum, the pair `[BURST ANSWERED]`
        // prints for an answered window), not the lowest whole-second tick.
        // Whether this window is a candidate at all (`triaged`, the order
        // and the cap above) still reads the grid pair `minHpPct`, so the
        // fact can only be at or below the number that decided.
        pressuredHpPct: String(
          p.pressured!.troughHpPct ?? p.pressured!.minHpPct,
        ),
        // The rendered second `pressuredHpPct` happened at — NOT decoration:
        // it is what lets `checkCrisisHpStateConsistency` cross-check the HP
        // claim against that second's own `[STATE]` tick (the fact is a MIN
        // over the window, so the line's own `t` is the wrong second to check).
        pressuredHpT: fmtFactTime(
          p.pressured!.troughHpSec ?? p.pressured!.minHpSec ?? p.tSec,
        ),
        // WO3 #18 (r1008-141): where the window the trough and the death
        // read ends — the burst's own span, not the 8 s answer window
        // T183 (ruling R73): the trough lies past the window's end; it was
        // read to this second (`burstTroughReadEnd`) — present only then
        ...(p.pressured!.troughReadToSec !== undefined
          ? { pressuredReadToT: fmtFactTime(p.pressured!.troughReadToSec) }
          : {}),
        windowEndT: fmtFactTime(p.outcomeEndSec),
        diedInWindow: p.anyFriendlyDeath ? "yes" : "no",
        refN: String(ref.nResp + ref.nNoResp),
        refDeathResp: String(ref.deathRespPct),
        refDeathNoResp: String(ref.deathNoRespPct),
        refTop: renderPhraseEn(refTopPart),
        cellKey: ref.cellKey,
        fellBack: ref.fellBack ? "yes" : "no",
        ...(attempted ? { attempted } : {}),
      },
      factParts: {
        leadCd: leadCdPart,
        ...(extras ? { extras: extrasPart } : {}),
        refTop: refTopPart,
      },
    });
  }
  return out.sort((a, b) => a.t - b.t);
}
