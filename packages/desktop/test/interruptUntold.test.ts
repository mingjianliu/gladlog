/**
 * Review of e819bf560: a kicker whose control nobody knows the end of, beside
 * one that is held for certain. The line under a healer's channel may not say
 * that no kick was usable (real provider, the round's own lines).
 */
import { setActionStack } from "@gladlog/analysis/src/actionWindows/enable";
import { parseRawStreams } from "@gladlog/analysis/src/utils/rawStreams";
import { stackProvider, stackRoundOf } from "@gladlog/analysis/src/utils/stackReadiness";

import { toLegacySafe } from "../src/renderer/src/report/derive/legacySource";
import { openPage, productSurface, storedRounds } from "./support/productSurface";
import { AFTER_1215, writtenRound } from "./support/writtenRounds";

const ROGUE = `Player-1-0000000D,"Rogue-Realm-US",0x548,0x0`;
const SECOND = `Player-1-0000000E,"Priest-Realm-US",0x548,0x0`;
const HUNTER = `Player-1-0000000C,"Hunter-Realm-US",0x512,0x0`;
const PRIEST = `Player-1-0000000A,"Paladin-Realm-US",0x511,0x0`;
const at = (s: number) => {
  const ms = Math.round(s * 1000);
  const [sec, rest] = [Math.floor(ms / 1000), ms % 1000];
  return `${AFTER_1215} 20:${10 + Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}.${String(rest).padStart(3, "0")}-4`;
};
/** the recorder a Holy Priest, a Divine Hymn at 2:30.05; the rogue (its kick
 * back since 2:06, the second enemy a
 * rogue too, its kick since 2:15) in a stun from
 * `rogueOn` to `rogueOff` (its removal not logged without one), the other in
 * another */
function round(rogueOn: number, rogueOff?: number): string {
  const aura = (on: boolean, s: number, to: string) =>
    `${at(s)}  SPELL_AURA_${on ? "APPLIED" : "REMOVED"},${HUNTER},${to},853,"Hammer of Justice",0x1,DEBUFF`;
  const more = [
    // (both kicks were pressed before, so both are known to be back)
    `${at(120)}  SPELL_CAST_SUCCESS,${SECOND},${PRIEST},1766,"Kick",0x1`,
    aura(true, rogueOn, ROGUE),
    aura(true, 148, SECOND),
    `${at(150.05)}  SPELL_CAST_SUCCESS,${PRIEST},0000000000000000,nil,0x80000000,0x80000000,64843,"Divine Hymn",0x2`,
    ...(rogueOff === undefined ? [] : [aura(false, rogueOff, ROGUE)]),
    aura(false, 153, SECOND),
  ];
  const [start, ...rest] = writtenRound(AFTER_1215)
    .replace(/(COMBATANT_INFO,Player-1-0000000A,0,(?:0,){22})65,\[[^\]]*\]/, (_, head: string) => `${head}257,[]`)
    .replace(/(COMBATANT_INFO,Player-1-0000000E,1,(?:0,){22})256,\[[^\]]*\]/, (_, head: string) => `${head}259,[(90740,112630,1)]`)
    .split("\n")
    .filter((l) => !/ARENA_MATCH_END/.test(l));
  const time = (l: string) => l.split(" ")[1]!;
  return [
    start,
    ...[...rest, ...more].sort((a, b) => time(a).localeCompare(time(b))),
    `${at(236)}  ARENA_MATCH_END,1,236,1500,1500`,
  ].join("\n");
}
let n = 0;
async function hymnLine(raw: string, unknown: "drop") {
  const { source } = storedRounds(raw)[0]!;
  const withLines = (baseMs: number, spanS?: number) =>
    parseRawStreams(raw, baseMs, spanS, { roundLines: true });
  const back = setActionStack("D", { unknown });
  try {
    const mine = { ...source, id: `${source.id}~${n++}` };
    const s = await productSurface(mine, {
      rawText: raw,
      streams: withLines,
      want: (e) => e === `coach.prompt.${source.playerId}`,
    });
    const line = String(Object.values(s)[0])
      .split("\n")
      .find((l) => l.includes("Divine Hymn") && l.includes("[YOU]"));
    const page = toLegacySafe(
      await openPage(mine as never, source.playerId, raw, withLines),
    );
    const said = unknown
      ? stackProvider().control(
          stackRoundOf(page),
          "Player-1-0000000D",
          "1766",
          true,
          page.startTime + 150_050,
        )
      : undefined;
    return { line, said };
  } finally {
    back();
  }
}

describe("打断者是否被控还不知道", () => {
  it("晕过了自己的时长、没写下移除:那几十毫秒里不说「打断都用不了」", async () => {
    const raw = round(145);
    const { line, said } = await hymnLine(raw, "drop");
    expect(said).toMatchObject({ state: "unknown", code: "control-unresolved" });
    expect(line).toBeDefined();
    expect(line).not.toMatch(/enemy interrupt/);
  }, 60_000);

  it("移除行晚 80 毫秒才写:到那一行为止都在控制里", async () => {
    const { line, said } = await hymnLine(round(145, 150.08), "drop");
    expect(said).toMatchObject({ state: "down", code: "control" });
    expect(line).toContain("no enemy interrupt usable (CC'd:");
  }, 60_000);

  it("两个都确实在控制里:照说「用不了」", async () => {
    const { line, said } = await hymnLine(round(147, 151), "drop");
    expect(said?.state).toBe("down");
    expect(line).toContain("no enemy interrupt usable (CC'd:");
  }, 60_000);
});
