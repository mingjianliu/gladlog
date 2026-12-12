/**
 * Pipeline T548 (GH #268 D): the `[CONSEQ]` kicked-healer line reads its
 * teammates' HP to the lock end the kick-eaten text reads
 * (`kickTextLockEndMs` over the victim's own interrupt instance) — the
 * modelled lockout or, earlier, the victim's first success / cast bar of the
 * locked school. A bar of a spell a buff put on the button after the kick
 * (Benediction, pipeline T322 — the audited match, e251d1fe 2:50) proves
 * nothing and the lock runs to its modelled end.
 */
import {
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import {
  formatObservedConsequences,
  healerKickLockEndS,
} from "../src/context/observedConsequences";
import { ensureAnalysisData } from "../src/data/ensure";
import { analyzePlayerCCAndTrinket } from "../src/utils/ccTrinketAnalysis";
import {
  makeAdvancedAction,
  makeAuraEvent,
  makeInterruptEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

beforeAll(async () => {
  await ensureAnalysisData();
});

const START = 1_000_000;
const hp = (t: number, pct: number) =>
  makeAdvancedAction(START + t, 0, 0, 100_000, pct * 1000);
const castStart = (spellId: string, t: number) => ({
  ...makeSpellCastEvent(spellId, START + t, "m", "Mate-R", "h", "Healer-R"),
  logLine: {
    event: LogEvent.SPELL_CAST_START,
    timestamp: START + t,
    parameters: [],
  },
});

/** Wind Shear (2 s) on the healer's Flash Heal at 10.0 s; the mate reads
 * 90 % at the kick, 70 % at 10.8 s, 50 % at 11.5 s. `side` = which team the
 * kicked healer is on. */
function lines(
  healerOver: Parameters<typeof makeUnit>[1],
  side: "friendly" | "enemy" = "friendly",
): string[] {
  const kick = {
    ...makeInterruptEvent(
      "57994",
      "Wind Shear",
      "2061",
      "Flash Heal",
      START + 10_000,
      "e1",
      "Shaman-R",
    ),
    destUnitId: "h",
    destUnitName: "Healer-R",
  };
  const ours =
    side === "friendly"
      ? CombatUnitReaction.Friendly
      : CombatUnitReaction.Hostile;
  const theirs =
    side === "friendly"
      ? CombatUnitReaction.Hostile
      : CombatUnitReaction.Friendly;
  const healer = makeUnit("h", {
    name: "Healer-R",
    spec: CombatUnitSpec.Priest_Holy,
    reaction: ours,
    actionIn: [kick],
    ...healerOver,
  });
  const mate = makeUnit("m", {
    name: "Mate-R",
    reaction: ours,
    advancedActions: [hp(9_900, 90), hp(10_800, 70), hp(11_500, 50)],
  });
  const shaman = makeUnit("e1", {
    name: "Shaman-R",
    reaction: theirs,
    actionOut: [kick],
  });
  const combat = {
    startTime: START,
    endTime: START + 60_000,
    startInfo: { zoneId: "1505", bracket: "3v3" },
    units: { h: healer, m: mate, e1: shaman },
  };
  const summary = analyzePlayerCCAndTrinket(healer, [shaman], combat);
  const team = [healer, mate];
  return formatObservedConsequences({
    combat: combat as never,
    friends: side === "friendly" ? team : [shaman],
    enemies: side === "friendly" ? [shaman] : team,
    friendlyCC: side === "friendly" ? [summary] : [],
    enemyCC: side === "friendly" ? [] : [summary],
    labels: { friendly: (n) => n, enemy: (n) => n },
  }).filter((l) => l.includes("[CONSEQ]"));
}

describe("[CONSEQ] kicked healer: the lock ends where the kick-eaten text ends it (T548)", () => {
  it("no cast of the locked school: the modelled 2 s, low 50 %", () => {
    expect(lines({})).toEqual([
      "0:10  [CONSEQ]   friendly healer Healer-R kicked (Flash Heal; 2s school lockout) → inside the lockout: Mate-R 90% → low 50% at 0:11",
    ]);
  });

  it("a Holy cast bar 1.0 s into the lock ends it: the 50 % at 11.5 s is after the lock", () => {
    expect(lines({ castStartEvents: [castStart("2061", 11_000)] })).toEqual([
      "0:10  [CONSEQ]   friendly healer Healer-R kicked (Flash Heal; 2s school lockout; HP observed through 0:11) → inside the lockout: Mate-R 90% → low 70% at 0:10",
    ]);
  });

  it("the enemy healer's line reads its own instance too", () => {
    expect(
      lines({ castStartEvents: [castStart("2061", 11_000)] }, "enemy"),
    ).toEqual([
      "0:10  [CONSEQ]   enemy healer Healer-R kicked (Flash Heal; 2s school lockout; HP observed through 0:11) → inside the lockout: Mate-R 90% → low 70% at 0:10",
    ]);
  });

  it("a successful Holy instant ends it as well", () => {
    expect(
      lines({
        spellCastEvents: [
          makeSpellCastEvent("2050", START + 11_000, "m", "Mate-R", "h"),
        ],
      })[0],
    ).toContain("90% → low 70% at 0:10");
  });

  it("a Benediction bar whose buff came after the kick proves nothing (T322; e251d1fe 2:50)", () => {
    expect(
      lines({
        auraEvents: [
          makeAuraEvent(
            LogEvent.SPELL_AURA_APPLIED,
            "1262766",
            START + 11_000,
            "h",
            "h",
          ),
        ],
        castStartEvents: [castStart("1262763", 11_150)],
      })[0],
    ).toContain("90% → low 50% at 0:11");
  });
});

describe("healerKickLockEndS", () => {
  const inst = {
    atSeconds: 10,
    lockoutDurationSeconds: 3,
    lockEndedBySuccessS: 1.2,
  };
  const summaries = [
    { playerName: "A", interruptInstances: [inst] },
  ] as unknown as Parameters<typeof healerKickLockEndS>[0];
  it("the victim's own instance of that kick, else the modelled end", () => {
    expect(healerKickLockEndS(summaries, { name: "A" }, 10, 3)).toBe(11.2);
    // another kick on the same victim, and a victim with no summary
    expect(healerKickLockEndS(summaries, { name: "A" }, 20, 3)).toBe(23);
    expect(healerKickLockEndS(summaries, { name: "B" }, 10, 3)).toBe(13);
  });
});
