/**
 * The one list of buttons whose press may leave no cast row
 * (`CASTLESS_PRESSES`): the ledger prices them, the live replay and the action
 * stack spend the same ones. A button that mostly does log its cast is spent
 * only when that row can no longer come; until then it is in doubt.
 */
import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { readFileSync } from "fs";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { setActionStack } from "../src/actionWindows/enable";
import {
  CASTLESS_NO_SPEND,
  CASTLESS_PRESSES,
} from "../src/data/auraActivation";
import { ensureAnalysisData } from "../src/data/ensure";
import { castlessPressesMs } from "../src/utils/cooldowns";
import { castlessMarkerAt } from "../src/utils/hiddenPress";
import { LEDGER_PRESS_SOURCES } from "../src/utils/ledgerPressSources";
import { makeReplayCooldown, type ReplayEvidence } from "../src/utils/replayCooldown";
import { stackProvider, stackRoundOf } from "../src/utils/stackReadiness";
import { PATCH_1215_GOLIVE_EPOCH_MS } from "../src/utils/talents";
import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

const NOW = Date.UTC(2026, 11, 28);
const HERO = "Player-hero";
const SACRIFICE = "6940";
const QUEEN = "228049";
const SHIELD = "228050";
const WINDS = "384352";
// the talent node of Blessing of Sacrifice
const SACRIFICE_NODE = { id1: 81614, id2: 102602, count: 1 };

beforeAll(ensureAnalysisData);
afterEach(() => setActionStack("off"));

type Row = [event: "on" | "off" | "cast", id: string, atS: number];
const KIT = {
  [SACRIFICE]: [CombatUnitClass.Paladin, CombatUnitSpec.Paladin_Holy],
  [QUEEN]: [CombatUnitClass.Paladin, CombatUnitSpec.Paladin_Protection],
  [WINDS]: [CombatUnitClass.Shaman, CombatUnitSpec.Shaman_Enhancement],
} as const;

function roundOf(button: keyof typeof KIT, rows: Row[], start = NOW) {
  let line = 0;
  const numbered = <T>(e: T) => {
    Object.assign((e as { logLine: object }).logLine, { lineIndex: ++line });
    return e;
  };
  const at = (s: number) => Math.round(start + s * 1000);
  const [unitClass, spec] = KIT[button];
  const hero = makeUnit(HERO, {
    name: "Hero-Time",
    class: unitClass,
    spec,
    info: { teamId: "0", talents: [SACRIFICE_NODE], pvpTalents: button === QUEEN ? [QUEEN] : [] },
    spellCastEvents: rows.flatMap(([event, id, s]) =>
      event === "cast" ? [numbered(makeSpellCastEvent(id, at(s), HERO, HERO, HERO))] : [],
    ),
    auraEvents: rows.flatMap(([event, id, s]) =>
      event === "cast"
        ? []
        : [
            numbered(
              makeAuraEvent(
                event === "on" ? LogEvent.SPELL_AURA_APPLIED : LogEvent.SPELL_AURA_REMOVED,
                id,
                at(s),
                HERO,
                HERO,
                "BUFF",
              ),
            ),
          ],
    ),
  } as Parameters<typeof makeUnit>[1]);
  const combat = {
    startTime: start,
    endTime: start + 400_000,
    units: { [HERO]: hero },
    startInfo: {},
    rawLines: [],
  } as unknown as AtomicArenaCombat;
  return { hero, combat, at };
}

/** as the action stack asks: with every kind of evidence */
const replay = (r: ReturnType<typeof roundOf>, evidence: ReplayEvidence = { landings: true, castless: true }) =>
  makeReplayCooldown(r.combat, r.hero, undefined, undefined, undefined, evidence);
const live = (r: ReturnType<typeof roundOf>, id: string, evidence?: ReplayEvidence) => {
  const read = replay(r, evidence);
  return (s: number) => {
    const x = read(r.at(s), "live").find((b) => b.id === id);
    return x ? `${x.state}@${x.pressMs === null ? "-" : (x.pressMs - r.combat.startTime) / 1000}` : "unlisted";
  };
};
const stack = (r: ReturnType<typeof roundOf>, id: string) => {
  setActionStack("D");
  const round = stackRoundOf(r.combat);
  return (s: number) => {
    const a = stackProvider().cooldown(round, HERO, id, r.at(s), undefined);
    return a && `${a.state}${a.readyMs ? `@${(a.readyMs - r.combat.startTime) / 1000}` : ""}`;
  };
};

