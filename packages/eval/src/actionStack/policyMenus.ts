/**
 * policyMenus.ts — what an unknown may do to a candidate menu (round 3,
 * 2026-12-31): take a card away, or a button off a card that names several.
 * Everything else — a card that was not there, a field that says more, an
 * excuse that went missing, a charge that moved to somebody else — is a
 * violation, whatever brought it about.
 */
import { cdWasteSpellNames } from "@gladlog/analysis/src/analysis/candidateFindings";
import { parseSyncReadyCdEntry } from "@gladlog/analysis/src/analysis/candidates/cooldownTiming";
import { renderPhraseEn } from "@gladlog/analysis/src/analysis/phraseParts";
import type {
  AccusedButton,
  CandidateEvent,
} from "@gladlog/analysis/src/analysis/types";

/** A button as a card prints it. */
interface Printed {
  spell: string;
  /** whose, when the card says: the menu owner's (`yours`) or a unit's name */
  holder?: { yours: true } | { name: string };
}
interface ButtonList {
  /** the fact that prints the buttons somebody held */
  fact: string;
  read: (value: string) => Printed[];
  /** the event's own `spell` / `spellId` are the first of them (elsewhere they
   * are the control or the debuff the card is about) */
  heads?: true;
}
/** Every one the menu owner's own. */
const own = (names: string[]): Printed[] =>
  names.map((spell) => ({ spell, holder: { yours: true } }));
/** By type, read back with the producers' own parsers where they have one. */
const BUTTON_LIST: Readonly<Record<string, ButtonList>> = {
  "cd-hoarded": { fact: "readyCds", read: (s) => own(s.split("; ")), heads: true },
  "cd-waste": { fact: "spell", read: (s) => own(cdWasteSpellNames(s).names), heads: true },
  "missed-sync-window": {
    fact: "readyCds",
    read: (s) =>
      s.split("、").map((entry) => {
        const { spell, yours, holder } = parseSyncReadyCdEntry(entry);
        return {
          spell,
          ...(yours
            ? { holder: { yours } as const }
            : holder !== null && { holder: { name: holder } }),
        };
      }),
  },
  "cc-avoidable": { fact: "avoidableWith", read: (s) => own(s.split("、")) },
  "missed-cleanse": { fact: "ownerDispelSpell", read: (s) => own(s.split("、")) },
  "external-unused": { fact: "external", read: (s) => own([s]), heads: true },
  "kick-priority-missed": { fact: "kick", read: (s) => own([s]) },
};
const printedOn = (c: CandidateEvent): Printed[] => {
  const list = BUTTON_LIST[c.type];
  const value = list && c.facts?.[list.fact];
  return value ? list.read(value) : [];
};

/** The cards that name no button of anybody's. */
export const NO_BUTTON_TYPES: ReadonlySet<string> = new Set([
  "death",
  "death-setup",
  "backlash-dispel",
]);

/** Cards of one id, in order: two cards can share one. */
export function pairById(
  a: readonly CandidateEvent[],
  b: readonly CandidateEvent[],
): { id: string; a?: CandidateEvent; b?: CandidateEvent; shared: boolean }[] {
  const keyed = (menu: readonly CandidateEvent[]) => {
    const seen = new Map<string, CandidateEvent[]>();
    for (const c of menu) seen.set(c.id, [...(seen.get(c.id) ?? []), c]);
    return seen;
  };
  const [left, right] = [keyed(a), keyed(b)];
  return [...new Set([...left.keys(), ...right.keys()])].flatMap((id) => {
    const [xs, ys] = [left.get(id) ?? [], right.get(id) ?? []];
    const n = Math.max(xs.length, ys.length);
    return Array.from({ length: n }, (_, i) => ({
      id,
      a: xs[i],
      b: ys[i],
      shared: n > 1,
    }));
  });
}

const text = (v: unknown) => JSON.stringify(v) ?? "undefined";

/** Every leaf in which two cards differ: a fact by its name, any other field
 * by its own. */
