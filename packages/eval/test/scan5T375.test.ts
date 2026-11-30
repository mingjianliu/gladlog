/**
 * scan5/t375 ccCastCasterLabel pairs each `[CC CAST]` row with one landing:
 * the earliest second's in reach, the one naming the row's caster among
 * those (codex 85-tk-L7-T375-1 #12; 85-tk-L7-T375-2 #5 — a mislabelled
 * 1:06 scream took the 1:07 landing that named its label's caster, and the
 * wrong label went unseen).
 */
import { describe, expect, it } from "vitest";

import { ccCastCaster } from "../scripts/scan5/t375";

function scan(lines: string[]) {
  const bumps: string[] = [];
  const kinds: string[] = [];
  ccCastCaster({
    lines,
    start: 0,
    bump: (c: string) => bumps.push(c),
    violate: (_c: string, kind: string) => kinds.push(kind),
  } as never);
  return { checked: bumps.length, kinds };
}

describe("scan5/t375 ccCastCaster", () => {
  it("85-tk-L7-T375-2 #5: a mislabelled row keeps its own second's landing", () => {
    const r = scan([
      "1:06  [CC CAST]   Psychic Scream (by Priest) → Rogue",
      "1:06  [CC ON ENEMY] Rogue ← Psychic Scream (by Priest's Guardian) 8s",
      "1:07  [CC CAST]   Psychic Scream (by Priest) → Rogue",
      "1:07  [CC ON ENEMY] Rogue ← Psychic Scream (by Priest) 8s",
    ]);
    expect(r).toEqual({ checked: 2, kinds: ["summonAsOwner"] });
  });

  it("85-tk-L7-T375-1 #12: two rows of one second take the landings that name their casters", () => {
    const r = scan([
      "1:06  [CC CAST]   Psychic Scream (by Guardian) → Rogue",
      "1:06  [CC CAST]   Psychic Scream (by Priest) → Rogue",
      "1:06  [CC ON ENEMY] Rogue ← Psychic Scream (by Priest) 8s",
      "1:06  [CC ON ENEMY] Rogue ← Psychic Scream (by Guardian) 8s",
    ]);
    expect(r).toEqual({ checked: 2, kinds: [] });
  });
});
