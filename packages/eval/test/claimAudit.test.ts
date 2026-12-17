import { expect, it } from "vitest";

import { afterDeath, printedClaims } from "../scripts/roundState/claimAudit";

it("reads the printed seconds and separates the owner from the endangered player", () => {
  const line =
    "  - id=cd-hoarded:Player-A:Player-B:121 type=cd-hoarded t=121s units=A/B facts={t=121, crisisUnit=B, readyCds=Guardian Spirit; Pain Suppression, own=no}";
  expect(printedClaims(line)).toMatchObject([
    {
      actor: "Player-A",
      subject: "Player-B",
      t: 121,
      value: "Guardian Spirit; Pain Suppression",
    },
  ]);
  expect(() => printedClaims(line.replace("121s", "unknown"))).toThrow();
});
it("keeps shared spells intact and ignores coaching instructions", () => {
  const line =
    "- id=cd-waste:Player-A:1022 type=cd-waste t=whole-round units=A facts={spell=Blessing of Protection / Blessing of Spellwarding (one shared cooldown), unit=A}";
  expect(
    printedClaims(line + "\n- cd-waste: when to use a defensive"),
  ).toMatchObject([
    {
      actor: "Player-A",
      subject: "1022",
      value:
        "Blessing of Protection / Blessing of Spellwarding (one shared cooldown)",
    },
  ]);
});
it("does not silently pass malformed candidates", () => {
  expect(() =>
    printedClaims(
      "- id=cd-waste:Player-A:642 type=cd-waste t=whole-round units=A",
    ),
  ).toThrow();
});
it("requires a later rendered second and a witnessed death", () => {
  expect(afterDeath(42, 42999)).toBe(false);
  expect(afterDeath(43, 42999)).toBe(true);
  expect(afterDeath(43, Infinity)).toBe(false);
});
