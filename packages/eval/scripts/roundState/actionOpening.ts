import {
  racialTrinketLockoutMs,
  SHARED_CD_RACIAL_SPELL_IDS,
} from "@gladlog/analysis/src/data/racialAbilities";
import { buffFullDurationForCaster } from "@gladlog/analysis/src/utils/buffDuration";
import {
  AURA_BEFORE_CAST_ROW_MAX_MS,
  CAST_ROW_LAG_MAX_MS,
} from "@gladlog/analysis/src/utils/castRowLag";
import {
  canonicalSpellId,
  CD_INSTANT_SLACK_S,
  cooldownMayReturnEarlyFor,
  DIVINE_SHIELD_SPELL_ID,
  FORBEARANCE_AURA_ID,
  FORBEARANCE_CAST_AURA_PAIR_MS,
  FORBEARANCE_GATED_IDS,
  FORBEARANCE_SECONDS,
  forbearanceBlocks,
  HYPOTHERMIA_AURA_ID,
  HYPOTHERMIA_GATED_IDS,
  HYPOTHERMIA_SECONDS,
  isHealerSpec,
  isTalentProcRun,
  spendsSharedChargeOf,
  unitCooldownOf,
  unitHoldsScriptedTalent,
} from "@gladlog/analysis/src/utils/cooldowns";
import { logInstantOf } from "@gladlog/analysis/src/utils/logEra";
import {
  isProcOwnActivationAt,
  PROC_OWN_ACTIVATION_PAIR_MS,
} from "@gladlog/analysis/src/utils/procTriggeredCast";
import { MEDALLION_SPELL_ID } from "@gladlog/analysis/src/utils/pvpTrinketUses";
import { parseRawTimestamp } from "@gladlog/analysis/src/utils/rawStreams";
import { isResyncBatchAt } from "@gladlog/analysis/src/utils/resyncBatch";
import { survivalOfTheFittestOrigin } from "@gladlog/analysis/src/utils/survivalOfTheFittest";
import { getPlayerTalentRanks } from "@gladlog/analysis/src/utils/talents";
import { detectTrinketType } from "@gladlog/analysis/src/utils/trinketType";
import { parseLine } from "@gladlog/parser";
import {
  type AtomicArenaCombat,
  type ICombatUnit,
  type ISpellEvent,
  LogEvent,
} from "@gladlog/parser-compat";

import { prefixUnit } from "./actionUnitPrefix";

interface OpeningReading {
  state: "supported" | "restricted" | "unknown";
  code: string;
  reason: string;
  refs: string[];
}

// Match the existing six-second gap rule, but tolerate the measured
// millisecond batching jitter inside the opening roster exchange.
const HISTORY_GAP_MS = 6000;
export const OPENING_BATCH_SKEW_MS = 2;
export const ARENA_GATE =
  /^ARENA_MATCH_START,[^,]+,[^,]+,(?:2v2|3v3|Rated Solo Shuffle),/;

interface GateWitness {
  duplicateAt?: number;
  atMs: number;
  row: number;
}
interface OpeningHistory {
  gateRow: number;
  roster: Map<string, GateWitness>;
  stamps: number[];
  invalidAt?: number;
}

const histories = new WeakMap<AtomicArenaCombat, OpeningHistory>();
function openingHistory(combat: AtomicArenaCombat): OpeningHistory {
  const cached = histories.get(combat);
  if (cached) return cached;
  const start = combat.startTime;
  const history: OpeningHistory = {
    gateRow: -1,
    roster: new Map(),
    stamps: [],
  };
  histories.set(combat, history);
  let batch = false;
  let highWater = start;
  for (const [i, line] of (combat.rawLines ?? []).entries()) {
    const cut = line.indexOf("  ");
    if (cut < 0) continue;
    const at = parseRawTimestamp(line.slice(0, cut));
    if (at == null) continue;
    const row = line.slice(cut + 2);
    if (history.gateRow < 0) {
      if (
        at > start ||
        (at === start &&
          row.startsWith("ARENA_MATCH_START,") &&
          !ARENA_GATE.test(row))
      )
        break;
      if (at !== start || !ARENA_GATE.test(row)) continue;
      history.gateRow = i + 1;
      batch = true;
      history.stamps.push(at);
      continue;
    }
    if (
      row.startsWith("ARENA_MATCH_START,") ||
      row.startsWith("ARENA_MATCH_END,")
    ) {
      history.invalidAt = Math.max(start, at);
      break;
    }
    if (
      batch &&
      (at > start + OPENING_BATCH_SKEW_MS ||
        (!row.startsWith("COMBATANT_INFO,") &&
          !row.startsWith("SPELL_AURA_REMOVED,")))
    )
      batch = false;
    if (batch && row.startsWith("COMBATANT_INFO,") && at >= start) {
      const player = row.split(",", 2)[1];
      const existing = player && history.roster.get(player);
      if (existing) existing.duplicateAt = Math.min(at, existing.duplicateAt ?? at);
      else if (player)
        history.roster.set(player, { atMs: at, row: i + 1 });
    }
    if (
      at < highWater - OPENING_BATCH_SKEW_MS ||
      at - highWater >= HISTORY_GAP_MS
    ) {
      history.invalidAt = Math.max(at, highWater);
      break;
    }
    if (at > highWater) history.stamps.push(at);
    highWater = Math.max(highWater, at);
  }
  return history;
}

