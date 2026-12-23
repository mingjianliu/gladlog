import { ensureAnalysisData } from "@gladlog/analysis";
import {
  CRISIS_BREAK_PRESS_IDS,
  CRISIS_EXTERNAL_IDS,
  CRISIS_MOBILITY_PRESS_IDS,
  CRISIS_PROTECTIVE_ANSWER_IDS,
  crisisDecisionPoints,
  type DecisionPoint,
  kiteAttribution,
  RESPONSE_PRE_MS,
  RESPONSE_WINDOW_MS,
  schoolShareCoveredBy,
} from "@gladlog/analysis/src/analysis/crisisDecisionPoints";
import { abilityProfile, NON_RESCUE_HEAL_CAST_IDS } from "@gladlog/analysis/src/data/abilityProfile";
import {
  breakRemovesCc,
  CC_BREAK_CAST_IDS,
} from "@gladlog/analysis/src/data/ccBreakAbilities";
import { NO_COOLDOWN_ROW_BUTTON_IDS } from "@gladlog/analysis/src/data/noCooldownRowButtons";
import { ON_GCD_SPELL_IDS } from "@gladlog/analysis/src/data/offGcdGenerated";
import { allyTargetKind } from "@gladlog/analysis/src/data/spellAllyTargetKind";
import { getEnglishSpellName } from "@gladlog/analysis/src/data/spellEffectData";
import { upperBound } from "@gladlog/analysis/src/utils/binarySearch";
import { isButtonPress } from "@gladlog/analysis/src/utils/castCommitSpans";
import {
  COMPANION_CAST_ROW_MS,
  companionTriggerOf,
  filterRealPresses,
  isFormReshiftCast,
} from "@gladlog/analysis/src/utils/castPress";
import { controlRestrictsSpell } from "@gladlog/analysis/src/utils/controlLifecycle";
import { CD_INSTANT_SLACK_S, isHealerSpec } from "@gladlog/analysis/src/utils/cooldowns";
import { LOCK_LATE_OVERRIDE_BUFFS } from "@gladlog/analysis/src/utils/lockLateOverride";
import { logInstantOf } from "@gladlog/analysis/src/utils/logEra";
import { analyzeMitigationTiming } from "@gladlog/analysis/src/utils/mitigationTiming";
import { INTERP_MAX_GAP_MS } from "@gladlog/analysis/src/utils/positionSampling";
import { isAutomaticCastRow } from "@gladlog/analysis/src/utils/pressRow";
import { MEDALLION_SPELL_ID } from "@gladlog/analysis/src/utils/pvpTrinketUses";
import { makeReplayCooldown } from "@gladlog/analysis/src/utils/replayCooldown";
import { pastPositionAt } from "@gladlog/analysis/src/utils/replayPosition";
import {
  buildRescueState,
  isAutomaticRoundEffect,
  stasisCastKind,
} from "@gladlog/analysis/src/utils/rescueState";
import { healthSample, ownSamples } from "@gladlog/analysis/src/utils/roundSamples";
import { roundState } from "@gladlog/analysis/src/utils/roundState";
import {
  auraHoldsInPlace,
  auraTakesControl,
  isInstantCast,
} from "@gladlog/analysis/src/utils/spellMechanics";
import {
  type AtomicArenaCombat,
  CombatUnitPowerType,
  type ICombatUnit,
  type ISpellEvent,
  LogEvent,
} from "@gladlog/parser-compat";

import { splitTeams } from "../../src/explore/storeAccess";
import { actionFeasibility } from "../../src/quality/actionFeasibility";
import {
  forEachContext,
  type IContext,
  listContextFiles,
} from "../verify/rounds";
import { isMainScan } from "../verify/scan";
import { type AreaReceipt, areaReceipt } from "./actionAreaReceipt";
import { breakLedger, medallionRemovesControl } from "./actionBreak";
import { buildActionChannel } from "./actionChannel";
import { verifyActionEvidence } from "./actionControls";
import { buildActionCooldown, historyClock } from "./actionCooldown";
import { type DirectHealRepeat, directHealRepeats, separateStarts } from "./actionDirectCasts";
import effects from "./actionEffects.json";
import { executionFacts } from "./actionExecution";
import { buildActionGcd } from "./actionGcd";
import { gcdBudget } from "./actionGcdBudget";
import { type GcdFloor, recoverySamples, sampleRecovery } from "./actionGcdFloor";
import { replacementGcdGates } from "./actionGcdReplacement";
import { buildHostileAnchor } from "./actionHostile";
import { balanceFormGate, balanceFormTransitions, selfIntervention } from "./actionIntent";
import { actionLife } from "./actionLife";
import { overrideIndex } from "./actionOverrideFacts";
import { buildStepPayment } from "./actionPayment";
import { buildActionReach, reviewCastEndpoints } from "./actionReach";
import { buildActorTimeStop, recipientControlIds } from "./actionRecipient";
import { buildActionResource } from "./actionResource";
import {
  exposeStep,
  observedPair,
  replaceAtPress,
  type Replacement,
  type RescueChain,
  type RescueStep,
  selectedFollowUp,
} from "./actionSequence";
import { swiftmendRechecks } from "./actionSwiftmend";
import { buildActionTiming } from "./actionTiming";
import { invocationBar } from "./actionTriggered";
import { type Evidence, evidence } from "./confidence";
import { mechanismFacts } from "./mechanismFacts";
import { refusalChecks } from "./refusalChecks";

type Kind = "heal" | "defensive" | "break-control" | "mobility" | "move";
type Read = "supported" | "restricted" | "unknown";
type Status = "observed" | "conditional" | "hypothesis" | "blocked" | "unknown";
type Candidate = {
  actorId: string;
  targetId: string;
  spellId: string | null;
  label: string;
  kind: Kind;
};
type LethalSample = Extract<ReturnType<ReturnType<typeof actionLife>>, { lethal: unknown }>["lethal"];
export type AlternativeConstraint = {
  lethal?: LethalSample;
  floor?: GcdFloor;
  /** Diagnostic only, never a permission or a target selection. */
  areaGap?: string;
  footprint?: {
    centre: "caster" | "unit" | "ground";
    effect: string;
    radius: number;
    cast: number | null;
    distance: number | null;
    lineOfSight: boolean | null;
    actorAgeMs: number | null;
    targetAgeMs: number | null;
  };
  earliestFinishMs?: number | null;
  latestFinishMs?: number | null;
  code?: string;
  key: string;
  state: Read;
  reason: string;
  refs: string[];
  required?: boolean;
};
type Actual = {
  actorId: string;
  selectedTargetId: string | null;
  spellId: string;
  label: string;
  atMs: number;
  line: number | null;
  evidence: Evidence;
};
export type AlternativeOption = Candidate & {
  firstLethal?: LethalSample;
  /** Diagnostic only. Snapshot gates are distinct from whole-window status. */
  medallion?: {
    atMs: number;
    button: ReturnType<typeof actionFeasibility> | "observed";
    removal: Read;
    followUp: "conditional" | "unknown" | "prerequisite-unmet" | "root-only";
    firstFollowUpOnlyGapMs: number | null;
  };
  castEndpointReview?: ReturnType<typeof reviewCastEndpoints>;
  status: Status;
  firstEvidenceMs: number | null;
  firstObservedMs: number | null;
  implicitSelfLine?: number;
  areaReceipt?: AreaReceipt;
  gcdBudget?: ReturnType<typeof gcdBudget>;
  snapshotMs: number | null;
  constraints: AlternativeConstraint[];
  blockingCounts: Record<string, number>;
  gcdFloorSamples?: (GcdFloor & { atMs: number })[];
  gapSets?: { firstMs: number; keys: string[]; slots: number }[];
  unresolvedSamples?: { ms: number; code: string; otherMissing: string[] }[];
  priorSchoolCoveragePct: number | null;
  evidence: Evidence;
  localChange: {
    controlIds: string[];
    observedControlEndMs: number | null;
    newlyUnblockedSpellIds: string[];
    observedSeparationYards: number | null;
    observedOwnSeparationYards: number | null;
    observedEnemySeparationYards: number | null;
  } | null;
};
export type AlternativeWindow = {
  anchorMs: number;
  fromMs: number;
  toMs: number;
  targetId: string;
  cause: "crisis" | "death";
  hpPct: number | null;
  actual: Actual[];
  /** Recorded delivery lines excluded from independent player inputs. */
  invokedLines?: number[];
  directHealRepeats?: DirectHealRepeat[];
  options: AlternativeOption[];
  chains?: RescueChain[];
  replacements?: Replacement[];
  existingResponse: DecisionPoint["responses"] | null;
  pressure: {
    damageInLast2sPct: number | null;
    attackers: number | null;
    enemyBurst: boolean | null;
  };
  evidence: Evidence;
};

