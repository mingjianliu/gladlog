import type { CandidateEvent } from "@gladlog/analysis/src/analysis/types";
import { castBarOutcomesOf } from "@gladlog/analysis/src/utils/castBarOutcomes";
import { channelSpans } from "@gladlog/analysis/src/utils/castCommitSpans";
import { REACTION_WINDOW_S } from "@gladlog/analysis/src/utils/cooldowns";

import type { Action } from "../../src/quality/tacticalAudit";
import { controlGaps } from "../../src/quality/tacticalWindows";
import { type AlternativeWindow, analyzeAlternatives } from "./alternatives";
import type { loadTacticalRound } from "./tacticalReplay";

type Span = {
  src: string;
  id: string;
  at: number;
  to: number | null;
  end: string;
};
export interface TimingInput {
  start: number;
  owner: string;
  roster: Record<number, string>;
  enemies: readonly string[];
  actions: readonly Action[];
  controls: readonly { id: string; from: number; to: number }[];
  windows: readonly AlternativeWindow[];
  bars: Span[];
  channels: Span[];
  events: readonly (Pick<CandidateEvent, "id" | "type" | "t"> &
    Partial<Pick<CandidateEvent, "facts">>)[];
}

export function timingInput(
  loaded: ReturnType<typeof loadTacticalRound>,
  roster: ReadonlyMap<number, string>,
): TimingInput {
  const { r, streams, evidence, me, candidates } = loaded;
  const { windows } = analyzeAlternatives({ ...r, rawStreams: () => streams });
  return {
    start: r.start,
    owner: me.id,
    roster: Object.fromEntries(roster),
    enemies: [...evidence.enemies],
    actions: evidence.actions,
    controls: evidence.controls,
    events: candidates,
    windows,
    bars: r.players.flatMap((unit) =>
      castBarOutcomesOf({
        unit,
        startMs: r.start,
        failed: streams.castFailed,
      }).map((b) => ({
        src: unit.id,
        id: b.id,
        at: Math.round(b.t * 1000),
        end: b.end.kind,
        to: b.end.kind === "none" ? null : Math.round(b.end.atS * 1000),
      })),
    ),
    channels: r.players.flatMap((unit) =>
      channelSpans(unit).map((b) => ({
        src: unit.id,
        id: b.spellId,
        at: b.castMs - r.start,
        end: b.endedBy,
        to: b.endMs - r.start,
      })),
    ),
  };
}

