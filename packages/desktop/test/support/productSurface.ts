/**
 * Everything the product computes about one round, by the entry that computes
 * it: the coach's menu and context, every report card, the round inspector,
 * the replay, the video chips, the comparison's metrics and the action
 * review. Two code trees that give the same surface give the user the same
 * product, whatever changed below.
 *
 * Read by `stackOffSurface.test.ts` (against a recorded surface) and
 * `packages/desktop/scripts/productSurface.ts` (two trees on real logs). It
 * is copied into the older tree to record there, so it must not name anything
 * the older tree lacks.
 */
import { createHash } from "node:crypto";

import * as A from "@gladlog/analysis";
import { inspectActions } from "@gladlog/analysis/src/actionWindows/inspect";
import { buildRoundFacts } from "@gladlog/analysis/src/matchFacts/buildRoundFacts";
import { GladLogParser } from "@gladlog/parser";

import * as span from "../../src/renderer/src/report/derive/analysedSpan";
import * as input from "../../src/renderer/src/report/derive/analysisInput";
import { deriveAuraUptime } from "../../src/renderer/src/report/derive/auraUptime";
import { deriveBurstLedger } from "../../src/renderer/src/report/derive/burstLedger";
import { deriveCastBars } from "../../src/renderer/src/report/derive/castBars";
import { deriveCastControl } from "../../src/renderer/src/report/derive/castControl";
import {
  deriveCasts,
  deriveGcdCasts,
  isMajorCd,
} from "../../src/renderer/src/report/derive/casts";
import { deriveCcBreakDash } from "../../src/renderer/src/report/derive/ccBreakDash";
import { deriveCCChainDash } from "../../src/renderer/src/report/derive/ccChainDash";
import { deriveDampeningSeries } from "../../src/renderer/src/report/derive/dampeningSeries";
import {
  decidingDeathOfLegacy,
  finishDeath,
  headlineRecap,
} from "../../src/renderer/src/report/derive/deathReasons";
import { deriveDeathRecaps } from "../../src/renderer/src/report/derive/deathRecap";
import { deriveDetailBreakdown } from "../../src/renderer/src/report/derive/detailBreakdown";
import { deriveDispelDash } from "../../src/renderer/src/report/derive/dispelDash";
import { deriveEventRows } from "../../src/renderer/src/report/derive/eventsView";
import { deriveFlowSeries } from "../../src/renderer/src/report/derive/flowSeries";
import { deriveKeyMoments } from "../../src/renderer/src/report/derive/keyMoments";
import { deriveKickDash } from "../../src/renderer/src/report/derive/kickDash";
import { toLegacySafe } from "../../src/renderer/src/report/derive/legacySource";
import { deriveMatchArc } from "../../src/renderer/src/report/derive/matchArc";
import {
  deriveMistakes,
  timedAnchorsFromMistakes,
} from "../../src/renderer/src/report/derive/mistakes";
import { derivePressureLanes } from "../../src/renderer/src/report/derive/pressureLanes";
import {
  ensureRawStreams,
  getRawStreamsSync,
} from "../../src/renderer/src/report/derive/rawStreamsCache";
import { deriveReplay } from "../../src/renderer/src/report/derive/replay";
import {
  deriveBurstAuras,
  deriveCcSpans,
  deriveFocusFire,
} from "../../src/renderer/src/report/derive/replayHighlights";
import { reportCandidates } from "../../src/renderer/src/report/derive/reportCandidates";
import * as inspector from "../../src/renderer/src/report/derive/roundInspector";
import { deriveStatsTable } from "../../src/renderer/src/report/derive/statsTable";
import { deriveSummary } from "../../src/renderer/src/report/derive/summary";
import { deriveTimeline } from "../../src/renderer/src/report/derive/timeline";
import type { ReportSource } from "../../src/renderer/src/report/derive/types";
import { deriveUncoveredHighlights } from "../../src/renderer/src/report/derive/uncoveredHighlights";
import { deriveVideoMoments } from "../../src/renderer/src/report/derive/videoMoments";
import { deriveVulnBands } from "../../src/renderer/src/report/derive/vulnWindows";

export type Surface = Record<string, unknown>;

/** A round as the store hands it over: the parsed item without its lines. */
export function storedRounds(rawText: string) {
  const items: Array<{ rawLines: string[] }> = [];
  const parser = new GladLogParser();
  parser.on("match", (m) => items.push(m));
  parser.on("shuffle", (s) => items.push(...s.rounds));
  for (const line of rawText.split("\n")) if (line) parser.push(line);
  parser.end();
  return items.map((item) => ({
    item,
    source: JSON.parse(
      JSON.stringify({ ...item, rawLines: undefined }),
    ) as ReportSource,
  }));
}

