/**
 * policyMenus.ts — what an unknown may do to a candidate menu (round 3,
 * 2026-12-31): take a card away, or a button off a card that names several.
 * Everything else — a card that was not there, a field that says more, an
 * excuse that went missing, a charge that moved to somebody else — is a
 * violation, whatever brought it about.
 */
import { cdWasteSpellNames } from "@gladlog/analysis/src/analysis/candidateFindings";
import type { CandidateEvent } from "@gladlog/analysis/src/analysis/types";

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
    // whose button it is accompanies the card, it is nothing the card says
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

/** `demote` is `accuse` with marks on it, and marks exactly the cards `drop`
 * takes or thins. */
export function demoteViolations(
  accuse: readonly CandidateEvent[],
  demote: readonly CandidateEvent[],
  drop: readonly CandidateEvent[],
): Violation[] {
  const bare = demote.map((c) => {
    const { readiness: _r, unverified: _u, ...rest } = c;
    return rest as CandidateEvent;
  });
  const out: Violation[] = pairById(accuse, bare).flatMap(
    ({ id, a, b }): Violation[] =>
    a && b
      ? changedFields(a, b).map((field) => ({
          id,
          type: a.type,
          what: "field" as const,
          field,
          was: valueOf(a, field),
          now: valueOf(b, field),
        }))
      : [{ id, type: (a ?? b)!.type, what: "new-card" as const }],
  );
  for (const { id, a, b } of pairById(demote, drop)) {
    if (!a) continue;
    const { readiness, unverified, ...rest } = a;
    const taken = !b || changedFields(rest as CandidateEvent, b).length > 0;
    if (taken !== (readiness === "unverified"))
      out.push({
        id,
        type: a.type,
        what: "field",
        field: ".readiness",
        was: taken ? "unverified" : undefined,
        now: readiness,
      });
    else if (taken && !b && !unverified?.buttons.length)
      out.push({ id, type: a.type, what: "field", field: ".unverified", now: unverified });
  }
  return out;
}
