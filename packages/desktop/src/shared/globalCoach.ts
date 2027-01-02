import {
  CLASS_NAMES_ZH,
  SPEC_NAMES_ZH,
} from "@gladlog/analysis/src/data/specNames";

import { type Language, translate } from "./i18n/index";

/**
 * The coach that answers across matches: what main and the renderer both
 * know. Facts come from every match's `facts.json.gz` (shared/matchFacts.ts).
 */

/** Which matches a question is about. A Solo Shuffle lobby is one match. */
export type CoachScope =
  | { kind: "last"; n: 10 }
  | { kind: "yesterday" }
  | { kind: "match"; matchId: string }
  | { kind: "round"; matchId: string; roundIndex: number }
  | { kind: "all" };

/** The newest matches of a scope whose per-event rows (every hit, heal and
 * aura) a question can read; the computed tables cover the whole scope. */
export const LOG_MATCH_CAP = 30;
/** The most matches "all" stands for. */
export const ALL_MATCH_CAP = 200;

export interface CoachRound {
  roundId: string;
  /** The stored match: a shuffle's lobby. */
  matchId: string;
  roundIndex: number;
  roundsInMatch: number;
  matchStartMs: number;
  spec: string | null;
}

/**
 * What a conversation calls its rounds and players. Both lists only grow, so
 * a number in an old answer means the same after the scope changed: `r` is a
 * round's index + 1, `{p12}` is player index 11.
 */
export interface CoachLedger {
  rounds: CoachRound[];
  players: { name: string; spec: string }[];
  /** The player's own characters. They are "me", never a tag. */
  me: string[];
}

export const emptyCoachLedger = (): CoachLedger => ({
  rounds: [],
  players: [],
  me: [],
});

/** What an answer could look at. */
export interface CoachCoverage {
  matches: number;
  rounds: number;
  /** Matches whose per-event rows could be read (at most LOG_MATCH_CAP). */
  logMatches: number;
  /** In scope, but without facts that can be read. */
  missing: number;
}

/** A moment an answer points at. */
export interface CoachMoment {
  r: number;
  /** Seconds from the round's start. */
  tS: number;
  label: string;
}

export type CoachTurnStatus = "pending" | "done" | "stopped" | "failed";

/** One question and its answer. Players are tags in both. */
export interface CoachTurn {
  id: string;
  askedAt: number;
  question: string;
  scope: CoachScope;
  status: CoachTurnStatus;
  /** status "failed": why, in the app's language. */
  error?: string;
  answer?: string;
  moments?: CoachMoment[];
  coverage?: CoachCoverage;
  backend: string;
  model: string;
}

/** One message between the app and the model. */
export interface CoachMessage {
  /** The question it belongs to. */
  turnId: string;
  role: "user" | "assistant";
  content: string;
  /** What an API returned for this reply, thinking included. Sent back
   * unchanged, and only where it came from. */
  blocks?: unknown[];
  /** With `blocks`: the backend, model and instructions they came from. */
  from?: string;
}

export interface CoachConversation {
  v: 1;
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  lang: Language;
  /** The local CLI's own conversation, which remembers what was said. */
  session: { backend: string; model: string; id: string } | null;
  ledger: CoachLedger;
  turns: CoachTurn[];
  /** Everything said so far, queries and rows included: what an API is sent
   * with every request, and what a CLI conversation that is gone is started
   * again from. */
  transcript: CoachMessage[];
  /** Brought over from a single-match chat. */
  importedFrom?: string;
}

/** What the page gets: not what the model was told. */
export type CoachConversationView = Omit<
  CoachConversation,
  "transcript" | "session"
>;

export interface CoachProgress {
  id: string;
  phase: "loading" | "thinking" | "querying" | "checking";
  /** Replies so far, this one included. */
  step: number;
}

