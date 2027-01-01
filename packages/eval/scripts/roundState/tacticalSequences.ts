import type { RawFinding } from "@gladlog/analysis/src/analysis/types";
import { MEDALLION_SPELL_ID } from "@gladlog/analysis/src/utils/pvpTrinketUses";
import { TALENT_BEHAVIORS } from "@gladlog/analysis/src/utils/talentBehaviors";

import type { TacticalPlan } from "../../src/quality/tacticalPlan";
import { appendEvidence, assertEvidenceStage, type TacticalDraft } from "../../src/quality/tacticalPlan";
import { applyDraft } from "../../src/quality/tacticalWindows";
import {
  citedTiming,
  type timingCards,
  type TimingInput,
} from "./tacticalPreflight";

type Cards = ReturnType<typeof timingCards>;

// Upper bound only. A hypothetical trigger changes the later trajectory.
export function protectionLimit(
  start: number,
  end: number,
  duration: number,
  spent?: number,
) {
  if (
    ![start, end, duration].every(Number.isSafeInteger) ||
    start < 0 ||
    end <= start ||
    duration <= 0
  )
    return "unknown";
  if (end - start >= duration) return "expired";
  if (spent !== undefined) {
    if (!Number.isSafeInteger(spent) || spent <= start || spent === end)
      return "unknown";
    if (spent < end) return "consumed";
  }
  return "within-duration-only";
}

