/**
 * T487 (codex 85-tk-L9-T487-2 #2): the owner's <pvp_toolkit> reads a press
 * under a talent's variant id as a press of the ability (Fire Breath 382266
 * under Font of Magic → Scouring Flame's 357208). A hold of it cut short
 * (SPELL_EMPOWER_INTERRUPT) spent nothing and is no use of the tool.
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import {
  CombatUnitClass,
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { buildPlayerLoadout } from "../src/context/resourceSnapshot";
import type { IEnemyCDTimeline } from "../src/utils/enemyCDs";
import { makeUnit } from "./ported/testHelpers";

const T0 = 1_000_000;
const at = (s: number) => T0 + s * 1000;

beforeAll(async () => {
  await ensureAnalysisData();
});

const row = (event: string, t: number) => ({
  spellId: "382266",
  spellName: "Fire Breath",
  timestamp: at(t),
  srcUnitId: "p1",
  destUnitId: "e1",
  logLine: { event, timestamp: at(t), parameters: [] },
});

const toolkitOf = (cut: boolean): string => {
  const owner = Object.assign(
    makeUnit("p1", {
      name: "Player1",
      spec: CombatUnitSpec.Evoker_Devastation,
      class: CombatUnitClass.Evoker,
      reaction: CombatUnitReaction.Friendly,
      info: { pvpTalents: ["378438"] } as never,
      spellCastEvents: [row(LogEvent.SPELL_CAST_SUCCESS, 6)] as never,
    }),
    {
      empowerStarts: [row("SPELL_EMPOWER_START", 6)],
      empowerEnds: cut ? [] : [row("SPELL_EMPOWER_END", 7)],
      empowerInterrupts: cut ? [row("SPELL_EMPOWER_INTERRUPT", 6.1)] : [],
    },
  );
  const text = buildPlayerLoadout(owner, "Devastation Evoker", [], [], {
    players: [],
    alignedBurstWindows: [],
  } as unknown as IEnemyCDTimeline).text;
  return text.split("\n").find((l) => l.includes("<pvp_toolkit>")) ?? "";
};

describe("T487 — a cut variant-id hold is no use of the toolkit ability", () => {
  it("Font of Magic 下 Fire Breath(382266)蓄力被打断:Scouring Flame 仍是 [UNUSED]", () => {
    expect(toolkitOf(true)).toContain("[UNUSED]");
  });
  it("放出去的 382266 算用过 Scouring Flame", () => {
    const line = toolkitOf(false);
    expect(line).toContain("<pvp_toolkit>");
    expect(line).not.toContain("[UNUSED]");
  });
});