function latestContinuous(combat: AtomicArenaCombat, ms: number) {
  const history = openingHistory(combat);
  const latest = lastAt(history.stamps, ms);
  if (
    latest !== undefined &&
    ms - latest < HISTORY_GAP_MS &&
    (history.invalidAt === undefined || history.invalidAt > ms)
  )
    return latest;
}

export function continuousOpening(
  combat: AtomicArenaCombat,
  ms: number,
): boolean {
  return latestContinuous(combat, ms) !== undefined;
}

/** Read sides only from a roster row already present at the query. */
export function openingSide(
  combat: AtomicArenaCombat,
  u: ICombatUnit,
  ms: number,
) {
  const history = openingHistory(combat);
  const gate = history.roster.get(u.id);
  if (
    !gate ||
    gate.atMs >= ms ||
    (history.invalidAt !== undefined && history.invalidAt <= ms)
  )
    return;
  const side = combat.rawLines?.[gate.row - 1]?.split(",", 3)[2];
  if ((side === "0" || side === "1") && side === u.info?.teamId)
    return { side, row: gate.row, actor: u.id };
}

// The parser also returns an empty list for unreadable aura data.
// Accept an empty list only in the explicit raw slot after equipment.
export function openingRosterInfo(
  combat: AtomicArenaCombat, unit: ICombatUnit, ms: number,
) {
  const side = openingSide(combat, unit, ms);
  const raw = side && combat.rawLines?.[side.row - 1];
  const line = raw && parseLine(raw);
  if (!line || line.eventName !== "COMBATANT_INFO") return;
  const info = line.combatantInfo;
  if (!info || info.playerGuid !== unit.id) return;
  if (!info.interestingAuras.length) {
    const fields = line.params;
    const talents = fields.findIndex((field) => field.startsWith("["));
    if (
      talents < 0 || !fields[talents + 1]?.startsWith("(") ||
      !fields[talents + 2]?.startsWith("[") || fields[talents + 3] !== "[]"
    ) return;
  }
  return info;
}

/** New cast-time evidence needs one unambiguous row in the opening batch for this actor. */
export function uniqueOpeningRoster(combat: AtomicArenaCombat, u: ICombatUnit, ms: number) {
  const gate = openingHistory(combat).roster.get(u.id);
  if (!gate || (gate.duplicateAt !== undefined && gate.duplicateAt < ms)) return;
  const info = openingRosterInfo(combat, u, ms);
  return info && { row: gate.row, info };
}

function lastAt(stamps: readonly number[], ms: number): number | undefined {
  let lo = 0;
  let hi = stamps.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (stamps[mid] <= ms) lo = mid + 1;
    else hi = mid;
  }
  return stamps[lo - 1];
}

function ref(row: ISpellEvent): string {
  return row.logLine.lineIndex == null
    ? row.srcUnitId + "@" + row.timestamp + "/" + row.spellId
    : "L" + row.logLine.lineIndex;
}

