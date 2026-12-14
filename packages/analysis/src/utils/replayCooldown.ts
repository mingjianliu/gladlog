import {
  type AtomicArenaCombat,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";

import { classMetadata } from "../data/classSpells";
import { FORM_COOLDOWN_BUFF_BY_CAST_ID } from "../data/druidForms";
import {
  RACIAL_TRINKET_LOCK_MS,
  racialTrinketLockoutMs,
} from "../data/racialAbilities";
import { getEnglishSpellName } from "../data/spellEffectData";
import { SpellTag } from "../data/spellTypes";
import { EVENT_COOLDOWN_REDUCTIONS } from "../data/talentScriptedCooldowns";
import { isAutoEffectRow, isFormReshiftCast, isNoPressRow } from "./castPress";
import {
  canonicalSpellId,
  CD_INSTANT_SLACK_S,
  cdIsProcOnly,
  chargeStateAt,
  cooldownMayReturnEarlyFor,
  extractMajorCooldowns,
  isHealerSpec,
  isPassiveProcCast,
  kitSpellNameOf,
  unitCooldownOf,
} from "./cooldowns";
import { logInstantOf } from "./logEra";
import {
  ADAPTATION_LOCKOUT_AURA_ID,
  ADAPTATION_TRIGGER_AURA_ID,
  MEDALLION_SPELL_ID,
  medallionHiddenPressMs,
  pvpTrinketUses,
} from "./pvpTrinketUses";
import { roundEndMs } from "./roundEnd";
import { OFFENSIVE_CD_SPELL_IDS } from "./spellDanger";
import { DPS_TRINKET_CD_S, HEALER_TRINKET_CD_S } from "./trinketCooldown";
import {
  detectTrinketType,
  equippedBadgeCount,
  GLADIATOR_BADGE_SPELL_ID,
} from "./trinketType";

type ReplayMode = "live" | "review";

type ReplayCooldownRead = {
  id: string;
  name: string;
  kind: "trinket" | "defensive" | "other";
  state: string;
  pressMs: number | null;
  readyMs: number | null;
  basis: string;
  returnWithinSlack?: boolean;
  nextPressMs?: number | null;
};

type ReplaySpell = Pick<ReplayCooldownRead, "id" | "name" | "kind"> & {
  knownAtOpen: boolean;
  cooldownSeconds: number;
  charges: number;
  mayReturnEarly: boolean;
  presses: number[];
  resets: number[];
};

function byTime(a: number, b: number): number {
  return a - b;
}

function backBy(readyMs: number, atMs: number) {
  return readyMs <= atMs + CD_INSTANT_SLACK_S * 1000;
}

function upperBound(times: readonly number[], at: number): number {
  let lo = 0;
  let hi = times.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (times[mid] <= at) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function metadataAtOpen(unit: ICombatUnit): ICombatUnit {
  return {
    ...unit,
    spellCastEvents: [],
    petSpellCastEvents: [],
    auraEvents: [],
    actionIn: [],
    actionOut: [],
    damageIn: [],
    damageOut: [],
    healIn: [],
    healOut: [],
    absorbsIn: [],
    absorbsOut: [],
    deathRecords: [],
    advancedActions: [],
  };
}

/** Pre-index the holder's observed events. Live reads use round-opening
 * metadata and chronological evidence; review can point to the next actual
 * press as an upper bound on availability. */
export function makeReplayCooldown(
  combat: AtomicArenaCombat,
  unit: ICombatUnit,
) {
  const start = combat.startTime;
  const end = roundEndMs(combat);
  const inRound = (ms: number) => ms >= start && ms <= end;
  const inPrefix = metadataAtOpen(unit);
  const open = extractMajorCooldowns(
    inPrefix,
    { ...combat, units: { [unit.id]: inPrefix } },
    { withBaselineOnly: true },
  );
  const epoch = logInstantOf(combat, start);
  const canonical = (id: string) => canonicalSpellId(id, epoch);
  const spells: ReplaySpell[] = [];
  const byId = new Map<string, ReplaySpell>();
  const catalog = new Map(
    classMetadata
      .find((entry) => entry.unitClass === unit.class)
      ?.abilities.map((entry) => [canonical(entry.spellId), entry]) ?? [],
  );
  function register(
    id: string,
    name: string,
    kind: ReplaySpell["kind"],
    knownAtOpen: boolean,
  ): ReplaySpell | undefined {
    const own = unitCooldownOf(inPrefix, id);
    if (
      !own ||
      own.cooldownSeconds <= 0 ||
      (kind === "other" && own.cooldownSeconds < 30)
    )
      return undefined;
    const spell: ReplaySpell = {
      id,
      name,
      kind,
      knownAtOpen,
      cooldownSeconds: own.cooldownSeconds,
      charges: own.charges,
      mayReturnEarly: cooldownMayReturnEarlyFor(inPrefix, id),
      presses: [],
      resets: [],
    };
    spells.push(spell);
    byId.set(id, spell);
    return spell;
  }
  const passiveIds = new Set<string>();
  for (const cd of open) {
    const id = canonical(cd.spellId);
    if (cdIsProcOnly(cd)) {
      passiveIds.add(id);
      continue;
    }
    if (id === MEDALLION_SPELL_ID || byId.has(id)) continue;
    const kind = cd.tag === SpellTag.Defensive ? "defensive" : "other";
    const spell = register(id, kitSpellNameOf(cd, inPrefix), kind, true);
    if (spell && cd.kitSpellId) byId.set(canonical(cd.kitSpellId), spell);
  }
  const badges = equippedBadgeCount(inPrefix);
  if (badges) {
    const id = GLADIATOR_BADGE_SPELL_ID;
    const badge: ReplaySpell = {
      id,
      name: "Gladiator's Badge",
      kind: "trinket",
      knownAtOpen: true,
      cooldownSeconds: unitCooldownOf(inPrefix, id)?.cooldownSeconds ?? 0,
      charges: badges,
      mayReturnEarly: badges > 1,
      presses: [],
      resets: [],
    };
    spells.push(badge);
    byId.set(id, badge);
  }

  const casts = (unit.spellCastEvents ?? [])
    .filter(
      (row) =>
        row.srcUnitId === unit.id &&
        row.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        inRound(row.logLine.timestamp),
    )
    .sort((a, b) => a.logLine.timestamp - b.logLine.timestamp);
  const trinketRows: number[] = [];
  const racialRows: Array<{ atMs: number; id: string }> = [];
  for (let i = 0; i < casts.length; i++) {
    const row = casts[i];
    const ms = row.logLine.timestamp;
    const id = canonical(row.spellId);
    if (id === MEDALLION_SPELL_ID) {
      trinketRows.push(ms);
      continue;
    }
    if (RACIAL_TRINKET_LOCK_MS[id] !== undefined)
      racialRows.push({ atMs: ms, id });
    if (passiveIds.has(id) || isPassiveProcCast(row)) continue;
    // A direct cast of the active reset talent is its evidence. Restrict
    // this reader to the simple full-reset rows; other trigger shapes rely
    // on interval, target or proc pairing and remain unknown in replay.
    const reset = EVENT_COOLDOWN_REDUCTIONS[id];
    if (
      reset?.seconds === Infinity &&
      reset.triggerCastIds.length === 1 &&
      reset.triggerCastIds[0] === id &&
      !reset.oneCharge &&
      Object.keys(reset).every((key) =>
        ["targets", "triggerCastIds", "seconds", "note"].includes(key),
      )
    ) {
      for (const target of reset.targets) {
        const tracked = byId.get(canonical(target));
        if (tracked && tracked.presses.at(-1) !== ms) tracked.resets.push(ms);
      }
    }
    const entry = catalog.get(id);
    let spell = byId.get(id);
    if (!spell && (entry || OFFENSIVE_CD_SPELL_IDS.has(id))) {
      const kind = entry?.tags.includes(SpellTag.Defensive)
        ? "defensive"
        : "other";
      spell = register(
        id,
        entry?.name ?? getEnglishSpellName(id, row.spellName),
        kind,
        false,
      );
    }
    if (!spell) continue;
    const prefix = casts.slice(0, i + 1);
    if (isNoPressRow(row, prefix) || isAutoEffectRow(row, prefix)) continue;
    if (
      FORM_COOLDOWN_BUFF_BY_CAST_ID[row.spellId] &&
      isFormReshiftCast(
        {
          id: unit.id,
          auraEvents: unit.auraEvents.filter(
            (aura) => aura.logLine.timestamp <= ms,
          ),
        },
        row,
      )
    )
      continue;
    if (ms - (spell.presses.at(-1) ?? -Infinity) > 100) spell.presses.push(ms);
  }
  const trinketType = detectTrinketType(inPrefix);
  const healer = isHealerSpec(unit.spec);
  const trinketCooldown =
    (healer ? HEALER_TRINKET_CD_S : DPS_TRINKET_CD_S) * 1000;
  const hidden = medallionHiddenPressMs(unit, start, end).sort(byTime);
  const adaptationUses = pvpTrinketUses(unit).filter(
    (p) => p.kind === "adaptation" && inRound(p.atMs),
  );
  const adaptationLockouts = (unit.auraEvents ?? [])
    .filter(
      (a) =>
        a.spellId === ADAPTATION_LOCKOUT_AURA_ID && a.destUnitId === unit.id,
    )
    .sort((a, b) => a.logLine.timestamp - b.logLine.timestamp);

  return (atMs: number, mode: ReplayMode): ReplayCooldownRead[] => {
    const index = upperBound(trinketRows, atMs);
    const last = trinketRows[index - 1];
    const hiddenLast =
      mode === "review" ? hidden[upperBound(hidden, atMs) - 1] : undefined;
    const latest = Math.max(last ?? -Infinity, hiddenLast ?? -Infinity);
    const future = mode === "review" ? trinketRows[index] : undefined;
    const trinket = {
      id: MEDALLION_SPELL_ID,
      name: "Gladiator's Medallion",
      kind: "trinket" as const,
    };
    const readings: ReplayCooldownRead[] = [];
    const racialReady = racialRows.reduce(
      (until, row) =>
        row.atMs <= atMs && row.atMs > latest
          ? Math.max(until, row.atMs + racialTrinketLockoutMs(row.id, healer))
          : until,
      -Infinity,
    );
    if (
      Number.isFinite(latest) ||
      (trinketType === "Gladiator" && racialReady > atMs)
    ) {
      const modeledReady = Math.max(latest + trinketCooldown, racialReady);
      const fasterRecast =
        future !== undefined && !backBy(modeledReady, future);
      const ready = backBy(modeledReady, atMs);
      readings.push({
        ...trinket,
        state: fasterRecast
          ? "unknown"
          : ready
            ? "ready-modeled"
            : "on-cooldown-modeled",
        pressMs: latest === last ? last : null,
        readyMs:
          fasterRecast || (hiddenLast !== undefined && latest === hiddenLast)
            ? null
            : modeledReady,
        basis: fasterRecast
          ? `next observed press by ${future} ms`
          : hiddenLast !== undefined && latest === hiddenLast
            ? `aura relisted at ${latest} ms; press time is unknown`
            : racialReady === modeledReady
              ? "observed racial shared lockout"
              : "observed press and role-specific cooldown",
        returnWithinSlack: !fasterRecast && ready && modeledReady > atMs,
        nextPressMs: future ?? null,
      });
    } else if (trinketType === "Adaptation") {
      const lockout = adaptationLockouts
        .filter((a) => a.logLine.timestamp <= atMs)
        .at(-1);
      const applied = lockout?.logLine.event === LogEvent.SPELL_AURA_APPLIED;
      const corroborated =
        mode === "review"
          ? adaptationUses.filter((p) => p.atMs <= atMs).at(-1)
          : undefined;
      readings.push({
        id: ADAPTATION_TRIGGER_AURA_ID,
        name: "Adaptation",
        kind: "trinket",
        state: applied ? "passive-lockout-observed" : "passive",
        pressMs: null,
        readyMs: null,
        basis: corroborated
          ? `passive activation at ${corroborated.atMs} ms`
          : applied
            ? "lockout aura applied"
            : "equipment",
      });
    } else {
      readings.push({
        ...trinket,
        state:
          trinketType === "Relentless" || trinketType === "None"
            ? "unavailable"
            : "unknown",
        pressMs: null,
        readyMs: null,
        basis:
          trinketType === "None"
            ? "no PvP trinket in known slots"
            : trinketType === "Relentless"
              ? "Relentless is passive"
              : trinketType === "Gladiator"
                ? "equipped; use state unobserved"
                : "trinket slots unknown",
      });
    }

    for (const spell of spells) {
      const seen = upperBound(spell.presses, atMs);
      if (!spell.knownAtOpen && !seen && mode === "live") continue;
      const previous = spell.presses[seen - 1];
      const next = mode === "review" ? spell.presses[seen] : undefined;
      const display = { id: spell.id, name: spell.name, kind: spell.kind };
      if (!seen || spell.cooldownSeconds <= 0) {
        readings.push({
          ...display,
          state: "unknown",
          pressMs: previous ?? null,
          readyMs: null,
          basis:
            next === undefined
              ? "no prior observed spend"
              : `next observed press by ${next} ms`,
          nextPressMs: next ?? null,
        });
        continue;
      }
      const resetIndex = upperBound(spell.resets, atMs);
      const resets = spell.resets.slice(0, resetIndex);
      const model = chargeStateAt(
        spell.presses.slice(0, seen).map((ms) => (ms - start) / 1000),
        spell.cooldownSeconds,
        spell.charges,
        (atMs - start) / 1000,
        {
          reductions: resets.map((ms) => ({
            atSeconds: (ms - start) / 1000,
            seconds: Infinity,
          })),
        },
      );
      const modeledReady =
        Number.isFinite(model.nextRecharge) && model.charges === 0
          ? Math.round(start + model.nextRecharge * 1000)
          : null;
      // Count only spends and resets already visible at this instant. The
      // shared tolerance applies on return, without pulling in a future cast.
      const returnWithinSlack =
        modeledReady !== null &&
        modeledReady > atMs &&
        backBy(modeledReady, atMs);
      const ready = model.charges > 0 || returnWithinSlack;
      const uncertain =
        !ready &&
        (spell.mayReturnEarly ||
          (modeledReady !== null &&
            next !== undefined &&
            !backBy(modeledReady, next)));
      readings.push({
        ...display,
        state: uncertain
          ? "unknown"
          : ready
            ? "ready-modeled"
            : "on-cooldown-modeled",
        pressMs: previous,
        readyMs: uncertain ? null : modeledReady,
        basis: uncertain
          ? next === undefined
            ? "recovery can vary; exact time unobserved"
            : `next observed press by ${next} ms`
          : resets.length && resets[resets.length - 1] > previous
            ? `observed reset at ${resets[resets.length - 1]} ms`
            : "observed spends and modeled recharge",
        returnWithinSlack,
        nextPressMs: next ?? null,
      });
    }
    return readings;
  };
}
