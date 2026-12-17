import type {
  BurstSource,
  CandidateEvent,
  RawFinding,
} from "@gladlog/analysis/src/analysis/types";

type Event = Pick<
  CandidateEvent,
  "type" | "id" | "facts" | "ourBurstSources" | "enemyBurstSources"
>;
const normalize = (s: string) => s.replace(/,\u00a0/g, ", ");
function effects(
  label: string | undefined,
  sources: readonly BurstSource[] | undefined,
  enemy: boolean,
) {
  if (!label) return [];
  const names = label.split(" + ").map(normalize);
  const trusted =
    sources?.length &&
    sources.every((s) => /^\d+$/.test(s.spellId)) &&
    normalize([...new Set(sources.map((s) => s.spell))].join(" + ")) ===
      normalize(label);
  return names.map((spell) => {
    const roles = new Set(
      trusted
        ? sources
            .filter((s) => normalize(s.spell) === spell)
            .map((s) => s.source)
        : [],
    );
    const [role] = roles;
    const valid = enemy
      ? role === "opponent"
      : role === "self" || role === "teammate";
    return {
      spell,
      side: enemy ? "enemy" : "friendly",
      source: roles.size === 1 && valid ? role : ("unknown" as const),
    };
  });
}

// Use the printed menu thresholds, not the private point estimates. The
// outRangeable gate permits advice, never a counterfactual verdict.
export function claimCards(events: readonly Event[]) {
  return events
    .filter((e) => e.type === "kick-eaten")
    .map((e) => {
      const f = e.facts;
      return {
        event: e.id,
        effects: [
          ...effects(f.ourBurst, e.ourBurstSources, false),
          ...effects(f.enemyBurst, e.enemyBurstSources, true),
        ],
        allowed: {
          setupDistance: !!f.sourceDistYd,
          impactDistance: !!f.kickLandedFromYd,
          advice: f.outRangeable?.startsWith("yes")
            ? "conditional earlier spacing or timing"
            : "timing only",
          movementVerdict: false,
        },
      };
    });
}
type Cards = ReturnType<typeof claimCards>;
export function withClaimCards(prompt: string, cards: Cards) {
  if (!cards.length) return prompt;
  const at = prompt.lastIndexOf("Before writing each finding, check whether");
  if (
    at < 0 ||
    !prompt.includes("Evidence limits (private") ||
    prompt.includes("Claim limits (private")
  )
    throw Error("Expected filtered evidence");
  return (
    prompt.slice(0, at) +
    [
      "Claim limits (private, kick-eaten). Apply per event to title, explanation and plan. Use the usual menu placeholders. These labels are not new facts to quote.",
      "effects are active at the interrupt. Only self permits 'your' before an effect. Say 'your teammate’s' for teammate, 'the enemy team’s' for opponent. For mixed or unknown sources use team wording. No manual press, recipient or individual opponent is implied.",
      "movementVerdict=false: omit the verdict about backing up entirely. Only outRangeable=yes allows conditional spacing advice. Withhold it for every other value, including legacy no. Never interpret withheld advice as proof that movement or outranging was impossible. Do not explain why moving would or would not work. Do not infer a walk, charge or a cast target. If relevant, give the observed kick, then a specific timing cue and fallback. Example: wait for the kick to be spent or the kicker to be controlled, otherwise fake first if appropriate before a hardcast, never after a channel began. Never assume an ally can cover.",
      JSON.stringify(cards),
      prompt.slice(at),
    ].join("\n")
  );
}

function movementVerdict(sentence: string) {
  if (
    /\b(?:cannot|can't|couldn't|could not|doesn't|does not) (?:show|tell|prove|confirm|establish|mean)\b/.test(
      sentence,
    )
  )
    return false;
  const action =
    /\b(?:back(?:ing)? (?:up|out|away|off)|(?:step|stepping|move|moving|stand|stood|standing|stay|staying|stayed|cast|casting) (?:it )?(?:from )?(?:back|away|out of (?:its |his |their |the )?(?:kick )?range|outside)|out-?ranged?|out-?ranging|solve (?:this|it)(?: kick)? with range|get (?:clear|out of (?:(?:its|his|her|their|the) )?(?:kick )?range))\b/;
  const certainty =
    /\b(?:cannot|can't|couldn't|could not|wouldn't|would not|won't|will not|impossible|guaranteed|was(?:n't| not) (?:a real |an |a )?option|is(?:n't| not) (?:a real |an |a )?option|would have (?:worked|saved|prevented|avoided))\b/;
  if (!action.test(sentence) || !certainty.test(sentence)) return false;
  if (
    /\b(?:if|unless|when) you (?:can't|cannot|couldn't|could not)\b/.test(
      sentence,
    )
  )
    return false;
  // A direct comparison between two spells is not a player movement claim.
  return !/\b(?:spell|cast|cyclone|bolt|heal) (?:can't|cannot|couldn't|could not) out-?range\b/.test(
    sentence,
  );
}

const clean = (s: string) =>
  s.toLowerCase().replaceAll("’", "'").replace(/\s+/g, " ");
function attribution(sentence: string, spell: string) {
  const name = clean(spell)
    .replace(/ \(no press\)$/, "")
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(
    "\\b(your teammate's|your team's|the enemy team's|enemy|your|you used|you pressed|you cast) " +
      name +
      "(?![a-z0-9])",
    "g",
  );
  return [...sentence.matchAll(pattern)].map((m) => m[1]);
}

// Hold the whole linked finding, never remove a sentence and accidentally
// leave its advice or plan detached. Preserve the original audit for review.
export function reviewClaims(rows: readonly RawFinding[], cards: Cards) {
  const reports = rows.map((row, findingIndex) => {
    const linked = cards.filter((c) => row.eventIds.includes(c.event));
    const effects = linked.flatMap((c) => c.effects);
    const reasons = new Set<string>();
    const sentences = [row.title, row.explanation].flatMap((s) =>
      clean(s).split(/[.!?;]\s+/),
    );
    for (const sentence of sentences) {
      if (
        linked.some((c) => !c.allowed.movementVerdict) &&
        sentence.split(/,?\s+but\s+/).some(movementVerdict)
      )
        reasons.add("movement-verdict");
      for (const name of new Set(
        effects.map((e) => e.spell.replace(/ \(no press\)$/, "")),
      )) {
        const matches = effects.filter(
          (e) => e.spell.replace(/ \(no press\)$/, "") === name,
        );
        for (const subject of attribution(sentence, name)) {
          const compatible = matches.some((e) => {
            if (subject === "your team's") return e.side === "friendly";
            if (["enemy", "the enemy team's"].includes(subject))
              return e.side === "enemy";
            if (e.side !== "friendly") return false;
            if (e.source === "unknown") return true;
            return subject === "your teammate's"
              ? e.source === "teammate"
              : e.source === "self";
          });
          if (!compatible) reasons.add("burst-owner");
        }
      }
    }
    return { findingIndex, reasons: [...reasons] };
  });
  const held = reports.filter((r) => r.reasons.length);
  return { held, retained: rows.filter((_, i) => !reports[i].reasons.length) };
}
