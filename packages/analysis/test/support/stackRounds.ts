/**
 * A three-player round whose raw lines witness its opening, for the tests of
 * the action stack's readers (`actionStackReadiness`, `actionStackRulers`).
 */
import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitReaction,
  CombatUnitSpec,
  type ICombatUnit,
} from "@gladlog/parser-compat";

import { prepareAnalysedRound } from "../../src/utils/arenaLeave";
import { unitCooldownEntry } from "../../src/utils/cooldowns";
import {
  parseRawStreams,
  parseRawTimestamp,
  type RawStreams,
} from "../../src/utils/rawStreams";
import { makeSpellCastEvent, makeUnit } from "../ported/testHelpers";

export const HERO = "Player-1-00000001";
export const MATE = "Player-1-00000002";
export const FOE = "Player-1-00000003";
export const PET = "Pet-0-1-1-1-165189-0000000001";
export const VIAL = "185311";
export const KICK = "1766";
export const CALL = "272682";

const two = (n: number) => String(n).padStart(2, "0");
/** the log's own date prefix `s` seconds into the fixture's hour */
export const stamp = (s: number, ms = 0) =>
  `11/30/2026 20:${two(10 + Math.floor(s / 60))}:${two(s % 60)}.${String(ms).padStart(3, "0")}-8`;
export const START = parseRawTimestamp(stamp(0))!;

/** A pet's row whose advanced block names its owner. */
export const ownedRow = (pet: string, owner: string, s: number, ms = 0) =>
  `${stamp(s, ms)}  SPELL_CAST_SUCCESS,${pet},"P",0x1112,0x0,0000000000000000,nil,0x80000000,0x80000000,17253,"Bite",0x1,${pet},${owner},100,100,0,0,0,0,0,0,0,-1,0,0,0,0.00,0.00,572,0.0,80`;

/** A round's lines: gate, roster, then one row every 2 s (no gap), and the
 * `more` rows (their second first) in their place. */
export function lines(
  fromS = 0,
  toS = 60,
  more: ReadonlyArray<readonly [s: number, line: string]> = [],
): string[] {
  const out = [
    `${stamp(fromS)}  ARENA_MATCH_START,572,42,Rated Solo Shuffle,0`,
    ...[HERO, MATE, FOE].map((id) => `${stamp(fromS, 1)}  COMBATANT_INFO,${id},0`),
  ];
  const rows: Array<readonly [number, string]> = [...more];
  for (let s = fromS + 2; s <= toS; s += 2)
    rows.push([s, `${stamp(s)}  SPELL_ENERGIZE,${FOE},"F",0x548,0x0,${FOE}`]);
  return [...out, ...rows.sort((a, b) => a[0] - b[0]).map(([, line]) => line)];
}

export const rogue = {
  spec: CombatUnitSpec.Rogue_Assassination,
  class: CombatUnitClass.Rogue,
  info: { teamId: "0", talents: [{ id1: 90740, id2: 112630, count: 1 }] },
};
export const cast = (id: string, s: number, src = HERO, dest = src) =>
  makeSpellCastEvent(id, START + s * 1000, dest, dest, src, src);

export function round(
  hero: Parameters<typeof makeUnit>[1],
  opts: {
    streams?: RawStreams | undefined;
    mate?: Parameters<typeof makeUnit>[1];
    startS?: number;
    endS?: number;
    bracket?: string;
  } = {},
) {
  const { startS = 0, endS = 60 } = opts;
  const units = {
    [HERO]: makeUnit(HERO, hero),
    [MATE]: makeUnit(MATE, { ...rogue, ...opts.mate }),
    [FOE]: makeUnit(FOE, { ...rogue, reaction: CombatUnitReaction.Hostile }),
  } as Record<string, ICombatUnit>;
  const logged = {
    units,
    startTime: START + startS * 1000,
    endTime: START + endS * 1000,
    startInfo: { zoneId: "572", bracket: opts.bracket },
  } as unknown as AtomicArenaCombat;
  // as in a real log, a pet's first cast says whose it is
  const owned = Object.values(units).flatMap((u) => {
    const first = u.petSpellCastEvents?.[0];
    if (!first) return [];
    const at = first.logLine.timestamp - START;
    const [s, ms] = [Math.floor(at / 1000), at % 1000];
    return [[at / 1000, ownedRow(first.srcUnitId, u.id, s, ms)] as const];
  });
  const streams =
    "streams" in opts
      ? opts.streams
      : witnessed(lines(startS, endS, owned).join("\n"), logged.startTime);
  const { combat } = prepareAnalysedRound(logged as never, streams);
  return combat as unknown as AtomicArenaCombat;
}
/** the raw streams as the rehearsal's entries read them */
export const witnessed = (text: string | null, baseMs: number) =>
  parseRawStreams(text, baseMs, undefined, { roundLines: true });
export const entryOf = (combat: AtomicArenaCombat, id = VIAL, who = HERO) =>
  unitCooldownEntry(combat.units[who]!, combat, id)!;
