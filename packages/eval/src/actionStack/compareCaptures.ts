/**
 * compareCaptures.ts — two captures of one log's menus, compared by what the
 * cards say (round 3, 2026-12-31). A capture is one arm under one policy, run
 * in a process of its own (`scripts/actionStackCompare.ts`); this file only
 * joins what they wrote down, and joins nothing that was not captured.
 */
import type { CandidateEvent } from "@gladlog/analysis/src/analysis/types";

import {
  changedFields,
  holdsNoButton,
  type MenuOwner,
  pairById,
  policyViolations,
  type Violation,
} from "./policyMenus";

export type Layer = "本人" | "队友" | "对手" | "未带身份" | "不问按钮";

/** Whose hands a card's readiness facts are about, each holder once. A card
 * that names a button without saying whose is counted as that, never given to
 * the player whose menu it is on. */
export function layersOf(
  c: CandidateEvent,
  layerOf: (unitId: string) => string,
): Layer[] {
  const named = [
    ...(c.accused ?? []),
    ...(c.handClaims ?? []).flatMap((d) => d.buttons),
  ];
  if (named.length)
    return [...new Set(named.map((b) => layerOf(b.holderId) as Layer))].sort();
  // an eaten kick's facts are the enemy kickers'
  if (c.type === "kick-eaten") return ["对手"];
  return [holdsNoButton(c) ? "不问按钮" : "未带身份"];
}

/** One perspective of one round as a capture recorded it. `failed` with no
 * menu is no empty menu. */
export interface CapturedMenu {
  /** the manifest entry, the round and the owner's GUID (`perspectiveKey`):
   * a file name cut short and a character's name are for reading, two logs
   * of one player share both */
  key: string;
  menu?: CandidateEvent[];
  context?: string;
  failed?: string;
}

export const roundKey = (entry: string, round: number): string =>
  `${entry}#r${round}`;
export const perspectiveKey = (
  entry: string,
  round: number,
  ownerId: string,
): string => `${roundKey(entry, round)}#${ownerId}`;

/** By key; two captures under one key are a broken run, never the last one. */
export function byKey(menus: readonly CapturedMenu[]): Map<string, CapturedMenu> {
  const out = new Map<string, CapturedMenu>();
  for (const m of menus) {
    if (out.has(m.key)) throw new Error(`captured twice: ${m.key}`);
    out.set(m.key, m);
  }
  return out;
}

export type Change = "same" | "changed" | "gone" | "new";
export interface MenuChange {
  key: string;
  id: string;
  type: string;
  change: Change;
  fields: string[];
  /** two cards of one menu share this id: paired in order */
  sharedId: boolean;
  a?: CandidateEvent;
  b?: CandidateEvent;
}

export interface Comparison {
  /** perspectives captured on both sides, and how many of them were empty on
   * both (they say nothing about a difference) */
  compared: number;
  bothEmpty: number;
  /** left out, by why */
  excluded: Record<string, number>;
  changes: MenuChange[];
  /** context texts captured on both sides, and those that differ */
  contexts: number;
  contextsChanged: string[];
}

/** Every pair of menus compared has its pair of contexts compared too: a
 * successful view that carries none was not captured whole. */
export const contextsMissing = (c: Comparison): number => c.compared - c.contexts;

export function compareMenus(
  a: readonly CapturedMenu[],
  b: readonly CapturedMenu[],
): Comparison {
  const [left, right] = [byKey(a), byKey(b)];
  const out: Comparison = {
    compared: 0,
    bothEmpty: 0,
    excluded: {},
    changes: [],
    contexts: 0,
    contextsChanged: [],
  };
  const exclude = (why: string) =>
    void (out.excluded[why] = (out.excluded[why] ?? 0) + 1);
  for (const key of new Set([...left.keys(), ...right.keys()])) {
    const [x, y] = [left.get(key), right.get(key)];
    if (!x || !y) {
      exclude(!x ? "左侧没采到" : "右侧没采到");
      continue;
    }
    if (!x.menu || !y.menu) {
      exclude(!x.menu && !y.menu ? "两侧采集失败" : !x.menu ? "左侧采集失败" : "右侧采集失败");
      continue;
    }
    out.compared++;
    if (x.context !== undefined && y.context !== undefined) {
      out.contexts++;
      if (x.context !== y.context) out.contextsChanged.push(key);
    }
    if (!x.menu.length && !y.menu.length) out.bothEmpty++;
    for (const { id, a: was, b: now, shared } of pairById(x.menu, y.menu)) {
      const fields = was && now ? changedFields(was, now) : [];
      out.changes.push({
        key,
        id,
        type: (was ?? now)!.type,
        change: !was ? "new" : !now ? "gone" : fields.length ? "changed" : "same",
        fields,
        sharedId: shared,
        ...(was && { a: was }),
        ...(now && { b: now }),
      });
    }
  }
  return out;
}

