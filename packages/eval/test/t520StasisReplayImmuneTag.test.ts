/* eslint-disable @typescript-eslint/no-explicit-any -- fake legacy parse objects, the checks read them untyped */
/**
 * Pipeline T520 (wide WoWCombatLog-101926_223717 r9 1:00): Stasis replayed
 * the stored Echo at 60.384 s (its aura on the warlock in that ms), a Cyclone
 * landed on the warlock at 60.766 s, and the owner's own Echo press at
 * 60.850 s was refused IMMUNE. The product prints that press
 * `[YOU] [CAST] Echo → 2(AWarlock) [IMMUNE — Cyclone was up]` (T501: the
 * replay row is no owner cast line). fact11 `pressImmuneTagLanded` and t216
 * `immuneTagAfterOwnAura` took the replay row for the press; they now ask
 * `isStasisReplayCast` too.
 */
import { CombatUnitSpec, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../../analysis/src/data/ensure";
import { makeUnit } from "../../analysis/test/ported/testHelpers";
import { run as runFact11 } from "../scripts/scan5/fact11";
import { run as runT216 } from "../scripts/scan5/t216";

const START = 1_000_000;
const ms = (s: number) => START + Math.round(s * 1000);
const STORING = "370537";
const READY = "370562";
const ECHO = "364343";
const REVERSION = "366155";
const CAUTERIZING_FLAME = "374251";
const LINE =
  "1:00  [YOU] [CAST]   Echo → 2(AWarlock) [IMMUNE — Cyclone was up]";

function row(event: string, atS: number, extra: Record<string, unknown>): any {
  return {
    timestamp: ms(atS),
    logLine: { event, timestamp: ms(atS), parameters: [] },
    ...extra,
  };
}
const cast = (spellId: string, spellName: string, atS: number, dest = "Lock") =>
  row(LogEvent.SPELL_CAST_SUCCESS, atS, {
    spellId,
    spellName,
    srcUnitId: "Evoker",
    srcUnitName: "Evoker",
    destUnitId: dest,
    destUnitName: dest,
  });
const selfAura = (spellId: string, atS: number, event: string) =>
  row(event, atS, {
    spellId,
    spellName: "Stasis",
    srcUnitId: "Evoker",
    destUnitId: "Evoker",
    auraType: "BUFF",
  });

function units(realTo = "Lock", refusedAtS = 60.85): { owner: any; lock: any } {
  const owner = makeUnit("Evoker", {
    spec: CombatUnitSpec.Evoker_Preservation,
    reaction: 1,
    auraEvents: [
      selfAura(STORING, 16, LogEvent.SPELL_AURA_APPLIED),
      selfAura(STORING, 18.8, LogEvent.SPELL_AURA_REMOVED_DOSE),
      selfAura(STORING, 20.3, LogEvent.SPELL_AURA_REMOVED_DOSE),
      selfAura(STORING, 21.8, LogEvent.SPELL_AURA_REMOVED),
      selfAura(READY, 21.8, LogEvent.SPELL_AURA_APPLIED),
      selfAura(READY, 60.367, LogEvent.SPELL_AURA_REMOVED),
    ],
    spellCastEvents: [
      cast(STORING, "Stasis", 16, "Evoker"),
      cast(ECHO, "Echo", 18.8),
      cast(REVERSION, "Reversion", 20.3),
      cast(CAUTERIZING_FLAME, "Cauterizing Flame", 21.8),
      // the release's copies, and the owner's own Echo between them
      cast(ECHO, "Echo", 60.384),
      cast(REVERSION, "Reversion", 60.74),
      cast(ECHO, "Echo", 60.85, realTo),
      cast(CAUTERIZING_FLAME, "Cauterizing Flame", 61.107),
    ],
    healOut: [
      row(LogEvent.SPELL_HEAL, 60.384, {
        spellId: ECHO,
        spellName: "Echo",
        srcUnitId: "Evoker",
        destUnitId: "Lock",
      }),
    ],
  });
  // makeUnit keeps no misses
  (owner as any).missesOut = [
    row(LogEvent.SPELL_MISSED, refusedAtS, {
      spellId: ECHO,
      spellName: "Echo",
      srcUnitId: "Evoker",
      destUnitId: "Lock",
      missType: "IMMUNE",
    }),
  ];
  const lock = makeUnit("Lock", {
    spec: CombatUnitSpec.Warlock_Affliction,
    reaction: 1,
    auraEvents: [
      row(LogEvent.SPELL_AURA_APPLIED, 60.384, {
        spellId: ECHO,
        spellName: "Echo",
        srcUnitId: "Evoker",
        destUnitId: "Lock",
        auraType: "BUFF",
      }),
      row(LogEvent.SPELL_AURA_APPLIED, 60.766, {
        spellId: "33786",
        spellName: "Cyclone",
        srcUnitId: "Druid",
        destUnitId: "Lock",
        auraType: "DEBUFF",
      }),
    ],
  });
  return { owner, lock };
}

function scan(
  run: (ctx: any) => void,
  check: string,
  realTo?: string,
  refusedAtS?: number,
): { seen: number; judged: number } {
  const { owner, lock } = units(realTo, refusedAtS);
  const players = [
    { ...owner, pid: "1" },
    { ...lock, pid: "2" },
  ];
  let seen = 0;
  let judged = 0;
  run({
    lines: [LINE],
    text: LINE,
    menu: "",
    rawLines: [],
    legacy: {
      startTime: START,
      endTime: ms(600),
      units: Object.fromEntries(players.map((p) => [p.id, p])),
    },
    players,
    units: players,
    byName: new Map(players.map((p) => [p.name, p])),
    owner: players[0],
    unitOfPid: (pid: string | undefined) => players.find((p) => p.pid === pid),
    pidOf: (name: string) => players.find((p) => p.name === name)?.pid,
    start: START,
    end: ms(600),
    roundEndAt: ms(600),
    violate: (c: string) => {
      if (c === check) seen++;
    },
    bump: (c: string) => {
      if (c === check) judged++;
    },
  });
  return { seen, judged };
}

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("T520: a Stasis replay row is no press of a tagged line", () => {
  it("fact11 pressImmuneTagLanded judges the owner's own Echo, not the replay that landed", () => {
    expect(scan(runFact11, "pressImmuneTagLanded")).toEqual({
      seen: 0,
      judged: 1,
    });
  });
  it("t216 immuneTagAfterOwnAura judges the owner's own Echo, not the replay's aura", () => {
    expect(scan(runT216, "immuneTagAfterOwnAura")).toEqual({
      seen: 0,
      judged: 1,
    });
  });
  // codex 85-tk-L9-T520-1 #1 (constructed): the owner's own Echo went to
  // itself and the refusal on the warlock was the replay's — a line aimed
  // at the warlock is read off the replay, as before, and stays flagged
  it("a line aimed where only the replay went is still read off the replay", () => {
    expect(scan(runFact11, "pressImmuneTagLanded", "Evoker", 60.65)).toEqual({
      seen: 1,
      judged: 1,
    });
    expect(scan(runT216, "immuneTagAfterOwnAura", "Evoker", 60.65)).toEqual({
      seen: 1,
      judged: 1,
    });
  });
});
