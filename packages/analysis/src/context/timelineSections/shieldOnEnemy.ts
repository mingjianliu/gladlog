/**
 * [SHIELD ON ENEMY] (user ruling 2026-12-31) — an absorb shield of our team
 * on an enemy we hold in Mind Control. Nothing said why our damage on that
 * enemy went nowhere. A fact line: which shield, how it got there, what it
 * ate. No word of it judges the press (`checkShieldOnEnemyLines`).
 *
 * `shieldOnEnemyLineCount`: the legend needs > 0.
 */
import { CombatUnitSpec } from "@gladlog/parser-compat";

import { getEnglishSpellName } from "../../data/spellEffectData";
import { specToString } from "../../utils/cooldowns";
import { epochValue } from "../../utils/epochCache";
import { fmtTime } from "../../utils/renderGrid";
import {
  type IShieldOnCharmedEnemy,
  shieldsOnCharmedEnemies,
  shieldSpellNames,
} from "../../utils/shieldOnCharmedEnemy";
import { CHARM_SPELL_IDS } from "../../utils/spellMechanics";
import { abbrevSpec } from "../unitLabel";
import type { TimelineCtx } from "./ctx";

type Label = (name: string, id: string) => string;

export const SHIELD_ON_ENEMY_TAG = "[SHIELD ON ENEMY]";

/** Printed whole and only with a line of the tag; the gate compares it word
 * for word. */
export const SHIELD_ON_ENEMY_LEGEND: readonly string[] = [
  "  [SHIELD ON ENEMY] = an absorb shield of your team went onto an enemy your team held in Mind Control (a mind-controlled",
  "    enemy takes your team's helpful spells). `group shield` = one press can shield several units near its caster or its",
  "    target; `no target chosen` = the press named nobody. `absorbed Nk of your team's damage` = what the shield ate of your",
  "    team's hits on that enemy. It is what the log shows, not who the player meant to shield.",
];

export function shieldOnEnemyText(
  s: IShieldOnCharmedEnemy,
  /** a player of our team */
  label: Label,
  charmerName: string,
): string {
  const charm = `${label(charmerName, s.charm.casterId)}'s ${s.charm.spellName}`;
  const caster = label(s.caster.name, s.caster.id);
  const mates = `${s.alsoOnTeammates} teammate${s.alsoOnTeammates === 1 ? "" : "s"}`;
  const also = [
    ...(s.alsoOnCaster ? ["its caster"] : []),
    ...(s.alsoOnTeammates > 0 ? [mates] : []),
  ].join(" and ");
  const landed = `${also ? `: it also landed on ${also}` : ""}; ${charm} was on them when ${s.charm.at === "press" ? "the shield was pressed" : "it landed"}`;
  const { press } = s;
  const on =
    press.kind === "aimed"
      ? "them"
      : press.kind === "other" && press.target
        ? label(press.target.name, press.target.id)
        : "another unit";
  const how =
    press.kind === "none"
      ? `no press of its own${s.cameFrom ? `: it came when an earlier ${s.cameFrom} of ${caster} ended` : " in the log"}; ${charm} was on them`
      : press.kind === "untargeted"
        ? `${s.group ? "group shield, " : ""}no target chosen${landed}`
        : s.group
          ? `group shield, pressed on ${on}${landed}`
          : `pressed while ${charm} was on them`;
  const ate =
    s.absorbedOwnTeam >= 500
      ? `absorbed ${Math.round(s.absorbedOwnTeam / 1000)}k`
      : s.absorbedOwnTeam > 0
        ? "absorbed under 1k"
        : "absorbed none";
  const end = !s.end
    ? "no end in the log"
    : `${s.end.usedUp ? "used up after" : s.end.takenBy ? `${s.end.takenBy.kind} after` : "lasted"} ${span(s.end.ms - s.atMs)}`;
  return `${how} | ${ate} of your team's damage, ${end}`;
}

const SHIELD_ON_ENEMY_LINE = (() => {
  // `rosterLabelByName`: the id, with the spec's tag
  const tags = new Set(
    Object.values(CombatUnitSpec).map((s) => abbrevSpec(specToString(s))),
  );
  const who = String.raw`\d+(?:\((?:${[...tags].join("|")})\))?`;
  const charm = String.raw`${who}'s (?<charm>[^|;]+?) was`;
  const also = String.raw`(?:: it also landed on (?:its caster|(?:its caster and )?(?:1 teammate|[2-9] teammates)))?`;
  const how = [
    `pressed while ${charm} on them`,
    `(?:(?:group shield, )?no target chosen|group shield, pressed on (?:them|another unit|${who}))${also}; ${charm} on them when (?:the shield was pressed|it landed)`,
    `no press of its own(?: in the log|: it came when an earlier (?<from>[^|;]+?) of ${who} ended); ${charm} on them`,
  ];
  return how.map(
    (h) =>
      new RegExp(
        String.raw`^\d+:\d\d {2}\[SHIELD ON ENEMY\] {3}${who} ← (?<shield>[^|]+?) \(by ${who}\) \| ${h} \| absorbed (?:\d+k|under 1k|none) of your team's damage, (?:no end in the log|(?:lasted|used up after|dispelled after|stolen after) \d+(?:\.\d)?s)$`,
      ),
  );
})();
const charmNames = epochValue(
  (): ReadonlySet<string> =>
    new Set(CHARM_SPELL_IDS.map((id) => getEnglishSpellName(id, ""))),
);

/** Is this one of the forms `emitShieldOnEnemyEntries` prints, with spell
 * names it can print? The gate's reading: a line with anything more in it,
 * in a name or beside it, says more than the log does. */
export function isShieldOnEnemyLine(line: string): boolean {
  const g = SHIELD_ON_ENEMY_LINE.map((re) => re.exec(line)).find(
    Boolean,
  )?.groups;
  if (!g) return false;
  const { shields, jumpSources } = shieldSpellNames();
  return (
    shields.has(g.shield!) &&
    charmNames().has(g.charm!) &&
    (g.from === undefined || jumpSources.has(g.from))
  );
}

const span = (ms: number): string => {
  const s = ms / 1000;
  return `${s < 9.95 ? s.toFixed(1) : Math.round(s)}s`;
};

export function emitShieldOnEnemyEntries(
  ctx: Pick<
    TimelineCtx,
    | "friends"
    | "enemies"
    | "allUnits"
    | "matchStartMs"
    | "roundEndAtMs"
    | "actorLabel"
    | "enemyPid"
    | "addEntry"
  >,
): Pick<TimelineCtx, "shieldOnEnemyLineCount"> {
  const { friends, enemies, allUnits, matchStartMs, roundEndAtMs } = ctx;
  let shieldOnEnemyLineCount = 0;
  const nameOf = new Map(
    [...friends, ...(allUnits ?? [])].map((u) => [u.id, u.name]),
  );
  for (const s of shieldsOnCharmedEnemies(
    friends,
    enemies ?? [],
    roundEndAtMs,
    allUnits ?? friends,
  )) {
    const at = (s.atMs - matchStartMs) / 1000;
    const label: Label = (name, id) => ctx.actorLabel(name, "friendly", id);
    const line = `${fmtTime(at)}  ${SHIELD_ON_ENEMY_TAG}   ${ctx.enemyPid(s.enemy.name)} ← ${s.spellName} (by ${label(s.caster.name, s.caster.id)}) | ${shieldOnEnemyText(s, label, nameOf.get(s.charm.casterId) ?? "")}`;
    if (ctx.addEntry(at, line)) shieldOnEnemyLineCount++;
  }
  return { shieldOnEnemyLineCount };
}