/** As the main process answers `getRawStreams`; `null` is a store without raw
 * text. `own` answers in its place. */
function answerWith(rawText: string | null, own?: SurfaceOptions["streams"]) {
  const strip =
    "streamsWithoutLines" in A
      ? (A.streamsWithoutLines as <T>(s: T) => T)
      : undefined;
  const page = globalThis as unknown as { window: Record<string, unknown> };
  page.window ??= {};
  page.window["__gladlogFixture"] = {
    matches: {
      getRawStreams: async (_id: string, baseMs: number, spanS?: number) => {
        if (own && rawText !== null) return own(baseMs, spanS);
        const streams = A.parseRawStreams(rawText, baseMs, spanS);
        return JSON.parse(JSON.stringify(strip?.(streams) ?? streams));
      },
    },
  };
}

/** What a page shows of a value: no functions, a unit by its id, its fields by
 * name — or, `asBuilt`, in the order the object has them. */
function plain(value: unknown, seen: unknown[] = [], asBuilt = false): unknown {
  if (typeof value === "number" && !Number.isFinite(value)) return String(value);
  if (typeof value === "function") return "[function]";
  if (value === null || typeof value !== "object") return value;
  if (seen.includes(value)) return "[cycle]";
  const down = [...seen, value];
  if (value instanceof Map || value instanceof Set)
    return [...value].map((v) => plain(v, down, asBuilt));
  if (Array.isArray(value)) return value.map((v) => plain(v, down, asBuilt));
  const o = value as Record<string, unknown>;
  if ("spellCastEvents" in o && "auraEvents" in o) return `[unit ${String(o.id)}]`;
  const keys = Object.keys(o).filter((k) => o[k] !== undefined);
  return Object.fromEntries(
    (asBuilt ? keys : keys.sort())
      .map((k) => [k, plain(o[k], down, asBuilt)]),
  );
}

/** The key an entry's bytes are under: a digest of what it serialises to, the
 * order of its fields and all. A field that moved is no difference field by
 * field, and is one in every stored or sent copy. */
export const AS_BUILT = "#bytes";
const bytesOf = (value: unknown): string =>
  createHash("sha1")
    .update(JSON.stringify(plain(value, [], true)) ?? "")
    .digest("hex");

export interface SurfaceOptions {
  /** the logged item with its lines, for the action review */
  item?: { rawLines: string[] };
  rawText?: string | null;
  /** seconds between two readings of the round inspector */
  stepS?: number;
  /** the round's streams, where they are not to be the page's own */
  streams?: (baseMs: number, spanS?: number) => unknown;
  /** which entries to compute; all without it */
  want?: (entry: string) => boolean;
  /** the list of mistakes the video chips are made from, by the language; the
   * round's own without it */
  mistakesOf?: (lang: "zh" | "en") => unknown;
  /** …and the menu behind the mistakes of whoever could have recorded the
   * round (`menu.<player>`), which no page shows */
  menus?: boolean;
  /** …and each entry's bytes (`AS_BUILT`) */
  bytes?: boolean;
}

/** The round as the page of one player's report holds it. */
export async function openPage(
  stored: ReportSource,
  playerId: string | undefined,
  rawText: string | null,
  own?: SurfaceOptions["streams"],
): Promise<ReportSource> {
  const source = { ...stored, playerId } as ReportSource;
  (source as { id: string }).id = `${stored.id}:${playerId}:${rawText === null}`;
  answerWith(rawText, own);
  await ensureRawStreams(source);
  return source;
}

/** What the caches of a page are about: read once more off the same object. */
export const cachedReads = (source: ReportSource): Surface => ({
  candidates: plain(reportCandidates(source, source.playerId!, getRawStreamsSync(source))),
  input: plain(input.buildAnalysisInput(source, "m")),
  mistakes: plain(deriveMistakes(source, null, "zh")),
  uncovered: plain(deriveUncoveredHighlights(source, (source.endTime - source.startTime) / 1000, [], "en")),
  dispels: plain(deriveDispelDash(source, null, "en")),
  bursts: plain(deriveBurstLedger(source)),
  vulnerable: plain(deriveVulnBands(source)),
  recaps: plain(deriveDeathRecaps(source, "en")),
  moments: plain(deriveKeyMoments(source)),
});

