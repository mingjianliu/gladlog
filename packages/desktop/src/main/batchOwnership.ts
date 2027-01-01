import type { Language } from "../shared/i18n/index";
import type { Permit } from "./aiQuit";

/** What the page or the batch asks for by itself. Only a click or the batch
 * starts a first analysis. */
export type AutoStep = "dive" | "compare";
type Step = "analysis" | AutoStep;
/** Why nothing starts by itself for a match: the batch has it, or it was given
 * up (a cancel) and waits for the user. */
export type AutoHold = "batch" | "stopped";

/** How long the batch waits for somebody else's call on one of its matches.
 * Two calls of the longest kind (`TIMEOUT_MS`, a draft and its repair). */
export const BATCH_WAIT_MS = 600_000;

export type BatchOwnership = ReturnType<typeof createBatchOwnership>;

/** For what the page starts by itself. */
export interface PagePermit extends Permit {
  /** It said no: the work stops there and leaves no mark. */
  refused: boolean;
}

/**
 * Who may start a paid call nobody clicked for (user ruling 2026-12-31, rules
 * A and B of ticket 6; reviews t6r1 to t6r3). Asked when the work starts and
 * again before each of its requests, whatever the asker saw before:
 *
 * - From its start to a unit's end the batch owns the match. The page's own
 *   requests are refused, and so is the repair of one that was already under
 *   way: the batch makes what is missing.
 * - A cancelled batch gives up what it still owned. Nothing starts by itself
 *   there until the user clicks, another batch takes it, or the app restarts.
 * - One batch pays for a step of a match in a language once. It is on the
 *   account from the moment a request goes out, whoever asked, and on that of
 *   the batch there is at that moment. A step that failed is not tried again
 *   by itself at all.
 *
 * A batch has a number, and what it asks for names it: the number of one that
 * was cancelled pays for nothing, in whatever its work has set off (the
 * learning rules). What the page says about a batch may arrive twice or late,
 * so main keeps its own list of the batch's units and steps and looks there
 * (`admits`, review t6r5). The user's click is never refused here.
 */