type Replay = ReturnType<typeof roundState>;
type Frame = ReturnType<Replay["at"]>;
type Rescue = ReturnType<typeof buildRescueState>;
export type ActionActor = {
  breaks: ReturnType<typeof breakLedger>;
  timeStop: ReturnType<typeof buildActorTimeStop>;
  channel: ReturnType<typeof buildActionChannel>;
  life: ReturnType<typeof actionLife>;
  hostile?: ReturnType<typeof buildHostileAnchor>;
  cooldown: ReturnType<typeof buildActionCooldown>;
  gcd: ReturnType<typeof buildActionGcd>;
  clock: ReturnType<typeof historyClock>;
  resource?: ReturnType<typeof buildActionResource>;
  timing: ReturnType<typeof buildActionTiming>;
  unit: ICombatUnit;
  presses: ISpellEvent[];
  recorded?: ISpellEvent[];
  ticks?: [ISpellEvent, ISpellEvent][];
};
type Picked = {
  followUpChecks?: number[];
  steps?: RescueStep[];
  atMs: number;
  constraints: AlternativeConstraint[];
  localChange: AlternativeOption["localChange"];
};

const SCAN_STEP_MS = 500;
const stamp = (actor: string, at: number, spell?: string | null) =>
  `${actor}@${at}${spell ? "/" + spell : ""}`;
const raw = (line: number | null | undefined) =>
  line == null ? [] : [`L${line}`];
const refsOf = (values: AlternativeConstraint[]) => [
  ...new Set(values.flatMap((v) => v.refs)),
];
function check(
  key: string,
  state: Read,
  reason: string,
  refs: string[],
  required = true,
  code?: string,
): AlternativeConstraint {
  return { key, state, reason, refs, required, ...(code && { code }) };
}
export function alternativeConstraintStatus(
  constraints: AlternativeConstraint[],
) {
  return actionFeasibility(constraints);
}

export function spellKind(spell: string, same: boolean): Kind | null {
  const kind = inventoryKind(spell, same);
  return kind === "heal" && NON_RESCUE_HEAL_CAST_IDS.has(spell) ? null : kind;
}

function inventoryKind(spell: string, same: boolean): Kind | null {
  if (
    same &&
    (CRISIS_BREAK_PRESS_IDS.has(spell) || CC_BREAK_CAST_IDS.has(spell))
  )
    return "break-control";
  if (
    CRISIS_MOBILITY_PRESS_IDS.has(spell) &&
    (same || allyTargetKind(spell) === "unit")
  )
    return "mobility";
  const profile = abilityProfile(spell);
  if (same ? profile.healsSelf : profile.healsOthers && profile.reachesAlly)
    return "heal";
  if (
    (same || profile.reachesAlly) &&
    (profile.mitigationPct !== undefined ||
      profile.absorbs ||
      profile.healingReceivedPct !== undefined ||
      profile.immuneSchools ||
      CRISIS_EXTERNAL_IDS.has(spell) ||
      (same && CRISIS_PROTECTIVE_ANSWER_IDS.has(spell)))
  )
    return "defensive";
  return null;
}

function realPresses(unit: ICombatUnit, start: number, end: number) {
  const rows = unit.spellCastEvents.filter(
    (row) =>
      row.srcUnitId === unit.id &&
      row.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
      row.timestamp >= start &&
      row.timestamp <= end &&
      (isButtonPress(row.spellId) ||
        NO_COOLDOWN_ROW_BUTTON_IDS.has(row.spellId)) &&
      !isAutomaticCastRow(row),
  );
  // Preserve the historical observation inventory for paired replay.
  // A delivered spell can be real without being a second player input.
  const ticks: [ISpellEvent, ISpellEvent][] = [];
  const recorded = filterRealPresses(rows, (a, b) => ticks.push([a, b]))
    .filter((row) => stasisCastKind(unit, row, "review") === "cast")
    .sort(
      (a, b) =>
        a.timestamp - b.timestamp ||
        (a.logLine.lineIndex ?? 0) - (b.logLine.lineIndex ?? 0),
    );
  if (unit.spec !== "263") return { presses: recorded, recorded, rows, ticks };
  const inside = (e: { logLine: { timestamp: number } }) =>
    e.logLine.timestamp >= start && e.logLine.timestamp <= end;
  const scoped = { ...unit, spellCastEvents: unit.spellCastEvents.filter(inside),
    auraEvents: unit.auraEvents.filter(inside) };
  const bars = (unit.castStartEvents ?? []).filter(inside);
  const presses = recorded.filter(row => !invocationBar(scoped, row, bars));
  return { presses, recorded, rows, ticks };
}

export function reviewSeparateStarts(
  actors: Pick<ActionActor, "unit" | "ticks">[], start: number, end: number,
  failures: ReturnType<IContext["rawStreams"]>["castFailed"], lines: readonly string[], clock: ActionActor["clock"],
) {
  return actors.flatMap(({ unit, ticks }) => separateStarts(
    unit, ticks ?? realPresses(unit, start, end).ticks, start, end, failures, lines, clock,
  )).sort((a, b) => a.success.line - b.success.line);
}

type DirectHealHistory = Pick<ReturnType<typeof realPresses>, "rows" | "recorded">;

export function reviewDirectHealWindow(
  input: Omit<Parameters<typeof directHealRepeats>[0], "unit" | "rows" | "recorded"> & {
    endMs: number;
    options: readonly Pick<AlternativeOption, "kind" | "actorId" | "spellId" | "targetId">[];
  },
  histories: Map<string, DirectHealHistory>,
) {
  return input.team.flatMap(unit => {
    if (!unit.castStartEvents?.length || !unit.healOut.length) return [];
    let actor = histories.get(unit.id);
    if (!actor) {
      actor = realPresses(unit, input.roundStart, input.endMs);
      histories.set(unit.id, actor);
    }
    return directHealRepeats({
      ...input, unit, rows: actor.rows, recorded: actor.recorded,
    }).filter(pair => input.options.some(o => o.kind === "heal" && o.actorId === pair.actorId &&
      o.spellId === pair.spellId && o.targetId === pair.second.targetId));
  });
}

// Baseline comparator for the historical companion/GCD tests. New
// decisions use the timestamp-clipped actionGcd reader instead.
export function actionHistory(unit: ICombatUnit, start: number, end: number) {
  const { presses, recorded, rows } = realPresses(unit, start, end);
  const gcdRows = presses.filter((row) => ON_GCD_SPELL_IDS.has(row.spellId));
  // Germination's real button has no SpellCooldowns row. The matched
  // Rejuvenation companion still witnesses GCD use, never another press.
  // Wait for both lines, even when the companion was logged first.
  const untimed = presses.filter((p) =>
    NO_COOLDOWN_ROW_BUTTON_IDS.has(p.spellId),
  );
  if (untimed.length) {
    for (const row of rows) {
      if (!ON_GCD_SPELL_IDS.has(row.spellId) || !isInstantCast(row.spellId))
        continue;
      const trigger = companionTriggerOf(row, rows);
      if (
        !trigger ||
        !NO_COOLDOWN_ROW_BUTTON_IDS.has(trigger.spellId) ||
        !row.destUnitId ||
        row.destUnitId !== trigger.destUnitId ||
        Math.abs(trigger.timestamp - row.timestamp) > COMPANION_CAST_ROW_MS ||
        !untimed.some(
          (p) =>
            p.spellId === trigger.spellId && p.timestamp === trigger.timestamp,
        )
      )
        continue;
      gcdRows.push({
        ...row,
        timestamp: Math.max(row.timestamp, trigger.timestamp),
      });
    }
    gcdRows.sort((a, b) => a.timestamp - b.timestamp);
  }
  return { presses, recorded, gcdRows };
}

function geometryChecks(
  rescue: Rescue,
  second: number,
  option: Candidate,
  ms: number,
  liveSkill: boolean,
  reach: ReturnType<typeof buildActionReach>,
) {
  return reach.withRecipient(option, ms, () =>
    spatialChecks(rescue, second, option, ms, liveSkill, reach));
}

