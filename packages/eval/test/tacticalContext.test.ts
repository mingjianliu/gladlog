import { renderDraft } from "../src/quality/tacticalPlan";
import { draftFixture } from "./tacticalFixture";
import type { RawFinding } from "@gladlog/analysis/src/analysis/types";
import { describe, expect, it } from "vitest";

import {
  reviewContext,
  tacticalContext,
  withContext,
} from "../scripts/roundState/tacticalContext";
import type { TimingInput } from "../scripts/roundState/tacticalPreflight";

const death = { id: "death:friend:89", t: 88.839, type: "death" } as const;
const setup = {
  id: "death-setup:friend:89:healer-locked",
  t: 83.053,
  type: "death-setup",
} as const;
const first = {
  kind: "SPELL_CAST_START",
  src: "enemy",
  dst: "owner",
  id: "33786",
  name: "Cyclone",
  at: 81000,
  line: 10,
};
const next = { ...first, at: 83000, line: 11 };
const kick = {
  kind: "SPELL_INTERRUPT",
  src: "friend",
  dst: "enemy",
  id: "1766",
  name: "Kick",
  at: 85323,
  line: 12,
};
const t: TimingInput = {
  start: 200000,
  owner: "owner",
  roster: { 1: "owner", 2: "friend", 3: "enemy" },
  enemies: ["enemy"],
  events: [death, setup],
  actions: [first, next, kick],
  bars: [{ src: "enemy", id: "33786", at: 81000, to: 82000, end: "completed" }],
  channels: [],
  controls: [
    { id: "24394", from: 83053, to: 86055 },
    { id: "107079", from: 86537, to: 88994 },
  ],
  windows: [],
};
const read = (v: Partial<TimingInput> = {}) =>
  tacticalContext({ ...t, ...v })[0];
describe("decision context", () => {
  it("reports the short gap, never distance or movement permission", () => {
    expect(read().gaps).toEqual([{ from: 86055, to: 86537, ms: 482 }]);
    expect(
      read({
        controls: [...t.controls, { id: "24394", from: 85500, to: 87000 }],
      }).gaps,
    ).toEqual([]);
    for (const id of ["unknown", "15487"])
      expect(
        read({ controls: [{ ...t.controls[0], id }, t.controls[1]] }).gaps,
      ).toEqual([]);
    expect(
      read({ controls: [{ ...t.controls[0], to: 85537 }, t.controls[1]] }).gaps,
    ).toEqual([]);
  });
  it("requires distinct starts with a resolved intervening end for the same enemy and spell", () => {
    expect(read().repeats).toEqual([
      { enemy: "3", spell: "Cyclone", first: 81000, next: 83000 },
    ]);
    for (const actions of [
      [first, next, next],
      [first, { ...next, id: "123" }],
      [first, { ...next, src: "friend" }],
      [first, { ...next, at: 90000 }],
    ])
      expect(read({ actions }).repeats).toEqual([]);
    for (const to of [null, 81000, 83000, 84000])
      expect(read({ bars: [{ ...t.bars[0], to }] }).repeats).toEqual([]);
  });
  it("keeps only teammate receipts in the cited window", () => {
    expect(read().teammateInterrupts).toEqual([
      { ally: "2", enemy: "3", action: "Kick", at: 85323 },
    ]);
    for (const change of [
      { src: "owner" },
      { src: "pet" },
      { src: "enemy" },
      { dst: "friend" },
      { at: 88840 },
      { at: 76838 },
      { kind: "SPELL_CAST_SUCCESS" },
    ])
      expect(
        read({ actions: [{ ...kick, ...change }] }).teammateInterrupts,
      ).toEqual([]);
  });
  it("links the same death only and flags prose without changing it", () => {
    const rows: RawFinding[] = [
      {
        eventIds: [setup.id],
        title: "Defense",
        severity: "med",
        category: "control",
        explanation:
          "Move away. Wait for a second Cyclone and ask your rogue to Kick.",
      },
    ];
    const w = tacticalContext({
      ...t,
      events: [
        death,
        setup,
        { ...setup, id: "death-setup:other:89:healer-locked" },
        { ...setup, t: 12, id: "death-setup:friend:89:other" },
      ],
    });
    expect(w[0].events).toEqual([death.id, setup.id]);
    expect(reviewContext(rows, w)[0].reasons).toEqual([
      "movement-window",
      "recast-hindsight",
      "teammate-availability",
    ]);
    expect(reviewContext(rows, [])).toEqual([]);
    const q =
      draftFixture("timing");
    expect(withContext(q, [])).toBe(q);
    expect(() => withContext(withContext(q, w), w)).toThrow();
  });
});
it("checks the cited spell rather than an unrelated repeat by another caster", () => {
  const row: RawFinding = {
    eventIds: [death.id],
    severity: "med",
    category: "control",
    title: "Timing",
    explanation: "Save Disrupt for the second Cyclone.",
  };
  const w = tacticalContext(t);
  expect(reviewContext([row], w)[0].reasons).toEqual(["recast-hindsight"]);
  expect(
    reviewContext(
      [{ ...row, explanation: "Save Disrupt for the second Fear." }],
      w,
    ),
  ).toEqual([]);
  expect(read({ bars: [{ ...t.bars[0], to: NaN }] }).repeats).toEqual([]);
});

it("separates earlier movement roots from the first casting lock", () => {
  const w = tacticalContext({
    ...t,
    controls: [],
    actions: [],
    events: [
      death,
      {
        ...setup,
        facts: { chain: "Roots (root) 79-81; Fear 84-89", chainFrom: "84" },
      },
    ],
  });
  expect(w[0].rootContext).toEqual([setup.id]);
  expect(w[0].gaps).toEqual([]);
  expect(
    renderDraft(withContext(
      draftFixture("timing"),
      w,
    )),
  ).toContain("Roots affect movement only");
});
