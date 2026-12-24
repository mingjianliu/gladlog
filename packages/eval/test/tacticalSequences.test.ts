import type { RawFinding } from "@gladlog/analysis/src/analysis/types";
import { describe, expect, it } from "vitest";

import type { AlternativeWindow } from "../scripts/roundState/alternatives";
import {
  timingCards,
  type TimingInput,
} from "../scripts/roundState/tacticalPreflight";
import {
  protectionLimit,
  reviewBreakClaims,
  reviewSequences,
  sequenceCards,
  withSequences,
} from "../scripts/roundState/tacticalSequences";
import type { TacticalPlan } from "../src/quality/tacticalPlan";
import { draftFixture } from "./tacticalFixture";

const eventId = "cc-avoidable:me:360806:140";
const cast = { src: "enemy", dst: "me", name: "Sleep Walk", id: "360806" };
const t: TimingInput = {
  owner: "me",
  roster: { 1: "me", 2: "enemy" },
  start: 1000000,
  enemies: ["enemy"],
  channels: [],
  windows: [],
  events: [
    {
      id: eventId,
      t: 140,
      type: "cc-avoidable",
      facts: { avoidableWith: "Nullifying Shroud" },
    },
  ],
  actions: [
    { ...cast, kind: "SPELL_CAST_START", at: 139360, line: 1 },
    { ...cast, kind: "SPELL_CAST_SUCCESS", at: 140554, line: 2 },
    { ...cast, kind: "SPELL_AURA_APPLIED", at: 140567, line: 3 },
  ],
  bars: [
    { src: "enemy", id: cast.id, at: 139360, to: 140554, end: "completed" },
  ],
  controls: [{ id: "203337", from: 136493, to: 140488 }],
};
const read = (v: TimingInput) => sequenceCards(v, timingCards(v));
const quote =
  "Before the first control use Verdant Embrace so {{avoidableWith}} stays active for the next CC.";
const plan: TacticalPlan = {
  eventId,
  actor: 1,
  target: 1,
  action: "Verdant Embrace",
  timing: "general",
  kind: "cast",
  mode: "conditional",
  cue: null,
  requires: [],
  quote,
};
const f: RawFinding = {
  title: "Setup",
  category: "control",
  severity: "med",
  eventIds: [eventId],
  explanation: "At {{t}}. " + quote,
};
const check = (p = plan, audit = (rows: RawFinding[]) => rows) =>
  reviewSequences(read(t), 1, [{ index: 0, plan: p }], [f], audit);