export function sequenceCards(i: TimingInput, cards: Cards) {
  const shroud = TALENT_BEHAVIORS.find((b) => b.talentSpellId === "1241352");
  // Duration and charge count live in the talent's human-readable description.
  // Fail closed if a future table update changes the modeled effect.
  const durationMs = 3000;
  const effects = i.events.flatMap((e) => {
    if (
      !shroud ||
      !shroud.triggerSpellIds?.includes("360995") ||
      !shroud.toolLabel?.includes(
        `Verdant Embrace → next-CC immunity ${durationMs / 1000}s)`,
      ) ||
      e.type !== "cc-avoidable" ||
      e.facts?.avoidableWith !== shroud.name
    )
      return [];
    const [link] = citedTiming([e.id], cards, i.owner, i.actions);
    if (!link?.reviewShortReaction) return [];
    const bar = cards.casts.find(
      (b) => b.startLine === link.startLine && b.effectLine === link.effectLine,
    );
    if (!bar || bar.effect === undefined || bar.ownerControl.length !== 1)
      return [];
    const [cc] = bar.ownerControl;
    if (!(cc.from < bar.start && cc.to > bar.start && cc.to < bar.effect))
      return [];
    // Latest strictly earlier sample on the millisecond clock.
    const limit = protectionLimit(cc.from - 1, bar.effect, durationMs);
    if (limit === "unknown") return [];
    return [
      {
        event: e.id,
        trigger: "Verdant Embrace",
        effect: shroud.name,
        durationMs,
        charges: 1,
        priorControlAt: cc.from,
        released: cc.to,
        landing: bar.effect,
        preControlCoverage: limit,
        ifFirstControlSpendsCharge: protectionLimit(
          cc.from - 1,
          bar.effect,
          durationMs,
          cc.from,
        ),
      },
    ];
  });
  const rescues = cards.windows.flatMap((w) => {
    const subject = w.subject;
    if (!w.forEvents.length || !subject || !i.roster[+subject]) return [];
    const matches = i.windows.filter(
      (v) =>
        v.anchorMs - i.start === w.anchor &&
        v.fromMs - i.start === w.from &&
        v.toMs - i.start === w.to &&
        v.targetId === i.roster[+subject] &&
        w.forEvents.every((id) =>
          id.startsWith(v.cause === "death" ? "death:" : "cd-hoarded:"),
        ),
    );
    if (
      matches.length !== 1 ||
      !w.options.some((o) => o.id === MEDALLION_SPELL_ID)
    )
      return [];
    const [win] = matches;
    const pairs = (win.chains ?? []).flatMap((c) => {
      const at = c.atMs - i.start;
      if (
        c.actorId !== i.owner ||
        c.breakId !== MEDALLION_SPELL_ID ||
        !c.removed.length ||
        !Number.isSafeInteger(at) ||
        at < w.from ||
        at >= w.to ||
        c.step.targetId !== win.targetId ||
        !c.step.delaysMs.includes(0)
      )
        return [];
      const names = new Set(
        win.options
          .filter(
            (o) =>
              o.actorId === i.owner &&
              o.targetId === c.step.targetId &&
              o.spellId === c.step.spellId,
          )
          .map((o) => o.label),
      );
      if (names.size !== 1) return [];
      // A witnessed waiver prices the follow-up's Mana slot only. Keep
      // line references in the trace, never in the tactical evidence.
      const waiver = c.step.payment?.manaWaiver;
      return [
        {
          at,
          follow: [...names][0],
          target: subject,
          open: c.step.openInputs,
          ...(c.step.payment ? { budgetAtSnapshot: {
            buttonId: c.step.payment.buttonId, basis: c.step.payment.basis,
            nominalMana: c.step.payment.nominalMana, manaComponentOnly: c.step.payment.balance,
            ...(c.step.payment.adjustedMana !== undefined && !waiver && {
              adjustedMana: c.step.payment.adjustedMana,
              adjustedBalance: c.step.payment.adjustedBalance,
            }),
            ...(waiver && {
              followUpManaWaiver: {
                ...("talent" in waiver ? { talent: waiver.talent } : { aura: waiver.aura }),
                effect: waiver.effect, powerRow: waiver.powerRow,
              },
              ...(c.step.payment.breakMana != null && { breakMana: c.step.payment.breakMana }),
            }),
            sampleAgeMs: c.step.payment.sample?.ageMs, grantObserved: c.step.payment.grant?.auraId,
            channel: c.step.payment.channel,
            token: c.step.payment.token && {
              type: c.step.payment.token.type, required: c.step.payment.token.required,
              state: c.step.payment.token.state, waiverAura: c.step.payment.token.waiver?.aura,
              waiverEffect: c.step.payment.token.waiver?.effect,
              manaWaiverEffect: c.step.payment.token.waiver?.manaEffect,
            },
            provesExecution: false,
          } } : {}),
          deadlineOnlyDelaysMs: c.step.delaysMs.filter(
            (d) => Number.isSafeInteger(d) && d >= 0 && at + d < w.to,
          ),
        },
      ];
    });
    return [
      { events: w.forEvents, anchor: w.anchor, medallionThenInstant: pairs },
    ];
  });
  return { effects, rescues };
}
export type SequenceCards = ReturnType<typeof sequenceCards>;
export function withSequences(prompt: TacticalDraft, c: SequenceCards) {
  if (!c.effects.length && !c.rescues.length) {
    // A skipped sequence is still a call at this position in the pipeline.
    assertEvidenceStage(prompt, "sequences");
    return prompt;
  }
  return appendEvidence(prompt, "sequences", [
      "Sequence checks (private, same event IDs and elapsed ms). Never join separate options into proof of a combo. For listed events only, medallionThenInstant models the owner breaking control and immediately using ONE follow-up at the same snapshot with other facts fixed. Open inputs are unverified. Budget estimates cover nominal costs only. grantObserved records an aura only. token.state=granted waives that component alone. Mana is checked separately. A channel budget does not prove delivery. 光环记录只说明曾观测到效果。granted 仅豁免对应资源，法力另算，引导预算不保证治疗落地。 Delays only fit the deadline, not evidence of continued availability. Empty means no linked support, not impossible. Do not recommend a specific unsupported combo for that window, blame the player, or transfer a pair across events.",
      ...(c.effects.length
        ? [
            "Single-use protection can be spent by the first qualifying control. Expired means even triggering immediately before the preceding control cannot cover the later landing on this timeline. Never promise both, assume an unchanged timeline after prevention, or imply a retry in a short gap. Prefer advance team coordination.",
          ]
        : []),
      JSON.stringify(c),
  ]);
}

