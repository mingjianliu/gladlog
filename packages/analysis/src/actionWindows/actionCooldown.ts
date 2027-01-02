import { parseLine } from "@gladlog/parser";
import { classIdOf } from "@gladlog/parser/src/l3/data/specToClass";
import { decodeFlags } from "@gladlog/parser/src/l3/flags";
import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitPowerType,
  CombatUnitSpec,
  type ICombatUnit,
  type ISpellEvent,
  LogEvent,
} from "@gladlog/parser-compat";

import { abilityProfile } from "../data/abilityProfile";
import { isHasteScaledCooldown } from "../data/hasteScaledCooldowns";
import { NO_COOLDOWN_ROW_BUTTON_IDS } from "../data/noCooldownRowButtons";
import { PVP_TALENT_POOL_GENERATED } from "../data/pvpTalentPoolGenerated";
import { PVP_TALENT_REPLACES_GENERATED } from "../data/pvpTalentReplacesGenerated";
import { SHARED_CD_RACIAL_SPELL_IDS } from "../data/racialAbilities";
import { SPELL_TO_CLASSES } from "../data/spellClassMapGenerated";
import { effectiveCooldownSeconds, shortSpellRecoveryMs, spellEffectData } from "../data/spellEffectData";
import {
  EVENT_COOLDOWN_REDUCTIONS,
  TIME_SPIRAL_FREE_PRESSES,
} from "../data/talentScriptedCooldowns";
import { isButtonPress } from "../utils/castCommitSpans";
import { COMPANION_CAST_ROWS } from "../utils/castPress";
import { AURA_BEFORE_CAST_ROW_MAX_MS as auraLag } from "../utils/castRowLag";
import {
  canonicalSpellId,
  CD_INSTANT_SLACK_S,
  conditionalCooldownsOf,
  cooldownMayReturnEarlyFor,
  FORBEARANCE_AURA_ID,
  FORBEARANCE_GATED_IDS,
  forbearanceBlocks,
  HYPOTHERMIA_AURA_ID,
  HYPOTHERMIA_GATED_IDS,
  isHealerSpec,
  spendsSharedChargeOf,
  talentReplacementsOf,
  unitCooldownOf,
  unitHoldsScriptedTalent,
} from "../utils/cooldowns";
import { METAMORPHOSIS_ID } from "../utils/demonForm";
import { LOCK_LATE_OVERRIDE_BUFFS } from "../utils/lockLateOverride";
import { logInstantOf } from "../utils/logEra";
import {
  METAMORPHOSIS_LANDING_DUE,
  metamorphosisLandingDue,
} from "../utils/offensiveAuraOccurrences";
import { historyClock } from "../utils/openingHistory";
import { MEDALLION_SPELL_ID } from "../utils/pvpTrinketUses";
import type { CastFailedEvent } from "../utils/rawStreams";
import type { RechargeTrace } from "../utils/replayCooldown";
import { makeReplayCooldown, type ReplayEvidence } from "../utils/replayCooldown";
import { replayCooldownGap } from "../utils/replayCooldownGap";
import { isResyncBatchAt } from "../utils/resyncBatch";
import { eventTextAt, linesAsSource, roundLinesOf, type RoundLineSource, roundLineText } from "../utils/roundLines";
import { HEALER_REACH_SPELLS } from "../utils/spellRange";
import { CD_TALENT_MODIFIERS as modifiers } from "../utils/talentModifiers";
import { talentOwnershipFromTables } from "../utils/talentOwnership";
import {
  choiceSelectionResolved,
  getPlayerTalentedSpellInfo,
  getSpecFreeOrEntrySpellIds,
  isLoadoutFullyResolved,
  talentsOf,
} from "../utils/talents";
import {
  DPS_TRINKET_CD_S,
  HEALER_TRINKET_CD_S,
} from "../utils/trinketCooldown";
import { detectTrinketType } from "../utils/trinketType";
import receipts from "./actionAreaReceipts.json";
import { compressedSpendEvidence } from "./actionGcd";
import { buildIdentityProbe } from "./actionIdentity";
import { buildOpeningProbe, openingRosterInfo, openingSide } from "./actionOpening";
import { restatedFeint } from "./actionRestatedFeint";
import { buildVariableProbe } from "./actionVariable";
import type { AlternativeConstraint } from "./alternatives";
import timers from "./baseTimers.json";
import { temporaryCharge } from "./temporaryCharge";

const gcdOnly = new Set(timers.ids);
type Read = ReturnType<ReturnType<typeof makeReplayCooldown>>[number];

// Rate auras are known to change recharge. Their effect on the short
// timer is unresolved. Do not veto a press under either interpretation.
const hoverGrants = new Set([
  ...conditionalCooldownsOf("358267").filter((m) => m.kind === "rate").map((m) => m.carrier),
  ...Object.entries(TIME_SPIRAL_FREE_PRESSES)
    .filter(([, grant]) => grant.spellIds.includes("358267"))
    .map(([id]) => id),
]);
const hoverResets = new Set(Object.values(EVENT_COOLDOWN_REDUCTIONS)
  .filter((r) => r.targets.includes("358267"))
  .flatMap((r) => r.triggerCastIds));

