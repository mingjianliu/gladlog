import { GladLogParser } from "@gladlog/parser";
import * as compose from "@gladlog/parser/src/l3/compose";
import { describe, expect, it, vi } from "vitest";

import { directHits } from "../src/corpus/roundDirectHits";

const at = (s: number) =>
  `12/15/2026 01:${String(14 + Math.floor(s / 60))}:${String(s % 60).padStart(2, "0")}.1738  `;
const A = `Player-1-A,"A-R",0x548,0x80000000`;
const B = `Player-2-B,"B-R",0x511,0x80000002`;
const hit = (id: number, s = 0, from = A) =>
  `${at(s)}SPELL_DAMAGE,${from},${B},${id},"x",0x2,1`;
const start = (bracket: string, s = 0) =>
  `${at(s)}ARENA_MATCH_START,1505,33,${bracket},1`;
const shuffle = (s = 0) => start("Rated Solo Shuffle", s);
const end = `${at(170)}ARENA_MATCH_END,1,120,1500,1500`;
const died = (s: number, who = B, unconscious = 0) =>
  `${at(s)}UNIT_DIED,0000000000000000,nil,0x80000000,0x80000000,${who},${unconscious}`;
const swing = (event: string, s = 0, tail = "1") =>
  `${at(s)}${event},${A},${B},${tail}`;
const read = (lines: string[]) => directHits((cb) => lines.forEach(cb));
const counts = (lines: string[]) => Object.fromEntries(read(lines).hits);

