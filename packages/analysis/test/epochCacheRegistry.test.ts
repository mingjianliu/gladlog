/**
 * Every module-level `WeakMap` of the package either drops what it holds when
 * a lazily loaded table comes in (`epochWeakMap`) or is listed here with why
 * it need not. A cache that is neither keeps serving what a unit read before
 * the talents were loaded (utils/epochCache.ts) — and nothing in its output
 * says so.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import { describe, expect, it } from "vitest";

const SRC = new URL("../src", import.meta.url).pathname;

const ROWS = "log rows or roster fields only";
const KEYED = "the epoch is in its fingerprint";
const TOKEN = "object identity, no reading";
const PLAIN: Readonly<Record<string, string>> = {
  "actionWindows/actionUnitPrefix.ts:rowLists": ROWS,
  "actionWindows/stackProvider.ts:frames": KEYED,
  "analysis/crisisDecisionPoints.ts:SAMPLE_CACHE": ROWS,
  "context/unitLabel.ts:tagsByIdMap": ROWS,
  "data/hasteRating.ts:eraCache": "the log's date",
  "utils/advancedActions.ts:arenaLeaveCutCache": ROWS,
  "utils/advancedActions.ts:hpReadingRowsCache": ROWS,
  "utils/advancedActions.ts:neitherScaleCache": ROWS,
  "utils/advancedActions.ts:sortedAdvancedActionsCache": ROWS,
  "utils/advancedActions.ts:staleMaxHpRowsCache": ROWS,
  "utils/arenaLeave.ts:CUT": ROWS,
  "utils/arenaLeave.ts:LOGGED": TOKEN,
  "utils/arenaLeave.ts:TOKENS": TOKEN,
  "utils/auraIntervals.ts:removedRowsCache": ROWS,
  "utils/auraIntervals.ts:spellRowMsCache": ROWS,
  "utils/auraRebroadcast.ts:auraBreakPairingCache": ROWS,
  "utils/auraSurelyUp.ts:selfCastersCache": ROWS,
  "utils/ccBreakAnalysis.ts:holderAsCaster": ROWS,
  "utils/ccTrinketAnalysis.ts:missRows": ROWS,
  "utils/ccTrinketAnalysis.ts:sanctuaryPairsCache": ROWS,
  "utils/charmedPlayer.ts:charmStrictSpansMemo": ROWS,
  "utils/charmedPlayer.ts:charmedSpansMemo": ROWS,
  "utils/combatMemo.ts:cache": KEYED,
  "utils/combatMemo.ts:tokens": TOKEN,
  "utils/combatMemo.ts:unitCache": "only for readers that use no lazy table",
  "utils/combatMemo.ts:values": KEYED,
  "utils/cooldownLifecycle.ts:timingsByCombat": ROWS,
  "utils/cooldowns.ts:DISPELS_OF": ROWS,
  "utils/cooldowns.ts:MAX_HP_OF_ACTIONS": ROWS,
  "utils/dispelReturn.ts:RUNS": ROWS,
  "utils/enemyCDs.ts:OWN_CAST_COMBAT": ROWS,
  "utils/losAnalysis.ts:timeOrderedCache": ROWS,
  "utils/offListPress.ts:rebroadcastFreeMemo": ROWS,
  "utils/openingHistory.ts:byLine": ROWS,
  "utils/openingHistory.ts:histories": ROWS,
  "utils/petPressedSaves.ts:saveOfPetCastCache": "generated spell data, in the bundle",
  "utils/petPresses.ts:rounds": "log rows, and save names the bundled spell data has",
  "utils/procTriggeredCast.ts:cache": ROWS,
  "utils/rawStreams.ts:FAILURES": ROWS,
  "utils/replayCooldown.ts:clockCache": ROWS,
  "utils/replayCooldown.ts:openMenus": KEYED,
  "utils/resourceAt.ts:bearingCache": ROWS,
  "utils/resourceAt.ts:debitCache": ROWS,
  "utils/resourceAt.ts:rawManaCache": ROWS,
  "utils/resourceAt.ts:statedCostCache": ROWS,
  "utils/resyncBatch.ts:appliedOnSelfCache": ROWS,
  "utils/rosterSide.ts:charmAppsCache": ROWS,
  "utils/roundLines.ts:sources": ROWS,
  "utils/stackReadiness.ts:heldCopies": TOKEN,
  "utils/stackReadiness.ts:roundOf": TOKEN,
  "utils/stackReadiness.ts:roundsOf": TOKEN,
  "utils/talents.ts:talentsOfCache": "COMBATANT_INFO tuples and the log's date",
  "utils/unitDeath.ts:removalTimesOf": ROWS,
};

const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? files(join(dir, e.name))
      : e.name.endsWith(".ts") && !e.name.endsWith(".test.ts")
        ? [join(dir, e.name)]
        : [],
  );

/** `file:name` of every declaration at column 0 that creates a WeakMap. */
function moduleLevelWeakMaps(): string[] {
  const out: string[] = [];
  for (const f of files(SRC)) {
    const text = readFileSync(f, "utf-8");
    for (const m of text.matchAll(
      /^(?:export )?(?:const|let) (\w+)[^;]*?=\s*new WeakMap\b/gm,
    ))
      out.push(`${relative(SRC, f).replaceAll("\\", "/")}:${m[1]}`);
  }
  return out.sort();
}

describe("模块级 WeakMap:要么随数据表版本作废,要么登记理由", () => {
  it("清单与源码一一对应(新增的先选 epochWeakMap 还是登记)", () => {
    expect(moduleLevelWeakMaps()).toEqual(Object.keys(PLAIN).sort());
  });
});
