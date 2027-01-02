// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { COMPUTED_COLUMNS, LOG_COLUMNS } from "@gladlog/analysis";
import { MATCH_FACTS_SCHEMA_VERSION } from "@gladlog/analysis/src/matchFacts/types";
import { afterEach, expect, it } from "vitest";

import type { MatchFacts } from "../shared/matchFacts";
import { momentDetails } from "./globalCoachDetail";
import { writeMatchFacts } from "./matchFactsFile";

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((r) => rmSync(r, { recursive: true, force: true })));

it("前后 5 秒:自己的施法、各方大招、控制、破控、死亡;我方血量从头到尾;没有事实的给 null", () => {
  const root = mkdtempSync(join(tmpdir(), "coach-detail-"));
  roots.push(root);
  const dir = join(root, "m");
  mkdirSync(dir);
  const rows: Record<string, unknown[][]> = {
    events: [
      [26_000, "cast_success", 0, 2, "585", null, null, 1],
      [27_000, "cast_success", 1, 2, "585", null, null, 2], // a teammate's filler
      [26_500, "aura_applied", 0, 2, "585", null, null, 3],
      [40_000, "cast_success", 0, 2, "585", null, null, 4],
    ],
    cooldownCasts: [[29_000, 2, "100", "Offensive", 90_000, null, 1, null, null, null]],
    ccReceived: [[28_500, 500, 2, "118", 1, "Full", "x", null, 0, null, null, null, 0]],
    ccBreaks: [[28_900, "118", 1, 2, 0, "585", 400, 5_500, 0]],
    deaths: [[31_000, 1], [60_000, 2]],
    samples: [
      [23_000, 1, 50, 100, 0, 0], [24_000, 1, 80, 100, 0, 0], [33_000, 1, 20, 100, 0, 0], [34_500, 1, 99, 100, 0, 0],
      [24_000, 2, 5, 100, 0, 0],
    ],
  };
  const tables = (cols: Record<string, readonly string[]>) =>
    Object.fromEntries(Object.entries(cols).map(([t, columns]) => [t, { columns, rows: rows[t] ?? [] }]));
  const player = (name: string, side: string, spec: string) => ({ id: name, name, player: true, side, owner: null, spec });
  writeMatchFacts(dir, {
    producer: { schema: MATCH_FACTS_SCHEMA_VERSION, prompt: 1, app: "1" }, matchId: "m", kind: "match", dropped: 0,
    rounds: [{
      roundId: "m", startMs: 0, endMs: 90_000, me: 0, errors: [],
      units: [player("Me", "me", "Holy Priest"), player("Mage", "ally", "Fire Mage"), player("Foe", "enemy", "Arms Warrior")],
      spells: { "118": ["Polymorph", ""], "585": ["Smite", ""], "100": ["Avatar", ""] },
      computed: tables(COMPUTED_COLUMNS), log: tables(LOG_COLUMNS),
    }],
  } as unknown as MatchFacts);
  const round = (matchId: string) => ({ roundId: matchId, matchId, roundIndex: 0, roundsInMatch: 1, matchStartMs: 0, spec: null });
  const [here, gone] = momentDetails({
    dirs: { m: dir },
    ledger: { rounds: [round("m"), round("gone")], players: [{ name: "Foe", spec: "" }, { name: "Mage", spec: "" }], me: ["Me"] },
    moments: [{ r: 1, tS: 28.9, label: "" }, { r: 2, tS: 1, label: "" }],
  });
  expect(here!.rows).toEqual([
    { tS: 26, who: "me(Holy Priest)", what: "cast", spell: "Smite", target: "{p1}(Arms Warrior)" },
    { tS: 28.5, who: "{p2}(Fire Mage)", what: "control", spell: "Polymorph", target: "{p1}(Arms Warrior)" },
    { tS: 28.9, who: "me(Holy Priest)", what: "broken", spell: "Polymorph", target: "{p1}(Arms Warrior)" },
    { tS: 29, who: "{p1}(Arms Warrior)", what: "cast", spell: "Avatar", target: "{p2}(Fire Mage)" },
    { tS: 31, who: "{p2}(Fire Mage)", what: "death", spell: null, target: null },
  ]);
  expect(here!.hp).toEqual([{ who: "{p2}(Fire Mage)", from: 80, to: 20 }]);
  expect(gone).toBeNull();
});
