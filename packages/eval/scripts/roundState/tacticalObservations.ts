import { DEATH_CC_LOOKBACK_S } from "@gladlog/analysis/src/analysis/candidates/deathWindow";
import type { RawFinding } from "@gladlog/analysis/src/analysis/types";

import type { TimingInput } from "./tacticalPreflight";

export type AllyReading = {
  ally: string;
  skill: string;
  state: string;
  cooldown: string;
  schoolLocked: boolean;
  blocking: string[];
  distanceYd: number | null;
  nominalYd: number | null;
  floorOnly: boolean;
  sight: string;
};
type Probe = (enemy: string, ms: number) => AllyReading[];

export function observationCards(i: TimingInput, probe: Probe) {
  const pid = (id: string) =>
    Object.keys(i.roster).find((k) => i.roster[+k] === id);
  const samples = new Map<string, AllyReading[]>();
  function before(enemy: string, at: number) {
    const ms = at - 1,
      key = enemy + "@" + ms;
    if (!samples.has(key)) samples.set(key, probe(enemy, ms));
    return { enemy: pid(enemy), sample: ms, allies: samples.get(key)! };
  }
  const links = i.events.filter((e) =>
    [
      "death",
      "death-setup",
      "cc-avoidable",
      "kick-eaten",
      "cd-hoarded",
      "missed-sync-window",
    ].includes(e.type),
  );
  const starts = i.actions.filter(
    (a) =>
      a.kind === "SPELL_CAST_START" &&
      Number.isSafeInteger(a.at) &&
      a.at > 0 &&
      i.enemies.includes(a.src) &&
      pid(a.src),
  );
  const casts = starts.flatMap((a) => {
    const events = links
      .filter((e) => {
        const t = Math.round(e.t * 1000);
        return a.at <= t && t - a.at <= DEATH_CC_LOOKBACK_S * 1000;
      })
      .map((e) => e.id);
    if (
      !events.length ||
      starts.filter((b) => b.src === a.src && b.id === a.id && b.at === a.at)
        .length !== 1
    )
      return [];
    // Do not consult a later SUCCESS or aura for the start recipient.
    return [
      {
        events,
        spell: a.name,
        start: a.at,
        reportedAtStart: pid(a.dst) ?? null,
        ...before(a.src, a.at),
      },
    ];
  });
  const kicks = i.events.flatMap((e) => {
    if (e.type !== "kick-eaten" || e.id.split(":")[1] !== i.owner || !e.facts)
      return [];
    const f: Partial<Record<string, string>> = e.facts;
    const at = Math.round(e.t * 1000);
    const rows = i.actions.filter(
      (a) => a.kind === "SPELL_INTERRUPT" && a.dst === i.owner && a.at === at,
    );
    const [receipt] = rows;
    if (
      rows.length !== 1 ||
      !f.kick ||
      !f.interrupted ||
      receipt.name !== f.kick
    )
      return [];
    const spans = [...i.bars, ...i.channels].filter(
      (b) => b.src === i.owner && b.at > 0 && b.at < at && b.to === at,
    );
    const span = spans[0];
    const matched =
      spans.length === 1 &&
      Number.isSafeInteger(span.at) &&
      i.actions.filter(
        (a) =>
          a.src === i.owner &&
          a.at === span.at &&
          a.id === span.id &&
          a.name === f.interrupted &&
          (i.bars.includes(span)
            ? span.end === "kicked" && a.kind === "SPELL_CAST_START"
            : a.kind === "SPELL_CAST_SUCCESS"),
      ).length === 1;
    const setup =
      matched && i.enemies.includes(receipt.src) && pid(receipt.src)
        ? before(receipt.src, spans[0].at)
        : undefined;
    return [
      {
        event: e.id,
        interrupted: f.interrupted,
        ownReachYd: f.yourReachYd ?? null,
        enemyInterrupt: f.kick,
        enemyNominalYd: f.kickRangeYd ?? null,
        separationAtStartYd: f.sourceDistYd ?? null,
        landedAt: at,
        landedFromYd: f.kickLandedFromYd ?? null,
        outrangeAssessment: f.outRangeable ?? null,
        setup,
      },
    ];
  });
  return { casts, kicks };
}
type Records = ReturnType<typeof observationCards>;
export function withObservations(prompt: string, c: Records) {
  if (!c.casts.length && !c.kicks.length) return prompt;
  const index = prompt.lastIndexOf(
    "Before writing each finding, check whether",
  );
  if (
    index < 0 ||
    !prompt.includes("Timing evidence (private") ||
    prompt.includes("Start evidence (private")
  )
    throw Error("Expected timing prompt");
  return (
    prompt.slice(0, index) +
    [
      "Start evidence (private, elapsed ms, roster IDs). No extra numbers or identifiers in prose. Keep original citations. Proximity to an event alone does not prove relevance.",
      "reportedAtStart is the roster unit on the enemy START line only. Null means no unique recorded roster target there. Even a logged target need not be visible to players. Never use a later hit to require knowing the target at start. Plan around a dangerous spell or a call, without waiting for an assumed second cast.",
      "Allies are confirmed non-pet interrupt kits sampled just before a recorded start. For setup, this is before YOUR cast/channel versus the eventual kicker, not prior knowledge of who will kick. A teammate cannot interrupt an instant kick. Never recommend that. Unknown is not available. Respect cooldown, control, death and school locks. Sight, exact reach, enemy interruptibility and time to react remain unproven. No teammate blame. Offer conditional calls with a fallback.",
      "Keep the owner's spell reach (may include area radius) separate from the enemy interrupt's nominal range and separation at start. A spell with no cast range of its own refers ONLY to the owner's spell. Respect outrangeAssessment. Distance at start is not distance at impact. Never infer guaranteed safety, impossibility or movement from a nominal range comparison.",
      JSON.stringify(c),
      prompt.slice(index),
    ].join("\n")
  );
}
function mentionsStartTarget(clause: string, spell: string) {
  const parts = clause.split(spell.toLowerCase());
  return parts.slice(1).some((tail, i) => {
    const prefix = parts[i];
    if (/\b(your|my|our)\s+$|\w$/.test(prefix)) return false;
    const directed = /^\s+(?:aimed at|targeting|towards?|going for)\s+/.test(
      tail,
    );
    const setup =
      /^\s+(?:(?:cast )?bar(?: you see go| going)?|cast|(?:(?:as|when) it )?(?:starts?|begins?))\s+/.exec(
        tail,
      );
    if (directed) return true;
    if (
      !setup &&
      !/\b(see|kick|interrupt|stop|save|hold|watch|starts?|begins?)\b/.test(
        prefix,
      )
    )
      return false;
    return /^(?:aimed at|targeting|towards?|going for|on|into)\s+/.test(
      tail.slice(setup?.[0].length ?? 0).trimStart(),
    );
  });
}

