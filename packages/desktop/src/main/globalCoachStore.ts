import { mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { replaceFileSync } from "../shared/atomicWrite";
import type {
  CoachConversation,
  CoachConversationSummary,
} from "../shared/globalCoach";

const VERSION = 1;
/** An id comes from the page and becomes a file name. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TITLE_CHARS = 30;

export function titleOf(question: string): string {
  const chars = [...question.replace(/\s+/g, " ").trim()];
  return chars.length > TITLE_CHARS
    ? `${chars.slice(0, TITLE_CHARS).join("")}…`
    : chars.join("");
}

const isConversation = (v: unknown): v is CoachConversation => {
  const c = v as Partial<CoachConversation> | null;
  return (
    c?.v === VERSION &&
    typeof c.id === "string" &&
    typeof c.title === "string" &&
    typeof c.updatedAt === "number" &&
    Array.isArray(c.turns) &&
    Array.isArray(c.transcript) &&
    Array.isArray(c.ledger?.rounds) &&
    Array.isArray(c.ledger?.players)
  );
};

/** The coach's conversations, one file each: `<dir>/<id>.json`. */
export function createCoachStore(dir: string) {
  const path = (id: string) => join(dir, `${id}.json`);
  /** Written by this run. What another run left "pending" nobody answers. */
  const mine = new Set<string>();

  const read = (id: string): CoachConversation | "other" | null => {
    let text: string;
    try {
      text = readFileSync(path(id), "utf-8");
    } catch {
      return null;
    }
    try {
      const v: unknown = JSON.parse(text);
      if (!isConversation(v)) return "other";
      if (!mine.has(id))
        for (const t of v.turns) if (t.status === "pending") t.status = "failed";
      return v;
    } catch {
      return "other";
    }
  };
  const get = (id: string): CoachConversation | null => {
    const c = UUID.test(id) ? read(id) : null;
    return c === "other" ? null : c;
  };

  return {
    /** The latest first. */
    list(): CoachConversationSummary[] {
      let names: string[];
      try {
        names = readdirSync(dir);
      } catch {
        return [];
      }
      return names
        .filter((n) => n.endsWith(".json"))
        .flatMap((n) => get(n.slice(0, -5)) ?? [])
        .map((c) => ({
          id: c.id,
          title: c.title,
          updatedAt: c.updatedAt,
          scope: c.turns.at(-1)?.scope ?? { kind: "last" as const, n: 10 as const },
        }))
        .sort((a, b) => b.updatedAt - a.updatedAt);
    },
    get,
    save(c: CoachConversation): void {
      if (!UUID.test(c.id)) throw new Error("not a conversation id");
      // one that a newer app wrote, or that is damaged, is not ours to replace
      if (!mine.has(c.id) && read(c.id) === "other")
        throw new Error("the stored conversation cannot be read");
      mkdirSync(dir, { recursive: true });
      replaceFileSync(path(c.id), JSON.stringify(c));
      mine.add(c.id);
    },
    remove(id: string): void {
      if (UUID.test(id)) rmSync(path(id), { force: true });
    },
  };
}

export type CoachStore = ReturnType<typeof createCoachStore>;
