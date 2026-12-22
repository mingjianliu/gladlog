import { isHasteScaledCooldown } from "@gladlog/analysis/src/data/hasteScaledCooldowns";
import { NO_COOLDOWN_ROW_BUTTON_IDS } from "@gladlog/analysis/src/data/noCooldownRowButtons";
import { OVERRIDE_VARIANTS_GENERATED } from "@gladlog/analysis/src/data/overrideVariantsGenerated";
import { PVP_TALENT_REPLACES_GENERATED } from "@gladlog/analysis/src/data/pvpTalentReplacesGenerated";
import { SHARED_CD_RACIAL_SPELL_IDS } from "@gladlog/analysis/src/data/racialAbilities";
import {
  effectiveCooldownSeconds,
  shortSpellRecoveryMs,
} from "@gladlog/analysis/src/data/spellEffectData";
import { buffFullDurationForCaster } from "@gladlog/analysis/src/utils/buffDuration";
import { isButtonPress } from "@gladlog/analysis/src/utils/castCommitSpans";
import {
  companionTriggerOf,
  radianceTrigger,
} from "@gladlog/analysis/src/utils/castPress";
import { AURA_BEFORE_CAST_ROW_MAX_MS } from "@gladlog/analysis/src/utils/castRowLag";
import {
  breakAbilityPresses,
  trinketRacialReadyMs,
} from "@gladlog/analysis/src/utils/ccTrinketAnalysis";
import {
  canonicalSpellId,
  CD_INSTANT_SLACK_S,
  chargeStateAt,
  conditionalCooldownsOf,
  cooldownMayReturnEarlyFor,
  FORBEARANCE_GATED_IDS,
  HYPOTHERMIA_GATED_IDS,
  isHealerSpec,
  talentReplacementsOf,
  unitCooldownOf,
} from "@gladlog/analysis/src/utils/cooldowns";
import { LOCK_LATE_OVERRIDE_BUFFS } from "@gladlog/analysis/src/utils/lockLateOverride";
import { logInstantOf } from "@gladlog/analysis/src/utils/logEra";
import { isNoPlayerPressRow } from "@gladlog/analysis/src/utils/pressRow";
import {
  medallionHiddenPressMs,
  pvpTrinketUses,
} from "@gladlog/analysis/src/utils/pvpTrinketUses";
import { makeReplayCooldown } from "@gladlog/analysis/src/utils/replayCooldown";
import { stasisCastKind } from "@gladlog/analysis/src/utils/rescueState";
import {
  isResyncBatchAt,
  RESYNC_BATCH_SPAN_MS,
} from "@gladlog/analysis/src/utils/resyncBatch";
import { HEALER_REACH_SPELLS } from "@gladlog/analysis/src/utils/spellRange";
import { talentOwnershipFromTables } from "@gladlog/analysis/src/utils/talentOwnership";
import {
  isLoadoutFullyResolved,
  talentsOf,
} from "@gladlog/analysis/src/utils/talents";
import {
  type AtomicArenaCombat,
  type ICombatUnit,
  type ISpellEvent,
  LogEvent,
} from "@gladlog/parser-compat";

import { priorGrantSuccess, separateGrant } from "./actionExecution";
import { interruptedTrigger, refreshedStack } from "./actionGrant";
import {
  bankStillWaiting,
  paidRadianceQueue,
  RADIANCE_MIXED_FLOOR_MS,
} from "./actionPaidRadiance";
import { paidOrdinaryShieldTail, paidVoidShieldTail } from "./actionPaidVoidShield";
import timers from "./baseTimers.json";

export { bankStillWaiting, radianceTrigger };

type IdentityReading = {
  state: "supported" | "restricted" | "unknown";
  code: string;
  reason: string;
  refs: string[];
};
const codes = new Set([
  "noTable",
  "no-timer",
  "notTracked",
  "unseen",
  "unmatched",
  "press-identity",
  "early-return-unverified",
  "display-slack-only",
  "form-only",
]);
const zeroTimers = new Set(timers.ids);
const witnessedButton = (id: string) =>
  isButtonPress(id) || NO_COOLDOWN_ROW_BUTTON_IDS.has(id);
const rawLine = (row: ISpellEvent) =>
  row.logLine.lineIndex == null ? [] : ["L" + row.logLine.lineIndex];