// Triage only. Never treat absence of a detected conflict as clearance.
export function reviewSequences(
  cards: SequenceCards,
  owner: number,
  items: { index: number; plan: TacticalPlan }[],
  prose: RawFinding[],
  audit: (rows: RawFinding[]) => RawFinding[],
) {
  const output = prose.map(
    ({ eventIds, title, severity, category, explanation }) => ({
      eventIds,
      title,
      severity,
      category,
      explanation,
    }),
  );
  const reports = items.flatMap(
    ({ index, plan: p }): { index: number; reason: string; edit: string }[] => {
      const f = output[index];
      if (
        !f ||
        !f.eventIds.includes(p.eventId) ||
        p.actor !== owner ||
        p.mode === "credit"
      )
        return [];
      const hold = (reason: string) => [{ index, reason, edit: "review" }];
      const e = cards.effects.find((v) => v.event === p.eventId);
      if (
        e &&
        p.kind === "cast" &&
        (p.action === e.trigger || p.action === e.effect)
      ) {
        const q = p.quote;
        if (
          e.preControlCoverage !== "expired" ||
          p.target !== owner ||
          f.eventIds.length !== 1 ||
          !/\bbefore (?:the |their )?(?:first control|first CC|trap|freezing trap)\b/i.test(
            q,
          ) ||
          !q.includes(e.trigger) ||
          !/\bso \{\{avoidableWith\}\} (?:is|will be|stays|remains) (?:already |still )?(?:up|active|ready) (?:for|through) (?:the )?(?:follow-up|next CC|second control|next control)[.!]$/i.test(
            q,
          ) ||
          /\b(no|not|never|avoid|without|unless|cannot)\b|n't|[?]/i.test(q) ||
          !f.explanation.endsWith(q) ||
          f.explanation.split(q).length !== 2 ||
          !/(?:^|[.!] )$/.test(f.explanation.slice(0, -q.length)) ||
          /[.!]/.test(q.slice(0, -1))
        )
          return hold("check-protection");
        const rewrite =
          f.explanation.slice(0, -q.length) +
          "Do not count on {{avoidableWith}} lasting through both controls. Agree on team cover before the chain starts.";
        return [
          {
            index,
            reason: "expired-on-recorded-timeline",
            edit: applyDraft(output, index, f.explanation, rewrite, audit),
          },
        ];
      }
      const related = cards.rescues.filter((r) => r.events.includes(p.eventId));
      if (
        related.length &&
        (/\b(trinket|medallion)\b/i.test(p.action) ||
          /\b(?:use|using|press|pressing|pop|popping) (?:your |the )?(?:pvp |gladiator's )?(?:trinket|medallion)\b|\btrinket(?:ing)? (?:the|that|this|out of)\b/i.test(
            p.quote,
          )) &&
        /\b(then|into|follow|after|before|and|once|so (?:you )?can)\b/i.test(
          p.quote,
        )
      )
        return hold(
          related.some((r) => r.medallionThenInstant.length)
            ? "verify-pair"
            : "no-linked-pair",
        );
      return [];
    },
  );
  const findings = audit(output);
  return { reports, findings, proseReview: reviewBreakClaims(findings) };
}

// Secondary sentences (and even descriptive answers) can assert ordering
// outside the plan quote. Never borrow an adjacent death's option snapshot.
export function reviewBreakClaims(findings: RawFinding[]) {
  return findings.flatMap((f, findingIndex) => {
    if (!f.eventIds.some((id) => /^(?:death-setup|death|cd-hoarded):/.test(id)))
      return [];
    const sentences = (f.title + ". " + f.explanation).split(/[.!?]+\s+/);
    const reasons = new Set<string>();
    for (const s of sentences) {
      if (!/\b(?:trinket(?:ing|ed)?|medallion)\b/i.test(s)) continue;
      if (
        /\b(?:first|only|earliest) (?:time|moment|chance|opportunity|point|window)|\b(?:could(?:n't| not)|unable to)\b.*\buntil\b/i.test(
          s,
        )
      )
        reasons.add("break-boundary");
      if (
        /\b(?:would have|would've|will|guarantee[sd]?)\b.*\b(?:given|give|free[ds]?|allow(?:ed)?|let|save[ds]?|prevent(?:ed)?|stop(?:ped)?|avoid(?:ed)?|enable[ds]?)\b/i.test(
          s,
        )
      )
        reasons.add("break-outcome");
    }
    return reasons.size
      ? [{ findingIndex, reasons: [...reasons], edit: "review" as const }]
      : [];
  });
}
