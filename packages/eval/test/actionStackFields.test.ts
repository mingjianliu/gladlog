/**
 * What the parser works out across a round's rows, read at a place: the cut
 * (`roundPrefix.ts`) against the lines written by then, field by field
 * (`cutFields.ts`). One written round per way a later line changes an earlier
 * reading.
 */
import { setActionStack } from "@gladlog/analysis/src/actionWindows/enable";
import {
  cutFallbacks,
  cutStackRound,
  type Place,
} from "@gladlog/analysis/src/actionWindows/roundPrefix";
import { ensureAnalysisData } from "@gladlog/analysis/src/data/ensure";
import { linesAsSource } from "@gladlog/analysis/src/utils/roundLines";
import {
  stackCounts,
  stackProvider,
  stackRoundOf,
} from "@gladlog/analysis/src/utils/stackReadiness";
import { CombatUnitSpec, CombatUnitType } from "@gladlog/parser-compat";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  FOE,
  HERO,
  MATE,
  ownedRow,
  PET,
  stamp,
  START,
  VIAL,
} from "../../analysis/test/support/stackRounds";
import { cutDifferences } from "../src/actionStack/cutFields";
import { rawPrefixes } from "../src/actionStack/rawPrefix";
import { type Line, listed, parsed, who, written } from "./support/writtenRound";

let restore = () => {};
beforeAll(() => ensureAnalysisData());
beforeEach(() => {
  restore = setActionStack("D");
});
afterEach(() => restore());

const WALL = "Creature-0-1-1-1-55555-0000000002";
const wall = (flags: string) => `${WALL},"Spirit",${flags},0x0`;
const aura = (s: number, src: string, dest: string, id = 7, ms = 0): Line => [
  s + ms / 1000,
  `${stamp(s, ms)}  SPELL_AURA_APPLIED,${src},${dest},${id},"y",0x1,BUFF`,
];
const NIL = "0000000000000000,nil,0x80000000,0x80000000";
/** an advanced block: whose it is, their pet's owner, current and maximum HP */
const block = (id: string, hp: number, max: number) =>
  `${id},0000000000000000,${hp},${max},0,0,0,0,0,0,0,0,100,100,0,1.0,-1.0,0,1.0,80`;
const swing = (kind: string, s: number, ms: number, src: string, amount: number): Line => [
  s + ms / 1000,
  `${stamp(s, ms)}  ${kind},${src},${who[FOE]},${block(FOE, 900, 1000)},${amount},500,-1,1,0,0,0,nil,nil,nil`,
];

/** every place of the round, on both sides of every line of it */
function everywhere(lines: readonly string[]) {
  const { whole, rawLines } = parsed(lines);
  const round = stackRoundOf(whole);
  const at = rawPrefixes(rawLines, whole.endTime);
  const { length, stampAt } = linesAsSource(rawLines);
  const places = Array.from({ length }, (_, line) => stampAt(line)!).flatMap(
    (ms, line): Place[] =>
      line === 0 || line === length - 1
        ? []
        : [{ ms, cut: { line } }, { ms, cut: "before" }, { ms, cut: "after" }],
  );
  const differing = new Set(
    places.flatMap((p) =>
      cutDifferences(round, at(p.ms, p.cut), p).map(
        (d) => `${d.path} ${JSON.stringify(p)} ${String(d.cut)} ${String(d.raw)}`,
      ),
    ),
  );
  return { whole, round, places, differing: [...differing] };
}
/** the cut right before the first line that holds `text` */
function before(lines: readonly string[], text: string) {
  const { whole, rawLines } = parsed(lines);
  const line = rawLines.findIndex((l) => l.includes(text));
  const s = (rawLines[line]!.match(/20:(\d+):(\d+)\.(\d+)/) ?? []).slice(1).map(Number);
  const place: Place = {
    ms: START + ((s[0]! - 10) * 60 + s[1]!) * 1000 + s[2]!,
    cut: { line },
  };
  return { whole, cut: cutStackRound(stackRoundOf(whole), place).combat };
}

