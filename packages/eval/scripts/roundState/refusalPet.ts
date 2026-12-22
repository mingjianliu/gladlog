// Offline evidence only. A command and an execution have distinct raw
// anchors, and neither supplies a restriction or a successful interrupt.
import {
  KEY_REPEAT_AFTER_SUCCESS_S,
  NOT_READY_REASONS,
} from "@gladlog/analysis/src/analysis/candidates/shared";
import { CD_INSTANT_SLACK_S } from "@gladlog/analysis/src/utils/cooldowns";
import {
  interruptCooldownSeconds,
  isPetCommandKickId,
  kickCastSpellId,
} from "@gladlog/analysis/src/utils/enemyInterrupts";
import {
  historyClock,
  openingHistory,
  uniqueOpeningRoster,
} from "@gladlog/analysis/src/utils/openingHistory";
import { PET_COMMAND_MS } from "@gladlog/analysis/src/utils/petCommands";
import { DISMISS_PET_SPELL_ID, PET_SUMMON_SPELL_IDS } from "@gladlog/analysis/src/utils/petPresence";
import { isResyncBatchAt } from "@gladlog/analysis/src/utils/resyncBatch";
import { parseLine } from "@gladlog/parser";
import { type AtomicArenaCombat, CombatUnitType, type ICombatUnit } from "@gladlog/parser-compat";

// DB2 12.1.7 Spell 108503 ends the permanent pet on the owner's cast.
const GRIMOIRE_OF_SACRIFICE = "108503";

type Success = {
  spell: string;
  source: string;
  target: string | null;
  ms: number;
  lineIndex: number;
};

// A matching target must be present on both raw success rows.
function targetsMatch(a: Success, b: Success) {
  return !!a.target && a.target === b.target &&
    Math.abs(a.ms - b.ms) <= PET_COMMAND_MS;
}

