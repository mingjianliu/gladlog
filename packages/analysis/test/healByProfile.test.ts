/** `healByProfile`: is a press a heal for somebody else, from the ability
 * alone. "no" is a claim (the line then says "no heal pressed"), so anything
 * that has healed another player in a log must never read "no". */
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import { healByProfile } from "../src/data/kickedSpellCategories";

beforeAll(() => ensureAnalysisData());

describe("healByProfile", () => {
  it.each([
    ["8936", "Regrowth"],
    ["18562", "Swiftmend"],
    ["774", "Rejuvenation"],
    ["2061", "Flash Heal"],
  ])("%s %s → heal", (id) => {
    expect(healByProfile(id)).toBe("heal");
  });

  it.each([
    ["190984", "Wrath"],
    ["51514", "Hex"],
    ["33786", "Cyclone"],
  ])("%s %s → no", (id) => {
    expect(healByProfile(id)).toBe("no");
  });

  it.each([
    ["47540", "Penance: heals or harms by target"],
    ["114852", "Holy Prism: heals allies and harms the enemy"],
    ["98021", "Spirit Link: heals allies, takes health off others"],
    ["20473", "Holy Shock: the same"],
    ["467307", "Rushing Wind Kick: a damage spell that heals"],
    ["115203", "Fortifying Brew: DB2's absorb flag"],
    ["336126", "a trinket"],
    ["527", "Purify"],
    ["99999999", "an id nothing is known of"],
  ])("%s → unknown (%s)", (id) => {
    expect(healByProfile(id)).toBe("unknown");
  });
});
