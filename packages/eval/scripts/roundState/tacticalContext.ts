import { DEATH_CC_LOOKBACK_S } from "@gladlog/analysis/src/analysis/candidates/deathWindow";
import type { RawFinding } from "@gladlog/analysis/src/analysis/types";
import { REACTION_WINDOW_S } from "@gladlog/analysis/src/utils/cooldowns";
import { DR_CATEGORY_MAP } from "@gladlog/analysis/src/utils/drAnalysis";

import { controlGaps } from "../../src/quality/tacticalWindows";
import type { TimingInput } from "./tacticalPreflight";

// Description of recorded opportunities, never an alternative trajectory.
export function tacticalContext(t: TimingInput) {
  const pid = (id: string) =>
    Object.keys(t.roster).find((k) => t.roster[+k] === id);
  const ownerLocks = t.controls.filter(
    (c) =>
      ["Stun", "Incapacitate", "Disorient"].includes(DR_CATEGORY_MAP[c.id]) &&
      Number.isSafeInteger(c.from) &&
      Number.isSafeInteger(c.to) &&
      c.to > c.from,
  );
  const interrupts = t.actions.filter(
    (a) =>
      a.kind === "SPELL_INTERRUPT" &&
      a.src !== t.owner &&
      pid(a.src) &&
      !t.enemies.includes(a.src) &&
      t.enemies.includes(a.dst) &&
      pid(a.dst),
  );
  const starts = t.actions.filter(
    (a) =>
      a.kind === "SPELL_CAST_START" && t.enemies.includes(a.src) && pid(a.src),
  );
  const windows = t.events.flatMap((e) => {
    if (
      ![
        "death",
        "cc-avoidable",
        "cd-hoarded",
        "kick-eaten",
        "missed-sync-window",
      ].includes(e.type)
    )
      return [];
    const end = Math.round(e.t * 1000);
    if (!Number.isSafeInteger(end) || end <= 0) return [];
    const from = Math.max(0, end - DEATH_CC_LOOKBACK_S * 1000);
    const events = [e.id];
    if (e.type === "death") {
      const [, unit, sec] = e.id.split(":");
      for (const v of t.events)
        if (
          v.type === "death-setup" &&
          v.id.startsWith("death-setup:" + unit + ":" + sec + ":") &&
          v.t * 1000 >= from &&
          v.t * 1000 <= end
        )
          events.push(v.id);
    }
    const rootContext = t.events
      .filter(
        (v) =>
          v.type === "death-setup" &&
          events.includes(v.id) &&
          v.facts?.chain?.includes("(root)"),
      )
      .map((v) => v.id);
    const gaps = controlGaps(from, end, ownerLocks)
      .filter(
        (g) =>
          g.from > from &&
          g.to < end &&
          g.to - g.from < REACTION_WINDOW_S * 1000,
      )
      .map((g) => ({ ...g, ms: g.to - g.from }));
    const recent = starts.filter((a) => a.at >= from && a.at <= end);
    const repeats = recent.flatMap((a) => {
      const earlier = recent
        .filter((b) => b.id === a.id && b.src === a.src && b.at < a.at)
        .at(-1);
      if (
        !earlier ||
        recent.filter(
          (b) =>
            b.id === a.id &&
            b.src === a.src &&
            (b.at === a.at || b.at === earlier.at),
        ).length !== 2
      )
        return [];
      const bars = t.bars.filter(
        (b) => b.src === a.src && b.id === a.id && b.at === earlier.at,
      );
      if (
        bars.length !== 1 ||
        bars[0].to === null ||
        !Number.isSafeInteger(bars[0].to) ||
        bars[0].to <= earlier.at ||
        bars[0].to >= a.at ||
        bars[0].end === "inferred"
      )
        return [];
      return [
        { enemy: pid(a.src), spell: a.name, first: earlier.at, next: a.at },
      ];
    });
    const teammateInterrupts = interrupts
      .filter((a) => a.at >= from && a.at <= end)
      .map((a) => ({
        ally: pid(a.src),
        enemy: pid(a.dst),
        action: a.name,
        at: a.at,
      }));
    if (
      !rootContext.length &&
      !gaps.length &&
      !repeats.length &&
      !teammateInterrupts.length &&
      e.type !== "cc-avoidable"
    )
      return [];
    return [
      {
        events,
        from,
        end,
        gaps,
        repeats,
        teammateInterrupts,
        ...(rootContext.length ? { rootContext } : {}),
      },
    ];
  });
  return windows;
}
export function withContext(
  prompt: string,
  windows: ReturnType<typeof tacticalContext>,
) {
  if (!windows.length) return prompt;
  const marker = "Before writing each finding, check whether";
  const index = prompt.lastIndexOf(marker);
  if (
    index < 0 ||
    !prompt.includes("Timing evidence (private") ||
    prompt.includes("Decision limits (private")
  )
    throw Error("Expected timing prompt");
  return (
    prompt.slice(0, index) +
    [
      "Decision limits (private, elapsed ms, roster IDs). Keep useful findings and original citations. No extra numbers in prose.",
      "Gaps are short intervals between the owner's control effects. Never assume time to react and run out of range or reach safety in them. Path, roots, speed and range are unverified. Prefer advance positioning.",
      "Repeated enemy starts are retrospective, possibly different targets. A later cast is not predictable from the first. Avoid prescribing a skipped first response to wait for a recast. Give a conditional fallback if they recast.",
      "Teammate interrupts are successful receipts only at the stated instant against that enemy, not evidence of what was interrupted, earlier knowledge, readiness, sight or range at another time. Suggest calls in advance with a fallback, never assign blame or rely on guaranteed help. Missing entries prove nothing.",
      ...(windows.some((w) => w.rootContext?.length)
        ? [
            "For rootContext events, read each chain entry at its OWN printed interval. chainFrom starts the earliest cannot-cast run, not necessarily the first listed effect. Roots affect movement only. Never attribute a casting lock to a root, or shift the root to the named control time. Discuss the named control directly.",
          ]
        : []),
      JSON.stringify(windows),
      prompt.slice(index),
    ].join("\n")
  );
}

export function reviewContext(
  rows: RawFinding[],
  windows: ReturnType<typeof tacticalContext>,
) {
  return rows.flatMap((row, findingIndex) => {
    const linked = windows.filter((w) =>
      w.events.some((id) => row.eventIds.includes(id)),
    );
    const text = row.title + " " + row.explanation;
    const reasons: string[] = [];
    if (
      linked.some((w) => w.gaps.length) &&
      /\b(move|run|kite|step|walk|line of sight|distance|range|reposition)\b/i.test(
        text,
      )
    )
      reasons.push("movement-window");
    if (
      linked.some((w) =>
        w.repeats.some(
          (r) =>
            r.spell.trim() &&
            text.toLowerCase().includes(r.spell.toLowerCase()),
        ),
      ) &&
      /\b(second(?!s?\b\s+(?:before|after|later|of))|next cast|again|recast|first cast|follow-up)\b/i.test(
        text,
      )
    )
      reasons.push("recast-hindsight");
    if (
      linked.length &&
      /\b(kick|interrupt|stop|cover|disrupt|lockout)\b/i.test(text) &&
      /\b(ask|call|coordinate|agree|teammate|partner|arrange|your (?:rogue|healer|mage|warrior))\b/i.test(
        text,
      )
    )
      reasons.push("teammate-availability");
    return reasons.length
      ? [{ findingIndex, reasons, edit: "review" as const }]
      : [];
  });
}