// T134: a low-health proc can print both the button aura and its heals,
// without spending a charge. Require one complete run with a unique
// self-marker and onset heal. A real cast always vetoes this upstream.
function markerHealRefs(
  actor: ICombatUnit,
  id: string,
  on: ISpellEvent,
  off: ISpellEvent,
  start: number,
) {
  if (
    !isProcOwnActivationAt(actor, id, on.timestamp) ||
    actor.deathRecords?.some((row) => row.timestamp >= start)
  )
    return;
  const markers = actor.auraEvents.filter(
    (row) =>
      row.timestamp >= start &&
      Math.abs(row.timestamp - on.timestamp) <= PROC_OWN_ACTIVATION_PAIR_MS &&
      isProcOwnActivationAt(
        { id: actor.id, auraEvents: [row] },
        id,
        on.timestamp,
      ),
  );
  const marker = markers[0];
  if (
    markers.length !== 1 ||
    !marker ||
    marker.logLine.lineIndex == null ||
    isResyncBatchAt(actor, marker.timestamp)
  )
    return;
  const heals = actor.healOut.filter(
    (row) =>
      row.srcUnitId === actor.id &&
      row.spellId === id &&
      row.timestamp >= start,
  );
  const first = heals.find((row) => row.timestamp === on.timestamp);
  if (
    !first ||
    first.logLine.lineIndex == null ||
    heals.some(
      (row) =>
        row.destUnitId !== actor.id ||
        row.timestamp < on.timestamp ||
        row.timestamp > off.timestamp,
    )
  )
    return;
  return [ref(marker), ref(first), ref(on), ref(off)];
}

// T77: a complete Deeply Rooted Elements run does not spend Ascendance.
// Require the actual Riptide trigger as well as the shared ledger's proc
// duration check. A press-shaped, unmatched or ongoing run vetoes the lot.
function openingProcRefs(
  id: string,
  start: number,
  u: ICombatUnit,
  ms: number,
  rows: ICombatUnit["auraEvents"],
  past: ISpellEvent[],
) {
  if (rows.length % 2) return;
  const ascendance =
    id === "114052" &&
    String(u.spec) === "264" &&
    unitHoldsScriptedTalent(u, "378270");
  if (!ascendance && rows.length !== 2) return;
  const actor = prefixUnit(u, ms);
  const evidence: string[] = [];
  for (let i = 0; i < rows.length; i += 2) {
    const on = rows[i]!,
      off = rows[i + 1]!;
    if (
      on.spellId !== id ||
      off.spellId !== on.spellId ||
      on.destUnitId !== u.id ||
      off.destUnitId !== u.id ||
      on.logLine.event !== LogEvent.SPELL_AURA_APPLIED ||
      off.logLine.event !== LogEvent.SPELL_AURA_REMOVED ||
      on.timestamp >= off.timestamp ||
      ms - off.timestamp <= CD_INSTANT_SLACK_S * 1000 ||
      isResyncBatchAt(actor, on.timestamp) ||
      isResyncBatchAt(actor, off.timestamp) ||
      on.logLine.lineIndex == null ||
      off.logLine.lineIndex == null
    )
      return;
    if (!ascendance) {
      if (
        u.healOut.some((row) => row.timestamp === ms && row.spellId === id) ||
        u.deathRecords?.some((row) => row.timestamp === ms)
      )
        return;
      const refs = markerHealRefs(actor, id, on, off, start);
      return refs ? { refs, marked: true } : undefined;
    }
    if (!isTalentProcRun(actor, on.spellId, on.timestamp)) return;
    const trigger = past.find(
      (row) =>
        row.spellId === "61295" &&
        Math.abs(row.timestamp - on.timestamp) <= CAST_ROW_LAG_MAX_MS,
    );
    if (!trigger || trigger.logLine.lineIndex == null) return;
    evidence.push(ref(trigger), ref(on), ref(off));
  }
  return { refs: evidence, marked: false };
}

