import {
  attachStackRound,
  onStackError,
  prepareAnalysedRound,
  type RawStreams,
  roundDurationSOf,
  stackSetting,
} from "@gladlog/analysis";

import { bridge } from "../../bridge";
import { sourceIdentity } from "./idMemo";
import { onLegacyRead, toLegacySafe } from "./legacySource";
import { onSourceMemoScope } from "./sourceMemo";
import type { ReportSource } from "./types";

/**
 * Intent guard (BACKLOG #26 Task 2, 意图守护): a bounded, in-memory
 * cache of `RawStreams` keyed by the stored revision and `source.id` (a match's or shuffle round's
 * own content-hash id — the same value every caller already passes around as
 * `matchId`; ShuffleReport sets `matchId={round.id}` `source={round}`
 * verbatim, so the two are always identical in practice). Backs
 * `extractCandidateFindings`'s optional `rawStreams` param in
 * `analysisInput.ts`.
 *
 * Two ids, one cache key: `source.id` (round-specific — each shuffle round
 * needs its OWN parsed `RawStreams`, since `parseRawStreams` bakes in
 * `baseMs` = that round's own startTime) is NOT the same as the on-disk
 * STORAGE id `MatchStore` resolves raw.txt from (for a shuffle, that is the
 * *lobby's* directory, "= first round's id" per `MatchReport.tsx`'s
 * `videoMatchId` doc comment — rounds 2-6 have a different `source.id` from
 * it). So every write here takes an explicit `storageId` (defaults to the
 * cache key for the common case where they coincide — a regular match, or a
 * shuffle's first round) while the cache itself stays keyed by the
 * round-specific id every reader already has.
 *
 * Why a cache instead of an inline `await` inside `buildAnalysisInput`/
 * `buildWindowAnalysisRequest`: both are called SYNCHRONOUSLY, several times,
 * from many render-path call sites (StructuredAnalysisPanel, VideoTab,
 * CoachChatCard, MatchReport's own window-analysis loop) — making them async
 * to await an IPC round-trip on every call would ripple into every one of
 * those callers' effect/memo plumbing, a much bigger blast radius than this
 * task's guard warrants. Instead: `ensureRawStreams` is
 * the ONLY writer (called from `MatchReport.tsx` on mount, with the correct
 * `storageId`, and from `batchAnalysis.ts`'s driver, which has the real
 * on-disk id directly from the match list) — `buildAnalysisInput`/
 * `buildWindowAnalysisRequest` only ever do a synchronous `getRawStreamsSync`
 * READ, never trigger a write themselves. This is deliberate, not an
 * oversight: a reader that doesn't know the correct `storageId` and
 * defaulted to guessing (cache key == storage id) could, on a shuffle round
 * 2-6, race the correct writer and poison the cache with a false
 * `available:false` (the wrong directory simply doesn't exist) that the
 * later correct write would never overwrite (`fetchRawStreams` short-circuits
 * once an entry exists). Keeping writes to the few call sites that actually
 * know the right storage id avoids that failure mode entirely.
 *
 * `parseRawStreams` on the largest sampled real raw.txt (Task 1 report:
 * 70.8MB) took 681ms end-to-end including the read, so a match-open-time
 * kickoff comfortably beats a user's click. A cache miss (prefetch hasn't
 * landed yet, or no `window.gladlog` bridge — fixture/E2E mode) degrades to
 * `undefined`, and every downstream consumer already treats `rawStreams`
 * absent as "keep existing behavior" (Global Constraint, docs/superpowers/
 * plans/2026-08-15-raw-streams.md) — so a cold cache is never a correctness
 * bug, only a missed guard for that one call.
 */
// Byte-loaded sources carry a snapshot identity. Batch and fixture paths
// without stored bytes still use the round id. Always pass the source.
function rawKey(source: ReportSource) {
  const revision = sourceIdentity(source);
  return revision === undefined
    ? source.id
    : JSON.stringify([revision, source.id]);
}
// Keep the snapshot for mounted consumers even if a batch evicts its
// recent entry. A different object for the same revision can read it too.
const listeners = new Map<string, {
  callbacks: Set<() => void>;
  streams?: RawStreams;
}>();
// A cold prompt can mount before the storage-aware writer has finished.
// Subscribe to this exact snapshot without starting a second fetch.
export function subscribeRoundStreams(
  source: ReportSource,
  notify: () => void,
) {
  const k = rawKey(source);
  const existing = getRawStreamsSync(source);
  const subs = listeners.get(k) ?? {
    callbacks: new Set<() => void>(),
    streams: existing?.available ? existing : undefined,
  };
  listeners.set(k, subs);
  subs.callbacks.add(notify);
  return () => {
    subs.callbacks.delete(notify);
    if (!subs.callbacks.size) listeners.delete(k);
  };
}
// One shuffle plus two recent neighbors. Bound cross-open retention only:
// a still-live source must never lose its evidence during a batch run.
// A failed read is pinned to that open alone, allowing retries on reopen.
const MAX_RECENT = 8;
const cache = new Map<string, RawStreams>();
const openReads = new WeakMap<ReportSource, { key: string; streams: RawStreams }>();
function keepRecent(key: string, streams: RawStreams) {
  cache.delete(key);
  cache.set(key, streams);
  if (cache.size > MAX_RECENT) cache.delete(cache.keys().next().value!);
}
const inFlight = new Map<
  string,
  {
    promise: Promise<RawStreams>;
    readers: Set<ReportSource>;
  }
