import {
  type AtomicArenaCombat,
  CombatUnitReaction,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { decisionReview } from "../src/analysis/decisionNotes";
import { responseDecisions } from "../src/analysis/responseDecisions";
import type { CandidateEvent } from "../src/analysis/types";
import { ensureAnalysisData } from "../src/data/ensure";
import {
  makeAuraEvent,
  makeDamageEvent,
  makeHealEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

const T0 = 1_000_000;
const at = (s: number) => T0 + Math.round(s * 1000);
const player = (name: string, overrides: Parameters<typeof makeUnit>[1] = {}) =>
  makeUnit(name, { info: {}, ...overrides });
const combat = (units: ICombatUnit[], end = 150): AtomicArenaCombat =>
  ({
    startTime: T0,
    endTime: at(end),
    units: Object.fromEntries(units.map((u) => [u.id, u])),
  }) as AtomicArenaCombat;
const heal = (s: number, id: string, src: string, dst: string, hp: number) => ({
  ...makeHealEvent(at(s), src, hp),
  destUnitId: dst,
  spellId: id,
});
const event = (
  type: string, t: number, facts: CandidateEvent["facts"],
): CandidateEvent => ({ id: `${type}:${t}`, type, t, unitNames: [], facts });
const fail = (tSeconds: number, spellId: number, reason: string) => ({
  tSeconds,
  unitGuid: "Healer",
  spellId,
  reason,
  spellName: String(spellId),
});

beforeAll(() => ensureAnalysisData());

describe("候选旁的实际回应", () => {
  it("记录实际治疗对象，失败按键的对象保留未知", () => {
    const owner = player("Healer");
    const target = player("Rogue", {
      healIn: [
        heal(48, "25914", "Healer", "Mage", 200_000),
        heal(49.871, "25914", "Healer", "Rogue", 116_024),
        heal(51.332, "156322", "Healer", "Rogue", 128_471),
        heal(51.5, "156322", "Other healer", "Rogue", 77_000),
        heal(52.001, "156322", "Healer", "Rogue", 180_000),
      ],
    });
    const item = event("cd-hoarded", 47, { crisisUnit: "Rogue" });
    const [out] = responseDecisions(combat([owner, target]), owner, [item], {
      available: true,
      castFailed: [
        fail(48.04, 20473, "目标不在视野中"),
        fail(48.351, 20473, "目标不在视野中"),
        fail(49.5, 156322, "目标不在视野中"),
        fail(52.5, 156322, "目标不在视野中"),
      ],
      manaSamples: [],
    });
    expect(out?.eventId).toBe(item.id);
    const attempts = out!.evidence.filter(e => e.kind === "refusal");
    expect(attempts).toHaveLength(3);
    expect(attempts.every(r => r.target === null && !r.later)).toBe(true);
    expect(attempts.some(r => r.reason === "lineOfSight")).toBe(true);
    expect(out?.note).toContain("Holy Shock heal by Healer on Rogue at 49.871s (+116024 HP)");
    expect(out?.note).toContain("Eternal Flame heal by Healer on Rogue at 51.332s (+128471 HP)");
    expect(out?.note.match(/target unknown/g)).toHaveLength(3);
    expect(out?.note).not.toMatch(/Mage|200000|Other healer|77[0]{3}|180000|52\.5s/);
  });

  it("可复盘同一危机的普通治疗和自疗，后来按键不混进危机窗口", () => {
    const owner = player("Healer", {
      spellCastEvents: [makeSpellCastEvent("108280", at(90.564), "", "", "Healer")],
    });
    const target = player("Warrior", {
      healIn: [
        heal(75.486, "77472", "Healer", "Warrior", 191_851),
        heal(76.836, "383104", "Warrior", "Warrior", 7538),
      ],
    });
    const item = event("cd-hoarded", 74, { crisisUnit: "Warrior", readyCds: "治疗之潮图腾" });
    item.factParts = { readyCds: { kind: "names", params: { items: ["Healing Tide Totem"] } } };
    const [out] = responseDecisions(combat([owner, target]), owner, [item], {
      available: true,
      castFailed: [fail(90.079, 108280, "Can't do that while frozen")],
      manaSamples: [],
    });
    expect(out?.note).toContain("Healing Wave heal by Healer on Warrior at 75.486s (+191851 HP)");
    expect(out?.note).toContain("Fueled by Violence heal by Warrior on Warrior");
    expect(out?.note).toContain("later Healing Tide Totem rejected at 90.079s");
    expect(out?.note).toContain("later Healing Tide Totem cast at 90.564s (outside this response window; cast target unknown)");
  });

  it("后来那次按键被拒的原因是「还没转好」时照实写，不写成没翻译（补充单 N10）", () => {
    const owner = player("Healer", {
      spellCastEvents: [makeSpellCastEvent("108280", at(90.564), "", "", "Healer")],
    });
    const target = player("Warrior", {
      healIn: [heal(75.486, "77472", "Healer", "Warrior", 191_851)],
    });
    const item = event("cd-hoarded", 74, { crisisUnit: "Warrior", readyCds: "治疗之潮图腾" });
    item.factParts = { readyCds: { kind: "names", params: { items: ["Healing Tide Totem"] } } };
    for (const reason of ["Not yet recovered", "尚未恢复"]) {
      const [out] = responseDecisions(combat([owner, target]), owner, [item], {
        available: true,
        castFailed: [fail(90.079, 108280, reason)],
        manaSamples: [],
      });
      expect(out?.note).toContain("later Healing Tide Totem rejected at 90.079s (not ready yet; target unknown)");
      expect(out?.note).not.toContain("not translated");
    }
    // a reason the product has no words for still says so
    const [other] = responseDecisions(combat([owner, target]), owner, [item], {
      available: true,
      castFailed: [fail(90.079, 108280, "No pockets to pick")],
      manaSamples: [],
    });
    expect(other?.note).toContain("(client reason not translated; target unknown)");
  });

  it("黑曜鳞片受益者由实际复制光环证明，按键的目的字段不够", () => {
    const owner = player("Healer", {
      spellCastEvents: [makeSpellCastEvent("363916", at(41), "Wrong target", "", "Healer")],
    });
    const item = event("external-unused", 45, { victim: "Hunter" });
    const noCopy = player("Hunter");
    expect(responseDecisions(combat([owner, noCopy]), owner, [item])).toEqual([]);
    const copied = player("Hunter", {
      auraEvents: [
        makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "363916", at(41.008), "Healer", "Hunter", "BUFF"),
      ],
    });
    const [out] = responseDecisions(combat([owner, copied]), owner, [item]);
    expect(out?.note).toContain("Obsidian Scales cast at 41s; ally copy applied to Hunter");
    expect(out?.note).not.toContain("Wrong target");
  });

  it("链接的受益人与损失者分别列出，覆盖区间独立记录", () => {
    const owner = player("Healer");
    const target = player("Warrior", {
      damageIn: [
        {
          ...makeDamageEvent(at(135.015), 119_332, "Warrior"),
          spellId: "98021", srcUnitId: "Totem",
        },
      ],
      auraEvents: [
        makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "325174", at(135.049), "Totem", "Warrior", "BUFF"),
        makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, "325174", at(135.833), "Totem", "Warrior", "BUFF"),
      ],
    });
    const units = [
      owner, target,
      makeUnit("Totem", { ownerId: "Healer" }),
      makeUnit("Unowned"),
      player("Rogue", {
        healIn: [
          heal(135.015, "98021", "Totem", "Rogue", 119_997),
          heal(135.015, "98021", "Unowned", "Rogue", 16_000),
          heal(136.019, "98021", "Totem", "Rogue", 379_302),
        ],
      }),
      player("Enemy", {
        reaction: CombatUnitReaction.Hostile,
        healIn: [heal(135.015, "98021", "Totem", "Enemy", 100)],
      }),
    ];
    const [out] = responseDecisions(combat(units), owner, [
      event("death", 142.6, { unit: "Warrior", side: "friendly" }),
    ]);
    expect(out?.evidence).toContainEqual({
      kind: "redistribution", atS: 135.015,
      transfers: [{unit: "Warrior", hp: -119332}, {unit: "Rogue", hp: 119997}],
      reduction: {recipient: "Warrior", fromS: 135.049, toS: 135.833},
    });
    expect(out?.note).toContain("Spirit Link redistribution at 135.015s (Warrior −119332 HP, Rogue +119997 HP)");
    expect(out?.note).toContain("separate observed damage-reduction aura on Warrior from 135.049s to 135.833s");
    expect(out?.note).not.toMatch(/Enemy|16000|379302/);
  });
});

