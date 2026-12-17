import * as analysis from "@gladlog/analysis";
import { CombatUnitReaction } from "@gladlog/parser-compat";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  buildAnalysisInputWith,
  buildWindowAnalysisRequest,
  resolveOwner,
} from "../src/renderer/src/report/derive/analysisInput";
import { noteLoadedSource, resetIdMemoForTest } from "../src/renderer/src/report/derive/idMemo";
import { toLegacySafe } from "../src/renderer/src/report/derive/legacySource";
import { deriveMistakesUncached } from "../src/renderer/src/report/derive/mistakes";
import { createDeriveWorkerCore } from "../src/renderer/src/report/derive/offThread/deriveWorkerCore";
import * as rawCache from "../src/renderer/src/report/derive/rawStreamsCache";
import { reportCandidates } from "../src/renderer/src/report/derive/reportCandidates";
import { resetSourceMemoForTest } from "../src/renderer/src/report/derive/sourceMemo";
import { deriveUncoveredHighlights } from "../src/renderer/src/report/derive/uncoveredHighlights";
import { loadRealMatchFixture } from "./fixtures/loadFixture";

beforeAll(async () => {
  await analysis.ensureAnalysisData();
});

beforeEach(() => {
  vi.restoreAllMocks();
  resetSourceMemoForTest(true);
  resetIdMemoForTest();
});

const raw = (): analysis.RawStreams => ({
  available: true,
  manaSamples: [],
  castFailed: [],
});