function spatialChecks(
  rescue: Rescue,
  second: number,
  option: Candidate,
  ms: number,
  liveSkill: boolean,
  reach: ReturnType<typeof buildActionReach>,
) {
  const extra = reach.spatial(option, ms, liveSkill);
  if (extra) return extra;
  if (option.actorId === option.targetId)
    return [
      check("reach", "supported", "Self target", [
        stamp(option.actorId, ms, option.spellId),
      ]),
    ];
  const ref = [
    stamp(option.actorId, ms, option.spellId),
    stamp(option.targetId, ms),
  ];
  if (allyTargetKind(option.spellId!) !== "unit")
    return [
      check("reach", "unknown", "Unmodeled targeting or area footprint", ref, true, "unmodeled-target"),
    ];
  if (!liveSkill)
    return [
      check(
        "reach",
        "unknown",
        "Button and ally application are not represented in the live rescue model",
        ref,
        true,
        "missing-rescue-model",
      ),
    ];
  const r = rescue.inspect(
    second,
    "live",
    option.actorId,
    option.spellId!,
    option.targetId,
  );
  const p = r.positionEvidence;
  ref.push(...raw(r.actorSample.line), ...raw(r.targetSample.line));
  const inside =
    r.distance !== null && r.nominal !== null && r.distance <= r.nominal;
  const rangeReason =
    r.distance !== null
      ? `Sample distance ${r.distance.toFixed(1)} yd; nominal ${r.nominal ?? "?"} yd`
      : (p.rangeReason ?? "No sampled pair");
  const pending = reach.directGate(option, ms);
  return [
    ...(pending ? [pending] : []),
    check(
      "range",
      r.outOfRange
        ? "restricted"
        : inside && !p.rangeConflict
          ? "supported"
          : "unknown",
      rangeReason,
      ref,
    ),
    check(
      "sight",
      r.geometry === "sample-open"
        ? "supported"
        : r.geometry === "sample-obstacle"
          ? "restricted"
          : "unknown",
      r.geometry === "unknown"
        ? (p.sightReason ?? "Unmapped sight")
        : r.geometry,
      ref,
    ),
  ];
}

function castChecks(
  fr: Frame,
  option: Candidate,
  actor: ActionActor,
  ms: number,
  deadline: number,
  past: ISpellEvent | undefined,
  gcd: ReturnType<ActionActor["gcd"]>,
) {
  const id = option.spellId!;
  const facts = fr.facts(option.actorId);
  const f = facts.vitals;
  const options: AlternativeConstraint[] = [];
  const active = facts.cast;
  const key = [stamp(option.actorId, ms, id)];
  const parallel = actor.channel(id, option.targetId, ms, deadline, active);
  options.push(parallel.commitment);
  options.push(gcd);
  const costs = past?.powerCosts?.filter((p) => p.cost > 0) ?? [];
  const lower = costs.find((cost) =>
    f.powers.some((p) => p.type === cost.type && p.current < cost.cost),
  );
  const availableMana = lower && f.powers.find((p) => p.type === lower.type)?.current;
  const discount = costs.length === 1 && lower?.type === CombatUnitPowerType.Mana && availableMana !== undefined
    ? actor.resource?.(id, ms, f, lower.cost, availableMana)
    : undefined;
  options.push(
    check(
      "resource",
      discount ? "supported" : "unknown",
      discount ? "The observed Surge of Light charge prices Shadow Mend below sampled Mana"
        : lower
        ? "Sampled resource is below this spell's last observed cost; altered cost and regeneration are unproven"
        : costs.length
          ? "Last observed cost does not establish the cost at this instant"
          : "No applicable cost witness",
      [...key, ...raw(past?.logLine.lineIndex), ...raw(f.sampleLine), ...(discount ?? [])],
      Boolean(lower),
      lower && !discount ? "below-prior-cost" : undefined,
    ),
  );
  options.push(parallel.timing ?? actor.timing(id, ms, deadline, option.targetId));
  return options;
}

function lifeCheck(life: ReturnType<ActionActor["life"]>, refs: string[]) {
  const lethal = "lethal" in life ? life.lethal : undefined;
  if (lethal) refs = [...refs, ...raw(lethal.killLine)];
  return {
    ...check("life", life.state, life.reason,
      life.since == null ? refs : [...refs, "history:" + life.since]),
    ...(lethal ? { lethal } : {}),
    ...(life.code ? { code: life.code } : {}),
  };
}

function movementCheck(frame: Frame, targetId: string, ms: number, actor: ActionActor) {
  const facts = frame.facts(targetId);
  const target = facts.vitals;
  const life = actor.life(ms, [[targetId, target]]);
  const stasis = actor.timeStop.at(null, ms);
  const moveRef = [stamp(targetId, ms), ...raw(target.sampleLine)];
  const anchors = facts.control.active.filter(
    (c) => auraHoldsInPlace(c.id) || auraTakesControl(c.id) === true,
  );
  return [
    lifeCheck(life, moveRef),
    check(
      "movement-control",
      anchors.length ? "restricted" : stasis || !facts.position.past.point ? "unknown" : "supported",
      [
        ...anchors.map((c) => c.name),
        ...(stasis ? ["Time Stop may still prevent movement"] : []),
      ].join(", ") || "No modeled movement restriction",
      [...moveRef, ...anchors.flatMap((x) => raw(x.fromLine)), ...raw(stasis?.logLine.lineIndex)],
    ),
    check(
      "path",
      "unknown",
      "Position samples do not prove a reachable path, facing, movement input or opponent response",
      moveRef,
    ),
  ];
}

function breakable(id: string, auraId: string) {
  if (id === MEDALLION_SPELL_ID)
    return medallionRemovesControl(auraId);
  return breakRemovesCc(id, auraId);
}

function inspect(
  frameAt: (ms: number) => Frame,
  actor: ActionActor,
  option: Candidate,
  ms: number,
  deadline: number,
  startMs: number,
  rescue: Rescue,
  known: boolean,
  reach: ReturnType<typeof buildActionReach>,
  following: () => { option: Candidate; pick: Picked }[],
  refused: ReturnType<IContext["rawStreams"]>["castFailed"],
): Picked {
  const frame = frameAt(ms);
  if (!option.spellId)
    return {
      atMs: ms,
      localChange: null,
      constraints: movementCheck(frame, option.targetId, ms, actor),
    };
  const id = option.spellId;
  const key = [stamp(option.actorId, ms, id), stamp(option.targetId, ms)];
  const instant = (ms - startMs) / 1000;
  const actorFacts = frame.facts(option.actorId);
  const a = actorFacts.vitals, t = frame.facts(option.targetId).vitals;
  const restrictions = actorFacts.control;
  const control = frame.canPress(option.actorId, id, option.targetId);
  const same = option.targetId === option.actorId;
  let past: ISpellEvent | undefined;
  for (const press of actor.presses) {
    if (press.timestamp >= ms) break;
    if (press.spellId === id) past = press;
  }
  const stasis = actor.timeStop.at(id, ms);
  const possibleControls = restrictions.active.filter(
    (c) => controlRestrictsSpell(c.id, actor.unit, id, same) === undefined,
  );
  const tails = actor.breaks.extendedAt(ms).filter((tail) =>
    !restrictions.active.some((c) => c.id === tail.id) &&
    controlRestrictsSpell(tail.id, actor.unit, id, same) !== false);
  const failure = refused.find(
    (r) =>
      r.unitGuid === option.actorId &&
      String(r.spellId) === id &&
      Math.round(r.tSeconds * 1000) === ms - startMs,
  );
  const controlReasons = [
    ...control.blockers.map((c) => c.name || c.id),
    ...(tails.length ? ["A witnessed duration modifier may extend control past its ordinary limit"] : []),
    ...(possibleControls.length ? ["Spell-specific control restriction unresolved"] : []),
    ...(stasis ? ["The actor may still be frozen by Time Stop or in its event batch"] : []),
  ];
  const controlGate = check(
    "control",
    control.blockers.length
      ? "restricted"
      : stasis || possibleControls.length || tails.length ? "unknown" : "supported",
    controlReasons.join(", ") || "No modeled spell-blocking control",
    [
      ...key,
      ...tails.flatMap((tail) => tail.refs),
      ...[...control.blockers, ...possibleControls].flatMap((c) => raw(c.fromLine)),
      ...raw(stasis?.logLine.lineIndex),
    ],
  );
  if (stasis) controlGate.code = "actor-time-stop";
  const gcd = actor.gcd.atRelease(id, ms, actor.clock(ms), () =>
    frameAt(ms - 1).canPress(option.actorId, id, option.targetId).blockers.filter(
      (b) => !control.blockers.some((c) => c.fromLine === b.fromLine),
    ),
  );
  const constraints: AlternativeConstraint[] = [
    lifeCheck(
      actor.life(ms, [[option.actorId, a], [option.targetId, t]]),
      [...key, ...raw(a.sampleLine), ...raw(t.sampleLine)],
    ),
    actor.cooldown(id, ms, control.cd, past, option.targetId),
    controlGate,
    check(
      "school",
      control.locked
        ? "restricted"
        : restrictions.locks.length && abilityProfile(id).school === undefined
          ? "unknown"
          : "supported",
      control.locked
        ? "Active matching school lock"
        : "No modeled matching school lock",
      [...key, ...restrictions.locks.flatMap((l) => raw(l.line))],
    ),
    ...geometryChecks(rescue, instant, option, ms, known, reach),
    ...castChecks(frame, option, actor, ms, deadline, past, gcd),
  ];
  if (same) {
    if (id === "22842") {
      const form = balanceFormGate(actor.unit, ms, actor.clock(ms));
      if (form) constraints.push(form);
    }
    for (const gate of selfIntervention(id, option.kind, key[0]!)) {
      constraints.push(gate.code === "hostile-anchor"
        ? (actor.hostile?.at(id, ms) ?? gate) : gate);
    }
  }
  if (failure)
    constraints.push(
      check(
        "cast-refusal",
        "restricted",
        `The actor's same spell failed at this instant: ${failure.reason}; selection is unknown`,
        key,
      ),
    );
  if (option.kind !== "break-control")
    return { atMs: ms, constraints, localChange: null };
  const removed = restrictions.active.filter((x) => breakable(id, x.id));
  const remained = restrictions.active.filter((x) => !removed.includes(x));
  const steps: RescueStep[] = [];
  const followUpChecks: number[] = [];
  if (removed.length) {
    for (const { option: p, pick } of following()) {
      const spell = p.spellId!;
      const onSelf = p.actorId === p.targetId;
      const allowed =
        remained.every(
          (c) =>
            controlRestrictsSpell(c.id, actor.unit, spell, onSelf) === false,
        ) &&
        removed.some(
          (c) =>
            controlRestrictsSpell(c.id, actor.unit, spell, onSelf) === true,
        );
      const step = exposeStep(
        id,
        spell,
        p.targetId,
        pick.constraints,
        allowed,
        deadline - ms,
        { actorId: p.actorId, atMs: ms, recheck: at => followUpChecks.push(at) },
      );
      if (step) steps.push(step);
    }
  }
  const next = [...new Set(steps.map((step) => step.spellId))];
  const since = actor.clock(ms);
  const presence = { sampleMs: a.sampleMs, sampleLine: a.sampleLine, controls: restrictions.active };
  const clear = actor.breaks.clearAt(ms, since, presence);
  const roots = !clear && !next.length && actor.breaks.rootsOnlyAt(ms, since, presence);
  constraints.push(
    clear ? {
      ...check(
        "break-mechanic",
        "restricted",
        "No recorded control to remove in the continuous control ledger; other uses of the button are not evaluated here",
        [...key, ...clear],
      ),
      code: "no-control-to-remove",
    } : check(
      "break-mechanic",
      removed.length ? "supported" : "unknown",
      removed.length
        ? "Active controls match this button's removal mechanism"
        : "No proven active removable control",
      [...key, ...removed.flatMap((c) => raw(c.fromLine))],
    ),
  );
  constraints.push(
    roots ? {
      ...check(
        "follow-up",
        "restricted",
        "Roots alone cannot block an instant button in the control model. Movement and reaching a new position are separate interventions",
        [...key, ...roots],
      ),
      code: "root-only-follow-up",
    } : check(
      "follow-up",
      "unknown",
      next.length
        ? "Removing those controls exposes the listed instant buttons; their following input, queue, and effect are unobserved"
        : "No independently evidenced follow-up in the unchanged snapshot",
      key,
      next.length === 0,
    ),
  );
  return {
    atMs: ms,
    constraints,
    steps,
    followUpChecks,
    localChange: removed.length
      ? {
          controlIds: [...new Set(removed.map((x) => x.id))],
          observedControlEndMs: null,
          newlyUnblockedSpellIds: [...new Set(next)],
          observedSeparationYards: null,
          observedOwnSeparationYards: null,
          observedEnemySeparationYards: null,
        }
      : null,
  };
}