export function refusalPetContext(
  combat: AtomicArenaCombat,
  unit: ICombatUnit,
  spell: string,
  ms: number,
  index: number | undefined,
) {
  if (
    !isPetCommandKickId(spell) ||
    !unit.id.startsWith("Player-") ||
    unit.type !== CombatUnitType.Player ||
    index == null ||
    !combat.rawLines?.[index] ||
    !(combat.startTime < ms && ms <= combat.endTime)
  )
    return;
  const fail = parseLine(combat.rawLines[index]);
  if (
    !fail ||
    fail.eventName !== "SPELL_CAST_FAILED" ||
    fail.timestamp !== ms ||
    fail.params[0] !== unit.id ||
    fail.params[8] !== spell ||
    !NOT_READY_REASONS.has(fail.params.at(-1)!)
  )
    return;

  const petSpell = kickCastSpellId(spell);
  const seconds = interruptCooldownSeconds(petSpell);
  if (seconds == null || !Number.isFinite(seconds) || seconds <= CD_INSTANT_SLACK_S)
    return;
  const windowMs = Math.round((seconds - CD_INSTANT_SLACK_S) * 1000);
  const floor = ms - windowMs;
  const rawLines = combat.rawLines.slice(0, index);
  const scope = { ...combat, rawLines };
  const history = openingHistory(scope);
  const open = uniqueOpeningRoster(scope, unit, ms);
  if (
    !open ||
    Number(unit.spec) !== open.info.specId ||
    history.invalidAt !== undefined ||
    history.stamps.at(-1)! > ms ||
    historyClock(combat.startTime, rawLines)(ms) !== combat.startTime
  )
    return;

  const commands: Success[] = [];
  const executions: Success[] = [];
  const ambiguous: Success[] = [];
  const otherPets: Success[] = [];
  const changedOwners: Success[] = [];
  const deaths = new Set<string>();
  const ownerPetChanges: number[] = [];
  const auraEvents: ICombatUnit["auraEvents"] = [];
  for (let i = open.row; i < index; i++) {
    const text = rawLines[i];
    if (!text || (!text.includes(unit.id) && !text.includes("Pet-"))) continue;
    const cut = text.indexOf("  ");
    if (
      cut < 0 ||
      !/^(?:SPELL_AURA_APPLIED|SPELL_CAST_SUCCESS|SPELL_SUMMON|UNIT_DIED|UNIT_DESTROYED),/.test(
        text.slice(cut + 2),
      )
    )
      continue;
    const row = parseLine(text);
    if (!row || row.timestamp < combat.startTime || row.timestamp > ms)
      continue;
    const event = row.eventName;
    const [source, sourceName, sourceFlags, , target, targetName, targetFlags, , id, spellName, , auraType] = row.params;
    if (event === "SPELL_AURA_APPLIED") {
      if ((target === unit.id || target?.startsWith("Pet-")) &&
          (auraType === "BUFF" || auraType === "DEBUFF"))
        auraEvents.push({
          srcUnitId: source,
          srcUnitName: sourceName,
          srcUnitFlags: Number(sourceFlags),
          destUnitId: target,
          destUnitName: targetName,
          destUnitFlags: Number(targetFlags),
          spellId: id,
          spellName,
          auraType,
          timestamp: row.timestamp,
          logLine: { event, timestamp: row.timestamp, parameters: row.params, lineIndex: i },
        });
      continue;
    }
    if (event === "UNIT_DIED" || event === "UNIT_DESTROYED") {
      if (!row.unitDied?.unconscious && (target === unit.id || target?.startsWith("Pet-")))
        deaths.add(target);
      continue;
    }
    const anchor = {
      spell: id, source,
      target: target && target !== "nil" && target !== "0000000000000000" ? target : null,
      ms: row.timestamp, lineIndex: i,
    };
    if (event === "SPELL_SUMMON") {
      if (source === unit.id && target?.startsWith("Pet-"))
        ownerPetChanges.push(i);
      continue;
    }
    if (event !== "SPELL_CAST_SUCCESS") continue;
    if (source === unit.id) {
      if (PET_SUMMON_SPELL_IDS.has(id) || id === DISMISS_PET_SPELL_ID || id === GRIMOIRE_OF_SACRIFICE)
        ownerPetChanges.push(i);
      if (id === spell) commands.push(anchor);
    }
    if (!source?.startsWith("Pet-")) continue;
    // The parser exposes early advanced slots on short raws as well.
    // Bind the owner only on the complete advanced layout.
    const advanced = row.advanced;
    const rawOwner =
      advanced?.actorGuid === source && advanced.maxHp > 0 &&
      row.params[13] === String(advanced.hp) &&
      row.params[14] === String(advanced.maxHp) &&
      [advanced.x, advanced.y, advanced.mapId, advanced.facing].every(Number.isFinite)
        ? advanced.ownerGuid
        : undefined;
    if (rawOwner === unit.id) {
      if (id === petSpell) executions.push(anchor);
      otherPets.push(anchor);
    } else if (rawOwner && rawOwner.startsWith("Player-")) {
      changedOwners.push(anchor);
    } else if (id === petSpell) {
      ambiguous.push(anchor);
    }
  }

  const eligible = executions.filter((event) => event.ms > floor);
  if (
    eligible.length !== 1 ||
    ambiguous.some((event) => event.ms > floor)
  )
    return;
  const execution = eligible[0]!;
  const transitions = [
    ...ownerPetChanges,
    ...otherPets.filter((event) => event.source !== execution.source).map((event) => event.lineIndex),
    ...changedOwners.filter((event) => event.source === execution.source).map((event) => event.lineIndex),
  ];
  if (
    ms - execution.ms <= KEY_REPEAT_AFTER_SUCCESS_S * 1000 ||
    deaths.has(unit.id) ||
    deaths.has(execution.source) ||
    transitions.some((line) => line > execution.lineIndex)
  )
    return;

  const holders = [unit.id, execution.source].map((id) => ({ id, auraEvents }));
  const restated = (from: number, to: number) => holders.some((holder) =>
    isResyncBatchAt(holder, from) || isResyncBatchAt(holder, to) ||
    auraEvents.some((a) =>
      a.destUnitId === holder.id && a.timestamp > from && a.timestamp < to &&
      isResyncBatchAt(holder, a.timestamp)),
  );
  if (restated(execution.ms, ms)) return;

  // Offer the command as a separate reference only after both matching
  // windows have closed on the prefix. A future second command can no
  // longer displace a uniquely paired row.
  const nearby = commands.filter((command) => targetsMatch(execution, command));
  const one = nearby.length === 1 ? nearby[0] : undefined;
  const command = one &&
    ms - Math.max(one.ms, execution.ms) > PET_COMMAND_MS &&
    executions.filter((event) => targetsMatch(one, event)).length === 1 &&
    !ambiguous.some((event) => targetsMatch(one, event)) &&
    !transitions.some((line) =>
      line > Math.min(one.lineIndex, execution.lineIndex) &&
      line < Math.max(one.lineIndex, execution.lineIndex)) &&
    !restated(Math.min(one.ms, execution.ms), Math.max(one.ms, execution.ms))
    ? one
    : undefined;

  return {
    owner: unit.id,
    commandSpell: spell,
    rosterLineIndex: open.row - 1,
    windowMs,
    execution,
    ...(command && { command }),
  };
}