// A second application on another recipient could hide a direct press.
// A pet copy can lag the hunter's aura. Verify the owner at that instant
// from the adjacent pet heal rather than relying on later roster data.
function smokePetRefs(
  combat: AtomicArenaCombat,
  actor: ICombatUnit,
  ms: number,
  trigger: ISpellEvent,
  off: ISpellEvent,
) {
  const refs: string[] = [];
  for (const unit of Object.values(combat.units)) {
    if (unit.id === actor.id) continue;
    const copies = unit.auraEvents.filter((row) =>
      row.spellId === "264735" && row.timestamp >= combat.startTime &&
      row.timestamp <= ms && (row.srcUnitId === actor.id || !row.srcUnitId?.startsWith("Player-")));
    if (!copies.length) continue;
    const [on, end] = copies;
    if (
      refs.length || copies.length !== 2 || !on || !end ||
      !unit.id.startsWith("Pet-") || unit.ownerId !== actor.id ||
      on.logLine.event !== LogEvent.SPELL_AURA_APPLIED ||
      end.logLine.event !== LogEvent.SPELL_AURA_REMOVED ||
      on.timestamp < trigger.timestamp ||
      on.timestamp - trigger.timestamp > AURA_BEFORE_CAST_ROW_MAX_MS ||
      Math.abs(end.timestamp - off.timestamp) > 1 ||
      copies.some((e) => e.destUnitId !== unit.id || e.srcUnitId !== actor.id ||
        e.logLine.timestamp !== e.timestamp || e.auraType !== "BUFF" ||
        e.logLine.lineIndex == null || isResyncBatchAt(unit, e.timestamp))
    ) return;
    const index = on.logLine.lineIndex! - 1;
    if (index <= trigger.logLine.lineIndex! || end.logLine.lineIndex! <= index + 1) return;
    const raw = combat.rawLines?.[index];
    const heal = raw && parseLine(raw);
    if (!heal || heal.timestamp !== on.timestamp || heal.eventName !== "SPELL_HEAL" ||
        heal.spell?.spellId !== 128594 || heal.base?.srcGuid !== actor.id ||
        heal.base?.destGuid !== unit.id || heal.advanced?.actorGuid !== unit.id ||
        heal.advanced.ownerGuid !== actor.id || !(heal.heal && heal.heal.amount > 0)) return;
    refs.push("L" + index, ref(on), ref(end));
  }
  return refs;
}

// Smoke Screen can produce Survival of the Fittest without a direct
// press. Require the complete self effect, not its duration alone.
function smokeScreenRefs(
  combat: AtomicArenaCombat,
  u: ICombatUnit,
  ms: number,
  effects: ICombatUnit["auraEvents"],
  past: ISpellEvent[],
) {
  const [on, off] = effects;
  if (
    effects.length !== 2 || !on || !off ||
    on.spellId !== "264735" || off.spellId !== on.spellId ||
    on.destUnitId !== u.id || off.destUnitId !== u.id ||
    on.auraType !== "BUFF" || off.auraType !== "BUFF" ||
    on.logLine.event !== LogEvent.SPELL_AURA_APPLIED ||
    off.logLine.event !== LogEvent.SPELL_AURA_REMOVED ||
    Math.abs(off.timestamp - on.timestamp - 3000) > CAST_ROW_LAG_MAX_MS ||
    ms - off.timestamp <= CD_INSTANT_SLACK_S * 1000 ||
    !unitHoldsScriptedTalent(u, "430709")
  ) return;
  const info = openingRosterInfo(combat, u, ms);
  if (
    !info || info.specId !== Number(u.spec) ||
    info.interestingAuras.some((a) => a.spellId === 264735) ||
    u.auraEvents.some((e) => e.destUnitId === u.id && e.spellId === on.spellId &&
      e.srcUnitId !== u.id && e.timestamp >= combat.startTime && e.timestamp <= ms)
  ) return;
  const talents = info.talents.flatMap(([id1, id2, count]) =>
    count > 0 ? [{ id1, id2, count }] : []);
  if (!getPlayerTalentRanks(info.specId, talents)?.get("430709")) return;
  const actor = prefixUnit(u, ms);
  if (survivalOfTheFittestOrigin(actor, on.timestamp) !== "smoke-screen") return;
  const triggers = past.filter((e) => e.spellId === "109304" &&
    Math.abs(e.timestamp - on.timestamp) <= AURA_BEFORE_CAST_ROW_MAX_MS);
  const heals = actor.healOut.filter((e) =>
    e.spellId === "109304" && e.logLine.event === LogEvent.SPELL_HEAL &&
    e.srcUnitId === u.id && e.destUnitId === u.id && e.amount > 0 &&
    Math.abs(e.timestamp - on.timestamp) <= AURA_BEFORE_CAST_ROW_MAX_MS);
  const trigger = triggers[0], heal = heals[0];
  if (triggers.length !== 1 || heals.length !== 1 || !trigger || !heal) return;
  const rows = [on, heal, trigger, off];
  if (rows.some((e) => e.logLine.lineIndex == null ||
      e.timestamp !== e.logLine.timestamp || e.timestamp < combat.startTime ||
      e.timestamp >= ms || isResyncBatchAt(actor, e.timestamp))) return;
  const refs = rows.map(ref);
  if (new Set(refs).size !== rows.length) return;
  const pet = smokePetRefs(combat, u, ms, trigger, off);
  if (!pet) return;
  return { refs: [...refs, ...pet, "talent:430709"], marked: true };
}