describe("切出的回合 = 写到那一处为止的行重新解析", () => {
  const cases: Record<string, readonly Line[]> = {
    后来才看出是守护者: [aura(3, wall("0x0a48"), who[HERO]!), aura(9, wall("0x2148"), who[HERO]!)],
    后来才占多数的阵营: [
      aura(3, wall("0x0a48"), who[HERO]!),
      aura(5, wall("0x0a12"), who[HERO]!),
      aura(6, wall("0x0a12"), who[HERO]!),
    ],
    "宠物后来写明归队友,伤害和施法并给谁": [
      [3, ownedRow(PET, "0000000000000000", 3)],
      swing("SWING_DAMAGE_LANDED", 4, 0, who[PET]!, 40),
      [8, ownedRow(PET, MATE, 8)],
      swing("SWING_DAMAGE_LANDED", 9, 0, who[PET]!, 60),
      [20, ownedRow(PET, HERO, 20)],
    ],
    近战先写攻击方一行: [
      swing("SWING_DAMAGE", 4, 0, who[HERO]!, 40),
      swing("SWING_DAMAGE", 4, 0, who[PET]!, 30),
      swing("SWING_DAMAGE_LANDED", 4, 20, who[HERO]!, 60),
      [8, ownedRow(PET, MATE, 8)],
    ],
    攻击者后来才写出的吸收: [
      [
        5,
        `${stamp(5)}  SPELL_ABSORBED,${NIL},${who[HERO]},77,"Wrath",0x20,${who[MATE]},17,"Power Word: Shield",0x2,900,1200,nil`,
      ],
      [
        5.001,
        `${stamp(5, 1)}  SPELL_DAMAGE,${who[FOE]},${who[HERO]},77,"Wrath",0x20,${block(HERO, 800, 1000)},100,1000,-1,32,0,0,900,nil,nil,nil`,
      ],
    ],
    最大生命值迟到: [
      [5, `${stamp(5)}  SPELL_CAST_SUCCESS,${who[HERO]},${who[HERO]},1,"a",0x1,${block(HERO, 1000, 1000)}`],
      [5.1, `${stamp(5, 100)}  SPELL_CAST_SUCCESS,${who[HERO]},${who[HERO]},1,"a",0x1,${block(HERO, 750, 1000)}`],
      [5.3, `${stamp(5, 300)}  SPELL_CAST_SUCCESS,${who[HERO]},${who[HERO]},1,"a",0x1,${block(HERO, 750, 750)}`],
    ],
    开头几行只写角色名: [
      aura(3, `${HERO},"Hero",0x511,0x0`, `${HERO},"Hero",0x511,0x0`),
      aura(6, who[HERO]!, who[MATE]!),
    ],
    后来才登场的单位: [aura(30, wall("0x2148"), who[HERO]!)],
  };
  for (const [name, more] of Object.entries(cases))
    it(name, () => {
      const { round, places, differing } = everywhere(written(more));
      expect(cutFallbacks(round)).toEqual([]);
      expect(places.length).toBeGreaterThan(60);
      expect(differing).toEqual([]);
    });
  it("名册行后来又写了一遍:专精按当时最后一行", () => {
    const lines = written([[20, listed(MATE, 0, 20, 261)]]);
    expect(everywhere(lines).differing).toEqual([]);
    const { whole, cut } = before(lines, listed(MATE, 0, 20, 261).slice(-60));
    expect(whole.units[MATE]!.spec).toBe(CombatUnitSpec.Rogue_Subtlety);
    expect(cut.units[MATE]!.spec).toBe(CombatUnitSpec.Rogue_Assassination);
  });
});

