import {
  type AtomicArenaCombat,
  CombatUnitReaction,
  CombatUnitType,
  type ICombatUnit,
} from "@gladlog/parser-compat";

import { ccAvoidanceReader } from "../analysis/candidateFindings";
import { getEnglishSpellName } from "../data/spellEffectData";
import { prepareAnalysedRound } from "../utils/arenaLeave";
import { enemySourceIds } from "../utils/cannotCastIntervals";
import { analyzeCcBreaks } from "../utils/ccBreaks";
import { analyzePlayerCCAndTrinket } from "../utils/ccTrinketAnalysis";
import {
  extractMajorCooldowns,
  hpAtPress,
  specToString,
} from "../utils/cooldowns";
import { recordProductionFailure } from "../utils/productionDiagnostics";
import type { RawStreams } from "../utils/rawStreams";
import {
  COMPUTED_COLUMNS,
  type ComputedTable,
  type FactCell,
  type FactSide,
  type FactTable,
  type FactUnit,
  LOG_COLUMNS,
  type LogTable,
  type RoundFacts,
} from "./types";

const emptyTables = <K extends string>(
  columns: Record<K, readonly string[]>,
): Record<K, FactTable> =>
  Object.fromEntries(
    Object.entries<readonly string[]>(columns).map(([name, cols]) => [
      name,
      { columns: cols, rows: [] },
    ]),
  ) as unknown as Record<K, FactTable>;

const toMs = (seconds: number) => Math.round(seconds * 1000);
const tenth = (n: number | null | undefined) =>
  typeof n === "number" && Number.isFinite(n) ? Math.round(n * 10) / 10 : null;
const whole = (n: number | null | undefined) =>
  typeof n === "number" && Number.isFinite(n) ? Math.round(Math.abs(n)) : 0;

/** Names the units and spells the tables point at. */
function dictionary(
  combat: AtomicArenaCombat,
  recorderId: string | null,
) {
  const all = Object.values(combat.units);
  const byId = new Map(all.map((u) => [u.id, u]));
  const index = new Map<string, number>();
  const units: FactUnit[] = [];
  const spells: Record<string, [string, string]> = {};

  const sideOf = (u: ICombatUnit): FactSide | null => {
    if (u.id === recorderId) return "me";
    if (u.reaction === CombatUnitReaction.Friendly) return "ally";
    return u.reaction === CombatUnitReaction.Hostile ? "enemy" : null;
  };
  const add = (id: string, name: string): number => {
    const known = index.get(id);
    if (known !== undefined) return known;
    const at = units.length;
    index.set(id, at);
    const u = byId.get(id);
    const row: FactUnit = {
      id,
      name: u?.name || name,
      player: Boolean(u?.info),
      side: null,
      owner: null,
    };
    units.push(row);
    if (u?.info) {
      row.side = sideOf(u);
      row.spec = specToString(u.spec);
      row.rating = u.info.personalRating ?? null;
      row.pvpTalents = (u.info.pvpTalents ?? [])
        .map(String)
        .filter((t) => Number(t) > 0);
      row.maxHp = 0;
      for (const a of u.advancedActions)
        if (a.advancedActorId === u.id && a.advancedActorMaxHp > row.maxHp)
          row.maxHp = a.advancedActorMaxHp;
      for (const t of row.pvpTalents) spell(t);
    } else if (u?.ownerId && byId.get(u.ownerId)?.info) {
      row.owner = add(u.ownerId, "");
      row.side = units[row.owner]!.side;
    }
    return at;
  };
  /** null for the log's empty unit (an area cast has no target). */
  const unit = (id: string | undefined, name = ""): number | null =>
    !id || /^0+$/.test(id) ? null : add(id, name);
  const spell = (id: string | undefined, logName?: string): string | null => {
    if (!id || id === "0") return null;
    const key = String(id);
    const row = spells[key];
    if (!row) {
      const en = getEnglishSpellName(key, logName) || logName || key;
      spells[key] = [en, logName || en];
    } else if (logName && row[1] === row[0]) row[1] = logName;
    return key;
  };
  for (const u of all) if (u.info) add(u.id, u.name);
  const playerNamed = (name: string | undefined): number | null => {
    if (!name) return null;
    const at = units.findIndex((u) => u.player && u.name === name);
    return at < 0 ? null : at;
  };
  return { units, spells, unit, spell, playerNamed };
}

