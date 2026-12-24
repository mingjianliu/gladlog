import { expect, it } from "vitest";

import { buildCastFlowLines, largestCastGap } from "../src/analysis/momentSnapshot";
import { isButtonPress } from "../src/utils/castCommitSpans";
import { isPassiveProcCast } from "../src/utils/cooldowns";
import { isNoPlayerPressRow } from "../src/utils/pressRow";
import { makeSpellCastEvent } from "./ported/testHelpers";

it("噬灭生成灵魂残片不算按键，不按本地化名称过滤收割", () => {
  const fragment = makeSpellCastEvent("1223412", 2350, "0000000000000000");
  const reap = makeSpellCastEvent("1226019", 2350, "enemy");
  const rows = [fragment, reap] as never[];
  expect(isButtonPress("1223412")).toBe(false);
  expect(isPassiveProcCast({ spellId: "1223412", spellName: "灵魂残片" })).toBe(true);
  expect(isPassiveProcCast({ spellId: "1226019", spellName: "Soul Fragment" })).toBe(false);
  expect(isNoPlayerPressRow(fragment as never, rows)).toBe(true);
  expect(isNoPlayerPressRow(reap as never, rows)).toBe(false);
});

it("同批多枚残片不打断操作空档，原始记录与主动施法均保留", () => {
  const rows = [
    makeSpellCastEvent("1241937", 1000, "0000000000000000"),
    makeSpellCastEvent("1223412", 4000, "0000000000000000"),
    makeSpellCastEvent("1223412", 4000, "0000000000000000"),
    makeSpellCastEvent("1226019", 7000, "enemy"),
  ];
  const unit = { name: "P", info: {}, spec: "1480", spellCastEvents: rows };
  const combat = { startTime: 0, units: { player: unit } };
  expect(largestCastGap(unit, 0, 8, 0)).toEqual({ fromT: 1, toT: 7, gapS: 6 });
  const flow = buildCastFlowLines(combat, 0, 8);
  expect(flow).toHaveLength(2);
  expect(flow[0]).toContain("1241937");
  expect(flow[1]).toContain("1226019");
  expect(rows.map(row => row.spellId)).toEqual(["1241937", "1223412", "1223412", "1226019"]);
});
