import { createHash } from "node:crypto";

import { EVENT_LEGEND } from "@gladlog/analysis/src/analysis/coachingBatches";
import { isAttemptWindow } from "@gladlog/analysis/src/analysis/defensiveAttempts";
import { fmtFactTime } from "@gladlog/analysis/src/analysis/factFormat";
import { EVENT_MENU_HEADER } from "@gladlog/analysis/src/analysis/findingsCount";
import type {
  ActionPoint,
  BurstSource,
  DefensiveAttempt,
} from "@gladlog/analysis/src/analysis/types";

import { evidenceNotes } from "./evidenceNotes";
import { menuOf } from "./menuOf";

export const digest = (text: string) =>
  createHash("sha256").update(text).digest("hex");

// Stage from the last accepted arm. Restrict the delta to one conditional
// legend line. Reuse the renderer predicate and the interpolation menu parser.
export function stagePrompt(
  prompt: string,
  id: string,
  evidence?: {
    id: string;
    ourBurstSources: BurstSource[];
  }[],
  attempts?: { id: string; defensiveAttempts: DefensiveAttempt[] }[],
  windows?: {
    id: string;
    spell: string;
    deathS: number;
    points: ActionPoint[];
  }[],
) {
  const marker = "\n" + EVENT_LEGEND + "\n";
  const sections = prompt.split(marker);
  const before = sections[0].split("\n" + EVENT_MENU_HEADER + "\n");
  if (sections.length !== 2 || before.length !== 2)
    throw new Error("Ambiguous prompt boundaries");
  const block = before[1].trimEnd();
  const events = menuOf(block);
  if (
    block.trim() !== "(none)" &&
    (!events.length ||
      events.length !== block.split("\n").length ||
      new Set(events.map((e) => e.id)).size !== events.length)
  )
    throw new Error("Incomplete or duplicate menu");
  if (id === "kick-sources" && evidence) {
    const byId = new Map(events.map((e) => [e.id, e]));
    for (const row of evidence) {
      const e = byId.get(row.id);
      if (
        !e?.facts.ourBurst ||
        e.type !== "kick-eaten" ||
        e.ourBurstSources ||
        !row.ourBurstSources?.length
      )
        throw new Error("Invalid burst evidence " + row.id);
      e.ourBurstSources = row.ourBurstSources;
    }
  }
  if (id === "death-attempts") {
    const deaths = events.filter(isAttemptWindow);
    if (deaths.length !== (attempts?.length ?? 0))
      throw new Error("Incomplete death evidence");
    for (const [i, e] of deaths.entries()) {
      const row = attempts![i];
      if (row.id !== e.id || !Array.isArray(row.defensiveAttempts))
        throw new Error("Mismatched death evidence");
      e.defensiveAttempts = row.defensiveAttempts;
    }
  }
  if (id === "external-window") {
    const saves = events.filter((e) => e.type === "external-unused");
    if (saves.length !== (windows?.length ?? 0))
      throw new Error("Incomplete action window evidence");
    for (const [i, e] of saves.entries()) {
      const w = windows![i];
      if (
        w.id !== e.id ||
        w.spell !== e.facts.external ||
        !Number.isFinite(w.deathS) ||
        fmtFactTime(w.deathS) !== e.facts.t ||
        !Array.isArray(w.points)
      )
        throw new Error("Mismatched action window");
      e.t = w.deathS;
      e.actionPoints = w.points;
    }
  }
  const [note] = evidenceNotes(events, [id]);
  if (note && prompt.includes(note.instruction))
    throw new Error("Batch already active");
  const treatment = note
    ? sections[0] + marker + note.instruction + "\n" + sections[1]
    : prompt;
  return {
    treatment,
    controlHash: digest(prompt),
    treatmentHash: digest(treatment),
    bytes: Buffer.byteLength(treatment) - Buffer.byteLength(prompt),
    events: note?.eventIds ?? [],
    component: note?.component,
  };
}

// The generation driver records one receipt at response capture. A match ID
// alone cannot distinguish the two prompts for the same game.
export function verifyReceipt(
  receipt: {
    promptHash: string;
    responseHash: string;
    model: string;
    harness: string;
  },
  promptHash: string,
  raw: string,
) {
  if (
    receipt.promptHash !== promptHash ||
    receipt.responseHash !== digest(raw) ||
    !receipt.model?.trim() ||
    !receipt.harness?.trim()
  )
    throw new Error("Response provenance mismatch");
  return JSON.stringify([receipt.model, receipt.harness]);
}

export function reviewPassed(
  review: {
    evidence: string;
    reviewer: string;
    decisions: { ordinal: number; pass: boolean; reason: string }[];
  },
  evidence: string,
  ordinals: number[],
) {
  return (
    review.evidence === digest(evidence) &&
    !!review.reviewer?.trim() &&
    Array.isArray(review.decisions) &&
    review.decisions.length === ordinals.length &&
    ordinals.length > 0 &&
    ordinals.every((ordinal, i) => {
      const d = review.decisions[i];
      return d?.ordinal === ordinal && d.pass === true && !!d.reason?.trim();
    })
  );
}

// Validate the accepted snapshot, not just a directory name. A new trial
// must not inherit a rejected or subsequently edited treatment.
export function acceptedSnapshot(
  index: string,
  manifests: string[],
  plan: string,
  answers: string,
  review: string,
) {
  return digest(
    JSON.stringify([index, manifests.map(digest), plan, answers, review]),
  );
}