// Charge stock and SpellCooldowns.RecoveryTime run independently. Limit
// this veto to verified buttons: other charge spells (e.g. Pain
// Suppression) have real consecutive successes inside their nominal spacing.
function chargeButtonRecovery(
  u: ICombatUnit, combat: AtomicArenaCombat, id: string, ms: number,
  past: ISpellEvent, since: number | null,
) {
  const dance = id === "185313";
  const hover = id === "358267";
  if (
    (hover ? !["1467", "1468", "1473"].includes(String(u.spec)) :
      dance ? u.spec !== CombatUnitSpec.Rogue_Subtlety :
      id !== "1966" || ![CombatUnitSpec.Rogue_Assassination,
        CombatUnitSpec.Rogue_Outlaw, CombatUnitSpec.Rogue_Subtlety].includes(u.spec)) ||
    past.srcUnitId !== u.id || past.spellId !== id ||
    past.logLine.event !== LogEvent.SPELL_CAST_SUCCESS ||
    past.timestamp <= combat.startTime + 1000 || since === null || since > past.timestamp ||
    ms <= past.timestamp + auraLag
  ) return;
  const effect = spellEffectData[id];
  const duration = dance ? (effect?.cooldownSeconds ?? 0) * 1000 : shortSpellRecoveryMs(id);
  const elapsed = ms - past.timestamp;
  if (
    duration !== (dance ? 6000 : 1000) || elapsed >= duration ||
    effect?.charges?.chargeCooldownSeconds !== (dance ? 20 : hover ? 35 : 15) ||
    isHasteScaledCooldown(id, String(u.spec))
  ) return;
  const events = u.auraEvents.filter((a) =>
    a.spellId === (dance ? "185422" : id) && a.destUnitId === u.id &&
    a.timestamp >= past.timestamp - auraLag && a.timestamp <= ms,
  );
  const [on] = events;
  if (
    events.length !== 1 || !on || on.srcUnitId !== u.id || on.auraType !== "BUFF" ||
    on.logLine.event !== LogEvent.SPELL_AURA_APPLIED || on.timestamp < since ||
    on.timestamp > past.timestamp + auraLag || ms <= on.timestamp + auraLag
  ) return;

  let earliest = duration;
  const openingRefs: string[] = [];
  if (hover) {
    // Long-lived party buffs need not write a new APPLIED after the gate.
    // Read this player's opening evidence, including a teammate's Bronze.
    const opening = openingSide(combat, u, ms);
    const raw = opening && roundLineText(combat, opening.row - 1);
    const info = raw && parseLine(raw)?.combatantInfo;
    // The parser also returns an empty list for unreadable aura data.
    if (
      !opening || !info || info.playerGuid !== u.id || info.specId !== Number(u.spec) ||
      !info.interestingAuras.length
    ) return;
    openingRefs.push("roster-relative-line:" + opening.row);
    const initial = info.interestingAuras.filter((a) => hoverGrants.has(String(a.spellId)));
    if (initial.length) {
      // SpellEffect 1012782, category 1948: allow Bronze's entire
      // recharge discount even if it also shortens the button interval.
      // Never use that lower bound as evidence the button is ready.
      const bronze = conditionalCooldownsOf(id).find((m) => m.carrier === "381748");
      if (
        initial.length !== 1 || !initial[0]?.casterGuid ||
        String(initial[0].spellId) !== "381748" || bronze?.kind !== "rate" ||
        !Number.isFinite(bronze.mult) || bronze.mult <= 1
      ) return;
      earliest = Math.floor(duration / bronze.mult);
      openingRefs.push("opening-aura:381748/" + initial[0].casterGuid,
        "DB2:SpellEffect/1012782", "earliest-recovery-ms:" + earliest);
    }

    const stock = unitCooldownOf(u, id);
    // Another Evoker may supply the grant. Only dismiss it after the
    // same source removes that exact aura well before this spend.
    const grants = u.auraEvents.filter((e) =>
      e.destUnitId === u.id && hoverGrants.has(e.spellId) && e.timestamp <= ms,
    );
    if (
      !stock?.talentsKnown || stock.charges !== 2 ||
      past.logLine.lineIndex == null || on.logLine.lineIndex == null ||
      past.logLine.timestamp !== past.timestamp || on.logLine.timestamp !== on.timestamp ||
      grants.some((e) =>
        e.timestamp >= past.timestamp - auraLag ||
        (e.logLine.event !== LogEvent.SPELL_AURA_REMOVED &&
          !grants.some((r) => r.spellId === e.spellId && r.srcUnitId === e.srcUnitId &&
            r.timestamp > e.timestamp &&
            r.logLine.event === LogEvent.SPELL_AURA_REMOVED))
      ) ||
      u.spellCastEvents.some((e) =>
        e.srcUnitId === u.id && e.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        hoverResets.has(e.spellId) &&
        e.timestamp >= past.timestamp - auraLag && e.timestamp <= ms
      )
    ) return;
  }

  // Dance itself can trigger six or more buffs within 5 ms. In a dense
  // batch, require independent evidence from the logger's own successful
  // cast with its energy field, never time the press from re-stated auras.
  const batch = isResyncBatchAt(u, past.timestamp) || isResyncBatchAt(u, on.timestamp);
  if (batch) {
    const source = decodeFlags(past.srcUnitFlags);
    if (
      !dance || source.kind !== "Player" || source.affiliation !== "Mine" ||
      !past.powerCosts?.some((p) => p.type === CombatUnitPowerType.Energy && p.cost === 0)
    ) return;
  }
  return {
    boundary: elapsed >= earliest - CD_INSTANT_SLACK_S * 1000,
    refs: [
      "DB2:SpellCooldowns/" + (dance ? "69582" : hover ? "82567" : "198"),
      "recovery-ms:" + duration, "continuous-since:" + since,
      ...openingRefs,
      ...(batch ? ["logger-cast:energy-0"] : []),
      ...[past, on].flatMap((e) => e.logLine.lineIndex == null ? [] : ["L" + e.logLine.lineIndex]),
    ],
  };
}

