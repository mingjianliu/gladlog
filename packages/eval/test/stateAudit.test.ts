import { expect, it } from "vitest";

import { auditRoundStates } from "../scripts/roundState/stateAudit";
const start = Date.UTC(2026, 11, 13, 12);
const actor = "Player-1-A",
  target = "Player-1-B";
const players = [
  { id: actor, side: 0, healer: true },
  { id: target, side: 0, healer: false },
];
const success = (id: string) =>
  `12/13/2026 12:00:01.000+0  SPELL_CAST_SUCCESS,${actor},"A",0x511,0x0,${target},"B",0x512,0x0,${id},"spell",0x2`;
const missing = {
  state: "missing",
  sampleMs: null,
  sampleLine: null,
  method: null,
  samples: [],
  ageMs: null,
  point: null,
} as const;
type Event = Parameters<typeof auditRoundStates>[4][number];
const e: Event = {
  actor,
  target,
  id: "357170",
  line: 0,
  name: "x",
  kind: "cast",
  observed: true,
  second: 1,
  auraLine: null,
  beforeRead: null,
  cooldownBefore: "unknown",
  withinSlack: false,
  position: {
    actor: { ...missing, samples: [] },
    target: { ...missing, samples: [] },
  },
  triggerLine: null,
  effectLine: null,
  effectTargetId: null,
  healLine: null,
  rangeReference: null,
  distance: null,
  missing: false,
  observedOnly: false,
  obstacle: false,
  outside: false,
};
const check = (entries: Event[], id = e.id) =>
  auditRoundStates([success(id)], start, 3, players, entries);
it("checks every raw success and rejects duplicate or misattributed effects", () => {
  expect(check([e]).failures).toEqual([]);
  expect(check([]).failures[0].rule).toBe("success-anchor");
  expect(check([e, e]).failures[0].rule).toBe("missing-or-duplicate-anchor");
  expect(check([{ ...e, id: "361195" }], "361195").failures[0].rule).toBe(
    "effect-as-press",
  );
  expect(check([{ ...e, auraLine: 0 }]).failures[0].rule).toBe("aura-anchor");
});
it("keeps model residuals separate and detects impossible readings", () => {
  const cooling = {
    ...e,
    cooldownBefore: "on-cooldown-modeled",
    beforeRead: {
      atMs: start + 999,
      state: "on-cooldown-modeled",
      nextPressMs: null,
      pressMs: start,
      readyMs: start + 2000,
      basis: "model",
      returnWithinSlack: false,
    },
  };
  expect(check([cooling])).toEqual({
    failures: [],
    cooldown: [0],
    spatial: [],
  });
  expect(
    check([{ ...cooling, withinSlack: true }]).failures.map((x) => x.rule),
  ).toContain("cooldown-boundary");
  const position = {
    ...e.position!,
    actor: { ...e.position!.actor, sampleMs: start + 1001 },
  };
  expect(
    check([{ ...e, position, obstacle: true }]).failures.map((f) => f.rule),
  ).toEqual(["future-position", "position-distance"]);
  expect(
    check([
      {
        ...e,
        position: {
          ...position,
          actor: {
            ...position.actor,
            state: "fresh",
            sampleMs: start,
            sampleLine: 0,
          },
        },
      },
    ]).failures[0].rule,
  ).toBe("position-anchor");
});
