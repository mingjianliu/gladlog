import { parseLine } from "@gladlog/parser";
import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitSpec,
  type ICombatUnit,
  type ISpellEvent,
  LogEvent,
} from "@gladlog/parser-compat";

import { conditionalCooldownsOf, type unitCooldownEntry, unitCooldownOf } from "../utils/cooldowns";
import { isResyncBatchAt, RESYNC_BATCH_SPAN_MS } from "../utils/resyncBatch";
import { roundLineText } from "../utils/roundLines";
import { getSpecTalentTreeSpellInfo } from "../utils/talents";
import { openingSide } from "./actionOpening";

// Flow State is Preservation, Time Skip is Augmentation, and Temporal Burst
// is Chronowarden. All three apply to their own caster. Also veto the older
// external Blessing of Autumn if it appears in the prefix.
export const excludedRecoveryTalents = ["385696", "404977", "431695", "412713"];

export const allowedRateCarriers = ["390148", "404977", "431698"];

export const RECHARGE_AURAS = new Set(["390148", "404977", "431698", "328622"]);

type Entry = NonNullable<ReturnType<typeof unitCooldownEntry>>;

export function unmodifiedDevastationLedger(
  entry: Pick<Entry, "spellId" | "charges" | "cooldownSeconds" | "earliestCooldownSeconds" |
    "chargeEffects" | "rateWindows" | "casts">,
  spell: string,
  timerMs: number,
  allowEarlierEmpty = false,
) {
  const valid = entry.spellId === spell && entry.charges === 1 &&
    entry.cooldownSeconds * 1000 === timerMs &&
    (entry.earliestCooldownSeconds ?? Infinity) >= entry.cooldownSeconds &&
    !entry.chargeEffects && !entry.rateWindows?.length &&
    entry.casts.length > 0 && entry.casts.every((c, i) => {
      if (c.reductions?.length || c.timedAtLatest || c.idleCreditSeconds) return false;
      if (allowEarlierEmpty && (c.freeRecastUntil != null || c.bonusChargeHeld || c.bonusChargeSpent)) return false;
      // A conclusively empty dispel earlier in the prefix does not change
      // when the independently matched latest spend began to recover.
      if (allowEarlierEmpty && i < entry.casts.length - 1 &&
          c.freeRecast && c.unreleased && c.cooldownSecondsOverride === 0) return true;
      return !c.freeRecast && !c.unreleased && c.cooldownSecondsOverride == null;
    });
  if (!valid) return false;
  // An empty success spends no new timer, but the button still had to
  // be ready. Test it as a return from the preceding paid cast.
  return entry.casts.every((cast, i) => {
    const previous = entry.casts[i - 1];
    return !previous || previous.freeRecast ||
      Math.round(cast.timeSeconds * 1000) - Math.round(previous.timeSeconds * 1000) >= timerMs;
  });
}

