/**
 * One reader's cards with the stack's answers set by hand: under the three
 * policies for an unknown button, and with the stack off.
 */
import { setActionStack } from "@gladlog/analysis/src/actionWindows/enable";
import { applyUnknownPolicy } from "@gladlog/analysis/src/analysis/accusedButtons";
import type { CandidateEvent } from "@gladlog/analysis/src/analysis/types";
import {
  attachStackRound,
  registerStackProvider,
  type StackAnswer,
  stackProvider,
} from "@gladlog/analysis/src/utils/stackReadiness";
import type { AtomicArenaCombat } from "@gladlog/parser-compat";

import { HERO } from "../../../analysis/test/support/stackRounds";
import { policyViolations } from "../../src/actionStack/policyMenus";
import {
  doubtsOfNothing,
  nobodyNear,
  premisesUp,
  worldViolations,
} from "../../src/actionStack/worlds";

let restore: (() => void)[] = [];
export function restoreStack(): void {
  for (const undo of restore) undo();
  restore = [];
}

export type Force = (
  spellId: string,
  unitId: string,
  ms: number,
) => StackAnswer["state"] | undefined;
/** The stack with these answers in place of its own; what `force` leaves out
 * it has no word on. */
export function forced(force: Force, unknown: "accuse" | "demote" | "drop") {
  const real = stackProvider();
  const asked: string[] = [];
  registerStackProvider({
    ...real,
    cooldown: (_r, unitId, id, ms) => {
      asked.push(id);
      const state = force(id, unitId, ms);
      return (
        state && {
          state,
          code: "forced",
          ...(state === "down" && { readyMs: ms + 10_000 }),
        }
      );
    },
  });
  const back = setActionStack("A", { unknown });
  restore.push(() => {
    back();
    registerStackProvider(real);
  });
  return asked;
}
/** one reader's cards under the three policies, and what the ruler says */
export function underAll(
  force: Force,
  read: () => CandidateEvent[],
  combat?: AtomicArenaCombat,
) {
  const under = (unknown: "accuse" | "demote" | "drop") => {
    forced(force, unknown);
    // a round is bound while the stack is on: a reader handed a unit and no
    // round asks the ledger otherwise
    if (combat) attachStackRound(combat, undefined);
    try {
      return applyUnknownPolicy(read());
    } finally {
      restore.pop()!();
    }
  };
  const [accuse, demote, drop] = [
    under("accuse"),
    under("demote"),
    under("drop"),
  ];
  return {
    accuse,
    demote,
    drop,
    violations: policyViolations(accuse, demote, drop, {
      ownerId: HERO,
      nameOf: (id) => combat?.units[id]?.name,
    }).violations,
  };
}

/** …and what every ruler has to say of them, one line per violation: the
 * three policies against each other, `drop` in both cases of the unknown, and
 * — where nothing is unknown — that nothing is doubted; and that somebody on
 * a missed-dispel card was near enough. */
export function ruled(
  force: Force,
  read: () => CandidateEvent[],
  combat: AtomicArenaCombat,
  /** buttons the reader cannot say what it says without asking about */
  mustAsk: readonly string[] = [],
) {
  let doubted = false;
  const asked = new Set<string>();
  const open: Force = (...of) => {
    asked.add(of[0]);
    const state = force(...of);
    doubted ||= state === "unknown";
    return state;
  };
  const got = underAll(open, read, combat);
  const inWorld = (as: "ready" | "down") =>
    underAll(
      (...of) => {
        const state = force(...of);
        return state === "unknown" ? as : state;
      },
      read,
      combat,
    ).accuse;
  const [ready, down] = [inWorld("ready"), inWorld("down")];
  const line = (v: { type: string; what: string; field?: string }) =>
    `${v.type}|${v.field ?? v.what}`;
  return {
    ...got,
    ready,
    down,
    reports: [
      ...mustAsk
        .filter((id) => !asked.has(id))
        .map((id) => `never asked|${id}`),
      ...got.violations.map((v) => `policy|${line(v)}`),
      ...worldViolations(got.drop, ready, down).map(
        (v) => `${v.world}|${line(v)}`,
      ),
      ...(doubted
        ? []
        : doubtsOfNothing(got.accuse, got.demote, got.drop).map(
            (v) => `doubt|${line(v)}`,
          )),
      ...premisesUp(
        got.drop,
        (holder, spell, atS) =>
          force(spell, holder, combat.startTime + atS * 1000) === "ready",
      ).map((v) => `premise|${line(v)}`),
      ...nobodyNear(got.drop, combat).map((v) => `nobody near|${line(v)}`),
    ],
  };
}
