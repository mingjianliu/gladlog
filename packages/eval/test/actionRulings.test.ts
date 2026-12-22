import { ensureAnalysisData } from "@gladlog/analysis";
import { disarmSpellIds } from "@gladlog/analysis/src/data/spellTags";
import { controlRestrictsSpell } from "@gladlog/analysis/src/utils/controlLifecycle";
import { ROOT_SPELL_IDS } from "@gladlog/analysis/src/utils/rootReachability";
import { beforeAll, expect, it } from "vitest";

import { makeUnit } from "../../analysis/test/ported/testHelpers";
import { medallionRemovesControl } from "../scripts/roundState/actionBreak";
import { timeStopAllowsLink } from "../scripts/roundState/actionRecipient";

beforeAll(async () => { await ensureAnalysisData(); }, 60000);

it("matches multiple Medallion controls separately from what they restrict", () => {
  for (const id of [...disarmSpellIds, ...ROOT_SPELL_IDS, "207777", "122", "118", "5782", "15487"])
    expect(medallionRemovesControl(id), id).toBe(true);
  for (const id of ["407028", "703", "378441", "116"])
    expect(medallionRemovesControl(id), id).toBe(false);
  const unit = makeUnit("player-1");
  expect(controlRestrictsSpell("122", unit, "17", false)).toBe(false);
  expect(controlRestrictsSpell("207777", unit, "17", false)).toBe(false);
  expect(controlRestrictsSpell("207777", unit, "163201", false)).toBe(true);
});

it("allows only Link redistribution during Time Stop", () => {
  expect(timeStopAllowsLink("98008", "378441")).toBe(true);
  expect(timeStopAllowsLink("774", "378441")).toBe(false);
  expect(timeStopAllowsLink("98008", "33786")).toBe(false);
});

it("keeps silence on Pain Suppression independent of Kidney Shot", () => {
  const priest = makeUnit("priest");
  expect(controlRestrictsSpell("408", priest, "33206", false)).toBe(false);
  expect(controlRestrictsSpell("15487", priest, "33206", false)).toBe(true);
});

it("does not extend fear removal to roots or give Shimmer the Blink control break", async () => {
  const { breakRemovesCc } = await import("@gladlog/analysis/src/data/ccBreakAbilities");
  expect(breakRemovesCc("18499", "5782")).toBe(true);
  expect(breakRemovesCc("18499", "122")).toBe(false);
  for (const cc of ["408", "122"]) {
    expect(breakRemovesCc("1953", cc)).toBe(true);
    expect(breakRemovesCc("212653", cc)).toBe(false);
  }
});
