import {
  AtomicArenaCombat,
  CombatUnitSpec,
  ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";

import { saveCoversPressureOn } from "../analysis/candidates/cooldownTiming";
import { MITIGATION_TABLE } from "../data/mitigationData";
import { getEnglishSpellName } from "../data/spellEffectData";
import { isNoWallButtonOf } from "./auraMasteryBranch";
import {
  cannotCastIntervalsForSpells,
  controlLetsPress,
  pressBlockedIntervalsForSpells,
  type RoundUnits,
} from "./cannotCastIntervals";
import { isFormReshiftCast, isNoPressRow } from "./castPress";
import { IPlayerCCTrinketSummary } from "./ccTrinketAnalysis";
import {
  lockoutDebuffStopsPressAtDeath,
  playerTalentIdSets,
} from "./cooldowns";
import {
  auraOnlyActivationSeconds,
  castRecovery,
  CD_INSTANT_SLACK_S,
  type cdAvailableAt,
  cdChargesAvailableAt,
  cdReadiness,
  cooldownViewBefore,
  ENEMY_TARGET_DEFENSIVE_IDS,
  extractMajorCooldowns,
  findCheaperDefensiveAlternatives,
  FORBEARANCE_AURA_ID,
  forbearanceBlocks,
  HYPOTHERMIA_AURA_ID,
  hypothermiaUntil,
  type IMajorCooldownInfo,
  isCooldownAvailableFromLastUse,
  isPressOfCooldown,
  isProcOnlyActivation,
  lockCastsOf,
  pressSpentBy,
  REACTION_WINDOW_S,
  selfForbearanceActiveAt,
  specToString,
  spendsSharedChargeOf,
  talentReplacementsOf,
  unitCooldownOf,
} from "./cooldowns";
import { isStunCcInstance } from "./drAnalysis";
import { hiddenPressMs } from "./hiddenPress";
import { documentRecordsAttackSpell } from "./incomingPressure";
import {
  distanceBetween,
  getUnitPositionAtTime,
  losBlockedOnEitherReading,
} from "./losAnalysis";
import { LOS_SWEEP_GAP_MS } from "./positionSampling";
import { fmtTime } from "./renderGrid";
import { unaffordableIntervals } from "./resourceAt";
import { spellReachForCaster } from "./spellRange";
import { dropsUnknown,
  pressReadiness,
  type Say,
  sayingHeld,
  type StackAsk,
  stackOn,
  stackReads,
  STANDING,
  toldOf,
} from "./stackReadiness";
import { talentOwnershipOf } from "./talentOwnership";
import { isDeadAt } from "./unitDeath";

interface IImmunitySpell {
  name: string;
  cooldownSeconds: number;
  lockoutSpellId?: string;
  specs: CombatUnitSpec[];
  /** Spell IDs that reset this immunity's cooldown when cast (CDR/reset mechanics). */
  resetSpellIds?: string[];
}

// Exported (only) for the talent-ownership whitelist classification test and
// the corpus audit script (auditTalentOwnership.ts) — production consumers stay
// inside this module.
// 2026-08-21 S2 corpus scan (10,682 matches): removed Netherwalk 196555 — 0 occurrences, ability gone in 12.x (eval-private/reports/s2-health-2026-08-21)
export const IMMUNITY_SPELLS: Record<string, IImmunitySpell> = {
  "642": {
    name: "Divine Shield",
    cooldownSeconds: 300,
    lockoutSpellId: FORBEARANCE_AURA_ID,
    specs: [
      CombatUnitSpec.Paladin_Holy,
      CombatUnitSpec.Paladin_Retribution,
      CombatUnitSpec.Paladin_Protection,
    ],
  },
  "45438": {
    name: "Ice Block",
    cooldownSeconds: 240,
    lockoutSpellId: HYPOTHERMIA_AURA_ID,
    specs: [
      CombatUnitSpec.Mage_Arcane,
      CombatUnitSpec.Mage_Fire,
      CombatUnitSpec.Mage_Frost,
    ],
    // B30: Cold Snap (235219) resets Ice Block's cooldown
    resetSpellIds: ["235219"],
  },
  // 47585 Dispersion 移除(2026-08-21,GH #17/D1 对齐):D1 裁定分散 = 75%
  // 减伤非免疫(mitigationVerdicts),留在本表会重演「同一技能两个量级」
  // 的 D1 缺陷 —— 死亡语境把它说成免疫。事实不丢:它是 Defensive 大招,
  // death-unused-defensive(walls 路径)照常覆盖且标签正确。本表自此 =
  // MITIGATION_TABLE pct=100 ∧ schoolMask=0x7f 的全学派免疫(共识测试
  // immunityTables.test.ts 钉死);学派限定免疫(BoP/斗篷/护佑)刻意不进
  // 本表 —— 无击杀学派判定就断言「BoP 可救」会对魔法死亡撒谎。
  // Aspect of the Turtle left 2026-10-21: a deflection, no immunity (user
  // ruling — DoTs land under it; `deflectsDirectAttacks`)
};

// The key set must be identical to spellIdLists.externalDefensiveSpellIds
// (14 entries; drift prevention lives in deathOutcome.whitelist.test.ts) —
// this table once held only 7 (one link in the chained rot of the external
// defensive whitelist: when the main whitelist grew to 14, this table did not
// follow, so the LoS/distance/cooldown judgements spun with no effect on the
// 8 missing spells). Cooldown seconds come from spellEffectGenerated.json
// (the official DB2 cooldownSeconds / chargeCooldownSeconds, which are
// equivalent when charges=1); specs are sourced in priority order:
// (1) SPEC_EXCLUSIVE_SPELLS in cooldowns.ts (whatever is registered there);
// (2) talentIdMap.json (the DB2 talent trees; look each spellId up in
//     classNodes/specNodes/heroNodes/subTreeNodes — whichever specs' trees it
//     appears in are the specs that can use it; 204018 alone corrected the old
//     belief that it was "shared by all three specs" — it is in fact a
//     Paladin_Protection spec talent).
const EXTERNAL_DEFENSIVE_SPELLS: Record<
  string,
  { name: string; cooldownSeconds: number; specs: CombatUnitSpec[] }
> = {
  // 2026-08-22 用户裁定「光掌是大技能,20% 全团」→ 减伤值进 MITIGATION_OVERRIDES,
  // 同批补登记进 externalDefensiveSpellIds;本表与那张表键集恒等(串联腐烂测试
  // deathOutcome.whitelist.test.ts 钉着),所以这里必须同步。CD 180s 取官方
  // spellEffectData(31821: cooldownSeconds 180 / duration 8)。
  // 专精只收神圣,两条独立证据一致:①官方天赋树 —— 31821 在**神圣的专精树**里
  // (分类复算 → "spec"),惩戒/防护两系树里都没有它,而这两系会落到 "baseline"
  // 分类,其语义是「该专精每个人必有」,那显然不对;②语料实证 250 场:施放 86 次、
  // 15 个施法者,**全部是神圣骑士**,惩戒/防护 0 次。写成三系就是 TALENT_BEHAVIORS
  // 那条教训的重演(把只有一系拿得到的技能算给全职业,凭空指控没有这技能的人)。
  "31821": {
    name: "Aura Mastery",
    cooldownSeconds: 180,
    specs: [CombatUnitSpec.Paladin_Holy],
  },
  "102342": {
    name: "Ironbark",
    cooldownSeconds: 45,
    specs: [CombatUnitSpec.Druid_Restoration],
  },
  "33206": {
    name: "Pain Suppression",
    cooldownSeconds: 180,
    specs: [CombatUnitSpec.Priest_Discipline],
  },
  "47788": {
    name: "Guardian Spirit",
    cooldownSeconds: 180,
    specs: [CombatUnitSpec.Priest_Holy],
  },
  "1022": {
    name: "Blessing of Protection",
    cooldownSeconds: 300,
    specs: [
      CombatUnitSpec.Paladin_Holy,
      CombatUnitSpec.Paladin_Retribution,
      CombatUnitSpec.Paladin_Protection,
    ],
  },
  "6940": {
    name: "Blessing of Sacrifice",
    cooldownSeconds: 120,
    specs: [
      CombatUnitSpec.Paladin_Holy,
      CombatUnitSpec.Paladin_Retribution,
      CombatUnitSpec.Paladin_Protection,
    ],
  },
  "116849": {
    name: "Life Cocoon",
    cooldownSeconds: 120,
    specs: [CombatUnitSpec.Monk_Mistweaver],
  },
  // The 8 entries below were added by this convergence pass (cooldownSeconds
  // looked up in spellEffectGenerated.json, using chargeCooldownSeconds for
  // charge-based spells; specs follow the cooldowns.ts registrations / class
  // ownership).
  "204018": {
    name: "Blessing of Spellwarding",
    cooldownSeconds: 300, // spellEffectGenerated: charges.chargeCooldownSeconds=300
    // talentIdMap.json: only Paladin Protection specNodes match (a merged node
    // with "Improved Ardent Defender") — it is not a class-wide blessing
    // shared by all three specs (correcting a common old belief).
    specs: [CombatUnitSpec.Paladin_Protection],
  },
  "62618": {
    name: "Power Word: Barrier",
    cooldownSeconds: 180, // spellEffectGenerated: cooldownSeconds=180
    specs: [CombatUnitSpec.Priest_Discipline], // cooldowns.ts SPEC_EXCLUSIVE_SPELLS
  },
  "98008": {
    name: "Spirit Link Totem",
    cooldownSeconds: 180, // spellEffectGenerated: charges.chargeCooldownSeconds=180
    specs: [CombatUnitSpec.Shaman_Restoration], // cooldowns.ts SPEC_EXCLUSIVE_SPELLS
  },
  "97462": {
    name: "Rallying Cry",
    cooldownSeconds: 180, // spellEffectGenerated: cooldownSeconds=180
    specs: [
      CombatUnitSpec.Warrior_Arms,
      CombatUnitSpec.Warrior_Fury,
      CombatUnitSpec.Warrior_Protection,
    ], // Warrior class-wide ability (classSpells.ts does not split it by spec; all three can use it)
  },
  "196718": {
    name: "Darkness",
    cooldownSeconds: 300, // spellEffectGenerated: cooldownSeconds=300
    // talentIdMap.json: all three specs' classNodes match (Havoc/Vengeance/
    // Devourer) — a Demon Hunter class-wide talent, not exclusive to one spec.
    specs: [
      CombatUnitSpec.DemonHunter_Havoc,
      CombatUnitSpec.DemonHunter_Vengeance,
      CombatUnitSpec.DemonHunter_Devourer,
    ],
  },
  "51052": {
    name: "Anti-Magic Zone",
    cooldownSeconds: 240, // spellEffectGenerated: cooldownSeconds=240
    specs: [
      CombatUnitSpec.DeathKnight_Blood,
      CombatUnitSpec.DeathKnight_Frost,
      CombatUnitSpec.DeathKnight_Unholy,
    ], // Death Knight class-wide ability (classSpells.ts does not split it by spec; all three can use it)
  },
  "357170": {
    name: "Time Dilation",
    cooldownSeconds: 60, // spellEffectGenerated: charges.chargeCooldownSeconds=60
    specs: [CombatUnitSpec.Evoker_Preservation], // Preservation Evoker spec talent
  },
  "374227": {
    name: "Zephyr",
    cooldownSeconds: 120, // spellEffectGenerated: cooldownSeconds=120
    // talentIdMap.json: all three specs' classNodes match (Devastation/
    // Preservation/Augmentation) — an Evoker class-wide talent, not exclusive
    // to Preservation.
    specs: [
      CombatUnitSpec.Evoker_Devastation,
      CombatUnitSpec.Evoker_Preservation,
      CombatUnitSpec.Evoker_Augmentation,
    ],
  },
};

export { EXTERNAL_DEFENSIVE_SPELLS };

/** Triage death-kill F-M2: how free the unit was in the last
 * `LETHAL_WINDOW_SECONDS` (from the cannot-cast intervals, F-M1). */
export interface IDeathWindowFreedom {
  /** the longest contiguous free gap — the gap `MIN_FREE_GAP_SECONDS` tests */
  longestFreeS: number;
  /** the same gap read on control and lockout alone, when the option's
   * unpaid stretches (`unaffordableIntervals`) shortened it — "could not
   * pay" is no control (codex 60-POSTHOC-07c #3: a priest with no mana read
   * `holderCc=yes` and the death card 被控) */
  controlFreeS?: number;
  /** the cannot-cast interval covering the death instant, if any (the
   * earliest-starting one). `onPet`: it sat on the unit's pet — the option
   * asked about is a spell that pet casts (`cannotCastIntervalsForSpells`) */
  heldAtDeath?: {
    spellName: string;
    fromSeconds: number;
    lockout: boolean;
    onPet?: true;
  };
}

export interface IDeathImmuneAvailable {
  spellId: string;
  spellName: string;
  wasInCC: boolean;
  /** death-kill F-M2; absent when the cannot-cast sources were not given */
  freedom?: IDeathWindowFreedom;
  /** …and where its seconds are not told (`untold`) */
  freedomUntold?: true;
  /** WO3 #18 (r1014-176): seconds before the death it had been off
   * cooldown, when that is shorter than `LETHAL_WINDOW_SECONDS` — the free
   * stretch above reads CC alone. Facts only. */
  offCooldownForLastS?: number;
}

export interface IMissedExternal {
  casterName: string;
  casterSpec: string;
  spellId: string;
  spellName: string;
  casterWasInCC: boolean;
  /** no free stretch but for the mana the option cost (`controlFreeS`) */
  casterCouldNotPay?: true;
  /** death-kill F-M2; absent when the cannot-cast sources were not given */
  casterFreedom?: IDeathWindowFreedom;
  /** its seconds are not told (`untold`) */
  freedomUntold?: true;
  /** as `IDeathImmuneAvailable.offCooldownForLastS`, of the caster's spell */
  offCooldownForLastS?: number;
  /** the match second the caster's spell came off cooldown, when that was
   * inside the counterfactual's `COUNTERFACTUAL_WINDOW_S` — where
   * `savedByTimeDilation` assumes its press (codex review). Absolute, so the
   * consumer's floored death second cannot shift it. */
  offCooldownSinceS?: number;
  /** Advice repair 02 (C4): the units — the caster, the dying unit — with
   * no position row within `LOS_SWEEP_GAP_MS` of the death (the sampler and
   * bound of `positionalWallReach`). The entry is listed all the same (a
   * missing sample never filtered here); the reach the word "available"
   * suggests was not checked, and the line says so (d66f0603 r0 0:47: the
   * healer's last row was 7.5 s old). Absent ⇒ both sampled. */
  reachUnsampled?: string[];
}

export interface IDeathOutcomeEvent {
  deadPlayer: string;
  deadPlayerSpec: string;
  atSeconds: number;
  availableImmunities: IDeathImmuneAvailable[];
  missedExternals: IMissedExternal[];
}

export interface IDeathOutcomeSummary {
  events: IDeathOutcomeEvent[];
}

/**
 * Seconds of the most recent cast at or before atSeconds; casts after
 * atSeconds are excluded — semantically aligned with cdAvailableAt's adapter
 * logic (`casts.filter(c => c.timeSeconds <= tSeconds).pop()`): an
 * availability judgement at a death / query instant may only look at what had
 * already happened by then, and a future re-cast cannot make that past moment
 * "unavailable".
 *
 * Follow-up round fix (2026-07-31): this previously used `Math.max` over all
 * casts of that spellId in the match without truncating at atSeconds — so if
 * the unit cast the same immunity again after the query instant, that future
 * cast was mistaken for the "last use", and deaths earlier than that cast were
 * falsely reported as "unavailable".
 *
 * Task-7 follow-up (2026-08-14): also unions in `auraOnlyActivationSeconds`
 * (cooldowns.ts) — the same aura-only-activation evidence `cdAvailableAt`'s
 * ledger consumes via `extractMajorCooldowns`. Dormant today (no id in
 * IMMUNITY_SPELLS/EXTERNAL_DEFENSIVE_SPELLS is currently registered in
 * AURA_ONLY_ACTIVATION_IDS), but without this a future table entry would fix
 * the cd ledger while this death-outcome path kept calling the same spell
 * "available" at a death where it had actually just fired — see
 * `auraOnlyActivationSeconds`'s doc comment for the full story.
 */
function lastCastSeconds(
  unit: ICombatUnit,
  spellId: string,
  matchStartMs: number,
  atSeconds: number,
): number | null {
  const casts = pressSeconds(unit, spellId, matchStartMs).filter(
    (t) => t <= atSeconds,
  );
  if (casts.length === 0) return null;
  return Math.max(...casts);
}

/** Every press of X's cooldown (the ledger's press predicate, shared-pool
 * presses, aura-only activations) in match seconds — `lastCastSeconds`'s
 * input, and the charge simulation's when X holds more than one charge. */
function pressSeconds(
  unit: ICombatUnit,
  spellId: string,
  matchStartMs: number,
): number[] {
  // The ledger's press predicate (GH #106 step 2, agy review): a talent's
  // pressable replacement (Ice Cold for Ice Block) and a same-named variant
  // press (Ultimate Sacrifice's Blessing of Sacrifice) are presses here too.
  const replacements = talentReplacementsOf(unit);
  const name = getEnglishSpellName(spellId, "");
  // …and a press of another spell from the same DB2 charge pool
  // (spendsSharedChargeOf — Spellwarding spends Blessing of Protection), the
  // ledger's `sharedCasts` (reliability round 2 W1e).
  const castSeconds = unit.spellCastEvents
    .filter(
      (e) =>
        (isPressOfCooldown(e, spellId, name, replacements, unit) &&
          !isFormReshiftCast(unit, e)) ||
        // the ledger's own filter: a pool-mate's companion row spends
        // nothing (T436)
        (spendsSharedChargeOf(e, spellId, unit.spec) &&
          !isNoPressRow(e, unit.spellCastEvents)),
    )
    .map((e) => (e.logLine.timestamp - matchStartMs) / 1000);
  const auraSeconds = auraOnlyActivationSeconds(unit, spellId, matchStartMs);
  // the ledger's hidden presses too (`hiddenPressMs`, fact3 D35)
  const hiddenSeconds = hiddenPressMs(unit, spellId, matchStartMs).map(
    (ms) => (ms - matchStartMs) / 1000,
  );
  return [...castSeconds, ...auraSeconds, ...hiddenSeconds].sort(
    (a, b) => a - b,
  );
}

/** A plain number (a table constant), or the ledger's resolved entry — whose
 * per-cast overrides (Guardian Angel, `castRecovery`) then price the
 * last press exactly as `cdAvailableAt` does. */
export type CooldownSource =
  | number
  | Pick<
      IMajorCooldownInfo,
      "casts" | "cooldownSeconds" | "charges" | "sharedCasts"
    >;

/** The cooldown this block prices X at for this unit: the ledger's resolved
 * entry when the caller has one (the [RES] number, per-cast overrides
 * included), else the unit's talent-resolved cooldown and charges
 * (`unitCooldownOf` — talents, PvP talents, spec passives, ranks), and only
 * for a spell DB2 has no row for, the table constant. Talent impact audit
 * 2026-09-26: without a resolver (the desktop Death Recap) the tables ruled —
 * Ironbark 45 s against 90 — and immunities never consulted it at all (Ice
 * Block 240 for a Winter's Protection rank-2 holder at 180). */
function cooldownSourceOf(
  unit: ICombatUnit,
  spellId: string,
  tableSeconds: number,
  resolved:
    | Pick<IMajorCooldownInfo, "casts" | "cooldownSeconds" | "charges">
    | undefined,
  matchStartMs: number,
): CooldownSource {
  if (resolved) return resolved;
  const own = unitCooldownOf(unit, spellId);
  if (!own) return tableSeconds;
  // the fallback carries its own presses from the log, so every entry the
  // charge path sees has its presses in `casts` (a resolved entry whose own
  // casts are empty can still hold shared-pool presses — agy review
  // 2026-09-26)
  return {
    casts: pressSeconds(unit, spellId, matchStartMs).map((t) => ({
      timeSeconds: t,
    })),
    cooldownSeconds: own.cooldownSeconds,
    charges: own.charges,
  };
}

// BACKLOG #21 item2: exported (only) so the drift-prevention unit test can call this predicate
// directly alongside cdAvailableAt — not otherwise used outside this module.
export function isAvailableAt(
  unit: ICombatUnit,
  spellId: string,
  cooldown: CooldownSource,
  atSeconds: number,
  matchStartMs: number,
  resetSpellIds?: string[],
  ask?: StackAsk,
  say: Say = STANDING,
): boolean {
  const ledger = isAvailableByLedger(
    unit,
    spellId,
    cooldown,
    atSeconds,
    matchStartMs,
    resetSpellIds,
  );
  if (
    !stackReads("cooldown") ||
    isProcOnlyActivation(spellId) ||
    talentReplacementsOf(unit).procOnly.has(spellId)
  )
    return ledger;
  // the instants `stackCdAnswer` asks: through the rendered second's slack,
  // and just past a press the same second renders
  const at = atSeconds + CD_INSTANT_SLACK_S;
  const spent = lastCastSeconds(
    unit,
    spellId,
    matchStartMs,
    Math.floor(atSeconds) + 1 - 1e-6,
  );
  return say.ready(
    pressReadiness(
      ledger,
      unit,
      spellId,
      matchStartMs + (spent !== null && spent > at ? spent + 0.001 : at) * 1000,
      ask,
    ),
  );
}

function isAvailableByLedger(
  unit: ICombatUnit,
  spellId: string,
  cooldown: CooldownSource,
  atSeconds: number,
  matchStartMs: number,
  resetSpellIds?: string[],
): boolean {
  // Rendered-second slack (CD_INSTANT_SLACK_S, GH #61): the same instant the
  // [RES] ledger renders — a cast up to 0.5 s after the death counts as
  // "pressed" (too late is not "never pressed"), exactly as the ledger shows
  // it on cd: for the same rendered second.
  const at = atSeconds + CD_INSTANT_SLACK_S;
  // A45 (triage res-readiness F-C1): a press rendered at or before
  // atSeconds is spent — the shared `pressSpentBy`; one spent only by that
  // rule is read at `at` (the `gridConsumedView` clamp), so this predicate
  // and cdAvailableAt agree on a latter-half-second press.
  const spentBy = Math.floor(atSeconds) + 1;
  // Same gate as cdAvailableAt (GH #106 step 2): no button, never "available"
  // — the spell-level list and this unit's talent replacements alike.
  if (
    isProcOnlyActivation(spellId) ||
    talentReplacementsOf(unit).procOnly.has(spellId)
  )
    return false;
  // every press ≤ this bound is spent by `pressSpentBy` (≤ at, or rendered
  // in atSeconds' second)
  const lastCastRaw = lastCastSeconds(
    unit,
    spellId,
    matchStartMs,
    Math.max(at, spentBy - 1e-6),
  );
  const lastCast = lastCastRaw === null ? null : Math.min(lastCastRaw, at);
  const charges = typeof cooldown === "number" ? 1 : (cooldown.charges ?? 1);
  if (typeof cooldown !== "number" && charges > 1) {
    // A second charge in hand is "available" (Pain Suppression + Protector of
    // the Frail, Time Dilation + Just in Time, Ice Block + Glacial Bulwark) —
    // the shared sequential-recharge simulation, as cdAvailableAt runs it.
    // a resolved ledger entry carries the deduplicated presses (two
    // SPELL_CAST_SUCCESS lines of one press are one press — codex review
    // 2026-09-26); only the unitCooldownOf fallback (no casts) reads the raw log
    const presses = lockCastsOf(cooldown)
      .map((c) => c.timeSeconds)
      .filter((t) => pressSpentBy(t, atSeconds))
      .map((t) => Math.min(t, at));
    // …with the entry's own per-press effects (codex 60-POSTHOC-07c #2:
    // Pain Suppression back early by Protector of the Frail read spent)
    if (cdChargesAvailableAt({ ...cooldown, charges }, presses, at) > 0)
      return true;
  } else {
    // The core predicate is shared with cdAvailableAt in cooldowns.ts
    // (isCooldownAvailableFromLastUse) — each side keeps its own data source
    // (raw spellCastEvents vs the resolved casts ledger) and this side keeps
    // the resetSpellIds extension below; see the comment above that function.
    const recovery =
      typeof cooldown === "number"
        ? { fromSeconds: lastCast, cooldownSeconds: cooldown }
        : lastCast === null
          ? { fromSeconds: null, cooldownSeconds: cooldown.cooldownSeconds }
          : castRecovery(cooldown, lastCast);
    if (
      isCooldownAvailableFromLastUse(
        recovery.fromSeconds,
        recovery.cooldownSeconds,
        at,
      )
    )
      return true;
  }

  // B30: if a reset spell was cast between the last use and atSeconds, the cooldown was reset.
  // Treat the reset cast as the new "last cast" and check availability from there.
  if (lastCast !== null && resetSpellIds && resetSpellIds.length > 0) {
    for (const resetId of resetSpellIds) {
      const resetCast = lastCastSeconds(unit, resetId, matchStartMs, at);
      if (resetCast !== null && resetCast > lastCast && resetCast <= at) {
        // Reset happened after the last use — it is now available
        return true;
      }
    }
  }
  return false;
}

/** `isAvailableAt` under the reaction window — the same rule as cooldowns.ts
 * `cdReadyInTimeAt` (REACTION_WINDOW_S, user ruling 2026-09-23): ready by
 * t − 1 s and not pressed through t's rendered instant. Every "had X
 * available" claim this module renders goes through here. */
export function isReadyInTimeAt(
  unit: ICombatUnit,
  spellId: string,
  cooldown: CooldownSource,
  atSeconds: number,
  matchStartMs: number,
  resetSpellIds?: string[],
  ask?: StackAsk,
  say: Say = STANDING,
): boolean {
  return (
    isAvailableAt(
      unit,
      spellId,
      cooldown,
      atSeconds,
      matchStartMs,
      resetSpellIds,
      ask,
      say,
    ) &&
    isAvailableAt(
      unit,
      spellId,
      cooldown,
      atSeconds - REACTION_WINDOW_S - CD_INSTANT_SLACK_S,
      matchStartMs,
      resetSpellIds,
      ask,
      say,
    )
  );
}

/**
 * WO3 #18 (r1014-176): how long before `atSeconds` the spell had been off
 * cooldown without a break, on a 0.1 s walk back over the last
 * `LETHAL_WINDOW_SECONDS` through the same `isAvailableAt` — undefined when it
 * was off cooldown for the whole window. The free stretch the death line
 * prints reads CC alone; this is the other half of "could cast it".
 */
export function offCooldownForLastSeconds(
  unit: ICombatUnit,
  spellId: string,
  cooldown: CooldownSource,
  atSeconds: number,
  matchStartMs: number,
  resetSpellIds?: string[],
  lookbackS: number = LETHAL_WINDOW_SECONDS,
  ask?: StackAsk,
  say?: Say,
): number | undefined {
  return offCooldownForLastSecondsBy(
    (t) =>
      isAvailableAt(
        unit,
        spellId,
        cooldown,
        t,
        matchStartMs,
        resetSpellIds,
        ask,
        say,
      ),
    atSeconds,
    lookbackS,
  );
}

/**
 * The walk behind `offCooldownForLastSeconds` on any availability predicate
 * that carries the rendered second's slack (`isAvailableAt`, the ledger's
 * `cdAvailableAt`) — undefined when it was available for all of `lookbackS`.
 */
export function offCooldownForLastSecondsBy(
  available: (tSeconds: number) => boolean,
  atSeconds: number,
  lookbackS: number,
): number | undefined {
  // `isAvailableAt` reads `t + CD_INSTANT_SLACK_S` (the rendered second's
  // slack): its first "available" instant is the real return minus that
  // slack, so the slack comes back off the figure — the cooldown's own
  // return, not the ledger's rounding (f4da82c5: logged removal − 1 s + 60 =
  // 4.0 s before the death, the walk's 4.5 s minus 0.5)
  const windowStart = Math.max(0, atSeconds - lookbackS);
  for (let k = 1; atSeconds - k / 10 >= windowStart - 1e-9; k++) {
    if (!available(atSeconds - k / 10))
      return Math.max(0, Math.round(k - 1 - CD_INSTANT_SLACK_S * 10) / 10);
  }
  return undefined;
}

/**
 * T32: the `[DEFENSIVE AVAILABLE]` "free to press it for the last Ns before
 * the death" — the holder's free time before `atSeconds` (`freeMs`, from its
 * cannot-cast runs, `freeMsBefore`) clipped to how long the ledger entry had
 * been back from cooldown (`offCooldownForLastSecondsBy` on `cdAvailableAt`,
 * the walk the death lines' "off cooldown only for the last Ns" and the
 * counterfactual read). A spell that came back inside the free stretch was
 * free to press only from its return (round 11, 132-1: Feign Death back 1.7 s
 * before the death, the line said 7.8 s). Undefined stays undefined (no lock
 * started before it: the line prints no figure). One predicate for the line
 * and its gate (scan5 castThroughStun `freeToPressBelowLog`).
 */
export function freeToPressMsBefore(
  freeMs: number | undefined,
  cd: Parameters<typeof cdAvailableAt>[0],
  atSeconds: number,
  /** who the press would have gone to, as the line's own readiness asks */
  ask?: StackAsk,
  say: Say = STANDING,
): number | undefined {
  if (freeMs === undefined) return undefined;
  const readyFor = offCooldownForLastSecondsBy(
    (t) => say.ready(cdReadiness(cd, t, ask)),
    atSeconds,
    freeMs / 1000 + CD_INSTANT_SLACK_S + 0.1,
  );
  const ready =
    readyFor === undefined
      ? freeMs
      : Math.min(freeMs, Math.round(readyFor * 1000));
  // Advice repair 02 (C4): …and to the entry's last press. A press that
  // leaves the button available (a free second press, a charge) is no part of
  // a stretch the line calls unused (d66f0603 r0 0:47: Transcendence:
  // Transfer pressed 8.4 s before the death, its Escape from Reality window
  // open to the end, and the line said "unused … for the last 17.4s")
  const last = lastPressBefore(cd, atSeconds);
  return last === undefined
    ? ready
    : Math.min(ready, Math.round((atSeconds - last.atSeconds) * 1000));
}

function lastPressBefore(
  cd: Parameters<typeof cdAvailableAt>[0],
  atSeconds: number,
): { atSeconds: number; atLatest: boolean } | undefined {
  let last: { atSeconds: number; atLatest: boolean } | undefined;
  for (const c of cd.casts)
    if (c.timeSeconds < atSeconds && (!last || c.timeSeconds > last.atSeconds))
      last = { atSeconds: c.timeSeconds, atLatest: c.timedAtLatest === true };
  return last;
}

/** The step of `lastPressBehindAvailability`'s walk: short enough that a
 *  button out for a few tenths of a second after the press is seen out. */
const PRESS_BEHIND_STEP_S = 0.05;

/**
 * Advice repair 02 (C4): the entry's last press before `atSeconds` when the
 * ledger reads the button in hand from that press right through to
 * `atSeconds` — what is "available" there is a further use the press left (a
 * free second press, a charge), and the `[DEFENSIVE AVAILABLE]` line says so
 * (`DEFENSIVE_AVAILABLE_AFTER_PRESS_RE`). Undefined when it was never pressed
 * or was out at any step in between. Read without the rendered second's
 * slack (`cdAvailableAt` reads `t + CD_INSTANT_SLACK_S`, so each instant is
 * asked that much earlier) and from the press itself: the slack walk of
 * `freeToPressMsBefore` stepped over a last charge out for half a second
 * (codex review of e37d28b3f #2). `atLatest`: the ledger only bounds the
 * press (`timedAtLatest`, an aura first seen after it) — the note says "or
 * earlier" (#4).
 */
export function lastPressBehindAvailability(
  cd: Parameters<typeof cdAvailableAt>[0],
  atSeconds: number,
  ask?: StackAsk,
  say: Say = STANDING,
): { atSeconds: number; atLatest: boolean } | undefined {
  const last = lastPressBefore(cd, atSeconds);
  if (last === undefined) return undefined;
  // only the presses made before `atSeconds`: one after it is clamped onto
  // the walk's instants by the render rule and reads as a charge gone
  // (codex round 2 on f5f05a6db)
  const view = cooldownViewBefore(cd, atSeconds);
  const inHandAt = (t: number) =>
    say.ready(cdReadiness(view, t, { ...ask, exact: true }));
  for (let t = last.atSeconds + 1e-3; t < atSeconds; t += PRESS_BEHIND_STEP_S)
    if (!inHandAt(t)) return undefined;
  return inHandAt(atSeconds) ? last : undefined;
}

/** The note `[DEFENSIVE AVAILABLE]` carries for `lastPressBehindAvailability`
 *  (the press's rendered time; `atLatest` for a press the ledger only
 *  bounds) — one writer, one reader for the gate. */
export const defensiveAvailableAfterPressNote = (
  pressMss: string,
  atLatest = false,
): string =>
  ` — pressed at ${pressMss}${atLatest ? " or earlier" : ""}: unused here is a further use the cooldown ledger reads as left after that press`;
export const DEFENSIVE_AVAILABLE_AFTER_PRESS_RE =
  / — pressed at (\d+:\d\d)( or earlier)?: unused here is a further use the cooldown ledger reads as left after that press$/;

/**
 * Advice repair, solo-shuffle order N3: whether a printed `[REJECTED]` run of
 * the recorder's presses touches the lethal window of a death — on the
 * rendered grid (whole seconds, what `fmtTime` prints), so the gate reads the
 * same answer off the two lines (`checkDefensiveAvailableRefusedNote`). The
 * run's last refusal no earlier than `LETHAL_WINDOW_SECONDS` before the
 * death's second, its first no later than that second.
 */
export const rejectRunTouchesLethalWindow = (
  runFromSeconds: number,
  runToSeconds: number,
  deathSeconds: number,
): boolean =>
  Math.floor(runToSeconds) >=
    Math.floor(deathSeconds) - LETHAL_WINDOW_SECONDS &&
  Math.floor(runFromSeconds) <= Math.floor(deathSeconds);

/** The note a `[DEFENSIVE AVAILABLE]` line of the recorder's own button
 *  carries when the round's `[REJECTED]` lines state refused presses of that
 *  button in the lethal window (`rejectRunTouchesLethalWindow`): "unused"
 *  beside a refused press of the same second read as never tried (N3). It
 *  points at those lines — their time, spell, count and reason, verbatim
 *  (two runs of one spell can start in the same second with the same count,
 *  for different reasons — independent review of 58d8ff058 #1) — and adds no
 *  reading of its own. One writer, one reader for the gate. */
export const defensiveAvailableRefusedNote = (
  runs: ReadonlyArray<{
    atMss: string;
    spellName: string;
    count: number;
    /** what the `[REJECTED]` line says after its dash (`rejectRunWhy`) */
    why: string;
  }>,
): string =>
  runs.length === 0
    ? ""
    : ` — pressed and refused: see ${runs
        .map(
          (r) =>
            `the ${r.atMss} [REJECTED] line (${r.spellName} ×${r.count} — ${r.why})`,
        )
        .join(" and ")}`;
/** The whole note (group 1 = its items), up to the "pressed at" note or the
 *  line's end. */
export const DEFENSIVE_AVAILABLE_REFUSED_RE =
  / — pressed and refused: see (the \d+:\d\d \[REJECTED\] line \(.+?\))(?= — pressed at \d+:\d\d|$)/;
/** One item of group 1: minutes, seconds, spell, count, reason. */
export const DEFENSIVE_AVAILABLE_REFUSED_ITEM_RE =
  /the (\d+):(\d\d) \[REJECTED\] line \((.+?) ×(\d+) — (.+?)\)(?= and the \d+:\d\d \[REJECTED\] line \(|$)/g;

/** Pre-computed lockout intervals: [fromSeconds, toSeconds] pairs sorted by fromSeconds. */
type LockoutIntervals = [number, number][];

/** Build lockout intervals for one (unit, spellId) pair once per match. */
function buildLockoutIntervals(
  unit: ICombatUnit,
  lockoutSpellId: string,
  matchStartMs: number,
): LockoutIntervals {
  const relevant = unit.auraEvents
    .filter((e) => e.spellId === lockoutSpellId)
    .sort((a, b) => {
      if (a.logLine.timestamp !== b.logLine.timestamp)
        return a.logLine.timestamp - b.logLine.timestamp;
      if (a.logLine.event === LogEvent.SPELL_AURA_APPLIED) return -1;
      if (b.logLine.event === LogEvent.SPELL_AURA_APPLIED) return 1;
      return 0;
    });

  const intervals: LockoutIntervals = [];
  let openAt: number | null = null;
  for (const e of relevant) {
    const t = (e.logLine.timestamp - matchStartMs) / 1000;
    if (e.logLine.event === LogEvent.SPELL_AURA_APPLIED) openAt = t;
    else if (
      e.logLine.event === LogEvent.SPELL_AURA_REMOVED &&
      openAt !== null
    ) {
      intervals.push([openAt, t]);
      openAt = null;
    }
  }
  return intervals;
}

/** B29: O(log N) lockout check using pre-built intervals. */
function isLockedOutAt(
  intervals: LockoutIntervals,
  atSeconds: number,
): boolean {
  let lo = 0;
  let hi = intervals.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const [from, to] = intervals[mid];
    if (atSeconds < from) {
      hi = mid - 1;
    } else if (atSeconds > to) {
      lo = mid + 1;
    } else {
      return true; // atSeconds is within [from, to]
    }
  }
  return false;
}

/** Lethal-window length used to judge whether a player could have pressed a defensive before dying. */
export const LETHAL_WINDOW_SECONDS = 5;
/** The window a death's counterfactual reads (re-exported by
 * `counterfactual.ts`, which imports this module). */
export const COUNTERFACTUAL_WINDOW_S = 10;
/** Minimum contiguous CC-free gap (seconds) that counts as "they had a moment to press something". */
export const MIN_FREE_GAP_SECONDS = 1;

interface LockoutWindowResult {
  maxFreeGapSeconds: number;
  /** True iff every CC instance that overlaps the window (post trinket-used
   * filter) is Stun-category (per its `drInfo.category`, the same DR
   * categorization DR_CATEGORIES_GENERATED/DR_CATEGORY_MAP feeds — shared-
   * predicate rule). Conservative: an unknown/null category (drInfo absent)
   * counts as non-stun, same direction as everything else in this window
   * that would rather under-accuse than over-accuse. */
  allContributingAreStun: boolean;
}

/**
 * Shared window-scan core for `wasLockedOutThroughWindow` /
 * `wasLockedOutByStunOnly` (single source — CLAUDE.md shared-predicate
 * rule): both read the same [death - windowSeconds, death] interval math,
 * one asking "was there any CC-free gap" and the other additionally asking
 * "was every contributing CC a stun". Returns null when the window is empty
 * (deathSeconds <= windowStart), matching the original early-return.
 */
function computeLockoutWindow(
  ccSummary: Pick<IPlayerCCTrinketSummary, "playerName" | "ccInstances">,
  deathSeconds: number,
  windowSeconds: number,
): LockoutWindowResult | null {
  const windowStart = Math.max(0, deathSeconds - windowSeconds);
  const windowEnd = deathSeconds;
  if (windowEnd <= windowStart) return null;

  // Ruling A′8 (2026-09-30): a CC the unit trinketed out of counts until the
  // press — its logged removal, the press's own millisecond (539b6ed0: the
  // Scream REMOVED and the Medallion both at 66.879) — not dropped whole.
  return freeGapCore(
    ccSummary.ccInstances.map((cc) => ({
      start: cc.atSeconds,
      end: cc.atSeconds + cc.durationSeconds,
      isStun: isStunCcInstance(cc),
    })),
    windowStart,
    windowEnd,
  );
}

/** The contiguous-gap rule over any lock intervals (seconds): the longest
 * free gap in [windowStart, windowEnd] and whether every interval inside it
 * was a stun. */
function freeGapCore(
  locks: ReadonlyArray<{ start: number; end: number; isStun: boolean }>,
  windowStart: number,
  windowEnd: number,
): LockoutWindowResult {
  const intervals = locks
    .map((iv) => ({
      start: Math.max(windowStart, iv.start),
      end: Math.min(windowEnd, iv.end),
      isStun: iv.isStun,
    }))
    .filter((iv) => iv.end > iv.start)
    .sort((a, b) => a.start - b.start);

  let cursor = windowStart;
  let maxFreeGap = 0;
  let allContributingAreStun = true;
  for (const iv of intervals) {
    if (iv.start > cursor) maxFreeGap = Math.max(maxFreeGap, iv.start - cursor);
    if (!iv.isStun) allContributingAreStun = false;
    cursor = Math.max(cursor, iv.end);
  }
  if (windowEnd > cursor) maxFreeGap = Math.max(maxFreeGap, windowEnd - cursor);

  return { maxFreeGapSeconds: maxFreeGap, allContributingAreStun };
}

/**
 * True only if the player had NO contiguous CC-free gap >= MIN_FREE_GAP_SECONDS in the
 * [death - windowSeconds, death] window — i.e. they were effectively locked out for the
 * whole lethal window. CC the player trinketed out of counts until the press (ruling
 * A′8, 2026-09-30; it used to be dropped whole). Uniform CC model: every CC type is treated the same for THIS boolean
 * (it only answers "were they locked out at all", used for informational "was in CC" tags
 * and combined by callers with `wasLockedOutByStunOnly` where the CC type matters — see
 * that function's doc comment).
 */
/**
 * Triage death-kill F-M1: the missed-options "caster in CC / was in CC" tags
 * ask the one cannot-cast predicate (`buildCannotCastIntervals`: hard CC,
 * silences, kick lockouts, backlash, reflected CC) under the same
 * contiguous-gap rule (`LETHAL_WINDOW_SECONDS`, `MIN_FREE_GAP_SECONDS`). Only
 * those two tags: `[DEATH] Unused` and the counterfactual keep the hard-CC
 * input (a silence does not stop a physical wall) — registered in
 * predicate-index "Not yet unified".
 */
export function wasLockedOutByCannotCast(
  unit: ICombatUnit,
  hostileIds: Set<string>,
  matchStartMs: number,
  deathSeconds: number,
  windowSeconds = LETHAL_WINDOW_SECONDS,
): boolean {
  const f = deathWindowFreedom(
    unit,
    hostileIds,
    matchStartMs,
    deathSeconds,
    windowSeconds,
  );
  return f !== null && f.longestFreeS < MIN_FREE_GAP_SECONDS;
}

/** death-kill F-M2: the longest free gap in the window and what held the
 * unit at the death, from the same intervals as `wasLockedOutByCannotCast`.
 * Null for an empty window. */
export function deathWindowFreedom(
  unit: ICombatUnit,
  hostileIds: Set<string>,
  matchStartMs: number,
  deathSeconds: number,
  windowSeconds = LETHAL_WINDOW_SECONDS,
  // FT-T10: the option the tag is about — a kick lockout counts
  // only when it locks that spell's school; absent → every lockout
  optionSpellId?: string,
  // the round's units: an option the unit's pet casts is asked of the pet
  roundUnits?: readonly ICombatUnit[],
  // the round's bounds, for the affordability reading's free-cast auras and
  // the round's logged cast costs (codex 21-R12-a #2: without them a priest
  // under Innervate read Guardian Spirit as unaffordable; the [RES] row and
  // external-unused pass them)
  combatBounds?: { startTime: number; endTime: number },
  // the option would land on `unit` itself (a school-limited purge counts
  // only then, `stunLetsPress`)
  optionOnSelf = false,
  /** what an unknown counts as (`stackReadiness.ts`) */
  say?: Say,
): IDeathWindowFreedom | null {
  const windowStart = Math.max(0, deathSeconds - windowSeconds);
  if (deathSeconds <= windowStart) return null;
  // fact7 D21: an option named by the line is asked as a press — a stun
  // counts only against what the game does not let a stunned player press
  const named =
    optionSpellId === undefined
      ? cannotCastIntervalsForSpells(unit, hostileIds, undefined, roundUnits)
      : pressBlockedIntervalsForSpells(
          unit,
          hostileIds,
          [optionSpellId],
          roundUnits,
          optionOnSelf,
          // T656 (ruling R214): at a death a big life-saving immunity
          // pressed through the stun IS the save — the game's answer.
          // T659 (rulings R218 / R219): and any other hard control is read
          // per spell too — what its aura type lets through, the breakers
          // that end it, Divine Shield / Ice Block under every control
          { lifeSavingCounts: true, hardCcPerSpell: true, say },
        );
  // fact3 D12 (20e0f243 5:57): a stretch the unit could not pay for the
  // option is no stretch free to cast it (`unaffordableIntervals`, the
  // [RES] row's `no mana` reading)
  const unpaid =
    optionSpellId === undefined
      ? []
      : unaffordableIntervals(
          unit,
          optionSpellId,
          matchStartMs + windowStart * 1000,
          matchStartMs + deathSeconds * 1000,
          undefined,
          combatBounds,
        );
  const result = freeGapCore(
    [...named, ...unpaid].map((iv) => ({
      start: (iv.from - matchStartMs) / 1000,
      end: (iv.to - matchStartMs) / 1000,
      isStun: false,
    })),
    windowStart,
    deathSeconds,
  );
  const controlOnly =
    unpaid.length > 0
      ? freeGapCore(
          named.map((iv) => ({
            start: (iv.from - matchStartMs) / 1000,
            end: (iv.to - matchStartMs) / 1000,
            isStun: false,
          })),
          windowStart,
          deathSeconds,
        ).maxFreeGapSeconds
      : undefined;
  const deathMs = matchStartMs + Math.round(deathSeconds * 1000);
  const cover = named
    .filter((iv) => iv.from < deathMs && iv.to >= deathMs)
    .sort((a, b) => a.from - b.from)[0];
  return {
    longestFreeS: result.maxFreeGapSeconds,
    ...(controlOnly !== undefined && controlOnly !== result.maxFreeGapSeconds
      ? { controlFreeS: controlOnly }
      : {}),
    ...(cover
      ? {
          heldAtDeath: {
            spellName: getEnglishSpellName(cover.spellId),
            fromSeconds: (cover.from - matchStartMs) / 1000,
            lockout: cover.lockout,
            ...(cover.onPetId !== undefined ? { onPet: true as const } : {}),
          },
        }
      : {}),
  };
}

export function wasLockedOutThroughWindow(
  ccSummary: Pick<IPlayerCCTrinketSummary, "playerName" | "ccInstances">,
  deathSeconds: number,
  windowSeconds = LETHAL_WINDOW_SECONDS,
): boolean {
  const result = computeLockoutWindow(ccSummary, deathSeconds, windowSeconds);
  if (!result) return false;
  return result.maxFreeGapSeconds < MIN_FREE_GAP_SECONDS;
}

/**
 * `wasLockedOutThroughWindow` asked of one button: only the controls that do
 * not let it through count as locks, so the answer is the button's own
 * contiguous pressable time in the window (pipeline T659, rulings R218 /
 * R219; codex 85-tk-L12-T659-1 #1: asking whether EVERY control of the
 * window admits the button dropped a Barkskin with 2 s under a Gouge after a
 * Polymorph). `letsPress(ccSpellId)` is the caller's `controlLetsPress`.
 */
export function wasSpellLockedOutThroughWindow(
  ccSummary: Pick<IPlayerCCTrinketSummary, "playerName" | "ccInstances">,
  deathSeconds: number,
  letsPress: (ccSpellId: string) => boolean,
  windowSeconds = LETHAL_WINDOW_SECONDS,
  /** The button's ledger entry: the time it was still on cooldown inside the
   * window is no pressable time (codex 85-tk-L12-T659-1b: a Barkskin back
   * under the Polymorph that followed the Gouge it could have been pressed
   * in). The walk of `freeToPressMsBefore`. */
  cd?: Parameters<typeof cdAvailableAt>[0],
  /** further locks of this button, in seconds from the match start: its
   * kick school locks (`kickClosesButtonAtDeath`, ruling R234) */
  extraLocks: ReadonlyArray<{ fromS: number; toS: number }> = [],
  ask?: StackAsk,
  say: Say = STANDING,
): boolean {
  const readyFor = cd
    ? offCooldownForLastSecondsBy(
        (t) => say.ready(cdReadiness(cd, t, ask)),
        deathSeconds,
        windowSeconds,
      )
    : undefined;
  const locks = ccSummary.ccInstances.filter((cc) => !letsPress(cc.spellId));
  return wasLockedOutThroughWindow(
    {
      playerName: ccSummary.playerName,
      ccInstances:
        readyFor === undefined && extraLocks.length === 0
          ? locks
          : [
              ...locks,
              // a kick lock of the button's school: a lock of its own for
              // the gap rule, like a control that does not let it through
              ...extraLocks.map(
                (k) =>
                  ({
                    spellId: "",
                    atSeconds: k.fromS,
                    durationSeconds: Math.max(0, k.toS - k.fromS),
                  }) as (typeof locks)[number],
              ),
              // on cooldown until `readyFor` before the death: a lock of its
              // own for the gap rule (never a stun — only the gap is read)
              ...(readyFor === undefined
                ? []
                : [
                    {
                      spellId: "",
                      atSeconds: 0,
                      durationSeconds: Math.max(0, deathSeconds - readyFor),
                    } as (typeof locks)[number],
                  ]),
            ],
    },
    deathSeconds,
    windowSeconds,
  );
}

/**
 * Pipeline T672 (user ruling R234, 2026-12-12): a defensive whose school an
 * enemy kick locked inside the lethal window is listed as available but
 * unused (`[DEATH] (Unused: …)`, the kill sequence's `[DEFENSIVE
 * AVAILABLE]`) only when it still had one contiguous pressable second
 * (`MIN_FREE_GAP_SECONDS`) in the window. The kick's lock (its official
 * lockout, `kickLockoutSecondsFor`, read per school by the press reading
 * `pressBlockedIntervalsForSpells` — pet casters, school-lock exemptions and
 * late overrides included) counts with the holder's controls that do not let
 * the button through (`controlLetsPress`, rulings R218–R220 unchanged) and
 * the button's own cooldown (`wasSpellLockedOutThroughWindow`). Once a kick
 * lock applies, every other interval the same press reading stops the
 * button for (a silence, a per-spell hard CC, a disarm) counts too — batch
 * review 85-WSL-B296e-1 #2: 605 7686e97d r6, Strangulate 162.683–163.559
 * took Unending Resolve's last pressable second (count T672-3: 1 of 205
 * kick-locked rows on 605, 0 of 109 on 1215).
 *
 * True: a kick lock of the button's school overlaps the window and no such
 * second was left — do not list it. False when no kick lock of its school
 * overlaps the window: the lists keep their own reading, unchanged.
 * 605 70ff0245 r0: Skull Bash locks Nature 3 s at 77.960, then Maim and
 * Mighty Bash to the death at 82.800 — Ironbark's longest opening 0.516 s.
 * One predicate for both lists and the gate (scan5 `t672`).
 */
export function kickClosesButtonAtDeath(args: {
  holder: ICombatUnit;
  /** the holder's controls (`analyzePlayerCCAndTrinket`); absent = none */
  summary:
    Pick<IPlayerCCTrinketSummary, "playerName" | "ccInstances"> | undefined;
  /** the other side and everything it summoned (`enemySourceIds`) */
  hostileIds: Set<string>;
  spellId: string;
  units: RoundUnits;
  matchStartMs: number;
  deathSeconds: number;
  /** the press would land on the holder itself */
  onSelf: boolean;
  /** …or on this unit */
  targetId?: string;
  /** the button's ledger entry: its time on cooldown is no pressable time */
  cd?: Parameters<typeof cdAvailableAt>[0];
  /** what an unknown control or cooldown counts as (`stackReadiness.ts`) */
  say?: Say;
}): boolean {
  const { holder, spellId, matchStartMs, deathSeconds, onSelf, say } = args;
  const windowStart = Math.max(0, deathSeconds - LETHAL_WINDOW_SECONDS);
  if (deathSeconds <= windowStart) return false;
  const blocked = pressBlockedIntervalsForSpells(
    holder,
    args.hostileIds,
    [spellId],
    args.units,
    onSelf,
    { lifeSavingCounts: true, hardCcPerSpell: true, say },
  )
    .map((iv) => ({
      lockout: iv.lockout,
      fromS: (iv.from - matchStartMs) / 1000,
      toS: (iv.to - matchStartMs) / 1000,
    }))
    .filter((k) => k.toS > windowStart && k.fromS < deathSeconds);
  if (!blocked.some((k) => k.lockout)) return false;
  const pvpTalentIds = new Set<string>(holder.info?.pvpTalents ?? []);
  return wasSpellLockedOutThroughWindow(
    args.summary ?? { playerName: holder.name, ccInstances: [] },
    deathSeconds,
    (ccId) =>
      controlLetsPress({ spellId: ccId, lockout: false }, spellId, {
        pvpTalentIds,
        onSelf,
        lifeSavingCounts: true,
      }),
    LETHAL_WINDOW_SECONDS,
    args.cd,
    blocked,
    { target: args.targetId },
    say,
  );
}

/** Whether the holder had a pressable second for the spell in the lethal window
 * turns on a control the action stack does not know of, and an unknown is left
 * out: a line that says the button was not pressed says nothing. */
export function controlUntoldAtDeath(
  args: Omit<Parameters<typeof kickClosesButtonAtDeath>[0], "say" | "cd">,
): boolean {
  if (!dropsUnknown() || !stackReads("control")) return false;
  const at = (ms: number) => (ms - args.matchStartMs) / 1000;
  return (
    toldOf((say) =>
      wasSpellLockedOutThroughWindow(
        { playerName: args.holder.name, ccInstances: [] },
        args.deathSeconds,
        () => true,
        LETHAL_WINDOW_SECONDS,
        undefined,
        pressBlockedIntervalsForSpells(
          args.holder,
          args.hostileIds,
          [args.spellId],
          args.units,
          args.onSelf,
          { lifeSavingCounts: true, hardCcPerSpell: true, say },
        ).map((iv) => ({ fromS: at(iv.from), toS: at(iv.to) })),
      ),
    ) === undefined
  );
}

/**
 * True only when the player was locked out through the window (per
 * `wasLockedOutThroughWindow` above) AND every CC instance that contributed
 * to that lockout was Stun-category.
 *
 * Why this matters (finding #1, 2026-08-14 final review): `USABLE_WHILE_CC_SPELL_IDS`
 * (cooldowns.ts) is a **stunned**-semantics table — its source is DB2's "usable
 * while stunned" SpellMisc attribute bits (usableWhileCcGenerated.ts) plus a
 * small unconditional gap layer researched the same way. It says nothing about
 * whether an ability is usable while feared, disoriented, or incapacitated.
 * Two consumers (`matchTimelineSections.ts`'s [DEATH] Unused list and the
 * death-unused-defensive candidate producer, emitter deleted 2026-09-24) used
 * to gate their "was this wall exempt from blame" check on
 * `wasLockedOutThroughWindow` + `USABLE_WHILE_CC_SPELL_IDS.has(...)` alone — which meant a player locked out
 * by Fear for the whole lethal window (not a stun) could still be blamed for
 * not pressing e.g. 1022 Blessing of Protection, because 1022 happens to sit in
 * the *stunned* table (confirmed usable-while-stunned by user sign-off — but
 * that sign-off explicitly recorded 1022's feared dimension as `false`, see
 * task-2-report.md anchors). A lockout window that contains ANY non-stun hard
 * CC must therefore be exempted unconditionally, not checked against the
 * stunned table at all — only a lockout window built entirely from stun CC may
 * consult it.
 */
export function wasLockedOutByStunOnly(
  ccSummary: Pick<IPlayerCCTrinketSummary, "playerName" | "ccInstances">,
  deathSeconds: number,
  windowSeconds = LETHAL_WINDOW_SECONDS,
): boolean {
  const result = computeLockoutWindow(ccSummary, deathSeconds, windowSeconds);
  if (!result) return false;
  return (
    result.maxFreeGapSeconds < MIN_FREE_GAP_SECONDS &&
    result.allContributingAreStun
  );
}

/**
 * The CC auras of the lethal window (`[death - windowSeconds, death]`, the
 * window `wasLockedOutByStunOnly` judges) — when that test is true, the
 * stuns the unit was held by. What a school-limited purge is checked against
 * (`usableWhileStunned`'s third argument; ruling U-T1: Blessing of
 * Protection gets its caster out of a physical stun only).
 */
export function lockoutWindowCcSpellIds(
  ccSummary: Pick<IPlayerCCTrinketSummary, "ccInstances">,
  deathSeconds: number,
  windowSeconds = LETHAL_WINDOW_SECONDS,
): string[] {
  const windowStart = Math.max(0, deathSeconds - windowSeconds);
  return ccSummary.ccInstances
    .filter(
      (cc) =>
        cc.atSeconds < deathSeconds &&
        cc.atSeconds + cc.durationSeconds > windowStart,
    )
    .map((cc) => cc.spellId);
}

// Per-spell reach for "could this teammate have thrown it": official DB2 via
// data/spellReachGenerated.json (GH #34 batch 4 ②, user ruling 2026-08-29) —
// cast range for targeted spells, range + radius for placed areas, radius for
// caster-centred auras. The old single constant (40 yd, "all are 40-yard
// targeted spells") was false for 6 of 15: Time Dilation and Anti-Magic Zone
// are 30 yd, Rallying Cry / Aura Mastery / Darkness / Zephyr are auras.
// Darkness 196718 has no radius anywhere in DB2 (the 8 yd zone lives on the
// area-trigger object), so it is the one hand value here, with provenance.
// Anything missing from the table falls back to the old 40 — never lower,
// so an unlisted spell cannot start acquitting teammates silently.
const EXTERNAL_REACH_FALLBACK_YARDS = 40;
const EXTERNAL_REACH_HAND_OVERRIDES: Record<string, number> = {
  "196718": 8, // Darkness — zone radius; not derivable from SpellEffect/SpellRadius
};
// GH #83 (user ruling 2026-09-23, "戒律牧46码必须修 看天赋修"): the reach is
// the CASTER's — the caster's range / radius talents applied through
// `spellReachForCaster` (Phantom Reach: Pain Suppression / Guardian Spirit
// 46 yd; Astral Influence: Ironbark 45). Without a caster the official
// number stands, exactly as before.
export function externalReachYards(
  spellId: string,
  caster?: Parameters<typeof spellReachForCaster>[0],
): number {
  const hand = EXTERNAL_REACH_HAND_OVERRIDES[spellId];
  if (hand !== undefined) return hand;
  return spellReachForCaster(caster, spellId) ?? EXTERNAL_REACH_FALLBACK_YARDS;
}

/**
 * Could a POSITIONAL wall (`MITIGATION_TABLE` `positional`: Darkness' 8 yd
 * zone) have covered ANOTHER unit — did its holder stand within the wall's
 * reach of that unit at `atMs`? The 2026-07-30 ruling ("Darkness counts as
 * 40 % but position MUST be evaluated") for every consumer that names such a
 * wall on somebody else's behalf (triage menu-coverage F-MC1, ruling A58:
 * cd-hoarded's accusation set; the kill sequence's [DEFENSIVE AVAILABLE]).
 * Non-positional spells always pass. A missing position sample fails CLOSED:
 * a sampling gap must not put a wall in somebody's hand.
 */
export function positionalWallReaches(
  spellId: string,
  holder: ICombatUnit,
  target: ICombatUnit,
  atMs: number,
): boolean {
  return positionalWallReach(spellId, holder, target, atMs) === "reaches";
}

/**
 * The three answers behind `positionalWallReaches`, for a reader that must
 * tell "stood too far" from "the log has no position": `reaches` (not a
 * positional wall, or within its reach), `out-of-reach` (both positions
 * sampled, farther than the reach), `unknown` (a sample is missing). An
 * ACCUSATION reads `positionalWallReaches` — unknown fails closed there; a
 * FACT that says "out of reach" (the [RES] row under a friendly death, B14a)
 * reads `out-of-reach` only. One sampler, one reach, one instant.
 */
export function positionalWallReach(
  spellId: string,
  holder: ICombatUnit,
  target: ICombatUnit,
  atMs: number,
): "reaches" | "out-of-reach" | "unknown" {
  if (!MITIGATION_TABLE[spellId]?.positional) return "reaches";
  const a = getUnitPositionAtTime(holder, atMs, LOS_SWEEP_GAP_MS);
  const b = getUnitPositionAtTime(target, atMs, LOS_SWEEP_GAP_MS);
  if (!a || !b) return "unknown";
  return distanceBetween(a, b) <= externalReachYards(spellId, holder)
    ? "reaches"
    : "out-of-reach";
}

/**
 * Could a defensive that is pressed ON AN ENEMY (`ENEMY_TARGET_DEFENSIVE_IDS`:
 * Touch of Karma) have been pressed at `atMs` — did a living enemy stand
 * within the holder's reach (`spellReachForCaster`) of them? Codex review of
 * cd-hoarded F-W6, round 6: a rooted Windwalker was named for holding Karma
 * while the only enemy stood 40 yd away. Every other spell passes. Like
 * `positionalWallReaches` and for the same consumers (cd-hoarded's
 * accusation set, the kill sequence's [DEFENSIVE AVAILABLE]) plus the
 * `[DEATH] (Unused: …)` list (codex round 7); a missing
 * position sample or an unknown reach fails CLOSED. GH #141 item 5 (T25):
 * the enemy must also be in line of sight — not blocked on either reading
 * (`losBlockedOnEitherReading`, T635), falsified only (an unmapped arena, no
 * `zoneId`, no sample pair, or a unit on an elevated structure passes).
 */
export function enemyTargetReaches(
  spellId: string,
  holder: ICombatUnit,
  enemies: readonly ICombatUnit[],
  atMs: number,
  zoneId?: string,
): boolean {
  if (!ENEMY_TARGET_DEFENSIVE_IDS.has(spellId)) return true;
  const reach = spellReachForCaster(holder, spellId);
  const a = getUnitPositionAtTime(holder, atMs, LOS_SWEEP_GAP_MS);
  if (reach === null || !a) return false;
  return enemies.some((e) => {
    if (isDeadAt(e, atMs)) return false;
    const b = getUnitPositionAtTime(e, atMs, LOS_SWEEP_GAP_MS);
    if (!b || distanceBetween(a, b) > reach) return false;
    if (!zoneId) return true;
    // "could have pressed it on this enemy" is the assertion, so it stands
    // down when EITHER reading — the nearest raw samples or the interpolated
    // points — says blocked (`losBlockedOnEitherReading`; pipeline T635,
    // user ruling R189 / R72; raw pair alone from T25 until then). Distance
    // keeps interpolating. No answer on either = LoS not disproven.
    return (
      losBlockedOnEitherReading(zoneId, holder, e, atMs, LOS_SWEEP_GAP_MS) !==
      true
    );
  });
}

/**
 * Could `unit` not press ONE named option before it died: no free stretch of
 * `MIN_FREE_GAP_SECONDS` to press it inside the lethal window
 * (`deathWindowFreedom`, asked for that spell: controls, silences, kick
 * lockouts on its school, a stun the game does not let it through, time it
 * could not pay for it). The death block's reading of a missed option — the
 * `was in CC` of `[DEATH]`'s unused immunity and missed external — and, since
 * pipeline T197, of the desktop death card's cheaper alternatives
 * (`cheaperDefensivesAtDeath`).
 */
export function deathOptionLock(p: {
  unit: ICombatUnit;
  /** the other side's players and their summons (`enemySourceIds`) */
  cannotCastSourceIds: Set<string>;
  combat: { startTime: number; endTime?: number };
  /** the death, seconds since the round's start */
  atSeconds: number;
  optionSpellId: string;
  /** the option lands on the holder itself (the unit's own save) */
  optionOnSelf: boolean;
  roundUnits?: readonly ICombatUnit[];
  /** what an unknown counts as (`stackReadiness.ts`) */
  say?: Say;
}): { locked: boolean; freedom?: IDeathWindowFreedom } {
  const freedom = deathWindowFreedom(
    p.unit,
    p.cannotCastSourceIds,
    p.combat.startTime,
    p.atSeconds,
    LETHAL_WINDOW_SECONDS,
    p.optionSpellId,
    p.roundUnits,
    typeof p.combat.endTime === "number"
      ? { startTime: p.combat.startTime, endTime: p.combat.endTime }
      : undefined,
    p.optionOnSelf,
    p.say,
  );
  return freedom
    ? { locked: freedom.longestFreeS < MIN_FREE_GAP_SECONDS, freedom }
    : { locked: false };
}

/**
 * The shorter-cooldown saves a unit that died with `unpressed` (one of its
 * unused immunities; `victimCds` is `cheaperAlternativesLedger`) in hand could have
 * pressed instead — the desktop death card's 更省替代. The list is
 * `findCheaperDefensiveAlternatives` at the death, in a self-cast context,
 * each alternative asked whether it could be pressed at all before the death
 * (`deathOptionLock`). Before T197 the card asked nothing: 1 of the 41
 * immunity pills with a ledger row on the 605 capture named a save its
 * holder had no free moment to press (Ice Barrier beside an unused Ice
 * Block, the mage held through the whole window). A fear or a disorient
 * counts as holding the unit here, as it does for the immunity itself — the
 * death block's reading, not the `cheaper available:` note's, which leaves a
 * non-stun hard control unjudged (T100): the card may leave out an
 * alternative the game would have let through one, and never names one that
 * was blocked. Re-runnable check `packages/eval/scripts/scan5/t197.ts`.
 */
/**
 * The ledger the alternatives of `cheaperDefensivesAtDeath` are read from:
 * the loadout's (`extractMajorCooldowns(…, { withBaselineOnly: true })`),
 * the one the prompt's `cheaper available:` note reads. A ready button its
 * holder owns on the spec baseline alone is an alternative (T440, GH #225
 * R5, user ruling 2026-12-02: P-W6 blocks the "should have pressed"
 * accusation, not the button's existence) — read from the evidence-owned
 * ledger, the card named Divine Protection or not by whether it was pressed
 * at some other point of the round. The `unpressed` immunity itself stays a
 * row of the evidence-owned ledger: which immunities the card lists is the
 * death block's call and does not move here.
 */
export function cheaperAlternativesLedger(
  unit: ICombatUnit,
  combat: AtomicArenaCombat,
): IMajorCooldownInfo[] {
  return extractMajorCooldowns(unit, combat, { withBaselineOnly: true });
}

/** Did the unit have a free stretch (`MIN_FREE_GAP_SECONDS`) between the
 * moment `spellId` came off cooldown and its death? True when the button was
 * ready through the whole lethal window (`deathOptionLock` has asked that
 * window already) or the ledger has no ready stretch to read. */
function readyWhileFreeBeforeDeath(
  p: {
    unit: ICombatUnit;
    victimCds: IMajorCooldownInfo[];
    atSeconds: number;
    cannotCastSourceIds: Set<string>;
    combat: { startTime: number; endTime?: number };
    roundUnits?: readonly ICombatUnit[];
  },
  spellId: string,
): boolean {
  const w = p.victimCds
    .find((c) => c.spellId === spellId)
    ?.readyWindows?.find(
      (x) => p.atSeconds >= x.fromSeconds && p.atSeconds <= x.toSeconds,
    );
  if (!w) return true;
  const readyS = p.atSeconds - w.fromSeconds;
  const cd = p.victimCds.find((c) => c.spellId === spellId)!;
  if (
    stackOn() &&
    !sayingHeld().ready(
      cdReadiness(
        cd,
        Math.max(w.fromSeconds, p.atSeconds - LETHAL_WINDOW_SECONDS),
      ),
    )
  )
    return false;
  if (readyS >= LETHAL_WINDOW_SECONDS) return true;
  if (readyS < MIN_FREE_GAP_SECONDS) return false;
  const free = deathWindowFreedom(
    p.unit,
    p.cannotCastSourceIds,
    p.combat.startTime,
    p.atSeconds,
    readyS,
    spellId,
    p.roundUnits,
    typeof p.combat.endTime === "number"
      ? { startTime: p.combat.startTime, endTime: p.combat.endTime }
      : undefined,
    true,
    sayingHeld(),
  );
  return !free || free.longestFreeS >= MIN_FREE_GAP_SECONDS;
}

export function cheaperDefensivesAtDeath(p: {
  unit: ICombatUnit;
  unpressed: IMajorCooldownInfo;
  victimCds: IMajorCooldownInfo[];
  /** the death, seconds since the round's start */
  atSeconds: number;
  cannotCastSourceIds: Set<string>;
  combat: { startTime: number; endTime?: number; zoneId?: string };
  roundUnits?: readonly ICombatUnit[];
  /** the other side's players: with them, a defensive cast on an enemy
   * (Touch of Karma) is offered only with one alive in its reach at the
   * death (`enemyTargetReaches`). Absent ⇒ no such gate. */
  enemies?: readonly ICombatUnit[];
}): string[] {
  const enemies = p.enemies;
  return findCheaperDefensiveAlternatives(
    p.unpressed,
    p.victimCds,
    p.atSeconds,
    {
      // pipeline T197 (GH #221 group 1): the card passed no gate at all —
      // one that could not be pressed before the death is no alternative,
      // by the reading the same pill's 当时被控 comes from
      // an Aura Mastery that is no wall in the unit's hand this round is no
      // cheaper save — the `cheaper available:` note's reading
      // (`isNoWallButtonOf`; batch review 80-PIPE-170d-B156 note 3). A
      // caller with no round end gets no such filter.
      isNoWall: (spellId) =>
        typeof p.combat.endTime === "number" &&
        isNoWallButtonOf(spellId, p.unit, {
          startTime: p.combat.startTime,
          endTime: p.combat.endTime,
        }),
      pressBlocked: (spellId) =>
        deathOptionLock({
          unit: p.unit,
          cannotCastSourceIds: p.cannotCastSourceIds,
          combat: p.combat,
          atSeconds: p.atSeconds,
          optionSpellId: spellId,
          optionOnSelf: true,
          roundUnits: p.roundUnits,
          say: sayingHeld(),
        }).locked ||
        // T464 (codex 85-tk-L8-T464-1 #1): …and free WHILE it was ready. An
        // alternative that came off cooldown inside the lethal window is
        // asked for a free stretch from then to the death, not anywhere in
        // the window (605 s3/2-6-18 r6 2:37: Alter Time, ready for the last
        // 0.1 s, beside an unused Ice Block; s3/25-1-178 r1 2:18: Ice
        // Barrier, ready for the last 1.3 s with the mage held through them)
        !readyWhileFreeBeforeDeath(p, spellId),
      hasTarget: enemies
        ? (spellId) =>
            enemyTargetReaches(
              spellId,
              p.unit,
              enemies,
              p.combat.startTime + p.atSeconds * 1000,
              p.combat.zoneId,
            )
        : undefined,
    },
  );
}

export function buildDeathOutcomeSummary(
  combat: Pick<AtomicArenaCombat, "startTime"> & {
    zoneId?: string;
    endTime?: number;
  },
  friends: ICombatUnit[],
  ccSummaries: Pick<IPlayerCCTrinketSummary, "playerName" | "ccInstances">[],
  /**
   * Returns the ledger's **resolved** entry for a unit's spell (i.e. the
   * exact value the `[RES]` ledger renders, talent modifiers and per-cast
   * overrides included — Guardian Angel, reliability audit C4). When
   * provided it takes precedence over the constants in the
   * EXTERNAL_DEFENSIVE_SPELLS table below.
   *
   * Why it must be provided: this table used to carry its own
   * cooldownSeconds, maintained separately from the main path
   * (extractMajorCooldowns → spellEffectData + talent modifiers), so one spell
   * had two values. Evidence (2026-07-20, ord 041): this table said Ironbark
   * was 45s while the ledger resolved 65s, so after a cast at 0:52 this block
   * judged it "available" at 1:53 while the ledger wrote
   * `cd:Ironbark(7s)` for the same second — the same prompt drawing opposite
   * conclusions about the same cooldown. Single-source predicate: an
   * availability judgement must consume the same cooldown value.
   */
  resolvedCooldownSeconds?: (
    unit: ICombatUnit,
    spellId: string,
  ) =>
    | Pick<
        IMajorCooldownInfo,
        "casts" | "cooldownSeconds" | "charges" | "sharedCasts"
      >
    | undefined,
  /**
   * Triage death-kill F-M1: enemy players ∪ their pets, for the
   * missed-options tags' cannot-cast test (`wasLockedOutByCannotCast`).
   * Absent = the hard-CC test from `ccSummaries`, as before.
   */
  cannotCastSourceIds?: Set<string>,
  /**
   * The round's units, with `cannotCastSourceIds`: an option the holder's
   * PET casts is asked of the pet's cannot-cast intervals, not the holder's
   * (`cannotCastIntervalsForSpells`). Absent = every option is the holder's.
   */
  roundUnits?: readonly ICombatUnit[],
): IDeathOutcomeSummary {
  const matchStartMs = combat.startTime;
  // death-kill F-M1 / F-M2: with the hostile sources, the cannot-cast
  // predicate decides the tag and supplies the free stretch; without them the
  // hard-CC test, as before
  const controlledOf = (l: {
    locked: boolean;
    freedom?: IDeathWindowFreedom;
  }): boolean =>
    l.freedom
      ? (l.freedom.controlFreeS ?? l.freedom.longestFreeS) <
        MIN_FREE_GAP_SECONDS
      : l.locked;
  const lockAt = (
    unit: ICombatUnit,
    summary:
      Pick<IPlayerCCTrinketSummary, "playerName" | "ccInstances"> | undefined,
    atSeconds: number,
    // FT-T10: the immunity / external the line names
    optionSpellId: string,
    // the option lands on the holder itself (the unit's own immunity)
    optionOnSelf: boolean,
  ):
    | {
        locked: boolean;
        controlled?: boolean;
        freedom?: IDeathWindowFreedom;
        freedomUntold?: true;
      }
    | undefined => {
    if (cannotCastSourceIds) {
      const read = (say: Say) =>
        deathOptionLock({
          unit,
          cannotCastSourceIds,
          combat,
          atSeconds,
          optionSpellId,
          optionOnSelf,
          roundUnits,
          say,
        });
      // the seconds turn on what nothing is said of (`untold`) more easily
      // than the answer: that is told without them
      const answer = (say: Say, seconds: boolean) => {
        const l = read(say);
        return {
          locked: l.locked,
          controlled: controlledOf(l),
          // (as the line prints them)
          ...(seconds && l.freedom && { note: freedomNote("", l.freedom) }),
        };
      };
      if (toldOf((say) => answer(say, true))) return read(sayingHeld());
      const bare = toldOf((say) => answer(say, false));
      return bare && { ...bare, freedomUntold: true as const };
    }
    return {
      locked: summary ? wasLockedOutThroughWindow(summary, atSeconds) : false,
    };
  };
  const events: IDeathOutcomeEvent[] = [];

  // B29: pre-build lockout intervals once per (unit, spell) pair to avoid O(N) filter+sort per death
  const lockoutCache = new Map<string, LockoutIntervals>();
  const getLockoutIntervals = (
    unit: ICombatUnit,
    spellId: string,
  ): LockoutIntervals => {
    const key = `${unit.id}:${spellId}`;
    if (!lockoutCache.has(key))
      lockoutCache.set(key, buildLockoutIntervals(unit, spellId, matchStartMs));
    return lockoutCache.get(key) ?? [];
  };

  for (const unit of friends) {
    for (const deathRecord of unit.deathRecords) {
      const atSeconds = (deathRecord.timestamp - matchStartMs) / 1000;
      const ccSummary = ccSummaries.find((s) => s.playerName === unit.name);

      const availableImmunities: IDeathImmuneAvailable[] = [];
      for (const [spellId, spell] of Object.entries(IMMUNITY_SPELLS)) {
        if (!spell.specs.includes(unit.spec)) continue;
        // Talent-ownership gate (issue #8 / BACKLOG #23-1): the spec table
        // only says the spec COULD take the spell. A confirmed "didn't talent
        // it" verdict must not produce a "had X available" claim; "unknown"
        // (old archives, baseline spells) passes through — never filter on
        // missing data. Per-round unit (Solo Shuffle talents change between
        // rounds), see talentOwnershipOf's granularity contract.
        if (talentOwnershipOf(unit, spellId) === "no") continue;
        if (
          !isReadyInTimeAt(
            unit,
            spellId,
            cooldownSourceOf(
              unit,
              spellId,
              spell.cooldownSeconds,
              resolvedCooldownSeconds?.(unit, spellId),
              matchStartMs,
            ),
            atSeconds,
            matchStartMs,
            spell.resetSpellIds,
            undefined,
            sayingHeld(),
          )
        )
          continue;
        if (
          spell.lockoutSpellId &&
          // Light's Revocation: a holder casts Divine Shield through
          // Forbearance (forbearanceBlocks, the death-line gate's predicate)
          !(
            spell.lockoutSpellId === FORBEARANCE_AURA_ID &&
            !forbearanceBlocks(unit, spellId)
          ) &&
          // FT F22: Hypothermia through the one reader (`hypothermiaUntil`).
          // The interval walk below ends a lockout at the REMOVED the unit's
          // own death writes, a few ms before the death it is asked about.
          (spell.lockoutSpellId === HYPOTHERMIA_AURA_ID
            ? hypothermiaUntil(unit, atSeconds, matchStartMs) !== undefined
            : // FT F22's twin for Forbearance (predicate-index, 2026-10-24):
              // `selfForbearanceActiveAt` ignores the REMOVED the death
              // writes, so a paladin dying under a self Blessing of
              // Protection's Forbearance no longer reads "died with Divine
              // Shield available"
              spell.lockoutSpellId === FORBEARANCE_AURA_ID
              ? selfForbearanceActiveAt(
                  unit,
                  [...(roundUnits ?? [unit])],
                  atSeconds,
                  matchStartMs,
                )
              : isLockedOutAt(
                  getLockoutIntervals(unit, spell.lockoutSpellId),
                  atSeconds,
                ))
        )
          continue;
        const immReady = toldOf((say) => ({
          forS: offCooldownForLastSeconds(
            unit,
            spellId,
            cooldownSourceOf(
              unit,
              spellId,
              spell.cooldownSeconds,
              resolvedCooldownSeconds?.(unit, spellId),
              matchStartMs,
            ),
            atSeconds,
            matchStartMs,
            spell.resetSpellIds,
            undefined,
            undefined,
            say,
          ),
        }));
        // in hand at the death; since when is not told, nor then how much of
        // it was free
        const sinceUntold = !immReady;
        const immReadyFor = immReady?.forS;
        const lock = lockAt(unit, ccSummary, atSeconds, spellId, true);
        if (!lock) continue; // free to press it or not: not told
        availableImmunities.push({
          spellId,
          spellName: spell.name,
          wasInCC: lock.locked,
          ...(lock.freedom && !sinceUntold ? { freedom: lock.freedom } : {}),
          ...((lock.freedomUntold || (sinceUntold && !lock.locked)) && {
            freedomUntold: true as const,
          }),
          ...(immReadyFor !== undefined
            ? { offCooldownForLastS: immReadyFor }
            : {}),
        });
      }

      const deathMs = deathRecord.timestamp;
      const dyingPos = getUnitPositionAtTime(unit, deathMs);

      const missedExternals: IMissedExternal[] = [];
      for (const teammate of friends) {
        if (teammate.id === unit.id) continue;
        // A teammate who is already dead at this death cannot cast an external — don't list their
        // tools as "available" (would blame a dead player for not saving a later death).
        if (
          teammate.deathRecords.some((d) => d.timestamp < deathRecord.timestamp)
        )
          continue;
        const teammateCCSummary = ccSummaries.find(
          (s) => s.playerName === teammate.name,
        );

        // B27: skip if teammate was LoS-blocked at death time; the per-spell
        // reach check happens inside the spell loop (GH #34 ②).
        const casterPos = getUnitPositionAtTime(teammate, deathMs);
        const casterDistance =
          dyingPos && casterPos ? distanceBetween(dyingPos, casterPos) : null;
        // …on either reading inside the LoS sweep gap — the raw sample
        // pair or the points interpolated to the death
        // (`losBlockedOnEitherReading`; T172, GH #218 item 12.5; user
        // ruling R72): "had <external> available" is the claim, so it is
        // made only where no reading says the caster could not see the
        // dying unit
        if (
          combat.zoneId &&
          losBlockedOnEitherReading(
            combat.zoneId,
            teammate,
            unit,
            deathMs,
            LOS_SWEEP_GAP_MS,
          ) === true
        )
          continue;

        const reachUnsampled = [teammate, unit]
          .filter(
            (u) => !getUnitPositionAtTime(u, deathMs, LOS_SWEEP_GAP_MS),
          )
          .map((u) => u.name);

        for (const [spellId, spell] of Object.entries(
          EXTERNAL_DEFENSIVE_SPELLS,
        )) {
          const everCast = teammate.spellCastEvents.some(
            (e) =>
              e.spellId === spellId &&
              e.logLine.event === LogEvent.SPELL_CAST_SUCCESS,
          );
          // the spec list, else ownership (codex R6C-04 #3: a Holy
          // paladin's PvP-talent Blessing of Spellwarding was dropped by the
          // Protection-only list before ownership was asked)
          if (
            !everCast &&
            !spell.specs.includes(teammate.spec) &&
            !playerTalentIdSets(teammate).pvpTalentIds.has(spellId) &&
            !playerTalentIdSets(teammate).talentedSpellIds?.has(spellId)
          )
            continue;
          if (
            casterDistance !== null &&
            casterDistance > externalReachYards(spellId, teammate)
          )
            continue;
          // Talent-ownership gate (issue #8 / BACKLOG #23-1): PW:Barrier &co
          // are choice-node talents most players skip — a Disc priest without
          // the talent must not be told "you had Power Word: Barrier
          // available". Confirmed "no" filters; "unknown" passes (never
          // filter on missing data). Cast evidence returns "yes" inside the
          // predicate, so the everCast case above stays covered. Per-round
          // unit (Solo Shuffle talents change between rounds).
          if (talentOwnershipOf(teammate, spellId) === "no") continue;
          // an Aura Mastery that is no wall in this teammate's hand
          // (Concentration Aura: silence / interrupt immunity, no reduction)
          // is no missed external — nothing for the death audit to price
          // (`isNoWallButtonOf`, ruling R53; codex 85-tk-WIN-T213-2 #1)
          if (
            combat.endTime !== undefined &&
            isNoWallButtonOf(spellId, teammate, {
              startTime: combat.startTime,
              endTime: combat.endTime,
            })
          )
            continue;
          // Prefer the **resolved** cooldown (same source as the [RES] ledger,
          // talent modifiers included); only fall back to this table's
          // constant when it is unavailable. See the root-cause note at this
          // function's signature.
          if (
            !isReadyInTimeAt(
              teammate,
              spellId,
              cooldownSourceOf(
                teammate,
                spellId,
                spell.cooldownSeconds,
                resolvedCooldownSeconds?.(teammate, spellId),
                matchStartMs,
              ),
              atSeconds,
              matchStartMs,
              undefined,
              { target: unit.id },
              sayingHeld(),
            )
          )
            continue;
          const extReady = toldOf((say) => ({
            forS: offCooldownForLastSeconds(
              teammate,
              spellId,
              cooldownSourceOf(
                teammate,
                spellId,
                spell.cooldownSeconds,
                resolvedCooldownSeconds?.(teammate, spellId),
                matchStartMs,
              ),
              atSeconds,
              matchStartMs,
              undefined,
              undefined,
              { target: unit.id },
              say,
            ),
          }));
          // (as the immunities above)
          const sinceUntold = !extReady;
          const extReadyFor = extReady?.forS;
          // …pressable for this unit just before the death (Forbearance /
          // Hypothermia — `lockoutDebuffStopsPressAtDeath`) and covering
          // what was killing it (`saveCoversPressureOn`) — the [DEATH]
          // Unused list's two tests (codex R6C-04 #1 / #2)
          if (
            lockoutDebuffStopsPressAtDeath(
              teammate,
              spellId,
              unit,
              friends,
              atSeconds,
              matchStartMs,
            ) ||
            !saveCoversPressureOn(spellId, unit, deathMs, {
              recordsAttackSpell: documentRecordsAttackSpell(friends),
            })
          )
            continue;
          const l = lockAt(
            teammate,
            teammateCCSummary,
            atSeconds,
            spellId,
            false,
          );
          if (!l) continue; // free to give it or not: not told
          missedExternals.push({
            casterName: teammate.name,
            casterSpec: specToString(teammate.spec),
            spellId,
            spellName: spell.name,
            ...(reachUnsampled.length > 0 ? { reachUnsampled } : {}),
            ...(() => {
              // controlled = control and lockout alone; a stretch the
              // caster could not pay for is its own fact (07c #3)
              const controlled = l.controlled ?? controlledOf(l);
              return {
                casterWasInCC: controlled,
                ...(l.locked && !controlled
                  ? { casterCouldNotPay: true as const }
                  : {}),
                ...(l.freedom && !sinceUntold
                  ? { casterFreedom: l.freedom }
                  : {}),
                ...((l.freedomUntold || (sinceUntold && !controlled)) && {
                  freedomUntold: true as const,
                }),
              };
            })(),
            ...(extReadyFor !== undefined
              ? { offCooldownForLastS: extReadyFor }
              : {}),
            ...(() => {
              const cfReadyFor = offCooldownForLastSeconds(
                teammate,
                spellId,
                cooldownSourceOf(
                  teammate,
                  spellId,
                  spell.cooldownSeconds,
                  resolvedCooldownSeconds?.(teammate, spellId),
                  matchStartMs,
                ),
                atSeconds,
                matchStartMs,
                undefined,
                // the walk stops before taking the slack back off: a return
                // up to that slack after the window opens reads "available"
                COUNTERFACTUAL_WINDOW_S + CD_INSTANT_SLACK_S,
                { target: unit.id },
                // (priced on what was shown to be in hand)
                sayingHeld(),
              );
              return cfReadyFor !== undefined
                ? { offCooldownSinceS: atSeconds - cfReadyFor }
                : {};
            })(),
          });
        }
      }

      if (availableImmunities.length > 0 || missedExternals.length > 0) {
        events.push({
          deadPlayer: unit.name,
          deadPlayerSpec: specToString(unit.spec),
          atSeconds,
          availableImmunities,
          missedExternals,
        });
      }
    }
  }

  return { events };
}

/** death-kill F-M2 (cc-dr X-M2: the number is the LONGEST contiguous free
 * gap, the one `MIN_FREE_GAP_SECONDS` tests — not the total free time), and
 * what held the unit through the death when a cannot-cast interval covers
 * it. When that interval sat on the unit's PET (the option is a spell the
 * pet casts) the clause says so — it must not read as the unit's own CC. */
function freedomNote(
  who: string,
  f: IDeathWindowFreedom,
  offCooldownForLastS?: number,
): string {
  const pet = f.heldAtDeath?.onPet ? "its pet " : "";
  const held = f.heldAtDeath
    ? f.heldAtDeath.lockout
      ? `, then ${pet}school-locked (${f.heldAtDeath.spellName}) from ${fmtTime(f.heldAtDeath.fromSeconds)} through the death`
      : `, then ${pet}in ${f.heldAtDeath.spellName} from ${fmtTime(f.heldAtDeath.fromSeconds)} through the death`
    : "";
  // the free stretch reads CC alone; the cooldown is the other half
  const ready =
    offCooldownForLastS !== undefined
      ? ` (off cooldown only for the last ${offCooldownForLastS.toFixed(1)}s)`
      : "";
  return `, ${who}longest stretch free to cast it ${f.longestFreeS.toFixed(1)}s of the last ${LETHAL_WINDOW_SECONDS}s${ready}${held}`;
}

/** How the section's two words read (advice repair 02, 2026-12-26): the
 * lines were quoted as "ready" and as "a continuous window to cast". */
export const MISSED_OPTIONS_READING =
  "  (`available` = off cooldown on the cooldown ledger — for a spell not used yet in this log, a reading no cast confirms. `free to cast it` = time outside the cannot-cast spans the log shows; the unit's own casts and global cooldown inside that time are not subtracted, so it is not a continuous window to press.)";

/** The clause a missed-external line ends with when a position was not
 *  sampled near the death (`IMissedExternal.reachUnsampled`). */
export function missedExternalReachNote(
  unsampled: readonly string[] | undefined,
): string {
  return unsampled && unsampled.length > 0
    ? // the guarded sampler's two refusals, both said (codex round 6 #5: a
      // first row 100 ms after the death is "logged within 3s" of it)
      ` (reach not checked: no position of ${unsampled.join(" or ")} can be read at the death — the nearest logged one is more than ${LOS_SWEEP_GAP_MS / 1000}s away, or none is logged before it)`
    : "";
}

export function formatDeathOutcomeForContext(
  summary: IDeathOutcomeSummary,
): string {
  if (summary.events.length === 0) return "";
  const lines: string[] = ["DEATHS WITH MISSED OPTIONS", MISSED_OPTIONS_READING];
  for (const ev of summary.events) {
    const t = fmtTime(ev.atSeconds);
    for (const imm of ev.availableImmunities) {
      const ccNote = imm.freedom
        ? freedomNote("", imm.freedom, imm.offCooldownForLastS)
        : imm.freedomUntold
          ? ""
          : imm.wasInCC
            ? ", was in CC"
            : ", was not CC'd";
      lines.push(
        `  [${t}] ${ev.deadPlayerSpec} (${ev.deadPlayer}) — had ${imm.spellName} available${ccNote}`,
      );
    }
    for (const ext of ev.missedExternals) {
      const ccNote = ext.casterFreedom
        ? freedomNote("caster's ", ext.casterFreedom, ext.offCooldownForLastS)
        : ext.freedomUntold
          ? ""
          : ext.casterWasInCC
            ? ", caster in CC"
            : ", caster was free";
      lines.push(
        `  [${t}] ${ev.deadPlayer} died — ${ext.casterName} had ${ext.spellName} available${ccNote}${missedExternalReachNote(ext.reachUnsampled)}`,
      );
    }
  }
  return lines.join("\n");
}
