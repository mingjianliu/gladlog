/**
 * T667 bundle review (B295-2 #1): scan5's `[PRESS]` readers take the line
 * without T634's ` [channel cut by X at m:ss]` tag (the producer's own shape,
 * `withoutChannelCutByImmunityTag`), so the tag is never read as part of the
 * spell name. T625's `(hit nobody)` tail is still dropped.
 */
import { channelCutByImmunityTag } from "@gladlog/analysis/src/utils/pressCutByImmunity";
import { describe, expect, it } from "vitest";

import {
  HIT_NOBODY_SUFFIX,
  withoutHitNobody,
} from "../scripts/scan5/offListPress";

const BASE =
  "2:33  [PRESS]   4(DH) (Havoc Demon Hunter): Eye Beam (40s cd, back 3:13)";

describe("T667 B295-2 #1 — [PRESS] readers drop the channel-cut tag", () => {
  it("drops the producer's tag", () => {
    const line = BASE + channelCutByImmunityTag("Blessing of Spellwarding", 154);
    expect(line).toContain("[channel cut by Blessing of Spellwarding at 2:34]");
    expect(withoutHitNobody(line)).toBe(BASE);
  });

  it("drops both the tag and a (hit nobody) tail", () => {
    const line =
      BASE + channelCutByImmunityTag("Cloak of Shadows", 169) + HIT_NOBODY_SUFFIX;
    expect(withoutHitNobody(line)).toBe(BASE);
  });

  it("leaves a line without tags unchanged", () => {
    expect(withoutHitNobody(BASE)).toBe(BASE);
  });

  // codex review 85-coord-T667-4: only the producer's own trailing shape is
  // stripped, so a malformed line still fails the reader
  it("keeps a tag that sits inside the name field", () => {
    const line =
      "2:33  [PRESS]   4(DH) (Havoc Demon Hunter): Eye Beam [channel cut by Divine Shield at 2:34] (40s cd, back 3:13)";
    expect(withoutHitNobody(line)).toBe(line);
  });

  it("keeps a tag whose time the producer cannot print (seconds past 59)", () => {
    const line = `${BASE} [channel cut by Divine Shield at 2:99]`;
    expect(withoutHitNobody(line)).toBe(line);
  });
});