// The raw selection stays null. This binds an activation to its caster,
// without inferring a heal, its amount or a recipient of a triggered effect.
const selfCasts = new Set(effects.implicitSelfCasts);
export function observedPress<T extends Pick<Actual, "actorId" | "spellId" | "selectedTargetId" | "line">>(
  option: Omit<Candidate, "label">, actual: readonly T[],
) {
  return actual.find(
    (a) =>
      a.actorId === option.actorId &&
      a.spellId === option.spellId &&
      (a.selectedTargetId === option.targetId ||
        (option.actorId === option.targetId &&
          !a.selectedTargetId &&
          (option.kind !== "heal" ||
            (a.line !== null && selfCasts.has(a.spellId))))),
  );
}

/** Preserve co-occurrence. Solving A at one time and B at another
 * cannot establish an action. Only unresolved, unrestricted slots enter. */
export function gapSets(picks: readonly Picked[]) {
  const unique = new Map<string, { firstMs: number; keys: string[]; slots: number }>();
  for (const p of picks) {
    if (alternativeConstraintStatus(p.constraints) !== "unknown") continue;
    const keys = [...new Set(p.constraints
      .filter((c) => c.state === "unknown" && c.required !== false)
      .map((c) => c.key))].sort();
    const id = JSON.stringify(keys);
    const row = unique.get(id);
    if (row) {
      row.slots++;
      row.firstMs = Math.min(row.firstMs, p.atMs);
    } else unique.set(id, { firstMs: p.atMs, keys, slots: 1 });
  }
  return [...unique.values()].sort((a, b) => a.firstMs - b.firstMs);
}

// Project the finished snapshot. Never borrow a later step, observed press
// or measured control end to prove that the button could be used earlier.
export function medallionLayers(
  option: Pick<AlternativeOption, "kind" | "spellId" | "snapshotMs" | "firstObservedMs" | "constraints" | "gapSets" | "localChange">,
): AlternativeOption["medallion"] {
  const { kind, spellId, snapshotMs, constraints, localChange } = option;
  if (kind !== "break-control" || spellId !== MEDALLION_SPELL_ID || snapshotMs === null)
    return;
  const gates = constraints.filter(c => c.key !== "break-mechanic" && c.key !== "follow-up");
  const complete = ["life", "cooldown", "control", "school", "reach", "commitment", "gcd", "resource", "castTime"]
    .every(key => gates.some(c => c.key === key));
  const state = actionFeasibility(gates);
  // The same press can already have started its cooldown in this frame.
  const button = option.firstObservedMs === snapshotMs ? "observed"
    : !complete && state === "conditional" ? "unknown" : state;
  const removal = constraints.find(c => c.key === "break-mechanic")?.state ?? "unknown";
  const step = constraints.find(c => c.key === "follow-up");
  // inspect keeps follow-up.state unknown even for exposed steps: the
  // second input and delivery are unobserved. Only a waived requirement
  // AND concrete control/step IDs support a hypothetical follow-up.
  const followUp = (button !== "conditional" && button !== "observed") || removal !== "supported"
    ? "prerequisite-unmet"
    : step?.code === "root-only-follow-up" ? "root-only"
    : step?.required === false && step.state !== "restricted" &&
        localChange?.controlIds.length && localChange.newlyUnblockedSpellIds.length
      ? "conditional" : "unknown";
  // gapSets contains sorted, unrestricted but unresolved slots only.
  const gap = option.gapSets?.find(g => g.keys.length === 1 && g.keys[0] === "follow-up");
  return { atMs: snapshotMs, button, removal, followUp, firstFollowUpOnlyGapMs: gap?.firstMs ?? null };
}