type Dictionary = ReturnType<typeof dictionary>;

function readLog(
  combat: AtomicArenaCombat,
  rawStreams: RawStreams | undefined,
  { unit, spell }: Dictionary,
): Record<LogTable, FactTable> {
  const log = emptyTables(LOG_COLUMNS);
  const t0 = combat.startTime;
  const event = (
    kind: string,
    e: ICombatUnit["spellCastEvents"][number],
    extra: { spell?: string | null; aura?: string } = {},
  ) =>
    log.events.rows.push([
      e.timestamp - t0,
      kind,
      unit(e.srcUnitId, e.srcUnitName),
      unit(e.destUnitId, e.destUnitName),
      spell(e.spellId, e.spellName),
      extra.spell ?? null,
      extra.aura ?? null,
      e.logLine.lineIndex ?? null,
    ]);
  const named = (e: { logLine: { event: string } }) =>
    String(e.logLine.event).replace(/^SPELL_/, "").toLowerCase();

  for (const u of Object.values(combat.units)) {
    for (const e of u.spellCastEvents) event("cast_success", e);
    for (const e of u.castStartEvents ?? []) event("cast_start", e);
    // an aura row is kept on its holder, an action row on its source
    for (const e of u.auraEvents) {
      const kind = named(e);
      const by = e.logLine.parameters;
      event(kind, e, {
        aura: e.auraType,
        spell:
          kind === "aura_broken_spell"
            ? spell(String(by[11] ?? ""), String(by[12] ?? ""))
            : null,
      });
    }
    for (const e of u.actionOut) {
      const kind = named(e);
      if (/interrupt|dispel|stolen/.test(kind))
        event(kind, e, { spell: spell(e.extraSpellId, e.extraSpellName) });
    }
    // an ABSORB miss is the whole hit shielded: it is an `absorbs` row
    for (const e of u.missesOut ?? [])
      if (e.missType !== "ABSORB")
        event(`miss_${e.missType.toLowerCase()}`, e);
    // Hits and heals are read on the unit they landed on. The converter folds
    // a pet's `damageOut` / `healOut` into its owner's and adds shielded hits
    // to `damageOut`, so reading every unit's own would count those twice;
    // and a split hit (Blessing of Sacrifice) is on its receiver only.
    for (const e of u.damageIn)
      log.damage.rows.push([
        e.timestamp - t0,
        unit(e.srcUnitId, e.srcUnitName),
        unit(u.id),
        spell(e.spellId, e.spellName),
        whole(e.amount),
        // not `effectiveAmount`: the converter zeroes it on a pet
        Math.max(0, whole(e.amount) - whole(e.overkill)),
        whole(e.absorbed),
        e.logLine.event === "DAMAGE_SPLIT" ? 1 : 0,
      ]);
    const isPet =
      u.type === CombatUnitType.Pet || u.type === CombatUnitType.Guardian;
    for (const e of u.healIn)
      log.heals.rows.push([
        e.timestamp - t0,
        unit(e.srcUnitId, e.srcUnitName),
        unit(u.id),
        spell(e.spellId, e.spellName),
        whole(e.amount),
        // the converter zeroes it on a pet, which would read as all overheal
        isPet ? null : whole(e.effectiveAmount),
      ]);
    for (const e of u.absorbsIn)
      log.absorbs.rows.push([
        e.timestamp - t0,
        unit(e.attackerId),
        unit(u.id),
        spell(e.attackSpellId, e.attackSpellName),
        unit(e.srcUnitId, e.srcUnitName),
        spell(e.shieldSpellId ?? e.spellId, e.spellName),
        whole(e.absorbedAmount),
      ]);
    if (!u.info) continue;
    let second = -1;
    for (const a of u.advancedActions) {
      if (a.advancedActorId !== u.id || !a.advancedActorMaxHp) continue;
      const at = Math.floor((a.timestamp - t0) / 1000);
      const row: FactCell[] = [
        a.timestamp - t0,
        unit(u.id),
        a.advancedActorCurrentHp,
        a.advancedActorMaxHp,
        tenth(a.advancedActorPositionX),
        tenth(a.advancedActorPositionY),
      ];
      if (at === second) log.samples.rows[log.samples.rows.length - 1] = row;
      else log.samples.rows.push(row);
      second = at;
    }
  }
  for (const f of rawStreams?.available ? rawStreams.castFailed : [])
    log.castFailed.rows.push([
      toMs(f.tSeconds),
      unit(f.unitGuid),
      spell(String(f.spellId), f.spellName),
      f.reason,
    ]);
  for (const table of Object.values(log))
    table.rows.sort((a, b) => Number(a[0]) - Number(b[0]));
  return log;
}

