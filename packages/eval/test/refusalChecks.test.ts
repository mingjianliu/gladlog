import { ensureAnalysisData } from "@gladlog/analysis";
import type { CombatUnitSpec } from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import { makeSpellCastEvent, makeUnit } from "../../analysis/test/ported/testHelpers";
import { refusalControl, siblingPress } from "../scripts/roundState/refusalChecks";

beforeAll(async () => {
  await ensureAnalysisData();
});

it("锁系要匹配技能、同一次打断及拒绝前后两个时点", () => {
  const u = makeUnit("actor", {});
  const lock = {
    id: "147362",
    line: 11812,
    school: "Nature",
    schoolMask: 8,
    from: 101,
    to: 3101,
    interruptedSpellId: "198898",
  };
  const at = { controls: [], dr: {}, casting: null, locks: [lock] };
  expect(refusalControl(u, "467307", at, at).locks).toEqual([lock]);
  expect(refusalControl(u, "115294", at, at).locks).toEqual([]);
  expect(refusalControl(u, "467307", at, { ...at, locks: [] }).locks).toEqual([]);
  expect(refusalControl(u, "467307", at, { ...at, locks: [{ ...lock, line: 11813 }] }).locks).toEqual([]);
});

it("同充能池的其他按钮只记前序上下文，保留专精例外与行序", () => {
  const actor = (id: string, spec: string) => {
    const unit = makeUnit("actor", {
      spec: spec as CombatUnitSpec,
      spellCastEvents: [makeSpellCastEvent(id, 5000, "actor", "actor", "actor")],
    });
    return { unit, presses: unit.spellCastEvents };
  };
  const a = actor("1241413", "65");
  expect(siblingPress(a, "275773", 5200, 3500, 6)).toMatchObject({ id: "1241413", ms: 5000 });
  expect(siblingPress(a, "275773", 5200, 3500, 6, 0)).toBeUndefined();
  expect(siblingPress(a, "275773", 4999, 3500, 6)).toBeUndefined();
  expect(siblingPress(a, "275773", 5200, 5000, 6)).toBeUndefined();
  expect(siblingPress(a, "275773", 11000, 3500, 6)).toBeUndefined();
  expect(siblingPress(actor("467307", "269"), "107428", 5200, 3500, 6)).toBeUndefined();
  expect(siblingPress(actor("467307", "270"), "107428", 5200, 3500, 6)).toBeDefined();
});
