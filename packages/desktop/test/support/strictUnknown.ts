/**
 * What an action stack that knows nothing may do to the product (acceptance of
 * the readers' switch, 2026-12-31). Every question is answered "unknown", and
 * the surface (`productSurface.ts`) of the same round and the same player is
 * held against the one with the stack off:
 *  - `accuse`: the same, every field of every card, the order included;
 *  - `drop`: whole cards gone, each of which named a button nothing proves; a
 *    card that stays is the same but for what it said of a button;
 *  - `demote`: the same, with the mark on the cards that name such a button.
 * Anything else is a violation. No kind of card is let off: an exception is a
 * field, by name, with its reason (`EXCEPTIONS`).
 */
import type { CandidateEvent } from "@gladlog/analysis";

import { type Surface, surfaceDifferences } from "./productSurface";

export type Policy = "accuse" | "drop" | "demote";

export interface StrictViolation {
  /** the surface's entry, without whose or which second */
  entry: string;
  /** the card's own kind, where the entry is a list of cards */
  card?: string;
  what: "new" | "gone" | "order" | "field";
  /** the field, numbers of its path left out */
  field?: string;
  was?: unknown;
  now?: unknown;
}

export const MADE_OF_MISTAKES = /^(video|uncovered)\./;

/** `<entry>|<card>|<field>` that may differ, and why. */
export const EXCEPTIONS: Readonly<Record<string, string>> = {};

const entryOf = (key: string) => key.replace(/\.(Player-[^.]+|\d+)/g, "");
type Card = Record<string, unknown>;
const isCandidate = (v: unknown): v is CandidateEvent =>
  !!v && typeof v === "object" && "facts" in v && "id" in v && "type" in v;

/** The stack's own notes on a card, which no page and no prompt prints: whose
 * buttons it names. The mark `demote` leaves is taken off with `mark` alone. */
function bare(value: unknown, mark: boolean): unknown {
  if (Array.isArray(value)) return value.map((v) => bare(v, mark));
  if (!value || typeof value !== "object") return value;
  const own = isCandidate(value);
  return Object.fromEntries(
    Object.entries(value)
      .filter(
        ([k]) =>
          !own ||
          (k !== "accused" &&
            k !== "handClaims" &&
            !(mark && (k === "readiness" || k === "unverified"))),
      )
      .map(([k, v]) => [k, bare(v, mark)]),
  );
}

/** Cards in two lists, paired by what they are about; the second of one name
 * is another card. */
function paired(a: readonly Card[], b: readonly Card[]) {
  const name = (c: Card) =>
    String(c["id"] ?? [c["type"], c["tS"] ?? c["deathS"], c["unitName"], c["label"]].join("|"));
  const keyed = (list: readonly Card[]) => {
    const seen = new Map<string, number>();
    return new Map(
      list.map((c) => {
        const n = (seen.get(name(c)) ?? 0) + 1;
        seen.set(name(c), n);
        return [`${name(c)}#${n}`, c] as const;
      }),
    );
  };
  const [x, y] = [keyed(a), keyed(b)];
  const both = [...x.keys()].filter((k) => y.has(k));
  return {
    pairs: both.map((k) => [x.get(k)!, y.get(k)!] as const),
    gone: [...x].filter(([k]) => !y.has(k)).map(([, c]) => c),
    added: [...y].filter(([k]) => !x.has(k)).map(([, c]) => c),
    moved: both.join("\n") !== [...y.keys()].filter((k) => x.has(k)).join("\n"),
  };
}

/** The entries that are lists of cards. */
const cardsOf = (entry: string, value: unknown): Card[] | undefined =>
  entry === "coach.input" || entry === "cold.coach.input"
    ? ((value as { candidates?: Card[] } | null)?.candidates ?? [])
    : entry === "coach.chat"
      ? ((value as { events?: Card[] } | null)?.events ?? [])
      : /^(cold\.)?mistakes/.test(entry) && Array.isArray(value)
        ? (value as Card[])
        : undefined;
/** …what the entry has beside them */
const besides = (entry: string, value: unknown): unknown =>
  /coach\.(input|chat)$/.test(entry) && value
    ? { ...(value as object), candidates: undefined, events: undefined }
    : cardsOf(entry, value)
      ? undefined
      : value;

const fieldOf = (path: string) =>
  path
    .split(" › ")
    .filter((p) => !/^\d+$/.test(p))
    .join(" › ");