// One success, one landed heal and one press are different facts. These
// rows only say when healing landed, never how fast anyone reacted.
describe("首笔到账与最大一笔分开", () => {
  const owner = () => player("Healer");
  const crisis = (t = 126) => event("cd-hoarded", t, { crisisUnit: "Paladin" });
  const run = (healIn: unknown[] | undefined, item = crisis(), o = owner()) =>
    responseDecisions(combat([o, player("Paladin", { healIn } as never)]), o, [item]);
  const waves = (largest = 291_632) => [
    heal(124.971, "77472", "Healer", "Paladin", 239_395),
    heal(126.07, "156322", "Paladin", "Paladin", 108_390),
    heal(126.272, "77472", "Healer", "Paladin", 205_069),
    heal(127.923, "77472", "Healer", "Paladin", largest),
  ];

  it("自疗后 202 ms 的那一笔留在证据里，最大一笔不冒充首笔", () => {
    const [out] = run(waves());
    const note = out!.note;
    const order = ["124.971s (+239395 HP)", "Eternal Flame heal by Paladin on Paladin at 126.07s", "126.272s (+205069 HP)", "127.923s (+291632 HP)"]
      .map((part) => note.indexOf(part));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    const times = out!.evidence.flatMap((e) => (e.kind === "heal" && e.source === "Healer" ? [e.atS] : []));
    expect(times).toEqual([124.971, 126.272, 127.923]);
    expect(note).not.toMatch(/first of|largest of|not listed/);
  });

  it("有治疗行时最终核对提醒：到账时刻不是按键或反应时间", () => {
    const item = crisis();
    const line = "Heal rows are when healing landed, not when a button was pressed";
    expect(decisionReview([item]).join("\n")).not.toContain(line);
    const [out] = run(waves(), item);
    expect(decisionReview([{ ...item, decisionEvidence: out!.evidence }]).join("\n")).toContain(line);
  });

  it("把最大一笔改小，首笔与 202 ms 那一笔不变", () => {
    for (const largest of [291_632, 1000]) {
      const note = run(waves(largest))[0]!.note;
      expect(note).toContain("Healing Wave heal by Healer on Paladin at 124.971s (+239395 HP)");
      expect(note).toContain("Healing Wave heal by Healer on Paladin at 126.272s (+205069 HP)");
    }
  });

  it("同一技能多于三笔时标明抽样：首笔、低点后的首笔、最大一笔和总笔数", () => {
    const [out] = run([
      heal(124.6, "77472", "Healer", "Paladin", 50_000),
      heal(125.2, "77472", "Healer", "Paladin", 60_000),
      heal(126.272, "77472", "Healer", "Paladin", 70_000),
      heal(127.1, "77472", "Healer", "Paladin", 80_000),
      heal(127.923, "77472", "Healer", "Paladin", 291_632),
    ]);
    expect(out!.note).toBe(
      "Observed responses — Healing Wave heal by Healer on Paladin at 124.6s (+50000 HP, first of 5 landed in this window); " +
      "Healing Wave heal by Healer on Paladin at 126.272s (+70000 HP); " +
      "Healing Wave heal by Healer on Paladin at 127.923s (+291632 HP, largest of 5 landed in this window); " +
      "sample only, 2 more landed heals on Paladin in this window are not listed",
    );
    expect(out!.evidence).toEqual([
      { kind: "heal", source: "Healer", recipient: "Paladin", spellId: "77472", atS: 124.6, tick: false, hp: 50_000, landed: 5, first: true },
      { kind: "heal", source: "Healer", recipient: "Paladin", spellId: "77472", atS: 126.272, tick: false, hp: 70_000, landed: 5 },
      { kind: "heal", source: "Healer", recipient: "Paladin", spellId: "77472", atS: 127.923, tick: false, hp: 291_632, landed: 5, largest: true },
      { kind: "healsUnlisted", recipient: "Paladin", count: 2 },
    ]);
  });

  it("首笔同时是最大一笔时只说一次", () => {
    const [out] = run([
      heal(124.6, "77472", "Healer", "Paladin", 300_000),
      heal(125.2, "77472", "Healer", "Paladin", 60_000),
      heal(125.4, "77472", "Healer", "Paladin", 60_000),
      heal(125.6, "77472", "Healer", "Paladin", 60_000),
    ]);
    expect(out!.note).toBe(
      "Observed responses — Healing Wave heal by Healer on Paladin at 124.6s (+300000 HP, first and largest of 4 landed in this window); " +
      "sample only, 3 more landed heals on Paladin in this window are not listed",
    );
  });

  it("真正较晚才到账的唯一一笔照原样列出，不加抽样字样", () => {
    const [out] = run([
      heal(126.07, "156322", "Paladin", "Paladin", 108_390),
      heal(127.923, "77472", "Healer", "Paladin", 291_632),
    ]);
    expect(out!.note).toBe(
      "Observed responses — Eternal Flame heal by Paladin on Paladin at 126.07s (+108390 HP); " +
      "Healing Wave heal by Healer on Paladin at 127.923s (+291632 HP)",
    );
  });

  it("只有施法成功、没有到账行，或没有治疗记录时不造治疗证据", () => {
    const caster = player("Healer", {
      spellCastEvents: [makeSpellCastEvent("77472", at(126.1), "Paladin", "Paladin", "Healer")],
    });
    expect(run([], crisis(), caster)).toEqual([]);
    expect(run(undefined, crisis(), caster)).toEqual([]);
  });

  it("全过量的零实收不算到账，也不计入未列出的笔数", () => {
    const [out] = run([
      { ...makeHealEvent(at(124.8), "Healer", 90_000, 90_000), destUnitId: "Paladin", spellId: "77472" },
      heal(127.923, "77472", "Healer", "Paladin", 291_632),
    ]);
    expect(out!.note).toBe("Observed responses — Healing Wave heal by Healer on Paladin at 127.923s (+291632 HP)");
  });

  it("其他来源和别的目标不进列表：队友的到账只计数，给别人的不计", () => {
    const [out] = run([
      heal(125, "77472", "Healer", "Mage", 400_000),
      heal(125.5, "2061", "Priest", "Paladin", 150_000),
      heal(127.923, "77472", "Healer", "Paladin", 291_632),
    ]);
    expect(out!.note).toBe(
      "Observed responses — Healing Wave heal by Healer on Paladin at 127.923s (+291632 HP); " +
      "sample only, 1 more landed heal on Paladin in this window is not listed",
    );
  });

  it("同名不同 id 的治疗按名字归一组：直接治疗和它的周期跳合计抽样", () => {
    const tick = (s: number, hp: number) => {
      const row = makeHealEvent(at(s), "Healer", hp);
      return {
        ...row, destUnitId: "Paladin", spellId: "33763",
        logLine: { ...row.logLine, event: LogEvent.SPELL_PERIODIC_HEAL },
      };
    };
    const [out] = run([tick(125, 10), tick(126.07, 15), tick(127, 20), heal(127.2, "33778", "Healer", "Paladin", 100)]);
    expect(out!.note).toBe(
      "Observed responses — Lifebloom tick by Healer on Paladin at 125s (+10 HP, first of 4 landed in this window); " +
      "Lifebloom tick by Healer on Paladin at 126.07s (+15 HP); " +
      "Lifebloom heal by Healer on Paladin at 127.2s (+100 HP, largest of 4 landed in this window); " +
      "sample only, 1 more landed heal on Paladin in this window is not listed",
    );
  });

  it("只有队友的治疗到账时也写出笔数，不当成没有治疗", () => {
    const [out] = run([heal(126.2, "2061", "Priest", "Paladin", 700)]);
    expect(out!.note).toBe("Observed responses — no heal row listed, 1 heal landed on Paladin in this window");
    expect(out!.evidence).toEqual([{ kind: "healsUnlisted", recipient: "Paladin", count: 1 }]);
  });

  it("同一毫秒按日志行序，数组倒着给也一样", () => {
    const a = heal(126.272, "77472", "Healer", "Paladin", 100);
    const b = heal(126.272, "61295", "Healer", "Paladin", 200);
    for (const healIn of [[a, b], [b, a]]) {
      const note = run(healIn)[0]!.note;
      expect(note).toContain("Healing Wave");
      expect(note).toContain("Riptide");
      expect(note.indexOf("Healing Wave")).toBeLessThan(note.indexOf("Riptide"));
    }
  });

  it("窗口两端含边界，差 1 ms 就不算", () => {
    const inside = run([
      heal(124.5, "77472", "Healer", "Paladin", 10),
      heal(131, "61295", "Healer", "Paladin", 20),
    ])[0]!.note;
    expect(inside).toContain("at 124.5s (+10 HP)");
    expect(inside).toContain("at 131s (+20 HP)");
    expect(run([
      heal(124.499, "77472", "Healer", "Paladin", 10),
      heal(131.001, "61295", "Healer", "Paladin", 20),
    ])).toEqual([]);
  });
});