describe("report candidate reuse", () => {
  it("preserves candidates from the previous per-build defense reader across friendly perspectives", () => {
    const fixture = loadRealMatchFixture();
    const allies = Object.values(toLegacySafe(fixture).units)
      .filter((unit) => unit.info && unit.reaction === CombatUnitReaction.Friendly);
    let count = 0;
    for (const ally of allies) {
      const source = { ...fixture, playerId: ally.id };
      const expected = analysis.extractCandidateFindings(
        toLegacySafe(source), ally.id, undefined, new analysis.DefensiveState(),
      );
      expect(buildAnalysisInputWith(source, source.id, undefined)?.candidates).toEqual(expected);
      count += expected.length;
    }
    expect(count).toBeGreaterThan(0);
  });

  it("the prompt, manual focus, uncovered sweep and recorder's mistakes share the same extraction", () => {
    const source = loadRealMatchFixture();
    const legacy = toLegacySafe(source);
    const owner = resolveOwner(legacy)!;
    const expected = analysis.extractCandidateFindings(legacy, owner.id);
    const runs = vi.spyOn(analysis, "extractCandidateFindings");

    const prompt = buildAnalysisInputWith(source, source.id, undefined);
    expect(prompt?.candidates).toEqual(expected);
    buildWindowAnalysisRequest(source, 0, 90);
    deriveUncoveredHighlights(source, 90, []);
    deriveMistakesUncached(source, undefined, "zh", null);
    buildAnalysisInputWith(source, "another-request-id", undefined);

    const friendIds = Object.values(legacy.units)
      .filter((u) => u.info && u.reaction === CombatUnitReaction.Friendly)
      .map((u) => u.id)
      .sort();
    expect(runs.mock.calls.map(([, id]) => id).sort()).toEqual(friendIds);
  });

  it("the raw identity and parsed round guard reuse even for the same match id", () => {
    const source = loadRealMatchFixture();
    const runs = vi.spyOn(analysis, "extractCandidateFindings");
    const first = raw();
    const second = raw();
    const absent = { ...raw(), available: false };
    const copy = structuredClone(source);

    buildAnalysisInputWith(source, source.id, undefined);
    buildAnalysisInputWith(source, source.id, absent);
    buildAnalysisInputWith(source, source.id, first);
    buildAnalysisInputWith(source, source.id, first);
    buildAnalysisInputWith(source, source.id, second);
    buildAnalysisInputWith(copy, source.id, second);

    expect(runs.mock.calls.map(([, , streams]) => streams)).toEqual([
      undefined,
      first,
      second,
      second,
    ]);
    expect(runs.mock.calls[2]?.[0]).not.toBe(runs.mock.calls[3]?.[0]);
  });

  it("an uncovered sweep repeats when the same round gains raw evidence", () => {
    const source = loadRealMatchFixture();
    const streams = raw();
    const current = vi.spyOn(rawCache, "getRawStreamsSync").mockReturnValue(undefined);
    const runs = vi.spyOn(analysis, "extractCandidateFindings");
    deriveUncoveredHighlights(source, 90, []);
    current.mockReturnValue(streams);
    deriveUncoveredHighlights(source, 90, []);
    deriveUncoveredHighlights(source, 90, []);
    expect(runs.mock.calls.map(([, , evidence]) => evidence)).toEqual([
      undefined,
      streams,
    ]);
  });

  it("worker clones share an evidence version and a newer version invalidates it", async () => {
    const source = loadRealMatchFixture();
    const owner = resolveOwner(toLegacySafe(source))!;
    const core = createDeriveWorkerCore();
    const runs = vi.spyOn(analysis, "extractCandidateFindings");
    await core.handle({
      op: "load",
      token: 1,
      kind: "round",
      bytes: new TextEncoder().encode(JSON.stringify(source)),
    });
    const request = {
      op: "input" as const,
      id: 1,
      token: 1,
      path: [],
      matchId: source.id,
      rawVersion: 1,
    };
    // The slower request arrives with the payload. The faster request
    // overtakes it and must obtain the same raw revision without another copy.
    const input = core.handle({ ...request, rawStreams: raw() });
    const mistakes = core.handle({
      op: "mistakes",
      id: 2,
      token: 1,
      path: [],
      rawVersion: 1,
    });
    expect(await mistakes).toMatchObject({ ok: true });
    expect(await input).toMatchObject({ ok: true, candidateOwnerId: owner.id });
    expect(runs.mock.calls.filter(([, id]) => id === owner.id)).toHaveLength(1);

    expect(await core.handle({ ...request, id: 3, rawVersion: 2 })).toEqual({
      id: 3,
      ok: false,
      error: "missing raw revision",
    });
    const newRaw = raw();
    expect(await core.handle({
      ...request, id: 4, rawVersion: 2, rawStreams: newRaw,
    })).toMatchObject({ ok: true });
    expect(runs.mock.calls.filter(([, id]) => id === owner.id)).toHaveLength(2);
    expect(runs.mock.calls.at(-1)?.[2]).toBe(newRaw);

    const earlierInput = core.handle({ ...request, id: 5, rawVersion: 2 });
    const latestRaw = raw();
    const latestMistakes = core.handle({
      op: "mistakes",
      id: 6,
      token: 1,
      path: [],
      rawVersion: 3,
      rawStreams: latestRaw,
    });
    expect(await latestMistakes).toMatchObject({ ok: true });
    expect(await earlierInput).toMatchObject({ ok: true });
    const ownerReads = runs.mock.calls.filter(([, id]) => id === owner.id);
    expect(ownerReads.at(-2)?.[2]).toBe(latestRaw);
    expect(ownerReads.at(-1)?.[2]).toBe(newRaw);
  });
});

it("无原始证据与已加载的候选分槽保留，只有录制者可跨对象复用", () => {
  const source = loadRealMatchFixture();
  const owner = resolveOwner(toLegacySafe(source))!.id;
  expect(source.playerId).toBe(owner);
  const reopened = structuredClone(source);
  for (const item of [source, reopened]) noteLoadedSource(item, source.id, "match", 42, "same");
  const ally = Object.values(toLegacySafe(source).units)
    .find(u => u.info && u.reaction === CombatUnitReaction.Friendly && u.id !== owner)!.id;
  const evidence = raw();
  const runs = vi.spyOn(analysis, "extractCandidateFindings");
  const cold = reportCandidates(source, owner, undefined);
  const hot = reportCandidates(source, owner, evidence);
  expect(reportCandidates(source, owner, undefined)).toBe(cold);
  expect(reportCandidates(reopened, owner, evidence)).toBe(hot);
  expect(runs).toHaveBeenCalledTimes(2);
  const other = reportCandidates(source, ally, evidence);
  expect(reportCandidates(source, ally, evidence)).toBe(other);
  reportCandidates(reopened, ally, evidence);
  expect(runs).toHaveBeenCalledTimes(4);
});
