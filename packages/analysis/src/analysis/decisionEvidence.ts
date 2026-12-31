import type { RejectKind } from "../context/spellOutcomeLines";
import type { BurstSource, CandidateEvent } from "./types";

// Protocol values are independent of the localized client reason and
// of the sentence rendered to a coach.
const rejectionCodes = {
  "no line of sight": "lineOfSight",
  "out of range": "range",
  "moving": "moving",
  "vision obscured": "obscured",
} as const satisfies Record<RejectKind, string>;
export const rejectionCode = (kind: RejectKind | undefined) =>
  kind === undefined ? null : rejectionCodes[kind];

interface SpellObservation {
  spellId: string;
  sourceUnitId?: string;
  targetUnitId?: string;
  lineIndex?: number;
}

interface Component extends SpellObservation {
  spellName: string;
  casterName?: string;
  creditedUnitId?: string;
  atMs: number;
}

// Round-relative times. The event owning these observations is the only
// citation. A refusal has no recipient, even when a later heal has one.
export interface TeamSavePress {
  atS: number;
  caster: string;
  self: boolean;
  spellId: string;
  spell: string;
}

export type DecisionEvidence =
  | { kind: "opener"; opener: string; overlap: string; opening?: Component; contribution?: Component }
  | { kind: "friendlyBurst"; sources: readonly BurstSource[] }
  | { kind: "cover" }
  | { kind: "backlash"; spellId: string; targetId: string; timesS: number[] }
  // `interrupt`: the player's confirmed interrupt, named only while a kick
  // could land (`channelNoteNamesInterrupt`). The rest are the feasibility
  // facts the note states (`channelNote`, advice repair N2).
  | { kind: "channel"; caster: string; recipient: string; spellId: string; atS: number; interrupt?: string;
      beforeDeathS?: number; endedAtS?: number; interruptKnown?: "none" | "unknown";
      casterImmune?: {reason: string; leftS: number; whole: boolean; assumedEndOf?: string};
      casterImmuneLater?: {fromS: number; toS: number; reason: string; assumedEndOf?: string}[];
      ownerBlocked?: {fromS: number; toS: number; spell: string; assumedEnd?: true; workedOutEnd?: true}[]; ownerBlockedWhole?: boolean;
      openS?: number }
  | { kind: "rejections"; spellId: string; timesS: number[]; total: number }
  | { kind: "crisis"; teamSaves?: TeamSavePress[]; recipient: string; atS: number; hp: number; readyIds: string[]; nearby: {spellId: string; atS: number}[] }
  // `landed` marks a sampled spell: how many of its heals landed on the
  // recipient in the window. `first` / `largest` say which one this row is.
  | { kind: "heal"; source: string; recipient: string; spellId: string; atS: number; tick: boolean; hp: number; landed?: number; first?: true; largest?: true }
  // Landed heals on the recipient in the window that no heal row lists.
  | {
      kind: "healsUnlisted";
      recipient: string;
      count: number;
      /** Full window, including sampled rows. Unidentified/non-player sources stay pooled. */
      totals?: {
        fromS: number;
        throughS: number;
        hp: number;
        bySource: { source?: string; hp: number }[];
      };
    }
  // Protection the log shows in a burst's answer window that the engine's
  // answer kinds leave out. Observations: none of them is a counted answer.
  | { kind: "absorb"; spellId: string; recipient: string; hp: number; source?: string; fromS?: number; toS?: number }
  | { kind: "ownPress"; spellId: string; unit: string; atS: number; afterWindowMs?: number }
  | { kind: "freeStretch"; spellId: string; unit: string; fromS: number; toS: number;
      gcd: "on" | "off" | "unknown";
      casts: Array<{ spellId: string; atS: number; target?: string }>; castsTotal: number }
  | { kind: "ledgerReading"; spellId: string; unit: string; lastUseS?: number; atLatest?: true }
  | { kind: "lateRejections"; spellId: string; unit: string; deathS: number;
      rows: Array<{ atS: number; afterMs: number; notReady?: true }> }
  | { kind: "reflect"; spellNames: string[]; caster: string; reflector: string; timesS: number[] }
  // user ruling 2026-12-27 (advice repair 01b, C): the owner's reflect press beside its own cd-hoarded
  | { kind: "ownReflect"; spellId: string; unit: string; atS: number; fromCrisisMs: number;
      aura?: {fromS: number; toS: number};
      rows: {spell: string; caster: string; atS: number}[]; otherRows: {spell: string; caster: string; atS: number}[];
      before?: {pct: number; atS: number}; atPress?: number; after?: {pct: number; atS: number};
      fromS: number; readToS: number; readEnd: "window" | "reflectEnd" | "death" | "roundEnd" }
  // user ruling 2026-12-27 (advice repair, question 9, C): Lay on Hands on the presser beside a teammate's cd-hoarded
  | { kind: "saveAllocation"; spellId: string; presser: string; crisisUnit: string; atS: number; fromCrisisMs: number;
      fromS: number; readToS: number;
      presserHp: { before?: {pct: number; atS: number}; atPress?: number; after?: {pct: number; atS: number}; diedS?: number; diedOrderNotRead?: true };
      crisisHp: { before?: {pct: number; atS: number}; after?: {pct: number; atS: number}; diedS?: number };
      presserSaves: {spell: string; state: "ready" | "notReady" | "refused" | "notRead"; lastPressS?: number}[];
      crisisSaves: {spell: string; state: "ready" | "notReady" | "refused" | "notRead"; lastPressS?: number}[];
      crisisDiedBeforeS?: number; crisisDiedAtPressS?: number; crisisForbearanceUntilS?: number; crisisForbearanceNotRead?: true; crisisForbearanceEndNotRead?: true; refusedAfterS?: number[]; readEnd: "window" | "roundEnd" }
  // user rulings 2026-12-26 (advice repair, questions 10 C and 18 B): the 10 s before a teammate's lethal hit, by whether the owner could have pressed the external
  | { kind: "pressOpportunities"; spellId: string; spell: string; unit: string; recipient: string; gcd: "on" | "off" | "unknown";
      fromS: number; lethalS: number; deathS: number; reachYd?: number;
      lockout?: { debuff: "Forbearance" | "Hypothermia"; unit: string };
      segments: Array<{ fromS: number; toS: number; state: "gap" | "notFeasible" | "noAddedPress" | "unknown";
        why?: "gcd" | "castBar" | "pressGcdClass" | "externalGcdClass" | "castBarEnd" | "castBarOffGcd" | "reach" | "target";
        reasons?: Array<"blocked" | "cost" | "reach" | "cooldown" | "targetLockout" | "school">;
        spell?: string; pressS?: number;
        recipientTick?: {pct: number; tickS: number}; unitTick?: {pct: number; tickS: number}; recipientLow?: {pct: number; atS: number} }>;
      presses: Array<{ atS: number; spellId: string; spell: string; bar?: true; target?: string;
        verdict: "exchange" | "notNeeded" | "notFeasible" | "unknown";
        reasons?: Array<"blocked" | "cost" | "reach" | "cooldown" | "targetLockout" | "school">;
        recipientHp?: number; unitHp?: number; heal?: {hp: number; atS: number; recipient: string} }> }
  | { kind: "healsLanded"; recipient: string; count: number; hp: number; sources: {source: string; count: number; hp: number}[] }
  | { kind: "refusal"; spell: string; spellId: string; atS: number; reason: ReturnType<typeof rejectionCode>; sourceUnitId?: string; rawReason: string; obscuredBy?: string; later: boolean; target: null }
  | { kind: "laterCast"; spellId: string; atS: number; recipient: string | null }
  | { kind: "allyCopy"; spellId: string; recipient: string; atS: number }
  | { kind: "redistribution"; atS: number; transfers: {unit: string; hp: number}[]; reduction?: {recipient: string; fromS: number; toS: number} }
  | (SpellObservation & { kind: "control"; spell: string; fromMs: number; end: "unknown" | "activeAtDeath" | number })
  | (SpellObservation & { kind: "release"; spell: string; atMs: number; cause: "trinket" | "racial" | "dispelled" | "broken" | "death" | "unknown"; by?: string; byUnitId?: string; closeLineIndex?: number; fromMs: number })
  | { kind: "trinketState"; atMs: number; state: "ready" | "out" | "uncertain" }
  | (SpellObservation & { kind: "trinket"; atMs: number; deathMs: number })
  | (SpellObservation & { kind: "save"; spell: string; recipient: string; atMs: number; deathMs: number })
  | { kind: "earlierPress"; spellId: string; atMs: number; during: string }
  | { kind: "restriction"; spellId: string; fromMs: number; toMs: number; state: "blocked" | "unknown" | "notBlockedByControl"; controls: string[] };

