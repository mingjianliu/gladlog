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
  HandClaim,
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
  "kick-priority-team": {
    fact: "teammates",
    read: (s) => s.split("; ").map((spell) => ({ spell })),
  },
  "kick-priority-missed": { fact: "kick", read: (s) => own([s]) },
  // "Unit-Realm: Spell" for a teammate's (a spell's own name can have a colon)
  "kick-eaten": {
    fact: "burstReady",
    read: (s) =>
      s.split(" + ").map((entry) => {
        const [, name, spell] = /^([^\s:]+-[^\s:]+): (.+)$/.exec(entry) ?? [];
        return name
          ? { spell: spell!, holder: { name } }
          : { spell: entry, holder: { yours: true } };
      }),
  },
};
/** A missed cleanse the owner could not have made lists who could, by spec. */
const MATES: ButtonList = {
  fact: "eligibleDispellers",
  read: (s) =>
    s === "no one on your team" ? [] : s.split(", ").map((spell) => ({ spell })),
};
const listOf = (c: CandidateEvent): ButtonList | undefined =>
  c.type === "missed-cleanse" && c.facts?.[MATES.fact] !== undefined
    ? MATES
    : BUTTON_LIST[c.type];
const printedOn = (c: CandidateEvent): Printed[] => {
  const list = listOf(c);
  const value = list && c.facts?.[list.fact];
  return value ? list.read(value) : [];
};

/** The cards that hold nobody to a button they had in hand, each with why it
 * is safe to leave them out — and, where only some of a type are, the test of
 * the card itself. Nothing is let off by its type alone: a card that says a
 * button was ready or down is judged like any other. */
const HOLDS_NO_BUTTON: Readonly<
  Record<string, { why: string; only?: (c: CandidateEvent) => boolean }>
> = {
  death: { why: "a unit died; the card has the time, the unit and the side" },
  "death-setup": {
    why: "the control and the hit under it are logged; what was ready under it is a hand claim",
  },
  "backlash-dispel": {
    why: "the dispel is logged and is what is criticised; whose cleanse was down afterwards is a hand claim",
  },
  "questionable-external": {
    why: "the press is logged; HP, damage and the enemy's presses around it are too",
  },
  "healing-gap": {
    why: "seconds outside the healer's logged control and lockouts, whatever the spell",
  },
  "kick-eaten": {
    why: "the cast, the kick and the pressure on both sides are logged",
    // listed for a burst in hand, or saying which enemy kicks and gap
    // closers were: those are read off cooldowns, the second as hand claims
    only: (c) =>
      c.facts.burstReady === undefined &&
      (!!c.handClaims ||
        (["kickersInRange", "nearestKicker", "maxKickRangeYd", "sourceKickReadyAtCastStart"].every(
          (f) => c.facts[f] === undefined,
        ) &&
          !c.facts.outRangeable?.startsWith("yes"))),
  },
  "position-mistake": {
    why: "where the player stood, and presses that are logged",
    // a push is missed only with something to push with
    only: (c) => c.facts.kind !== "missed-push",
  },
};
export const holdsNoButton = (c: CandidateEvent): boolean => {
  const row = HOLDS_NO_BUTTON[c.type];
  return !!row && (row.only?.(c) ?? true);
};

/** The cards there are none of without a button to hold somebody to: one that
 * names none has lost whose it was. */
const NEEDS_BUTTON: ReadonlySet<string> = new Set([
  "position-mistake", // (only its missed-push asks a button: `holdsNoButton`)
  "kick-priority-missed",
  "kick-priority-team",
  "missed-sync-window",
  "cd-hoarded",
  "external-unused",
  "burst-into-mitigation",
]);

/** What a card can say of somebody's buttons beside its charge, and when it
 * does: `handClaims` has to answer for it. */
const HAND_CLAIM_FACTS: Readonly<
  Record<
    string,
    { fact: string; says: (value: string, c: CandidateEvent) => boolean }
  >
