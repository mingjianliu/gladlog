import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { replaceFileSync } from "../shared/atomicWrite";
import {
  type CoachConversation,
  type CoachTurn,
  nameHider,
} from "../shared/globalCoach";
import type { Language } from "../shared/i18n/index";
import type { CoachStore } from "./globalCoachStore";
import { titleOf } from "./globalCoachStore";
import { readMatchFacts } from "./matchFactsFile";

/** Chats already brought over, so that one the player deleted stays deleted. */
const DONE_FILE = "imported.json";

interface OldThread {
  model?: string;
  messages?: { role: string; content: string; at: number }[];
}

const fileOf = (lang: Language) => `coachChat.${lang}.json`;
const FILES = [fileOf("zh"), fileOf("en")];

const readJson = (path: string): unknown => {
  try {
    return JSON.parse(readFileSync(path, "utf-8"));
  } catch {
    return null;
  }
};

/**
 * Until 0.4.0 every round had a chat of its own (`coachChat.<lang>.json`, one
 * thread per backend). Each becomes a conversation about that round. The old
 * files stay. A match whose facts are not built yet waits for another start:
 * without them its players' names cannot be told from other words.
 */
export function importOldChats(o: {
  matchesDir: string;
  /** Where the conversations are. */
  dir: string;
  store: CoachStore;
  /** The stored match a round belongs to; its own id for a match of one. */
  matchOf: (roundId: string) => string;
  dirOf: (id: string) => string | null;
}): number {
  const doneFile = join(o.dir, DONE_FILE);
  const stored = readJson(doneFile);
  const done = new Set<string>(Array.isArray(stored) ? (stored as string[]) : []);
  const waiting = new Set<string>();
  let folders: string[] = [];
  try {
    folders = readdirSync(o.matchesDir);
  } catch {
    /* no library yet */
  }
  // most libraries have none: no facts file is opened then
  for (const roundId of folders)
    for (const name of FILES)
      if (!done.has(`${roundId}/${name}`) && existsSync(join(o.matchesDir, roundId, name)))
        waiting.add(o.matchOf(roundId));
  let n = 0;
  // after each chat: what fails later must not bring this one over again
  const finished = (file: string) => {
    done.add(file);
    mkdirSync(o.dir, { recursive: true });
    replaceFileSync(doneFile, JSON.stringify([...done]));
  };
  for (const id of waiting) {
    const dir = o.dirOf(id);
    if (!dir) continue;
    const facts = readMatchFacts(dir);
    if (!facts) continue;
    facts.rounds.forEach((round, roundIndex) => {
      for (const lang of ["zh", "en"] as const satisfies Language[]) {
        const name = fileOf(lang);
        const path = join(o.matchesDir, round.roundId, name);
        const file = `${round.roundId}/${name}`;
        if (done.has(file) || !existsSync(path)) continue;
        const doc = readJson(path) as {
          threads?: Record<string, OldThread>;
        } | null;
        for (const [backend, thread] of Object.entries(doc?.threads ?? {})) {
          const ledger: CoachConversation["ledger"] = {
            rounds: [
              {
                roundId: round.roundId,
                matchId: facts.matchId,
                roundIndex,
                roundsInMatch: facts.rounds.length,
                matchStartMs: facts.rounds[0]!.startMs,
                spec:
                  round.me === null ? null : (round.units[round.me]?.spec ?? null),
              },
            ],
            players: round.units
              .filter((u) => u.player && u.side !== "me")
              .map((u) => ({ name: u.name, spec: u.spec ?? "" })),
            me: round.units.filter((u) => u.side === "me").map((u) => u.name),
          };
          const hide = nameHider(ledger, { typed: true });
          const turns: CoachTurn[] = [];
          const messages = thread.messages ?? [];
          for (let i = 0; i + 1 < messages.length; i++) {
            const [q, a] = [messages[i]!, messages[i + 1]!];
            if (q.role !== "user" || a.role !== "assistant") continue;
            turns.push({
              id: randomUUID(),
              askedAt: q.at,
              question: hide(q.content),
              scope: { kind: "round", matchId: facts.matchId, roundIndex },
              status: "done",
              answer: hide(a.content),
              backend,
              model: thread.model ?? "",
            });
          }
          if (turns.length === 0) continue;
          const at = messages.at(-1)!.at;
          o.store.save({
            v: 1,
            id: randomUUID(),
            title: titleOf(messages.find((m) => m.role === "user")!.content),
            createdAt: turns[0]!.askedAt,
            updatedAt: at,
            lang,
            session: null,
            ledger,
            turns,
            transcript: turns.flatMap((t) => [
              { turnId: t.id, role: "user" as const, content: t.question },
              { turnId: t.id, role: "assistant" as const, content: t.answer! },
            ]),
            importedFrom: `${file}#${backend}`,
          });
          n++;
        }
        finished(file);
      }
    });
  }
  return n;
}
