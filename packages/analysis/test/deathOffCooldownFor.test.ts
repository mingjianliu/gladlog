/**
 * WO3 #18 (r1014-176, f4da82c5 2:55): the death line's free stretch reads CC
 * alone; `offCooldownForLastSeconds` says how long before the death the
 * option had been off cooldown, on the cooldown's own return (the ledger's
 * rendered-second slack taken back off).
 */
import { LogEvent } from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import {
  DEFENSIVE_AVAILABLE_AFTER_PRESS_RE,
  defensiveAvailableAfterPressNote,
  freeToPressMsBefore,
  lastPressBehindAvailability,
  offCooldownForLastSeconds,
} from "../src/utils/deathOutcomeAnalysis";

const T0 = 1_000_000;
const unit = (castAt: number[]): any => ({
  id: "p",
  name: "P-R-US",
  spec: "257",
  info: { talents: [], pvpTalents: [] },
  spellCastEvents: castAt.map((s) => ({
    spellId: "47788",
    logLine: { event: LogEvent.SPELL_CAST_SUCCESS, timestamp: T0 + s * 1000 },
  })),
  auraEvents: [],
});

describe("offCooldownForLastSeconds", () => {
  it("a 30 s cooldown pressed at 0 s, death at 33 s → off cooldown for the last 3.0 s", () => {
    expect(offCooldownForLastSeconds(unit([0]), "47788", 30, 33, T0)).toBe(3);
  });
  it("off cooldown for the whole window → undefined", () => {
    expect(
      offCooldownForLastSeconds(unit([0]), "47788", 30, 60, T0),
    ).toBeUndefined();
    expect(
      offCooldownForLastSeconds(unit([]), "47788", 30, 20, T0),
    ).toBeUndefined();
  });
});

describe("freeToPressMsBefore (T32)", () => {
  // a single-charge ledger entry: pressed at 38.8 s on a 20 s cooldown → back
  // at 58.8 s
  const cd = (casts: number[]) =>
    ({
      casts: casts.map((timeSeconds) => ({ timeSeconds })),
      cooldownSeconds: 20,
    }) as unknown as Parameters<typeof freeToPressMsBefore>[1];
  it("Feign Death back 1.7 s before the death: free 7.8 s of control → 1.7 s (round-11 132-1)", () => {
    expect(freeToPressMsBefore(7800, cd([38.8]), 60.5)).toBe(1700);
  });
  it("back before the free stretch began: the control figure stands", () => {
    expect(freeToPressMsBefore(7800, cd([10]), 60.5)).toBe(7800);
    expect(freeToPressMsBefore(7800, cd([]), 60.5)).toBe(7800);
  });
  it("no lock before the death: no figure either way", () => {
    expect(freeToPressMsBefore(undefined, cd([38.8]), 60.5)).toBeUndefined();
  });
  it("locked through the death: 0 stays 0", () => {
    expect(freeToPressMsBefore(0, cd([38.8]), 60.5)).toBe(0);
  });
  // Advice repair 02 (C4): a press that leaves the button available — a free
  // second press, a charge — is no part of an "unused" stretch
  const recast = (at: number, until: number) =>
    ({
      casts: [{ timeSeconds: at, freeRecastUntil: until }],
      cooldownSeconds: 45,
    }) as unknown as Parameters<typeof freeToPressMsBefore>[1];
  it("pressed 8.4 s before the death with a free second press left: the figure starts at that press, not 17.4 s back", () => {
    expect(freeToPressMsBefore(17444, recast(39.207, 49.207), 47.627)).toBe(8420);
    expect(lastPressBehindAvailability(recast(39.207, 49.207), 47.627)).toEqual({ atSeconds: 39.207, atLatest: false });
  });
  it("a press whose cooldown came back is not behind the availability", () => {
    expect(lastPressBehindAvailability(cd([38.8]), 60.5)).toBeUndefined();
    expect(lastPressBehindAvailability(cd([]), 60.5)).toBeUndefined();
  });
  // codex review of e37d28b3f #2: two charges, 30 s recharge, pressed at
  // 10.55 s and 40 s — nothing in hand from 40 s to 40.55 s
  const charges = (casts: number[]) =>
    ({
      casts: casts.map((timeSeconds) => ({ timeSeconds })),
      cooldownSeconds: 30,
      charges: 2,
    }) as unknown as Parameters<typeof freeToPressMsBefore>[1];
  it("both charges out for half a second after the press: not available ever since", () => {
    expect(lastPressBehindAvailability(charges([10.55, 40]), 45.09)).toBeUndefined();
  });
  it("a charge left after the press: the press is behind the availability", () => {
    expect(lastPressBehindAvailability(charges([40]), 45.09)).toEqual({ atSeconds: 40, atLatest: false });
  });
  // codex round 2: a press after the death is no part of the reading (the
  // render clamp moved it onto a sampled instant and read both charges out)
  it("a second press 0.23 s after the death does not hide the first one", () => {
    const cd = {
      casts: [{ timeSeconds: 10.55 }, { timeSeconds: 190.82 }],
      cooldownSeconds: 180,
      charges: 2,
    } as unknown as Parameters<typeof freeToPressMsBefore>[1];
    expect(lastPressBehindAvailability(cd, 190.59)).toEqual({ atSeconds: 10.55, atLatest: false });
  });
  // codex #4: a press the ledger only bounds (`timedAtLatest`) is said so
  it("a press timed at its latest keeps that mark", () => {
    const cd = {
      casts: [{ timeSeconds: 24, freeRecastUntil: 34, timedAtLatest: true }],
      cooldownSeconds: 45,
    } as unknown as Parameters<typeof freeToPressMsBefore>[1];
    expect(lastPressBehindAvailability(cd, 28)).toEqual({ atSeconds: 24, atLatest: true });
    expect(defensiveAvailableAfterPressNote("0:24", true)).toContain("pressed at 0:24 or earlier");
    expect(DEFENSIVE_AVAILABLE_AFTER_PRESS_RE.exec(`x${defensiveAvailableAfterPressNote("0:24", true)}`)?.[1]).toBe("0:24");
    expect(DEFENSIVE_AVAILABLE_AFTER_PRESS_RE.exec(`x${defensiveAvailableAfterPressNote("0:24")}`)?.[1]).toBe("0:24");
  });
  it("a shorter free stretch than the time since the press stands", () => {
    expect(freeToPressMsBefore(3000, recast(39.207, 49.207), 47.627)).toBe(3000);
  });
});