describe("切出的回合不带以后的事", () => {
  it("还没登场的单位不在场;种类按当时", () => {
    const lines = written(cases2());
    const { whole, cut } = before(lines, '9,"later"');
    expect(whole.units[WALL]!.type).toBe(CombatUnitType.Guardian);
    expect(cut.units[WALL]!.type).toBe(CombatUnitType.NPC);
    expect(Object.keys(before(lines, "ARENA_MATCH_END").cut.units)).toContain(WALL);
    expect(Object.keys(before(lines, '1,"x"').cut.units)).not.toContain(WALL);
  });
  const cases2 = (): Line[] => [
    aura(3, wall("0x0a48"), who[HERO]!),
    [9, `${stamp(9)}  SPELL_AURA_APPLIED,${wall("0x2148")},${who[HERO]},9,"later",0x1,BUFF`],
  ];

  it("胜负、终局时刻、打到宠物身上的有效量:读就抛错,不给以后才知道的值", () => {
    const pet = `${stamp(5)}  SPELL_DAMAGE,${who[HERO]},${who[PET]},9,"z",0x1,${block(PET, 900, 1000)},30,30,-1,1,0,0,0,nil,nil,nil`;
    const lines = written([swing("SWING_DAMAGE_LANDED", 4, 0, who[HERO]!, 40), [5, pet]]);
    const { whole, cut } = before(lines, "ARENA_MATCH_END");
    expect(whole.winningTeamId).toBe("0");
    for (const key of ["result", "winningTeamId", "teamMmr", "hasAdvancedLogging"] as const)
      expect(() => cut[key], key).toThrow("is not known at a cut");
    const [onFoe, onPet] = cut.units[HERO]!.damageOut;
    expect(() => onPet!.effectiveAmount).toThrow();
    // a player is no pet, whatever comes
    expect(onFoe!.effectiveAmount).toBe(-40);
    expect(cut.units[FOE]!.damageIn[0]!.effectiveAmount).toBe(-40);
  });

  it("守护之魂救下了人:牧师别的按钮照答,栈不抛错(aff88ef9 r3:2,943 次)", () => {
    const saved = `${stamp(8)}  SPELL_HEAL,${who[HERO]},${who[MATE]},48153,"Guardian Spirit",0x2,${block(MATE, 400, 1000)},400,400,0,0,nil`;
    const lines = written(
      [
        [5, `${stamp(5)}  SPELL_CAST_SUCCESS,${who[HERO]},${who[MATE]},47788,"Guardian Spirit",0x2,${block(HERO, 1000, 1000)}`],
        [8, saved],
      ],
      [
        // Guardian Angel: what the press costs depends on whether it saved
        listed(HERO, 0, 0, 257).replace("90740,112630", "82636,128315"),
        listed(MATE, 0),
        listed(FOE, 1),
      ],
    );
    const { whole } = parsed(lines);
    stackCounts.errors.clear();
    for (const id of ["47788", "10060", "64843"])
      expect(
        stackProvider().cooldown(stackRoundOf(whole), HERO, id, START + 20_000, HERO, "after")?.code,
        id,
      ).not.toBe("stack-error");
    expect([...stackCounts.errors]).toEqual([]);
    expect(everywhere(lines).differing).toEqual([]);
  });

  it("治疗打在宠物身上:两侧的有效量都读就抛错", () => {
    const heal = `${stamp(5)}  SPELL_HEAL,${who[HERO]},${who[PET]},9,"z",0x2,${block(PET, 900, 1000)},30,30,0,0,nil`;
    const { cut } = before(written([[5, heal]]), "ARENA_MATCH_END");
    const [given, taken] = [cut.units[HERO]!.healOut, cut.units[PET]!.healIn];
    expect([given.length, taken.length]).toEqual([1, 1]);
    for (const [row] of [given, taken]) expect(() => row!.effectiveAmount).toThrow();
  });

  it("相同的前缀、不同的以后:目标的名册行写不写在后面,有效量和答案都一样", () => {
    const GUEST = "Player-1-0000000F";
    const guest = `${GUEST},"Guest-Realm-US",0x512,0x0`;
    const world = (later: readonly Line[]) => {
      const lines = written(
        [
          [5, `${stamp(5)}  SPELL_CAST_SUCCESS,${who[HERO]},${guest},47788,"Guardian Spirit",0x2,${block(HERO, 1000, 1000)}`],
          [8.001, `${stamp(8, 1)}  SPELL_HEAL,${who[HERO]},${guest},48153,"Guardian Spirit",0x2,${block(GUEST, 400, 1000)},400,400,50,0,nil`],
          ...later,
        ],
        [
          listed(HERO, 0, 0, 257).replace("90740,112630", "82636,128315"),
          listed(MATE, 0),
          listed(FOE, 1),
        ],
      );
      const { whole, rawLines } = parsed(lines);
      const line = rawLines.findIndex((l) => l.includes("SPELL_HEAL")) + 1;
      const place: Place = { ms: START + 8001, cut: { line } };
      const round = stackRoundOf(whole);
      const [heal] = cutStackRound(round, place).combat.units[HERO]!.healOut;
      const answers = ["47788", "10060"].map((id) => {
        const said = stackProvider().cooldown(round, HERO, id, place.ms, HERO, { line });
        return [said?.state, said?.code];
      });
      return {
        prefix: rawLines.slice(0, line),
        effective: heal!.effectiveAmount,
        answers,
        differing: cutDifferences(round, rawPrefixes(rawLines, whole.endTime)(place.ms, place.cut), place),
      };
    };
    const at8 = (line: string): Line => [8.001, line.replace(stamp(0, 1), stamp(8, 1))];
    const [without, withLater] = [
      world([at8(`${stamp(8, 1)}  SPELL_AURA_APPLIED,${who[FOE]},${who[FOE]},1,"x",0x1,BUFF`)]),
      world([at8(listed(GUEST, 0))]),
    ];
    expect(without.prefix).toEqual(withLater.prefix);
    expect(without).toEqual(withLater);
    expect(without.effective).toBe(350);
    expect(without.answers[0]).toEqual(["down", "replay"]);
    expect(without.differing).toEqual([]);
  });

  it("名册行还没写到的玩家:答未知,不拿整回合的台账顶上", () => {
    const { whole } = parsed(written([]));
    const said = stackProvider().cooldown(
      stackRoundOf(whole),
      HERO,
      VIAL,
      START + 0.5,
      HERO,
      "before",
    );
    expect(said).toEqual({ state: "unknown", code: "not-listed-yet" });
  });
});

it("尺子有牙:切法多带一行、错一个字段,都报", () => {
  const { whole, rawLines } = parsed(written([aura(30, wall("0x2148"), who[HERO]!)]));
  const round = stackRoundOf(whole);
  const at = rawPrefixes(rawLines, whole.endTime);
  const paths = (cutAt: number, rawAt: number) =>
    cutDifferences(round, at(START + rawAt, "after"), { ms: START + cutAt, cut: "after" }).map(
      (d) => d.path,
    );
  expect(paths(20_000, 20_000)).toEqual([]);
  expect(paths(30_000, 29_999)).toEqual(
    expect.arrayContaining(["other only in the cut", "player.auraEvents.length"]),
  );
  whole.units[HERO]!.spellCastEvents.push({
    ...whole.units[FOE]!.auraEvents[0]!,
  } as never);
  const again = stackRoundOf({ ...whole });
  expect(
    cutDifferences(again, at(START + 20_000, "after"), { ms: START + 20_000, cut: "after" }).map(
      (d) => d.path,
    ),
  ).toContain("player.spellCastEvents.length");
});
