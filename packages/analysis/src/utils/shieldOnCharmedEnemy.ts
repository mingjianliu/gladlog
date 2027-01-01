import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import { abilityProfile } from "../data/abilityProfile";
import { castsNominatingAuraByName } from "../data/castEffectAuras";
import {
  OWN_SHIELD_RULING_FAMILY_IDS,
  ownShieldPressCastIds,
  riderStandsForUnloggedPress,
} from "../data/ownShieldLinks";
import { allyTargetKind } from "../data/spellAllyTargetKind";
import { getEnglishSpellName, spellEffectData } from "../data/spellEffectData";
import { auraEndFromLog, type IAuraEndFromLog } from "./auraEndCause";
import { dropAuraRebroadcasts } from "./auraRebroadcast";
import { AURA_BEFORE_CAST_ROW_MAX_MS } from "./castRowLag";
import { charmHolderAt } from "./charmedPlayer";
import {
  ALLY_SHIELD_PRESS_PAIR_MS,
  allyShieldCarrierSpansMs,
  isStolenAuraAcquisition,
  NO_TARGET_GUID,
} from "./enemyDefensives";
import { isResyncBatchAt } from "./hiddenPress";
import { isDeferralAbsorb } from "./incomingPressure";

/**
 * An absorb shield of one team on an enemy the same team holds in Mind
 * Control (user ruling 2026-12-31). The log flags a charmed player as a unit
 * of the charmer's side, so that team's helpful spells reach them — a group
 * shield without anybody aiming it there — and the shield then eats the
 * team's own hits. A fact, never a judgement: the `[SHIELD ON ENEMY]` line
 * and its gate read it.
 */

const recoveryS = (spellId: string): number => {
  const d = spellEffectData[spellId];
  return d?.cooldownSeconds ?? d?.charges?.chargeCooldownSeconds ?? 0;
};

/**
 * The casts with a cooldown this shield can be the press of (none: it is no
 * press's shield), each with how long after it the
 * shield can still go up: the verified links (`ownShieldPressCastIds`), or —
 * only for a shield they tie to no cast with a cooldown — the class cast DB2
 * names after it. That one's effect may travel for as long as the cast lasts
 * (Temporal Anomaly's orb, 4 s: each ally is shielded as it passes them).
 */
function pressCastsOf(spellId: string): {
  casts: ReadonlyMap<string, number>;
  /** the link is DB2's word alone: no line without its cast row */
  nominated: boolean;
} {
  const verified = [...ownShieldPressCastIds(spellId)];
  if (verified.some((id) => recoveryS(id) > 0))
    return {
      casts: new Map(verified.map((id) => [id, ALLY_SHIELD_PRESS_PAIR_MS])),
      nominated: false,
    };
  return {
    casts: new Map(
      castsNominatingAuraByName(spellId)
        .filter((id) => recoveryS(id) > 0)
        .map((id) => [
          id,
          Math.max(
            ALLY_SHIELD_PRESS_PAIR_MS,
            (spellEffectData[id]?.durationSeconds ?? 0) * 1000,
          ),
        ]),
    ),
    nominated: true,
  };
}

/**
 * Is this aura the shield of a shield spell, not an absorb some other spell
 * leaves behind (a heal's rider or proc: ruling 3 of 2026-12-31 keeps those
 * off the line)? From the game data alone, no list of names:
 *  - DB2 gives it an absorb effect, no heal (Reversion, Tranquility), and it
 *    does not merely delay the damage (Time Dilation);
 *  - it is not carried by another spell's press (`ownShieldLinksGenerated`:
 *    Lesser Bulwark with Holy Shock, Prayer of Mending's Power Word: Shield,
 *    Chi Cocoon with Enveloping Mist);
 *  - the spell, or the cast it is the effect of (Holy Bulwark 432607 of
 *    432459, Temporal Anomaly 373862 of 373861), has a cooldown of its own in
 *    DB2. Veneration, Divine Aegis and the other procs have none, nor have
 *    the absorbs that sit on the attacker (Greater Judgment 414019).
 */
export function isShieldSpellAura(spellId: string): boolean {
  const p = abilityProfile(spellId);
  return (
    p.absorbs &&
    !p.healsOthers &&
    !isDeferralAbsorb({ spellId }) &&
    !riderStandsForUnloggedPress(spellId) &&
    pressCastsOf(spellId).casts.size > 0
  );
}

/** How the shield got there:
 *  - `aimed` — the press named this enemy;
 *  - `untargeted` — the press named nobody;
 *  - `other` — a group shield whose press named another unit (`target`: a
 *    player of our team, when it is one). Temporal Barrier 1291636 shields its
 *    target and up to four allies near it;
 *  - `none` — the log has no press of it. */