function finishOption(
  option: Candidate,
  picks: Picked[],
  actual: Actual[],
  toMs: number,
  movement: ReturnType<typeof kiteAttribution>,
  point: DecisionPoint | null,
  reviewAt: (at: number) => Frame,
  receipt?: AreaReceipt,
): AlternativeOption {
  const actualPress = receipt
    ? actual.find((p) => p.line === receipt.pressLine)
    : observedPress(option, actual);
  const first = picks.find(
    (p) => alternativeConstraintStatus(p.constraints) === "conditional",
  );
  const unknowns = picks.filter(
    (p) => alternativeConstraintStatus(p.constraints) === "unknown",
  );
  const unknown =
    unknowns.find(
      (p) =>
        p.localChange !== null ||
        (option.kind === "move" &&
          p.constraints.some(
            (c) => c.key === "movement-control" && c.state === "supported",
          )),
    ) ?? unknowns[0];
  const representative = first ?? unknown ?? picks[0];
  const constraints = representative?.constraints ?? [];
  const blockingCounts: Record<string, number> = {};
  let firstLethal: LethalSample | undefined;
  for (const pick of picks)
    for (const c of pick.constraints)
      if (c.state === "restricted") {
        blockingCounts[c.key] = (blockingCounts[c.key] ?? 0) + 1;
        firstLethal ??= c.lethal;
      }
  const firstObservedMs = actualPress?.atMs ?? null;
  const firstEvidenceMs =
    first && firstObservedMs !== null
      ? Math.min(first.atMs, firstObservedMs)
      : (first?.atMs ?? firstObservedMs);
  const moved =
    option.kind === "move" || option.kind === "mobility" ? movement : null;
  const status: Status = actualPress
    ? "observed"
    : first
      ? "conditional"
      : picks.length && !unknown
        ? "blocked"
        : option.kind === "move" &&
            constraints.some(
              (c) => c.key === "movement-control" && c.state === "supported",
            )
          ? "hypothesis"
          : "unknown";
  const selectedMs = representative?.atMs ?? null;
  const source = status === "observed" ? "raw-press" : "live-round-state";
  const basis =
    actualPress?.evidence ??
    evidence(
      status === "conditional" || status === "blocked"
        ? "bounded"
        : status === "hypothesis"
          ? "hypothesis"
          : "unknown",
      source,
      status === "conditional"
        ? "First sampled slot where modeled prerequisites agree; missing inputs and changed downstream events remain open"
        : status === "blocked"
          ? "Every sampled slot has a restriction, potentially from different reasons"
          : status === "hypothesis"
            ? "Observed position supports a movement idea; a new path or damage outcome is unknown"
            : "At least one prerequisite is unknown in each remaining sampled slot",
      selectedMs === null
        ? []
        : [
            stamp(option.actorId, selectedMs, option.spellId),
            ...refsOf(constraints),
          ],
    );
  let localChange = representative?.localChange ?? null;
  if (localChange && selectedMs !== null) {
    // The measured end is from review only; it cannot make a press feasible
    // earlier. Pair by source and opening, and preserve an absent endpoint.
    const live = reviewAt(selectedMs).facts(option.actorId).control.active;
    const ends = live
      .filter((c) => localChange!.controlIds.includes(c.id))
      .map((c) => c.to);
    const measured = ends.length === 1 ? ends[0] : null;
    localChange = {
      ...localChange,
      observedControlEndMs: measured !== null ? Math.min(toMs, measured) : null,
    };
  }
  if (moved && (option.kind === "move" || actualPress))
    localChange = {
      controlIds: [],
      observedControlEndMs: null,
      newlyUnblockedSpellIds: [],
      observedSeparationYards: moved.gain,
      observedOwnSeparationYards: moved.ownerGain,
      observedEnemySeparationYards: moved.attackerGain,
    };
  const schools =
    option.spellId && abilityProfile(option.spellId).immuneSchools;
  const coverage =
    schools && point ? schoolShareCoveredBy(point, schools) : null;
  // Preserve evidence at earlier samples when the representative moves.
  const gcdFloorSamples = recoverySamples(picks);
  return {
    ...option,
    ...(gcdFloorSamples.length ? { gcdFloorSamples } : {}),
    ...(status === "unknown" ? { gapSets: gapSets(unknowns) } : {}),
    ...(status === "unknown" &&
    constraints.some((c) => c.key === "cooldown" && c.state === "unknown")
      ? {
          unresolvedSamples: unknowns.map((p) => ({
            ms: p.atMs,
            code:
              p.constraints.find((c) => c.key === "cooldown")?.code ?? "other",
            otherMissing: p.constraints
              .filter(
                (c) =>
                  c.state === "unknown" &&
                  c.key !== "cooldown" &&
                  c.required !== false,
              )
              .map((c) => c.key),
          })),
        }
      : {}),
    status,
    firstEvidenceMs,
    firstObservedMs,
    ...(receipt ? { areaReceipt: receipt } : {}),
    ...(!receipt && option.kind === "heal" && actualPress?.selectedTargetId === null &&
        actualPress.line !== null ? { implicitSelfLine: actualPress.line } : {}),
    priorSchoolCoveragePct:
      coverage === null ? null : Math.round(coverage * 100),
    snapshotMs: selectedMs,
    constraints,
    blockingCounts,
    ...(firstLethal ? { firstLethal } : {}),
    evidence: basis,
    localChange,
  };
}

function witness(row: ISpellEvent): Actual {
  const { srcUnitId, destUnitId, spellId, timestamp, logLine } = row;
  return {
    actorId: srcUnitId,
    selectedTargetId:
      destUnitId && !/^0+$/.test(destUnitId) ? destUnitId : null,
    spellId,
    atMs: timestamp,
    line: logLine.lineIndex ?? null,
    label: getEnglishSpellName(spellId, row.spellName),
    evidence: evidence(
      "observed",
      "spell-cast-success",
      "Successful press in historical log; selection alone is not the effect recipient",
      [stamp(srcUnitId, timestamp, spellId), ...raw(logLine.lineIndex)],
    ),
  };
}

// Independent negative controls: at t-1 ms, the live reader should not
// exclude a real press about to succeed. This post-pass does not feed picks.
function verifyActualPresses(
  combat: AtomicArenaCombat,
  actors: Map<string, ActionActor>,
  options: ReadonlySet<string>,
) {
  const counts: Record<string, number> = {};
  const conflicts: {
    actor: string;
    spell: string;
    ms: number;
    code: string;
    line: number | null;
    refs: string[];
    context: string;
  }[] = [];
  for (const [actor, a] of actors) {
    const previous = new Map<string, ISpellEvent>();
    const reads = makeReplayCooldown(combat, a.unit);
    for (const press of a.presses) {
      const id = press.spellId;
      if (!options.has(actor + "/" + id)) continue;
      const ms = press.timestamp - 1;
      const prior = previous.get(id);
      previous.set(id, press);
      if (ms <= combat.startTime || (prior && prior.timestamp >= ms)) continue;
      const read = reads(ms, "live").find((r) => r.id === id);
      const out = a.cooldown(id, ms, read, prior, press.destUnitId || actor);
      const code = out.code ?? "other";
      const key = code + "/" + out.state;
      counts[key] = (counts[key] ?? 0) + 1;
      if (out.state === "restricted")
        conflicts.push({
          actor,
          spell: id,
          ms,
          code,
          line: press.logLine.lineIndex ?? null,
          refs: out.refs,
          // Classification is retrospective only. Keep every contradiction
          // visible, including state changes in the final millisecond.
          context: isFormReshiftCast(a.unit, press)
            ? "form-reshift"
            : (code === "override-ended" ||
                  code === "override-base-observed") &&
                a.unit.auraEvents.some(
                  (e) =>
                    e.srcUnitId === actor &&
                    e.destUnitId === actor &&
                    LOCK_LATE_OVERRIDE_BUFFS[id]?.includes(e.spellId) &&
                    (e.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
                      e.logLine.event === LogEvent.SPELL_AURA_REFRESH) &&
                    e.timestamp === press.timestamp &&
                    e.logLine.lineIndex != null &&
                    press.logLine.lineIndex != null &&
                    e.logLine.lineIndex < press.logLine.lineIndex,
                )
              ? "grant-before-success-same-ms"
              : "unexplained",
        });
    }
  }
  return { counts, conflicts };
}
function isFollowUp(origin: Candidate, other: Candidate, proc = false) {
  return (
    other.actorId === origin.actorId &&
    other.kind !== "break-control" &&
    other.spellId !== null &&
    (proc || isInstantCast(other.spellId))
  );
}

// A fresh observation may open a short slot between scans, for example
// immediately after a control ends and before the next GCD. Schedule a
// recheck only when an input returns. Frame reads still decide feasibility.
export function observationRecoveries(unit: ICombatUnit, endMs: number) {
  const rows = ownSamples(unit);
  const health: number[] = [];
  const position: number[] = [];
  let previousMs = -Infinity;
  let hadHealth = false;
  let hadPosition = false;
  for (const [i, row] of rows.entries()) {
    const ms = row.timestamp;
    if (ms > endMs) break;
    // Like vitalTimeline, use the final sample in each millisecond.
    if (rows[i + 1]?.timestamp === ms) continue;
    const gap = ms - previousMs > INTERP_MAX_GAP_MS;
    previousMs = ms;
    const hp = healthSample(unit, rows, i, "live", endMs).hpRatio !== null;
    const pos = pastPositionAt(ms, row).state === "fresh";
    if (hp && (gap || !hadHealth)) health.push(ms);
    if (pos && (gap || !hadPosition)) position.push(ms);
    hadHealth = hp;
    hadPosition = pos;
  }
  return { health, position };
}

/** The common grid is immutable. Recovery times are scoped to the actor
 * and the action being tested, including the second step of a chain. */
