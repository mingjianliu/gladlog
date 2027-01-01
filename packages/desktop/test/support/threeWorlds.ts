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
  StackRound,
} from "@gladlog/analysis/src/utils/stackReadiness";
import { ACTION_STACK_FLAGS } from "@gladlog/analysis/src/utils/stackReadiness";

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

/** One question the ruler answered in the stack's place. */
export interface Read {
  question: string;
  unitId: string;
  spellId: string;
  /** `forced`, or why the stack does not know */
  code: string;
  /** who asked: `file:function`; behind a predicate of the ledger's own file,
   * the reader that called it too (`predicate < reader`) */
  site: string;
}

/** What only passes a question on to the stack. */
const PASSES_ON = /^(cdReadiness|readinessBefore)$/;
const NOT_A_READER = /\/(stackReadiness|threeWorlds|stackProvider)\.ts$/;
/** The reader on the stack of calls. */
export function askedFrom(): string {
  const { prepareStackTrace, stackTraceLimit } = Error;
  const site: string[] = [];
  Error.stackTraceLimit = 40;
  Error.prepareStackTrace = (_e, frames) => {
    for (const f of frames) {
      const file = f.getFileName()?.replace(/\?.*$/, "") ?? "";
      if (!/packages\/(analysis|desktop)\/src\//.test(file) || NOT_A_READER.test(file)) continue;
      const name = f.getFunctionName()?.replace(/^.*\./, "");
      // a callback is its function's: the frame that has a name says which
      if (!name || PASSES_ON.test(name)) continue;
      const at = `${file.replace(/^.*\/src\//, "")}:${name}`;
      const shared = /\/utils\/cooldowns\.ts$/.test(file);
      if (!shared || !site.length) site.push(at);
      if (!shared) break;
    }
    return "";
  };
  try {
    void new Error().stack;
  } finally {
    Error.prepareStackTrace = prepareStackTrace;
    Error.stackTraceLimit = stackTraceLimit;
  }
  return site.join(" < ") || "?";
}

/** never back in this round: whenever asked, ten seconds yet */
const inWorldSays = (world: World, ms: number, code: string): StackAnswer => ({
  state: world,
  code,
  ...(world === "down" && { readyMs: ms + 10_000 }),
});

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
    return inWorldSays(world, ms, "forced");
  };
  return {
    ...placesOf(real),
    cooldown: (_r, u, id, ms) => say("cooldown", u, id, ms),
    control: (_r, u, id, _self, ms) => say("control", u, id, ms) as never,
    gcd: (_r, u, id, ms) => say("gcd", u, id, ms),
    reach: (_r, u, id, _to, ms) => say("reach", u, id, ms),
    life: (_r, u, ms) => say("life", u, "", ms),
  };
}

/** `real` as it is, but for what it does not know: there the world's answer,
 * where `pick` takes the question, and "unknown" where it does not. What a
 * reader is told today that the evidence does not bear is told here. */
export function whereUnknown(
  real: StackProvider,
  /** one for all, or one for each button: any mix of the two is a round that
   * may have been */
  worldOf: World | ((read: Read) => World),
  pick: (read: Read) => boolean = () => true,
): StackProvider {
  const say = <A extends StackAnswer | undefined>(q: string, unitId: string, spellId: string, ms: number, said: A): A => {
    if (said?.state !== "unknown") return said;
    const read = { question: q, unitId, spellId, code: said.code, site: askedFrom() };
    const world = typeof worldOf === "string" ? worldOf : worldOf(read);
    if (!pick(read) || world === "unknown") return said;
    return { ...said, ...inWorldSays(world, ms, said.code) };
  };
  return {
    ...placesOf(real),
    cooldown: (r, u, id, ms, ...a) => say("cooldown", u, id, ms, real.cooldown(r, u, id, ms, ...a)),
    control: (r, u, id, self, ms, ...a) => say("control", u, id, ms, real.control(r, u, id, self, ms, ...a)),
    gcd: (r, u, id, ms, ...a) => say("gcd", u, id, ms, real.gcd(r, u, id, ms, ...a)),
    reach: (r, u, id, to, ms, ...a) => say("reach", u, id, ms, real.reach(r, u, id, to, ms, ...a)),
    life: (r, u, ms, ...a) => say("life", u, "", ms, real.life(r, u, ms, ...a)),
  };
}
/** `real`, asked the same of one round once: every reading of the round is a
 * copy of it, and the answers are about its log. For one round only. */
