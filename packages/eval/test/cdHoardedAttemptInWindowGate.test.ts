/**
 * Pipeline T565 (GH #225 E14): `checkCdHoardedAttemptInWindow` — a cd-hoarded
 * row's rejected presses lie inside the window the row states.
 */
import { describe, expect, it } from "vitest";

import { checkCdHoardedAttemptInWindow } from "../src/quality/promptQualityCheck";

const row = (facts: string) =>
  `  - id=cd-hoarded:P1:P2:44 type=cd-hoarded t=42s units=Me/Me facts={t=42, crisisUnit=Me, crisisHpPct=31, readyCds=Obsidian Scales, own=yes${facts}}`;

describe("checkCdHoardedAttemptInWindow (T565)", () => {
  it("flags the f19caa3b r0 shape: an attempt past the death-cut window", () => {
    const f = checkCdHoardedAttemptInWindow([
      row(
        ", attempted=pressed but rejected (client reason not translated×1), attemptedAt=+2.9s, freeAfterAttemptS=0.0, windowS=2.6",
      ),
      row(
        ", attempted=pressed but rejected (not ready×2), attemptedAt=+1.2…+3.3s, windowS=1.8",
      ),
    ]);
    expect(f).toHaveLength(2);
    expect(f[0]).toContain("attemptedAt=+2.9s");
  });

  it("passes attempts up to the window's end, before t, and a row with no window cut", () => {
    expect(
      checkCdHoardedAttemptInWindow([
        row(
          ", attempted=pressed but rejected (not ready×1), attemptedAt=+2.6s, windowS=2.6",
        ),
        row(
          ", attempted=pressed but rejected (not ready×2), attemptedAt=-1.4…-0.6s, windowS=0.3",
        ),
        row(
          ", attempted=pressed but rejected (not ready×1), attemptedAt=+4.8s",
        ),
        row(", windowS=1.4"),
      ]),
    ).toEqual([]);
  });
});
