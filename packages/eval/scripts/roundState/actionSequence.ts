import { OFF_GCD_SPELL_IDS } from "@gladlog/analysis/src/data/offGcdGenerated";
import { SHARED_CD_RACIAL_SPELL_IDS } from "@gladlog/analysis/src/data/racialAbilities";
import { isAllyCopyWallId } from "@gladlog/analysis/src/utils/allyCopyWall";
import { MEDALLION_SPELL_ID } from "@gladlog/analysis/src/utils/pvpTrinketUses";
import { isInstantCast } from "@gladlog/analysis/src/utils/spellMechanics";

import type { StepPayment } from "./actionPayment";
import { instantStepSource } from "./actionTiming";
import type { AlternativeConstraint as Gate } from "./alternatives";

export type RescueStep = {
  payment?: StepPayment;
  spellId: string;
  targetId: string;
  refs: string[];
  openInputs: string[];
  delaysMs: number[];
};
export type RescueChain = {
  actorId: string;
  breakId: string;
  atMs: number;
  removed: string[];
  step: RescueStep;
  observedDelayMs: number | null;
};

/** An observed-only rescue listing can be populated by a future cast.
 * Accept an independent opening proof only for this actor, skill and prefix.
 * Recipient, timing and control gates remain mandatory in exposeStep. */
export function selectedFollowUp(
  actor: string, id: string, ms: number, gates: readonly Gate[], target?: string,
): boolean {
  return gates.some((g) =>
    g.key === "cooldown" && g.state === "supported" &&
    (g.code === "opening-roster" || g.code === "arena-gate" ||
      (g.code === "elapsed" && target && target !== actor &&
        g.refs.includes("selection:opening-roster") &&
        g.refs.some((r) => /^ally-relative-line:[1-9][0-9]*:[^:]+$/.test(r) && r.split(":")[2] === target))) &&
    g.refs.includes(actor + "@" + ms + "/" + id) &&
    g.refs.includes("active-talent:" + id) && g.refs.includes("loadout:" + actor),
  );
}

// Local intervention: hold everything except the specified controls fixed.
// Delays measure deadline slack only. No claim about a later world state.
export function exposeStep(
  breakId: string,
  spellId: string,
  targetId: string,
  before: Gate[],
  allBlockingControlsRemoved: boolean,
  remainingMs: number,
  query?: { actorId: string; atMs: number; recheck?: (ms: number) => void },
): RescueStep | undefined {
  const instant = isInstantCast(spellId);
  const stamp = query && query.actorId + "@" + query.atMs + "/" + spellId;
  let source: ReturnType<typeof instantStepSource>;
  if (!instant) {
    if (!query || !stamp) return;
    const timing = before.find(g => g.key === "castTime");
    if (!timing?.required || timing.state !== "supported" ||
        timing.earliestFinishMs !== query.atMs || timing.latestFinishMs !== query.atMs) return;
    source = instantStepSource(spellId, query.actorId, query.atMs, timing.code, timing.refs);
    if (!source || (source !== "proc" && breakId !== MEDALLION_SPELL_ID)) return;
  }
  if (
    !allBlockingControlsRemoved ||
    before.some((g) => g.code === "actor-time-stop") ||
    remainingMs <= 0 ||
    !Number.isFinite(remainingMs) ||
    spellId === breakId ||
    (!OFF_GCD_SPELL_IDS.has(breakId) && !OFF_GCD_SPELL_IDS.has(spellId)) ||
    (breakId === MEDALLION_SPELL_ID &&
      SHARED_CD_RACIAL_SPELL_IDS.has(spellId)) ||
    (spellId === MEDALLION_SPELL_ID && SHARED_CD_RACIAL_SPELL_IDS.has(breakId))
  )
    return;
  if (!before.some((g) => g.key === "control" && g.state === "restricted"))
    return;
  const rest = before.filter((g) => g.key !== "control");
  if (
    ![
      "life",
      "cooldown",
      "school",
      "commitment",
      "castTime",
      "gcd",
      "resource",
    ].every((key) => rest.some((g) => g.key === key)) ||
    (!rest.some((g) => g.key === "reach") &&
      !["range", "sight"].every((key) => rest.some((g) => g.key === key))) ||
    rest.some(g => g.key !== "gcd" && (g.state === "restricted" ||
      (g.required !== false && g.state !== "supported")))
  )
    return;
  // Never substitute a timer for proof. Revisit the entire chain only
  // when the remaining obstacle is the subsequent action's GCD.
  for (const g of rest) {
    if (g.key !== "gcd" || (g.state !== "restricted" &&
        (g.required === false || g.state === "supported"))) continue;
    if (query && g.floor) query.recheck?.(g.floor.untilMs);
    else if (query && g.code === "gcd-control-release") query.recheck?.(query.atMs + 1);
    return;
  }
  return {
    spellId,
    targetId,
    refs: [
      ...new Set(before.flatMap((g) => g.refs)),
      ...(source ? [source + "-instant:" + stamp] : []),
    ],
    openInputs: rest.filter((g) => g.state === "unknown").map((g) => g.key),
    delaysMs: [0, 250, 500].filter((d) => d < remainingMs),
  };
}