export interface CoachAsk {
  /** null = a new conversation. */
  id: string | null;
  question: string;
  scope: CoachScope;
  /** Ask this stopped or failed question again, in its place. */
  retry?: string;
}
export type CoachAskResult =
  | { status: "started"; id: string; turnId: string }
  /** Another question is being answered. */
  | { status: "busy" }
  /** No local CLI chosen and no API key. */
  | { status: "unsupported" }
  | { status: "invalid" };

/** What happened around a moment, for someone who does not have the match:
 * 5 seconds either side. Players are tags. */
export interface CoachMomentDetail {
  rows: {
    tS: number;
    who: string;
    what: "cast" | "control" | "broken" | "death";
    spell: string | null;
    target: string | null;
  }[];
  /** The player's own side, percent. */
  hp: { who: string; from: number; to: number }[];
}

/** A conversation in the list. */
export interface CoachConversationSummary {
  id: string;
  title: string;
  updatedAt: number;
  /** Of its latest question. */
  scope: CoachScope;
}

/** The data writes the player as "me(Spec)" and a pet as "Name[of {p3}]".
 * Put in words with the app's own "me" and "X's Y". */
export const unitsInWords = (
  text: string,
  me: string,
  pet: (owner: string, name: string) => string,
): string =>
  text
    .replace(/([^\s[\]]+)\[of (\{p\d+\}|me)\]/g, (_, name: string, owner: string) =>
      pet(owner, name),
    )
    .replace(/(?<![\p{L}\p{N}])me(?=\(| ?的|'s\b)/gu, me);

/** Names as the log writes them carry the realm ("Name-Realm"). */
export const shortName = (name: string): string => name.split("-")[0]!;

// A name ends where its letters end; Chinese, Japanese and Korean text has no
// spaces, so those letters beside a Latin name do not make it longer.
const LETTER = "(?![\\p{sc=Han}\\p{sc=Hiragana}\\p{sc=Katakana}\\p{sc=Hangul}])[\\p{L}\\p{N}]";
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Words of the game that are also some player's name. */
let everyday: Set<string> | undefined;
const isEveryday = (word: string) =>
  (everyday ??= new Set(
    [
      ...[CLASS_NAMES_ZH, SPEC_NAMES_ZH].flatMap((names) =>
        Object.entries(names).flat(),
      ),
      translate("zh", "coach.prompt.words"),
      translate("en", "coach.prompt.words"),
    ]
      .flatMap((s) => [s, ...s.split(" ")])
      .map((s) => s.toLowerCase()),
  )).has(word.toLowerCase());

/** Replaces every known player's name by their tag, and the player's own by
 * "me". Build once per ledger state: the returned function is the fast part.
 *
 * `typed`: for what a person wrote. "Hunter" is the class there, although
 * someone is called that; with the realm it is the player. */
export function nameHider(
  ledger: CoachLedger,
  { typed = false } = {},
): (text: string) => string {
  const tag = new Map<string, string>();
  const put = (name: string, to: string) => {
    // "Name-Realm-US": also without the region, and without the realm
    const parts = name.split("-");
    parts.forEach((_, i) => {
      const n = parts.slice(0, i + 1).join("-");
      if (n.length < 2 || tag.has(n.toLowerCase())) return;
      if (typed && i === 0 && isEveryday(n)) return;
      tag.set(n.toLowerCase(), to);
    });
  };
  for (const name of ledger.me) put(name, "me");
  ledger.players.forEach((p, i) => put(p.name, `{p${i + 1}}`));
  if (tag.size === 0) return (text) => text;
  const names = [...tag.keys()].sort((a, b) => b.length - a.length).map(escape);
  const re = new RegExp(
    `(?<!${LETTER})(?:${names.join("|")})(?!${LETTER})`,
    "giu",
  );
  return (text) => text.replace(re, (m) => tag.get(m.toLowerCase()) ?? m);
}

/** Tags back to names. A tag nobody has stays as it is. */
export const showNames = (text: string, ledger: CoachLedger): string =>
  text.replace(/\{p(\d+)\}/g, (tag, n: string) => {
    const name = ledger.players[Number(n) - 1]?.name;
    return name ? shortName(name) : tag;
  });