export interface DecisionObservation {
  eventId: string;
  note: string;
  evidence: DecisionEvidence[];
}

// Keep the reply check narrow: signal kinds select instructions, and only
// these four witnessed assertions can contradict a generated reply.
export interface DecisionSignals {
  kinds: DecisionEvidence["kind"][];
  openers: { opener: string; overlap: string }[];
  releases: { spell: string; seconds: number }[];
  refusedSight: string[];
  saves: string[];
}

export function decisionSignals(event: CandidateEvent): DecisionSignals {
  const rows = event.decisionEvidence;
  if (!rows && event.archivedDecisionSignals) return event.archivedDecisionSignals;
  const out: DecisionSignals = {kinds: [], openers: [], releases: [], refusedSight: [], saves: []};
  for (const row of rows ?? []) {
    out.kinds.push(row.kind);
    if (row.kind === "opener") out.openers.push(row);
    if (row.kind === "release" && row.cause === "trinket")
      out.releases.push({spell: row.spell, seconds: row.atMs / 1000});
    if (row.kind === "refusal" && !row.later && row.reason === "lineOfSight" && row.target === null)
      out.refusedSight.push(row.spell);
    if (row.kind === "save" && row.atMs < row.deathMs)
      out.saves.push(row.spell);
  }
  return out;
}

/** Read the producer's actual list, before punctuation or localization. */
export function readyKitNames(event: CandidateEvent): readonly string[] {
  const ready = event.factParts?.readyCds;
  return ready?.kind === "names" ? ready.params.items : [];
}