export const POLICY_NAMES = ["accuse", "demote", "drop"] as const;
export type PolicyName = (typeof POLICY_NAMES)[number];

export interface PolicyComparison {
  /** perspectives any of the four captures has */
  expected: number;
  /** …that all four recorded a menu for */
  compared: number;
  /** …with no card in any: they show nothing */
  allEmpty: number;
  /** `<capture>|not captured` / `<capture>|failed` */
  incomplete: Record<string, number>;
  violations: (Violation & { key: string })[];
  /** cards that carry whose button they name, and by type the ones that do
   * not: of those the identities were not judged */
  judged: number;
  unjudged: Record<string, number>;
  /** of the judged, the cards that say no button was held, by type */
  noneHeld: Record<string, number>;
  /** false: whatever the counts say, they are no verdict */
  valid: boolean;
}

/** One arm's three policies against each other, over every perspective the
 * switched-off capture or any of them has. A capture that is not there at all
 * is missing from every one. */
export function comparePolicies(
  off: readonly CapturedMenu[],
  runs: Partial<Record<PolicyName, readonly CapturedMenu[]>>,
  ownerOf: (key: string) => MenuOwner,
): PolicyComparison {
  const all = [
    ["off", byKey(off)],
    ...POLICY_NAMES.map((p) => [p, byKey(runs[p] ?? [])] as const),
  ] as const;
  const keys = new Set(all.flatMap(([, m]) => [...m.keys()]));
  const out: PolicyComparison = {
    expected: keys.size,
    compared: 0,
    allEmpty: 0,
    incomplete: {},
    violations: [],
    judged: 0,
    unjudged: {},
    noneHeld: {},
    valid: false,
  };
  for (const key of keys) {
    let whole = true;
    for (const [name, menus] of all) {
      const got = menus.get(key);
      if (got?.menu && !got.failed) continue;
      whole = false;
      const why = `${name}|${got ? "failed" : "not captured"}`;
      out.incomplete[why] = (out.incomplete[why] ?? 0) + 1;
    }
    if (!whole) continue;
    out.compared++;
    const [base, ...menus] = all.map(([, m]) => m.get(key)!.menu!);
    if (![base!, ...menus].some((m) => m.length)) {
      out.allEmpty++;
      continue;
    }
    const [accuse, demote, drop] = menus;
    const got = policyViolations(accuse!, demote!, drop!, ownerOf(key));
    got.violations.push(...unprovenNew(base!, accuse!));
    out.violations.push(...got.violations.map((v) => ({ key, ...v })));
    out.judged += got.judged;
    for (const by of ["unjudged", "noneHeld"] as const)
      for (const [type, n] of Object.entries(got[by]))
        out[by][type] = (out[by][type] ?? 0) + n;
  }
  out.valid =
    out.compared === out.expected && out.compared > out.allEmpty;
  return out;
}

/** An unknown keeps the ledger's answer: a card the stack off does not have
 * stands on something the stack shows — or stepped up into a place a card of
 * its type left. */
export function unprovenNew(
  off: readonly CandidateEvent[],
  accuse: readonly CandidateEvent[],
): Violation[] {
  const pairs = pairById(off, accuse);
  return pairs.flatMap(({ id, a, b }): Violation[] =>
    !a &&
    b &&
    !pairs.some((p) => p.a?.type === b.type && !p.b) &&
    !(b.accused ?? []).some((x) => x.proven)
      ? [{ id, type: b.type, what: "new-card", now: b.accused }]
      : [],
  );
}

/** The answer that holds over all of [from, to], or "edge" where it changes
 * inside. Two spans that say the same are one: every own cast opens a new
 * one, and a press would otherwise always stand on an edge. */
export function steadyState(
  spans: readonly { fromMs: number; state: string }[],
  fromMs: number,
  toMs: number,
): string {
  const inside = spans.filter(
    (s, i) =>
      s.fromMs <= toMs && (spans[i + 1]?.fromMs ?? Infinity) > fromMs,
  );
  const states = new Set(inside.map((s) => s.state));
  return states.size === 0 ? "none" : states.size > 1 ? "edge" : [...states][0]!;
}

/** Runs of whole seconds with one answer pair, the round's last second
 * included: `seconds` of them add up to the round's. */
export function runsOf<T>(
  answers: readonly T[],
  key: (a: T) => string,
): { from: number; to: number; first: T }[] {
  const out: { from: number; to: number; first: T }[] = [];
  for (const [s, a] of answers.entries()) {
    const last = out.at(-1);
    if (last && key(last.first) === key(a)) last.to = s + 1;
    else out.push({ from: s, to: s + 1, first: a });
  }
  return out;
}