describe("sequence evidence", () => {
  it("distinguishes consumed, expiry, ties and unknowns", () => {
    expect(protectionLimit(10, 3009, 3000)).toBe("within-duration-only");
    expect(protectionLimit(10, 3010, 3000)).toBe("expired");
    expect(protectionLimit(10, 50, 3000, 49)).toBe("consumed");
    for (const x of [10, 50, NaN])
      expect(protectionLimit(10, 50, 3000, x)).toBe("unknown");
  });
  it("joins a recorded control to the landing even without a cue", () => {
    expect(read(t).effects[0]).toMatchObject({
      preControlCoverage: "expired",
      priorControlAt: 136493,
      landing: 140567,
    });
    expect(
      read({ ...t, controls: [{ ...t.controls[0], from: 138000 }] }).effects[0],
    ).toMatchObject({
      preControlCoverage: "within-duration-only",
      ifFirstControlSpendsCharge: "consumed",
    });
    for (const v of [
      { events: [{ ...t.events[0], facts: {} }] },
      { actions: t.actions.slice(0, 2) },
      { controls: [...t.controls, ...t.controls] },
    ])
      expect(read({ ...t, ...v }).effects).toEqual([]);
  });
  it("rechecks local changes without inheriting the plan", () => {
    expect(check().reports[0].edit).toBe("draft");
    expect(check().findings[0].explanation).toContain("At {{t}}. Do not count");
    expect(
      check(plan, (rows) => rows.filter((r) => r.explanation === f.explanation))
        .reports[0].edit,
    ).toBe("audit-rejected");
    expect(check({ ...plan, actor: 2 }).reports).toEqual([]);
    expect(check({ ...plan, mode: "credit" }).reports).toEqual([]);
    for (const p of [{ target: 2 }, { quote: "Verdant Embrace" }])
      expect(check({ ...plan, ...p }).reports[0].edit).toBe("review");
  });
  it("keeps only same-actor, same-recipient chains strictly before the deadline", () => {
    const chain = {
      actorId: "me",
      breakId: "336126",
      atMs: t.start + 1800,
      removed: ["x"],
      step: {
        spellId: "123",
        targetId: "me",
        delaysMs: [0, 250],
        openInputs: ["resource"],
        refs: [],
      },
      observedDelayMs: null,
    };
    const win = {
      cause: "death",
      targetId: "me",
      anchorMs: t.start + 2000,
      fromMs: t.start + 1000,
      toMs: t.start + 2000,
      chains: [chain],
      options: ["336126", "123"].map((spellId) => ({
        actorId: "me",
        targetId: "me",
        spellId,
        label: spellId,
        status: "blocked",
        snapshotMs: t.start + 1100,
        constraints: [],
      })),
    } as unknown as AlternativeWindow;
    const v: TimingInput = {
      ...t,
      windows: [win],
      events: [{ id: "death:me:2", t: 2, type: "death" }],
    };
    const pairs = (change: Partial<typeof chain>) =>
      read({ ...v, windows: [{ ...win, chains: [{ ...chain, ...change }] }] })
        .rescues[0].medallionThenInstant;
    expect(pairs({})).toEqual([
      {
        at: 1800,
        follow: "123",
        target: "1",
        deadlineOnlyDelaysMs: [0],
        open: ["resource"],
      },
    ]);
    const priced = { ...chain.step, payment: {
      buttonId: "774", basis: "mana" as const, balance: "covered" as const,
      nominalMana: 4725, sample: { ageMs: 82, line: 345, mana: 15555 },
    } };
    const [card] = pairs({ step: priced });
    expect(card).toMatchObject({ budgetAtSnapshot: {
      buttonId: "774", nominalMana: 4725, sampleAgeMs: 82, provesExecution: false,
    } });
    expect(JSON.stringify(card)).not.toContain("15555");
    expect(JSON.stringify(card)).not.toContain("345");
    const composite = { ...chain.step, payment: {
      buttonId: "364343", basis: "multiple" as const, balance: "short" as const,
      nominalMana: 4750, token: { type: 19, required: 2, state: "granted" as const,
        waiver: { aura: "369299", effect: 914512, ageMs: 25, remaining: 1, line: 84247 } },
    } };
    const [withToken] = pairs({ step: composite });
    expect(withToken).toMatchObject({ open: ["resource"], budgetAtSnapshot: {
      manaComponentOnly: "short", provesExecution: false,
      token: { state: "granted", type: 19, required: 2, waiverAura: "369299", waiverEffect: 914512 },
    } });
    expect(JSON.stringify(withToken)).not.toContain("84247");
    expect(card.budgetAtSnapshot).not.toHaveProperty("followUpManaWaiver");
    const freeStep = { ...chain.step, openInputs: [], payment: {
      buttonId: "8936", basis: "mana" as const, nominalMana: 6300,
      manaWaiver: { aura: "132158", effect: 170814, powerRow: 367,
        line: 84247, activationLine: 84248, rosterLine: 84249 },
    } };
    const [free] = pairs({ step: freeStep });
    expect(free.budgetAtSnapshot).toMatchObject({
      nominalMana: 6300, provesExecution: false,
      followUpManaWaiver: { aura: "132158", effect: 170814, powerRow: 367 },
    });
    expect(JSON.stringify(free)).not.toMatch(/8424[789]|manaComponentOnly/);
    const manaStep = { ...chain.step, payment: {
      buttonId: "85673", basis: "multiple" as const, nominalMana: 50000,
      manaWaiver: { talent: 468454, effect: 1182148, powerRow: 305305, rosterLine: 84249 },
    } };
    const [manaOnly] = pairs({ step: manaStep });
    expect(manaOnly).toMatchObject({ open: ["resource"], budgetAtSnapshot: {
      nominalMana: 50000, basis: "multiple", provesExecution: false,
      followUpManaWaiver: { talent: 468454, effect: 1182148, powerRow: 305305 },
    } });
    expect(JSON.stringify(manaOnly)).not.toMatch(/84249|token|manaComponentOnly/);
    const paidStep = { ...chain.step, payment: {
      buttonId: "8936", basis: "mana" as const, nominalMana: 6300, breakMana: 1150,
      balance: "short" as const, manaWaiver: {
        aura: "16870", effect: 8561, powerRow: 367, line: 84247, rosterLine: 84249 },
    } };
    const [paidBreak] = pairs({ step: paidStep });
    expect(paidBreak).toMatchObject({ open: ["resource"], budgetAtSnapshot: {
      breakMana: 1150, manaComponentOnly: "short", followUpManaWaiver: { aura: "16870" },
    } });
    const token = composite.payment.token;
    const withWaiver = { ...composite, payment: { ...composite.payment, token: {
      ...token, waiver: { ...token.waiver, manaEffect: 1027211 },
    } } };
    const [both] = pairs({ step: withWaiver });
    expect(both.budgetAtSnapshot?.token?.manaWaiverEffect).toBe(1027211);
    const withRecovery = { ...composite, payment: { ...composite.payment, token: {
      type: 19, required: 2, state: "stale" as const, recovery: {
        estimateOnly: true, sourceLine: 84247, ageMs: 6100, afterDebit: 1, cap: 5, base: 1,
        boosts: [], gain: 1.22, low: 2, high: 3,
      },
    } } };
    const [estimate] = pairs({ step: withRecovery });
    expect(estimate.budgetAtSnapshot?.token).not.toHaveProperty("recovery");
    expect(estimate.open).toEqual(["resource"]);
    expect(JSON.stringify(estimate)).not.toContain("84247");
    for (const change of [
      { actorId: "other" },
      { step: { ...chain.step, targetId: "other" } },
      { atMs: t.start + 2000 },
      { atMs: NaN },
      { removed: [] },
    ])
      expect(pairs(change)).toEqual([]);
    expect(read({ ...v, windows: [win, win] }).rescues).toEqual([]);
    const prompt = draftFixture("timing");
    expect(() => withSequences({ ...prompt, stages: new Map() }, read({ ...v, windows: [] }))).toThrow();
    const empty = read({ ...v, windows: [] });
    expect(withSequences(prompt, empty)).toBe(prompt);
    expect(() => withSequences(withSequences(prompt, read(v)), empty)).toThrow(/Invalid evidence stage/);
    expect(() =>
      withSequences(withSequences(prompt, read(v)), read(v)),
    ).toThrow();
  });
});