export function changedFields(a: CandidateEvent, b: CandidateEvent): string[] {
  const flat = (c: CandidateEvent) => {
    // whose button it is accompanies the card, it is nothing the card says:
    // `policyViolations` compares that, as buttons
    const { facts, accused: _accused, ...rest } = c;
    return new Map<string, string>([
      ...Object.entries(rest).map(([k, v]) => [`.${k}`, text(v)] as const),
      ...Object.entries(facts ?? {}).map(([k, v]) => [k, text(v)] as const),
    ]);
  };
  const [x, y] = [flat(a), flat(b)];
  return [...new Set([...x.keys(), ...y.keys()])]
    .filter((k) => x.get(k) !== y.get(k))
    .sort();
}

export interface Violation {
  id: string;
  type: string;
  what: "new-card" | "field";
  field?: string;
  was?: unknown;
  now?: unknown;
}

const valueOf = (c: CandidateEvent, field: string): unknown =>
  field.startsWith(".")
    ? (c as unknown as Record<string, unknown>)[field.slice(1)]
    : (c.facts as Record<string, unknown>)?.[field];

/** Is `few` some of `many`, in the same order? */
function someOf(few: readonly string[], many: readonly string[]): boolean {
  let i = 0;
  for (const x of many) if (i < few.length && few[i] === x) i++;
  return i === few.length;
}

/** The fields a thinner button list takes with it, each shown to be that
 * list's: what the card says of anything else may not move with them. */
function followsList(a: CandidateEvent, b: CandidateEvent): Set<string> {
  const list = BUTTON_LIST[a.type];
  const [had, has] = [printedOn(a), printedOn(b)];
  const out = new Set<string>();
  if (!list || !has.length || has.length >= had.length) return out;
  if (!someOf(has.map(text), had.map(text))) return out;
  out.add(list.fact);
  if (list.heads) {
    const first = has[0]!.spell;
    if (b.spell === first) out.add(".spell");
    const ids = (b.accused ?? [])
      .filter((x) => x.name === first)
      .map((x) => x.spellId);
    // without an identity nothing says which id the name has: let through
    // here, counted as not judged (`PolicyFindings.unjudged`)
    if (!b.accused?.length || ids.includes(b.spellId ?? "")) out.add(".spellId");
  }
  const rest = (c: CandidateEvent) =>
    Object.entries(c.factParts ?? {})
      .filter(([k]) => k !== list.fact)
      .sort();
  const part = b.factParts?.[list.fact];
  if (
    text(rest(a)) === text(rest(b)) &&
    (!part || renderPhraseEn(part) === b.facts[list.fact])
  )
    out.add(".factParts");
  return out;
}

/** What `menu` says beyond `base`, card by card. */
export function strengthened(
  base: readonly CandidateEvent[],
  menu: readonly CandidateEvent[],
): Violation[] {
  return pairById(base, menu).flatMap(({ id, a, b }): Violation[] => {
    if (!b) return [];
    if (!a) return [{ id, type: b.type, what: "new-card" }];
    const follows = followsList(a, b);
    return changedFields(a, b)
      .filter((f) => !follows.has(f))
      .map((field) => ({
        id,
        type: a.type,
        what: "field" as const,
        field,
        was: valueOf(a, field),
        now: valueOf(b, field),
      }));
  });
}

/** Whose button, which, at whom. */
export const buttonKey = (b: AccusedButton): string =>
  [b.holderId, b.spellId, b.targetId ?? ""].join("|");

const sorted = (xs: readonly string[]) => [...xs].sort();
const same = (a: readonly string[], b: readonly string[]) =>
  text(sorted(a)) === text(sorted(b));

/** Whose menu it is, and what the log calls each unit. */
export interface MenuOwner {
  ownerId: string;
  nameOf: (unitId: string) => string | undefined;
}

/** Do the buttons a card prints and the ones it carries name the same ones, in
 * the same hands? */
function printsItsButtons(c: CandidateEvent, who: MenuOwner): boolean {
  const printed = printedOn(c);
  if (!printed.length) return true;
  const left = (c.accused ?? []).filter((b) => !b.premise);
  for (const { spell, holder } of printed) {
    const i = left.findIndex(
      (b) =>
        b.name === spell &&
        (!holder ||
          ("yours" in holder
            ? b.holderId === who.ownerId
            : b.holderId !== who.ownerId &&
              who.nameOf(b.holderId) === holder.name)),
    );
    if (i < 0) return false;
    left.splice(i, 1);
  }
  return !left.length;
}