export function answeredOnce(real: StackProvider): StackProvider {
  const kept = new Map<string, unknown>();
  // (an evidence's number: the same for the same content, value by value)
  const contents: Array<readonly unknown[]> = [];
  const numberOf = (content: readonly unknown[] = []): number => {
    const at = contents.findIndex(
      (c) => c.length === content.length && c.every((v, i) => Object.is(v, content[i])),
    );
    return at < 0 ? contents.push(content) - 1 : at;
  };
  const byRound = new WeakMap<object, number>();
  const evidenceNo = (round: StackRound): number => {
    if (!byRound.has(round)) byRound.set(round, numberOf(round.content));
    return byRound.get(round)!;
  };
  const once =
    (name: keyof StackProvider) =>
    (...a: unknown[]) => {
      // (every copy the ruler makes is of one stored round: what can differ
      // between two is where it is cut, who recorded it and what it is read on)
      const key = JSON.stringify([
        name,
        ACTION_STACK_FLAGS.foeOpening,
        ...a.map((x) =>
          isRound(x)
            ? [evidenceNo(x), x.rows, x.combat.startTime, x.combat.endTime, x.combat.playerId]
            : (x ?? null),
        ),
      ]);
      if (!kept.has(key)) kept.set(key, (real[name] as (...a: unknown[]) => unknown)(...a));
      return kept.get(key);
    };
  return {
    ...real,
    cooldown: once("cooldown"),
    control: once("control"),
    gcd: once("gcd"),
    reach: once("reach"),
    life: once("life"),
    controlPlaces: once("controlPlaces"),
    cooldownPlaces: once("cooldownPlaces"),
    everPlaces: once("everPlaces"),
    // (asked of a unit, no round: left as it is)
    controlEnds: (u) => real.controlEnds(u),
  } as StackProvider;
}
const isRound = (x: unknown): x is StackRound => !!x && typeof x === "object" && "combat" in x;
const placesOf = (real: StackProvider) => ({
  controlPlaces: (...a: Parameters<StackProvider["controlPlaces"]>) => real.controlPlaces(...a),
  controlEnds: (...a: Parameters<StackProvider["controlEnds"]>) => real.controlEnds(...a),
  cooldownPlaces: (...a: Parameters<StackProvider["cooldownPlaces"]>) => real.cooldownPlaces(...a),
  everPlaces: (...a: Parameters<StackProvider["everPlaces"]>) => real.everPlaces(...a),
});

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
  // What a bracket says it says of the entry it stands behind: of one that has
  // others there, it is no longer the same word.
  for (const [k, says] of u!.behind)
    for (const x of says) {
      const not = (["ready", "down"] as const).filter((_, i) => {
        const there = [r, d][i]!.behind.get(k);
        return there && !there.has(x);
      });
      const { entry, about, says: of } = statement(k);
      if (not.length)
        violations.push({
          what: not.length > 1 ? "in neither" : `not in ${not[0]!}`,
          entry,
          about,
          says: `${x} of ${of}`,
        });
    }
  // A row that only heads others goes with the last of them: one that is not
  // there, and that the two worlds have nothing under in common.
  const under = (about: string) =>
    [...r!.said.keys()].filter((k) => statement(k).about.startsWith(`${about} › `));
  const headsNothing = new Map<string, boolean>();
  const emptied = ({ entry, about }: { entry: string; about: string }) => {
    const key = `${entry}|${about}`;
    if (!headsNothing.has(key)) {
      const rows = under(about).filter((k) => statement(k).entry === entry);
      headsNothing.set(
        key,
        rows.length > 0 &&
          !rows.some((k) => d!.said.has(k)) &&
          ![...u!.said.keys()].some((k) => statement(k).entry === entry && statement(k).about === about),
      );
    }
    return headsNothing.get(key)!;
  };
  /** a row in full says what is there, not what left since the one before */
  const full = ({ entry, about, says }: ReturnType<typeof statement>) =>
    says.startsWith("left ") && u!.inFull.has([entry, about].join("\u0001"));
  for (const [k, n] of r!.said)
    if (
      of(u!.said, k) < Math.min(n, of(d!.said, k)) &&
      !emptied(statement(k)) &&
      !full(statement(k))
    )
      violations.push({ what: "missing", ...statement(k) });
  return { violations, used: u!.used, compared: u!.said.size };
}

/** The cut held to account: read by whole lines and whole fields, the ruler may
 * only report more. `hidden` are statements said too often that come out of no
 * line said too often — a hole in the cut; there must be none. `letGo` are the
 * lines only one of the worlds has whose every statement both have: what the
 * cut forgives, for a person to look through. (A statement left out that both
 * worlds say is only seen by the cut one: the two lines need not be alike.) */
export function uncutAgrees(ready: Surface, down: Surface, left: Surface) {
  const [r, d, u] = [ready, down, left].map((s) => readingOf(s));
  const over = (of: "said" | "whole") =>
    [...u![of]].flatMap(([k, n]) =>
      Math.min(r![of].get(k) ?? 0, d![of].get(k) ?? 0) < n ? [k] : [],
    );
  const [cut, uncut] = [over("said"), new Set(over("whole"))];
  const seen = new Set(cut.flatMap((k) => [...u!.cutFrom.get(k)!]));
  return {
    hidden: cut.filter((k) => ![...u!.cutFrom.get(k)!].some((w) => uncut.has(w))).map(statement),
    letGo: [...uncut].filter((w) => !seen.has(w)).map(statement),
    cut: cut.length,
    uncut: uncut.size,
  };
}

/** What both `ready` and `down` say and a world in between does not: a reader
 * that is neither once in hand for more buttons nor for fewer (the softest of
 * several targets, the first of a list). Two worlds cannot see it. */
export function notInBetween(ready: Surface, down: Surface, mixed: Surface): WorldViolation[] {
  const [r, d, m] = [ready, down, mixed].map((s) => readingOf(s).said);
  return [...r!].flatMap(([k, n]) =>
    (m!.get(k) ?? 0) < Math.min(n, d!.get(k) ?? 0) ? [{ what: "in neither" as const, ...statement(k) }] : [],
  );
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
