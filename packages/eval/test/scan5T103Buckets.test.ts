/**
 * scan5/t103 `fadeOffset` buckets (T654, codex 85-tk-L11-T654-1 #2): a
 * press's length can put a fade more than 1.5 s early (an Ascendance pressed
 * for 15 s and removed after 10) — it has its own bucket, not 1.0..1.5s.
 */
import { describe, expect, it } from "vitest";

import { bucketOf, OUT_OF_TOTAL } from "../scripts/scan5/t103";

describe("scan5 fadeOffset buckets (T654)", () => {
  it("an offset above 1.5 s is `early >1.5s`, out of the total", () => {
    expect(bucketOf(1_500)).toBe("1.0..1.5s");
    expect(bucketOf(1_501)).toBe("early >1.5s");
    expect(bucketOf(5_000)).toBe("early >1.5s");
    expect(OUT_OF_TOTAL.has("fadeOffset|early >1.5s")).toBe(true);
  });
  it("the other buckets keep their bounds", () => {
    expect(bucketOf(-201)).toBe("late >0.2s");
    expect(bucketOf(50)).toBe("-0.2..0.05s");
    expect(bucketOf(1_000)).toBe("0.5..1.0s");
  });
});
