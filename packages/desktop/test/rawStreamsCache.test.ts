// @vitest-environment jsdom
/**
 * rawStreamsCache.ts (BACKLOG #26 Task 2 review, Important finding): the
 * module's own doc comment spends ~40 lines justifying its write-confinement
 * design (only ensureRawStreams writes; readers never
 * trigger a fetch, to avoid a reader guessing the wrong storageId and
 * poisoning the cache before the correct write lands) — this file pins that
 * behavior with tests, not just prose.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/renderer/src/bridge");

import { bridge } from "../src/renderer/src/bridge";
import {
  ensureRawStreams,
  getRawStreamsSync,
  subscribeRoundStreams,
} from "../src/renderer/src/report/derive/rawStreamsCache";
import type { ReportSource } from "../src/renderer/src/report/derive/types";

/** Minimal valid ReportSource — same shape legacySource.test.ts's fixture
 * uses (toLegacySafe only needs units/startTime, not a full real match). */
function source(id: string, startTime = 0): ReportSource {
  return {
    id,
    units: {},
    events: [],
    winningTeamId: 0,
    playerId: "p1",
    arenaId: "arena1",
    startTime,
    endTime: startTime + 100,
    duration: 100,
    bracket: "3v3",
  } as unknown as ReportSource;
}

const AVAILABLE = {
  available: true,
  manaSamples: [],
  castFailed: [
    { tSeconds: 1, unitGuid: "p1", spellId: 1, spellName: "x", reason: "y" },
  ],
};

beforeEach(() => {
  vi.mocked(bridge).mockReset();
});

describe("rawStreamsCache: getRawStreamsSync 冷读不触发 fetch", () => {
  it("从未 prefetch 过的 matchId → undefined,且 bridge().matches.getRawStreams 从未被调用", () => {
    const getRawStreams = vi.fn();
    vi.mocked(bridge).mockReturnValue({
      matches: { getRawStreams },
    } as unknown as ReturnType<typeof bridge>);
    expect(getRawStreamsSync(source("never-fetched-id", 1000))).toBeUndefined();
    expect(getRawStreams).not.toHaveBeenCalled();
  });
});

describe("rawStreamsCache: 写一次(per source.id),第二次 prefetch 不重复 fetch", () => {
  it("同一 source.id 连续两次 ensureRawStreams → 底层 getRawStreams 只调用一次", async () => {
    const getRawStreams = vi.fn().mockResolvedValue(AVAILABLE);
    vi.mocked(bridge).mockReturnValue({
      matches: { getRawStreams },
    } as unknown as ReturnType<typeof bridge>);
    const s = source("m-once", 1000);
    await Promise.all([
      ensureRawStreams(s, "storage-once"),
      ensureRawStreams(s, "storage-once"),
    ]);
    expect(getRawStreams).toHaveBeenCalledTimes(1);
    expect(getRawStreamsSync(s)).toEqual(AVAILABLE);
  });
});

describe("rawStreamsCache: 第二写入者不能污染缓存(race-avoidance 契约)", () => {
  it("正确 storageId 的 prefetch 先起飞后,同一 source.id 上另一个(错误 storageId 的)调用必须复用同一次 fetch 的结果,不得触发第二次 IPC 调用", async () => {
    const getRawStreams = vi.fn().mockResolvedValue(AVAILABLE);
    vi.mocked(bridge).mockReturnValue({
      matches: { getRawStreams },
    } as unknown as ReturnType<typeof bridge>);
    const s = source("m-race", 2000);
    // First writer: correct storageId (in flight, not yet resolved when the
    // second writer arrives — fetchRawStreams's `inFlight` map is what
    // guards this).
    const p1 = ensureRawStreams(s, "correct-storage-id");
    // Second writer: a WRONG storageId for the same source.id — this must
    // short-circuit to the same in-flight promise, never issue its own IPC
    // call with the wrong id (that call would 404 against a nonexistent
    // directory and, per the module's doc comment, could otherwise poison
    // the cache with a false available:false that the correct result would
    // never overwrite).
    const p2 = ensureRawStreams(s, "WRONG-storage-id");
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toEqual(AVAILABLE);
    expect(r2).toEqual(AVAILABLE); // not UNAVAILABLE — proves it rode the first fetch
    expect(getRawStreams).toHaveBeenCalledTimes(1);
    expect(getRawStreams).toHaveBeenCalledWith("correct-storage-id", 2000, 0.1);
  });

  it("已落地(非 in-flight)后,再次以任意 storageId 调用 → 直接命中缓存,零新 IPC 调用", async () => {
    const getRawStreams = vi.fn().mockResolvedValue(AVAILABLE);
    vi.mocked(bridge).mockReturnValue({
      matches: { getRawStreams },
    } as unknown as ReturnType<typeof bridge>);
    const s = source("m-settled", 3000);
    await ensureRawStreams(s, "correct-storage-id");
    expect(getRawStreams).toHaveBeenCalledTimes(1);
    const again = await ensureRawStreams(s, "some-other-id-entirely");
    expect(again).toEqual(AVAILABLE);
    expect(getRawStreams).toHaveBeenCalledTimes(1); // still 1 — cache hit, no re-fetch
  });
});