export { historyClock };

type Reading = {
  state: AlternativeConstraint["state"];
  code: string;
  reason: string;
};
export function openingEvidence(
  owned: "yes" | "no" | "unknown",
  timerMs: number | undefined,
  cleanMs: number | null,
): Reading {
  if (owned === "no")
    return {
      state: "restricted",
      code: "not-selected",
      reason: "Round loadout excludes this button",
    };
  if (owned !== "yes")
    return {
      state: "unknown",
      code: "ownership",
      reason: "Round loadout is inconclusive",
    };
  if (timerMs === undefined || !Number.isFinite(timerMs) || timerMs <= 0)
    return {
      state: "unknown",
      code: "no-timer",
      reason:
        "No verified timer; missing metadata does not prove zero cooldown",
    };
  if (cleanMs === null || cleanMs < timerMs)
    return {
      state: "unknown",
      code: "opening",
      reason: "No observed spend and less than one complete timer of history",
    };
  return {
    state: "supported",
    code: "elapsed",
    reason:
      "One recharge elapsed with no recorded spend. Conditional on complete logging and no other lockout",
  };
}

// The replay has already excluded known variable returns and accounted
// for charge banks. Do not deny haste-dependent timers, companion casts
// (notably Evangelism's Radiance), or Freedom on specs with the Word of
// Glory refund (DB2 468454, effect 1182150). Check the entire spec pool
// so an omitted PvP loadout never appears to rule out the refund.
export function fixedReturnCandidate(id: string, spec: string) {
  return (
    Number(spec) > 0 &&
    !isHasteScaledCooldown(id, spec) &&
    !COMPANION_CAST_ROWS.has(id) &&
    !(id === "1044" && PVP_TALENT_POOL_GENERATED[spec]?.["468454"])
  );
}

/** Extra timers are a conditional upper bound on return. An earlier
 * unmodeled reset or charge can invalidate a predicted denial. */
export function additionalTimerEvidence(
  ready: boolean,
  basis: string,
): Reading {
  return ready
    ? { state: "supported", code: "expanded-replay", reason: basis }
    : {
        state: "unknown",
        code: "early-return-unverified",
        reason:
          "Additional timer has not elapsed; an earlier charge or reset remains possible",
      };
}

/** A round boundary and this actor's own loadout must be present in
 * the opening batch. A partial export cannot certify a clean reset. */
export function gateRoster(
  start: number,
  from: readonly string[] | RoundLineSource,
) {
  const lines = "stampAt" in from ? from : linesAsSource(from);
  const roster = new Set<string>();
  for (let i = 0; i < lines.length; i++) {
    if (lines.stampAt(i) !== start) break;
    const row = eventTextAt(lines, i);
    if (i === 0) {
      if (
        !/^ARENA_MATCH_START,[^,]+,[^,]+,(?:2v2|3v3|Rated Solo Shuffle),/.test(
          row,
        )
      )
        break;
    } else if (row.startsWith("COMBATANT_INFO,")) {
      roster.add(row.split(",", 2)[1]!);
    }
  }
  return roster;
}

// Conservative prefix-only veto. Even a removed aura leaves uncertainty
// about the opening stock. Never read a later death teardown or aura end.
export function openingConflict(
  combat: AtomicArenaCombat,
  u: ICombatUnit,
  id: string,
  target: string,
  ms: number,
) {
  const before = (t: number) => t >= combat.startTime && t <= ms;
  const epoch = logInstantOf(combat, combat.startTime);
  if (
    u.spellCastEvents.some(
      (e) =>
        before(e.timestamp) &&
        e.srcUnitId === u.id &&
        spendsSharedChargeOf(e, id, String(u.spec)),
    )
  )
    return "shared-spend";
  if (
    u.auraEvents.some(
      (a) =>
        before(a.timestamp) &&
        a.srcUnitId === u.id &&
        canonicalSpellId(a.spellId, epoch) === canonicalSpellId(id, epoch),
    )
  )
    return "opening-aura";
  if (
    HYPOTHERMIA_GATED_IDS.has(id) &&
    u.auraEvents.some(
      (a) => before(a.timestamp) && a.spellId === HYPOTHERMIA_AURA_ID,
    )
  )
    return "lockout";
  if (forbearanceBlocks(u, id)) {
    const recipient = combat.units[target];
    if (
      !recipient ||
      recipient.auraEvents.some(
        (a) => before(a.timestamp) && a.spellId === FORBEARANCE_AURA_ID,
      ) ||
      Object.values(combat.units).some((unit) =>
        unit.spellCastEvents.some(
          (e) =>
            before(e.timestamp) &&
            e.destUnitId === target &&
            FORBEARANCE_GATED_IDS.has(e.spellId),
        ),
      )
    )
      return "lockout";
  }
  return null;
}