function compute(
  combat: AtomicArenaCombat,
  rawStreams: RawStreams | undefined,
  { unit, spell, playerNamed }: Dictionary,
  errors: string[],
): Record<ComputedTable, FactTable> {
  const out = emptyTables(COMPUTED_COLUMNS);
  const attempt = (name: string, run: () => void) => {
    try {
      run();
    } catch (e) {
      recordProductionFailure("matchFacts.compute");
      errors.push(`${name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  const all = Object.values(combat.units);
  const players = all.filter((u) => u.info);
  const friends = players.filter(
    (u) => u.reaction === CombatUnitReaction.Friendly,
  );
  const enemies = players.filter(
    (u) => u.reaction === CombatUnitReaction.Hostile,
  );
  const petsOfTeam = (team: ICombatUnit[]) => {
    const ids = new Set(team.map((u) => u.id));
    return all.filter((u) => !u.info && u.ownerId && ids.has(u.ownerId));
  };
  const friendlyPets = petsOfTeam(friends);
  const enemyPets = petsOfTeam(enemies);
  const castFailed = rawStreams?.available ? rawStreams.castFailed : undefined;

  for (const u of players)
    for (const d of u.deathRecords)
      out.deaths.rows.push([d.timestamp - combat.startTime, unit(u.id)]);

  attempt("ccBreaks", () => {
    for (const e of analyzeCcBreaks(
      friends,
      enemies,
      combat,
      friendlyPets,
      enemyPets,
    ).events)
      out.ccBreaks.rows.push([
        toMs(e.atSeconds),
        spell(e.ccSpellId, e.ccSpellName),
        playerNamed(e.casterName),
        playerNamed(e.holderName),
        unit(e.breakerUnitId) ?? playerNamed(e.breakerName),
        spell(e.breakSpellId, e.breakSpellName),
        toMs(e.heldSeconds),
        e.remainingSeconds === null ? null : toMs(e.remainingSeconds),
        e.isRoot ? 1 : 0,
      ]);
  });

  const teams = [
    [friends, enemies, enemyPets],
    [enemies, friends, friendlyPets],
  ] as const;
  for (const [team, foes, foePets] of teams)
    for (const u of team) {
      attempt("ccReceived", () => {
        const s = analyzePlayerCCAndTrinket(
          u,
          foes,
          combat,
          foePets,
          castFailed,
        );
        const avoidance = ccAvoidanceReader(
          u,
          foes,
          foePets,
          enemySourceIds(foes, all),
          combat,
        );
        for (const c of s.ccInstances) {
          const a = avoidance(c);
          out.ccReceived.rows.push([
            toMs(c.atSeconds),
            toMs(c.durationSeconds),
            unit(u.id),
            spell(c.spellId, c.spellName),
            unit(c.sourceId, c.sourceName),
            c.drInfo?.level ?? null,
            c.drInfo?.category ?? null,
            c.trinketState,
            whole(c.damageTakenDuring),
            a.castStartS === null ? null : toMs(c.atSeconds - a.castStartS),
            a.ready().join("|") || null,
            a.couldReactWith.map((b) => b.name).join("|") || null,
            c.stillOnAtRoundEnd ? 1 : 0,
          ]);
        }
        for (const k of s.interruptInstances)
          out.kicks.rows.push([
            toMs(k.atSeconds),
            unit(u.id),
            unit(k.sourceId, k.sourceName),
            spell(k.kickSpellId, k.kickSpellName),
            spell(k.interruptedSpellId, k.interruptedSpellName),
            toMs(k.lockoutDurationSeconds),
          ]);
        for (const t of s.trinketUseTimes)
          out.trinketUses.rows.push([toMs(t), unit(u.id), s.trinketType]);
      });
      attempt("cooldowns", () => {
        for (const cd of extractMajorCooldowns(u, combat)) {
          const id = spell(cd.spellId, cd.spellName);
          for (const cast of cd.casts) {
            const copy = players.find((p) => p.name === cast.allyCopyOn);
            const ms = toMs(cast.timeSeconds);
            const hpOf = (p: ICombatUnit) =>
              tenth(
                hpAtPress(p, combat.startTime + ms, {
                  spellId: cast.pressedId ?? cd.spellId,
                  srcUnitId: u.id,
                  presser: u,
                }),
              );
            out.cooldownCasts.rows.push([
              ms,
              unit(u.id),
              id,
              cd.tag,
              toMs(cd.cooldownSeconds),
              hpOf(u),
              playerNamed(cast.targetName),
              tenth(cast.targetHpPct),
              copy ? unit(copy.id) : null,
              copy ? hpOf(copy) : null,
            ]);
          }
          for (const w of cd.readyWindows ?? cd.availableWindows)
            out.cooldownReady.rows.push([
              unit(u.id),
              id,
              cd.tag,
              toMs(w.fromSeconds),
              toMs(w.toSeconds),
            ]);
        }
      });
    }
  for (const [name, table] of Object.entries(out))
    if (name !== "cooldownReady")
      table.rows.sort((a, b) => Number(a[0]) - Number(b[0]));
  return out;
}

/**
 * Every fact kept of one round. Pure: the same round gives the same result,
 * so a file can always be rebuilt from the raw log and replaced whole.
 * `await ensureAnalysisData()` first, as before building a prompt.
 */
export function buildRoundFacts(
  roundId: string,
  logged: AtomicArenaCombat,
  loggedStreams: RawStreams | undefined,
  /** The player who recorded the log, null when the log does not say. */
  recorderId: string | null,
): RoundFacts {
  const { combat, rawStreams } = prepareAnalysedRound(logged, loggedStreams);
  const names = dictionary(logged, recorderId);
  const errors: string[] = [];
  const log = readLog(logged, loggedStreams, names);
  const computed = compute(combat, rawStreams, names, errors);
  const recorder = recorderId ? logged.units[recorderId] : undefined;
  return {
    roundId,
    startMs: logged.startTime,
    endMs: logged.endTime,
    analysedMs: combat.endTime - combat.startTime,
    bracket: logged.startInfo?.bracket ?? null,
    zoneId: logged.startInfo?.zoneId ?? null,
    me: recorder ? names.unit(recorder.id) : null,
    won:
      logged.winningTeamId == null || !recorder?.info
        ? null
        : String(recorder.info.teamId) === String(logged.winningTeamId),
    units: names.units,
    spells: names.spells,
    computed,
    log,
    errors,
  };
}