export function reviewObservations(rows: RawFinding[], c: Records) {
  return rows.flatMap((r, findingIndex) => {
    const prose = r.title + " " + r.explanation;
    const casts = c.casts.filter((a) =>
      a.events.some((id) => r.eventIds.includes(id)),
    );
    const kicks = c.kicks.filter((a) => r.eventIds.includes(a.event));
    const reasons: string[] = [];
    const clauses = [r.title, r.explanation].flatMap((t) =>
      t.toLowerCase().split(/[.!?;,]/),
    );
    if (
      casts.some(
        (a) =>
          a.reportedAtStart === null &&
          clauses.some((clause) => mentionsStartTarget(clause, a.spell)),
      )
    )
      reasons.push("start-target");
    if (
      kicks.some((k) => {
        if (!k.enemyNominalYd) return false;
        const parts = prose.toLowerCase().split(k.enemyInterrupt.toLowerCase());
        return parts
          .slice(1)
          .some(
            (tail, i) =>
              !/\w$/.test(parts[i]) &&
              /^(?:['’]s range is unlimited\b|(?:,\s*which)?\s+(?:has|with|is)\s+(?:no (?:cast )?range|unlimited range)\b)/.test(
                tail,
              ),
          );
      })
    )
      reasons.push("range-owner");
    if (
      kicks.some(
        (k) =>
          k.outrangeAssessment?.includes("unknown") ||
          k.outrangeAssessment?.includes("approximate"),
      ) &&
      clauses.some((clause) =>
        /\b(couldn't|cannot|could not|can't|impossible|guaranteed|wouldn't|would not)\b(?!\s+(?:show|prove|tell|confirm|establish)\b).*\b(range|reach|outrange)\b/.test(
          clause,
        ),
      )
    )
      reasons.push("uncertain-distance");
    // A possible walk-in or a nominal reach comparison cannot by itself
    // rule out repositioning. Keep this separate from spell ownership.
    if (
      kicks.length &&
      !reasons.includes("uncertain-distance") &&
      clauses.some(
        (clause) =>
          /\b(?:stepping|moving|staying|standing) out of range (?:was not|wasn't|would not|wouldn't|isn't|is not)\b/.test(
            clause,
          ) ||
          /\b(?:can't|cannot|couldn't|could not) (?:have )?(?:stand|cast|stay|move) (?:from )?(?:out of range|outside (?:\w+['’]?s? ){0,3}range)\b/.test(
            clause,
          ),
      )
    )
      reasons.push("movement-claim");
    // A source distance describes cast start. Don't silently treat it as
    // the interrupt distance when checking rendered English explanations.
    if (
      kicks.some((k) => {
        const yd = k.separationAtStartYd;
        if (
          !yd ||
          !/^\d+(?:\.\d+)?$/.test(yd) ||
          Number(k.landedFromYd) === Number(yd)
        )
          return false;
        return prose
          .split(/[.!?]\s+/)
          .some(
            (sentence) =>
              sentence.includes(k.enemyInterrupt) &&
              /\b(kicked|interrupted|landed|hit|stopped|used)\b/i.test(
                sentence,
              ) &&
              [
                ...sentence.matchAll(
                  /\bfrom (?:about |roughly )?(\d+(?:\.\d+)?)\s*(?:yds?|yards?)\b/gi,
                ),
              ].some((m) => Number(m[1]) === Number(yd)),
          );
      })
    )
      reasons.push("distance-time");
    if (
      [...casts, ...kicks.flatMap((k) => (k.setup ? [k.setup] : []))].some(
        (a) =>
          a.allies.some((v) =>
            prose.toLowerCase().includes(v.skill.toLowerCase()),
          ),
      ) &&
      /\b(ask|call|coordinate|teammate|partner)\b/i.test(prose)
    )
      reasons.push("ally-interrupt");
    return reasons.length
      ? [{ findingIndex, reasons, edit: "review" as const }]
      : [];
  });
}
