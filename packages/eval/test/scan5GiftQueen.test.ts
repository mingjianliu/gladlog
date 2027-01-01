import { ensureAnalysisData } from "@gladlog/analysis";
import { beforeAll, expect, it, vi } from "vitest";

import type { IRoundCtx } from "../scripts/scan5/ctx";
import { run } from "../scripts/scan5/giftQueen";

beforeAll(ensureAnalysisData);

it("rejects only a Queen press printed on the proc holder at the marker second", () => {
  const violate = vi.fn();
  const line = "0:30  [ENEMY DEF]   4(Paladin) (Protection): Guardian of the Forgotten Queen (immune, 4s)";
  const ctx = {
    owner: { reaction: 1 }, start: 0, bump: vi.fn(), violate,
    players: [{ id: "pal", reaction: 2, auraEvents: ["228049", "393879"].map(spellId => ({
      spellId, srcUnitId: "pal", destUnitId: "pal",
      logLine: { event: "SPELL_AURA_APPLIED", timestamp: 30001 },
    })) }],
    pidOf: () => "4",
    lines: [line.replace("4(", "5("), line.replace("0:30", "0:31")],
  };
  run(ctx as unknown as IRoundCtx);
  expect(violate).not.toHaveBeenCalled();
  ctx.lines.push(line);
  run(ctx as unknown as IRoundCtx);
  expect(violate).toHaveBeenCalledTimes(1);
});

it("requires the actual no-press tag and checks the holder on either side", () => {
  const violate = vi.fn();
  const bump = vi.fn();
  const unit = { id: "pal", reaction: 2, auraEvents: ["228049", "393879"].map(spellId => ({
    spellId, srcUnitId: "pal", destUnitId: "pal",
    logLine: { event: "SPELL_AURA_APPLIED", timestamp: 30001 },
  })) };
  const enemy = "0:30 [ENEMY DEF] 4(Paladin) (Protection): Guardian of the Forgotten Queen (immune, 4s)";
  const check = (id: string, reaction: number, lines: string[]) => run({
    owner: { id, reaction }, start: 0, bump, violate, players: [unit], pidOf: () => "4", lines,
  } as unknown as IRoundCtx);
  check("other", 1, [enemy + " [no press logged]"]);
  expect(violate).not.toHaveBeenCalled();
  expect(bump).toHaveBeenCalledWith("giftQueenSameMs");
  check("other", 1, [enemy + " (no press)"]);
  expect(violate).toHaveBeenCalledTimes(1);
  const lines = ["0:30 [YOU] [CD] Guardian of the Forgotten Queen",
    "0:30 [TEAM] [CD] 4 (Protection): Guardian of the Forgotten Queen",
    "0:30 [TEAM] [CD] 5 (Protection): Guardian of the Forgotten Queen"];
  check("pal", 2, lines);
  expect(violate).toHaveBeenCalledTimes(2);
  check("other", 2, lines);
  expect(violate).toHaveBeenCalledTimes(3);
});
