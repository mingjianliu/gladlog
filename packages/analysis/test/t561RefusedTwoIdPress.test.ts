/**
 * Pipeline T561 (GH #268 J3, c3b9a3ae r1 D1): Typhoon went out at 1:06.777
 * as 61391, and 80 ms later the button's other id 132469 was refused "Not
 * yet recovered" — a key repeat of a spell that DID go out. The stayed-in
 * row's `refusedPresses` listed "Typhoon +6.8s (not ready yet)" as a spell
 * that never went out. One press under two ids is one spell
 * (`pressIdsMatch`), in every reader of "did this spell go out".
 */
import { LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import {
  refusedNeverWentOut,
  rejectedPressesAfterKick,
} from "../src/analysis/candidateFindings";
import { dropKeyRepeatRejects } from "../src/analysis/candidates/shared";
import { ensureAnalysisData } from "../src/data/ensure";
import { pressIdsMatch } from "../src/utils/castPress";
import type { CastFailedEvent } from "../src/utils/rawStreams";

beforeAll(async () => {
  await ensureAnalysisData();
});

const START = 1_000_000;
const success = (spellId: string, spellName: string, tS: number) => ({
  spellId,
  spellName,
  logLine: {
    event: LogEvent.SPELL_CAST_SUCCESS,
    timestamp: START + tS * 1000,
  },
});
const failed = (
  spellId: number,
  spellName: string,
  tSeconds: number,
): CastFailedEvent => ({
  tSeconds,
  unitGuid: "owner",
  spellId,
  spellName,
  reason: "Not yet recovered",
});

describe("T561:一次按键两个 id(台风 132469 / 61391)", () => {
  it("pressIdsMatch:同 id、同英文名、override 变体算同一按键;不同技能不算", () => {
    expect(pressIdsMatch("61391", "61391")).toBe(true);
    expect(pressIdsMatch("132469", "61391")).toBe(true);
    expect(pressIdsMatch("61391", "132469")).toBe(true);
    // The Hunt's override button Predator's Wake, both ways
    expect(pressIdsMatch("1259431", "1246167")).toBe(true);
    expect(pressIdsMatch("1246167", "1259431")).toBe(true);
    expect(pressIdsMatch("132469", "1850")).toBe(false); // Dash
  });

  it("refusedPresses:台风 61391 出手后 80 ms 的 132469 被拒不算没出手;同段里没出手的冲刺照列", () => {
    const owner = {
      id: "owner",
      spellCastEvents: [success("61391", "Typhoon", 66.777)],
    };
    const refused = refusedNeverWentOut(
      owner,
      [failed(132469, "Typhoon", 66.857), failed(1850, "Dash", 61.4)],
      START,
      60,
      70,
    );
    expect(refused.map((f) => f.spellName)).toEqual(["Dash"]);
  });

  it("kick-eaten 的按键重复:成功后 0.3 s 内另一个 id 的「尚未就绪」也是重复按键", () => {
    const kept = dropKeyRepeatRejects(
      [failed(132469, "Typhoon", 66.857), failed(132469, "Typhoon", 67.2)],
      [{ spellId: "61391", tSeconds: 66.777 }],
    );
    expect(kept.map((f) => f.tSeconds)).toEqual([67.2]);
  });
  it("排名证据:被拒后 171 ms 以覆盖变体放出,算放出前的预按(codex -1 建议)", () => {
    // 1215 c2499dca: Power Word: Shield 17 refused 32.525, Void Shield
    // 1253593 out 32.696
    const k = { atSeconds: 30 };
    const raw = {
      available: true,
      manaSamples: [],
      castFailed: [failed(17, "Power Word: Shield", 32.525)],
    };
    const casts = [{ spellId: "1253593", tSeconds: 32.696 }];
    expect(
      rejectedPressesAfterKick(k, "owner", {
        rawStreams: raw,
        ownerCasts: casts,
      }),
    ).toEqual([]);
  });
});
