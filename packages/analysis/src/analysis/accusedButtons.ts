/**
 * accusedButtons.ts — whose buttons a card names (rehearsal of the action
 * stack), and what the finished menu does with one nothing proves.
 *
 * Every rule that says somebody held a button names it by identity
 * (`accusing`) and says whether the stack showed it in hand. No rule asks what
 * becomes of an unproven one: that is settled here alone, on the finished menu
 * (`applyUnknownPolicy`), so an unknown never adds a card, never moves a
 * charge to somebody else and never lets another card up into its place.
 */
import { ACTION_STACK_FLAGS, stackOn } from "../utils/stackReadiness";
import { type PhrasePart, renderPhraseEn } from "./phraseParts";
import type {
  AccusedButton,
  CandidateEvent,
  HandClaim,
  ObservedNote,
} from "./types";

/** What a card says of the hands its buttons are in, for the buttons left on
 * it: a fact that no longer has anything to say comes back undefined. */
type FactsOf = (
  left: readonly AccusedButton[],
) => Record<string, string | undefined>;
/** Rides on the card from its producer to `applyUnknownPolicy`, no further
 * (a symbol: no reader of the event's fields meets it). */
const FACTS_OF = Symbol("factsOf");
type Rethinkable = CandidateEvent & { [FACTS_OF]?: FactsOf };

/** The buttons a card names, in the order it prints them; nothing with the
 * action stack off. A card that prints facts of the hands they are in — how
 * busy the dispeller was, what stopped the holder — gives `factsOf`: with a
 * button off the card they are those of the ones still on it, never what the
 * other one was doing. */
export const accusing = (
  buttons: () => AccusedButton[],
  factsOf?: FactsOf,
): Pick<CandidateEvent, "accused"> =>
  stackOn()
    ? { accused: buttons(), ...(factsOf && { [FACTS_OF]: factsOf }) }
    : {};

interface Listed {
  fact: string;
  by: string;
  /** `spell` / `spellId` are the first of them */
  heads?: true;
}
/** The fact that lists the buttons of a card that can name several, one entry
 * per button and in their order. */
const LISTED: Readonly<Record<string, Listed>> = {
  "cd-hoarded": { fact: "readyCds", by: "; ", heads: true },
  "cd-waste": { fact: "spell", by: " / ", heads: true },
  "missed-sync-window": { fact: "readyCds", by: "、" },
  "cc-avoidable": { fact: "avoidableWith", by: "、" },
  "missed-cleanse": { fact: "ownerDispelSpell", by: "、" },
  "kick-priority-team": { fact: "teammates", by: "; " },
  "kick-eaten": { fact: "burstReady", by: " + " },
};
/** …where the owner had none and the card lists who did */
const LISTED_MATES: Listed = { fact: "eligibleDispellers", by: ", " };
const listOf = (c: CandidateEvent): Listed | undefined =>
  c.type === "missed-cleanse" && c.facts[LISTED_MATES.fact] !== undefined
    ? LISTED_MATES
    : LISTED[c.type];

/** The part with the entries `keep` is true of; undefined when what is left
 * is no phrase (one button of a shared cooldown). */
function partWith(
  part: PhrasePart,
  keep: (_: unknown, i: number) => boolean,
): PhrasePart | undefined {
  switch (part.kind) {
    case "names":
      return { ...part, params: { items: part.params.items.filter(keep) } };
    case "teammates":
      return { ...part, params: { items: part.params.items.filter(keep) } };
    case "sharedCd": {
      const spells = part.params.spells.filter(keep);
      return spells.length > 1 ? { ...part, params: { spells } } : undefined;
    }
    default:
      return part;
  }
}

/** The card's facts with those of its buttons' holders read again. */
function factsLeft(
  c: Rethinkable,
  left: readonly AccusedButton[],
): Record<string, string> {
  const facts: Record<string, string | undefined> = {
    ...c.facts,
    ...c[FACTS_OF]?.(left),
  };
  for (const [k, v] of Object.entries(facts))
    if (v === undefined) delete facts[k];
  return facts as Record<string, string>;
}

/** The card without the buttons nothing proves, or none: with its last button
 * gone, none left that it can stand on, or a premise of it open, there is
 * nothing left to say. */
function withoutUnproven(c: CandidateEvent): CandidateEvent[] {
  const named = c.accused!.filter((b) => !b.premise);
  const left = named.filter((b) => b.proven);
  if (
    !left.some((b) => b.alone !== false) ||
    c.accused!.some((b) => b.premise && !b.proven)
  )
    return [];
  const list = listOf(c);
  const accused = c.accused!.filter((b) => b.proven);
  const facts = factsLeft(c, left);
  if (!list || c.facts[list.fact] === undefined)
    return [{ ...c, accused, facts }];
  const keep = (_: unknown, i: number) => named[i]!.proven;
  const { [list.fact]: part, ...parts } = c.factParts ?? {};
  const kept = part && partWith(part, keep);
  const text = kept
    ? renderPhraseEn(kept)
    : part
      ? left[0]!.name
      : c.facts[list.fact]!.split(list.by).filter(keep).join(list.by);
  const factParts = { ...parts, ...(kept && { [list.fact]: kept }) };
  return [
    {
      ...c,
      accused,
      ...(list.heads && { spell: left[0]!.name, spellId: left[0]!.spellId }),
      facts: { ...facts, [list.fact]: text },
      ...(c.factParts && {
        factParts: Object.keys(factParts).length ? factParts : undefined,
      }),
    },
  ];
}