export async function productSurface(
  stored: ReportSource,
  {
    item,
    rawText = null,
    stepS = 2,
    streams: own,
    want,
    mistakesOf,
    menus = false,
    bytes = false,
  }: SurfaceOptions = {},
): Promise<Surface> {
  await A.ensureAnalysisData();
  const out: Surface = {};
  const wanted = (name: string) => want?.(name) ?? true;
  const put = async (name: string, read: () => unknown) => {
    if (!wanted(name)) return;
    try {
      const value = await read();
      out[name] = plain(value) ?? null;
      if (bytes) out[`${name}${AS_BUILT}`] = bytesOf(value);
    } catch (e) {
      out[name] = `[threw] ${(e as Error).message}`;
    }
  };
  // a fresh copy each: the page's caches go by object
  const page = (playerId = stored.playerId, text = rawText) =>
    openPage(stored, playerId, text, own);

  const source = await page();
  const players = Object.values(source.units).filter(
    (u) => (u as { kind?: string }).kind === "Player",
  );
  const lastS = (source.endTime - source.startTime) / 1000;
  const middle = { fromS: lastS * 0.3, toS: lastS * 0.7 };
  const mid = middle as never;

  // the coach's input, for whoever could have recorded the round
  const friends = players.filter((u) => u.reaction === "Friendly");
  for (const me of friends) {
    const mine = await page(me.id);
    let kept: ReturnType<typeof input.buildAnalysisInput> | undefined;
    const build = () => (kept ??= input.buildAnalysisInput(mine, "m"))!;
    await put(`coach.input.${me.id}`, () => build());
    await put(`coach.prompt.${me.id}`, () =>
      A.buildFindingsPrompt(build().candidates, build().richContext, build().spec),
    );
    await put(`mistakes.${me.id}`, () => deriveMistakes(mine));
    if (menus)
      await put(`menu.${me.id}`, () =>
        reportCandidates(source, me.id, getRawStreamsSync(source)),
      );
    await put(`moments.${me.id}`, () => deriveKeyMoments(mine));
    await put(`coach.deepen.${me.id}`, () =>
      input.buildDeepenPacks(
        mine,
        build().candidates.map((c) => ({
          eventIds: [c.id],
          severity: "high",
          category: "survival",
          title: c.type,
          explanation: "",
        })) as never,
        build().candidates,
        build().ownerName,
      ),
    );
    for (let s = 0; s < lastS; s += 20)
      await put(`coach.window.${me.id}.${s}`, () =>
        input.buildWindowAnalysisRequest(mine, s, s + 20),
      );
    const analysed = A.combatUpToRoundOver(toLegacySafe(mine));
    const name = me.name;
    await put(`compare.healer.${me.id}`, () =>
      A.computeHealerMetrics(analysed, name),
    );
    await put(`compare.dps.${me.id}`, () => A.computeDpsMetrics(analysed, name));
    await put(`compare.build.${me.id}`, () =>
      A.heroBuildGroupOf(analysed.units[me.id]!.info?.talents),
    );
  }
  const foes = Object.values(toLegacySafe(source).units).filter(
    (u) => u.info && !friends.some((f) => f.id === u.id),
  );
  await put("compare.enemies", () => [
    A.enemyCompSignature(foes.map((e) => A.specToString(e.spec))),
    A.enemyCompArchetype(foes),
  ]);
  if (rawText !== null) {
    // the page before the raw lines have come, and a store that has none
    const cold = await page(undefined, null);
    await put("cold.coach.input", () => input.buildAnalysisInput(cold, "m"));
    await put("cold.mistakes", () => deriveMistakes(cold));
    await put("cold.recaps", () => deriveDeathRecaps(cold));
  }

  const streams = getRawStreamsSync(source);
  // what the store keeps of the round for the coach across matches
  await put("facts", () =>
    buildRoundFacts("r", toLegacySafe(source), streams, source.playerId ?? null),
  );
  await put("span", () => [
    span.analysedSpan(source),
    span.analysedEndTime(source),
    decidingDeathOfLegacy(toLegacySafe(source)),
  ]);
  const ranged = {
    auraUptime: deriveAuraUptime,
    ccChains: deriveCCChainDash,
    kicks: deriveKickDash,
    summary: deriveSummary,
  };
  for (const [name, read] of Object.entries(ranged))
    for (const range of [null, mid])
      await put(`${name}${range ? ".range" : ""}`, () => read(source, range));
  for (const lang of ["zh", "en"] as const) {
    if (!["recaps", "mistakes", "video"].some((e) => wanted(`${e}.${lang}`)))
      continue;
    const recaps = deriveDeathRecaps(source, lang);
    const mistakes =
      (mistakesOf?.(lang) as ReturnType<typeof deriveMistakes> | undefined) ??
      deriveMistakes(source, null, lang);
    await put(`recaps.${lang}`, () => recaps);
    await put(`recaps.headline.${lang}`, () => headlineRecap(recaps, source, true));
    await put(`mistakes.${lang}`, () => mistakes);
    await put(`mistakes.range.${lang}`, () => deriveMistakes(source, mid, lang));
    await put(`dispels.${lang}`, () => deriveDispelDash(source, null, lang));
    await put(`dispels.range.${lang}`, () => deriveDispelDash(source, mid, lang));
    await put(`ccBreaks.${lang}`, () => deriveCcBreakDash(source, null, lang));
    await put(`stats.${lang}`, () => deriveStatsTable(source, null, lang));
    await put(`stats.range.${lang}`, () => deriveStatsTable(source, mid, lang));
    await put(`moments.${lang}`, () => deriveKeyMoments(source, undefined, lang));
    await put(`lanes.${lang}`, () => derivePressureLanes(source, lang));
    await put(`video.${lang}`, () =>
      deriveVideoMoments(source, [], lang, mistakes),
    );
    await put(`uncovered.${lang}`, () =>
      deriveUncoveredHighlights(
        source,
        lastS,
        timedAnchorsFromMistakes(mistakes),
        lang,
      ),
    );
    // …before a mistake beside one of them hides it
    if (menus)
      await put(`uncovered.all.${lang}`, () =>
        deriveUncoveredHighlights(source, lastS, [], lang),
      );
    await put(`events.${lang}`, () => deriveEventRows(source, lang));
  }
  await put("bursts", () => deriveBurstLedger(source));
  await put("vulnerable", () => deriveVulnBands(source));
  await put("castControl", () => deriveCastControl(source, streams));
  await put("dampening", () => deriveDampeningSeries(source));
  await put("arc", () => deriveMatchArc(source));
  await put("timeline", () => deriveTimeline(source));
  await put("finish", () => finishDeath(deriveTimeline(source).deaths, source));
  await put("replay.tracks", () => deriveReplay(source));
  await put("replay.bursts", () => deriveBurstAuras(source));
  await put("replay.controls", () => deriveCcSpans(source));
  await put("replay.focus", () => deriveFocusFire(source));
  await put("flow.damage", () => deriveFlowSeries(source, "damage" as never));
  for (const u of players) {
    await put(`casts.${u.id}`, () => deriveCasts(source, u.id));
    await put(`casts.gcd.${u.id}`, () => deriveGcdCasts(source, u.id));
    await put(`casts.major.${u.id}`, () =>
      deriveCasts(source, u.id)
        .filter((c) => isMajorCd(c.spellId, u.specId ?? undefined))
        .map((c) => c.spellId),
    );
    await put(`castBars.${u.id}`, () => deriveCastBars(source, u.id, streams));
    for (const mode of ["damage", "healing", "taken"] as const)
      await put(`breakdown.${mode}.${u.id}`, () =>
        deriveDetailBreakdown(source, u.id, mode),
      );
  }

  // the round inspector, second by second and either way of reading it
  await put("inspector.evidence", () => inspector.inspectEvidence(source));
  await put("inspector.timing", () => inspector.inspectTiming(source));
  await put("inspector.peers", () => inspector.inspectPeers(source));
  if (wanted("inspector.round")) try {
    const replay = await inspector.inspectRound(source);
    const rescue = await inspector.inspectRescue(source);
    await put("inspector.round", () => ({ ...replay, combat: null }));
    await put("inspector.rescue", () => rescue);
    for (const mode of ["live", "review"] as const)
      for (let s = 0; s <= replay.duration; s += stepS)
        await put(`inspector.${mode}.${String(s).padStart(3, "0")}`, () => {
          const { t, units } = replay.at(s, mode);
          return {
            t,
            units,
            // (a panel reads it from the live state)
            risk: mode === "live" ? replay.riskAt(s) : null,
            health: A.roundRiskHealth(units as never, s * 1000),
            bare: units.map((u) => A.withoutAbsorption(u)),
          };
        });
  } catch (e) {
    out["inspector.round"] = `[threw] ${(e as Error).message}`;
  }
  if (item) await put("actionReview", () => inspectActions(item as never));
  return out;
}

export interface SurfaceDifference {
  path: string;
  was: unknown;
  now: unknown;
}
/** Every field two surfaces disagree on, either way round. */
export function surfaceDifferences(
  was: unknown,
  now: unknown,
  path = "",
  into: SurfaceDifference[] = [],
): SurfaceDifference[] {
  if (Object.is(was, now)) return into;
  const nested = (v: unknown): v is object => v !== null && typeof v === "object";
  if (!nested(was) || !nested(now) || Array.isArray(was) !== Array.isArray(now)) {
    into.push({ path, was, now });
    return into;
  }
  const [a, b] = [was, now] as Array<Record<string, unknown>>;
  for (const k of new Set([...Object.keys(a!), ...Object.keys(b!)]))
    surfaceDifferences(a![k], b![k], path ? `${path} › ${k}` : k, into);
  return into;
}
