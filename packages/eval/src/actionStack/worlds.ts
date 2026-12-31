/**
 * worlds.ts — what a card may still say once the buttons nothing proves are
 * off it (acceptance of stage 3, 2026-12-31). An unknown button was in hand or
 * it was not; what `drop` leaves has to hold in both cases. So the same round
 * is read twice more, with every unknown answered "ready" and with every one
 * answered "down", and each card `drop` kept is held against both menus. That
 * needs no list of what a reader asked, and no word of the reader's own on
 * what is proven: a charge that moved to somebody who could not have done it,
 * or advice an unknown let through, is not there in one of the two.
 */
import type { CandidateEvent } from "@gladlog/analysis/src/analysis/types";
import type { AtomicArenaCombat } from "@gladlog/parser-compat";

import { pairById, strengthened, type Violation } from "./policyMenus";

/** Is `now` nothing but `was` with something taken out? */
export function onlyCut(was: unknown, now: unknown): boolean {
  if (typeof was !== "string" || typeof now !== "string")
    return JSON.stringify(was) === JSON.stringify(now);
  let i = 0;
  for (const ch of was) if (now[i] === ch) i++;
  return i === now.length;
}

/** A number said of several buttons at once, read again for fewer of them:
 * which way it may move. */
const FEWER: Readonly<Record<string, (was: string, now: string) => boolean>> = {
  // how long one of them was free to press
  ownerSelfRemovalFreeS: (was, now) => Number(now) <= Number(was),
  // how long every one of them was held
  dispellersCcS: (was, now) => Number(now) >= Number(was),
};

/** `cd-hoarded` prints the first three buttons that were in hand, and what the
 * log has of the first of them: with one more in hand another three are
 * listed. Which buttons are listed is judged by whose they are
 * (`policyViolations`); that there is such a card at all, here. */
const OF_THE_FIRST_THREE: ReadonlySet<string> = new Set([
  "readyCds",
  ".factParts",
  ".spell",
  ".spellId",
  ".decisionEvidence",
  ".decisionNotes",
  "attempted",
  "attemptedAt",
  "freeAfterAttemptS",
  "otherAttempts",
  "rangeEvidence",
]);

/** `kick-eaten`, withheld for a gap-closer nobody can say was up: no advice,
 * and nothing said of any button. It holds whether the world advises it or
 * withholds it for a reason of its own. A gap-closer by name does not: that is
 * held to the world like any other word. */
const UNSURE_OF_REACH = "withhold (a gap-closer of theirs may have been ready)";

export interface WorldViolation extends Violation {
  world: "ready" | "down";
}

/** The one card another card stands in for (named: `kick-priority-team`). With
 * the menu owner's own kick in hand the menu has the owner's card in its
 * place, about the same heal, and that one says of the same teammates what the
 * team's says: it holds there too, and gives "unknown" for why the owner did
 * not kick. A teammate the owner's card does not list is a violation. */
function heldByOwnersCard(
  c: CandidateEvent,
  menu: readonly CandidateEvent[],
): boolean {
  if (c.type !== "kick-priority-team" || c.facts.ownerWhy !== "unknown")
    return false;
  const mates = (c.accused ?? []).filter((b) => !b.premise);
  return menu.some(
    (o) =>
      o.type === "kick-priority-missed" &&
      o.t === c.t &&
      o.spellId === c.spellId &&
      o.unitNames[0] === c.unitNames[0] &&
      mates.length > 0 &&
      mates.every((m) =>
        o.handClaims?.some(
          (d) =>
            d.facts.includes("othersFeasible") &&
            d.buttons.some(
              (b) => b.holderId === m.holderId && b.spellId === m.spellId,
            ),
        ),
      ),
  );
}

/** The card's observations against the world's: each of them one of the
 * world's, to the letter but for a list of buttons with fewer in it. */
function fewerNotes(was: unknown, now: unknown): boolean {
  const LIST = /(?<= Cooldown list: )[^.]*(?=\. This does not prove)/;
  const split = (n: unknown): { rest: string; list: string[] } => {
    if (typeof n === "string")
      return {
        rest: n.replace(LIST, ""),
        list: LIST.exec(n)?.[0].split(", ") ?? [],
      };
    const { readyIds = [], ...rest } = n as { readyIds?: string[] };
    return { rest: JSON.stringify(rest), list: readyIds };
  };
  const [had, has] = [was, now].map((v) =>
    (Array.isArray(v) ? v : []).map(split),
  );
  return has!.every((n) =>
    had!.some(
      (w) => w.rest === n.rest && n.list.every((x) => w.list.includes(x)),
    ),
  );
}

