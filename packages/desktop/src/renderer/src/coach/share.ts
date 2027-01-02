import type {
  CoachConversationView,
  CoachLedger,
  CoachTurn,
} from "../../../shared/globalCoach";
import { nameHider, shortName, unitsInWords } from "../../../shared/globalCoach";
import type { Language, MessageKey, MessageParams } from "../../../shared/i18n";
import { formatDateTime } from "../i18n/format";
import { SPEC_NAMES_ZH } from "../report/data/specNames";
import { plainSpellNames } from "../report/derive/inlineRich";
import { clock, WHEN } from "./coachText";
import { placeMoments } from "./moments";

type T = (key: MessageKey, params?: MessageParams) => string;

/** What is shared: answered questions only. turnId null = all of them. */
export const sharedTurns = (
  c: CoachConversationView,
  turnId: string | null,
): CoachTurn[] =>
  c.turns.filter(
    (t) => t.status === "done" && t.answer && (!turnId || t.id === turnId),
  );

const letters = (i: number): string =>
  i < 26 ? String.fromCharCode(65 + i) : letters(Math.floor(i / 26) - 1) + letters(i % 26);

/**
 * The coach's text as plain words: spells and specs in the reader's language,
 * players by name, or as 玩家A, 玩家B, ... The same player has the same letter
 * in the whole of what is shared, in the order they come up in `turns`.
 *
 * The stored text has tags for players. A name may be in it all the same: typed
 * in a question before the player was known, from a later one's matches. To
 * hide names, they are looked for again.
 */
export function shareText(o: {
  turns: readonly CoachTurn[];
  ledger: CoachLedger;
  hide: boolean;
  lang: Language;
  t: T;
}): (text: string) => string {
  const { ledger, hide, lang, t } = o;
  const letter = new Map<string, string>();
  const nameOf = (n: string) => {
    const name = ledger.players[Number(n) - 1]?.name;
    if (!name) return t("coach.someone");
    if (!hide) return shortName(name);
    let x = letter.get(name);
    if (!x) letter.set(name, (x = letters(letter.size)));
    return t("coach.share.someone", { x });
  };
  // the player's own name is theirs to share
  const known = hide
    ? nameHider({ ...ledger, me: [] }, { typed: true })
    : (s: string) => s;
  const text = (s: string) =>
    // the tags last: a name is not a spell, whatever it is called
    plainSpellNames(
      unitsInWords(known(s), t("coach.me"), (owner, name) =>
        t("coach.pet", { owner, name }),
      ).replace(/(\{p\d+\}|[^\s()]+)\(([^()\n]{3,40})\)/g, (_, who: string, spec: string) =>
        `${who}(${(lang === "zh" && SPEC_NAMES_ZH[spec]) || spec})`,
      ),
      lang,
    ).replace(/\{p(\d+)\}/g, (_, n: string) => nameOf(n));
  for (const turn of o.turns)
    for (const s of [turn.question, turn.answer ?? "", ...(turn.moments ?? []).map((m) => m.label)])
      text(s);
  return text;
}

/** For a forum or a note: Markdown. */
export function shareMarkdown(
  c: CoachConversationView,
  turns: readonly CoachTurn[],
  o: { hide: boolean; lang: Language; t: T },
): string {
  const text = shareText({ turns, ledger: c.ledger, ...o });
  const parts = turns.map((turn) => {
    const placed = placeMoments(turn.moments ?? [], c.ledger);
    return [
      `## ${text(turn.question)}`,
      text(turn.answer!),
      ...(placed.length > 0
        ? [
            placed
              .map(
                (m) =>
                  `- ${roundLabel(m.round, o.lang, o.t)} ${clock(m.tS)} ${text(m.label)}`,
              )
              .join("\n"),
          ]
        : []),
    ].join("\n\n");
  });
  return `${parts.join("\n\n")}\n\n${signature(turns, o.lang, o.t)}\n`;
}

export const roundLabel = (
  r: { matchStartMs: number; roundIndex: number; roundsInMatch: number },
  lang: Language,
  t: T,
) => {
  const when = formatDateTime(r.matchStartMs, lang, WHEN);
  return r.roundsInMatch > 1
    ? t("coach.share.round", { when, i: r.roundIndex + 1 })
    : when;
};

export const signature = (turns: readonly CoachTurn[], lang: Language, t: T) =>
  t("coach.share.by", {
    date: formatDateTime(turns.at(-1)?.askedAt ?? Date.now(), lang, {
      year: "numeric",
      month: "long",
      day: "numeric",
    }),
  });