export function createBatchOwnership(
  deps: {
    /** Round id → its lobby's id, as far as the rounds index goes. A batch
     * names lobbies. */
    lobbies?: () => ReadonlyMap<string, { lobbyId: string }>;
    /** All units of an item in one read of the index, which a worker may
     * write at any time; null: a lobby it does not have, or not whole. */
    roundsOf?: (item: string) => readonly string[] | null;
    /** An id of the match list. */
    listed?: (id: string) => boolean;
    /** A match's `hold` may have changed. */
    changed?: () => void;
  } = {},
) {
  let batch: {
    id: number;
    owned: Set<string>;
    /** Lobbies whose rounds nobody has named yet. */
    unread: Set<string>;
    /** Items the page has yet to read. What is settled is not owned again. */
    unnamed: Set<string>;
    /** Steps a request went out for, and steps saved, since it began. */
    paid: Set<string>;
    fresh: Set<string>;
    over: AbortController;
  } | null = null;
  let lastId = 0;
  const cancelled = new Set<number>();
  /** Cancelled, and nothing asked for since. */
  let quiet = false;
  const stopped = new Set<string>();
  /** The same for lobbies given up unread; the count says what came later, the
   * cancel or a click on one of the rounds. */
  const stoppedUnread = new Map<string, number>();
  const clickedAt = new Map<string, number>();
  let now = 0;
  const givenUp = new Set<() => void>();
  const failed = new Set<string>();
  const key = (matchId: string, step: Step, lang: Language) =>
    `${matchId}|${step}|${lang}`;
  const forget = (from: Set<string> | undefined, start: string) => {
    for (const k of from ?? []) if (k.startsWith(start)) from!.delete(k);
  };
  /** Is this a round of one of these lobbies? One the index does not know may
   * be: until the lobby is read or indexed it counts as theirs. */
  const roundOf = (id: string, lobbies: { has(id: string): boolean }) => {
    const lobby = named.get(id) ?? deps.lobbies?.().get(id)?.lobbyId;
    return lobby !== undefined ? lobbies.has(lobby) : !deps.listed?.(id);
  };
  /** Round → lobby, as a batch has read them. */
  const named = new Map<string, string>();
  const hold = (matchId: string): AutoHold | null => {
    if (batch?.owned.has(matchId)) return "batch";
    if (batch && batch.unread.size > 0 && roundOf(matchId, batch.unread))
      return "batch";
    if (stopped.has(matchId)) return "stopped";
    const since = clickedAt.get(matchId) ?? 0;
    const later = {
      has: (lobby: string) => (stoppedUnread.get(lobby) ?? 0) > since,
    };
    return [...stoppedUnread.values()].some((at) => at > since) &&
      roundOf(matchId, later)
      ? "stopped"
      : null;
  };

  /** `toTheQuit`: the app is on its way out. What the batch has in flight may
   * still pay for nothing more, but it is the quit that stops it: an answer
   * that is paid for and there is saved in the quit's grace. */
  const end = (givesUp: boolean, toTheQuit = false) => {
    if (!batch) return;
    const { id, owned, unread, over } = batch;
    batch = null;
    if (givesUp) {
      now++;
      quiet = true;
      cancelled.add(id);
      for (const id of owned) stopped.add(id);
      for (const lobby of unread) stoppedUnread.set(lobby, now);
    }
    over.abort();
    if (givesUp && !toTheQuit) for (const stop of givenUp) stop();
    deps.changed?.();
  };

  const mayAuto = (matchId: string, step: AutoStep, lang: Language): boolean =>
    hold(matchId) === null &&
    !failed.has(key(matchId, step, lang)) &&
    !batch?.paid.has(key(matchId, step, lang));

  return {
    hold,
    /** A cancelled batch's own work is stopped with it, in the same tick. */
    onGivenUp: (stop: () => void) => void givenUp.add(stop),
    /** A batch starts with these matches of the list; one still open (its page
     * is gone) is given up. Its number. */
    begin(items: string[]): number {
      end(true);
      quiet = false;
      const owned = new Set(items);
      const unread = new Set<string>();
      for (const item of items) {
        const rounds = deps.roundsOf ? deps.roundsOf(item) : [item];
        if (!rounds) unread.add(item);
        for (const round of rounds ?? []) owned.add(round);
      }
      for (const id of owned) {
        stopped.delete(id);
        stoppedUnread.delete(id);
      }
      batch = {
        id: ++lastId,
        owned,
        unread,
        unnamed: new Set(items),
        paid: new Set(),
        fresh: new Set(),
        over: new AbortController(),
      };
      deps.changed?.();
      return batch.id;
    },
    /** The units of an item it has just read. */
    own(units: string[], item: string): void {
      if (!batch?.unnamed.delete(item)) return;
      for (const id of units) {
        named.set(id, item);
        batch.owned.add(id);
      }
      batch.unread.delete(item);
    },
    /** These units are done, however they ended. */
    settle(units: string[]): void {
      for (const id of units) {
        batch?.owned.delete(id);
        batch?.unread.delete(id); // a lobby that could not be read
        batch?.unnamed.delete(id);
      }
      deps.changed?.();
    },
    end,

    /** Is this a unit of the batch in progress, not settled yet? */
    owns: (matchId: string): boolean => batch?.owned.has(matchId) === true,
    /** May the batch in progress start this step? Its own unit, not settled
     * yet, and a step nobody has paid for since it began. A repair or a resent
     * request belongs to the step that was let in and does not ask here. */
    admits: (matchId: string, step: Step, lang: Language): boolean =>
      batch?.owned.has(matchId) === true &&
      !batch.paid.has(key(matchId, step, lang)),

    /** May the page start this by itself? */
    mayAuto,
    /** For one the page starts by itself. */
    permit(matchId: string, step: AutoStep, lang: Language): PagePermit {
      let sent = false;
      const permit: PagePermit = {
        refused: false,
        may: () => {
          const ok = sent
            ? hold(matchId) === null
            : mayAuto(matchId, step, lang);
          permit.refused ||= !ok;
          return ok;
        },
        sent: () => {
          sent = true;
          batch?.paid.add(key(matchId, step, lang));
        },
      };
      return permit;
    },
    /** For what batch `id` starts, and what that sets off. */
    batchPermit: (
      id: number,
      matchId: string,
      step: Step,
      lang: Language,
    ): Permit => ({
      may: () => !cancelled.has(id),
      // what its work sets off may come after its end: no step of the next one
      sent: () => {
        if (batch?.id === id) batch.paid.add(key(matchId, step, lang));
      },
    }),
    /** For what neither a click nor a batch has set off. */
    unasked(): Permit {
      const since = quiet ? -1 : now;
      return { may: () => since === now };
    },
    /** How a step ended, whoever asked for it. */
    ended(matchId: string, step: Step, lang: Language, saved: boolean) {
      const k = key(matchId, step, lang);
      if (saved) {
        failed.delete(k);
        batch?.fresh.add(k);
      } else failed.add(k);
    },
    /** Saved since the batch began. */
    fresh: (matchId: string, step: Step, lang: Language): boolean =>
      batch?.fresh.has(key(matchId, step, lang)) === true,
    /** The user clicked: the match is theirs again. A new analysis is owed a
     * deep dive of its own. */
    clicked(matchId: string, what: "analysis" | "compare"): void {
      quiet = false;
      stopped.delete(matchId);
      clickedAt.set(matchId, now);
      forget(
        failed,
        what === "analysis" ? `${matchId}|` : `${matchId}|compare|`,
      );
      if (what === "analysis") forget(batch?.paid, `${matchId}|dive|`);
    },

    /** Aborts when the batch in progress ends, or is cancelled. */
    over: (): AbortSignal | undefined => batch?.over.signal,
    /** The batch's wait for somebody else's work, `until` at most and never
     * longer than the batch (`over`): whether that work is done. */
    async waitFor(
      work: Promise<unknown>,
      until: number,
      over: AbortSignal | undefined,
    ): Promise<boolean> {
      if (over?.aborted) return false;
      let stop = () => {};
      let limit: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          work.then(
            () => true,
            () => true,
          ),
          new Promise<boolean>((res) => {
            stop = () => res(false);
            over?.addEventListener("abort", stop, { once: true });
            limit = setTimeout(stop, Math.max(0, until - Date.now()));
          }),
        ]);
      } finally {
        clearTimeout(limit);
        over?.removeEventListener("abort", stop);
      }
    },
  };
}
