/**
 * B267 (sol 80-WSL-BW57-8 #1): an own-id run of a cooldown ends where the
 * timeline's life of it ends — a REMOVED written with no source closes it
 * (the interval builder's rule), and one the log never closes ends at its
 * official end. Kingsbane 385627 pressed at 10 s and closed with no source
 * at 17 s: the 394095 at 29 s is a new offensive start (the timeline's
 * `Kingsbane (no press)`), not that ended press's own effect, so a Divine
 * Shield at 28 s is pressed ahead of it and is no panic press.
 */
import {
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import {
  detectPanicDefensives,
  shadowedOwnEffectAuraRows,
} from "../src/utils/cooldowns";
import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

beforeAll(async () => {
  await ensureAnalysisData();
});

const T0 = 1_000_000;
const at = (s: number) => T0 + s * 1000;
const NO_SOURCE = "0000000000000000";
const aura = (ev: LogEvent, id: string, s: number, src = "rogue") =>
  makeAuraEvent(ev, id, at(s), src, "rogue", "BUFF");

/** the rogue: 385627 from 10 s, closed as given; 394095 from `stacksAt` */
const rogue = (close: "no source" | "own source" | "never", stacksAt: number) =>
  makeUnit("rogue", {
    spec: CombatUnitSpec.Rogue_Assassination,
    auraEvents: [
      aura(LogEvent.SPELL_AURA_APPLIED, "385627", 10),
      ...(close === "never"
        ? []
        : [
            aura(
              LogEvent.SPELL_AURA_REMOVED,
              "385627",
              17,
              close === "no source" ? NO_SOURCE : "rogue",
            ),
          ]),
      aura(LogEvent.SPELL_AURA_APPLIED, "394095", stacksAt),
      aura(LogEvent.SPELL_AURA_REMOVED, "394095", stacksAt + 14),
    ].sort((a, b) => a.timestamp - b.timestamp),
    spellCastEvents: [
      makeSpellCastEvent("385627", at(10), "rogue", "R", "pal", "P"),
    ],
  });
const shadowedStarts = (u: ReturnType<typeof rogue>) =>
  shadowedOwnEffectAuraRows(u as never)
    .filter((r) => r.aura.logLine.event === LogEvent.SPELL_AURA_APPLIED)
    .map((r) => (r.aura.timestamp - T0) / 1000);

describe("an own-id run ends with the timeline's life (sol 80-WSL-BW57-8 #1)", () => {
  it("a REMOVED with no source closes the run: the 394095 after it is not the press's", () => {
    expect(shadowedStarts(rogue("no source", 29))).toEqual([]);
    // the control: the same row with the rogue's own source
    expect(shadowedStarts(rogue("own source", 29))).toEqual([]);
    // …and while the run is open the stack is still the press's
    expect(shadowedStarts(rogue("no source", 15))).toEqual([15]);
    expect(shadowedStarts(rogue("own source", 15))).toEqual([15]);
  });
  it("a run the log never closes ends at its official end (14 s)", () => {
    expect(shadowedStarts(rogue("never", 20))).toEqual([20]);
    expect(shadowedStarts(rogue("never", 29))).toEqual([]);
  });
  it("Divine Shield at 28 s, 1 s before that start: no panic press, with or without the source", () => {
    const panics = (close: "no source" | "own source") => {
      const pal = makeUnit("pal", {
        spec: CombatUnitSpec.Paladin_Holy,
        spellCastEvents: [
          makeSpellCastEvent("642", at(28), "pal", "P", "pal", "P"),
        ],
      });
      const enemy = makeUnit("rogue", {
        ...rogue(close, 29),
        reaction: CombatUnitReaction.Hostile,
      });
      return detectPanicDefensives([pal as never], [enemy as never], {
        startTime: T0,
        endTime: at(120),
        units: { pal, rogue: enemy },
      } as never).map((p) => p.spellId);
    };
    expect(panics("own source")).toEqual([]);
    expect(panics("no source")).toEqual([]);
  });
});
