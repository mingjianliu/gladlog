/**
 * policyMenus.ts — what an unknown may do to a candidate menu (round 3,
 * 2026-12-31): take a card away, or a button off a card that names several.
 * Everything else — a card that was not there, a field that says more, an
 * excuse that went missing, a charge that moved to somebody else — is a
 * violation, whatever brought it about.
 */
import { cdWasteSpellNames } from "@gladlog/analysis/src/analysis/candidateFindings";
import type {
  AccusedButton,
  CandidateEvent,
} from "@gladlog/analysis/src/analysis/types";

/** The fact that lists the buttons a card says somebody held, by type. */
const BUTTON_LIST: Readonly<
  Record<string, { fact: string; split: (s: string) => string[] }>
> = {
  "cd-hoarded": { fact: "readyCds", split: (s) => s.split("; ") },
  "cd-waste": { fact: "spell", split: (s) => cdWasteSpellNames(s).names },
  "missed-sync-window": { fact: "readyCds", split: (s) => s.split("、") },
  "cc-avoidable": { fact: "avoidableWith", split: (s) => s.split(/、|; /) },
  "missed-cleanse": { fact: "ownerDispelSpell", split: (s) => s.split(/、|; /) },
};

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

/** What `menu` says beyond `base`, card by card. */
export function strengthened(
  base: readonly CandidateEvent[],
  menu: readonly CandidateEvent[],
): Violation[] {
  return pairById(base, menu).flatMap(({ id, a, b }): Violation[] => {
    if (!b) return [];
    if (!a) return [{ id, type: b.type, what: "new-card" }];
    const list = BUTTON_LIST[a.type];
    const names = (c: CandidateEvent) => {
      const v = list && c.facts?.[list.fact];
      return v ? list.split(v) : [];
    };
    const [had, has] = [names(a), names(b)];
    const thinner =
      has.length > 0 &&
      has.length < had.length &&
      has.every((n) => had.includes(n));
    // a card names its first button outside the list as well
    const follows = new Set([list?.fact, ".spell", ".spellId", ".factParts"]);
    return changedFields(a, b)
      .filter((f) => !(thinner && follows.has(f)))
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

/** Do the buttons a card prints and the ones it carries name the same ones? */
function namesItsButtons(c: CandidateEvent): boolean {
  const list = BUTTON_LIST[c.type];
  const printed = list && c.facts?.[list.fact];
  if (!printed) return true;
  const names = (c.accused ?? []).filter((b) => !b.premise).map((b) => b.name);
  const left = list.split(printed);
  // the longest first: one name can begin another
  for (const name of names.sort((x, y) => y.length - x.length)) {
    const i = left.findIndex((entry) => entry.startsWith(name));
    if (i < 0) return false;
    left.splice(i, 1);
  }
  return !left.length;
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
): Violation[] {
  const out: Violation[] = strengthened(accuse, drop);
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
    const held = a.accused ?? [];
    const open = held.filter((b) => !b.proven);
    const stays = held.filter((b) => b.proven);
    const goes =
      open.some((b) => b.premise) ||
      (open.length > 0 && !stays.some((b) => !b.premise));
    const altered = !kept || changedFields(a, kept).length > 0;
    if (altered && !open.length)
      // taken or thinned, and nothing on it says for whose button
      wrong(".accused", "an unproven button", held.map(buttonKey));
    if (goes !== !kept) wrong("card", goes ? "gone" : "kept", kept ? "kept" : "gone");
    if (kept && !same(stays.map(buttonKey), (kept.accused ?? []).map(buttonKey)))
      wrong(".accused", stays.map(buttonKey), (kept.accused ?? []).map(buttonKey));
    for (const c of [a, ...(kept ? [kept] : [])])
      if (held.length && !namesItsButtons(c))
        wrong(BUTTON_LIST[a.type]!.fact, c.accused?.map((b) => b.name), valueOf(c, BUTTON_LIST[a.type]!.fact));
    if (!m) continue;
    if (!same(held.map(buttonKey), (m.accused ?? []).map(buttonKey)))
      wrong(".accused", held.map(buttonKey), (m.accused ?? []).map(buttonKey));
    const should = open.length > 0 || altered ? "unverified" : undefined;
    if (m.readiness !== should) wrong(".readiness", should, m.readiness);
    const named = m.unverified?.buttons ?? [];
    if (!same(open.map((b) => b.name), named))
      wrong(".unverified", open.map((b) => b.name), named);
  }
  return out;
}