describe("rawStreamsCache: 优雅降级(绝不 throw)", () => {
  it("bridge() 无 matches.getRawStreams(fixture/无预加载桥)→ available:false,不抛", async () => {
    vi.mocked(bridge).mockReturnValue({ matches: {} } as unknown as ReturnType<
      typeof bridge
    >);
    const s = source("m-nobridge", 0);
    const r = await ensureRawStreams(s, "m-nobridge");
    expect(r).toEqual({ available: false, manaSamples: [], castFailed: [] });
  });

  it("底层 getRawStreams reject → available:false,不抛出到调用方", async () => {
    const getRawStreams = vi.fn().mockRejectedValue(new Error("ipc boom"));
    vi.mocked(bridge).mockReturnValue({
      matches: { getRawStreams },
    } as unknown as ReturnType<typeof bridge>);
    const s = source("m-reject", 0);
    await expect(ensureRawStreams(s, "m-reject")).resolves.toEqual({
      available: false,
      manaSamples: [],
      castFailed: [],
    });
  });

  it("bridge() 本身抛出(无 preload 上下文)→ available:false,不抛", async () => {
    vi.mocked(bridge).mockImplementation(() => {
      throw new Error("no window.gladlog");
    });
    const s = source("m-nowindow", 0);
    await expect(ensureRawStreams(s, "m-nowindow")).resolves.toEqual({
      available: false,
      manaSamples: [],
      castFailed: [],
    });
  });
});

describe("rawStreamsCache: baseMs 取该 source 自己的 startTime", () => {
  it("getRawStreams 被以 [storageId, source.startTime, roundDurationS] 调用(每轮各自的时间基/时长,不是别的轮的)", async () => {
    const getRawStreams = vi.fn().mockResolvedValue(AVAILABLE);
    vi.mocked(bridge).mockReturnValue({
      matches: { getRawStreams },
    } as unknown as ReturnType<typeof bridge>);
    const roundA = source("round-a", 111);
    const roundB = source("round-b", 222);
    await ensureRawStreams(roundA, "lobby-id");
    await ensureRawStreams(roundB, "lobby-id"); // same lobby storageId, different round
    // roundDurationS = (endTime-startTime)/1000 = 100/1000 = 0.1 for both —
    // `source()`'s fixture sets `endTime: startTime + 100` regardless of
    // startTime, so this is each round's OWN span, not a shared/leaked one.
    expect(getRawStreams.mock.calls).toEqual([
      ["lobby-id", 111, 0.1],
      ["lobby-id", 222, 0.1],
    ]);
  });
});

describe("rawStreamsCache: roundDurationS 派生(BACKLOG #32 —— 轮边界钳制的时长来源)", () => {
  it("legacy.endTime 缺失/非有限数 → roundDurationS 传 undefined(退化为不设边界,不是伪造 0/负时长)", async () => {
    const getRawStreams = vi.fn().mockResolvedValue(AVAILABLE);
    vi.mocked(bridge).mockReturnValue({
      matches: { getRawStreams },
    } as unknown as ReturnType<typeof bridge>);
    const bad = {
      id: "m-no-end",
      units: {},
      events: [],
      winningTeamId: 0,
      playerId: "p1",
      arenaId: "arena1",
      startTime: 500,
      endTime: undefined,
      duration: 100,
      bracket: "3v3",
    } as unknown as ReportSource;
    await ensureRawStreams(bad, "m-no-end");
    expect(getRawStreams).toHaveBeenCalledWith("m-no-end", 500, undefined);
  });
});

it("late raw results stay with the exact revision, not another open of the same id", async () => {
  const { noteLoadedSource } =
    await import("../src/renderer/src/report/derive/idMemo");
  const a = source("late", 2000);
  const b = source("late", 2000);
  noteLoadedSource(a, "m", "data", 55, "one");
  noteLoadedSource(b, "m", "data", 55, "two");
  let finish!: (r: typeof AVAILABLE) => void;
  const stale = new Promise<typeof AVAILABLE>((done) => {
    finish = done;
  });
  const getRawStreams = vi
    .fn()
    .mockReturnValueOnce(stale)
    .mockResolvedValueOnce(AVAILABLE);
  vi.mocked(bridge).mockReturnValue({
    matches: { getRawStreams },
  } as unknown as ReturnType<typeof bridge>);
  const old = ensureRawStreams(a);
  await ensureRawStreams(b);
  finish({ ...AVAILABLE, available: false });
  await old;
  expect(getRawStreamsSync(a)?.available).toBe(false);
  expect(getRawStreamsSync(b)).toBe(AVAILABLE);
});