describe("directHits:回合和命中都是解析器产出的", () => {
  it("有头有尾的一局在内,前后的副本和野外不算", () => {
    expect(
      counts([hit(1), start("3v3"), hit(1), hit(2), hit(2), end, hit(3)]),
    ).toEqual({ 1: 1, 2: 2 });
  });

  it("没打完就走的一局(没有 END):不是回合,后面的副本也不算进来", () => {
    expect(
      counts([start("2v2"), hit(1), hit(9), start("3v3"), hit(2), end]),
    ).toEqual({ 2: 1 });
    expect(() => read([start("2v2"), hit(1)])).toThrow(/no round/);
    expect(() => read([hit(1)])).toThrow(/no round/);
    // Solo Shuffle: the round the log breaks off in is none, the ones before are
    expect(read([shuffle(0), hit(1), shuffle(35), hit(2)])).toEqual({
      rounds: 1,
      hits: new Map([["1", 1]]),
    });
  });

  it("命中的五种行:打中、没打中、被盾吃掉(记攻击的 id,不记盾的);周期伤害、治疗和平砍不算", () => {
    const of = (event: string, id: number, tail: string) =>
      `${at(1)}${event},${A},${B},${id},"x",0x2,${tail}`;
    const shield = `${B},17,"Shield",0x2,500,900,nil`;
    const rows = [
      of("SPELL_DAMAGE", 1, "1"),
      of("RANGE_DAMAGE", 2, "1"),
      of("SPELL_MISSED", 3, "IMMUNE,nil"),
      of("RANGE_MISSED", 4, "DODGE,nil"),
      `${at(1)}SPELL_ABSORBED,${A},${B},5,"x",0x2,${shield}`,
      `${at(1)}SPELL_ABSORBED,${A},${B},${shield}`,
      of("SPELL_PERIODIC_DAMAGE", 6, "1"),
      of("SPELL_PERIODIC_MISSED", 7, "IMMUNE,nil"),
      of("SPELL_HEAL", 8, "1,1,0,0,nil"),
      swing("SWING_DAMAGE"),
      swing("SWING_MISSED", 1, "DODGE,nil"),
    ];
    expect(counts([start("3v3"), ...rows, end])).toEqual({
      1: 1,
      2: 1,
      3: 1,
      4: 1,
      5: 1,
    });
  });

  it("一头是空的(环境伤害、没有目标)也算,两头都在的只算一次", () => {
    const nil = `0000000000000000,nil,0x80000000,0x80000000`;
    const shield = (attacker: string, id: number, owner: string) =>
      `${at(1)}SPELL_ABSORBED,${attacker},${B},${id},"x",0x2,${owner},17,"Shield",0x2,500,900,nil`;
    const row = (event: string, from: string, to: string, id: number) =>
      `${at(1)}${event},${from},${to},${id},"x",0x2,${event === "SPELL_MISSED" ? "IMMUNE,nil" : "1"}`;
    const rows = [
      row("SPELL_DAMAGE", nil, B, 1),
      row("SPELL_DAMAGE", A, nil, 2),
      row("SPELL_DAMAGE", A, B, 3),
      row("SPELL_MISSED", nil, B, 4),
      row("SPELL_MISSED", A, nil, 5),
      row("SPELL_MISSED", A, B, 6),
      shield(nil, 7, B),
      shield(A, 8, nil),
      shield(A, 9, B),
    ];
    expect(counts([start("3v3"), hit(75), ...rows, end])).toEqual(
      Object.fromEntries([75, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((id) => [id, 1])),
    );
  });

  it("单排的一轮到解析器的终点为止:决定胜负的死亡后 2 秒,两轮之间的不算", () => {
    const lobby = [
      shuffle(0),
      hit(75, 1),
      died(5),
      hit(76, 7), // the grace
      hit(9, 8),
      hit(9, 15),
      shuffle(35),
      hit(77, 36),
      died(60),
      hit(8, 100),
      end,
    ];
    expect(read(lobby)).toEqual({
      rounds: 2,
      hits: new Map([
        ["75", 1],
        ["76", 1],
        ["77", 1],
      ]),
    });
    // 2v2 / 3v3 ends at its END row, deaths or not
    expect(counts([start("2v2"), died(5), hit(9, 15), end])).toEqual({ 9: 1 });
  });

  // 补名单第 2 轮复审
  it("CRLF 日志和 LF 日志读出来一样:假死不当成死", () => {
    const feigned = [shuffle(0), hit(1, 1), died(5, B, 1), hit(9, 30)];
    const rest = [shuffle(35), hit(2, 36), end];
    const lines = [...feigned, ...rest];
    expect(counts(lines)).toEqual({ 1: 1, 2: 1, 9: 1 });
    expect(read(lines.map((l) => `${l}\r`))).toEqual(read(lines));
  });

  // what makes a real one throw — a stack limit — differs by runtime
  it.each([
    ["buildMatch", [start("2v2"), hit(1), end]],
    ["buildShuffle", [shuffle(0), hit(1), shuffle(35), hit(1, 36), end]],
  ] as const)("%s 建不出来的一局:拒绝,不当成没有", (build, broken) => {
    const other = build === "buildMatch" ? shuffle(0) : start("3v3");
    const good = [other, hit(1), end];
    const throws = vi.spyOn(compose, build).mockImplementation(() => {
      throw new RangeError("cannot build");
    });
    try {
      for (const log of [broken, [...good, ...broken], [...broken, ...good]])
        expect(() => read([...log])).toThrow(
          /1 matches the parser cannot build/,
        );
      expect(throws).toHaveBeenCalledTimes(3);
    } finally {
      throws.mockRestore();
    }
    expect(read([...broken, ...good]).rounds).toBe(broken.length > 3 ? 3 : 2);
  });

  it("建成的回合数和切出来的段数不一样:拒绝,不拿别的回合的终点去截", () => {
    const lobby = [shuffle(0), hit(1), shuffle(35), hit(2, 36), end];
    const real = compose.buildShuffle;
    const fewer = vi
      .spyOn(compose, "buildShuffle")
      .mockImplementation((...a) => {
        const built = real(...a);
        return { ...built, rounds: built.rounds.slice(1) };
      });
    try {
      expect(() => read(lobby)).toThrow(/1 matches with another number/);
    } finally {
      fewer.mockRestore();
    }
    expect(read(lobby).rounds).toBe(2);
  });

  it("一局没有给出分段:拒绝,不用上一局留下的", () => {
    const parser = GladLogParser.prototype as unknown as {
      emit(event: string, data: unknown): void;
    };
    const real = parser.emit;
    let matches = 0;
    const dropped = vi.spyOn(parser, "emit").mockImplementation(function (
      this: unknown,
      event,
      data,
    ) {
      if (event === "matchSegment" && ++matches === 2) return;
      real.call(this, event, data);
    });
    const two = [start("3v3"), hit(1), end, start("2v2"), hit(2), end];
    try {
      expect(() => read(two)).toThrow(/1 matches with another number/);
    } finally {
      dropped.mockRestore();
    }
    expect(read(two).rounds).toBe(2);
  });

  // 补名单第 3 轮复审 P1:攻击的宠物和盾的主人只在这一行里出现,不挂在任何单位上
  it("被完全吸收、两头都不在名册上的攻击也算;回合终点以后的不算", () => {
    const eaten = (s: number, id: number) =>
      `${at(s)}SPELL_ABSORBED,Pet-0-9,"Pet",0x1148,0x0,${B},${id},"x",0x2,Player-9-Z,"Z-R",0x548,0x0,17,"Shield",0x2,500,900,nil`;
    const ranged = hit(75).replace("SPELL_DAMAGE", "RANGE_DAMAGE");
    expect(counts([start("3v3"), ranged, eaten(1, 9), end])).toEqual({
      75: 1,
      9: 1,
    });
    expect(
      counts([shuffle(0), eaten(1, 8), died(5), eaten(9, 9), shuffle(35), end]),
    ).toEqual({ 8: 1 });
  });

  // 第 3 轮复审 P2
  it("别的行里写着边界的名字:不是边界", () => {
    for (const text of ["ARENA_MATCH_START", "ARENA_MATCH_END"]) {
      const chat = `${at(4)}CHAT_MSG_ADDON,"prefix","${text}"`;
      const named = hit(2, 4).replace('"x"', `"${text}"`);
      expect(counts([start("3v3"), hit(1), chat, named, end])).toEqual({
        1: 1,
        2: 1,
      });
      expect(counts([chat, start("3v3"), hit(1), end, chat])).toEqual({ 1: 1 });
    }
  });

  it("读行用解析器自己的:名字里有转义引号的读得到,日期不成立的不算", () => {
    const quoted = `Creature-0-1,"NPC \\"A\\", B",0xa48,0x0`;
    expect(counts([start("3v3"), hit(9, 1, quoted), end])).toEqual({ 9: 1 });
    const bad = hit(9, 1).replace("12/15/", "13/15/");
    expect(counts([start("3v3"), bad, hit(1, 1), end])).toEqual({ 1: 1 });
  });

  it("竞技场的开始或结束那一行解析器没认出来:拒绝,前后有好的一局也一样", () => {
    const bad = (l: string) => l.replace("12/15/", "13/15/");
    const good = [start("3v3"), hit(1), end];
    for (const lines of [
      [bad(start("3v3")), hit(1), end],
      [start("3v3"), hit(1), bad(end)],
      [start("3v3"), hit(1), end.replace("_END,", "_END ,")],
      [start("3v3").replace("_START,", "_START ,"), hit(1), end],
      [`${at(0)}ARENA_MATCH_START,1505`, hit(1), end],
      // inside a lobby: two rounds run into one
      [shuffle(0), hit(1), bad(shuffle(35)), hit(2), end],
      [shuffle(0), hit(1), `${at(35)}ARENA_MATCH_START,1505`, hit(2), end],
      // a lobby's first: read as a match of its own, and dropped
      [`${at(0)}ARENA_MATCH_START,1505`, hit(1), shuffle(35), hit(2), end],
    ])
      for (const log of [lines, [...good, ...lines], [...lines, ...good]])
        expect(() => read(log), log.join("\n")).toThrow(/arena boundary/);
  });

  it("解析器认得、只是不成局的边界不拒绝:没头的 END、重开的 START", () => {
    const good = [start("3v3"), hit(1), end];
    for (const lines of [
      [end, ...good],
      [start("2v2"), ...good],
      [start("2v2"), shuffle(0), hit(1), end],
      [...good, start("3v3")],
    ])
      expect(read(lines), lines.join("\n")).toEqual({
        rounds: 1,
        hits: new Map([["1", 1]]),
      });
  });
});