export function actionSamples(
  grid: number[],
  toMs: number,
  option: Candidate,
  choices: Candidate[],
  cooldowns: (ms: number) => readonly { id: string; readyMs: number | null; recheckMs?: number }[],
  nextGcdCheck: (ms: number) => number | null,
  recoveries?: ReadonlyMap<string, ReturnType<typeof observationRecoveries>>,
  expandedReadyMs?: (id: string, ms: number) => number | null,
  nextHasteCheck?: (ms: number) => number | null,
  confirmedHasteChecks?: (fromMs: number, toMs: number) => number[],
  nextActiveCheck?: (ms: number) => number | null,
  passiveChecks?: (ms: number) => number[],
) {
  if (!grid.length) return grid;
  const ids = new Set([option.spellId]);
  const units = new Set([option.actorId, option.targetId]);
  if (option.kind === "break-control")
    for (const other of choices)
      if (other.spellId && isFollowUp(option, other)) {
        ids.add(other.spellId);
        units.add(other.targetId);
      }
  const samples = new Set(grid);
  const include = (times: number[]) => {
    // GCD and press readers see a strict prefix. Recheck after the sample
    // batch so an input in that same millisecond is also visible.
    for (const observedMs of times) {
      const ms = observedMs + 1;
      if (ms >= grid[0]! && ms < toMs && Number.isInteger(ms)) samples.add(ms);
    }
  };
  for (const unit of units) {
    const observed = recoveries?.get(unit);
    if (!observed) continue;
    include(observed.health);
    if (option.kind === "move" || units.size > 1) include(observed.position);
  }
  for (const ms of samples) {
    if (!option.spellId) break;
    const add = (t: number | null) => {
      if (t !== null && Number.isInteger(t) && t > ms && t < toMs)
        samples.add(t);
    };
    add(nextGcdCheck(ms));
    if (nextHasteCheck) add(nextHasteCheck(ms));
    if ((nextActiveCheck || passiveChecks) && [...ids].some((id) => id && ON_GCD_SPELL_IDS.has(id))) {
      if (nextActiveCheck) add(nextActiveCheck(ms));
      if (passiveChecks) for (const at of passiveChecks(ms)) add(at);
    }
    const timers = cooldowns(ms);
    for (const id of ids) {
      if (!id) continue;
      const row = timers.find((cd) => cd.id === id);
      if (row?.recheckMs != null) {
        add(row.recheckMs - CD_INSTANT_SLACK_S * 1000);
        add(row.recheckMs);
      }
      const ready = row ? row.readyMs : expandedReadyMs?.(id, ms);
      if (ready != null) {
        // Probe the start of the existing instant allowance, never assume
        // it applies (inferred reductions may require the exact return).
        add(ready - CD_INSTANT_SLACK_S * 1000);
        add(ready);
      }
    }
  }
  // Post-confirmation points stay private to a button on the GCD or a
  // break whose same-actor follow-up can use that clock. Preserve the
  // original schedule and always re-evaluate the full prefix there.
  if (confirmedHasteChecks && [...ids].some((id) => id && ON_GCD_SPELL_IDS.has(id))) {
    for (const t of confirmedHasteChecks(grid[0]!, toMs))
      if (Number.isInteger(t) && t >= grid[0]! && t < toMs) samples.add(t);
  }
  return [...samples].sort((a, b) => a - b);
}

// A break is self-targeted, but a possible second step can be for the
// ally in danger. Only the actor and potential recipients schedule checks.
// Their samples can come from spell events and never grant clearance.
export function observationHistories(
  actorId: string,
  targets: readonly Pick<Candidate, "actorId" | "targetId">[],
  observations: ReadonlyMap<string, {
    samples: readonly number[];
    casts: readonly number[];
    releases: readonly number[];
  }>,
) {
  const own = observations.get(actorId)!;
  const histories = [own.samples, own.casts];
  const recipients = new Set([actorId]);
  for (const candidate of targets) {
    if (candidate.actorId !== actorId || recipients.has(candidate.targetId)) continue;
    recipients.add(candidate.targetId);
    const target = observations.get(candidate.targetId)!;
    histories.push(target.samples, target.releases);
  }
  return histories;
}

const sampledInputs = new Set(["life", "commitment", "gcd", "range", "sight", "reach"]);
const eligibilityCodes = new Set(["unit-recipient-control", "area-recipient-control"]);

/** A stale-to-fresh transition alone misses short openings between two
 * fresh readings. Only revisit unresolved slots with a sampled gap. A
 * new observation schedules a strict-prefix query, never grants clearance.
 * Do not use the time of the next event to infer a slot before it. */
export function observationSlot(
  picks: readonly Picked[],
  toMs: number,
  histories: readonly (readonly number[])[],
  evaluate: (at: number) => Picked,
): Picked | undefined {
  if (!picks.length || picks.some((p) =>
    alternativeConstraintStatus(p.constraints) === "conditional")) return;
  const breaking = picks[0]!.constraints.some((c) => c.key === "break-mechanic");
  let scanUntil = -Infinity;
  for (const p of picks) {
    if (breaking && !(p.localChange?.controlIds.length &&
      p.constraints.some((c) => c.key === "break-mechanic" && c.state === "supported"))) continue;
    if (!p.constraints.every((c) =>
      c.required === false || c.state === "supported" || sampledInputs.has(c.key) ||
      (breaking && c.key === "follow-up") ||
      (c.key === "target" && eligibilityCodes.has(c.code ?? "")))) continue;
    if (alternativeConstraintStatus(p.constraints) === "unknown") {
      scanUntil = toMs;
      break;
    }
    // A later lethal reading used to be an unresolved life input. Preserve
    // its earlier observation probes only if no other gate blocked that slot.
    const life = p.constraints.find(c => c.key === "life" && c.state === "restricted");
    if (life?.lethal && !p.constraints.some(c => c !== life && c.state === "restricted"))
      scanUntil = Math.max(scanUntil, Math.min(toMs, life.lethal.hitMs));
  }
  if (scanUntil <= picks[0]!.atMs) return;
  const scanned = new Set(picks.map((p) => p.atMs));
  const times = new Set<number>();
  for (const rows of histories) {
    for (let i = upperBound(rows, picks[0]!.atMs - 1); i < rows.length; i++) {
      const at = rows[i]! + 1;
      if (at >= scanUntil) break;
      if (Number.isInteger(at) && !scanned.has(at)) times.add(at);
    }
  }
  for (const at of [...times].sort((a, b) => a - b)) {
    const pick = evaluate(at);
    // Rebuild both steps from the same prefix. A later ally position
    // cannot be paired with a control that has already ended.
    if (breaking && (!pick.localChange?.controlIds.length || !pick.steps?.length)) continue;
    if (alternativeConstraintStatus(pick.constraints) === "conditional")
      return pick;
  }
}

