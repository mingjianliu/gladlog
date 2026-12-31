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
import type { StackProvider } from "@gladlog/analysis/src/utils/stackReadiness";

import { type Surface, surfaceDifferences } from "./productSurface";

/** `real`, with every answer about a button, a unit or a control unknown
 * while `asked` says so. Where to ask and which row ended a control are the
 * real one's. */
export function knowsNothing(
  real: StackProvider,
  asked: () => boolean = () => true,
): StackProvider {
  const say = () =>
    asked() ? ({ state: "unknown", code: "forced" } as const) : undefined;
  return {
    cooldown: say,
    control: say,
    gcd: say,
    reach: say,
    life: say,
    controlPlaces: (...a) => real.controlPlaces(...a),
    controlEnds: (...a) => real.controlEnds(...a),
    cooldownPlaces: (...a) => real.cooldownPlaces(...a),
    everPlaces: (...a) => real.everPlaces(...a),
  };
}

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

export const MADE_OF_MISTAKES = /^video\./;

/** `<entry>|<card>|<field>` that may differ, and why. */
export const EXCEPTIONS: Readonly<Record<string, string>> = {};

/** A number a claim gives of several buttons at once, read again for fewer:
 * which way it may move. */
const LESS: Readonly<Record<string, (was: unknown, now: unknown) => boolean>> = {
  // how long one of them was free to press: fewer buttons, no longer
  ownerSelfRemovalFreeS: (was, now) => Number(now) <= Number(was),
  // withheld for a gap-closer nobody can say was up: withheld all the same
  outRangeable: (was, now) =>
    /^withhold \(.+ ready\b/.test(String(was)) &&
    now === "withhold (a gap-closer of theirs may have been ready)",
};

const entryOf = (key: string) => key.replace(/\.(Player-[^.]+|\d+)/g, "");
type Card = Record<string, unknown>;
const isCandidate = (v: unknown): v is CandidateEvent =>
  !!v && typeof v === "object" && "facts" in v && "id" in v && "type" in v;

/** Is `now` nothing but `was` with something taken out? */
export function onlyCut(was: unknown, now: unknown): boolean {
  if (Array.isArray(was) && Array.isArray(now))
    return was.length === now.length && was.every((v, i) => onlyCut(v, now[i]));
  if (typeof was !== "string" || typeof now !== "string")
    return JSON.stringify(was) === JSON.stringify(now);
  let i = 0;
  for (const ch of was) if (now[i] === ch) i++;
  return i === now.length;
}
const doubted = (c: { accused?: unknown } | undefined): boolean =>
  !!(c?.accused as { proven: boolean }[] | undefined)?.some((b) => !b.proven);

/** The stack's own notes on a card or a page's row (one has a `tS`), which no
 * page and no prompt prints: whose buttons it names. The mark `demote` leaves
 * is taken off with `mark` alone. */
function bare(value: unknown, mark: boolean): unknown {
  if (Array.isArray(value)) return value.map((v) => bare(v, mark));
  if (!value || typeof value !== "object") return value;
  const own = isCandidate(value) || "tS" in value;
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

/** A page's rows as `drop` may leave them: "inside our kill window" goes with
 * the defensives it stands on, the rest of the row stays. */
function thinned(entry: string, was: unknown, now: unknown, accuse: unknown): unknown {
  if (!/^dispels/.test(entry) || !was) return was;
  const rowsOf = (v: unknown) =>
    ((v as Record<string, Card[]> | null)?.["missedPurges"] ?? []) as Card[];
  const [left, named] = [rowsOf(now), rowsOf(accuse)];
  return {
    ...(was as object),
    missedPurges: rowsOf(was).map((row, i) => {
      const fits = (k: string) => onlyCut(row[k], left[i]?.[k]);
      return doubted(named[i]) && fits("label") && fits("parts")
        ? { ...row, label: left[i]!["label"], parts: left[i]!["parts"] }
        : row;
    }),
  };
}

/** A row of the page of mistakes without what its card claims of buttons
 * nothing proves: the facts its sentence is made of, and the sentence. */
function rowWithout(row: Card, left: Card, claims: readonly string[]): Card {
  const factsOf = (c: Card) => (c["text"] as { facts?: Card } | undefined)?.facts;
  const [was, now] = [factsOf(row), factsOf(left)];
  const gone = Object.keys(was ?? {}).filter(
    (k) => claims.includes(k) && now?.[k] === undefined,
  );
  if (!gone.length) return row;
  return {
    ...row,
    text: {
      ...(row["text"] as object),
      facts: Object.fromEntries(
        Object.entries(was!).filter(([k]) => !gone.includes(k)),
      ),
    },
    ...(onlyCut(row["detail"], left["detail"]) && { detail: left["detail"] }),
  };
}

/** `accuse` is the surface under `accuse`: the cards as they were before
 * anything was taken off them, with whose buttons they name. What is made of
 * the list of mistakes (`MADE_OF_MISTAKES`) is to be handed over as the stack
 * off makes it of the mistakes `on` has left. */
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
    if (policy !== "accuse" && /^(coach\.(prompt|deepen|window)|uncovered\.)/.test(entry)) continue;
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
    fields(
      policy === "drop" ? thinned(entry, besides(entry, was), besides(entry, now), accuse[key]) : besides(entry, was),
      besides(entry, now),
    );
    const cards = [was, now].map((v) => cardsOf(entry, v));
    if (!cards[0] && !cards[1]) continue;
    const { pairs, gone, added, moved } = paired(cards[0] ?? [], cards[1] ?? []);
    const typeOf = (c: Card) => String(c["type"]);
    // the cards of the menu that name a button nothing proves
    const owner = /Player-[^.]+/.exec(key)?.[0];
    const menu = (cardsOf("coach.input", accuse[owner ? `coach.input.${owner}` : key]) ??
      []) as unknown as CandidateEvent[];
    const unproven = doubted;
    // the page's own rows, with the buttons they stand on
    const rows = cardsOf(entry, accuse[key]) ?? [];
    const rowOf = (c: Card) => paired([c], rows).pairs[0]?.[1];
    // (the page of mistakes lists the cards of every friend, by no id)
    const named = (c: Card) =>
      c["id"] !== undefined
        ? menu.some((o) => unproven(o) && o.id === c["id"])
        : unproven(rowOf(c) ?? {}) ||
          everyMenu.some(
            (o) =>
              unproven(o) &&
              o.type === c["type"] &&
              o.t === c["tS"] &&
              (o.unitNames[0] ?? c["unitName"]) === c["unitName"],
          );
    // …and the card a row of that page is made of
    const cardOf = (c: Card) =>
      c["id"] !== undefined
        ? menu.find((o) => o.id === c["id"])
        : everyMenu.find(
            (o) =>
              o.type === c["type"] &&
              o.t === c["tS"] &&
              (o.unitNames[0] ?? c["unitName"]) === c["unitName"] &&
              doubted({ accused: o.handClaims?.flatMap((d) => d.buttons) }),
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
          cardOf(a)
            ?.handClaims?.filter((d) => d.buttons.some((x) => !x.proven))
            .flatMap((d) => d.facts) ?? [];
        // gone, or thinner by the entries nothing proves
        const without = (v: unknown, of: "facts" | "factParts") => {
          const left = b[of] as Card | undefined;
          return (
            v &&
            Object.fromEntries(
              Object.entries(v)
                .filter(([k]) => !(claims.includes(k) && left?.[k] === undefined))
                .map(([k, x]) => [
                  k,
                  claims.includes(k) && (LESS[k] ?? onlyCut)(x, left![k])
                    ? left![k]
                    : x,
                ]),
            )
          );
        };
        // the observation that lists what was in hand goes with the buttons
        const listed = (v: unknown, is: (x: unknown) => boolean) => {
          const rest = (v as unknown[]).filter((x) => !is(x));
          return rest.length ? rest : undefined;
        };
        const noted = claims.includes("decisionNotes") && {
          ...(a["decisionNotes"] !== undefined && {
            decisionNotes: listed(a["decisionNotes"], (x) =>
              /^Crisis on .* Cooldown list: /.test(String(x)),
            ),
          }),
          ...(a["decisionEvidence"] !== undefined && {
            decisionEvidence: listed(
              a["decisionEvidence"],
              (x) => (x as { kind?: string }).kind === "crisis",
            ),
          }),
        };
        before = {
          ...a,
          ...noted,
          facts: without(a["facts"], "facts"),
          ...(a["factParts"] !== undefined && { factParts: without(a["factParts"], "factParts") }),
        };
        if (!("facts" in a)) before = rowWithout(a, b, claims);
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
