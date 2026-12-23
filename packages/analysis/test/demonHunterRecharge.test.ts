import { CombatUnitClass as Class, CombatUnitSpec as Spec, type ICombatUnit, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import { canonicalSpellId, chargeHistoryAt } from "../src/utils/cooldowns";
import { indexRecharge, recoveryEffects } from "../src/utils/replayRecharge";
import { makeAuraEvent, makeSpellCastEvent, makeUnit } from "./ported/testHelpers";

beforeAll(ensureAnalysisData);
const start = Date.UTC(2026, 11, 14);
const id = "Player-1";
const huntTalent = { id1: 110116, id2: 136617, count: 1 };
const havocTalent = { id1: 94912, id2: 117509, count: 1 };

function fixture(spec = Spec.DemonHunter_Devourer, selected = true) {
  const own = (button: string, ms: number, source = id) =>
    makeSpellCastEvent(button, start + ms, "Player-2", "Enemy", source) as unknown as ICombatUnit["spellCastEvents"][number];
  const active = own(spec === Spec.DemonHunter_Havoc ? "200166" : "1221150", 5000);
  const unit = makeUnit(id, {
    class: Class.DemonHunter,
    spec,
    info: {
      specId: Number(spec),
      equipment: [], pvpTalents: [],
      talents: selected ? [spec === Spec.DemonHunter_Havoc ? havocTalent : huntTalent] : [],
    },
    spellCastEvents: [active],
  });
  const read = (target: string, ms: number, line?: number, canonical = canonicalSpellId) =>
    indexRecharge(unit, unit, unit.spellCastEvents, start, canonical)(target)?.(
      [start + 2000, start + 3000], start + ms, 2, [], [], 90, line,
    )?.evidence ?? [];
  return { unit, active, own, read };
}

it("崩灭之星只回恶魔追击与掠食者尾迹的同一层，保留原始行和在途进度", () => {
  const { active, read } = fixture();
  const line = active.logLine.lineIndex!;
  expect(read("1246167", 5005)).toEqual([]);
  expect(read("1246167", 5006, line)).toEqual([]);
  expect(read("1246167", 5006, line + 1)).toMatchObject([
    { kind: "refund", source: "452415", lines: [line] },
  ]);
  const result = chargeHistoryAt([2, 3], 90, 2, 5.007, {
    reductions: recoveryEffects(read("1246167", 5007), start),
  });
  expect(result.charges).toBe(1);
  expect(result.nextRecharge).toBe(92);
  expect(read("1246167", 5007, undefined, id => id)).toEqual([]);
  expect(read("1259431", 5007)).toEqual([]);
  expect(read("1245483", 5007)).toEqual([]);
});

it("浩劫主动恶魔变形才重置真实献祭光环池的两层", () => {
  const f = fixture(Spec.DemonHunter_Havoc);
  const evidence = f.read("427917", 5006);
  expect(evidence).toMatchObject([{ kind: "reset", source: "452409", lines: [f.active.logLine.lineIndex] }]);
  const result = chargeHistoryAt([2, 3], 90, 2, 5.007, {
    reductions: recoveryEffects(evidence, start),
  });
  expect(result.charges).toBe(2);
  expect(result.nextRecharge).toBe(Infinity);
  expect(f.read("198013", 5006)).toEqual([]);
  f.unit.spellCastEvents = [f.own("162264", 5000)];
  expect(f.read("427917", 5006)).toEqual([]);
});

it("无选中天赋、他人施放和重报不调整耗用中的时钟", () => {
  expect(fixture(Spec.DemonHunter_Devourer, false).read("1246167", 5010)).toEqual([]);
  const f = fixture();
  f.unit.spellCastEvents = [f.own("1221150", 5000, "Player-2")];
  expect(f.read("1246167", 5010)).toEqual([]);
  f.unit.spellCastEvents = [f.active, f.own("1221150", 5001)];
  expect(f.read("1246167", 5010)).toHaveLength(1);
  f.unit.auraEvents = Array.from({ length: 6 }, (_, i) =>
    makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, String(910000 + i), start + 5004, id, id, "BUFF"),
  ) as typeof f.unit.auraEvents;
  expect(f.read("1246167", 5010)).toEqual([]);
});
