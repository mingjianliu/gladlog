/**
 * What the product may say where the action stack does not know (acceptance of
 * the readers' switch, third form, 2026-12-31). An unknown button was in hand
 * or it was not. The same round is read with every unknown answered "ready",
 * with every one answered "down", and as it is: under `drop` a reader is told
 * what both of the two say, no more and no less. A statement only one of them
 * makes stands on the reading nobody has. There is no exception to that; what
 * a statement is, is `readerStatements.ts`'s to say.
 *
 * It cannot see what both worlds say and both have wrong: that is the stack-off
 * comparison's and the fact layer's.
 */
import type {
  StackAnswer,
  StackProvider,
} from "@gladlog/analysis/src/utils/stackReadiness";

import { noteLoadedSource } from "../../src/renderer/src/report/derive/idMemo";
import type { ReportSource } from "../../src/renderer/src/report/derive/types";
import {
  cachedReads,
  openPage,
  type Surface,
  surfaceDifferences,
  type SurfaceOptions,
} from "./productSurface";
import { type Norm, readingOf, statement, withoutInternal } from "./readerStatements";

export type World = "ready" | "down" | "unknown";
/** what is asked about: whose, and which button */
export type Which = (question: string, unitId: string, spellId: string) => boolean;

/** `real`, with every answer about what `which` picks the world's; all it
 * leaves out the stack has no word on. Where to ask and which row ended a
 * control are the real one's. */
export function inWorld(
  real: StackProvider,
  world: World,
  which: Which = () => true,
  /** told of every question that was asked and picked */
  asked: (question: string, unitId: string, spellId: string) => void = () => {},
): StackProvider {
  const say = (q: string, unitId: string, spellId: string, ms: number): StackAnswer | undefined => {
    if (!which(q, unitId, spellId)) return undefined;
    asked(q, unitId, spellId);
    return {
      state: world,
      code: "forced",
      // never back in this round: whenever asked, ten seconds yet
      ...(world === "down" && { readyMs: ms + 10_000 }),
    };
  };
  return {
    cooldown: (_r, u, id, ms) => say("cooldown", u, id, ms),
    control: (_r, u, id, _self, ms) => say("control", u, id, ms) as never,
    gcd: (_r, u, id, ms) => say("gcd", u, id, ms),
    reach: (_r, u, id, _to, ms) => say("reach", u, id, ms),
    life: (_r, u, ms) => say("life", u, "", ms),
    controlPlaces: (...a) => real.controlPlaces(...a),
    controlEnds: (...a) => real.controlEnds(...a),
    cooldownPlaces: (...a) => real.cooldownPlaces(...a),
    everPlaces: (...a) => real.everPlaces(...a),
  };
}

export interface WorldViolation {
  /** `ready` / `down`: said, and not said there; `missing`: said in both, and
   * left out */
  what: "not in ready" | "not in down" | "in neither" | "missing";
  entry: string;
  about: string;
  says: string;
}

export function worldViolations(
  ready: Surface,
  down: Surface,
  left: Surface,
  leaveOn?: ReadonlySet<Norm>,
): { violations: WorldViolation[]; used: Map<Norm, number>; compared: number } {
  const [r, d, u] = [ready, down, left].map((s) => readingOf(s, leaveOn));
  const violations: WorldViolation[] = [];
  const of = (m: Map<string, number>, k: string) => m.get(k) ?? 0;
  for (const [k, n] of u!.said) {
    const [a, b] = [of(r!.said, k) < n, of(d!.said, k) < n];
    if (a || b)
      violations.push({
        what: a && b ? "in neither" : a ? "not in ready" : "not in down",
        ...statement(k),
      });
  }
  for (const [k, n] of r!.said)
    if (of(u!.said, k) < Math.min(n, of(d!.said, k)))
      violations.push({ what: "missing", ...statement(k) });
  return { violations, used: u!.used, compared: u!.said.size };
}

/** With no room taken off a reader is told more, never something else: what
 * the product prints of a round is among what it says in full. */
export function notInFull(product: Surface, full: Surface): WorldViolation[] {
  const [p, f] = [product, full].map((s) => readingOf(s).said);
  return [...p!].flatMap(([k, n]) =>
    // (the uncovered stretches count what is in a pack, which has its room)
    !k.startsWith("uncovered.") && (f!.get(k) ?? 0) < n ? [{ what: "in neither" as const, ...statement(k) }] : [],
  );
}

/** A page left open, and one opened again, while the stack is switched
 * (`on`; returns how to switch it back): what they still say of before. */
export async function staleAfterSwitch(
  stored: ReportSource,
  rawText: string | null,
  streams: SurfaceOptions["streams"],
  on: () => () => void,
): Promise<string[]> {
  let n = 0;
  const open = async (as: string) => {
    const source = await openPage(stored, stored.playerId, rawText, streams);
    noteLoadedSource(source, `${stored.id}~${as}`, "data", 1, "1");
    return source;
  };
  const stale: string[] = [];
  const page = await open("one");
  cachedReads(page);
  const back = on();
  try {
    const fresh = withoutInternal(cachedReads(await open(`fresh${n++}`)));
    for (const [name, source] of [["left open", page], ["opened again", await open("one")]] as const)
      for (const d of surfaceDifferences(fresh, withoutInternal(cachedReads(source))))
        stale.push(`${name} › ${d.path}`);
  } finally {
    back();
  }
  return stale;
}