export function analyzeAlternatives(c: Pick<IContext, "legacy" | "rawLines" | "rawStreams" | "roundEndAt" | "start">,
  { reviewEndpoints = false } = {},
): {
  startMs: number;
  endMs: number;
  windows: AlternativeWindow[];
  cacheReads?: { hits: number; misses: number };
  mitigation?: ReturnType<typeof analyzeMitigationTiming>;
  actionChecks?: ReturnType<typeof verifyActionEvidence> & { refusals: ReturnType<typeof refusalChecks> };
  pressChecks?: ReturnType<typeof verifyActualPresses>;
} {
  const combat = { ...c.legacy, rawLines: c.rawLines } as AtomicArenaCombat;
  const { friends, enemies } = splitTeams(c.legacy);
  const startMs = c.start;
  if (!friends.length || !enemies.length)
    return { startMs, endMs: c.roundEndAt, windows: [] };
  const streams = c.rawStreams();
  const attempts = streams.available ? streams.castFailed : null;
  const r = roundState(combat, friends, enemies, undefined, streams);
  const endMs = Math.min(c.roundEndAt, startMs + Math.round(r.duration * 1000));
  const clock = historyClock(startMs, c.rawLines);
  const life = actionLife(combat.units, clock, startMs, combat.rawLines);
  const actors = new Map(
    [...friends, ...enemies].map((u) => [
      u.id,
      {
        unit: u,
        life,
        breaks: breakLedger(u, startMs, combat.units),
        timeStop: buildActorTimeStop(u, startMs, combat.units),
        channel: buildActionChannel(combat, u, attempts, clock),
        hostile: buildHostileAnchor(combat, u, attempts, true),
        ...realPresses(u, startMs, endMs),
        cooldown: buildActionCooldown(combat, u, clock, attempts ?? undefined),
        clock,
        gcd: buildActionGcd(u, startMs, endMs, attempts, combat),
        resource: buildActionResource(u, combat, clock),
        timing: buildActionTiming(combat, u, clock),
      },
    ]),
  );
  const recoveries = new Map(
    [...friends, ...enemies].map((u) => [u.id, observationRecoveries(u, endMs)]),
  );
  const observations = new Map(
    [...actors].map(([id, { unit }]) => [
      id,
      {
        samples: ownSamples(unit).map((row) => row.timestamp),
        releases: unit.auraEvents
          .filter((row) => row.destUnitId === id && recipientControlIds.includes(row.spellId) &&
            row.logLine.event === LogEvent.SPELL_AURA_REMOVED)
          .map((row) => row.timestamp).sort((a, b) => a - b),
        casts: unit.spellCastEvents
          .filter((row) => row.srcUnitId === id)
          .map((row) => row.timestamp)
          .sort((a, b) => a - b),
      },
    ]),
  );
  const marks = r.players
    .flatMap((p) => {
      const { unit } = actors.get(p.id)!;
      const crises = crisisDecisionPoints(
        unit,
        combat,
        isHealerSpec(unit.spec) ? "healer" : "dps",
      ).filter((d) => d.dangerous && d.tMs >= startMs && d.tMs < endMs);
      return [
        ...crises.map((d) => ({
          p,
          at: d.tMs,
          d,
          line: null as number | null,
        })),
        ...unit.deathRecords
          .filter(
            (death) => death.timestamp >= startMs && death.timestamp <= endMs,
          )
          .map((death) => ({
            p,
            at: death.timestamp,
            d: null,
            line: death.lineIndex ?? null,
          })),
      ];
    })
    .sort((a, b) => a.at - b.at || a.p.id.localeCompare(b.p.id));
  let cacheHits = 0,
    cacheMisses = 0;
  // Both independent audits cover the original button inventory, even if
  // a purported heal is retired from the counterfactual menu.
  const retiredHealKeys = new Set<string>();
  const priceStep = buildStepPayment(combat, clock);
  const windows = marks.map(({ p, at, d, line }): AlternativeWindow => {
    const fromMs = Math.max(
      startMs,
      at - (d ? RESPONSE_PRE_MS : RESPONSE_WINDOW_MS),
    );
    const death = r.deaths.find(
      (death) =>
        r.players[death.i]?.id === p.id &&
        startMs + Math.round(death.t * 1000) >= at,
    );
    const toMs = d
      ? Math.min(
          endMs,
          at + RESPONSE_WINDOW_MS,
          death ? startMs + Math.round(death.t * 1000) : endMs,
        )
      : at;
    // A per-window memo shares identical time/visibility requests across spells
    // without retaining all snapshots for the entire round.
    const memo = new Map<string, Frame>();
    function frame(ms: number, mode: "live" | "review" = "live") {
      const key = `${mode}:${ms}`;
      const past = memo.get(key);
      if (past) {
        cacheHits++;
        return past;
      }
      cacheMisses++;
      const value = r.at((ms - startMs) / 1000, mode);
      memo.set(key, value);
      return value;
    }
    const rescue = buildRescueState(combat, {
      ...r,
      at: (s, m = "live") => frame(startMs + Math.round(s * 1000), m),
    });
    const reach = buildActionReach(combat, rescue, clock);
    const allies = r.players.filter((x) => x.side === p.side);
    const recorded = allies
      .flatMap((ally) =>
        actors
          .get(ally.id)!
          .recorded.filter(
            (row) => row.timestamp >= fromMs && row.timestamp < toMs,
          )
          .map(witness),
      )
      .sort((a, b) => a.atMs - b.atMs || (a.line ?? 0) - (b.line ?? 0));
    const invokedLines: number[] = [];
    const actual = recorded.filter(event => {
      const actor = actors.get(event.actorId)!;
      if (event.line == null || actor.recorded === actor.presses ||
          actor.presses.some(row => row.logLine.lineIndex === event.line)) return true;
      invokedLines.push(event.line);
      return false;
    });
    const timeline = new Set([fromMs, at, toMs - 1]);
    for (let ms = fromMs; ms < toMs; ms += SCAN_STEP_MS) timeline.add(ms);
    // Only shared transitions may extend the common scan. Iterating a Set
    // also visits inserted times, so a private cooldown here could leak a
    // second generation of samples into every other button's result.
    for (const ms of timeline) {
      if (ms < fromMs || ms >= toMs) continue;
      const f = frame(ms, "review");
      for (const ally of allies) {
        const u = f.facts(ally.id);
        const transitions = [
          ...u.control.active.map((x) => x.to),
          ...u.control.locks.map((x) => x.to),
          u.cast?.to,
        ];
        for (const t of transitions)
          if (t != null && Number.isInteger(t) && t > ms && t < toMs)
            timeline.add(t);
      }
    }
    const times = [...timeline]
      .filter((ms) => ms >= fromMs && ms < toMs)
      .sort((a, b) => a - b);
    const choices: Candidate[] = [];
    for (const ally of allies) {
      const unit = actors.get(ally.id)!;
      const sampled = frame(Math.max(fromMs, toMs - 1)).facts(ally.id);
      const ids = new Set([
        ...sampled.cooldowns.map((x) => x.id),
        ...unit.recorded
          .filter((row) => row.timestamp < toMs)
          .map((row) => row.spellId),
        ...rescue
          .spells(
            ally.id,
            (Math.max(fromMs, toMs - 1) - startMs) / 1000,
            "live",
          )
          .filter((s) => !s.observedOnly)
          .map((s) => s.id),
      ]);
      for (const spellId of ids) {
        if (isAutomaticRoundEffect(spellId)) continue;
        const kind = spellKind(spellId, ally.id === p.id);
        if (!kind && NON_RESCUE_HEAL_CAST_IDS.has(spellId) &&
            inventoryKind(spellId, ally.id === p.id) === "heal")
          retiredHealKeys.add(ally.id + "/" + spellId);
        if (kind)
          choices.push({
            actorId: ally.id,
            targetId: p.id,
            spellId,
            label: getEnglishSpellName(spellId, spellId),
            kind,
          });
        if (ally.id !== p.id && spellKind(spellId, true) === "break-control")
          choices.push({
            actorId: ally.id,
            targetId: ally.id,
            spellId,
            label: getEnglishSpellName(spellId, spellId),
            kind: "break-control",
          });
      }
    }
    choices.push({
      actorId: p.id,
      targetId: p.id,
      spellId: null,
      label: "Change position",
      kind: "move",
    });
    const team = p.side === 0 ? friends : enemies;
    const opponents = p.side === 0 ? enemies : friends;
    const victim = team.find((u) => u.id === p.id)!;
    const attackers = new Set(
      victim.damageIn
        .filter((hit) => hit.timestamp >= fromMs && hit.timestamp < toMs)
        .map((hit) => combat.units[hit.srcUnitId]?.ownerId ?? hit.srcUnitId),
    );
    const movement = kiteAttribution(
      victim,
      opponents.filter((a) => attackers.has(a.id)),
      fromMs,
      toMs - 1,
      toMs - 1,
    );
    const inventory = new Map<string, Set<string>>();
    function known(option: Candidate, ms: number) {
      const id = option.actorId;
      const key = id + "@" + ms;
      let spells = inventory.get(key);
      if (!spells) {
        spells = new Set(
          rescue
            .spells(id, (ms - startMs) / 1000, "live")
            .filter((s) => !s.observedOnly)
            .map((s) => s.id),
        );
        inventory.set(key, spells);
      }
      return spells.has(option.spellId ?? "");
    }
    // A break may legitimately depend on an instant follow-up's recovery.
    // Inspect both prerequisites at the same millisecond, without feeding
    // the break's private samples back into the follow-up's own verdict.
    const ordinary = new Map<Candidate, Map<number, Picked>>();
    function evaluate(option: Candidate, ms: number): Picked {
      let reads = ordinary.get(option);
      if (!reads) {
        reads = new Map();
        ordinary.set(option, reads);
      }
      const cached = reads.get(ms);
      if (cached) return cached;
      const pick = inspect(
        frame,
        actors.get(option.actorId)!,
        option,
        ms,
        toMs,
        startMs,
        rescue,
        known(option, ms),
        reach,
        () =>
          choices.flatMap((p) => {
            if (!isFollowUp(option, p, true)) return [];
            const timing = actors.get(option.actorId)!.timing;
            const possibleInstant = timing.hasPriorOpening(p.spellId!, ms) ||
              (option.spellId === MEDALLION_SPELL_ID && timing.canCheckMedallionStep(p.spellId!, ms));
            if (!isFollowUp(option, p, possibleInstant)) return [];
            const pick = evaluate(p, ms);
            return p.actorId === p.targetId || known(p, ms) ||
              selectedFollowUp(p.actorId, p.spellId!, ms, pick.constraints, p.targetId)
              ? [{ option: p, pick }]
              : [];
          }),
        streams.castFailed,
      );
      reads.set(ms, pick);
      return pick;
    }
    const chains: RescueChain[] = [];
    const options = choices.map((option) => {
      const actor = actors.get(option.actorId)!;
      const samples = actionSamples(
        times,
        toMs,
        option,
        choices,
        (ms) => frame(ms, "review").facts(option.actorId).cooldowns,
        actor.gcd.nextCheckMs,
        recoveries,
        actor.cooldown.expandedReadyMs,
        actor.gcd.nextHasteCheckMs,
        actor.gcd.confirmedHasteChecks,
        actor.gcd.nextActiveCheckMs,
        actor.gcd.passiveChecksMs,
      );
      const targets = option.kind === "break-control"
        ? choices.filter((p) => isFollowUp(option, p, true))
        : [option];
      const openings = targets.flatMap((p) =>
        p.spellId ? actor.timing.procTimes(p.spellId, fromMs, toMs) : []);
      if (openings.length) {
        const merged = new Set([...samples, ...openings]);
        samples.splice(0, samples.length, ...[...merged].sort((a, b) => a - b));
      }
      if (option.kind === "defensive" && option.actorId === option.targetId &&
          option.spellId && actor.hostile) {
        const extra = actor.hostile.times(option.spellId, fromMs, toMs);
        if (extra.length) {
          const merged = new Set([...samples, ...extra]);
          samples.splice(0, samples.length, ...[...merged].sort((a, b) => a - b));
        }
      }
      // A short enemy control or an early Time Stop release can change
      // eligibility between grid points. Re-read after the event batch.
      const transitions = option.kind === "break-control"
        ? [actor.breaks.observations, actor.timeStop.releases]
        : [actor.timeStop.releases];
      if (targets.some(p => p.spellId === "22842")) transitions.push(balanceFormTransitions(actor.unit));
      if (transitions.some((rows) => rows.length)) {
        const times = new Set(samples);
        for (const rows of transitions) {
          for (const at of rows) {
            if (at >= toMs) break;
            if (at >= fromMs && at + 1 < toMs) times.add(at + 1);
          }
        }
        samples.splice(0, samples.length, ...[...times].sort((a, b) => a - b));
      }
      const rechecks = targets.flatMap((p) => {
        const recipient = combat.units[p.targetId];
        return p.spellId === "18562" && recipient
          ? swiftmendRechecks(actor.unit, recipient, samples, toMs, clock)
          : [];
      });
      if (rechecks.length) {
        const merged = new Set([...samples, ...rechecks]);
        samples.splice(0, samples.length, ...[...merged].sort((a, b) => a - b));
      }
      const queries = sampleRecovery(samples, toMs, (ms) => evaluate(option, ms));
      if (option.spellId && !observedPress(option, actual)) {
        const histories = observationHistories(option.actorId, targets, observations);
        const recovered = observationSlot(queries, toMs, histories, (ms) => evaluate(option, ms));
        if (recovered) {
          queries.push(recovered);
          queries.sort((a, b) => a.atMs - b.atMs);
        }
      }
      if (option.kind === "break-control") {
        const seen = new Set<string>();
        for (const q of queries) {
          if (
            !q.steps?.length ||
            alternativeConstraintStatus(q.constraints) !== "conditional" ||
            !q.localChange
          )
            continue;
          for (const step of q.steps) {
            const key = step.spellId + "/" + step.targetId;
            if (seen.has(key)) continue;
            seen.add(key);
            const plan = {
              actorId: option.actorId,
              breakId: option.spellId!,
              atMs: q.atMs,
              removed: q.localChange.controlIds,
              step: priceStep(actor.unit, step, q.atMs, option.spellId!),
            };
            chains.push({
              ...plan,
              observedDelayMs: observedPair(plan, actual),
            });
          }
        }
      }
      // Retrospective binding only. Never feed delivery into a live query.
      const receipt = !observedPress(option, actual) && option.actorId !== option.targetId
        ? areaReceipt(option.spellId, actor.unit, actors.get(option.targetId)!.unit, actual, toMs, team, combat.rawLines, combat)
        : undefined;
      const result = finishOption(option, queries, actual, toMs, movement, d,
        (ms) => frame(ms, "review"), receipt);
      const id = option.spellId;
      if (result.status === "unknown" && id) {
        const budget = gcdBudget(queries, (ms) => actor.gcd.catalogueGap(id, ms));
        if (budget) result.gcdBudget = budget;
      }
      const layers = medallionLayers(result);
      if (layers) result.medallion = layers;
      return result;

    });
    // A separate review pass. Never let the observed action add a
    // sample or alter what was classified in the main window.
    const replacements: Replacement[] = [];
    for (const pressed of actual) {
      const ms = pressed.atMs - 1;
      if (
        ms < fromMs ||
        !isInstantCast(pressed.spellId) ||
        pressed.selectedTargetId !== p.id ||
        pressed.line === null
      )
        continue;
      const own = actors.get(pressed.actorId)!;
      const catalog = rescue.spells(
        pressed.actorId,
        (ms - startMs) / 1000,
        "live",
      );
      for (const candidate of choices) {
        const id = candidate.spellId;
        if (
          !id ||
          candidate.actorId !== pressed.actorId ||
          candidate.targetId !== p.id ||
          id === pressed.spellId ||
          !isInstantCast(id) ||
          !["heal", "defensive"].includes(candidate.kind)
        )
          continue;
        const known = catalog.some((s) => s.id === id && !s.observedOnly);
        if (
          !known &&
          !own.presses.some((r) => r.spellId === id && r.timestamp < ms)
        )
          continue;
        const q = inspect(
          frame,
          own,
          candidate,
          ms,
          toMs,
          startMs,
          rescue,
          known,
          reach,
          () => [],
          streams.castFailed,
        );
        const swap = replaceAtPress(
          pressed,
          candidate,
          replacementGcdGates(own, pressed, candidate, q.constraints),
        );
        if (swap) replacements.push(swap);
      }
    }
    // After selection and replacement checks. Never resample a live option
    // from a future position, or upgrade eligibility using an estimated end.
    if (reviewEndpoints) {
      for (const option of options) {
        const review = reviewCastEndpoints(option, toMs, (ms) =>
          geometryChecks(rescue, (ms - startMs) / 1000, option, ms, known(option, ms), reach));
        if (review) option.castEndpointReview = review;
      }
    }
    // The recovered inputs are window-review evidence. No candidate, slot,
    // chain or replacement reads this collection.
    const direct = reviewDirectHealWindow({
      team, options, rawLines: c.rawLines, roundStart: startMs, endMs,
      fromMs, toMs, clock, failures: streams.castFailed,
    }, actors);
    return {
      replacements,
      chains,
      anchorMs: at,
      fromMs,
      toMs,
      targetId: p.id,
      cause: d ? "crisis" : "death",
      hpPct: d?.hpPct ?? null,
      existingResponse: d?.responses ?? null,
      pressure: {
        damageInLast2sPct: d ? Math.round(d.dmg2s * 100) : null,
        attackers: d?.attackers2s ?? null,
        enemyBurst: d?.enemyBurst ?? null,
      },
      actual: recorded,
      ...(direct.length ? { directHealRepeats: direct } : {}),
      ...(invokedLines.length ? { invokedLines } : {}),
      options,
      evidence: evidence(
        d ? "derived" : "observed",
        d ? "crisisDecisionPoints" : "death-record",
        d
          ? "Shared dangerous-crisis crossing on the rendered health grid"
          : "Recorded death, options evaluated before this instant",
        [stamp(p.id, at), ...raw(line)],
      ),
    };
  });
  const auditKeys = new Set(windows.flatMap(w => w.options.map(o => o.actorId + "/" + o.spellId)));
  for (const key of retiredHealKeys) auditKeys.add(key);
  return {
    startMs,
    endMs,
    windows,
    pressChecks: verifyActualPresses(combat, actors, auditKeys),
    cacheReads: { hits: cacheHits, misses: cacheMisses },
    mitigation: analyzeMitigationTiming(combat, {
      players: [...friends, ...enemies],
      endMs,
      includeEstimates: false,
    }),
    actionChecks: {
      ...verifyActionEvidence(
        combat,
        actors,
        auditKeys,
        streams.castFailed,
        buildActionReach(combat, buildRescueState(combat, r), clock),
        reviewSeparateStarts([...actors.values()], startMs, endMs, streams.castFailed, c.rawLines, clock),
      ),
      refusals: refusalChecks(combat, actors, attempts, friends, enemies, endMs),
    },
  };
}