/** Two of one charge pool, and the card is named after the first of them that
 * was in hand: the same words under another id. */
const sameWords = (c: CandidateEvent, menu: readonly CandidateEvent[]) =>
  c.type === "cd-waste" &&
  menu.some(
    (o) =>
      o.type === c.type &&
      o.t === c.t &&
      JSON.stringify([o.unitNames, o.facts]) ===
        JSON.stringify([c.unitNames, c.facts]),
  );

const inHand = (c: CandidateEvent) =>
  (c.accused ?? [])
    .filter((b) => !b.premise)
    .map((b) => `${b.holderId}|${b.name}`);
/** One lock after another with the same buttons in hand is one card, which
 * gives the others' times (`alsoHeldAt`). With one button less the two have
 * different buttons, and are two cards: the later one is in that list, and
 * its buttons on that card. */
const alsoHeld = (c: CandidateEvent, menu: readonly CandidateEvent[]) =>
  c.type === "missed-sync-window" &&
  inHand(c).length > 0 &&
  menu.some(
    (o) =>
      o.type === c.type &&
      o.facts.healer === c.facts.healer &&
      o.facts.cc === c.facts.cc &&
      !!o.facts.alsoHeldAt?.split(/[^0-9:]+/).includes(c.facts.t!) &&
      inHand(c).every((b) => inHand(o).includes(b)),
  );

/** The menu has room for so many cards of a kind, the worst first. */
const ROOM: Readonly<Record<string, number>> = {
  "cd-hoarded": 2,
  "missed-sync-window": 2,
};
/** With one more button in hand there was a worse moment, and it took the
 * card's place: the menu is full, of cards one of which `drop` has not. (That
 * the card's own buttons are proven is `policyViolations`' to say.) */
const crowdedOut = (
  c: CandidateEvent,
  menu: readonly CandidateEvent[],
  drop: readonly CandidateEvent[],
) => {
  const there = menu.filter((o) => o.type === c.type);
  return (
    there.length === ROOM[c.type] &&
    there.some((o) => !drop.some((d) => d.id === o.id))
  );
};

/** Why a card `drop` kept need not be on the world's menu: by name, so that
 * how often each is used can be counted. */
function excused(
  c: CandidateEvent,
  menu: readonly CandidateEvent[],
  drop: readonly CandidateEvent[],
): string | undefined {
  return heldByOwnersCard(c, menu)
    ? "the owner's card instead"
    : sameWords(c, menu)
      ? "the same words, another id"
      : alsoHeld(c, menu)
        ? "in another card's list"
        : crowdedOut(c, menu, drop)
          ? "no room for it"
          : undefined;
}

/** The cards `drop` kept that do not hold in one of the two worlds. */
export function worldViolations(
  drop: readonly CandidateEvent[],
  ready: readonly CandidateEvent[],
  down: readonly CandidateEvent[],
  /** told of every card let off, and why */
  letOff: (why: string, card: CandidateEvent) => void = () => {},
): WorldViolation[] {
  return (
    [
      ["ready", ready],
      ["down", down],
    ] as const
  ).flatMap(([world, menu]) => {
    const pairs = pairById(menu, drop);
    return strengthened(menu, drop).flatMap((v): WorldViolation[] => {
      if (v.what === "new-card") {
        const c = drop.find((x) => x.id === v.id);
        const why = c && excused(c, menu, drop);
        if (why) {
          letOff(why, c);
          return [];
        }
      }
      if (v.type === "cd-hoarded" && OF_THE_FIRST_THREE.has(v.field ?? ""))
        return [];
      if (v.what === "field" && v.field) {
        const of = pairs.find((p) => p.id === v.id && p.a && p.b)!;
        const claims = of.a!.handClaims?.filter((d) =>
          d.facts.includes(v.field!),
        );
        const claimed = !!claims?.length;
        const [was, now] = [v.was as string, v.now as string | undefined];
        // a claim the card no longer makes, or makes of fewer buttons
        // — or says is not known, in the words the claim itself has for it
        if (
          now === undefined ||
          claims?.some((d) => d.otherwise?.facts[v.field!] === now) ||
          (claimed &&
            was !== undefined &&
            (FEWER[v.field] ?? onlyCut)(was, now))
        )
          return [];
        if (v.field === "outRangeable" && now === UNSURE_OF_REACH) return [];
        if (
          (v.field === ".decisionNotes" || v.field === ".decisionEvidence") &&
          fewerNotes(v.was, v.now)
        )
          return [];
        // (the phrase behind such a fact: `stalePhrases` holds it to the fact)
        if (v.field === ".factParts" && of.a!.handClaims) return [];
      }
      return [{ ...v, world }];
    });
  });
}