type ShieldPress =
  | { kind: "aimed" | "untargeted" | "none" }
  | { kind: "other"; target?: ICombatUnit };

export interface IShieldOnCharmedEnemy {
  enemy: ICombatUnit;
  caster: ICombatUnit;
  spellId: string;
  spellName: string;
  /** the aura's APPLIED, or the REFRESH a press while it was up made */
  atMs: number;
  /** the Mind Control, and what the log shows of it: held at the press, or
   * only when the shield went up (always so for one nobody pressed) */
  charm: { casterId: string; spellName: string; at: "press" | "landing" };
  press: ShieldPress;
  /** DB2: the spell reaches allies around it, not one chosen ally */
  group: boolean;
  /** what the same press put on the caster's own team, its target aside */
  alsoOnCaster: boolean;
  alsoOnTeammates: number;
  /** `none`: the caster's own shield whose end this one came with */
  cameFrom?: string;
  /** damage of the caster's team it ate, to its end or the round's */
  absorbedOwnTeam: number;
  /** its REMOVED or the press that replaced it, when the log has one inside
   * the round */
  end?: { ms: number; usedUp: boolean; takenBy?: IAuraEndFromLog["takenBy"] };
}

/**
 * How far before a shield nobody pressed the shield it came from may end.
 * Unfolding Vision (1272363): a Power Word: Shield or Void Shield that runs
 * out with absorption left jumps to a nearby injured ally, once per shield —
 * the copy (1300008 / 1300009) goes up 7 and 13 ms after that REMOVED. 229
 * logs: 753 of 772 copies have a shield of their own name ending with
 * absorption left inside it.
 */
export const SHIELD_JUMP_PAIR_MS = 100;

type AuraRow = ICombatUnit["auraEvents"][number];
type CastRow = ICombatUnit["spellCastEvents"][number];

/** One shield: a press's, from its APPLIED — or the REFRESH a press made —
 * to its REMOVED, the next press, or the next APPLIED (no end logged). */
interface IShieldRun {
  start: AuraRow;
  /** the press that put it up */
  cast?: CastRow;
  /** the previous one's last ms is this one's first: what was absorbed in
   * it is the previous one's (`auraEndFromLog`'s `repressedAtMs`) */
  takesOver: boolean;
  /** the last ms that is this one's */
  toMs: number;
  end?: "removed" | "repressed";
}

/**
 * The shields of one spell of one caster on one unit, each with its press.
 * A press puts up one: the APPLIED or REFRESH nearest to it, of those at most
 * its `reachMs` after its cast row or `AURA_BEFORE_CAST_ROW_MAX_MS` before
 * it. Whether a REFRESH, or a REMOVED + APPLIED in one ms, is a new shield
 * and whose press a shield is are that one reading; a row no press made goes
 * on with the shield that is up.
 */
function shieldRuns(
  rows: readonly AuraRow[],
  presses: readonly CastRow[],
  reachMs: (c: CastRow) => number,
  roundEndMs: number,
): IShieldRun[] {
  const ups = rows.filter(
    (a) =>
      a.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
      a.logLine.event === LogEvent.SPELL_AURA_REFRESH,
  );
  const castOf = new Map<AuraRow, CastRow>();
  for (const c of presses) {
    const lag = (a: AuraRow) => a.timestamp - c.timestamp;
    const [made] = ups
      .filter(
        (a) => lag(a) >= -AURA_BEFORE_CAST_ROW_MAX_MS && lag(a) <= reachMs(c),
      )
      .sort((a, b) => Math.abs(lag(a)) - Math.abs(lag(b)));
    if (made) castOf.set(made, c);
  }
  const runs: IShieldRun[] = [];
  let open: IShieldRun | undefined;
  for (const a of dropAuraRebroadcasts(rows, (_removed, applied) =>
    castOf.has(applied),
  )) {
    const { event } = a.logLine;
    if (event === LogEvent.SPELL_AURA_REMOVED) {
      if (open) Object.assign(open, { toMs: a.timestamp, end: "removed" });
      open = undefined;
      continue;
    }
    const refresh = event === LogEvent.SPELL_AURA_REFRESH;
    if (!refresh && event !== LogEvent.SPELL_AURA_APPLIED) continue;
    const cast = castOf.get(a);
    if (open && refresh && !cast) continue;
    if (open) open.toMs = a.timestamp;
    if (open && refresh) open.end = "repressed";
    open = {
      start: a,
      ...(cast ? { cast } : {}),
      takesOver: runs.at(-1)?.toMs === a.timestamp,
      toMs: roundEndMs,
    };
    runs.push(open);
  }
  return runs;
}

