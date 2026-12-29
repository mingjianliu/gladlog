import { DECISION_PREFIX, decisionLines } from "@gladlog/analysis/src/analysis/decisionNotes";
import {
  HEAL_ROWS_PER_SPELL,
  OBSERVED_RESPONSES,
  observedHealRows,
  responseDecisions,
} from "@gladlog/analysis/src/analysis/responseDecisions";
import type { CandidateEvent } from "@gladlog/analysis/src/analysis/types";
import type { AtomicArenaCombat } from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import { makeHealEvent, makeUnit } from "../../analysis/test/ported/testHelpers";
import { validEntry } from "../src/ab/archiveSchema";
import { checkObservedResponseSampling } from "../src/quality/promptQualityCheck";

const line = (...parts: string[]) =>
  DECISION_PREFIX + JSON.stringify(["cd-hoarded:P5:P2:126", OBSERVED_RESPONSES + parts.join("; ")]);
const row = (at: number, hp: number, label = "", spell = "Healing Wave") =>
  `${spell} heal by P5 on P2 at ${at}s (+${hp} HP${label})`;
const of = (role: string, n: number) => `, ${role} of ${n} landed in this window`;
const unlisted = (n: number) =>
  `sample only, ${n} more landed heal${n === 1 ? "" : "s"} on P2 in this window ${n === 1 ? "is" : "are"} not listed`;

