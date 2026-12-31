/** A three-player round written line by line and read as a log file is: for the
 * tests that need what the parser makes of the lines, and of fewer of them. */
import { prepareAnalysedRound } from "@gladlog/analysis/src/utils/arenaLeave";
import { rawStreamsAbsoluteCollector } from "@gladlog/analysis/src/utils/rawStreams";
import { GladLogParser, type GladMatch } from "@gladlog/parser";
import type { AtomicArenaCombat } from "@gladlog/parser-compat";

import {
  FOE,
  HERO,
  MATE,
  PET,
  stamp,
} from "../../../analysis/test/support/stackRounds";
import { legacyOf } from "../../src/actionStack/logRounds";
import { roundRawStreams } from "../../src/corpus/appCandidates";

export const who = {
  [HERO]: `${HERO},"Hero-Realm-US",0x511,0x0`,
  [MATE]: `${MATE},"Mate-Realm-US",0x512,0x0`,
  [FOE]: `${FOE},"Foe-Realm-US",0x548,0x0`,
  [PET]: `${PET},"Pet",0x1112,0x0`,
} as Record<string, string>;
const T = "[(90740,112630,1)]";
export const listed = (id: string, team: number, s = 0, spec = 259) =>
  `${stamp(s, 1)}  COMBATANT_INFO,${id},${team},${"0,".repeat(22)}${spec},${T},(0,0,0,0),[],[],0,0`;

export type Line = readonly [s: number, line: string];
/** gate, roster and a row every two seconds; `more` rows in their place */
export function written(
  more: readonly Line[],
  roster = [listed(HERO, 0), listed(MATE, 0), listed(FOE, 1)],
): string[] {
  const rows = [...more];
  for (let s = 2; s <= 60; s += 2)
    rows.push([s, `${stamp(s)}  SPELL_AURA_APPLIED,${who[FOE]},${who[FOE]},1,"x",0x1,BUFF`]);
  return [
    `${stamp(0)}  ARENA_MATCH_START,572,42,3v3,0`,
    ...roster,
    ...rows.sort((a, b) => a[0] - b[0]).map(([, line]) => line),
    `${stamp(61)}  ARENA_MATCH_END,0,61,1500,1500`,
  ];
}

export function parsed(lines: readonly string[]) {
  const parser = new GladLogParser();
  const raw = rawStreamsAbsoluteCollector({ roundLines: true });
  let match: GladMatch | undefined;
  parser.on("match", (m) => (match = m));
  for (const line of lines) {
    parser.push(line);
    raw.push(line);
  }
  const logged = legacyOf(match!);
  const { combat } = prepareAnalysedRound(
    logged as never,
    roundRawStreams(logged, raw.result())!,
  );
  return {
    whole: combat as unknown as AtomicArenaCombat,
    rawLines: match!.rawLines,
  };
}