> = {
  "missed-cleanse": { fact: "ownerSelfRemoval", says: () => true },
  "kick-priority-missed": { fact: "othersFeasible", says: (v) => v !== "none" },
  "missed-purge": {
    fact: "inKillWindow",
    // (what the whole card stands on, it says as a premise)
    says: (v, c) => v === "yes" && !c.accused?.some((b) => b.premise),
  },
  "kick-eaten": { fact: "kickersInRange", says: (v) => v !== "0" },
  "death-setup": { fact: "readyDuringControl", says: () => true },
  "backlash-dispel": { fact: "cdCcBlockedS", says: () => true },
  "kick-priority-team": {
    fact: "ownerWhy",
    says: (v) => v !== "unknown" && v !== "no interrupt",
  },
};
const openClaims = (c: CandidateEvent): HandClaim[] =>
  (c.handClaims ?? []).filter((d) => d.buttons.some((b) => !b.proven));

/** The card with what its open claims say taken back, as `drop` has to. */
function claimsTakenBack(c: CandidateEvent): CandidateEvent {
  const open = openClaims(c);
  if (!open.length) return c;
  const gone = new Set(open.flatMap((d) => d.facts));
  const rest = <T>(of: Record<string, T> = {}) =>
    Object.fromEntries(Object.entries(of).filter(([k]) => !gone.has(k)));
  const { factParts, ...bare } = c;
  const parts = Object.assign(
    rest(factParts),
    ...open.map((d) => d.otherwise?.factParts),
  );
  // …and of its observations: said again of the buttons there is proof of
  const { decisionNotes, decisionEvidence, ...plain } = bare;
  const notes = open.flatMap((d) => d.note ?? []);
  const said = decisionNotes?.flatMap((x) => {
    const n = notes.find((y) => y.said.note === x);
    return !n ? [x] : n.left ? [n.left.note] : [];
  });
  const receipts = decisionEvidence?.flatMap((x) => {
    const n = notes.find((y) => text(y.said.evidence) === text(x));
    return !n ? [x] : n.left ? [n.left.evidence] : [];
  });
  return {
    ...plain,
    ...(said?.length && { decisionNotes: said }),
    ...(receipts?.length && { decisionEvidence: receipts }),
    facts: Object.assign(rest(c.facts), ...open.map((d) => d.otherwise?.facts)),
    ...(Object.keys(parts).length && { factParts: parts }),
    handClaims: c.handClaims!.filter((d) => !open.includes(d)),
  };
}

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
    const { facts, accused: _accused, handClaims: _claims, ...rest } = c;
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

/** What a card says of the hands its buttons are in, and how that may move
 * once a button is off it. */
const entriesLeft = (was?: string, now?: string): boolean =>
  now === undefined || (!!was && someOf(now.split("; "), was.split("; ")));
/** the least busy of fewer dispellers is at least as busy; the rest of the
 * line is that one's */
const DISPELLER_FACTS = [
  "dispellerCastingS",
  "dispellerCastingSpells",
  "dispellerCastingPreCommitted",
  "dispellerPressed",
];
const HAND_FACTS: Readonly<
  Record<string, { facts: string[]; fits: (a: CandidateEvent, b: CandidateEvent, fact: string) => boolean }>
> = {
  "missed-sync-window": {
    facts: ["pressedAfter", "readyFrom", "holderCc", "enteredNextLock"],
    fits: (a, b, fact) => entriesLeft(a.facts[fact], b.facts[fact]),
  },
  "missed-cleanse": {
    facts: DISPELLER_FACTS,
    fits: (a, b) =>
      Number(b.facts.dispellerCastingS ?? 0) >=
      Number(a.facts.dispellerCastingS ?? 0),
  },
};

/** The fields a thinner button list takes with it, each shown to be that
 * list's: what the card says of anything else may not move with them. */
