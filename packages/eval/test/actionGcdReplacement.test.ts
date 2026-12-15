import {
  type ICombatUnit,
  type ISpellEvent,
  LogEvent,
} from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import { buildActionGcd } from "../scripts/roundState/actionGcd";
import { replacementGcdGates } from "../scripts/roundState/actionGcdReplacement";
import { replaceAtPress } from "../scripts/roundState/actionSequence";
import type { AlternativeConstraint } from "../scripts/roundState/alternatives";

const actorId = "caster",
  targetId = "ally",
  atMs = 5000;
const cast = (spellId: string, timestamp: number, lineIndex: number) =>
  ({
    srcUnitId: actorId,
    destUnitId: targetId,
    spellId,
    timestamp,
    logLine: { timestamp, lineIndex, event: LogEvent.SPELL_CAST_SUCCESS },
  }) as ISpellEvent;
function fixture(
  original = "33076",
  substitute = "2050",
  extra: ISpellEvent[] = [],
) {
  // Shifted 12.1.7 instant pair. The second success witnesses one slot.
  const presses = [
    cast("2050", atMs - 1159, 1),
    ...extra,
    cast(original, atMs, 3),
  ];
  const unit = {
    id: actorId,
    spellCastEvents: presses,
    castStartEvents: [],
    actionIn: [],
    auraEvents: [],
    healOut: [],
    advancedActions: [],
  } as unknown as ICombatUnit;
  const own = {
    unit,
    presses,
    gcd: buildActionGcd(unit, 0, 10000),
    clock: () => 0,
  };
  const pressed = {
    actorId,
    selectedTargetId: targetId,
    atMs,
    line: 3,
    spellId: original,
  };
  const candidate = { actorId, targetId, kind: "heal", spellId: substitute };
  const gates: AlternativeConstraint[] = [
    "control",
    "cooldown",
    "life",
    "castTime",
    "school",
    "commitment",
    "resource",
    "reach",
  ].map((key) => ({ key, state: "supported", reason: key, refs: [key] }));
  gates.push(own.gcd(substitute, atMs - 1, 0));
  return {
    own,
    pressed,
    candidate,
    gates,
    swap: () => replacementGcdGates(own, pressed, candidate, gates),
  };
}

describe("retrospective exchange of a confirmed GCD slot", () => {
  it("trades the original instant without granting an additional action", () => {
    const { own, pressed, candidate, gates, swap } = fixture();
    const before = structuredClone(gates);
    expect(replaceAtPress(pressed, candidate, gates)).toBeUndefined();
    const after = swap();
    expect(after.at(-1)).toMatchObject({
      state: "supported",
      code: "gcd-replacement-slot",
    });
    expect(replaceAtPress(pressed, candidate, after)).toMatchObject({
      original: "33076",
      substitute: "2050",
      refs: expect.arrayContaining([
        "slot:caster@5000/33076",
        "instead:caster@5000/2050",
        "L3",
        "DB2:StartRecoveryCategory/2050/133",
        "DB2:StartRecoveryCategory/33076/133",
      ]),
    });
    expect(gates).toEqual(before);
    expect(own.gcd("2050", atMs - 1, 0)).toEqual(before.at(-1));
    expect(own.gcd("2050", atMs + 1, 0).state).toBe("unknown");
  });
  it("keeps all other constraints including a veto", () => {
    const { pressed, candidate, gates, swap } = fixture();
    gates[1]!.state = "restricted";
    const after = swap();
    expect(after[1]).toBe(gates[1]);
    expect(replaceAtPress(pressed, candidate, after)).toBeUndefined();
  });
  it("requires a real line, exact actors, target, preceding clock and separate proposal", () => {
    const { own, pressed, candidate, gates } = fixture();
    for (const patch of [
      { line: null },
      { line: 1 },
      { actorId: "other" },
      { selectedTargetId: "other" },
      { atMs: atMs + 1 },
      { spellId: "17" },
    ])
      expect(
        replacementGcdGates(own, { ...pressed, ...patch }, candidate, gates),
      ).toBe(gates);
    for (const patch of [
      { actorId: "other" },
      { targetId: "other" },
      { spellId: "33076" },
      { kind: "mobility" },
    ])
      expect(
        replacementGcdGates(own, pressed, { ...candidate, ...patch }, gates),
      ).toBe(gates);
    expect(
      replacementGcdGates(
        { ...own, clock: (ms) => (ms === atMs ? atMs : 0) },
        pressed,
        candidate,
        gates,
      ),
    ).toBe(gates);
    expect(
      replacementGcdGates({ ...own, presses: [] }, pressed, candidate, gates),
    ).toBe(gates);
    const forged = own.presses.map((r) => ({ ...r, destUnitId: "other" }));
    expect(
      replacementGcdGates(
        { ...own, presses: forged },
        { ...pressed, selectedTargetId: "other" },
        { ...candidate, targetId: "other" },
        gates,
      ),
    ).toBe(gates);
    const stale = [own.gcd("2050", atMs - 2, 0)];
    expect(replacementGcdGates(own, pressed, candidate, stale)).toBe(stale);
  });
  it("excludes channel, hard cast, companion, passive, echo, separate category and off-GCD IDs on either side", () => {
    for (const id of [
      "47540",
      "2061",
      "774",
      "415388",
      "361195",
      "264735",
      "42292",
    ]) {
      for (const f of [fixture(id), fixture(undefined, id)])
        expect(f.swap(), id).toBe(f.gates);
    }
  });
  it("rejects a crowded slot, without reading later lines", () => {
    const pair = fixture(undefined, undefined, [cast("17", atMs, 2)]);
    expect(pair.swap()).toBe(pair.gates);
    const future = fixture(undefined, undefined, [
      cast("17", atMs, 4),
      cast("17", atMs + 1, 5),
    ]);
    expect(future.swap()).toEqual(fixture().swap());
  });
});