export function observedPair(
  chain: Omit<RescueChain, "observedDelayMs">,
  actual: readonly {
    actorId: string;
    spellId: string;
    atMs: number;
    selectedTargetId: string | null;
    line: number | null;
  }[],
) {
  const rows = actual.filter(
    (p) => p.actorId === chain.actorId && p.atMs >= chain.atMs,
  );
  for (let i = 0; i + 1 < rows.length; i++) {
    const one = rows[i]!,
      two = rows[i + 1]!;
    if (
      one.spellId !== chain.breakId ||
      two.spellId !== chain.step.spellId ||
      (two.selectedTargetId !== chain.step.targetId &&
        !(
          two.selectedTargetId === null && chain.step.targetId === chain.actorId
        ))
    )
      continue;
    if (
      two.atMs > one.atMs ||
      (two.atMs === one.atMs &&
        one.line !== null &&
        two.line !== null &&
        one.line < two.line)
    )
      return two.atMs - one.atMs;
  }
  return null;
}

export type Replacement = {
  actorId: string;
  targetId: string;
  atMs: number;
  original: string;
  line: number;
  substitute: string;
  refs: string[];
  openInputs: string[];
};

// Exchange only an actual, targeted instant for another instant at that
// input slot. The lost effect of the original button must not be retained.
export function replaceAtPress(
  actual: {
    actorId: string;
    spellId: string;
    selectedTargetId: string | null;
    atMs: number;
    line: number | null;
  },
  proposed: {
    actorId: string;
    targetId: string;
    spellId: string | null;
    kind: string;
  },
  gates: Gate[],
): Replacement | undefined {
  if (
    !proposed.spellId ||
    actual.actorId !== proposed.actorId ||
    actual.selectedTargetId !== proposed.targetId ||
    actual.spellId === proposed.spellId ||
    actual.line === null ||
    isAllyCopyWallId(actual.spellId) ||
    !isInstantCast(actual.spellId) ||
    !isInstantCast(proposed.spellId) ||
    !["heal", "defensive"].includes(proposed.kind)
  )
    return;
  if (
    ![
      "control",
      "cooldown",
      "life",
      "castTime",
      "school",
      "commitment",
      "gcd",
      "resource",
    ].every((k) => gates.some((g) => g.key === k)) ||
    (!gates.some((g) => g.key === "reach") &&
      !["range", "sight"].every((key) => gates.some((g) => g.key === key))) ||
    gates.some(
      (g) =>
        g.state === "restricted" ||
        (g.state === "unknown" && g.required !== false),
    )
  )
    return;
  return {
    actorId: actual.actorId,
    targetId: proposed.targetId,
    atMs: actual.atMs,
    original: actual.spellId,
    line: actual.line,
    substitute: proposed.spellId,
    refs: [...new Set(gates.flatMap((g) => g.refs))],
    openInputs: gates.filter((g) => g.state === "unknown").map((g) => g.key),
  };
}