/** `accuse` is the surface under `accuse`: the cards as they were before
 * anything was taken off them, with whose buttons they name. The pages made of
 * the list of mistakes (`MADE_OF_MISTAKES`) are to be handed over as the stack
 * off makes them of the mistakes `on` has left. */
export function strictViolations(
  off: Surface,
  on: Surface,
  policy: Policy,
  accuse: Surface = on,
): StrictViolation[] {
  const out: StrictViolation[] = [];
  const everyMenu = Object.entries(accuse)
    .filter(([k]) => k.startsWith("menu."))
    .flatMap(([, v]) => v as CandidateEvent[]);
  for (const key of new Set([...Object.keys(off), ...Object.keys(on)])) {
    const entry = entryOf(key);
    // (the ruler's own; and what is made of the candidates and the context,
    // which are compared themselves)
    if (entry === "menu") continue;
    if (policy !== "accuse" && /^coach\.(prompt|deepen|window)/.test(entry)) continue;
    const say = (v: Omit<StrictViolation, "entry">) => {
      if (!EXCEPTIONS[[entry, v.card ?? "", v.field ?? v.what].join("|")])
        out.push({ entry, ...v });
    };
    const fields = (was: unknown, now: unknown, card?: string) => {
      // one line per field, however many entries of a list it is in
      const seen = new Set<string>();
      for (const d of surfaceDifferences(was, now)) {
        const field = fieldOf(d.path);
        if (seen.has(field)) continue;
        seen.add(field);
        say({ card, what: "field", field, was: d.was, now: d.now });
      }
    };
    const [was, now] = [off[key], on[key]].map((v) => bare(v, policy === "demote"));
    fields(besides(entry, was), besides(entry, now));
    const cards = [was, now].map((v) => cardsOf(entry, v));
    if (!cards[0] && !cards[1]) continue;
    const { pairs, gone, added, moved } = paired(cards[0] ?? [], cards[1] ?? []);
    const typeOf = (c: Card) => String(c["type"]);
    // the cards of the menu that name a button nothing proves
    const owner = /Player-[^.]+/.exec(key)?.[0];
    const menu = (cardsOf("coach.input", accuse[owner ? `coach.input.${owner}` : key]) ??
      []) as unknown as CandidateEvent[];
    const unproven = (c: CandidateEvent) => c.accused?.some((b) => !b.proven);
    // (the page of mistakes lists the cards of every friend, by no id)
    const named = (c: Card) =>
      c["id"] !== undefined
        ? menu.some((o) => unproven(o) && o.id === c["id"])
        : everyMenu.some(
            (o) =>
              unproven(o) &&
              o.type === c["type"] &&
              o.t === c["tS"] &&
              (o.unitNames[0] ?? c["unitName"]) === c["unitName"],
          );
    for (const c of added) say({ card: typeOf(c), what: "new", now: c });
    for (const c of gone)
      if (policy !== "drop" || !named(c)) say({ card: typeOf(c), what: "gone", was: c });
    if (moved) say({ what: "order" });
    for (const [a, b] of pairs) {
      let before: Card = a;
      if (policy === "drop") {
        // what a card says beside its charge of a button that was gone
        const claims =
          menu
            .find((c) => c.id === a["id"])
            ?.handClaims?.filter((d) => d.buttons.some((x) => !x.proven))
            .flatMap((d) => d.facts) ?? [];
        const without = (v: unknown) =>
          v && Object.fromEntries(Object.entries(v).filter(([k]) => !(claims.includes(k) && (b["facts"] as Card)?.[k] === undefined)));
        before = {
          ...a,
          facts: without(a["facts"]),
          ...(a["factParts"] !== undefined && { factParts: without(a["factParts"]) }),
        };
        if (!("facts" in a)) before = a;
      }
      fields(before, b, typeOf(a));
    }
    if (policy === "demote" && isCandidate(menu[0])) {
      const marked = (cardsOf(entry, on[key]) ?? []) as unknown as CandidateEvent[];
      for (const c of entry === "coach.input" ? marked : [])
        if ((c.readiness === "unverified") !== !!c.accused?.some((b) => !b.proven))
          say({ card: c.type, what: "field", field: "readiness" });
    }
  }
  return out;
}

/** One line per kind of violation, the most frequent first. */
export function tallied(violations: readonly StrictViolation[]) {
  const n = new Map<string, number>();
  for (const v of violations) {
    const k = [v.entry, v.card ?? "", v.what === "field" ? v.field : v.what].join(" | ");
    n.set(k, (n.get(k) ?? 0) + 1);
  }
  return [...n].sort((a, b) => b[1] - a[1]);
}