export function buildActionCooldown(
  combat: AtomicArenaCombat,
  u: ICombatUnit,
  cleanSince: ReturnType<typeof historyClock>,
  failures?: readonly CastFailedEvent[],
  /** the action stack's own; the product's review reads without */
  evidence: ReplayEvidence = {},
) {
  const compressed = compressedSpendEvidence(u, combat.startTime);
  const identity = buildIdentityProbe(combat, u, (spend, query) => !!compressed(spend, query), evidence);
  const opening = buildOpeningProbe(combat, u);
  const variable = buildVariableProbe(combat, u, compressed, evidence.buffHeld);
  const atGate = gateRoster(combat.startTime, roundLinesOf(combat)).has(u.id);
  const core = new Set(HEALER_REACH_SPELLS[String(u.spec)] ?? []);
  const epoch = logInstantOf(combat, combat.startTime);
  const expanded = makeReplayCooldown(
    combat,
    u,
    (id) =>
      (core.has(id) ||
        isButtonPress(id) ||
        NO_COOLDOWN_ROW_BUTTON_IDS.has(id)) &&
      (effectiveCooldownSeconds(id) ?? 0) > 0 &&
      !SHARED_CD_RACIAL_SPELL_IDS.has(id),
    failures,
    undefined,
    evidence,
  );
  const cache = new Map<number, Map<string, Read>>();
  const metadata = new Map<string, ReturnType<typeof describe>>();
  const loadout = talentsOf(u);
  const resolved =
    !!loadout?.some((t) => t?.count) &&
    isLoadoutFullyResolved(Number(u.spec), loadout);
  const equip = detectTrinketType({ ...u, spellCastEvents: [] });
  // A later rescue can put the spell in the offline menu. Establish the
  // button independently of that menu and of any eventual cast. This only
  // certifies a reset timer, never e.g. the form needed to press the heal.
  const openingButton = (id: string) => {
    const spec = Number(u.spec);
    if (
      !resolved ||
      !loadout ||
      !classIdOf(spec) ||
      classIdOf(spec) !== u.class ||
      !isButtonPress(id) ||
      canonicalSpellId(id, epoch) !== id ||
      LOCK_LATE_OVERRIDE_BUFFS[id] ||
      id in PVP_TALENT_REPLACES_GENERATED ||
      PVP_TALENT_POOL_GENERATED[String(spec)]?.[id]
    )
      return;
    // Spellwarden grants the ally shell via a PvP slot, not an active
    // class node. Check both prices without assuming two independent banks.
    if (id === "410358") {
      const baseId = "48707";
      if (
        u.class !== CombatUnitClass.DeathKnight ||
        !u.info?.pvpTalents?.includes("410320") ||
        !abilityProfile(id).reachesAlly ||
        (talentOwnershipFromTables(u, baseId) !== "yes" &&
          !getSpecFreeOrEntrySpellIds(spec).has(baseId))
      ) return;
      const shell = unitCooldownOf(u, id);
      const normal = unitCooldownOf(u, baseId);
      if (
        !shell?.talentsKnown || !normal?.talentsKnown ||
        shell.charges !== 1 || normal.charges !== 1 ||
        shell.cooldownSeconds !== normal.cooldownSeconds ||
        cooldownMayReturnEarlyFor(u, id) || cooldownMayReturnEarlyFor(u, baseId)
      ) return;
      return { source: "selected-pvp:410320/410358", ally: true };
    }
    const profile = abilityProfile(id);
    const selfOnly =
      profile.healsSelf && !profile.healsOthers && !profile.reachesAlly;
    const ally = profile.reachesAlly && !profile.hitsEnemy;
    if (!selfOnly && !ally) return;
    if (
      modifiers[id]?.some(
        (m) =>
          m.effect === "replace_spell" &&
          m.isConditional &&
          (!u.info?.pvpTalents || unitHoldsScriptedTalent(u, m.talentSpellId)),
      )
    )
      return;
    const replacements = talentReplacementsOf(u);
    if (replacements.procOnly.has(id) || replacements.pressedAs.has(id)) return;
    const selected = getPlayerTalentedSpellInfo(spec, loadout)?.get(id);
    if (selected)
      return selected.type === "active" &&
        choiceSelectionResolved(spec, loadout, id)
        ? { source: "active-talent:" + id, ally }
        : undefined;
    if (!selfOnly) return;
    // A missing class mask is not evidence that this is a baseline button
    // (notably Healthstones). Require a positive, exclusive class match and
    // a fixed, unmodified personal timer in addition to table ownership.
    const classes = SPELL_TO_CLASSES[id];
    if (
      classes?.length === 1 &&
      classes[0] === u.class &&
      !(id in modifiers) &&
      fixedReturnCandidate(id, String(spec)) &&
      !cooldownMayReturnEarlyFor(u, id) &&
      !conditionalCooldownsOf(id).length &&
      unitCooldownOf(u, id)?.charges === 1
    )
      return { source: "class-mask:" + u.class + "/" + id, ally: false };
  };
  function shellOpeningClear(ms: number) {
    const possibleOwner = (source?: string) =>
      source === u.id || !source?.startsWith("Player-");
    const spent = (e: ISpellEvent) =>
      (e.spellId === "410358" || e.spellId === "48707") && possibleOwner(e.srcUnitId) &&
      e.timestamp >= combat.startTime && e.timestamp <= ms;
    if (!u.id.startsWith("Player-") || !combat.units[u.id] || u.spellCastEvents.some(spent)) return false;
    // An application can precede SUCCESS, including on a third player.
    for (const unit of Object.values(combat.units)) {
      if (unit.auraEvents.some(spent)) return false;
      if (!unit.id.startsWith("Player-")) continue;
      const info = openingRosterInfo(combat, unit, ms);
      if (!info) return false;
      if (
        (unit.id === u.id && (info.specId !== Number(u.spec) || !info.pvpTalents.includes(410320))) ||
        info.interestingAuras.some((a) =>
          (a.spellId === 410358 || a.spellId === 48707) && possibleOwner(a.casterGuid))
      ) return false;
    }
    return true;
  }
  function describe(id: string) {
    return {
      price: unitCooldownOf(u, id),
      owned: talentOwnershipFromTables(u, id),
      base: effectiveCooldownSeconds(id),
      button: openingButton(id),
    };
  }
  function expandedAt(ms: number) {
    let byId = cache.get(ms);
    if (!byId) {
      byId = new Map(expanded(ms, "live").map((x) => [x.id, x]));
      cache.set(ms, byId);
    }
    return byId;
  }
  const query = (
    id: string,
    ms: number,
    read: Read | undefined,
    past: ISpellEvent | undefined,
    target = u.id,
  ): AlternativeConstraint => {
    const said = answer(id, ms, read, past, target);
    // A form of its own went up and nothing yet says from what: the landing
    // that logs a press comes 0.3–1 s later. That is a doubt about "ready"
    // alone: a spend already established stands.
    return evidence.landings &&
      said.state !== "restricted" &&
      canonicalSpellId(id, epoch) === METAMORPHOSIS_ID &&
      metamorphosisLandingDue(u, ms)
      ? {
          key: "cooldown",
          required: true,
          state: "unknown",
          code: "press-landing-due",
          reason: METAMORPHOSIS_LANDING_DUE,
          refs: said.refs,
        }
      : said;
  };
  const answer = (
    id: string,
    ms: number,
    read: Read | undefined,
    past: ISpellEvent | undefined,
    target: string,
  ): AlternativeConstraint => {
    const refs = [u.id + "@" + ms + "/" + id];
    const family = canonicalSpellId(id, epoch);
    let openingTimer: number | undefined;
    function spacing(): AlternativeConstraint | undefined {
      if (!past || r?.id !== id || r.pressMs !== past.timestamp || (id === "358267" && !resolved)) return;
      const veto = chargeButtonRecovery(u, combat, id, ms, past, cleanSince(ms));
      if (!veto) return;
      return {
        key: "cooldown",
        required: true,
        refs: [...refs, ...veto.refs],
        state: veto.boundary ? "unknown" : "restricted",
        code: veto.boundary ? "charge-button-boundary" : "charge-button-recovery",
        reason: veto.boundary
          ? id === "358267"
            ? "Charge stock is available but separate button recovery is inside timing or rate uncertainty"
            : "Charge stock is available but separate button recovery is inside timing slack"
          : "Matched press and buff are inside the independent interval between charges",
      };
    }
    function fixedGrant(since: number | null): AlternativeConstraint | undefined {
      const grant = temporaryCharge(u, id, past, ms, since ?? undefined);
      if (grant) return { key: "cooldown", required: true, ...grant, refs: [...refs, ...grant.refs] };
    }
    function result(
      state: Reading["state"],
      code: string,
      reason: string,
    ): AlternativeConstraint {
      let priced: AlternativeConstraint["priced"];
      if (state === "unknown") {
        const found =
          code === "opening" ||
          code === "trinket-opening" ||
          code === "lockout" ||
          code === "shared-spend" ||
          code === "opening-aura"
            ? opening(id, ms, target, trinket, openingTimer ?? NaN)
            : code === "variable" && r
              ? variable(id, ms, past, r, cleanSince(ms))
              : [
                    "noTable",
                    "no-timer",
                    "notTracked",
                    "unseen",
                    "display-slack-only",
                    "press-identity",
                    "early-return-unverified",
                  ].includes(code) || (code === "unmatched" && id === "17")
                ? identity(id, ms, past, code, cleanSince(ms), r)
                : undefined;
        // (a price is no answer: it goes along with the one below)
        if (found && "readyMs" in found && typeof found.readyMs === "number")
          priced = { code: found.code, readyMs: found.readyMs };
        const probe = priced ? undefined : found;
        // A first press of the other shield form already spent this
        // pool. Only inherit a verified denial, never its button identity
        // or a positive timer reading. Keep independent form evidence.
        if (!probe && !past && !read && (code === "unseen" || code === "unmatched") &&
            family === "17") {
          const pool = expandedAt(ms).get(family);
          const since = cleanSince(ms);
          if (pool?.state === "on-cooldown-modeled" && !pool.uncertainAdjustment &&
              pool.readyMs !== null && pool.readyMs > ms && pool.pressMs != null &&
              identity.sharedSpend(id, ms, pool.pressMs, since)) {
            const wait = identity(id, ms, undefined, "press-identity", since, pool);
            if (wait?.state === "restricted" && (wait.code === "shared-shield-recovery" ||
                wait.code === "shared-shield-delivered-early"))
              return { key: "cooldown", required: true, ...wait };
          }
        }
        if (id === "358267" && probe?.code === "variable-prefix-ready" && probe.state === "supported") {
          const wait = spacing();
          if (wait) return { ...wait, refs: [...wait.refs, ...probe.refs] };
        }
        if (!probe && code === "press-identity" && r?.pressMs != null &&
            r.id === family) {
          const since = cleanSince(ms);
          const spend = identity.sharedSpend(id, ms, r.pressMs, since);
          if (spend) {
            const waiting = r.state === "on-cooldown-modeled" && r.readyMs !== null && r.readyMs > ms;
            const fixed = waiting && [r.id, spend.spellId, id].every(button =>
              fixedReturnCandidate(button, String(u.spec)) &&
              !cooldownMayReturnEarlyFor(u, button) && !conditionalCooldownsOf(button).length) &&
              (unitCooldownOf(u, r.id)?.charges ?? Infinity) <= 2;
            const grant = fixed && fixedGrant(since);
            if (grant) return grant;
            return {
              key: "cooldown", required: true, state: fixed ? "restricted" : "unknown",
              code: fixed ? "fixed-recharge" : waiting ? "early-return-unverified" : "shared-form-unverified",
              reason: fixed ? "A confirmed alternate button spent the fixed recharge pool" :
                waiting ? "Shared spend confirmed, but an earlier return is possible" :
                  "Shared spend confirmed, current button form or availability unverified",
              refs: [refs[0], "shared:" + r.id, u.id + "@" + spend.timestamp + "/" + spend.spellId,
                "L" + spend.logLine.lineIndex, "continuous-since:" + since,
                ...(r.readyMs == null ? [] : ["modeled-ready:" + r.readyMs])],
            };
          }
        }
        if (r?.uncertainAdjustment && code === "variable" && (id === "17" || id === "1253593")) {
          const form = identity(id, ms, past, "form-only", cleanSince(ms), r);
          if (form?.state === "restricted" &&
              (form.code === "override-active" || form.code === "override-ended"))
            return { key: "cooldown", required: true, ...form, refs: [...refs, ...form.refs] };
        }
        // A faster timer can invalidate a wait, but cannot change which
        // button the recorded replacement aura exposes.
        const formOnly = probe && (probe.code === "override-active" ||
          probe.code === "override-ended" || probe.code === "override-base-observed");
        if (probe && (formOnly || !r?.uncertainAdjustment || probe.state !== "restricted"))
          return {
            key: "cooldown",
            required: true,
            ...probe,
            refs: [...refs, ...probe.refs],
          };
      }
      return {
        key: "cooldown",
        state,
        reason,
        refs,
        required: true,
        code,
        ...(priced && { priced }),
      };
    }
    const trinket = id === MEDALLION_SPELL_ID;
    let r = read;
    if (!r && !trinket && past && !SHARED_CD_RACIAL_SPELL_IDS.has(id)) {
      r = expandedAt(ms).get(family);
      if (family !== id) refs.push("shared:" + family);
    }
    // Neither ledger proves which button was pressed. A mismatched
    // timestamp stays modeled unless the raw alternate spend matches.
    if (r?.pressMs != null && r.pressMs !== past?.timestamp) {
      const spend = read && r.id === family
        ? identity.sharedSpend(id, ms, r.pressMs, cleanSince(ms))
        : undefined;
      if (spend) {
        refs.push("shared:" + r.id, u.id + "@" + spend.timestamp + "/" + spend.spellId,
          "L" + spend.logLine.lineIndex);
      } else refs.push("modeled-spend:" + r.pressMs);
      if (r.readyMs != null) refs.push("modeled-ready:" + r.readyMs);
    } else {
      if (r?.pressMs != null) refs.push(u.id + "@" + r.pressMs + "/" + id);
      if (r?.readyMs != null) refs.push(u.id + "@" + r.readyMs + "/" + id);
    }
    if (r?.state === "ready-modeled" || r?.state === "on-cooldown-modeled") {
      if (r.pressMs != null && r.pressMs === past?.timestamp) {
        if (id === "1966" && r.id === id && r.state === "on-cooldown-modeled" && r.readyMs !== null) {
          const ambiguous = restatedFeint(combat, u, past, ms, r.readyMs);
          if (ambiguous) {
            refs.push(...ambiguous);
            return result("unknown", "restated-charge",
              "An earlier effect contradicts the opening batch clock. Backdating the first Feint by its missing buff duration changes the charge model, but does not establish its actual return");
          }
        }
        const burst = compressed(r.pressMs, ms);
        if (burst) {
          if (past.logLine.lineIndex != null) refs.push("L" + past.logLine.lineIndex);
          for (const p of burst)
            refs.push("L" + p.logLine.lineIndex, u.id + "@" + p.timestamp + "/" + p.spellId);
          return result("unknown", "compressed-spend",
            "Three distinct paid global presses surround this spend inside the shortest timing allowance. Elapsed recharge time is unreliable");
        }
      }
      // Display timestamps have a half-second allowance. A proposed
      // millisecond input cannot spend it as a real charge. Keep the
      // exact return as a scheduled recheck, not a guaranteed success.
      if (r.state === "ready-modeled" && r.readyMs !== null && r.readyMs > ms) {
        if (past?.logLine.lineIndex != null) refs.push("L" + past.logLine.lineIndex);
        return result("unknown", "display-slack-only",
          "The displayed second includes the recharge, but the modeled charge has not returned at this input");
      }
      const state = r.state === "ready-modeled" ? "supported" : "restricted";
      if (state === "supported" && (id === "185313" || id === "1966" || id === "358267")) {
        const wait = spacing();
        if (wait) return wait;
      }
      if (!read) {
        if (!resolved)
          return result(
            "unknown",
            "loadout",
            "Additional timer has unresolved modifiers",
          );
        if (
          r.pressMs === null ||
          r.pressMs >= ms ||
          r.pressMs !== past?.timestamp
        )
          return result(
            "unknown",
            "press-identity",
            "Spend does not match the prior button",
          );
        const since = cleanSince(ms);
        if (since === null || since > r.pressMs)
          return result(
            "unknown",
            "missing-events",
            "Incomplete recharge history",
          );
        if (past.logLine.lineIndex != null)
          refs.push("L" + past.logLine.lineIndex);
        if (
          state === "restricted" &&
          // (down for as long as its own buff stands, with no date to give)
          (r.buffStands || (r.readyMs !== null && r.readyMs > ms)) &&
          fixedReturnCandidate(r.id, String(u.spec)) &&
          (unitCooldownOf(u, r.id)?.charges ?? 1) <= 2
        ) {
          const grant = fixedGrant(since);
          if (grant) return grant;
          return result(
            "restricted",
            "fixed-recharge",
            "Matched prior spend and replay charge ledger have no stock; assumes no unmodeled reset",
          );
        }
        const extra = additionalTimerEvidence(state === "supported", r.basis);
        return result(extra.state, extra.code, extra.reason);
      }
      return result(state, "replay", r.basis);
    }
    if (r?.state === "unavailable" && !past)
      return result("restricted", "equipment", r.basis);
    if (r?.pressMs != null)
      return result(
        "unknown",
        replayCooldownGap(r, undefined) ?? "unresolved",
        r.basis,
      );
    const since = cleanSince(ms);
    const cleanMs = since === null ? null : ms - since;
    const fromGate =
      atGate && since === combat.startTime && ms > combat.startTime;
    if (trinket) {
      if (
        equip !== "Gladiator" ||
        past ||
        !r ||
        r.basis !== "equipped; use state unobserved"
      )
        return result(
          "unknown",
          "trinket",
          r?.basis ?? "No reliable equipment reading",
        );
      const timer =
        (isHealerSpec(u.spec) ? HEALER_TRINKET_CD_S : DPS_TRINKET_CD_S) * 1000;
      if (
        u.auraEvents.some(
          (a) =>
            a.spellId === id && a.timestamp <= ms && a.timestamp > ms - timer,
        )
      )
        return result(
          "unknown",
          "possible-hidden-use",
          "A trinket aura could indicate an unlogged press",
        );
      openingTimer = timer;
      const e = openingEvidence("yes", timer, cleanMs);
      refs.push(
        "equipment:" + u.id,
        "role-timer-ms:" + timer,
        "since:" + since,
      );
      if (e.code === "opening" && fromGate)
        return result(
          "supported",
          "trinket-gate",
          "Equipped at arena reset, uninterrupted prefix without recorded use or active racial lock; conditional on complete logging",
        );
      return result(e.state, "trinket-" + e.code, e.reason);
    }
    let meta = metadata.get(id);
    if (!meta) {
      meta = describe(id);
      metadata.set(id, meta);
    }
    const { base, price, owned } = meta;
    // Evidence about the independent timer only. Talent and cast
    // restrictions, target state, costs and the GCD are separate checks.
    if (
      !read &&
      base === undefined &&
      !price?.cooldownSeconds &&
      (price?.charges ?? 1) === 1 &&
      !(id in modifiers) &&
      !(id in PVP_TALENT_REPLACES_GENERATED) &&
      resolved &&
      gcdOnly.has(id) &&
      conditionalCooldownsOf(id).length === 0 &&
      family === id &&
      (past
        ? past.timestamp < ms && past.srcUnitId === u.id && past.spellId === id
        : core.has(id) && owned === "yes" && fromGate)
    ) {
      refs.push("DB2:" + timers.build + "/" + id);
      if (past?.logLine.lineIndex != null)
        refs.push("L" + past.logLine.lineIndex);
      if (!past) refs.push("loadout:" + u.id);
      return result(
        "supported",
        "gcd-only",
        "Unique DB2 rows show zero independent recovery and no charge category; GCD and other requirements evaluated separately",
      );
    }
    if (past) {
      if (past.logLine.lineIndex != null)
        refs.push("L" + past.logLine.lineIndex);
      if (!read && base === 0)
        return result(
          "supported",
          "explicit-zero",
          "Observed earlier; explicit zero base cooldown",
        );
      return result(
        "unknown",
        replayCooldownGap(read, base) ?? "unresolved",
        read?.basis ?? "Observed but no verified live timer",
      );
    }
    const selectedOpening = (): AlternativeConstraint | undefined => {
      if (
        meta.button &&
        // openingSide and the opening probe check the roster batch,
        // including its bounded cleanup skew. Keep the full clock too.
        (id !== "410358" || (since === combat.startTime && shellOpeningClear(ms))) &&
        owned === "yes" &&
        price?.talentsKnown &&
        base &&
        base > 0
      ) {
        const { source, ally } = meta.button;
        const recipient = combat.units[target];
        const side =
          ally && recipient && target !== u.id
            ? openingSide(combat, recipient, ms)
            : undefined;
        // The same ability on somebody else may be the only visible
        // trace of a prior spend. A trigger can precede its companion row.
        const triggers = COMPANION_CAST_ROWS.get(id);
        // These effects can precede their success row, even on another
        // recipient. Withhold the opening proof without dating a spend.
        const aura = id === "97462" ? receipts["97462"][0] : id;
        const heal = id === "64843" ? receipts["64843"][0] : id;
        if (
          (target === u.id ||
            (side && side.side === openingSide(combat, u, ms)?.side)) &&
          !u.spellCastEvents.some(
            (row) =>
              row.srcUnitId === u.id &&
              row.timestamp >= combat.startTime &&
              row.timestamp <= ms &&
              (canonicalSpellId(row.spellId, epoch) === id ||
                triggers?.includes(row.spellId)),
          ) &&
          (!ally ||
            !Object.values(combat.units).some(
              (unit) =>
                (unit !== u || aura !== id) &&
                unit.auraEvents.some(
                  (row) =>
                    row.srcUnitId === u.id &&
                    (row.spellId === id || row.spellId === aura) &&
                    row.timestamp >= combat.startTime &&
                    row.timestamp <= ms,
                ),
            ))
        ) {
          const timer = Math.ceil(price.cooldownSeconds * 1000);
          const probe = opening(id, ms, target, false, timer);
          if (
            probe?.code === "opening-marker-proc" ||
            (probe?.code === "opening-roster" &&
              !u.healOut.some(
                (row) =>
                  row.srcUnitId === u.id &&
                  (row.spellId === id || row.spellId === heal) &&
                  row.timestamp >= combat.startTime &&
                  row.timestamp <= ms,
              ))
          )
            return {
              key: "cooldown",
              required: true,
              ...probe,
              refs: [
                ...probe.refs,
                source,
                "loadout:" + u.id,
                "timer-ms:" + timer,
              ],
            };
        }
      }
    };
    if (!read && !core.has(id)) {
      const selected = selectedOpening();
      if (selected) return selected;
      return result("unknown", "unseen", "No earlier evidence of this button");
    }
    if (SHARED_CD_RACIAL_SPELL_IDS.has(id))
      return result("unknown", "shared", "Shared lockout unresolved");
    if (!resolved)
      return result("unknown", "loadout", "Incomplete talent data");
    if (
      u.spellCastEvents.some(
        (e) =>
          e.timestamp <= ms &&
          e.srcUnitId === u.id &&
          canonicalSpellId(e.spellId, epoch) === family,
      )
    )
      return result(
        "unknown",
        "unmatched",
        "Cast or attempt not matched by replay",
      );
    const timer =
      base !== undefined && base > 0 && price
        ? Math.ceil(price.cooldownSeconds * 1000)
        : undefined;
    openingTimer = timer;
    // A tracked defensive timer does not establish that a later rescue
    // listing was known at this instant. Preserve its verdict and attach
    // only an independently witnessed ally opening for the exact button.
    const withSelection = (gate: AlternativeConstraint) => {
      if (
        target === u.id || !read || read.id !== id || read.kind !== "defensive" ||
        gate.state !== "supported" ||
        (gate.code !== "arena-gate" && gate.code !== "opening-roster" && gate.code !== "elapsed")
      ) return gate;
      const proof = selectedOpening();
      if (proof?.code !== "opening-roster" || proof.state !== "supported") return gate;
      const refs = new Set([...gate.refs, ...proof.refs]);
      if (gate.code === "elapsed") {
        const recipient = combat.units[target];
        const side = recipient && openingSide(combat, recipient, ms);
        if (!side || side.actor !== target || side.side !== openingSide(combat, u, ms)?.side)
          return gate;
        refs.add("selection:opening-roster");
        refs.add("ally-relative-line:" + side.row + ":" + target);
      }
      return { ...gate, refs: [...refs] };
    };
    const e = openingEvidence(owned, timer, cleanMs);
    refs.push("loadout:" + u.id, "timer-ms:" + timer, "since:" + since);
    if (e.code === "elapsed" && evidence.sharedSpends && timer) {
      const spent = Math.max(
        ...u.spellCastEvents
          .filter(
            (row) =>
              row.srcUnitId === u.id &&
              row.timestamp <= ms &&
              spendsSharedChargeOf(row, id, String(u.spec)),
          )
          .map((row) => row.timestamp),
      );
      if (spent + timer > ms)
        return result(
          price!.charges > 1 || cooldownMayReturnEarlyFor(u, id)
            ? "unknown"
            : "restricted",
          "shared-spend",
          "A button on the same charge was pressed less than one recharge ago",
        );
    }
    if (
      e.code === "opening" &&
      fromGate &&
      read?.kind === "defensive" &&
      read.basis === "no prior observed spend"
    ) {
      const conflict = openingConflict(combat, u, id, target, ms);
      if (conflict)
        return result(
          "unknown",
          conflict,
          "Opening reset inconclusive due to shared spend, aura or lockout",
        );
      return withSelection(result(
        "supported",
        "arena-gate",
        "Opening defensive kit at arena reset, uninterrupted prefix and no spend observed; conditional on complete logging",
      ));
    }
    return withSelection(result(e.state, e.code, e.reason));
  };
  // Schedule a fresh check only. Ownership, clean history and the charge
  // model must still agree at that time before we can support an action.
  query.expandedReadyMs = (id: string, ms: number) => {
    if (
      !resolved ||
      id === MEDALLION_SPELL_ID ||
      SHARED_CD_RACIAL_SPELL_IDS.has(id)
    )
      return null;
    const row = expandedAt(ms).get(canonicalSpellId(id, epoch));
    return row?.pressMs != null && row.pressMs < ms ? row.recheckMs ?? row.readyMs : null;
  };
  query.ledgerAt = (button: string, ms: number, beforeLine?: number) => {
    const id = canonicalSpellId(button, epoch);
    let trace: RechargeTrace | undefined;
    const row = expanded(ms, "live", { id, beforeLine, record: r => { trace = r; } }).find(r => r.id === id);
    const since = cleanSince(ms);
    const pack = trace?.packRecovery;
    return {
      id, atMs: ms, source: "expanded-live" as const, spec: u.spec,
      hasteScaled: isHasteScaledCooldown(id, u.spec),
      state: row?.state ?? null, lastPressMs: row?.pressMs ?? null,
      readyMs: row?.readyMs ?? null, cleanSince: since, resolved, trace, ...(pack && { packRecovery: pack }),
    };
  };
  return query;
}
