/**
 * Pipeline T623 (codex 85-tk-L2-T623-1 #3 / #4): the corpus table's binned
 * median takes both middle hits of an even count; the verifier's other-round
 * hits are read by the shared attack key (`refusedHitKey`).
 */
import { LogEvent } from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import { binnedMedian } from "../scripts/lib/binnedMedian";
import { archiveHitKey, roundHitsOf } from "../scripts/verify/rounds";

const R = 1.01;
const binsOf = (xs: number[]) => {
  const m = new Map<number, number>();
  for (const x of xs) {
    const b = Math.floor(Math.log(x) / Math.log(R));
    m.set(b, (m.get(b) ?? 0) + 1);
  }
  return m;
};

describe("binnedMedian", () => {
  it("an even count reads both middle hits (Blood Plague: 894 and 1,183 → ~1,038.5, not 890)", () => {
    const xs = [...Array(20).fill(500), 894, 1_183, ...Array(20).fill(2_000)];
    const m = binnedMedian(binsOf(xs), xs.length, R)!;
    expect(Math.abs(m - 1_038.5) / 1_038.5).toBeLessThan(0.006);
  });
  it("an odd count reads the middle hit", () => {
    const xs = [100, 200, 300, 400, 500];
    expect(Math.abs(binnedMedian(binsOf(xs), 5, R)! - 300) / 300).toBeLessThan(
      0.006,
    );
  });
});

describe("roundHitsOf", () => {
  it("keys landed hits by source, kind and spell; an absorb row is none", () => {
    const row = (event: LogEvent, spellId: string, amount: number) => ({
      srcUnitId: "R",
      spellId,
      amount,
      logLine: { event },
    });
    const hits = roundHitsOf({
      units: {
        X: {
          damageOut: [
            row(LogEvent.SPELL_DAMAGE, "100", -5_000),
            row(LogEvent.SPELL_PERIODIC_DAMAGE, "100", -900),
            row(LogEvent.SPELL_ABSORBED, "100", 4_000),
            row(LogEvent.SWING_DAMAGE_LANDED, "0", -3_000),
          ],
        },
      },
    });
    expect(
      hits.get(
        archiveHitKey({ srcUnitId: "R", kind: "direct", spellKey: "100" }),
      ),
    ).toEqual([5_000]);
    expect(
      hits.get(
        archiveHitKey({ srcUnitId: "R", kind: "periodic", spellKey: "100" }),
      ),
    ).toEqual([900]);
    expect(
      hits.get(archiveHitKey({ srcUnitId: "R", kind: "swing", spellKey: "" })),
    ).toEqual([3_000]);
  });
});