export function shieldsOnCharmedEnemies(
  friends: readonly ICombatUnit[],
  enemies: readonly ICombatUnit[],
  roundEndMs: number,
  /** for the summons whose hits are their owner's */
  allUnits: readonly ICombatUnit[] = friends,
): IShieldOnCharmedEnemy[] {
  const team = new Set(friends.map((f) => f.id));
  for (const u of allUnits) if (team.has(u.ownerId)) team.add(u.id);
  const out: IShieldOnCharmedEnemy[] = [];
  for (const enemy of enemies)
    for (const caster of friends) {
      const cast = (enemy.auraEvents ?? []).filter(
        (a) =>
          a.destUnitId === enemy.id &&
          a.srcUnitId === caster.id &&
          a.timestamp <= roundEndMs,
      );
      for (const spellId of new Set(cast.map((a) => a.spellId ?? "")))
        if (spellId && isShieldSpellAura(spellId))
          out.push(
            ...shieldsOf(
              enemy,
              caster,
              spellId,
              cast.filter((a) => a.spellId === spellId),
              { friends, team, roundEndMs },
            ),
          );
    }
  return out.sort((x, y) => x.atMs - y.atMs);
}

function shieldsOf(
  enemy: ICombatUnit,
  caster: ICombatUnit,
  spellId: string,
  rows: readonly AuraRow[],
  o: {
    friends: readonly ICombatUnit[];
    team: ReadonlySet<string>;
    roundEndMs: number;
  },
): IShieldOnCharmedEnemy[] {
  const { casts, nominated } = pressCastsOf(spellId);
  const group = [spellId, ...casts.keys()].some(
    (id) => allyTargetKind(id) === "area",
  );
  const presses = (caster.spellCastEvents ?? []).filter(
    (c) =>
      c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
      casts.has(c.spellId ?? "") &&
      // one aimed at somebody else reaches this enemy only in a group shield
      (group || namesNobody(c) || c.destUnitId === enemy.id),
  );
  const reachMs = (c: CastRow) => casts.get(c.spellId!)!;
  return shieldRuns(rows, presses, reachMs, o.roundEndMs).flatMap(
    (run): IShieldOnCharmedEnemy[] => {
      const { start, cast } = run;
      const atMs = start.timestamp;
      // the log's word that this application holds an absorb
      if (!(start.amount! > 0)) return [];
      // Holy Bulwark's shield goes up again and again under the buff its press
      // put on them
      const carrier = allyShieldCarrierSpansMs(enemy, caster, spellId).find(
        (s) => s.fromMs <= atMs && atMs <= s.toMs,
      );
      const press = pressOf(enemy, cast, !!carrier, o.friends);
      const held = charmHolderAt(
        enemy,
        start,
        cast ??
          (carrier && {
            timestamp: carrier.pressMs,
            logLine: { lineIndex: carrier.pressLine },
          }),
      );
      if (!held || !o.team.has(held.charm.srcUnitId)) return [];
      // one aimed at them is a press on them while they were ours, or it is
      // not known what it was
      if (press.kind === "aimed" && held.at !== "press") return [];
      if (isStolenAuraAcquisition(enemy, spellId, atMs)) return [];
      if (press.kind === "none") {
        // DB2 alone says whose effect it is; first seen as a REFRESH, or listed
        // again: not put up now
        if (nominated || start.logLine.event === LogEvent.SPELL_AURA_REFRESH)
          return [];
        if (isResyncBatchAt(enemy, atMs)) return [];
      }
      const reached =
        !cast || (!group && press.kind !== "untargeted")
          ? []
          : o.friends.filter(
              (f) =>
                f !== (press.kind === "other" ? press.target : undefined) &&
                (f.auraEvents ?? []).some(
                  (x) =>
                    x.destUnitId === f.id &&
                    x.srcUnitId === caster.id &&
                    x.spellId === spellId &&
                    (x.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
                      x.logLine.event === LogEvent.SPELL_AURA_REFRESH) &&
                    x.timestamp >=
                      cast.timestamp - AURA_BEFORE_CAST_ROW_MAX_MS &&
                    x.timestamp <= cast.timestamp + reachMs(cast),
                ),
            );
      const read =
        run.end === "removed" &&
        auraEndFromLog(
          enemy,
          spellId,
          {
            fromMs: atMs,
            removedMs: run.toMs,
            ...(run.takesOver ? { repressedAtMs: atMs } : {}),
          },
          caster.id,
        );
      const cameFrom =
        press.kind === "none"
          ? jumpedFrom(o.friends, caster, spellId, atMs)
          : null;
      return [
        {
          enemy,
          caster,
          spellId,
          spellName: getEnglishSpellName(spellId, start.spellName ?? ""),
          atMs,
          charm: {
            casterId: held.charm.srcUnitId,
            spellName: getEnglishSpellName(
              held.charm.spellId!,
              held.charm.spellName ?? "",
            ),
            at: held.at,
          },
          press,
          group,
          alsoOnCaster: reached.includes(caster),
          alsoOnTeammates: reached.filter((f) => f !== caster).length,
          ...(cameFrom ? { cameFrom } : {}),
          absorbedOwnTeam: (enemy.absorbsIn ?? [])
            .filter(
              (x) =>
                x.spellId === spellId &&
                x.srcUnitId === caster.id &&
                (run.takesOver ? x.timestamp > atMs : x.timestamp >= atMs) &&
                x.timestamp <= run.toMs &&
                o.team.has(x.attackerId ?? ""),
            )
            .reduce((sum, x) => sum + x.absorbedAmount, 0),
          ...(run.end
            ? {
                end: {
                  ms: run.toMs,
                  usedUp: read ? read.absorb?.left === 0 : false,
                  ...(read && read.takenBy ? { takenBy: read.takenBy } : {}),
                },
              }
            : {}),
        },
      ];
    },
  );
}

