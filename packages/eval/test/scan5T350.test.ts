/* eslint-disable @typescript-eslint/no-explicit-any -- fake legacy parse objects, the checks read them untyped */
/**
 * scan5/t350 (T350, GitHub #223, ruling R50): which presses the acceptance
 * count checks — the application nearest the press and its own close
 * (codex 85-claude-b-T350-1 #4), a close with no source (#6) — and that the
 * fixed producer passes them.
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import {
  CombatUnitClass,
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "../../analysis/test/ported/testHelpers";
import { run } from "../scripts/scan5/t350";

const T0 = 1_000_000;
const at = (s: number) => T0 + Math.round(s * 1000);
const NIL = "0000000000000000";

beforeAll(async () => {
  await ensureAnalysisData();
});

function scan(dk: any) {
  const seen: string[] = [];
  let checked = 0;
  run({
    lines: [],
    units: [dk],
    players: [dk],
    unitOfPid: () => undefined,
    start: T0,
    legacy: { startTime: T0, endTime: at(60), units: { [dk.id]: dk } },
    firstOwnerOfRound: true,
    roundKey: "r",
    violate: (_c: string, _k: string, _t: number, _f: string, d: string) =>
      seen.push(d),
    bump: () => {
      checked++;
    },
  } as any);
  return { checked, seen };
}

const aura = (event: LogEvent, s: number, src = "dk") =>
  makeAuraEvent(event, "410358", at(s), src, "dk", "BUFF");
const A = LogEvent.SPELL_AURA_APPLIED;
const R = LogEvent.SPELL_AURA_REMOVED;

function dk(auras: ReturnType<typeof aura>[]) {
  const u: any = makeUnit("dk", {
    name: "EnemyDK",
    class: CombatUnitClass.DeathKnight,
    spec: CombatUnitSpec.DeathKnight_Unholy,
    reaction: CombatUnitReaction.Hostile,
    info: { teamId: "1", talents: [], pvpTalents: [] } as never,
    spellCastEvents: [
      makeSpellCastEvent("410358", at(10), "dk", "EnemyDK", "dk", "EnemyDK"),
    ],
    auraEvents: auras,
  });
  return Object.assign(u, { damageIn: [] });
}

describe("scan5/t350 kwAbsorbShieldHeldPastRemoved", () => {
  it("REMOVED 1 s after the press: checked, and the fixed producer opens the window at it", () => {
    const r = scan(
      dk([
        aura(LogEvent.SPELL_AURA_APPLIED, 10),
        aura(LogEvent.SPELL_AURA_REMOVED, 11),
      ]),
    );
    expect(r).toEqual({ checked: 1, seen: [] });
  });
  it("an earlier run 9.0–9.2 s beside the press's own APPLIED at 10 s with no close: nothing to check (#4)", () => {
    const r = scan(
      dk([
        aura(LogEvent.SPELL_AURA_APPLIED, 9),
        aura(LogEvent.SPELL_AURA_REMOVED, 9.2),
        aura(LogEvent.SPELL_AURA_APPLIED, 10),
      ]),
    );
    expect(r.checked).toBe(0);
  });
  it("a close with no source still closes the run (#6)", () => {
    const r = scan(
      dk([
        aura(LogEvent.SPELL_AURA_APPLIED, 10),
        aura(LogEvent.SPELL_AURA_REMOVED, 11, NIL),
      ]),
    );
    expect(r.checked).toBe(1);
  });
  it("an earlier run 9.0–9.2 s and a press at 10 s with no aura rows of its own: nothing to check (codex 85-claude-b-T350-2 #2)", () => {
    expect(scan(dk([aura(A, 9), aura(R, 9.2)])).checked).toBe(0);
  });
  it("the earlier run's REMOVED logged before the new APPLIED in the press's millisecond is not this run's close (-2 #2)", () => {
    expect(scan(dk([aura(A, 9), aura(R, 10), aura(A, 10)])).checked).toBe(0);
  });
  it("a source-less close while an ally's run of the shield is open is ambiguous (-2 #3)", () => {
    expect(
      scan(dk([aura(A, 9, "ally"), aura(A, 10), aura(R, 11, NIL)])).checked,
    ).toBe(0);
  });
  it("a repeated APPLIED inside the run does not end it (-2 #4)", () => {
    expect(scan(dk([aura(A, 10), aura(A, 12), aura(R, 13)]))).toEqual({
      checked: 1,
      seen: [],
    });
  });
  it("an ally's shield closed source-less at 7 s leaves no open run at 11 s (codex 85-claude-b-T350-3 #6)", () => {
    expect(
      scan(
        dk([
          aura(A, 6, "ally"),
          aura(R, 7, NIL),
          aura(A, 10),
          aura(R, 11, NIL),
        ]),
      ).checked,
    ).toBe(1);
  });
  it("an old run whose REMOVED is in the press's millisecond is not the press's (-3 #2)", () => {
    expect(
      scan(dk([aura(A, 9.9), aura(R, 10), aura(A, 10.2), aura(R, 11)])),
    ).toEqual({ checked: 1, seen: [] });
  });
});