/** The claims of the card that somebody's buttons were gone, where one of
 * them is not shown to have been (the eval's menu check asks the same). */
export const openClaims = (c: CandidateEvent): HandClaim[] =>
  (c.handClaims ?? []).filter((d) => d.buttons.some((b) => !b.proven));

/** The card's observations without what only its open claims say: each said
 * again of the buttons there is proof of, or gone. Matched by what they say,
 * so a copied receipt goes too. Known limit: two separate observations that say
 * the same would both go; a card is given one crisis, so none has two.
 * The eval's menu check takes them from here. */
export function observationsLeft(c: CandidateEvent): CandidateEvent {
  const { decisionNotes, decisionEvidence, ...rest } = c;
  const notes = openClaims(c).flatMap((d) => d.note ?? []);
  const swap = <T>(all: T[] | undefined, of: (n: ObservedNote) => T) =>
    all?.flatMap((x) => {
      const key = JSON.stringify(x);
      const n = notes.find(({ said }) => JSON.stringify(of(said)) === key);
      return n ? (n.left ? [of(n.left)] : []) : [x];
    });
  const said = swap(decisionNotes, (n) => n.note);
  const receipts = swap(decisionEvidence, (n) => n.evidence);
  return {
    ...rest,
    ...(said?.length && { decisionNotes: said }),
    ...(receipts?.length && { decisionEvidence: receipts }),
  };
}

/** The card without what only an unproven "it was down" says. */
function withoutOpenClaims(c: Rethinkable): Rethinkable {
  const open = openClaims(c);
  if (!open.length) return c;
  const facts = { ...c.facts };
  const factParts = { ...c.factParts };
  for (const { facts: gone, otherwise } of open) {
    for (const fact of gone) {
      if (otherwise?.facts[fact] === undefined) delete facts[fact];
      delete factParts[fact];
    }
    Object.assign(facts, otherwise?.facts);
    Object.assign(factParts, otherwise?.factParts);
  }
  const { factParts: _parts, ...rest } = observationsLeft(c);
  return {
    ...rest,
    facts,
    ...(Object.keys(factParts).length && { factParts }),
    handClaims: c.handClaims!.filter((d) => !open.includes(d)),
  };
}

/** The same for a charge that is in no menu (a page's own row): what the row
 * bears of the buttons it stands on, or undefined where it does not stand. */
export function chargeOn(
  buttons: () => AccusedButton[],
): Pick<CandidateEvent, "accused" | "readiness"> | undefined {
  if (!stackOn()) return {};
  const [left] = applyUnknownPolicy([
    { id: "", type: "", t: 0, unitNames: [], facts: {}, accused: buttons() },
  ]);
  return (
    left && {
      accused: left.accused,
      ...(left.readiness && { readiness: left.readiness }),
    }
  );
}

/** What the finished menu does with the buttons nothing proves
 * (`UnknownPolicy`), and with what a card says beside them of a button that
 * was gone. A card whose buttons are all proven, or that names none, is the
 * same under all three. */
export function applyUnknownPolicy(
  menu: readonly CandidateEvent[],
): CandidateEvent[] {
  const { unknown } = ACTION_STACK_FLAGS;
  return menu.flatMap((whole: Rethinkable) => {
    const { [FACTS_OF]: _, ...c } = whole;
    const open = c.accused?.filter((b) => !b.proven) ?? [];
    const claims = openClaims(c).flatMap((d) => d.facts);
    // nobody is left on it who could have done it, and that is shown
    const named = c.accused?.filter((b) => !b.premise) ?? [];
    if (named.length && named.every((b) => b.proven && b.alone === false))
      return [];
    if (!(open.length || claims.length) || unknown === "accuse") return [c];
    return unknown === "drop"
      ? (open.length
          ? withoutUnproven(withoutOpenClaims(whole))
          : [withoutOpenClaims(whole)]
        ).map(({ [FACTS_OF]: _f, ...left }: Rethinkable) => left)
      : [
          {
            ...c,
            // the card stands on its buttons, not on what is said beside them
            ...(open.length && { readiness: "unverified" as const }),
            unverified: {
              buttons: open.map((b) => b.name),
              ...(claims.length && { facts: claims }),
            },
          },
        ];
  });
}
