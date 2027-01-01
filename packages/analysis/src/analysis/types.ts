import type { DecisionEvidence, DecisionSignals } from "./decisionEvidence";
import type { FactParts } from "./phraseParts";

export interface BurstSource {
  spell: string;
  spellId: string;
  // The ledger unit is not necessarily the recipient, nor proof of a button press.
  source: "self" | "teammate" | "opponent" | "unknown";
}

export interface DefensiveAttempt {
  spellId: string;
  spell: string;
  refused: { atMs: number; why: string }[];
  successesMs: number[];
}

export type ActionPoint = {
  /** Older trial manifests have only the combined timing gate. */
  cooldownTiming?: {
    reason: "unknown" | "cooling" | "recent-return" | "ready" | "timing-disagreement";
    readyAtInstant: boolean | null;
    readyInTime: boolean;
  };
  ms: number;
  checks: Record<
    "control" | "cooldown" | "gcd" | "mana" | "range" | "sight",
    boolean | null
  >;
};
/**
 * Whether a candidate has a moment of its own. A whole-round observation
 * (`cd-waste`: never pressed this round) has none: its `t` is a placeholder
 * 0 and it carries no `facts.t` — the menu prints `t=whole-round` for it. An
 * event of the round's first second does carry `facts.t` (`"0"`) and is
 * timed. One predicate for the menu, the hindsight lint and the report UI
 * (the timed / whole-round split, the replay jump, the evidence buttons):
 * a reader takes a candidate's `t` as a moment only where this is true.
 */
export function isTimedCandidate(c: Pick<CandidateEvent, "facts">): boolean {
  return c.facts.t !== undefined;
}
/** A button a card says somebody held and could have pressed (action-stack
 * rehearsal): whose it is, which, at whom, and where in the log it was asked. */
export interface AccusedButton {
  holderId: string;
  spellId: string;
  /** as the card prints it */
  name: string;
  targetId?: string;
  /** seconds from the round's start */
  atS: number;
  /** the logged row it was asked at, when it was asked at one */
  line?: number;
  /** false: the stack could not say, the ledger's answer carries it */
  proven: boolean;
  /** Not a button somebody failed to press but one the whole card rests on
   * (an enemy's wall was down): unproven, there is no card. */
  premise?: true;
  /** false: the card does not stand on this button by itself (a Solo Shuffle
   * mate's, a dispeller who was never in reach) — once every other one is off
   * the card there is no card */
  alone?: false;
  /** the stack's reason code */
  code?: string;
}
/** Facts of a card that say of somebody's buttons whether they were to be had
 * — nobody's cleanse was, these of the healer's were — beside what the card
 * accuses of: an unproven one takes these facts with it and nothing else. */
export interface HandClaim {
  facts: string[];
  buttons: AccusedButton[];
  /** what the card says in their place; nothing when absent */
  otherwise?: { facts: Record<string, string>; factParts?: FactParts };
  /** The claim is one of the card's `decisionNotes` (`facts` names that field):
   * the note with its receipt, and the pair in their place, if any. */
  note?: { said: ObservedNote; left?: ObservedNote };
}
export interface ObservedNote {
  note: string;
  evidence: DecisionEvidence;
}
export interface CandidateEvent {
  /** Set with the action stack on, never in the prompt. */
  handClaims?: HandClaim[];
  /** The buttons the card accuses somebody of holding, by identity. Set with
   * the action stack on, never in the prompt. */
  accused?: AccusedButton[];
  /** Action-stack rehearsal (`UnknownPolicy` "demote"): the event stands only
   * because an unknown readiness was read as the ledger reads it — a review
   * suggestion, not an accusation. Never a fact, never in the prompt. */
  readiness?: "unverified";
  /** …the buttons nothing but that reading supports (`applyUnknownPolicy`),
   * and the facts of a `HandClaim` nothing but it does */
  unverified?: { buttons: string[]; facts?: string[] };
  /** A delayed follow-up or another, later lock is reported for this kick. */
  postKickTiming?: boolean;
  /** The log shows the player pressed none of the row's cooldowns
   * (`provenNotPressed`). Absent = say only that no successful cast is logged.
   * Card wording only; never printed in the menu. */
  provenNotPressed?: true;
  /** Non-accusatory context belonging only to this menu event. */
  decisionEvidence?: DecisionEvidence[];
  /** Multiple distinct applications on this healer-lock chain. */
  repeatedControls?: string[];
  /** Decoded from prompt-only legacy archives. Never populated in production. */
  archivedDecisionSignals?: DecisionSignals;
  /** Display only. No current gameplay or audit decision reads this text. */
  decisionNotes?: string[];
  /** Trial only. Relative timestamps, never a continuous availability claim. */
  actionPoints?: ActionPoint[];
  /** Owner-only evidence, never an assertion about the intended recipient. */
  defensiveAttempts?: DefensiveAttempt[];
  /** Optional source evidence. Never a menu fact or a new finding. */
  ourBurstSources?: readonly BurstSource[];
  enemyBurstSources?: readonly BurstSource[];
  id: string;
  type: string; // "death" | "cd-waste" | ... (extensible)
  t: number; // seconds from combat start
  unitNames: string[];
  spell?: string;
  /**
   * Spell id (a string, consistent with the rest of the repo). Presentation only:
   * the UI looks it up in SPELL_ICONS_GENERATED to draw an icon. It goes **into
   * neither the prompt nor facts**, so it is not subject to gate audits — for a
   * multi-spell event (e.g. a chain of burst cooldowns) only the first is taken,
   * because the icon is an identifier, not an assertion.
   */
  spellId?: string;
  facts: Record<string, string>; // verifiable, formatted; the only values a finding may cite
  /**
   * The structured form of the facts that are free-text phrases (GH #229,
   * T383): `facts[k] === renderPhraseEn(factParts[k])`, so the desktop can
   * word the phrase in the UI language. Never read by the prompt builder.
   */
  factParts?: FactParts;
}
export interface RawFinding {
  eventIds: string[];
  severity: "high" | "med" | "low";
  category: string;
  title: string;
  explanation: string;
}
export interface Finding extends RawFinding {
  /** Output of the deep-dive round (automatic follow-up questioning): the
   * narration that passed the audit plus evidence chips (relative seconds,
   * clickable into the replay). */
  deepDive?: {
    text: string;
    chips: Array<{
      t: number;
      label: string;
      unitNames: string[];
      /** For the UI's icon lookup only (SPELL_ICONS_GENERATED); left empty for
       * entries with no single spell. */
      spellId?: string;
    }>;
  };
} // explanation is interpolated post-audit
export interface AuditResult {
  findings: Finding[];
  dropped: Array<{ finding: RawFinding; reason: string }>;
}