export function buildOpeningProbe(combat: AtomicArenaCombat, u: ICombatUnit) {
  const history = openingHistory(combat);
  const gate = history.roster.get(u.id);
  const epoch = logInstantOf(combat, combat.startTime);
  const units = Object.values(combat.units);
  const equip = detectTrinketType({ ...u, spellCastEvents: [] });
  const castRows = u.spellCastEvents.filter(
    (row) =>
      row.srcUnitId === u.id &&
      row.logLine.event === LogEvent.SPELL_CAST_SUCCESS,
  );
  const forbearanceCasts = units.flatMap((source) =>
    source.spellCastEvents.filter(
      (row) =>
        row.srcUnitId === source.id &&
        row.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        FORBEARANCE_GATED_IDS.has(row.spellId ?? ""),
    ),
  );
  const ownAuras = u.auraEvents.filter((row) => row.srcUnitId === u.id);

  return (
    id: string,
    ms: number,
    target: string,
    trinket: boolean,
    timerMs: number,
  ): OpeningReading | undefined => {
    if (
      !Number.isFinite(ms) ||
      !Number.isFinite(timerMs) ||
      timerMs <= 0 ||
      ms <= combat.startTime
    )
      return;
    const seen = (row: ISpellEvent) =>
      row.timestamp >= combat.startTime && row.timestamp <= ms;
    const refs = [u.id + "@" + ms + "/" + id];
    function reading(
      state: OpeningReading["state"],
      code: string,
      reason: string,
      witness?: ISpellEvent,
    ): OpeningReading {
      return {
        state,
        code,
        reason,
        refs: witness ? [...refs, ref(witness)] : [...refs],
      };
    }

    const forb = forbearanceBlocks(u, id);
    const hypo = HYPOTHERMIA_GATED_IDS.has(id);
    if (forb || hypo) {
      const who =
        hypo || id === DIVINE_SHIELD_SPELL_ID ? u : combat.units[target];
      if (!who) return;
      const auraId = hypo ? HYPOTHERMIA_AURA_ID : FORBEARANCE_AURA_ID;
      const rows = who.auraEvents.filter(
        (r) => r.spellId === auraId && r.destUnitId === who.id && seen(r),
      );
      let application: ISpellEvent | undefined;
      let removal: ISpellEvent | undefined;
      for (const row of rows) {
        const event = row.logLine.event;
        if (
          event === LogEvent.SPELL_AURA_APPLIED ||
          event === LogEvent.SPELL_AURA_REFRESH
        ) {
          if (
            !application ||
            event === LogEvent.SPELL_AURA_REFRESH ||
            (removal && removal.timestamp <= row.timestamp)
          )
            application = row;
        } else if (event === LogEvent.SPELL_AURA_REMOVED) removal = row;
      }
      if (removal?.timestamp === ms) return;
      const active =
        application && (!removal || application.timestamp > removal.timestamp)
          ? application
          : undefined;
      if (active) {
        // The evaluated press may already have written its own lockout
        // debuff, before its success row arrives. Leave this batch unresolved
        // without looking ahead for the corresponding press.
        if (
          active.srcUnitId === u.id &&
          ms - active.timestamp <= AURA_BEFORE_CAST_ROW_MAX_MS
        )
          return;
        const duration =
          buffFullDurationForCaster(
            auraId,
            combat.units[active.srcUnitId ?? ""],
            active.timestamp,
          ) ?? (hypo ? HYPOTHERMIA_SECONDS : FORBEARANCE_SECONDS);
        if (ms - active.timestamp < duration * 1000) {
          return reading(
            "restricted",
            hypo ? "hypothermia-active" : "forbearance-active",
            "A matching lockout aura is active on this target",
            active,
          );
        }
      }
      if (forb) {
        const unpaired = forbearanceCasts.filter(
          (row) =>
            seen(row) &&
            (row.spellId === DIVINE_SHIELD_SPELL_ID
              ? row.srcUnitId
              : row.destUnitId) === who.id &&
            !rows.some(
              (aura) =>
                aura.logLine.event !== LogEvent.SPELL_AURA_REMOVED &&
                aura.srcUnitId === row.srcUnitId &&
                Math.abs(aura.timestamp - row.timestamp) <=
                  FORBEARANCE_CAST_AURA_PAIR_MS,
            ),
        );
        const last = unpaired.at(-1);
        if (last) {
          if (
            last.srcUnitId === u.id &&
            ms - last.timestamp <= AURA_BEFORE_CAST_ROW_MAX_MS
          )
            return;
          const duration =
            buffFullDurationForCaster(
              auraId,
              combat.units[last.srcUnitId ?? ""],
              last.timestamp,
            ) ?? FORBEARANCE_SECONDS;
          if (ms - last.timestamp < duration * 1000) {
            return reading(
              "restricted",
              "forbearance-press",
              "A successful target-matched cast starts the modeled Forbearance interval",
              last,
            );
          }
        }
      }
      if (removal) refs.push(ref(removal));
    }

    // Confirm the actor's loadout is from the witnessed opening batch and
    // never use a roster record or gap endpoint that follows the query.
    const latest = latestContinuous(combat, ms);
    if (!gate || gate.atMs > ms || latest === undefined) return;
    refs.push(
      "arena-relative-line:" + history.gateRow,
      "roster-relative-line:" + gate.row,
      "roster-ms:" + gate.atMs,
      "prefix-ms:" + latest,
    );
    const canon = canonicalSpellId(id, epoch);
    const past = castRows.filter(seen);
    if (trinket) {
      if (
        id !== MEDALLION_SPELL_ID ||
        equip !== "Gladiator" ||
        past.some((row) => row.spellId === id) ||
        ownAuras.some((row) => seen(row) && row.spellId === id)
      )
        return;
      const lock = past.find(
        (row) =>
          SHARED_CD_RACIAL_SPELL_IDS.has(row.spellId ?? "") &&
          ms <
            row.timestamp +
              racialTrinketLockoutMs(row.spellId!, isHealerSpec(u.spec)),
      );
      if (lock)
        return reading(
          "restricted",
          "opening-racial-lock",
          "A recorded racial shares the trinket lockout and it has not elapsed",
          lock,
        );
      return reading(
        "supported",
        "opening-roster-trinket",
        "Equipped trinket at the witnessed arena reset, without a recorded spend or an active racial lock in the continuous prefix",
      );
    }
    if (SHARED_CD_RACIAL_SPELL_IDS.has(id)) return;
    // A same-button observation belongs to the normal active cooldown
    // ledger, which also handles charges and resets.
    if (past.some((row) => canonicalSpellId(row.spellId, epoch) === canon))
      return;
    const effects = ownAuras.filter(
      (row) => seen(row) && canonicalSpellId(row.spellId, epoch) === canon,
    );
    let marked = false;
    if (effects.length) {
      const evidence = id === "264735"
        ? smokeScreenRefs(combat, u, ms, effects, past)
        : openingProcRefs(id, combat.startTime, u, ms, effects, past);
      if (!evidence) return;
      refs.push(...evidence.refs);
      marked = evidence.marked;
    }
    const shared = past
      .filter((row) => spendsSharedChargeOf(row, id, String(u.spec)))
      .at(-1);
    if (shared) {
      const priorId = shared.spellId;
      if (!priorId) return;
      const own = unitCooldownOf(u, id);
      const spent = unitCooldownOf(u, priorId);
      if (
        !own ||
        !spent ||
        own.charges !== 1 ||
        spent.charges !== 1 ||
        Math.ceil(own.cooldownSeconds * 1000) !== timerMs ||
        Math.ceil(spent.cooldownSeconds * 1000) !== timerMs
      )
        return;
      const elapsed = ms - shared.timestamp;
      if (elapsed < timerMs) {
        if (
          cooldownMayReturnEarlyFor(u, id) ||
          cooldownMayReturnEarlyFor(u, priorId) ||
          elapsed <= AURA_BEFORE_CAST_ROW_MAX_MS ||
          elapsed >= timerMs - CD_INSTANT_SLACK_S * 1000
        )
          return;
        return reading(
          "restricted",
          "opening-shared-fixed",
          "An observed fixed single-charge shared spend has not reached its modeled recharge",
          shared,
        );
      }
      return reading(
        "supported",
        "opening-shared-elapsed",
        "A full witnessed timer elapsed after the observed shared-pool spend in the continuous prefix",
        shared,
      );
    }
    if (marked && id === "264735")
      return reading(
        "supported",
        "opening-smoke-screen",
        "A completed Smoke Screen from Exhilaration accounts for the self aura. No direct Survival of the Fittest spend in the continuous prefix",
      );
    if (marked)
      return reading(
        "supported",
        "opening-marker-proc",
        "The only observed effects match one complete marker-triggered self-heal without a button spend in the continuous prefix",
      );
    return reading(
      "supported",
      "opening-roster",
      "The actor's loadout and arena reset were observed, with no recorded spend or active shared lockout in the continuous prefix",
    );
  };
}