it("an unavailable raw read is retried on reopen, a successful read is reused", async () => {
  const { noteLoadedSource } =
    await import("../src/renderer/src/report/derive/idMemo");
  const reopen = () => {
    const s = source("retry-on-reopen", 2000);
    noteLoadedSource(s, "m", "data", 55, "same");
    return s;
  };
  const getRawStreams = vi
    .fn()
    .mockResolvedValueOnce({
      available: false,
      manaSamples: [],
      castFailed: [],
    })
    .mockResolvedValueOnce(AVAILABLE);
  vi.mocked(bridge).mockReturnValue({
    matches: { getRawStreams },
  } as unknown as ReturnType<typeof bridge>);
  const a = reopen();
  const joined = reopen();
  const first = ensureRawStreams(a);
  expect(ensureRawStreams(joined)).toBe(first);
  expect((await first).available).toBe(false);
  expect((await ensureRawStreams(a)).available).toBe(false);
  expect(getRawStreams).toHaveBeenCalledTimes(1);
  const b = reopen();
  expect((await ensureRawStreams(b)).available).toBe(true);
  expect(await ensureRawStreams(reopen())).toBe(AVAILABLE);
  expect(getRawStreamsSync(a)?.available).toBe(false);
  expect(getRawStreamsSync(joined)?.available).toBe(false);
  expect(getRawStreams).toHaveBeenCalledTimes(2);
});

it("bounds reusable streams after 128 opens while keeping live readers and recent hits", async () => {
  const getRawStreams = vi.fn().mockResolvedValue(AVAILABLE);
  vi.mocked(bridge).mockReturnValue({
    matches: { getRawStreams },
  } as unknown as ReturnType<typeof bridge>);
  const live = source("many-0");
  await ensureRawStreams(live);
  const joined = source("many-0");
  expect(getRawStreamsSync(joined)).toBe(AVAILABLE);
  for (let i = 1; i < 128; i++) await ensureRawStreams(source("many-" + i));
  const warm = Array.from({ length: 128 }, (_, i) =>
    getRawStreamsSync(source("many-" + i)),
  ).filter(Boolean);
  expect(warm).toHaveLength(8);
  expect(getRawStreamsSync(live)).toBe(AVAILABLE);
  expect(getRawStreamsSync(joined)).toBe(AVAILABLE);
  expect(await ensureRawStreams(source("many-120"))).toBe(AVAILABLE);
  await ensureRawStreams(source("many-new"));
  expect(getRawStreamsSync(source("many-120"))).toBe(AVAILABLE);
  expect(getRawStreamsSync(source("many-121"))).toBeUndefined();
  expect(getRawStreams).toHaveBeenCalledTimes(129);
});

it("protects a subscribed snapshot across object copies during a batch, then releases it", async () => {
  const getRawStreams = vi.fn().mockResolvedValue(AVAILABLE);
  vi.mocked(bridge).mockReturnValue({
    matches: { getRawStreams },
  } as unknown as ReturnType<typeof bridge>);
  const { noteLoadedSource } =
    await import("../src/renderer/src/report/derive/idMemo");
  const copy = (revision = "current") => {
    const s = source("active");
    noteLoadedSource(s, "lobby", "round:2", 42, revision);
    return s;
  };
  const writer = copy();
  const stop = subscribeRoundStreams(copy(), vi.fn());
  await ensureRawStreams(writer, "lobby");
  const stopSecond = subscribeRoundStreams(copy(), vi.fn());
  stop();
  for (let i = 0; i < 16; i++) await ensureRawStreams(source("batch-" + i));
  expect(getRawStreamsSync(copy("stale"))).toBeUndefined();
  expect(getRawStreamsSync(copy())).toBe(AVAILABLE);
  expect(await ensureRawStreams(copy(), "lobby")).toBe(AVAILABLE);
  expect(getRawStreams).toHaveBeenCalledTimes(17);
  stopSecond();
  for (let i = 0; i < 16; i++) await ensureRawStreams(source("later-" + i));
  expect(getRawStreamsSync(copy())).toBeUndefined();
  expect(getRawStreamsSync(writer)).toBe(AVAILABLE);
});