export interface PolicyFindings {
  violations: Violation[];
  /** Cards that name a button and do not carry whose, by type — changed or
   * not. For them only the printed names are checked: that the button taken
   * off was the unproven one, and in whose hands, is NOT JUDGED. */
  unjudged: Record<string, number>;
  /** cards that name a button and carry it */
  judged: number;
}

/**
 * The three policies of one arm against each other, by the buttons the cards
 * carry (`CandidateEvent.accused`): holder, spell and recipient.
 *  - `drop` is `accuse` without the unproven buttons; a card goes when none of
 *    its buttons is left, or when a premise of it is unproven;
 *  - `demote` is `accuse` with exactly those buttons named on it, whether the
 *    card would have stayed or not;
 *  - and none of the three says anything else.
 */
export function policyViolations(
  accuse: readonly CandidateEvent[],
  demote: readonly CandidateEvent[],
  drop: readonly CandidateEvent[],
  who: MenuOwner,
): PolicyFindings {
  const out: Violation[] = strengthened(accuse, drop);
  const unjudged: Record<string, number> = {};
  let judged = 0;
  const bare = demote.map((c) => {
    const { readiness: _r, unverified: _u, ...rest } = c;
    return rest as CandidateEvent;
  });
  for (const { id, a, b } of pairById(accuse, bare)) {
    if (!a || !b) out.push({ id, type: (a ?? b)!.type, what: "new-card" });
    else
      for (const field of changedFields(a, b))
        out.push({
          id,
          type: a.type,
          what: "field",
          field,
          was: valueOf(a, field),
          now: valueOf(b, field),
        });
  }
  // by the card itself: a menu can hold two cards of one id
  const marked = new Map(
    pairById(accuse, demote).flatMap(({ a, b }) => (a ? [[a, b] as const] : [])),
  );
  for (const { id, a, b: kept } of pairById(accuse, drop)) {
    if (!a) continue;
    const wrong = (field: string, was: unknown, now: unknown) =>
      out.push({ id, type: a.type, what: "field", field, was, now });
    const m = marked.get(a);
    const altered = !kept || changedFields(a, kept).length > 0;
    const named = m?.unverified?.buttons ?? [];
    const markedAs = (should: boolean) => {
      if (m && (m.readiness === "unverified") !== should)
        wrong(".readiness", should ? "unverified" : undefined, m.readiness);
    };
    const held = a.accused ?? [];
    if (!held.length) {
      markedAs(altered);
      if (NO_BUTTON_TYPES.has(a.type)) continue;
      unjudged[a.type] = (unjudged[a.type] ?? 0) + 1;
      // what can be seen: the names that went are the names demote gives
      const spells = (c: CandidateEvent) => printedOn(c).map((b) => b.spell);
      const went = spells(a);
      for (const spell of kept ? spells(kept) : []) {
        const i = went.indexOf(spell);
        if (i >= 0) went.splice(i, 1);
      }
      if (m && altered && BUTTON_LIST[a.type] && !same(went, named))
        wrong(".unverified", went, named);
      continue;
    }
    judged++;
    const open = held.filter((b) => !b.proven);
    const stays = held.filter((b) => b.proven);
    const goes =
      open.some((b) => b.premise) ||
      (open.length > 0 && !stays.some((b) => !b.premise));
    if (goes !== !kept) wrong("card", goes ? "gone" : "kept", kept ? "kept" : "gone");
    if (kept && !same(stays.map(buttonKey), (kept.accused ?? []).map(buttonKey)))
      wrong(".accused", stays.map(buttonKey), (kept.accused ?? []).map(buttonKey));
    for (const c of kept ? [a, kept] : [a])
      if (!printsItsButtons(c, who))
        wrong(
          BUTTON_LIST[a.type]!.fact,
          (c.accused ?? []).map((b) => `${b.name}|${b.holderId}`),
          valueOf(c, BUTTON_LIST[a.type]!.fact),
        );
    if (!m) continue;
    if (!same(held.map(buttonKey), (m.accused ?? []).map(buttonKey)))
      wrong(".accused", held.map(buttonKey), (m.accused ?? []).map(buttonKey));
    markedAs(open.length > 0);
    if (!same(open.map((b) => b.name), named))
      wrong(".unverified", open.map((b) => b.name), named);
  }
  return { violations: out, unjudged, judged };
}