if (isMainScan(import.meta.url)) {
  await ensureAnalysisData();
  const args = process.argv.slice(2);
  const [capture, fileNos] = args.filter(a => a !== "--facts");
  if (!capture)
    throw new Error(
      "Usage: alternatives.ts <capture> [comma-separated file numbers] [--facts]",
    );
  const wanted = fileNos ? new Set(fileNos.split(",").map(Number)) : undefined;
  const files = listContextFiles(capture).filter(
    (f) => !wanted || wanted.has(f.fileNo),
  );
  if (!files.length) throw new Error("No alternatives capture views");
  const unmapped: string[] = [];
  forEachContext(
    capture,
    files,
    (c) => {
      const result = analyzeAlternatives(c, { reviewEndpoints: true });
      const facts = args.includes("--facts") ? mechanismFacts(
        { ...c.legacy, rawLines: c.rawLines } as AtomicArenaCombat, result.windows,
      ) : undefined;
      const stream = facts && c.rawStreams();
      const edges = stream ? overrideIndex(logInstantOf(c.legacy as AtomicArenaCombat, c.start)) : undefined;
      const executions = stream && Object.values((c.legacy as AtomicArenaCombat).units)
        .filter(u => u.id.startsWith("Player-"))
        .flatMap(u => executionFacts(u, c.start, c.roundEndAt,
          stream.available ? stream.castFailed : null, edges));
      console.log(
        JSON.stringify({
          where: c.where,
          round: c.roundKey,
          ...result, facts, executions,
        }),
      );
    },
    unmapped,
  );
  if (unmapped.length) throw new Error(unmapped.join("\n"));
}