describe("不写施放行的按键:一张清单", () => {
  const ledger = readFileSync(
    new URL("../src/utils/cooldowns.ts", import.meta.url).pathname,
    "utf8",
  );
  /** what the ledger's code and its list of sources, or the list and the two
   * tables, disagree on */
  const gaps = (code: string, sources: typeof LEDGER_PRESS_SOURCES) => {
    const taken = /const rawCasts: ICooldownCast\[\] = \[([^\]]*)\]/
      .exec(code)![1]!
      .match(/\w+/g)!;
    const priced = Object.values(sources).flatMap((x) => x.buttons);
    const said = [...Object.keys(CASTLESS_PRESSES), ...Object.keys(CASTLESS_NO_SPEND)];
    const only = (a: readonly string[], b: readonly string[]) => a.filter((x) => !b.includes(x));
    return [
      ...only(taken, Object.keys(sources)),
      ...only(Object.keys(sources), taken),
      ...only(priced, said),
      ...only(said, priced),
    ];
  };
  it("台账认按键的每个来源、每个键,要么进清单,要么写明为什么不扣", () => {
    expect(gaps(ledger, LEDGER_PRESS_SOURCES)).toEqual([]);
    expect(new Set([...Object.keys(CASTLESS_PRESSES), ...Object.keys(CASTLESS_NO_SPEND)]).size).toBe(
      Object.keys(CASTLESS_PRESSES).length + Object.keys(CASTLESS_NO_SPEND).length,
    );
  });
  it("只在台账里加一种恢复,或给已有的来源加一个键,这条检查就红", () => {
    expect(gaps(ledger.replace("...cocoonRawCasts,", "...cocoonRawCasts, ...newRawCasts,"), LEDGER_PRESS_SOURCES)).toEqual(["newRawCasts"]);
    const { auraRawCasts } = LEDGER_PRESS_SOURCES;
    expect(
      gaps(ledger, {
        ...LEDGER_PRESS_SOURCES,
        auraRawCasts: { buttons: [...auraRawCasts!.buttons, "1"] },
      }),
    ).toEqual(["1"]);
  });

  it.each([
    [SACRIFICE, SACRIFICE, 1.5, /^down@/],
  ] as const)("%s 没有施放行:配对时限过去才算按过,之前说不知道", (id, evidence, waitS, then) => {
    const r = roundOf(id, [
      ["on", evidence, 100],
      ["off", evidence, 110],
    ]);
    expect(castlessPressesMs(r.hero, id, r.combat.startTime, r.combat.endTime)).toEqual([r.at(100)]);
    const [read, ask] = [live(r, id), stack(r, id)];
    expect(read(99)).not.toContain("on-cooldown");
    // (the stack asks from before the millisecond's own rows)
    for (const s of [100.001, 100 + waitS]) {
      expect(read(s), String(s)).not.toMatch(/on-cooldown|ready/);
      expect(ask(s), String(s)).toBe("unknown");
    }
    expect(read(100 + waitS + 0.001)).toBe("on-cooldown-modeled@100");
    expect(ask(100 + waitS + 0.001)).toMatch(then);
  });

  it("牺牲祝福:增益先到、施放行后到,按施放行算,施放行之前不说没好", () => {
    const r = roundOf(SACRIFICE, [
      ["on", SACRIFICE, 100],
      ["cast", SACRIFICE, 100.02],
      ["off", SACRIFICE, 112],
    ]);
    const [read, ask] = [live(r, SACRIFICE), stack(r, SACRIFICE)];
    expect(read(100.01)).not.toContain("on-cooldown");
    expect(read(100.02)).toBe("on-cooldown-modeled@100.02");
    expect(ask(100.01)).not.toMatch(/^down/);
    expect(ask(100.02)).not.toMatch(/^down/);
    expect(ask(100.021)).toMatch(/^down@/);
  });

  it("已经转好以后又出现增益:等施放行的那段说不知道,不说好了", () => {
    const r = roundOf(SACRIFICE, [
      ["on", SACRIFICE, 10],
      ["off", SACRIFICE, 22],
      ["on", SACRIFICE, 300],
      ["cast", SACRIFICE, 301.4],
    ]);
    const read = live(r, SACRIFICE);
    expect(read(299)).toBe("ready-modeled@10");
    expect(read(300)).toBe("unknown@10");
    expect(read(301.3)).toBe("unknown@10");
    expect(read(301.4)).toBe("on-cooldown-modeled@301.4");
  });

  it("被遗忘的女王护卫:金色瓦格里的礼物低血触发的那次不是按键,谁都不凭它扣", () => {
    // 两次充能都按掉以后 1.9 秒照样触发,离上一次不到 6 秒的内置间隔
    const r = roundOf(QUEEN, [
      ["on", "393879", 100],
      ["on", QUEEN, 100],
      ["on", SHIELD, 100.25],
    ]);
    const [read, ask] = [live(r, QUEEN), stack(r, QUEEN)];
    for (const s of [99, 100.001, 103.001, 150])
      expect(read(s), String(s)).not.toContain("on-cooldown");
    expect(ask(103.001)).toBe(ask(99));
    expect(castlessMarkerAt(r.hero, QUEEN, r.at(100))).toBe("trigger");
  });

  it("女王的标记旁边既没有施放行也没有礼物:说不清,不当按键,也不说好了", () => {
    const r = roundOf(QUEEN, [
      ["cast", QUEEN, 5],
      ["on", QUEEN, 5.02],
      ["on", QUEEN, 390],
    ]);
    expect(castlessMarkerAt(r.hero, QUEEN, r.at(5.02))).toBe("press");
    expect(castlessMarkerAt(r.hero, QUEEN, r.at(390))).toBe("unexplained");
    // (回放默认不列这个键,指名问)
    const at = (x: typeof r, s: number) =>
      makeReplayCooldown(x.combat, x.hero, (id) => id === QUEEN, undefined, undefined, { castless: true })(
        x.at(s),
        "live",
      ).find((b) => b.id === QUEEN)?.state;
    expect(at(r, 389)).toBe("ready-modeled");
    expect(at(r, 391)).toBe("unknown");
    expect(stack(r, QUEEN)(391)).toBe("unknown");
    // 旁边有礼物就是确认的触发,照样说好了
    const given = roundOf(QUEEN, [
      ["cast", QUEEN, 5],
      ["on", QUEEN, 390],
      ["on", "393879", 390.02],
    ]);
    expect(at(given, 391)).toBe("ready-modeled");
  });

  it("本回合先有写出来的一次:后来的增益台账不算按键,这里说不知道,配对窗过去也不说好了", () => {
    const r = roundOf(SACRIFICE, [
      ["cast", SACRIFICE, 10],
      ["on", SACRIFICE, 10],
      ["off", SACRIFICE, 22],
      ["on", SACRIFICE, 200],
    ]);
    expect(castlessPressesMs(r.hero, SACRIFICE, r.combat.startTime, r.combat.endTime)).toEqual([]);
    const read = live(r, SACRIFICE);
    expect(read(199)).toBe("ready-modeled@10");
    for (const s of [200, 201.4, 210]) expect(read(s), String(s)).toBe("unknown@10");
    // 就算那次真是按键,冷却也转完了
    expect(read(390)).toBe("ready-modeled@10");
  });

  it("前面写过一次,后来增益先到、施放行 1.4 秒后才到:中间两个读者都不说好了", () => {
    const r = roundOf(SACRIFICE, [
      ["cast", SACRIFICE, 10],
      ["on", SACRIFICE, 10],
      ["off", SACRIFICE, 22],
      ["on", SACRIFICE, 300],
      ["cast", SACRIFICE, 301.4],
    ]);
    const [read, ask] = [live(r, SACRIFICE), stack(r, SACRIFICE)];
    expect(read(299.9)).toBe("ready-modeled@10");
    for (const s of [300.001, 301.399]) {
      expect(read(s), String(s)).toBe("unknown@10");
      expect(ask(s), String(s)).toBe("unknown");
    }
    expect(read(301.4)).toBe("on-cooldown-modeled@301.4");
  });

  it("毁灭之风:只在增益能代表按键的旧版本日志上算", () => {
    const rows: Row[] = [["on", "466772", 100]];
    const old = roundOf(WINDS, rows, PATCH_1215_GOLIVE_EPOCH_MS - 30 * 86_400_000);
    expect(live(old, WINDS)(100)).not.toContain("on-cooldown");
    expect(live(old, WINDS)(101.501)).toBe("on-cooldown-modeled@100");
    expect(live(roundOf(WINDS, rows), WINDS)(101.501)).not.toContain("on-cooldown");
  });

  it("毁灭之风旧日志:旁边有施放行就按施放行,不算两次", () => {
    const r = roundOf(
      WINDS,
      [
        ["cast", WINDS, 100],
        ["on", "466772", 100.03],
        ["on", "466772", 170],
        ["cast", WINDS, 170.03],
      ],
      PATCH_1215_GOLIVE_EPOCH_MS - 30 * 86_400_000,
    );
    const read = live(r, WINDS);
    expect(read(102)).toBe("on-cooldown-modeled@100");
    expect(read(170.01)).toBe("unknown@100");
    expect(read(172)).toBe("on-cooldown-modeled@170.03");
  });

  const BEFORE = PATCH_1215_GOLIVE_EPOCH_MS - 30 * 86_400_000;
  it.each([
    ["施放行先到", ["cast", "114051", 100], ["on", "466772", 100]],
    ["增益先到", ["on", "466772", 100], ["cast", "114051", 100.02]],
  ] as Array<[string, Row, Row]>)("毁灭之风旧日志:升腾带来的那个增益不是按键(%s)", (_, a, b) => {
    const r = roundOf(WINDS, [a, b], BEFORE);
    const [read, ask] = [live(r, WINDS), stack(r, WINDS)];
    for (const s of [100.03, 101.6, 120]) {
      expect(read(s), String(s)).not.toContain("on-cooldown");
      expect(ask(s), String(s)).not.toMatch(/^down/);
    }
    // 旁边真按了毁灭之风,照扣
    const both = roundOf(WINDS, [a, b, ["cast", WINDS, 100.5]], BEFORE);
    expect(live(both, WINDS)(103)).toBe("on-cooldown-modeled@100.5");
  });

  it("毁灭之风:日期落在改动两侧都有可能的那一段,不当按键,也不说好了", () => {
    const r = roundOf(
      WINDS,
      [["cast", WINDS, 10], ["on", "466772", 200]],
      PATCH_1215_GOLIVE_EPOCH_MS - 3_600_000,
    );
    const read = live(r, WINDS);
    expect(read(199)).toBe("ready-modeled@10");
    expect(read(202)).toBe("unknown@10");
  });

  it("毁灭之风旧日志:施放行和 1.4 秒后的增益是同一次,回顾读法也只数一次", () => {
    const r = roundOf(WINDS, [["cast", WINDS, 100], ["on", "466772", 101.4]], BEFORE);
    const read = replay(r);
    const seen = new Set<number | null>();
    for (let s = 0; s < 399; s++)
      seen.add(read(r.at(s), "review").find((x) => x.id === WINDS)?.pressMs ?? null);
    expect([...seen].filter((ms) => ms !== null)).toEqual([r.at(100)]);
  });

  it("产品自己的读法不带这些证据:只扣从不写施放行的两个键", () => {
    const r = roundOf(SACRIFICE, [["on", SACRIFICE, 100], ["off", SACRIFICE, 112]]);
    expect(live(r, SACRIFICE)(110)).toBe("on-cooldown-modeled@100");
    expect(live(r, SACRIFICE, {})(110)).toBe("unknown@-");
    expect(Object.entries(CASTLESS_PRESSES).flatMap(([id, x]) => (x.rowWithinPairs ? [] : [id]))).toEqual(["5384", "206803"]);
  });
});