function latestBefore<T extends { timestamp: number }>(
  rows: readonly T[],
  ms: number,
) {
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (rows[mid]!.timestamp < ms) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

// Both forms read the same acquisition. A refresh alone cannot renew
// the timer or conceal a spend or a shield delivered on another unit.
function noShieldSpendSince(
  combat: AtomicArenaCombat,
  u: ICombatUnit,
  top: ICombatUnit["auraEvents"][number],
  ms: number,
  from = top.timestamp,
) {
  const relevant = (r: { srcUnitId: string; spellId: string; timestamp: number }) =>
    r.srcUnitId === u.id && (r.spellId === "17" || r.spellId === "1253593") &&
    r.timestamp >= from && r.timestamp <= ms;
  return !u.spellCastEvents.some(r => relevant(r) && r.logLine.event === LogEvent.SPELL_CAST_SUCCESS) &&
    !Object.values(combat.units).some(target => target.auraEvents.some(e => relevant(e) &&
      (e.logLine.event === LogEvent.SPELL_AURA_APPLIED || e.logLine.event === LogEvent.SPELL_AURA_REFRESH))) &&
    !u.auraEvents.some(e => e.destUnitId === u.id && e.spellId === top.spellId && e.timestamp === ms);
}

// A live override is evidence about the base button only. An absent
// carrier removal is not proof the grant survived: the log can omit both
// the press and removal yet show the resulting shield on a teammate.
function unusedShieldGrant(
  combat: AtomicArenaCombat,
  u: ICombatUnit,
  ms: number,
  spend: ISpellEvent,
  grant: ICombatUnit["auraEvents"][number],
  since: number,
  trigger: (id: string) => boolean,
) {
  if (
    grant.timestamp !== grant.logLine.timestamp ||
    grant.logLine.lineIndex == null ||
    grant.timestamp < spend.timestamp ||
    ms - grant.timestamp <= RESYNC_BATCH_SPAN_MS ||
    isResyncBatchAt(u, grant.timestamp) ||
    u.auraEvents.some(
      (a) =>
        a.destUnitId === u.id &&
        a.spellId === grant.spellId &&
        a.timestamp === ms,
    )
  )
    return;
  // A fresh application can identify the button before display slack
  // expires. Require a separate trigger receipt and a complete batch.
  const triggerRefs: string[] = [];
  if (ms - grant.timestamp <= CD_INSTANT_SLACK_S * 1000) {
    if (grant.logLine.event !== LogEvent.SPELL_AURA_APPLIED ||
        grant.timestamp - spend.timestamp <= CD_INSTANT_SLACK_S * 1000) return;
    const cause = priorGrantSuccess(u, grant, since, ms, trigger);
    if (!cause || cause.logLine.lineIndex == null ||
        spend.logLine.lineIndex == null || spend.logLine.lineIndex >= cause.logLine.lineIndex ||
        isResyncBatchAt(u, cause.timestamp) ||
        !noShieldSpendSince(combat, u, grant, ms, cause.timestamp)) return;
    triggerRefs.push(...rawLine(cause));
  }
  // A refresh beside a spend is ambiguous unless the log also states
  // exactly one charge of the carrier remained after the consumption.
  const refreshed = grant.logLine.event === LogEvent.SPELL_AURA_REFRESH;
  const retained = refreshed ? refreshedStack(u, grant, since, ms) : undefined;
  if (retained && !retained.dose) {
    if (spend.timestamp >= retained.top.timestamp || !noShieldSpendSince(combat, u, retained.top, ms)) return;
    return [...rawLine(retained.top), ...rawLine(grant)];
  }
  if (refreshed && (!retained?.dose || spend.spellId !== "1253593" ||
      grant.timestamp - spend.timestamp > RESYNC_BATCH_SPAN_MS ||
      spend.logLine.lineIndex == null || retained.top.logLine.lineIndex! >= spend.logLine.lineIndex ||
      spend.logLine.lineIndex >= retained.dose.logLine.lineIndex!)) return;
  if (!refreshed && grant.timestamp === spend.timestamp) return;
  // The upgraded press has up to three direct recipients. Reject a second
  // delivery to the same unit even inside the nearby receipt window.
  const recipients = new Set<string>();
  const ownReceipt = (row: ICombatUnit["auraEvents"][number]) => {
    if (!retained || row.spellId !== spend.spellId ||
        row.timestamp - spend.timestamp > AURA_BEFORE_CAST_ROW_MAX_MS ||
        recipients.has(row.destUnitId) || recipients.size >= 3) return false;
    recipients.add(row.destUnitId);
    return true;
  };
  if (
    Object.values(combat.units).some((target) =>
      target.auraEvents.some(
        (a) =>
          a.srcUnitId === u.id &&
          (a.spellId === "17" || a.spellId === "1253593") &&
          a.timestamp >= grant.timestamp &&
          a.timestamp <= ms &&
          (a.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
            a.logLine.event === LogEvent.SPELL_AURA_REFRESH) &&
          !ownReceipt(a),
      ),
    )
  )
    return;
  return [...rawLine(grant), ...triggerRefs, ...(retained?.dose ? [...rawLine(retained.top), ...rawLine(retained.dose)] : [])];
}

/** A separate timer read only. Its result does not price an action's GCD,
 * surviving a control, replacement availability, cost or target geometry. */
export function buildIdentityProbe(
  combat: AtomicArenaCombat,
  u: ICombatUnit,
  compressed?: (spend: number, query: number) => boolean,
) {
  const start = combat.startTime;
  const epoch = logInstantOf(combat, start);
  const canon = (id: string) => canonicalSpellId(id, epoch);
  const core = new Set(HEALER_REACH_SPELLS[String(u.spec)] ?? []);
  const known = talentsOf(u);
  const resolved =
    !!known?.some((t) => t?.count) &&
    isLoadoutFullyResolved(Number(u.spec), known);
  let replacements: ReturnType<typeof talentReplacementsOf> | undefined;
  const rows = u.spellCastEvents
    .filter(
      (r) =>
        r.srcUnitId === u.id &&
        r.timestamp >= start &&
        r.timestamp <= combat.endTime &&
        r.logLine.event === LogEvent.SPELL_CAST_SUCCESS,
    )
    .sort(
      (a, b) =>
        a.timestamp - b.timestamp ||
        (a.logLine.lineIndex ?? 0) - (b.logLine.lineIndex ?? 0),
    );
  const rowsByFamily = new Map<string, ISpellEvent[]>();
  for (const row of rows) {
    const id = canon(row.spellId);
    const group = rowsByFamily.get(id);
    if (group) group.push(row);
    else rowsByFamily.set(id, [row]);
  }
  const temporaryAliases = Object.keys(LOCK_LATE_OVERRIDE_BUFFS).filter(
    (id) => canon(id) !== id,
  );
  const price = new Map<string, ReturnType<typeof unitCooldownOf>>();
  let replay: ReturnType<typeof makeReplayCooldown> | undefined;
  const replayAt = new Map<
    number,
    ReturnType<ReturnType<typeof makeReplayCooldown>>
  >();
  const exact = (r: ISpellEvent) => u.id + "@" + r.timestamp + "/" + r.spellId;
  const metadata = (id: string) => {
    if (!price.has(id)) price.set(id, unitCooldownOf(u, id));
    return price.get(id);
  };

  const valid = (r: ISpellEvent, prefix: ISpellEvent[]) =>
    witnessedButton(r.spellId) &&
    !isNoPlayerPressRow(r, prefix) &&
    stasisCastKind(u, r, "live") === "cast";

  // Match only a different, dated DB2 timer alias. This is evidence of
  // consumption, never evidence that the requested form is now selectable.
  function sharedSpend(id: string, ms: number, press: number, since: number | null) {
    if (!resolved || since == null || since < start || since > press ||
        !Number.isFinite(ms) || ms > combat.endTime || press <= start + 1000 ||
        ms - press <= RESYNC_BATCH_SPAN_MS) return;
    const family = canon(id);
    const group = rowsByFamily.get(family) ?? [];
    const end = latestBefore(group, ms);
    const row = group[end - 1];
    const member = (spell: string) => spell === family || OVERRIDE_VARIANTS_GENERATED[spell] === family;
    if (!row || row.spellId === id || !member(id) || !member(row.spellId) ||
        row.timestamp !== press || row.logLine.timestamp !== press || row.logLine.lineIndex == null ||
        group[end - 2]?.timestamp === press || group[end]?.timestamp === ms ||
        isResyncBatchAt(u, press) || compressed?.(press, ms) ||
        !valid(row, rows.slice(0, latestBefore(rows, ms)))) return;
    return row;
  }

  function query(
    id: string,
    ms: number,
    past: ISpellEvent | undefined,
    code: string,
    cleanSince: number | null,
    model?: Pick<
      ReturnType<ReturnType<typeof makeReplayCooldown>>[number],
      "pressMs" | "readyMs" | "state"
    >,
  ): IdentityReading | undefined {
    if (
      !codes.has(code) ||
      (code === "unmatched" && id !== "17") ||
      !Number.isFinite(ms) ||
      ms <= start ||
      ms > combat.endTime
    )
      return;
    // Both paths require matching history and forbid pricing stock.
    const slack = code === "display-slack-only" || code === "form-only";
    if (slack && id !== "1253593" && id !== "17") return;
    const key = [u.id + "@" + ms + "/" + id];
    const since =
      cleanSince !== null && cleanSince >= start && cleanSince <= ms
        ? cleanSince
        : null;
    const out = (
      state: IdentityReading["state"],
      reasonCode: string,
      reason: string,
      refs: string[] = [],
    ): IdentityReading => ({
      state,
      code: reasonCode,
      reason,
      refs: [...key, ...refs],
    });

    if (SHARED_CD_RACIAL_SPELL_IDS.has(id)) {
      if (code !== "notTracked" || since === null) return;
      const prefix = {
        ...u,
        spellCastEvents: rows.slice(0, latestBefore(rows, ms)),
        auraEvents: u.auraEvents.filter((a) => a.timestamp < ms),
      };
      const breaks = breakAbilityPresses(prefix);
      const own = breaks
        .filter((r) => r.spellId === id && r.ts >= since)
        .at(-1);
      if (!own) return;
      const trinkets = pvpTrinketUses(prefix)
        .filter((p) => p.atMs >= start && p.atMs < ms)
        .map((p) => p.atMs);
      const hidden = medallionHiddenPressMs(prefix, start, ms - 1);
      const sinceRef = "continuous-since:" + since;
      const refs = [
        u.id + "@" + own.ts + "/" + id,
        sinceRef,
        ...trinkets.map((t) => u.id + "@" + t + "/336126"),
        ...hidden.map((t) => u.id + "@" + t + "/336126-hidden"),
      ];
      const healer = isHealerSpec(u.spec);
      const full = trinketRacialReadyMs(id, breaks, trinkets, healer, ms, {
        ms: hidden,
        claim: "ready",
      });
      if (full <= ms)
        return out(
          "supported",
          "racial-clock",
          "Observed racial recovery and visible Medallion locks have elapsed",
          refs,
        );
      const minimum = trinketRacialReadyMs(id, breaks, trinkets, healer, ms, {
        ms: hidden,
        claim: "out",
      });
      if (minimum > ms + CD_INSTANT_SLACK_S * 1000)
        return out(
          "restricted",
          "racial-clock",
          "Observed racial use or shared Medallion lock holds the button",
          refs,
        );
      return;
    }

    if (FORBEARANCE_GATED_IDS.has(id) || HYPOTHERMIA_GATED_IDS.has(id)) return;
    const family = canon(id);
    const stackRefs: string[] = [];
    const override = (variant: string, baseCheck = false) => {
      const aura = u.auraEvents
        .filter(
          (a) =>
            a.timestamp < ms &&
            a.destUnitId === u.id &&
            a.srcUnitId === u.id &&
            LOCK_LATE_OVERRIDE_BUFFS[variant]?.includes(a.spellId),
        )
        .sort(
          (a, b) =>
            a.timestamp - b.timestamp ||
            (a.logLine.lineIndex ?? 0) - (b.logLine.lineIndex ?? 0),
        )
        .at(-1);
      if (
        !aura ||
        (aura.logLine.event !== LogEvent.SPELL_AURA_APPLIED &&
          aura.logLine.event !== LogEvent.SPELL_AURA_REFRESH &&
          !(baseCheck && variant === "1253593" && aura.amount === 2 &&
            aura.logLine.event === LogEvent.SPELL_AURA_APPLIED_DOSE))
      )
        return null;
      if (variant === "1253593" && !baseCheck && aura.logLine.event === LogEvent.SPELL_AURA_REFRESH) {
        const stack = since !== null && refreshedStack(u, aura, since, ms);
        if (!stack) return null;
        // At cap a refresh can occur without a spend. Keep the original
        // expiry and require an uninterrupted history without delivery.
        if (!stack.dose && !noShieldSpendSince(combat, u, stack.top, ms)) return null;
        stackRefs.push(...rawLine(stack.top), ...(stack.dose ? rawLine(stack.dose) : []));
      }
      const seconds = buffFullDurationForCaster(
        aura.spellId,
        u,
        aura.timestamp,
      );
      return since !== null &&
        since <= aura.timestamp &&
        seconds &&
        ms < aura.timestamp + seconds * 1000
        ? aura
        : null;
    };
    const trigger = (spell: string) =>
      canon(spell) === "8092" || spell === "47540" || spell === "400169";
    // A dense prior spend is unsafe as a recovery clock. A separate
    // later grant can still identify the button, without timing that spend.
    if (code === "press-identity" && id === "17" && family === id && resolved &&
        String(u.spec) === "256" && canon("1253593") === id && since !== null) {
      const group = rowsByFamily.get(id) ?? [];
      const pos = latestBefore(group, ms);
      const last = group[pos - 1];
      if (last?.spellId === "1253593" && last.timestamp === model?.pressMs &&
          last.timestamp > start + 1000 && last.timestamp >= since &&
          group[pos]?.timestamp !== ms && group[pos-2]?.timestamp !== last.timestamp &&
          ms > last.timestamp + RESYNC_BATCH_SPAN_MS && isResyncBatchAt(u,last.timestamp)) {
        const grant = override("1253593", true);
        const pair = grant && separateGrant(u, last, grant, since, ms, trigger);
        if (grant && pair && grant.timestamp - last.timestamp > CD_INSTANT_SLACK_S * 1000 &&
            noShieldSpendSince(combat,u,grant,ms,pair.cause.timestamp) &&
            unusedShieldGrant(combat,u,ms,last,grant,since,trigger))
          return out("restricted", "override-active",
            "An independent new grant replaces the base button without dating the earlier dense spend",
            [exact(last), ...rawLine(last), ...rawLine(pair.off), ...rawLine(pair.cause),
              exact(grant), ...rawLine(grant), "continuous-since:" + since]);
      }
    }
    // The replay may not have a row for the ordinary shield. A witnessed
    // Void Shield consuming its carrier, followed by a separate new
    // application, can still exclude the ordinary button. Never infer a
    // ready time or an available replacement from this sequence.
    if (code === "unmatched") {
      if (family !== id || canon("1253593") !== id ||
          String(u.spec) !== "256" || !resolved || since === null) return;
      const grants = LOCK_LATE_OVERRIDE_BUFFS["1253593"];
      const grant = override("1253593");
      if (grants?.length !== 1 || !grant || grant.logLine.event !== LogEvent.SPELL_AURA_APPLIED ||
          grant.timestamp !== grant.logLine.timestamp || grant.logLine.lineIndex == null) return;
      const eligible = (rowsByFamily.get(id) ?? []).filter((r) => r.timestamp <= ms);
      const last = eligible.at(-1);
      if (!last || last.spellId !== "1253593" || last.timestamp < since ||
          last.timestamp !== last.logLine.timestamp || last.logLine.lineIndex == null ||
          grant.timestamp - last.timestamp <= CD_INSTANT_SLACK_S * 1000 ||
          eligible.at(-2)?.timestamp === last.timestamp || isResyncBatchAt(u, last.timestamp)) return;
      const changes = u.auraEvents.filter((r) => r.destUnitId === u.id &&
        r.spellId === grant.spellId && last.timestamp <= r.timestamp && r.timestamp <= ms);
      const [end, opening] = changes;
      if (changes.length !== 2 || !end || opening !== grant ||
          end.srcUnitId !== u.id || end.timestamp !== last.timestamp ||
          end.timestamp !== end.logLine.timestamp || end.logLine.lineIndex == null ||
          end.logLine.event !== LogEvent.SPELL_AURA_REMOVED ||
          end.logLine.lineIndex <= last.logLine.lineIndex ||
          end.logLine.lineIndex >= grant.logLine.lineIndex) return;
      const evidence = unusedShieldGrant(combat, u, ms, last, grant, since, trigger);
      if (!evidence) return;
      return out("restricted", "override-active",
        "A new Master the Darkness grant after the prior Void Shield consumption replaces the ordinary shield",
        [exact(last), ...rawLine(last), ...rawLine(end), exact(grant), ...evidence, "continuous-since:" + since]);
    }
    // Master the Darkness (1253590 / 1253827). Mind Blast completion,
    // grant, and spend can share a millisecond. An open cast, or a trigger
    // still inside the batch allowance, defeats an apparent lack of grants.
    const shield = id === "1253593" && family === "17";
    const baseInSlack = slack && id === "17" && family === id;
    const shields = shield || baseInSlack ? rowsByFamily.get(family) : undefined;
    const previous = shields?.[latestBefore(shields, ms) - 1];
    if (slack && (
      !previous || previous.timestamp !== model?.pressMs ||
      previous.logLine.lineIndex == null || since === null ||
      previous.timestamp < since || isResyncBatchAt(u, previous.timestamp)
    )) return;
    const interrupted: string[] = [];
    const hasPendingGrant = () => {
      if (!shield) return false;
      const from = previous?.timestamp ?? start;
      return (
        !u.castStartEvents ||
        u.castStartEvents.some((a) => {
          if (a.srcUnitId !== u.id || a.timestamp < from || a.timestamp >= ms ||
            !trigger(a.spellId) || rows.some(r => r.spellId === a.spellId &&
              r.timestamp > a.timestamp && r.timestamp < ms)) return false;
          const refs = since === null ? undefined : interruptedTrigger(u, a, start, since, ms);
          if (!refs) return true;
          interrupted.push(...refs);
          return false;
        }) ||
        rows.some((r) =>
          r.timestamp < ms && ms - r.timestamp <= CD_INSTANT_SLACK_S * 1000 &&
          trigger(r.spellId),
        )
      );
    };
    let pending: boolean | undefined;
    const pendingGrant = () => pending ??= hasPendingGrant();
    // A temporary button stops being selectable after its own carrier
    // is explicitly removed. Do not infer removal from a missing application.
    // The aura can fall immediately before the successful spend it enabled.
    const carriers = LOCK_LATE_OVERRIDE_BUFFS[id];
    if (family !== id && carriers?.length === 1 && since !== null) {
      const changes = u.auraEvents
        .filter(
          (a) =>
            a.destUnitId === u.id &&
            a.srcUnitId === u.id &&
            a.spellId === carriers[0] &&
            a.timestamp >= since &&
            a.timestamp <= ms,
        )
        .sort((a, b) => a.timestamp - b.timestamp);
      const last = changes.at(-1);
      const grant = last && changes.filter(
        (a) =>
          a.timestamp < last.timestamp &&
          (a.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
            a.logLine.event === LogEvent.SPELL_AURA_REFRESH),
      ).at(-1);
      if (
        last?.logLine.event === LogEvent.SPELL_AURA_REMOVED &&
        ms - last.timestamp > 500 &&
        grant && !pendingGrant() &&
        (!slack || (grant.logLine.lineIndex != null && last.logLine.lineIndex != null &&
          !isResyncBatchAt(u, grant.timestamp) && !isResyncBatchAt(u, last.timestamp)))
      )
        return out(
          "restricted",
          "override-ended",
          "Temporary button carrier explicitly removed without a new grant in the recorded prefix; base button remains separate",
          [exact(grant), ...rawLine(grant), exact(last), ...rawLine(last), ...interrupted,
            ...(slack && previous ? [exact(previous), ...rawLine(previous)] : [])],
        );
    }
    // Slack alone can never identify the available button or its stock.
    if (slack && !baseInSlack) return;
    // A witnessed use of the ordinary shield also establishes the
    // button was not overridden at that cast. An active or subsequently
    // granted carrier vetoes this reading, even at the query millisecond.
    if (
      shield &&
      since !== null &&
      carriers?.length === 1
    ) {
      if (
        previous?.spellId === family &&
        previous.timestamp >= since &&
        previous.timestamp > start + 1000 &&
        ms - previous.timestamp > 500 &&
        previous.logLine.lineIndex != null &&
        !isResyncBatchAt(u, previous.timestamp) &&
        !override(id, true) &&
        !pendingGrant() &&
        !u.auraEvents.some(
          (e) =>
            e.destUnitId === u.id &&
            e.spellId === carriers[0] &&
            e.timestamp >= previous.timestamp - 500 &&
            e.timestamp <= ms,
        )
      )
        return out(
          "restricted",
          "override-base-observed",
          "Base shield witnessed without a subsequent override grant in continuous history; assumes complete aura logging",
          [exact(previous), ...rawLine(previous), ...interrupted, "continuous-since:" + since],
        );
    }
    // Shadow has the same haste-scaled single-charge shield. Require
    // agreement on the ordinary button and the modeled clock, never use
    // Discipline's raw-only fallback, temporary form or Radiance rules.
    const shadowShield =
      String(u.spec) === "258" &&
      code === "early-return-unverified" &&
      id === "17" &&
      family === id &&
      isHasteScaledCooldown(id, u.spec) &&
      !cooldownMayReturnEarlyFor(u, id);
    if (
      (baseInSlack || code === "press-identity" || code === "early-return-unverified") &&
      since !== null &&
      resolved &&
      (shadowShield ||
        (String(u.spec) === "256" && (family === "17" || id === "194509")))
    ) {
      const info = metadata(family);
      const eligible = (rowsByFamily.get(family) ?? []).filter(
        (r) => r.timestamp < ms,
      );
      const last = eligible.at(-1);
      if (
        info?.talentsKnown &&
        last &&
        last.timestamp >= since &&
        last.timestamp > start + 1000 &&
        !isResyncBatchAt(u, last.timestamp) &&
        last.logLine.lineIndex != null
      ) {
        const prefix = rows.slice(0, latestBefore(rows, ms));
        const paid = eligible.filter((r) => !isNoPlayerPressRow(r, prefix));
        // The short raw bound stands alone. Extend it only where the
        // hasted shared reader agrees on the spender and exceeds its
        // independent recast error budget by more than half a second.
        const estimated =
          model?.state === "on-cooldown-modeled" &&
          model.pressMs === last.timestamp &&
          model.readyMs !== null
            ? Math.min(3250, model.readyMs - last.timestamp - 2400)
            : 0;
        if (
          shadowShield &&
          (last !== past ||
            last.spellId !== id ||
            eligible.some((r) => r.spellId !== id))
        )
          return;
        const shieldClock = shadowShield
          ? estimated
          : Math.max(Math.min(2500, info.cooldownSeconds * 500), estimated);
        const paidShield =
          family === "17" &&
          info.charges === 1 &&
          paid.at(-1) === last &&
          (last.spellId === "17" || last.spellId === "1253593") &&
          !prefix.some(
            (r) =>
              r.timestamp < last.timestamp &&
              r.timestamp > last.timestamp - 1000 &&
              canon(r.spellId) === family,
          ) &&
          ms > last.timestamp + AURA_BEFORE_CAST_ROW_MAX_MS;
        if (
          compressed && id === "17" && family === id && code === "press-identity" && since === start &&
          last.spellId === "1253593" && canon(last.spellId) === id &&
          model?.state === "on-cooldown-modeled" && model.pressMs === last.timestamp &&
          model.readyMs !== null && model.readyMs > ms &&
          paid.at(-1) === last && ms - last.timestamp > 0 && ms - last.timestamp < shieldClock &&
          ms - last.timestamp <= AURA_BEFORE_CAST_ROW_MAX_MS &&
          !eligible.some((r) => r !== last && r.timestamp > last.timestamp - 1000)
        ) {
          const tail = paidVoidShieldTail(combat, u, last, ms, prefix, compressed);
          if (tail)
            return out("restricted", "shared-shield-delivered-early",
              "The latest paid Void Shield has applied its shield and consumed the replacement carrier; the shared timer is still running",
              [exact(last), ...tail, "continuous-since:" + since, "empirical-clock:" + shieldClock + "ms"]);
        }
        if (
          compressed && id === "17" && family === id && code === "early-return-unverified" && since === start &&
          last.spellId === id && last === past && model?.state === "on-cooldown-modeled" &&
          model.pressMs === last.timestamp && model.readyMs !== null && model.readyMs > ms &&
          paid.at(-1) === last && ms - last.timestamp > 0 && ms - last.timestamp < shieldClock &&
          ms - last.timestamp <= AURA_BEFORE_CAST_ROW_MAX_MS &&
          !eligible.some((r) => r !== last && r.timestamp > last.timestamp - 1000)
        ) {
          const tail = paidOrdinaryShieldTail(combat, u, last, ms, prefix, compressed);
          if (tail)
            return out("restricted", "ordinary-shield-delivered-early",
              "The latest direct paid Shield already put the shield on its selected recipient and the timer is still running",
              [exact(last), ...tail, "continuous-since:" + since, "empirical-clock:" + shieldClock + "ms"]);
        }
        // During display slack only the independent replacement proof
        // below can exclude the base spell. Never price a charge here.
        if (!slack && paidShield && ms - last.timestamp < shieldClock)
          return out(
            "restricted",
            "shared-shield-recovery",
            "The shared shield was just spent outside the opening batch. Even the shortened empirical recovery has not elapsed",
            [
              exact(last),
              ...rawLine(last),
              "shared:17",
              "empirical-clock:" + shieldClock + "ms",
            ],
          );
        if (
          paidShield &&
          !shadowShield &&
          id === "17" &&
          canon("1253593") === id &&
          model?.pressMs === last.timestamp &&
          !eligible.some((r) => r !== last && r.timestamp === last.timestamp) &&
          !rowsByFamily.get(id)?.some((r) => r.timestamp === ms)
        ) {
          const grant = override("1253593", true);
          const evidence =
            grant && unusedShieldGrant(combat, u, ms, last, grant, since, trigger);
          if (grant && evidence)
            return out(
              "restricted",
              "override-active",
              "Master the Darkness replaces the ordinary shield in the recorded prefix. The upgraded button has a separate availability check",
              [
                exact(last),
                ...rawLine(last),
                exact(grant),
                ...evidence,
                "continuous-since:" + since,
              ],
            );
        }
        if (
          id === "194509" &&
          info.charges === 2 &&
          info.cooldownSeconds > 0 &&
          paid.length &&
          ms - last.timestamp > 150
        ) {
          const verified = paid.filter(
            (r) =>
              r.timestamp >= since &&
              r.timestamp > start + 1000 &&
              !isResyncBatchAt(u, r.timestamp),
          );
          const refs = [
            "continuous-since:" + since,
            ...eligible.slice(-4).flatMap((r) => [exact(r), ...rawLine(r)]),
          ];
          // A trigger can follow its companion. Ignore both the whole
          // unresolved tail and ambiguous pairs when pricing a spend.
          const certain = verified.filter(
            (r) =>
              !prefix.some(
                (e) =>
                  e.spellId === "472433" &&
                  Math.abs(e.timestamp - r.timestamp) <= 150,
              ),
          );
          // For a positive, even ambiguous success rows count as spends.
          // With no opening stock, wait out both charges after a gap.
          const fullRechargeMs = info.cooldownSeconds * 2000;
          const recent = eligible.filter((r) => r.timestamp >= since);
          // Over-count ambiguous triggers here, never under-count them.
          const possible = recent.filter((r) => {
            const trigger = radianceTrigger(r, prefix);
            if (!trigger || trigger.timestamp < since) return true;
            refs.push(
              "free-pair:" +
                r.logLine.lineIndex +
                "/" +
                trigger.logLine.lineIndex,
            );
            return false;
          });
          // After a recorder gap, a long idle interval anywhere in
          // the uninterrupted suffix restores both charges.
          const resetAt =
            since === start
              ? 0
              : possible.findIndex(
                  (r, i) =>
                    r.timestamp - (possible[i - 1]?.timestamp ?? since) >=
                    fullRechargeMs,
                );
          const stock = chargeStateAt(
            possible
              .slice(Math.max(0, resetAt))
              .map((r) => (r.timestamp - start) / 1000),
            info.cooldownSeconds,
            2,
            (ms - start) / 1000,
          );
          if (
            verified.length &&
            resetAt >= 0 &&
            stock.charges > 0 &&
            recent.every((r) => !isResyncBatchAt(u, r.timestamp))
          )
            return out(
              "supported",
              "radiance-spare-charge",
              "The modeled two-charge bank has stock after counting all ambiguous Radiances as paid and excluding witnessed Evangelism companions; assumes uninterrupted logging",
              refs,
            );
          const times = certain.map((r) => r.timestamp - start);
          const floor = Math.min(
            RADIANCE_MIXED_FLOOR_MS,
            info.cooldownSeconds * 1000,
          );
          if (bankStillWaiting(times, ms - start, floor))
            return out(
              "restricted",
              "radiance-recharge",
              "Two paid casts depleted the bank even after excluding Evangelism neighbours and shortening sequential recharge",
              [...refs, "empirical-clock:" + floor + "ms"],
            );
        }
        if (
          id === "194509" &&
          since === start &&
          model?.state === "on-cooldown-modeled" &&
          model.pressMs === last.timestamp &&
          model.readyMs !== null &&
          model.readyMs > ms &&
          past === last &&
          paid.at(-1) === last
        ) {
          const proof = paidRadianceQueue(combat, u, ms, eligible, prefix);
          if (proof)
            return out(
              "restricted",
              "radiance-paid-queue",
              "The resolved non-discounted Radiance bank is empty even on a shortened clock. Only witnessed mana spends count, with no credit taken from a later event",
              proof,
            );
        }
      }
    }
    if (slack || code === "early-return-unverified") return;
    let activeVariant =
      family !== id && LOCK_LATE_OVERRIDE_BUFFS[id] ? override(id) : null;
    // The upgrade can reach its cap without a following REFRESH. Require
    // a fresh application after the confirmed ordinary spend. Do not
    // restart the grant lifetime or the shared timer at the second stack.
    if (shield && !activeVariant && code === "press-identity" && String(u.spec) === "256" &&
        since !== null && model?.state === "ready-modeled" && model.pressMs !== null &&
        (model.readyMs === null || model.readyMs <= ms)) {
      const spend = sharedSpend(id, ms, model.pressMs, since);
      const top = override(id, true);
      if (spend && top?.logLine.event === LogEvent.SPELL_AURA_APPLIED_DOSE) {
        const changes = u.auraEvents.filter(a => a.destUnitId === u.id &&
          a.spellId === top.spellId && a.timestamp >= spend.timestamp && a.timestamp <= ms);
        const [gain, second] = changes;
        if (changes.length === 2 && second === top && gain.srcUnitId === u.id &&
            gain.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
            gain.timestamp > spend.timestamp && gain.timestamp < top.timestamp &&
            gain.logLine.timestamp === gain.timestamp && top.logLine.timestamp === top.timestamp &&
            gain.logLine.lineIndex != null && top.logLine.lineIndex != null &&
            spend.logLine.lineIndex! < gain.logLine.lineIndex && gain.logLine.lineIndex < top.logLine.lineIndex &&
            ms - top.timestamp > RESYNC_BATCH_SPAN_MS &&
            !isResyncBatchAt(u, gain.timestamp) && !isResyncBatchAt(u, top.timestamp) &&
            ms < gain.timestamp + (buffFullDurationForCaster(gain.spellId,u,gain.timestamp) ?? 0)*1000 &&
            noShieldSpendSince(combat, u, gain, ms)) {
          activeVariant = top;
          stackRefs.push(...rawLine(gain));
        }
      }
    }
    if (
      (family !== id && LOCK_LATE_OVERRIDE_BUFFS[id] && !activeVariant) ||
      (family === id &&
        temporaryAliases.some(
          (variant) => canon(variant) === id && override(variant, true),
        ))
    )
      return;
    const group = rowsByFamily.get(family) ?? [];
    const end = latestBefore(group, ms);
    const pastRows = () => rows.slice(0, latestBefore(rows, ms));
    const exactPrior =
      end && group[end - 1]?.spellId === id
        ? group[end - 1]
        : group
            .slice(0, end)
            .reverse()
            .find((r) => r.spellId === id);

    // Validate a selected spell ID separately from its shared spender. An
    // observed override establishes prior access, not a newly borrowed skill.
    const seen =
      exactPrior && valid(exactPrior, pastRows()) ? exactPrior : undefined;
    const qualifiedWithoutPress =
      resolved && core.has(id) && talentOwnershipFromTables(u, id) === "yes";
    if (!seen && !qualifiedWithoutPress) return;

    replacements ??= talentReplacementsOf(u);
    const noReplacement =
      !(id in PVP_TALENT_REPLACES_GENERATED) &&
      !replacements.procOnly.has(id) &&
      !replacements.pressedAs.has(id);
    const own = metadata(id);
    const dbRef = "DB2:" + timers.build + "/" + id;
    if (
      family === id &&
      noReplacement &&
      conditionalCooldownsOf(id).length === 0
    ) {
      if (
        resolved &&
        zeroTimers.has(id) &&
        own?.cooldownSeconds === 0 &&
        own.charges === 1
      )
        return out(
          "supported",
          "identity-zero-timer",
          "Verified ability has no independent timer in this loadout",
          [
            dbRef,
            ...(seen ? [exact(seen), ...rawLine(seen)] : ["loadout:" + u.id]),
          ],
        );

      // A short DB2 RecoveryTime is distinct from the GCD and from charge
      // recovery. Positive charge/recovery metadata vetoes this shortcut.
      const short = shortSpellRecoveryMs(id);
      if (
        seen &&
        short &&
        effectiveCooldownSeconds(id) === undefined &&
        own?.cooldownSeconds === 0 &&
        own.charges === 1 &&
        since !== null &&
        since <= seen.timestamp
      ) {
        if (ms - seen.timestamp >= short)
          return out(
            "supported",
            "identity-short-timer",
            "The separately catalogued button interval has elapsed",
            [dbRef, exact(seen), ...rawLine(seen), "recovery-ms:" + short],
          );
        // No proof of a prior success nearer than the known short bound is
        // needed for support. A refusal prediction would require proving
        // no reset or reduction; leave that case on the existing unknown.
        return;
      }
    }

    // Germination can write several success rows for one button. Use a
    // same-target companion proven by the shared binder, never another
    // recipient's success or an aura alone.
    if (
      id === "155777" &&
      seen &&
      resolved &&
      zeroTimers.has("774") &&
      metadata("774")?.cooldownSeconds === 0
    ) {
      const prefix = pastRows();
      // The latest success may lack its companion. Earlier verified
      // same-target pairs still establish the zero-recovery family.
      const companions = rowsByFamily.get(canon("774")) ?? [];
      const linked = companions
        .slice(0, latestBefore(companions, ms))
        .reverse()
        .find((r) => {
          if (r.spellId !== "774" || r.timestamp >= ms) return false;
          const pair = companionTriggerOf(r, prefix);
          return (
            pair?.spellId === id &&
            pair.destUnitId === r.destUnitId &&
            Math.abs(r.timestamp - pair.timestamp) <= 5 &&
            valid(pair, prefix)
          );
        });
      const trigger = linked && companionTriggerOf(linked, prefix);
      if (linked && trigger)
        return out(
          "supported",
          "identity-companion-timer",
          "The observed Germination button has the witnessed Rejuvenation timer family",
          [
            "DB2:" + timers.build + "/774",
            exact(trigger),
            ...rawLine(trigger),
            exact(linked),
            ...rawLine(linked),
          ],
        );
    }

    if (!resolved || since === null || !seen || (past && past.timestamp >= ms))
      return;
    if (!["press-identity", "notTracked", "unseen"].includes(code)) return;
    // Do not accept a future reset or credit; makeReplayCooldown's live view
    // filters by query time. Require a same-family visible spender and an
    // uninterrupted history since that spender before inheriting its read.
    let readings = replayAt.get(ms);
    if (!readings) {
      replay ??= makeReplayCooldown(
        combat,
        u,
        (candidate) =>
          (core.has(candidate) || witnessedButton(candidate)) &&
          (effectiveCooldownSeconds(candidate) ?? 0) > 0,
      );
      readings = replay(ms, "live");
      replayAt.set(ms, readings);
    }
    const read = readings.find((r) => r.id === family);
    const press = read?.pressMs;
    if (
      read?.state !== "ready-modeled" ||
      press == null ||
      press < since ||
      press >= ms ||
      read.returnWithinSlack ||
      (read.readyMs !== null && read.readyMs > ms)
    )
      return;
    const prefix = pastRows();
    const spend = group
      .slice(0, end)
      .filter((r) => r.timestamp === press && valid(r, prefix))[0];
    if (
      !spend ||
      group.slice(0, end).some((r) => r.timestamp > press && valid(r, prefix))
    )
      return;
    return out(
      "supported",
      "identity-replay",
      "A prior confirmed member of the same dated cooldown family matches the live recharge ledger",
      [
        "shared:" + family,
        exact(spend),
        ...rawLine(spend),
        "continuous-since:" + since,
        ...stackRefs,
        ...(activeVariant?.logLine.lineIndex == null
          ? []
          : ["L" + activeVariant.logLine.lineIndex]),
      ],
    );
  }
  return Object.assign(query, { sharedSpend });
}
