/**
 * Advice repair 03 (C7a): kick-eaten's `kickersInRange` is a count taken at
 * the instant the cast began — each ready kicker's centre distance from
 * position samples against its kick's listed range, "ready" from the
 * cooldown ledger, sight never read (`kickersAtCastStart`). The legend gave
 * the count with no word on what it rests on, and cards wrote it as "two
 * enemies could interrupt you" for the whole cast (2e1e1199 r0, 8cf5468e r4,
 * 8d85ed23 r4, 9d96101d r0). The fact text and the count are unchanged — a
 * gate re-reads them (scan5 t434) — and the legend says what the count is.
 */
import { describe, expect, it } from "vitest";

import { CHAIN_LEGENDS } from "../src/analysis/buildFindingsPrompt";

describe("kick-eaten 图例:kickersInRange 是起读那一刻的读数", () => {
  const legend = CHAIN_LEGENDS["kick-eaten"]!;

  it("写明只读起读那一刻,不说读条后面谁能打断", () => {
    expect(legend).toContain(
      "all three are read at the instant the cast began and nowhere else",
    );
    expect(legend).toContain(
      "they do not say who could kick later in the cast bar",
    );
  });

  it("写明人数靠位置采样、标称射程和冷却账,不读视线", () => {
    expect(legend).toContain(
      "the count compares each kicker's distance, from position samples, with the listed range of its kick",
    );
    expect(legend).toContain(
      'takes "ready" from the cooldown ledger\'s reading of that kick',
    );
    expect(legend).toContain("line of sight is not read");
  });

  it("写明怎么引用:起读时在射程内的人数,不是能打断的人数", () => {
    expect(legend).toContain(
      'quote it as "N in kick range when the cast began", never as "N enemies could interrupt you"',
    );
  });

  // C7b (2e1e1199 r0, 9d96101d r0): `baitedThisKickerT` was glossed "this
  // kicker's kick was baited" — a verdict the reading cannot carry: the field
  // lists the kicks that went out within -0.3 s … +1.5 s of a cast the player
  // stopped and interrupted nothing (`BAIT_BEFORE_CANCEL_S` /
  // `BAIT_AFTER_CANCEL_S`), the same reading `baitedKicks` counts.
  it("baitedThisKickerT 只说那次打断打在停读上,不说打断者被骗", () => {
    expect(legend).not.toContain("kick was baited");
    expect(legend).toContain(
      "facts.baitedThisKickerT are the seconds logged for THIS kicker's kicks that went out that way — while one of those casts was stopping, interrupting nothing",
    );
    expect(legend).toContain(
      "it says where that kick went, not that the kicker was fooled, and is no stronger than facts.baitedKicks",
    );
    // a commanded pet's entry is its owner's command row (`atSeconds`; the
    // execution is `executedAtSeconds`, kickEatenCancelsBefore.test.ts) —
    // codex round 1 on 35fc10f56; a pet row no command pairs with keeps its
    // own second (`kickAudit.ts`'s `petKickRows`) — round 2 on 4b0f7145c;
    // the pair may share a millisecond, so no order is claimed (round 3)
    expect(legend).toContain(
      "for a pet's kick, the second of its owner's command where the log pairs one with it, and otherwise the pet's own",
    );
    // the count's own gloss is unchanged
    expect(legend).toContain(
      "facts.baitedKicks enemy kicks went out while one of those casts was stopping and hit nothing — consistent with a working fake",
    );
  });

  it("原有的定义保留", () => {
    expect(legend).toContain(
      '"kicker" in the next three facts means an enemy whose kick was ready then and who was not crowd-controlled',
    );
    expect(legend).toContain(
      "facts.kickersInRange of them stood inside their own kick range, and facts.maxKickRangeYd is the longest kick among those",
    );
  });
});