export function fixedDevastationSpend(
  combat: AtomicArenaCombat,
  unit: ICombatUnit,
  ms: number,
  spend: ISpellEvent | undefined,
  read: { pressMs: number | null; basis: string; variableRecovery?:boolean },
  cleanSince: number | null,
  compressedAt: (spendMs: number, atMs: number) => unknown,
  entry: Entry,
  spell: string,
  timerMs: number,
  options: { pvp: boolean; allowEarlierEmpty?: boolean },
) {
  if (
    unit.spec !== CombatUnitSpec.Evoker_Devastation ||
    unit.class !== CombatUnitClass.Evoker ||
    !Number.isFinite(ms) || ms > combat.endTime ||
    cleanSince !== combat.startTime ||
    (options.pvp && !unit.info?.pvpTalents?.includes(spell)) ||
    !spend ||
    read.pressMs !== spend.timestamp ||
    read.variableRecovery !== true ||
    spend.srcUnitId !== unit.id ||
    spend.spellId !== spell ||
    spend.logLine.event !== LogEvent.SPELL_CAST_SUCCESS ||
    spend.logLine.lineIndex == null ||
    spend.timestamp !== spend.logLine.timestamp ||
    spend.timestamp <= combat.startTime ||
    ms - spend.timestamp <= RESYNC_BATCH_SPAN_MS ||
    isResyncBatchAt(unit, spend.timestamp) ||
    compressedAt(spend.timestamp, ms)
  ) return;

  // Production supplies an already clipped ledger. Also clip here for
  // direct callers and require the latest visible spend to be this press.
  const queryMs = ms - combat.startTime;
  const spendMs = spend.timestamp - combat.startTime;
  const atMs = (cast: Entry["casts"][number]) => Math.round(cast.timeSeconds * 1000);
  const casts = entry.casts.filter((cast) => atMs(cast) < queryMs);
  const latest = casts.at(-1);
  if (!latest || atMs(latest) !== spendMs ||
      !unmodifiedDevastationLedger({ ...entry, casts }, spell, timerMs, options.allowEarlierEmpty)) return;

  const price = unitCooldownOf(unit, spell);
  if (!price?.talentsKnown || price.charges !== 1 || price.cooldownSeconds * 1000 !== timerMs) return;

  // A changed talent tree or another modeled rate invalidates this bound.
  const tree = getSpecTalentTreeSpellInfo(Number(unit.spec));
  if (!tree.size || excludedRecoveryTalents.some((id) => tree.has(id))) return;
  const modifiers = conditionalCooldownsOf(spell);
  if (!modifiers.length || modifiers.some((row) =>
    row.kind !== "rate" || !allowedRateCarriers.includes(row.carrier))) return;
  const own = openingSide(combat, unit, spend.timestamp);
  const raw = own && roundLineText(combat, own.row - 1);
  const info = raw && parseLine(raw)?.combatantInfo;
  if (!info || info.playerGuid !== unit.id || info.specId !== Number(unit.spec) ||
      (options.pvp && !info.pvpTalents.includes(Number(spell))) || !info.interestingAuras.length ||
      info.interestingAuras.some((a) => RECHARGE_AURAS.has(String(a.spellId)))) return;
  const side = own?.side;
  const players = Object.values(combat.units).filter((actor) => actor.id.startsWith("Player-"));
  if (side === undefined || players.length !== 6) return;
  const roster = players.flatMap((actor) => {
    const opening = openingSide(combat, actor, ms);
    return opening ? [{ ...opening, actor }] : [];
  });
  const allies = roster.filter((row) => row.side === side);
  const hostile = roster.filter((row) => row.side !== side);
  // Withhold the bound when an allied Paladin could supply an older
  // external effect the generated rate table does not price.
  if (
    allies.length !== 3 || hostile.length !== 3 ||
    allies.some(({ actor }) => !actor.class || !actor.spec || actor.spec === CombatUnitSpec.None ||
      actor.class === CombatUnitClass.Paladin ||
      [CombatUnitSpec.Paladin_Holy, CombatUnitSpec.Paladin_Protection, CombatUnitSpec.Paladin_Retribution].includes(actor.spec))
  ) return;
  const target = allies.find(({ actor }) => actor.id === spend.destUnitId)?.actor;
  if (!target) return;

  const inPrefix = (row: ISpellEvent) =>
    row.timestamp >= combat.startTime && row.timestamp <= ms;
  if (
    unit.auraEvents.some((row) => row.destUnitId === unit.id &&
      RECHARGE_AURAS.has(row.spellId) && inPrefix(row)) ||
    unit.spellCastEvents.some((row) => row.srcUnitId === unit.id &&
      row.spellId === "404977" && inPrefix(row))
  ) return;

  const rosterRefs = roster.map((row) => row.actor.id === unit.id
    ? "roster-relative-line:" + row.row
    : (row.side === side ? "teammate" : "opponent") + "-relative-line:" + row.row + ":" + row.actor.id);
  return { spend, target, rosterRefs, casts };
}