const namesNobody = (c: { destUnitId?: string }): boolean =>
  !c.destUnitId || c.destUnitId === NO_TARGET_GUID;

function pressOf(
  enemy: ICombatUnit,
  cast: CastRow | undefined,
  carried: boolean,
  friends: readonly ICombatUnit[],
): ShieldPress {
  if (carried || cast?.destUnitId === enemy.id) return { kind: "aimed" };
  if (!cast) return { kind: "none" };
  if (namesNobody(cast)) return { kind: "untargeted" };
  const target = friends.find((f) => f.id === cast.destUnitId);
  return { kind: "other", ...(target ? { target } : {}) };
}

/** The name of the shield a jumped copy is of: DB2 calls it after the spell
 * and the talent, `Void Shield (Unfolding Vision)`. */
const jumpedCopyOf = (spellId: string): string | undefined =>
  OWN_SHIELD_RULING_FAMILY_IDS.has(spellId)
    ? /^(.+) \([^()]+\)$/.exec(getEnglishSpellName(spellId, ""))?.[1]
    : undefined;

/** The caster's own shield of the copy's kind that ran out just before,
 * absorption left: not dispelled, stolen or lost with its holder. A group
 * shield can end on two allies at once (67 of the 772 copies): the line names
 * the kind and its caster, the same for both. */
function jumpedFrom(
  friends: readonly ICombatUnit[],
  caster: ICombatUnit,
  spellId: string,
  atMs: number,
): string | null {
  const name = jumpedCopyOf(spellId);
  if (!name) return null;
  const ranOut = (f: ICombatUnit, a: AuraRow): boolean => {
    if (
      a.destUnitId !== f.id ||
      a.srcUnitId !== caster.id ||
      a.logLine.event !== LogEvent.SPELL_AURA_REMOVED ||
      !(a.amount! > 0) ||
      a.timestamp > atMs ||
      atMs - a.timestamp > SHIELD_JUMP_PAIR_MS ||
      !OWN_SHIELD_RULING_FAMILY_IDS.has(a.spellId ?? "") ||
      getEnglishSpellName(a.spellId!, "") !== name
    )
      return false;
    const end = auraEndFromLog(
      f,
      a.spellId!,
      { fromMs: a.timestamp, removedMs: a.timestamp },
      caster.id,
    );
    return !end.takenBy && !end.takeUnclear && !end.holderDied;
  };
  return friends.some((f) => (f.auraEvents ?? []).some((a) => ranOut(f, a)))
    ? name
    : null;
}

/** The names a `[SHIELD ON ENEMY]` line can print, for its gate: a shield
 * spell's, and the kinds a jumped copy can come from. */
export function shieldSpellNames(): {
  shields: ReadonlySet<string>;
  jumpSources: ReadonlySet<string>;
} {
  return (names ??= {
    shields: new Set(
      Object.keys(spellEffectData)
        .filter(isShieldSpellAura)
        .map((id) => getEnglishSpellName(id, "")),
    ),
    jumpSources: new Set(
      [...OWN_SHIELD_RULING_FAMILY_IDS].flatMap((id) => jumpedCopyOf(id) ?? []),
    ),
  });
}
let names: ReturnType<typeof shieldSpellNames> | undefined;
