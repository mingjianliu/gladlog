import { findingsPromptParts } from "@gladlog/analysis/src/analysis/buildFindingsPrompt";
import { renderDraft } from "../src/quality/tacticalPlan";
import {
  type TacticalPlan,
  withTacticalPlans,
} from "../src/quality/tacticalPlan";
import { describe, expect, it } from "vitest";

import type { AlternativeWindow } from "../scripts/roundState/alternatives";
import {
  citedTiming,
  timingCards,
  type TimingInput,
  traceTiming,
  withTimingCards,
} from "../scripts/roundState/tacticalPreflight";

const death = { id: "death:owner:29", type: "death", t: 29.398 } as const;
const bar = { src: "enemy", id: "10", at: 25545, to: 27231, end: "completed" };
const start = {
  at: 25545,
  kind: "SPELL_CAST_START",
  id: "10",
  src: "enemy",
  name: "Bolt",
  line: 2,
  dst: "unknown",
};
const cast = {
  ...start,
  at: 27231,
  kind: "SPELL_CAST_SUCCESS",
  line: 3,
  dst: "owner",
};
const prior = {
  ...cast,
  src: "owner",
  at: 24002,
  id: "99",
  name: "Kick",
  line: 1,
  dst: "enemy",
};
const data: TimingInput = {
  owner: "owner",
  roster: { 1: "owner", 2: "enemy" },
  enemies: ["enemy"],
  start: 100000,
  actions: [prior, start, cast],
  controls: [
    { id: "a", from: 24051, to: 26779 },
    { id: "b", from: 26238, to: 29398 },
  ],
  events: [death],
  windows: [],
  bars: [bar],
  channels: [],
};
const plan: TacticalPlan = {
  eventId: death.id,
  actor: 1,
  target: 1,
  action: "Wall",
  kind: "cast",
  mode: "conditional",
  cue: { source: 2, spell: "Bolt", second: 25 },
  timing: "at",
  requires: [],
  quote: "Wall.",
};
describe("timing evidence before generation", () => {
  it("keeps earlier actions before a later cue, even when two completions share a timestamp", () => {
    const { casts } = timingCards({
      ...data,
      actions: [...data.actions, { ...cast, line: 4 }],
    });
    expect(casts).toMatchObject([
      {
        start: 25545,
        end: 27231,
        completionLines: [3, 4],
        earlierSuccess: { at: 24002 },
        longestGapMs: 0,
        belowReactionReference: true,
      },
    ]);
  });
  it("does not guess a recipient or reuse a success from another source", () => {
    for (const actions of [
      [start, { ...cast, src: "other" }],
      [...data.actions, { ...cast, line: 4, dst: "other" }],
      [...data.actions, { ...start, line: 7 }],
    ])
      expect(timingCards({ ...data, actions }).casts).toEqual([]);
  });
  it("distinguishes release to completion from application and does not attribute a recast", () => {
    const input: TimingInput = {
      ...data,
      events: [{ id: "cc-avoidable:owner:10:27", type: "cc-avoidable", t: 27 }],
      controls: [{ id: "c", from: 23999, to: 27165 }],
      actions: [
        ...data.actions,
        { ...cast, kind: "SPELL_AURA_APPLIED", at: 27244, line: 5 },
      ],
    };
    const later = { ...cast, at: 29000, line: 8 };
    const repeat: TimingInput = {
      ...input,
      events: [
        ...input.events,
        { id: "cc-avoidable:owner:10:29", type: "cc-avoidable", t: 29 },
      ],
      actions: [
        ...input.actions,
        later,
        { ...later, kind: "SPELL_AURA_APPLIED", at: 29012, line: 9 },
      ],
    };
    expect(timingCards(repeat).casts).toMatchObject([{ effectLine: 5 }]);
    const cards = timingCards(input);
    const ids = ["cc-avoidable:owner:10:27"];
    const base = withTacticalPlans(
      findingsPromptParts(
        [{ id: ids[0], type: "cc-avoidable", facts: {}, unitNames: [], t: 27 }],
        '- "cc-avoidable": Coach reacting with this tool next time.\nOther guidance',
        "Priest",
      ),
    );
    const guarded = withTimingCards(base, cards);
    expect(renderDraft(guarded)).toContain("BEFORE the first control");
    expect(renderDraft(guarded)).toContain("Coach reacting with this tool next time.");
    expect(renderDraft(guarded)).toContain("Other guidance");
    expect(renderDraft(withTimingCards(base, timingCards(data)))).toContain(
      "Coach reacting with this tool next time.",
    );
    expect(citedTiming(ids, cards, "owner", input.actions)).toMatchObject([
      { longestGapMs: 66, reviewShortReaction: true },
    ]);
    expect(citedTiming(ids, cards, "other", input.actions)).toEqual([]);
    expect(
      citedTiming(["cc-avoidable:owner:11:27"], cards, "owner", input.actions),
    ).toEqual([]);
    expect(
      citedTiming(
        ids,
        { ...cards, casts: [...cards.casts, ...cards.casts] },
        "owner",
        input.actions,
      ),
    ).toEqual([]);
    expect(timingCards(input).casts).toMatchObject([
      {
        effect: 27244,
        end: 27231,
        longestGapMs: 66,
        reactionLimit: expect.stringContaining("Do not prescribe"),
      },
    ]);
    expect(
      timingCards({
        ...input,
        actions: [...input.actions, { ...cast, line: 6, at: 27233 }],
      }).casts,
    ).toEqual([]);
  });
  it("keeps channels separate from bars and excludes inferred ends", () => {
    const c = {
      ...data,
      bars: [],
      channels: [{ ...bar, at: cast.at, to: 29000, end: "removed" }],
    };
    expect(timingCards(c).casts[0]).toMatchObject({
      kind: "channel",
      start: 27231,
      end: 29000,
    });
    expect(
      timingCards({ ...c, channels: [{ ...c.channels[0], end: "inferred" }] })
        .casts,
    ).toEqual([]);
  });
  it("only associates the exact owner interrupt receipt", () => {
    const e: TimingInput = {
      ...data,
      events: [{ type: "kick-eaten", id: "kick-eaten:owner:27", t: 27.231 }],
      actions: [{ ...cast, kind: "SPELL_INTERRUPT", src: "pet" }],
    };
    expect(timingCards(e).interrupts).toMatchObject([
      { at: 27231, source: "non-roster source" },
    ]);
    expect(
      timingCards({ ...e, actions: [...e.actions, ...e.actions] }).interrupts,
    ).toEqual([]);
  });
  it("keeps the time unit, owner, subject, recipient and action constraints together", () => {
    const option = {
      actorId: "owner",
      targetId: "owner",
      label: "Wall",
      spellId: "44",
      snapshotMs: 125500,
      firstEvidenceMs: 125500,
      status: "conditional",
      constraints: [
        { key: "gcd", state: "supported" },
        { key: "sight", state: "unknown", required: false },
      ],
    };
    const window = {
      cause: "death",
      targetId: "owner",
      anchorMs: 129398,
      fromMs: 125000,
      toMs: 129398,
      options: [
        option,
        { ...option, actorId: "enemy" },
        { ...option, snapshotMs: 125501 },
        { ...option, targetId: "other" },
      ],
    } as unknown as AlternativeWindow;
    const cards = timingCards({ ...data, windows: [window], bars: [] });
    expect(cards.windows).toMatchObject([
      {
        anchor: 29398,
        options: [{ at: 25500, checks: ["gcd=supported", "sight=unknown*"] }],
      },
    ]);
    expect(traceTiming(plan, cards, 1).state).toBe("linked");
    expect(traceTiming({ ...plan, target: 2 }, cards, 1).state).toBe(
      "unmatched",
    );
    expect(
      timingCards({ ...data, windows: [{ ...window, anchorMs: 129399 }] })
        .windows,
    ).toEqual([]);
  });
  it("flags short windows for review only, retaining ambiguities", () => {
    const cards = timingCards(data);
    expect(traceTiming(plan, cards, 1)).toMatchObject({
      reviewShortReaction: true,
      lines: [2],
    });
    expect(traceTiming({ ...plan, mode: "credit" }, cards, 1)).toMatchObject({
      reviewShortReaction: false,
    });
    expect(
      traceTiming(
        plan,
        { ...cards, casts: [...cards.casts, ...cards.casts] },
        1,
      ).state,
    ).toBe("ambiguous");
    expect(traceTiming({ ...plan, cue: null }, cards, 1).state).toBe("general");
  });
  it("is opt-in and cannot be applied twice", () => {
    const base = withTacticalPlans(findingsPromptParts([], "CTX", "Priest"));
    const input = withTimingCards(base, timingCards(data));
    expect(renderDraft(input)).toContain("Timing evidence (private");
    expect(renderDraft(base)).not.toContain("Timing evidence (private");
    expect(() => withTimingCards(input, timingCards(data))).toThrow();
  });
});

it("separates a reflected channel from damage on the selected recipient", () => {
  const missed = { ...cast, line: 30, kind: "SPELL_MISSED", miss: "REFLECT" };
  const tick = {
    ...cast,
    line: 40,
    kind: "SPELL_PERIODIC_DAMAGE",
    dst: "enemy",
    at: 28000,
  };
  const c = {
    ...data,
    bars: [],
    channels: [{ ...bar, at: cast.at, to: 29000, end: "removed" }],
  };
  const hit = timingCards({ ...c, actions: [cast, missed, tick] }).casts[0];
  expect(hit.recipient).toBeUndefined();
  expect(hit.reflection).toMatchObject({
    intendedRecipient: "1",
    missedLines: [30],
    observedCasterDamageLines: [40],
  });
  for (const patch of [
    { src: "other" },
    { dst: "other" },
    { id: "other" },
    { at: cast.at + 1 },
    { miss: "IMMUNE" },
  ]) {
    const unchanged = timingCards({
      ...c,
      actions: [cast, { ...missed, ...patch }, tick],
    }).casts[0];
    expect(unchanged.reflection).toBeUndefined();
    expect(unchanged.recipient).toBe("1");
  }
});