function followsList(a: CandidateEvent, b: CandidateEvent): Set<string> {
  const list = listOf(a);
  const [had, has] = [printedOn(a), printedOn(b)];
  const out = new Set<string>();
  if (!list || !has.length || has.length >= had.length) return out;
  if (!someOf(has.map(text), had.map(text))) return out;
  out.add(list.fact);
  // `policyViolations` says what they have to be, changed or not
  if (list.heads) out.add(".spell").add(".spellId");
  const hands = HAND_FACTS[a.type];
  for (const fact of hands?.facts ?? [])
    if (hands!.fits(a, b, fact)) out.add(fact);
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

/** The facts whose structured phrase, where the card carries one, renders to
 * something else: the readers print the phrase, not the fact. Asked of a card
 * by itself — a phrase left standing while its fact was thinned is no change. */
const stalePhrases = (c: CandidateEvent): string[] =>
  Object.entries(c.factParts ?? {})
    .filter(
      ([fact, part]) =>
        part && c.facts[fact] !== undefined && renderPhraseEn(part) !== c.facts[fact],
    )
    .map(([fact]) => fact);

/** What `menu` says beyond `base`, card by card. */
export function strengthened(
  base: readonly CandidateEvent[],
  menu: readonly CandidateEvent[],
): Violation[] {
  return pairById(base, menu).flatMap(({ id, a, b }): Violation[] => {
    if (!b) return [];
    if (!a) return [{ id, type: b.type, what: "new-card" }];
    const follows = followsList(a, b);
    const beyond = changedFields(a, b).filter((f) => !follows.has(f));
    if (stalePhrases(b).length && !beyond.includes(".factParts"))
      beyond.push(".factParts");
    return beyond.map((field) => ({
        id,
        type: a.type,
        what: "field" as const,
        field,
        was: valueOf(a, field),
        now: valueOf(b, field),
      }));
  });
}

/** Whose button, which, at whom, by what name and in which part. */
const buttonKey = (b: AccusedButton): string =>
  [b.holderId, b.spellId, b.targetId ?? "", b.name, b.premise ?? ""].join("|");

const sorted = (xs: readonly string[]) => [...xs].sort();
const same = (a: readonly string[], b: readonly string[]) =>
  text(sorted(a)) === text(sorted(b));

/** Whose menu it is, and what the log calls each unit. */
export interface MenuOwner {
  ownerId: string;
  nameOf: (unitId: string) => string | undefined;
}

/** Do the entries a card prints name these buttons, in the hands they are in? */
function prints(
  c: CandidateEvent,
  buttons: readonly AccusedButton[],
  who: MenuOwner,
): boolean {
  const printed = printedOn(c);
  if (!printed.length) return true;
  const left = buttons.filter((b) => !b.premise);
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

/** The `.spell` / `.spellId` of a card that is about the first button it
 * lists, when they are not that button's. Held against `buttons`; without any,
 * against the card before: another first button has another id. */
function wrongHead(
  c: CandidateEvent,
  buttons: readonly AccusedButton[],
  before?: CandidateEvent,
): string[] {
  const first = printedOn(c)[0]?.spell;
  if (!listOf(c)?.heads || !first) return [];
  // each field by itself: a card without the one still answers for the other
  const says = (field: "spell" | "spellId") =>
    c[field] !== undefined || before?.[field] !== undefined;
  const idFits = buttons.length
    ? buttons.some((b) => b.name === first && b.spellId === c.spellId)
    : !before ||
      (printedOn(before)[0]?.spell === first) ===
        (before.spellId === c.spellId);
  return [
    ...(!says("spell") || c.spell === first ? [] : [".spell"]),
    ...(!says("spellId") || idFits ? [] : [".spellId"]),
  ];
}

export interface PolicyFindings {
  violations: Violation[];
  /** Cards that name a button and do not carry whose, by type — changed or
   * not. For them only the printed names are checked: that the button taken
   * off was the unproven one, and in whose hands, is NOT JUDGED. */
  unjudged: Record<string, number>;
  /** Of the judged, the cards that say no button was held (an empty
   * `accused`), by type: nothing on them can be unproven. One of a type that
   * takes a button (`NEEDS_BUTTON`) is a violation. */
  noneHeld: Record<string, number>;
  /** cards that name a button and carry it */
  judged: number;
}

/**
 * The three policies of one arm against each other, by the buttons the cards
 * carry (`CandidateEvent.accused`): holder, spell and recipient.
 *  - `drop` is `accuse` without the unproven buttons; a card goes when none of
 *    its buttons is left that it can stand on (`AccusedButton.alone`), or
 *    when a premise of it is unproven;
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
  // what a card's open claims say goes, whatever becomes of its buttons
  const out: Violation[] = strengthened(accuse.map(claimsTakenBack), drop);
  const unjudged: Record<string, number> = {};
  const noneHeld: Record<string, number> = {};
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
    const bared = claimsTakenBack(a);
    const altered = !kept || changedFields(bared, kept).length > 0;
    const beside = HAND_CLAIM_FACTS[a.type];
    const said = beside && a.facts[beside.fact];
    if (
      said !== undefined &&
      beside!.says(said, a) &&
      !a.handClaims?.some((d) => d.facts.includes(beside!.fact) && d.buttons.length)
    )
      wrong(".handClaims", beside!.fact, a.handClaims);
    if (kept && openClaims(kept).length)
      wrong(".handClaims", undefined, kept.handClaims);
    const doubted = openClaims(a).flatMap((d) => d.facts);
    if (m && !same(doubted, m.unverified?.facts ?? []))
      wrong(".unverified", doubted, m.unverified?.facts);
    const named = m?.unverified?.buttons ?? [];
    const markedAs = (should: boolean) => {
      if (m && (m.readiness === "unverified") !== should)
        wrong(".readiness", should ? "unverified" : undefined, m.readiness);
    };
    const held = a.accused ?? [];
    const open = held.filter((b) => !b.proven);
    const stays = held.filter((b) => b.proven);
    // what is left is held against the buttons that were proven, never against
    // the identity it carries itself
    const already = new Set(
      kept ? strengthened([bared], [kept]).map((v) => v.field) : [],
    );
    const cards: [CandidateEvent, AccusedButton[]][] = [
      [a, held],
      ...(kept ? [[kept, stays] as [CandidateEvent, AccusedButton[]]] : []),
    ];
    if (stalePhrases(a).length) wrong(".factParts", undefined, a.factParts);
    for (const [c, buttons] of cards)
      for (const f of wrongHead(c, buttons, c === kept ? a : undefined))
        if (c !== kept || !already.has(f))
          wrong(f, printedOn(c)[0], valueOf(c, f));
    if (!a.accused) {
      markedAs(altered);
      if (holdsNoButton(a)) continue;
      unjudged[a.type] = (unjudged[a.type] ?? 0) + 1;
      // what can be seen: the names that went are the names demote gives
      const spells = (c: CandidateEvent) => printedOn(c).map((b) => b.spell);
      const went = spells(a);
      for (const spell of kept ? spells(kept) : []) {
        const i = went.indexOf(spell);
        if (i >= 0) went.splice(i, 1);
      }
      if (m && altered && listOf(a) && !same(went, named))
        wrong(".unverified", went, named);
      continue;
    }
    judged++;
    if (!held.length) {
      noneHeld[a.type] = (noneHeld[a.type] ?? 0) + 1;
      if (NEEDS_BUTTON.has(a.type) && !holdsNoButton(a)) wrong(".accused", "a button", []);
    }
    const goes =
      open.some((b) => b.premise) ||
      (open.length > 0 &&
        !stays.some((b) => !b.premise && b.alone !== false));
    if (goes !== !kept) wrong("card", goes ? "gone" : "kept", kept ? "kept" : "gone");
    const identities = (c: CandidateEvent, due: AccusedButton[]) => {
      const [was, now] = [due, c.accused ?? []].map((x) => x.map(buttonKey));
      if (!same(was!, now!)) wrong(".accused", was, now);
    };
    if (kept) identities(kept, stays);
    const { fact } = listOf(a) ?? { fact: "" };
    for (const [c, buttons] of cards)
      if (!prints(c, buttons, who) && !(c === kept && already.has(fact)))
        wrong(fact, buttons.map((b) => `${b.name}|${b.holderId}`), valueOf(c, fact));
    if (!m) continue;
    identities(m, held);
    markedAs(open.length > 0);
    if (!same(open.map((b) => b.name), named))
      wrong(".unverified", open.map((b) => b.name), named);
  }
  return { violations: out, unjudged, noneHeld, judged };
}
