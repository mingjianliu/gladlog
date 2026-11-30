import { describe, expect, it } from "vitest";

import { renderPhraseEn, splitNoPress } from "./phraseParts";

// The English each family's builder wrote before the parts existed (T355
// inventory, sections A + B): the prompt keeps these bytes.
describe("renderPhraseEn — the facts' English, per family", () => {
  it("extras (slow-defensive-response)", () => {
    expect(
      renderPhraseEn({
        kind: "extras",
        params: {
          items: [
            { spell: "Feral Frenzy", laterS: 1 },
            {
              spell: "Frozen Orb",
              by: { name: "Mage-R", spec: "Frost Mage" },
              laterS: 5,
            },
            { spell: "Adrenaline Rush", noPress: true },
          ],
        },
      }),
    ).toBe(
      "Feral Frenzy 1s later; Frozen Orb by Mage-R (Frost Mage) 5s later; Adrenaline Rush (no press)",
    );
  });
  it("sharedCd (cd-waste)", () => {
    expect(
      renderPhraseEn({
        kind: "sharedCd",
        params: {
          spells: ["Blessing of Protection", "Blessing of Spellwarding"],
        },
      }),
    ).toBe(
      "Blessing of Protection / Blessing of Spellwarding (one shared cooldown)",
    );
  });
  it("trend (backlash-dispel)", () => {
    const t = (
      dir: "rose" | "fell" | "flat",
      beforeK: string,
      afterK: string,
    ) => renderPhraseEn({ kind: "trend", params: { dir, beforeK, afterK } });
    expect(t("rose", "1", "261")).toBe("rose 1k -> 261k");
    expect(t("fell", "798", "330")).toBe("fell 798k -> 330k");
    expect(t("flat", "12", "12")).toBe("flat at 12k");
  });
  it("backlash (backlash-dispel)", () => {
    expect(
      renderPhraseEn({
        kind: "backlash",
        params: { effect: "silence", s: 4 },
      }),
    ).toBe("silence 4s");
    expect(
      renderPhraseEn({ kind: "backlash", params: { effect: "unknown" } }),
    ).toBe("unknown");
  });
  it("ownerWhy (kick-priority-team)", () => {
    const pet = { owner: "Me-R", pet: "Felhunter" };
    const w = (params: Parameters<typeof renderPhraseEn>[0]["params"]) =>
      renderPhraseEn({ kind: "ownerWhy", params } as Parameters<
        typeof renderPhraseEn
      >[0]);
    expect(w({ reason: "noInterrupt" })).toBe("no interrupt");
    expect(w({ reason: "onCooldown", s: "25.4" })).toBe("on cooldown (25.4s)");
    expect(w({ reason: "locked" })).toBe("locked");
    expect(w({ reason: "locked", pet })).toBe("locked (Me-R's Felhunter)");
    expect(w({ reason: "outOfRange", yd: "31" })).toBe("out of range (31 yd)");
    expect(w({ reason: "outOfRange", yd: "31", pet })).toBe(
      "out of range (31 yd, Me-R's Felhunter)",
    );
    expect(w({ reason: "rooted", yd: "8" })).toBe(
      "rooted through the cast (8 yd)",
    );
    expect(w({ reason: "unknown" })).toBe("unknown");
  });
  it("teammates (kick-priority-team)", () => {
    expect(
      renderPhraseEn({
        kind: "teammates",
        params: {
          items: [
            { name: "A-R", yd: "12" },
            { name: "B-R", pet: "Felhunter", yd: "19" },
            { name: "C-R", yd: "?" },
          ],
        },
      }),
    ).toBe("A-R 12 yd; B-R's Felhunter 19 yd; C-R ? yd");
  });
  it("refTop (crisis-no-response, slow-defensive-response)", () => {
    expect(
      renderPhraseEn({
        kind: "refTop",
        params: {
          items: [
            { response: "carriedHeal", pct: 34 },
            { response: "wall", pct: 30 },
          ],
        },
      }),
    ).toBe("carriedHeal 34%; wall 30%");
  });
  it("leadCd (slow-defensive-response)", () => {
    expect(
      renderPhraseEn({
        kind: "leadCd",
        params: { spell: "Mindgames", noPress: true },
      }),
    ).toBe("Mindgames (no press)");
    expect(
      renderPhraseEn({
        kind: "leadCd",
        params: splitNoPress("Deathmark"),
      }),
    ).toBe("Deathmark");
  });
  it("names (cd-hoarded readyCds, kick-priority-missed othersFeasible)", () => {
    expect(
      renderPhraseEn({
        kind: "names",
        params: { items: ["Divine Shield", "Divine Protection"] },
      }),
    ).toBe("Divine Shield; Divine Protection");
  });
  it("pet (kick-priority-missed kicker)", () => {
    expect(
      renderPhraseEn({
        kind: "pet",
        params: { owner: "Lock-R", pet: "Felhunter" },
      }),
    ).toBe("Lock-R's Felhunter");
  });
  it("splitNoPress round-trips a name", () => {
    expect(splitNoPress("Mindgames (no press)")).toEqual({
      spell: "Mindgames",
      noPress: true,
    });
  });
});