describe("应对证据的治疗行：首笔、最大一笔与抽样说明自洽", () => {
  it("没有抽样的整组、标清的抽样、无关的证据行都通过", () => {
    expect(checkObservedResponseSampling([
      line(row(124.971, 239395), "Eternal Flame heal by P2 on P2 at 126.07s (+108390 HP)", row(126.272, 205069), row(127.923, 291632)),
      line(row(124.6, 50000, of("first", 5)), row(126.272, 70000), row(127.923, 291632, of("largest", 5)), unlisted(2)),
      line(row(124.6, 300000, of("first and largest", 4)), unlisted(3)),
      line("Holy Shock rejected at 47.837s (target not in line of sight; target unknown)"),
      line("no heal row listed, 1 heal landed on P2 in this window"),
      line("Lifebloom tick by P5 on P2 at 125s (+10 HP, first of 4 landed in this window)", "Lifebloom tick by P5 on P2 at 126.07s (+15 HP)",
        "Lifebloom heal by P5 on P2 at 127.2s (+100 HP, largest of 4 landed in this window)", unlisted(1)),
      DECISION_PREFIX + JSON.stringify(["kick-eaten:P5:17", "Active friendly effects at this interrupt: Avenging Wrath [teammate]"]),
      "  - id=cd-hoarded:P5:P2:126 type=cd-hoarded",
    ])).toEqual([]);
  });

  it("解析与产出同一套文法", () => {
    expect(observedHealRows(line(row(1, 2))) ).toBeUndefined();
    const read = observedHealRows(OBSERVED_RESPONSES + [row(124.6, 50000, of("first", 5)), "Riptide tick by P5 on P2 at 125s (+7 HP)", unlisted(1)].join("; "));
    expect(read).toEqual({
      rows: [
        { spell: "Healing Wave", tick: false, source: "P5", recipient: "P2", atS: 124.6, hp: 50000, landed: 5, first: true, largest: false },
        { spell: "Riptide", tick: true, source: "P5", recipient: "P2", atS: 125, hp: 7, first: false, largest: false },
      ],
      unlisted: 1,
      noRowListed: false,
      countClauses: 1,
      unread: [],
    });
  });

  it.each([
    ["最大一笔被标成首笔，前面还列着更早的一笔", [row(124.6, 50000), row(127.923, 291632, of("first and largest", 5)), unlisted(3)], "an earlier row is listed"],
    ["标成最大的一笔不是所列里最大的", [row(124.6, 50000, of("first", 5)), row(126, 900000), row(127.923, 291632, of("largest", 5)), unlisted(2)], "a larger row is listed"],
    ["抽样只标了最大，没有首笔", [row(127.923, 291632, of("largest", 5)), unlisted(4)], "exactly one first and one largest"],
    ["标了抽样却没有未列出的笔数", [row(124.6, 50000, of("first", 5)), row(127.923, 291632, of("largest", 5))], "unlisted count is absent"],
    ["未列出的笔数比标签漏掉的还少", [row(124.6, 50000, of("first", 5)), row(127.923, 291632, of("largest", 5)), unlisted(2)], "labels leave 3 landed heals out"],
    ["同一组两个总笔数", [row(124.6, 50000, of("first", 5)), row(127.923, 291632, of("largest", 6)), unlisted(9)], "two landed counts"],
    ["标成抽样但其实全列出了", [row(124.6, 50000, of("first", 2)), row(127.923, 291632, of("largest", 2))], "labelled a sample of 2 but lists 2"],
    ["像治疗行却读不回来的片段", [row(124.6, 50000).replace("P5", "P5 the Brave")], "unreadable heal row"],
    ["只有笔数、没有任何治疗行，却写成抽样", [unlisted(3)], "a sample count with no heal row listed"],
    ["分号后缺空格，两行粘成一行", [row(125, 100) + ";" + row(126, 50, of("first and largest", 4)), unlisted(3)], "unreadable heal row"],
    ["单位名里夹了分号，治疗行被切断", ["Healing Wave heal by P5 on P2", "P3 at 125s (+100 HP)"], "unreadable heal row"],
    ["列着治疗行却写「一行都没列」", [row(125, 100, of("first and largest", 4)), "no heal row listed, 3 heals landed on P2 in this window"], "says no heal row is listed beside listed rows"],
    ["两句笔数并存", [row(125, 100, of("first and largest", 4)), "no heal row listed, 3 heals landed on P2 in this window", unlisted(3)], "2 count clauses"],
    ["超过每个技能的行数上限却没有标注", Array.from({ length: HEAL_ROWS_PER_SPELL + 1 }, (_, i) => row(120 + i, 10 + i)), "cap " + HEAL_ROWS_PER_SPELL],
  ])("%s → 判红", (_name, parts, needle) => {
    const fails = checkObservedResponseSampling([line(...parts)]);
    expect(fails.join("\n")).toContain(needle);
    expect(fails[0]).toMatch(/^line 1: observed-response heal rows of cd-hoarded:P5:P2:126: /);
  });

  it("产出方写的抽样说明原样过门，结构化证据过归档格式；改坏一个标注即判红", () => {
    const T0 = 1_000_000;
    const owner = makeUnit("Healer", { info: {} });
    const target = makeUnit("Paladin", {
      info: {},
      healIn: [[124.6, 50_000], [125.2, 60_000], [126.272, 70_000], [127.1, 80_000], [127.923, 291_632]].map(
        ([s, hp]) => ({ ...makeHealEvent(T0 + s! * 1000, "Healer", hp!), destUnitId: "Paladin", spellId: "77472" }),
      ),
    });
    const combat = {
      startTime: T0, endTime: T0 + 150_000,
      units: { [owner.id]: owner, [target.id]: target },
    } as unknown as AtomicArenaCombat;
    const event: CandidateEvent = { id: "cd-hoarded:126", type: "cd-hoarded", t: 126, unitNames: [], facts: { crisisUnit: "Paladin" } };
    const [seen] = responseDecisions(combat, owner, [event]);
    const lines = decisionLines([{ ...event, decisionNotes: [seen!.note], decisionEvidence: seen!.evidence }]);
    expect(observedHealRows(seen!.note)).toMatchObject({ rows: [{ first: true, landed: 5 }, {}, { largest: true }], unlisted: 2 });
    expect(checkObservedResponseSampling(lines)).toEqual([]);
    expect(validEntry({ id: event.id, decisionEvidence: seen!.evidence })).toBe(true);
    expect(validEntry({ id: event.id, decisionEvidence: [{ ...seen!.evidence[0], first: false }] })).toBe(false);
    expect(validEntry({ id: event.id, decisionEvidence: [{ kind: "healsUnlisted", recipient: "Paladin" }] })).toBe(false);
    expect(checkObservedResponseSampling(lines.map((l) => l.replace("2 more landed heals", "1 more landed heals")))).toHaveLength(1);
    expect(checkObservedResponseSampling(lines.map((l) => l.replace("HP, first of 5", "HP, largest of 5")))).not.toEqual([]);
  });

  it("爆发应对窗口内保护的四类证据过归档格式，多一个字段即拒", () => {
    const evidence = [
      { kind: "absorb", spellId: "116849", recipient: "P6", hp: 198751, source: "P2", fromS: 254.429, toS: 266.425 },
      { kind: "absorb", spellId: "387847", recipient: "P6", hp: 11038 },
      { kind: "ownPress", spellId: "212295", unit: "P6", atS: 272.506 },
      { kind: "ownPress", spellId: "452930", unit: "P6", atS: 274.083, afterWindowMs: 83 },
      { kind: "reflect", spellNames: ["Starsurge"], caster: "P5", reflector: "P6", timesS: [273.124, 273.883] },
      { kind: "healsLanded", recipient: "P6", count: 10, hp: 61398, sources: [{ source: "P2", count: 10, hp: 61398 }] },
    ];
    expect(validEntry({ id: "slow-defensive-response:P2:266", decisionEvidence: evidence })).toBe(true);
    for (const row of evidence)
      expect(validEntry({ id: "x", decisionEvidence: [{ ...row, extra: 1 }] }), row.kind).toBe(false);
    expect(validEntry({ id: "x", decisionEvidence: [{ kind: "ownPress", spellId: "1", unit: "P6" }] })).toBe(false);
    for (const bad of [{}, { spellNames: [] }, { spellNames: [""] }, { spellNames: ["Starsurge", "  "] }, { spellId: "1" }])
      expect(validEntry({ id: "x", decisionEvidence: [{ kind: "reflect", caster: "P5", reflector: "P6", timesS: [1], ...bad }] })).toBe(false);
  });

  it("外援空档的三类证据过归档格式，多一个字段即拒", () => {
    const evidence = [
      { kind: "freeStretch", spellId: "204018", unit: "P6", fromS: 90.726, toS: 94.375, gcd: "on",
        casts: [{ spellId: "255937", atS: 91.762 }, { spellId: "156322", atS: 93.236, target: "P6" }], castsTotal: 2 },
      { kind: "ledgerReading", spellId: "204018", unit: "P6" },
      { kind: "ledgerReading", spellId: "6940", unit: "P6", lastUseS: 30.17, atLatest: true },
      { kind: "lateRejections", spellId: "204018", unit: "P6", deathS: 94.375,
        rows: [{ atS: 94.459, afterMs: 84, notReady: true }, { atS: 94.49, afterMs: 115 }] },
    ];
    expect(validEntry({ id: "external-unused:P6:P2:94", decisionEvidence: evidence })).toBe(true);
    for (const row of evidence)
      expect(validEntry({ id: "x", decisionEvidence: [{ ...row, extra: 1 }] }), row.kind).toBe(false);
    expect(validEntry({ id: "x", decisionEvidence: [{ ...evidence[0], gcd: "maybe" }] })).toBe(false);
  });
});