>();

const UNAVAILABLE: RawStreams = {
  available: false,
  manaSamples: [],
  castFailed: [],
};

/** Only the storage-aware writer can start a read. Concurrent callers join it. */
export function ensureRawStreams(
  source: ReportSource,
  storageId: string = source.id,
): Promise<RawStreams> {
  const cacheKey = rawKey(source);
  const cached = getRawStreamsSync(source);
  if (cached) return Promise.resolve(cached);
  const already = inFlight.get(cacheKey);
  if (already) {
    already.readers.add(source);
    return already.promise;
  }
  // bridge()/toLegacySafe wrapped together: a fixture/test double without
  // `matches.getRawStreams`, a missing window.gladlog (no preload context),
  // or a source that fails legacy conversion must all degrade the same way —
  // silently, never throw (Global Constraint).
  let baseMs: number;
  let roundDurationS: number | undefined;
  let getRawStreams:
    | ((
        id: string,
        baseMs: number,
        roundDurationS?: number,
      ) => Promise<RawStreams>)
    | undefined;
  try {
    getRawStreams = bridge()?.matches?.getRawStreams;
    const legacy = toLegacySafe(source);
    baseMs = legacy.startTime ?? 0;
    // BACKLOG #32: this source's OWN round span (never the whole shuffle
    // lobby's) — `toLegacySafe` already converts exactly the one round
    // `source` refers to, so `endTime - startTime` is this round's own
    // duration, the exact bound `parseRawStreams`' clamp needs.
    // `roundDurationSOf` is the guarded, single-sourced derivation (BACKLOG
    // #26 final review §2.d.2): a missing/non-finite `endTime` (older
    // fixture shapes) falls back to `undefined` (unbounded), NOT a
    // fabricated 0/negative duration — `?? 0` here would silently clamp
    // every sample out, a worse failure than no clamp at all.
    roundDurationS = roundDurationSOf(baseMs, legacy.endTime);
  } catch {
    return Promise.resolve(UNAVAILABLE);
  }
  if (!getRawStreams) return Promise.resolve(UNAVAILABLE);
  const readers = new Set([source]);
  const p = getRawStreams(storageId, baseMs, roundDurationS)
    .then((rs) => rs ?? UNAVAILABLE)
    .catch(() => UNAVAILABLE)
    .then((rs) => {
      const active = listeners.get(cacheKey);
      if (rs.available) {
        keepRecent(cacheKey, rs);
        if (active) active.streams = rs;
      }
      for (const reader of readers) openReads.set(reader, { key: cacheKey, streams: rs });
      inFlight.delete(cacheKey);
      for (const notify of active?.callbacks ?? []) notify();
      return rs;
    });
  inFlight.set(cacheKey, { promise: p, readers });
  return p;
}

/** Synchronous cache read, keyed by the stored revision and `source.id` (== the `matchId` every
 * caller already carries) — `undefined` on a cold/unfetched entry, the same
 * "absent" shape `extractCandidateFindings`'s `rawStreams` param already
 * degrades silently on. */
export function getRawStreamsSync(
  source: ReportSource,
): RawStreams | undefined {
  const key = rawKey(source);
  const open = openReads.get(source);
  if (open && open.key === key) return open.streams;
  const streams = cache.get(key) ?? listeners.get(key)?.streams;
  if (streams) {
    keepRecent(key, streams);
    openReads.set(source, { key, streams });
  }
  return streams;
}

// With the action stack on, a page is read on the round's raw rows once they
// are in, whichever of its derives comes first; what was kept before is not
// asked for again.
const streamsSeen = new WeakMap<RawStreams, number>();
let streamsNo = 0;
const scopeOf = (source: ReportSource): string => {
  const setting = stackSetting();
  const streams = setting && getRawStreamsSync(source);
  if (!streams) return setting;
  if (!streamsSeen.has(streams)) streamsSeen.set(streams, ++streamsNo);
  return `${setting}|${streamsSeen.get(streams)}`;
};
// (by the converted copy: one dropped and made again is entered again)
const entered = new WeakMap<object, string>();
onLegacyRead((source, round) => {
  const scope = scopeOf(source);
  if (!scope || entered.get(round) === scope) return;
  entered.set(round, scope);
  // (a page says nothing where the stack could not answer: what failed is
  // told here)
  onStackError((what) => console.warn(`[action stack] ${what}`));
  const streams = getRawStreamsSync(source);
  attachStackRound(round, streams);
  // …and the copy that ends where the round was over, which the prompt and
  // the packs read
  prepareAnalysedRound(round, streams);
});
onSourceMemoScope({ of: scopeOf, enter: (source) => void toLegacySafe(source) });

/** Read or join the storage-aware writer. A reader must never guess a
 * shuffle archive ID and race the report's own prefetch. */
export async function pendingRoundStreams(source: ReportSource) {
  const sourceId = rawKey(source);
  const hit = getRawStreamsSync(source);
  if (hit) return hit;
  const active = inFlight.get(sourceId);
  active?.readers.add(source);
  return active?.promise;
}
