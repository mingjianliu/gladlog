/**
 * Pipeline T527 (GH #226 item 39): scan5/t163 `externalSpanEndsEarly` reads
 * an external's aura start from its APPLIED / REFRESH row; when that row is
 * logged late, the press's own shield absorbing beside the press is the
 * fallback start.
 */
import { describe, expect, it } from "vitest";

import {
  AURA_START_LAG_MS,
  AURA_START_LEAD_MS,
  shieldAbsorbStartMs,
} from "../scripts/scan5/t163";

const T0 = 1_000_000;
const COCOON = "116849";
const absorb = (ms: number, spellId = COCOON, srcUnitId = "monk") => ({
  spellId,
  srcUnitId,
  timestamp: T0 + ms,
  logLine: { timestamp: T0 + ms },
});
const isCocoon = (id: string) => id === COCOON;
const byMonk = (r: { srcUnitId: string }) => r.srcUnitId === "monk";

describe("T527 外置光环的检查器备用起点:同期确证的吸收", () => {
  it("4a43b45a r0:施放 49.269 秒,49.449 秒起就在吸收 → 起点是第一条吸收", () => {
    const rows = [absorb(49_449), absorb(50_100), absorb(49_900)];
    expect(shieldAbsorbStartMs(rows, isCocoon, byMonk, T0 + 49_269)).toBe(
      T0 + 49_449,
    );
  });
  it("别的盾、别人的盾、窗口外的吸收都不算", () => {
    const at = T0 + 49_269;
    expect(
      shieldAbsorbStartMs(
        [
          absorb(49_449, "17"),
          absorb(49_449, COCOON, "other"),
          absorb(49_269 - AURA_START_LEAD_MS - 1),
          absorb(49_269 + AURA_START_LAG_MS + 1),
        ],
        isCocoon,
        byMonk,
        at,
      ),
    ).toBeUndefined();
    // the window's own edges count
    expect(
      shieldAbsorbStartMs(
        [absorb(49_269 + AURA_START_LAG_MS)],
        isCocoon,
        byMonk,
        at,
      ),
    ).toBe(at + AURA_START_LAG_MS);
  });
  it("没有任何吸收 → 没有备用起点(仍计缺行)", () => {
    expect(shieldAbsorbStartMs([], isCocoon, byMonk, T0)).toBeUndefined();
  });
});
