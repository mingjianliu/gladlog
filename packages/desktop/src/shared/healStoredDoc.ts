import {
  absorbVictimsComplete,
  backfillAbsorbVictims,
} from "./absorbVictimBackfill";
import { slimStoredDoc } from "./slimDoc";
import {
  backfillLobbyStart,
  backfillStatedStart,
  openingInstantsOf,
} from "./statedStartBackfill";

/**
 * The self-heal pass on one parsed stored document (main/slimWorker runs it
 * off the main thread and writes the document back only when `changed`):
 * slim it, date it (`statedStartTime`, pipeline T200), give a Solo
 * Shuffle's rounds their lobby's instant (`lobbyStatedStartTime` from round
 * 0's `statedStartTime`, pipeline T446 — after the dating, which may write
 * round 0's; no raw.txt needed) and name its absorb rows' victims (GH #256
 * Pa5). `readRaw` returns raw.txt's text, or null when
 * there is none; it is called at most once, and only when the dating or the
 * victims need it — an already dated document whose absorb rows all name
 * their victim reads nothing. `readRaw` null = no raw.txt to read from.
 * raw.txt is only ever read.
 */
export function healStoredDoc(
  doc: unknown,
  readRaw: (() => string | null) | null,
): {
  changed: boolean;
  statedComplete: boolean;
  lobbyComplete: boolean;
  absorbVictimsComplete: boolean;
} {
  const slimChanged = slimStoredDoc(doc);
  let raw: string | null | undefined;
  const rawText = (): string | null => {
    if (raw === undefined) {
      try {
        raw = readRaw ? readRaw() : null;
      } catch {
        raw = null; // no raw.txt: only report what the document carries
      }
    }
    return raw;
  };
  let stated = backfillStatedStart(doc, null);
  if (readRaw && !stated.complete) {
    const text = rawText();
    stated = backfillStatedStart(
      doc,
      text === null ? null : openingInstantsOf(text),
    );
  }
  const lobby = backfillLobbyStart(doc);
  const absorb = absorbVictimsComplete(doc)
    ? { changed: false, complete: true }
    : backfillAbsorbVictims(doc, readRaw ? rawText() : null);
  return {
    changed: slimChanged || stated.changed || lobby.changed || absorb.changed,
    statedComplete: stated.complete,
    lobbyComplete: lobby.complete,
    absorbVictimsComplete: absorb.complete,
  };
}