export function timingCards(i: TimingInput) {
  const pid = (id: string) =>
    Object.keys(i.roster).find((k) => i.roster[+k] === id);
  const successes = i.actions.filter((a) => a.kind === "SPELL_CAST_SUCCESS");
  const timeline = (span: Span, channel: boolean) => {
    const { src, id, at, to, end } = span;
    if (
      !i.enemies.includes(src) ||
      to === null ||
      to <= at ||
      at < 0 ||
      end === "inferred"
    )
      return [];
    const starts = i.actions.filter(
      (a) =>
        a.src === src &&
        a.at === at &&
        a.id === id &&
        a.kind === (channel ? "SPELL_CAST_SUCCESS" : "SPELL_CAST_START"),
    );
    if (starts.length !== 1) return [];
    const finished = successes.filter(
      (a) => a.src === src && a.id === id && a.at === to,
    );
    const recipient = channel
      ? starts[0]
      : end === "completed" && finished.length === 1
        ? finished[0]
        : undefined;
    // Never let a subsequent cast's application shadow the first one.
    // Equality with a new completion remains ambiguous for this bar.
    const next = successes.find(
      (a) => a.src === src && a.id === id && a.at > to,
    );
    const landed = i.actions.filter(
      (a) =>
        a.src === src &&
        a.id === id &&
        a.kind === "SPELL_AURA_APPLIED" &&
        a.dst === i.owner &&
        a.at >= to &&
        (!next || a.at < next.at) &&
        i.events.some(
          (e) =>
            e.type === "cc-avoidable" &&
            e.id.split(":")[1] === i.owner &&
            e.id.split(":")[2] === id &&
            Math.floor(a.at / 1000) === Math.floor(e.t),
        ),
    );
    const aura =
      !channel &&
      end === "completed" &&
      recipient?.dst === i.owner &&
      landed.length === 1
        ? landed[0]
        : undefined;
    // A queued instant can finish beside a long cast. Retain every
    // same-time witness and only carry a shared recipient, never pick a line.
    const target =
      recipient?.dst ??
      (!channel &&
      end === "completed" &&
      new Set(finished.map((a) => a.dst)).size === 1
        ? finished[0]?.dst
        : undefined);
    const close = i.events.filter(
      (e) =>
        e.type === "death" &&
        e.id.split(":")[1] === target &&
        at <= Math.round(e.t * 1000) &&
        Math.round(e.t * 1000) - at <= 6000,
    );
    if (!aura && !close.length) return [];
    // A target in CAST_SUCCESS isn't evidence of delivery. Associate
    // reflection only at the exact channel activation / completion.
    const activation = channel ? at : to;
    const reflection = i.actions.filter(
      (a) =>
        a.kind === "SPELL_MISSED" &&
        a.miss === "REFLECT" &&
        a.src === src &&
        a.id === id &&
        a.dst === target &&
        a.at === activation,
    );
    const selfTicks =
      reflection.length && channel
        ? i.actions.filter(
            (a) =>
              a.kind === "SPELL_PERIODIC_DAMAGE" &&
              a.src === src &&
              a.dst === src &&
              a.id === id &&
              a.at > activation &&
              a.at < to,
          )
        : [];
    const controls = i.controls
      .filter((c) => c.from < to && c.to > at)
      .map(({ from, to, id }) => ({ from, to, id }));
    const gaps = controlGaps(at, to, controls);
    const longest = Math.max(0, ...gaps.map((g) => g.to - g.from));
    const prior = successes
      .filter((a) => a.src === i.owner && a.at < at && at - a.at <= 3000)
      .at(-1);
    return [
      {
        kind: channel ? "channel" : "bar",
        source: pid(src),
        spell: starts[0].name,
        start: at,
        startLine: starts[0].line,
        end: to,
        outcome: end,
        completionLines:
          !channel && end === "completed"
            ? finished.map((a) => a.line)
            : undefined,
        recipient: !reflection.length && target ? pid(target) : undefined,
        reflection: reflection.length
          ? {
              intendedRecipient: target ? pid(target) : undefined,
              missedLines: reflection.map((a) => a.line),
              observedCasterDamageLines: selfTicks.map((a) => a.line),
              note: "Reflected at activation. Credit the reflection. Do not treat the selected target as taking the channel or recommend spending an interrupt on that reflected cast.",
            }
          : undefined,
        reactionLimit:
          aura && longest < REACTION_WINDOW_S * 1000
            ? "The longest control gap is below the reaction reference. Do not prescribe a press between release and this landing, even 'immediately'. Discuss planning before the control chain, or omit the suggestion. Never claim the spell would have prevented the outcome."
            : undefined,
        effect: aura?.at,
        effectLine: aura?.line,
        ownerControl: controls,
        longestGapMs: longest,
        belowReactionReference: longest < REACTION_WINDOW_S * 1000,
        earlierSuccess: prior
          ? { spell: prior.name, at: prior.at, line: prior.line }
          : undefined,
      },
    ];
  };
  const casts = [
    ...i.bars.flatMap((b) => timeline(b, false)),
    ...i.channels.flatMap((b) => timeline(b, true)),
  ];
  const windows = i.windows.flatMap((w) => {
    const anchor = w.anchorMs - i.start;
    const link = i.events.filter(
      (e) =>
        Math.round(e.t * 1000) === anchor &&
        ((e.type === "death" &&
          w.cause === "death" &&
          e.id.split(":")[1] === w.targetId) ||
          (e.type === "cd-hoarded" &&
            w.cause === "crisis" &&
            e.id.split(":")[2] === w.targetId)),
    );
    if (!link.length || !pid(w.targetId)) return [];
    const options = w.options.flatMap((o) => {
      if (
        o.actorId !== i.owner ||
        !o.spellId ||
        !pid(o.targetId) ||
        o.status === "hypothesis"
      )
        return [];
      const t = o.status === "observed" ? o.firstObservedMs : o.snapshotMs;
      if (
        t === null ||
        t < w.fromMs ||
        t > w.toMs ||
        (o.status === "conditional" && o.firstEvidenceMs !== t)
      )
        return [];
      const checks =
        o.status === "observed"
          ? undefined
          : o.constraints.map(
              (c) => c.key + "=" + c.state + (c.required === false ? "*" : ""),
            );
      return [
        {
          action: o.label,
          id: o.spellId,
          target: pid(o.targetId),
          at: t - i.start,
          status: o.status,
          checks,
        },
      ];
    });
    return options.length
      ? [
          {
            forEvents: link.map((e) => e.id),
            anchor,
            from: w.fromMs - i.start,
            to: w.toMs - i.start,
            subject: pid(w.targetId),
            options,
          },
        ]
      : [];
  });
  const interrupts = i.events.flatMap((e) => {
    if (e.type !== "kick-eaten" || e.id.split(":")[1] !== i.owner) return [];
    const rows = i.actions.filter(
      (a) =>
        a.kind === "SPELL_INTERRUPT" &&
        a.dst === i.owner &&
        a.at === Math.round(e.t * 1000),
    );
    if (rows.length !== 1) return [];
    const a = rows[0];
    return [
      {
        event: e.id,
        at: a.at,
        line: a.line,
        kick: a.name,
        source: pid(a.src) ?? "non-roster source",
      },
    ];
  });
  return { casts, windows, interrupts };
}