it("holds secondary timing and outcome claims without borrowing a later window", () => {
  const row = {
    ...f,
    eventIds: ["death-setup:other:35:healer-locked"],
    explanation:
      "There was overlap. The first moment you could trinket was after trap. Trinketing would have given you all your heals.",
  };
  expect(reviewBreakClaims([row])).toEqual([
    {
      findingIndex: 0,
      reasons: ["break-boundary", "break-outcome"],
      edit: "review",
    },
  ]);
  expect(
    reviewBreakClaims([
      { ...row, explanation: "Your trinket was already spent." },
      f,
    ]),
  ).toEqual([]);
});

it("requires an actual break proposal, not a spent trinket or teammate context", () => {
  const id = "death:me:2";
  const probe = (quote: string, action = "Wall") =>
    reviewSequences(
      {
        effects: [],
        rescues: [{ events: [id], anchor: 2000, medallionThenInstant: [] }],
      },
      1,
      [{ index: 0, plan: { ...plan, eventId: id, quote, action } }],
      [{ ...f, eventIds: [id], explanation: quote }],
      (rows) => rows,
    ).reports;
  expect(probe("Once your trinket is spent, use Wall.")).toEqual([]);
  expect(
    probe("Call for help while your healer has trinket and Fade issues."),
  ).toEqual([]);
  expect(probe("Trinket the stun then use Wall.")[0].reason).toBe(
    "no-linked-pair",
  );
  expect(probe("Break so you can heal.", "Gladiator's Medallion")[0].edit).toBe(
    "review",
  );
});
