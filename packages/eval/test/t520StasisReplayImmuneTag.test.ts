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

function units(): { owner: any; lock: any } {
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
      cast(ECHO, "Echo", 60.85),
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
    row(LogEvent.SPELL_MISSED, 60.85, {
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

function scan(run: (ctx: any) => void): string[] {
  const { owner, lock } = units();
  const players = [
    { ...owner, pid: "1" },
    { ...lock, pid: "2" },
  ];
  const seen: string[] = [];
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
    violate: (check: string) => seen.push(check),
    bump: () => {},
  });
  return seen;
}

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("T520: a Stasis replay row is no press of a tagged line", () => {
  it("fact11 pressImmuneTagLanded reads the owner's own Echo, not the replay that landed", () => {
    expect(scan(runFact11).filter((c) => c === "pressImmuneTagLanded")).toEqual(
      [],
    );
  });
  it("t216 immuneTagAfterOwnAura reads the owner's own Echo, not the replay's aura", () => {
    expect(scan(runT216).filter((c) => c === "immuneTagAfterOwnAura")).toEqual(
      [],
    );
  });
});