describe("death healing totals alongside sampled rows", () => {
  it("counts all effective HP once by logged source, including the sample", () => {
    const owner = player("Mage", {
      healIn: [
        heal(118.533, "2061", "Priest", "Mage", 6),
        heal(118.534, "2061", "Priest", "Mage", 20),
        heal(127, "2061", "Priest", "Mage", 600),
        heal(127.5, "774", "Mage", "Mage", 15),
        heal(128, "774", "Pet", "Mage", 5),
        heal(129, "98021", "Priest", "Mage", 400),
        heal(129, "2061", "Priest", "Mage", 0),
        heal(129, "2061", "Priest", "Other", 800),
        heal(130.534, "2061", "Priest", "Mage", 30),
        heal(130.535, "2061", "Priest", "Mage", 700),
      ],
    });
    const [out] = responseDecisions(combat([owner, player("Priest")]), owner, [
      event("death", 130.534, { side: "friendly", unit: "Mage" }),
    ]);
    expect(out!.note).toContain("Effective healing on Mage from 118.534s to 130.534s including listed rows: 670 HP (Priest +650, Mage +15, other sources +5)");
    expect(out!.evidence).toContainEqual({
      kind: "healsUnlisted", recipient: "Mage", count: 4,
      totals: { fromS: 118.534, throughS: 130.534, hp: 670, bySource: [
        { source: "Priest", hp: 650 }, { source: "Mage", hp: 15 }, { hp: 5 },
      ] },
    });
  });

  it("does not misattribute an unidentified source when no rows were sampled", () => {
    const owner = player("Mage", { healIn: [heal(2, "774", "Pet", "Mage", 6)] });
    const [out] = responseDecisions(combat([owner]), owner, [
      event("death", 3, { side: "friendly", unit: "Mage" }),
    ]);
    expect(out!.note).toContain("no heal row listed, 1 heal landed");
    expect(out!.note).toContain("Effective healing on Mage from 0s to 3s including listed rows: 6 HP (other sources +6)");
  });
});