export function withTimingCards(
  prompt: string,
  cards: ReturnType<typeof timingCards>,
) {
  const marker = "Before writing each finding, check whether";
  const at = prompt.lastIndexOf(marker);
  if (at < 0 || prompt.includes("Timing evidence (private"))
    throw Error("Expected structured findings prompt");
  let prefix = prompt
    .slice(0, at)
    .replace(
      "so there was a cast bar to react to.",
      "this alone does not establish enough time to react.",
    );
  if (cards.casts.some((c) => c.reactionLimit)) {
    prefix = prefix.replace(
      /^(- "cc-avoidable": ).+$/m,
      "$1A visible cast bar and an available ability do not prove enough time to react. For an event with a reactionLimit, do not recommend ANY action after release, between the controls, on seeing the bar, or as a retry. If discussing the event, credit the limited window and suggest coordination BEFORE the first control only. Otherwise keep it descriptive or omit it. For other events check prerequisites. Never guarantee prevention or assume the full duration.",
    );
  }
  return (
    prefix +
    [
      "Timing evidence (private reasoning only, not new menu events). Values are elapsed milliseconds, unit IDs match the roster. Never copy these IDs, line numbers or extra numbers into player prose. Keep all original citations and placeholders.",
      "Separate start, completion and effect. Recipient is known retrospectively, not necessarily at start. A success is not necessarily a deliberate press. Never advise replacing an earlier action based on a later cue. Multiple completion lines share a timestamp, not a proven single cast. An interrupt receipt alone does not clock the start of the interrupted cast. A control overlap is not proof every spell is blocked. A gap below the reaction reference is not a fair basis for blame. Explicitly acknowledge severely limited reaction time when discussing such a bar; prefer advance planning. Do not assume a channel was interruptible.",
      "Options are owner-only sampled snapshots, not whole-window permission. observed means recorded use; conditional only means modeled required checks passed at that time. * is an optional check, not proof. Unknown or blocked is not a missed action. Respect attempts and actual responses. Never infer a guaranteed outcome. Do not transfer a snapshot to a different target or time. Use the menu to choose topics.",
      JSON.stringify(cards),
      prompt.slice(at),
    ].join("\n")
  );
}

// The cue is whole-second resolution. Joining is deliberately conservative:
// a hit is a lead for review, never a feasibility verdict or auto-rewrite.
export function traceTiming(
  plan: import("@gladlog/analysis/src/analysis/tacticalPlan").TacticalPlan,
  cards: ReturnType<typeof timingCards>,
  owner: number,
) {
  const cue = plan.cue;
  if (plan.actor !== owner) return { state: "other-actor" };
  if (!cue) return { state: "general" };
  const inSecond = (ms: number | undefined) =>
    ms !== undefined && Math.floor(ms / 1000) === cue.second;
  const casts = cards.casts.filter(
    (b) =>
      b.source === String(cue.source) &&
      b.spell === cue.spell &&
      (inSecond(b.start) || inSecond(b.end) || inSecond(b.effect)),
  );
  const options = cards.windows
    .filter((w) => w.forEvents.includes(plan.eventId))
    .flatMap((w) =>
      w.options.filter(
        (o) =>
          o.action === plan.action &&
          o.target === String(plan.target) &&
          inSecond(o.at),
      ),
    );
  const lines = casts.map((b) => b.startLine);
  return {
    state:
      casts.length > 1 || options.length > 1
        ? "ambiguous"
        : casts.length || options.length
          ? "linked"
          : "unmatched",
    lines,
    options,
    reviewShortReaction:
      casts.length === 1 &&
      casts[0].belowReactionReference &&
      plan.timing !== "general" &&
      plan.mode !== "credit",
  };
}

// A plan can name a different warning (for example the preceding trap)
// or omit its cue. Preserve independent links from the product's citations.
export function citedTiming(
  eventIds: readonly string[],
  cards: ReturnType<typeof timingCards>,
  owner: string,
  actions: readonly Action[],
) {
  return eventIds.flatMap((eventId) => {
    const [kind, actor, id, second] = eventId.split(":");
    if (kind !== "cc-avoidable" || actor !== owner || !id || !second) return [];
    const candidates = cards.casts.filter(
      (c) =>
        c.effect !== undefined &&
        Math.floor(c.effect / 1000) === Number(second) &&
        actions.some(
          (a) =>
            a.line === c.effectLine &&
            a.id === id &&
            a.kind === "SPELL_AURA_APPLIED" &&
            a.dst === owner &&
            a.at === c.effect,
        ),
    );
    if (candidates.length !== 1) return [];
    const c = candidates[0];
    return [
      {
        eventId,
        startLine: c.startLine,
        effectLine: c.effectLine,
        longestGapMs: c.longestGapMs,
        reviewShortReaction: c.belowReactionReference,
      },
    ];
  });
}