/** With nothing unknown there is nothing to doubt: the three policies say the
 * same, and every button on a card is proven. */
export function doubtsOfNothing(
  accuse: readonly CandidateEvent[],
  demote: readonly CandidateEvent[],
  drop: readonly CandidateEvent[],
): Violation[] {
  const unproven = accuse.flatMap((c) =>
    [...(c.accused ?? []), ...(c.handClaims ?? []).flatMap((d) => d.buttons)]
      .filter((b) => !b.proven)
      .map((b): Violation => ({
        id: c.id,
        type: c.type,
        what: "field",
        field: ".proven",
        now: b.name,
      })),
  );
  const other = [demote, drop].flatMap((menu) => [
    ...strengthened(accuse, menu),
    ...strengthened(menu, accuse),
  ]);
  return [...unproven, ...other];
}

/** Cards about an instant (a heal that went off, a buff that went up) that
 * stand on a defensive being down: it is down at that instant too, not only
 * up to it. */
export function premisesUp(
  menu: readonly CandidateEvent[],
  isReady: (holderId: string, spellId: string, atS: number) => boolean,
): Violation[] {
  return menu.flatMap((c) =>
    ["kick-priority-missed", "kick-priority-team", "missed-purge"].includes(
      c.type,
    )
      ? (c.accused ?? [])
          .filter(
            (b) => b.premise && b.proven && isReady(b.holderId, b.spellId, c.t),
          )
          .map((b) => ({
            id: c.id,
            type: c.type,
            what: "field" as const,
            field: ".premise",
            now: b.name,
          }))
      : [],
  );
}

/** No dispel reaches this far (40 yd, both hitboxes and a step to spare). */
const NO_DISPEL_REACHES_YD = 50;
/** a position holds for the samples either side of it, this long at most */
const SAMPLE_HOLDS_MS = 2_000;

/** The nearest two units were in [fromMs, toMs], off the logged positions
 * themselves; null where the two were never placed at about one time. */
function nearestYd(
  combat: Pick<AtomicArenaCombat, "units">,
  a: string,
  b: string,
  fromMs: number,
  toMs: number,
): number | null {
  const placesOf = (id: string) =>
    (combat.units[id]?.advancedActions ?? []).flatMap((x) => {
      const ms = x.logLine.timestamp;
      return ms >= fromMs - SAMPLE_HOLDS_MS && ms <= toMs + SAMPLE_HOLDS_MS
        ? [{ ms, x: x.advancedActorPositionX, y: x.advancedActorPositionY }]
        : [];
    });
  const [ps, qs] = [placesOf(a), placesOf(b)];
  let best: number | null = null;
  for (const p of ps)
    for (const q of qs)
      if (Math.abs(p.ms - q.ms) <= SAMPLE_HOLDS_MS)
        best = Math.min(best ?? Infinity, Math.hypot(p.x - q.x, p.y - q.y));
  return best;
}

/** Cards about a dispel nobody made that name nobody who was ever near enough
 * to make it. Both worlds agree on such a card — the button was in hand, at
 * the other end of the arena — so only the positions can say it. */
export function nobodyNear(
  menu: readonly CandidateEvent[],
  combat: Pick<AtomicArenaCombat, "units" | "startTime">,
): Violation[] {
  return menu.flatMap((c): Violation[] => {
    if (!["missed-cleanse", "missed-purge"].includes(c.type)) return [];
    const on = Object.values(combat.units).find(
      (u) => u.name === c.unitNames[0],
    );
    const held = (c.accused ?? []).filter((b) => !b.premise);
    if (!on || !held.length) return [];
    const from = combat.startTime + c.t * 1000;
    const to = from + (Number(c.facts.duration) || 0) * 1000;
    const far = held.map(
      (b) =>
        b.holderId !== on.id &&
        (nearestYd(combat, b.holderId, on.id, from, to) ?? 0) >
          NO_DISPEL_REACHES_YD,
    );
    return far.every(Boolean)
      ? [
          {
            id: c.id,
            type: c.type,
            what: "field",
            field: ".accused",
            now: held.map((b) => b.name),
          },
        ]
      : [];
  });
}
