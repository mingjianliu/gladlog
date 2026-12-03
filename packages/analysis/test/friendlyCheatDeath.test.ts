/**
 * WO3 #17 (r1008-140): a friendly Cauterize / Cheat Death proc gets a [PROC]
 * line — the owner's as [YOU], a teammate's as [TEAM]; another player's aura
 * of the id, or one after the round's end, does not.
 */
import { LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import {
  emitFriendlyCheatDeathEntries,
  HEAL_PROC_LEGEND,
  HEAL_PROC_NAMES,
} from "../src/context/timelineSections/friendlyCheatDeath";
import { CRISIS_PROC_ANSWERS } from "../src/data/crisisProcAnswers";
import { ensureAnalysisData } from "../src/data/ensure";
import { ENEMY_PROC_SAVES } from "../src/data/spellIdLists";

beforeAll(async () => {
  await ensureAnalysisData();
});

const T0 = 1_000_000;
const aura = (spellId: string, src: string, dest: string, s: number) => ({
  spellId,
  spellName: "灼烧",
  srcUnitId: src,
  destUnitId: dest,
  logLine: { event: LogEvent.SPELL_AURA_APPLIED, timestamp: T0 + s * 1000 },
});
const unit = (id: string, auraEvents: unknown[]): any => ({
  id,
  name: `${id}-R-US`,
  spec: "63",
  auraEvents,
});

describe("emitFriendlyCheatDeathEntries", () => {
  it("fact7 D46: a proc logged only as its heal gets its line; the heal and the debuff of one proc are one line (7acbefeb 1:09)", () => {
    // the heal's own id (the log has no heal row under the burn's 87023:
    // 0 of 96 on the 605 files)
    const heal = (s: number) => ({
      spellId: "1286444",
      spellName: "Cauterize",
      srcUnitId: "o",
      destUnitId: "o",
      logLine: { event: LogEvent.SPELL_HEAL, timestamp: T0 + s * 1000 },
    });
    const owner = {
      ...unit("o", [aura("87023", "o", "o", 100.2)]),
      healIn: [heal(69.4), heal(100.2)],
    };
    const lines: string[] = [];
    emitFriendlyCheatDeathEntries({
      owner,
      friends: [owner],
      matchStartMs: T0,
      matchEndSeconds: 200,
      roundEndAtMs: T0 + 180_000,
      pid: (n) => `[${n}]`,
      addEntry: (_t, l) => lines.push(l),
    });
    expect(lines).toEqual([
      "1:09  [YOU] [PROC]   Cauterize (cheat-death proc)",
      "1:40  [YOU] [PROC]   Cauterize (cheat-death proc)",
    ]);
  });

  it("[YOU] / [TEAM] lines, round-clipped, own aura only", () => {
    const owner = unit("o", [aura("87023", "o", "o", 166.88)]);
    const mate = unit("m", [
      aura("45182", "m", "m", 20.2),
      aura("87023", "x", "m", 30), // not its own
      aura("87023", "m", "m", 185), // after the round's end
    ]);
    const lines: string[] = [];
    const emitted = emitFriendlyCheatDeathEntries({
      owner,
      friends: [owner, mate],
      matchStartMs: T0,
      matchEndSeconds: 200,
      roundEndAtMs: T0 + 180_000,
      pid: (n) => `[${n}]`,
      addEntry: (_t, l) => lines.push(l),
    });
    expect(emitted).toBe(true);
    expect(lines).toEqual([
      "2:46  [YOU] [PROC]   Cauterize (cheat-death proc)",
      "0:20  [TEAM] [PROC]   [m-R-US] (Fire Mage): Cheat Death (cheat-death proc)",
    ]);
  });

  // T190 (fact14 D22, adc4288a 1:08): Defy Fate puts 404381 on the evoker,
  // self → self, heals under that id for as long as it lasts, and puts the
  // same aura on allies near it
  it("Defy Fate: one line for the proc — not one per tick, not one per ally", () => {
    const tick = (dest: string, s: number) => ({
      spellId: "404381",
      spellName: "Defy Fate",
      srcUnitId: "o",
      destUnitId: dest,
      logLine: {
        event: LogEvent.SPELL_PERIODIC_HEAL,
        timestamp: T0 + s * 1000,
      },
    });
    const owner = {
      ...unit("o", [aura("404381", "o", "o", 68.675)]),
      healIn: [tick("o", 68.675), tick("o", 70.9), tick("o", 73.2)],
    };
    const mate = {
      ...unit("m", [aura("404381", "o", "m", 68.676)]),
      healIn: [tick("m", 68.676), tick("m", 70.9)],
    };
    const lines: string[] = [];
    emitFriendlyCheatDeathEntries({
      owner,
      friends: [owner, mate],
      matchStartMs: T0,
      matchEndSeconds: 200,
      roundEndAtMs: T0 + 180_000,
      pid: (n) => `[${n}]`,
      addEntry: (_t, l) => lines.push(l),
    });
    expect(lines).toEqual([
      "1:08  [YOU] [PROC]   Defy Fate (cheat-death proc)",
    ]);
  });

  // T320 (scan5 t190 `cheatDeathProcNoLine`): Kill or Be Killed (e2d58f88 r1
  // 1:47) and Purgatory (3942e462 r1 0:25) -- the killing blow absorbed under
  // the talent, the unit's own short aura in that ms beside a long lockout
  // (1265598 300 s / Perdition 123981 240 s)
  it("Kill or Be Killed and Purgatory: one line each, from the survival aura -- not the lockout", () => {
    const owner = unit("o", [
      aura("1265598", "o", "o", 107.61),
      aura("1265600", "o", "o", 107.611),
    ]);
    const mate = unit("m", [
      aura("123981", "m", "m", 25.468),
      aura("116888", "m", "m", 25.468),
    ]);
    const lines: string[] = [];
    emitFriendlyCheatDeathEntries({
      owner,
      friends: [owner, mate],
      matchStartMs: T0,
      matchEndSeconds: 200,
      roundEndAtMs: T0 + 180_000,
      pid: (n) => `[${n}]`,
      addEntry: (_t, l) => lines.push(l),
    });
    expect(lines).toEqual([
      "1:47  [YOU] [PROC]   Kill or Be Killed (cheat-death proc)",
      "0:25  [TEAM] [PROC]   [m-R-US] (Fire Mage): Purgatory (cheat-death proc)",
    ]);
  });
});

describe("T482 — a friendly low-health heal proc gets its [PROC] line", () => {
  type Unit = ReturnType<typeof unit>;
  const selfHeal = (spellId: string, id: string, s: number) => ({
    spellId,
    srcUnitId: id,
    destUnitId: id,
    logLine: { event: LogEvent.SPELL_HEAL, timestamp: T0 + s * 1000 },
  });
  const emit = (owner: Unit, friends: Unit[]) => {
    const lines: string[] = [];
    const emitted = emitFriendlyCheatDeathEntries({
      owner,
      friends,
      matchStartMs: T0,
      matchEndSeconds: 200,
      roundEndAtMs: T0 + 180_000,
      pid: (n) => `[${n}]`,
      addEntry: (_t, l) => lines.push(l),
    });
    return { lines, emitted };
  };

  it("Nature's Guardian on the owner and on a teammate, by its own heal row (bfa9e37e)", () => {
    const owner = { ...unit("o", []), healIn: [selfHeal("31616", "o", 61.2)] };
    const mate = {
      ...unit("m", []),
      spec: "264",
      // another player's heal under the id is not the mate's proc
      healIn: [
        selfHeal("31616", "m", 95.7),
        { ...selfHeal("31616", "m", 120), srcUnitId: "x" },
      ],
    };
    const { lines, emitted } = emit(owner, [owner, mate]);
    expect(emitted).toBe(true);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe("1:01  [YOU] [PROC]   Nature's Guardian (heal proc)");
    expect(lines[1]).toMatch(
      /^1:35 {2}\[TEAM\] \[PROC\] {3}\[m-R-US\] \(.+\): Nature's Guardian \(heal proc\)$/,
    );
  });
  const gain = (spellId: string, s: number, effectiveAmount = 50_000) => ({
    ...selfHeal(spellId, "o", s),
    amount: 50_000,
    effectiveAmount,
  });
  it("Blood Draw and Veteran Vitality by their self-applied aura with the proc's heal behind it; a proc after the round's end has none", () => {
    const owner = {
      ...unit("o", [
        aura("454871", "o", "o", 42),
        aura("441387", "o", "o", 90),
        aura("454871", "o", "o", 185),
      ]),
      // Blood Draw's drain 374606 in its batch; Veteran Vitality's own
      // heal-over-time a second in
      healIn: [gain("374606", 42), gain("441387", 91), gain("374606", 185)],
    };
    expect(emit(owner, [owner]).lines).toEqual([
      "0:42  [YOU] [PROC]   Blood Draw (heal proc)",
      "1:30  [YOU] [PROC]   Veteran Vitality (heal proc)",
    ]);
  });
  it("a Blood Draw that healed nothing prints no line: no heal row, a heal row with no health gained, another spell's heal (5b724629 r6 1:47)", () => {
    const base = unit("o", [aura("454871", "o", "o", 42)]);
    expect(emit(base, [base]).lines).toEqual([]);
    for (const healIn of [
      [gain("374606", 42, 0)],
      [gain("48743", 42)],
      [gain("374606", 45)],
      [gain("374606", 41)],
    ]) {
      const owner = { ...base, healIn };
      expect(emit(owner, [owner]).lines, JSON.stringify(healIn[0])).toEqual([]);
    }
  });
  it("Well-Honed Instincts and Gift of the Golden Val'kyr print no such line (one prints as its Frenzied Regeneration, the other heals nothing)", () => {
    const owner = unit("o", [
      aura("382912", "o", "o", 42),
      aura("393108", "o", "o", 90),
    ]);
    expect(emit(owner, [owner])).toEqual({ lines: [], emitted: false });
    expect(CRISIS_PROC_ANSWERS.get("382912")!.friendlyLine).toBeUndefined();
    expect(CRISIS_PROC_ANSWERS.get("393108")!.friendlyLine).toBeUndefined();
  });
  it("the label is the enemy side's for the same proc, and the legend names every talent that prints it", () => {
    expect(ENEMY_PROC_SAVES["31616"]!.effect).toBe(
      CRISIS_PROC_ANSWERS.get("31616")!.friendlyLine,
    );
    expect(HEAL_PROC_NAMES).toEqual([
      "Blood Draw",
      "Nature's Guardian",
      "Veteran Vitality",
    ]);
    for (const n of HEAL_PROC_NAMES) expect(HEAL_PROC_LEGEND).toContain(n);
    // only a `proc` marker carries the field
    for (const d of CRISIS_PROC_ANSWERS.values())
      if (d.friendlyLine) expect(d.kind).toBe("proc");
  });
});
