/**
 * scan5 `kickPartReadAsControl` (T448): a `[CC NOT LANDED]` / `[CC AVOIDED?]`
 * line counts against a kick part's failed row only when it is that row's
 * own — its second, caster and miss type (codex 85-tk-L2-T448-1 #3: a second
 * pet's dodge of the stun stood in for, or was charged to, the first pet's
 * IMMUNE row).
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import { beforeAll, describe, expect, it } from "vitest";

import { run } from "../scripts/scan5/t448";

const KICK_PART = "347008";
const STUN = "89766";

interface IRow {
  spellId: string;
  pet: "petA" | "petB";
  missType: string;
  ms: number;
}

function scan(rows: IRow[], lines: string[]): number {
  let n = 0;
  const missesIn = rows.map((r) => ({
    spellId: r.spellId,
    // a French log: the scan reads the English name off the id
    spellName: "Lancer de hache",
    srcUnitId: r.pet,
    destUnitId: "p1",
    missType: r.missType,
    timestamp: r.ms,
    logLine: { event: "SPELL_MISSED", timestamp: r.ms },
  }));
  const victim = {
    id: "p1",
    name: "Victim",
    reaction: 1,
    auraEvents: [],
    missesIn,
  };
  const units = [
    victim,
    { id: "eA", name: "WarlockA", reaction: 2 },
    { id: "eB", name: "WarlockB", reaction: 2 },
    { id: "petA", name: "Felguard", reaction: 2, ownerId: "eA" },
    { id: "petB", name: "Felguard", reaction: 2, ownerId: "eB" },
  ];
  run({
    lines,
    units,
    players: [victim],
    pidOf: (name: string) =>
      ({ Victim: "1", WarlockA: "4", WarlockB: "5" })[name],
    start: 0,
    roundEndAt: 300_000,
    roundKey: "r0",
    bump: () => {},
    violate: () => n++,
  } as never);
  return n;
}

const line = (at: string, by: string, missType: string) =>
  `${at}  [CC NOT LANDED]   1(Victim) ← Axe Toss (by ${by}(Warlock${by === "4" ? "A" : "B"})'s pet) — logged ${missType}`;

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("scan5 kickPartReadAsControl", () => {
  it("打断部分被拒、写成控制没落地的行:违规", () => {
    expect(
      scan(
        [{ spellId: KICK_PART, pet: "petA", missType: "IMMUNE", ms: 44_050 }],
        [line("0:44", "4", "IMMUNE")],
      ),
    ).toBe(1);
  });

  it("同一施法者、同一秒、同一 miss 类型的眩晕行陈述了这行:不算", () => {
    expect(
      scan(
        [
          { spellId: KICK_PART, pet: "petA", missType: "IMMUNE", ms: 44_050 },
          { spellId: STUN, pet: "petA", missType: "IMMUNE", ms: 44_300 },
        ],
        [line("0:44", "4", "IMMUNE")],
      ),
    ).toBe(0);
  });

  it("另一只宠物的眩晕 DODGE 不替第一只的 IMMUNE 行开脱(codex #3 第一例)", () => {
    expect(
      scan(
        [
          { spellId: KICK_PART, pet: "petA", missType: "IMMUNE", ms: 44_050 },
          { spellId: STUN, pet: "petB", missType: "DODGE", ms: 44_800 },
        ],
        [line("0:44", "4", "IMMUNE")],
      ),
    ).toBe(1);
  });

  it("另一只宠物下一秒的正确 DODGE 行不算到第一只头上(codex #3 第二例)", () => {
    expect(
      scan(
        [
          { spellId: KICK_PART, pet: "petA", missType: "IMMUNE", ms: 44_050 },
          { spellId: STUN, pet: "petB", missType: "DODGE", ms: 45_100 },
        ],
        [line("0:45", "5", "DODGE")],
      ),
    ).toBe(0);
  });
});
