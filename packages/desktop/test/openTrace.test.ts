// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  keepLoadedRounds,
  withRound,
} from "../src/renderer/src/matchDocLoader";
import {
  beginOpen,
  cancelOpen,
  cancelUnarrived,
  currentOpen,
  endOpen,
  matchDocCommitted,
  openDocArrived,
  openIoArrived,
  openOnce,
  openPaintAt,
  openReportAt,
  openReportLeft,
  openReportRender,
  openReportShows,
  openRoundsArrived,
  openTimed,
  openTraceActive,
} from "../src/renderer/src/openTrace";

// T93 open trace, the shapes codex 85-tk-G-T93-1 #2–#4 named.

const observers: Array<{ disconnect: ReturnType<typeof vi.fn> }> = [];
const traces = (): Array<{
  id: string;
  at: Record<string, number>;
  dur: Record<string, number>;
}> =>
  (window as unknown as { __gladlogOpenTraces?: never[] })
    .__gladlogOpenTraces ?? [];

beforeEach(() => {
  observers.length = 0;
  vi.useFakeTimers({
    toFake: [
      "setTimeout",
      "clearTimeout",
      "performance",
      "Date",
      "requestAnimationFrame",
      "cancelAnimationFrame",
    ],
  });
  vi.stubGlobal(
    "PerformanceObserver",
    class {
      disconnect = vi.fn();
      observe = vi.fn();
      constructor() {
        observers.push(this);
      }
    },
  );
  (window as unknown as { __gladlogFixture: unknown }).__gladlogFixture = {
    debug: {},
  };
});
afterEach(() => {
  cancelOpen();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("open trace", () => {
  it("#2 一个被放弃的请求晚到,不往下一次打开的记录里写", () => {
    beginOpen("a#1", "round");
    const a = currentOpen();
    beginOpen("b", "match");
    const b = currentOpen();
    vi.advanceTimersByTime(20);
    // A's answer arrives first, against B's trace
    openIoArrived(a);
    openTimed("parse", () => undefined, false, a);
    openDocArrived(a);
    vi.advanceTimersByTime(120);
    // B's own answer
    openTimed("parse", () => vi.advanceTimersByTime(5), false, b);
    openDocArrived(b);
    endOpen();
    vi.advanceTimersByTime(1000);
    const rec = traces().at(-1)!;
    expect(rec.id).toBe("b");
    expect(rec.at["docArrived"]).toBeGreaterThanOrEqual(140);
    expect(rec.dur["parse"]).toBeGreaterThanOrEqual(5);
  });

  it("#3 没有文档的打开被取消:观察器断开,不留记录", () => {
    const before = traces().length;
    beginOpen("missing", "match");
    const t = currentOpen();
    expect(observers).toHaveLength(1);
    // a stale token cancels nothing
    cancelOpen({});
    expect(openTraceActive()).toBe(true);
    cancelOpen(t);
    expect(openTraceActive()).toBe(false);
    expect(observers[0]!.disconnect).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1000);
    expect(traces().length).toBe(before);
  });

  it("#4 没有 requestAnimationFrame 的环境里照常记一笔,不抛错", () => {
    vi.stubGlobal("requestAnimationFrame", undefined);
    beginOpen("c", "match");
    expect(() => openPaintAt("loadingPainted")).not.toThrow();
    openDocArrived(currentOpen());
    expect(() => endOpen()).not.toThrow();
    vi.advanceTimersByTime(1000);
    const rec = traces().at(-1)!;
    expect(rec.id).toBe("c");
    expect(rec.at["loadingPainted"]).toBeDefined();
    expect(rec.at["settledPainted"]).toBeDefined();
  });

  // codex 85-tk-G-T93-1b
  const R1 = { round: 1 };
  const R2 = { round: 2 };

  it("1b #2 别的回合的报告阶段不写进这次打开的记录;它自己的才写", () => {
    beginOpen("m#2", "round");
    openDocArrived(currentOpen(), R2);
    // round 1, already loaded, is what the report draws
    openReportRender(R1);
    openTimed("derive:x", () => vi.advanceTimersByTime(7));
    openReportAt("fill4Committed", R1);
    endOpen("settled", R1);
    // then round 2 itself
    openReportRender(R2);
    openTimed("derive:x", () => vi.advanceTimersByTime(3));
    openReportAt("fill4Committed", R2);
    endOpen("settled", R2);
    vi.advanceTimersByTime(1000);
    const rec = traces().at(-1)!;
    expect(rec.id).toBe("m#2");
    expect(rec.dur["derive:x"]).toBe(3);
    expect(rec.at["reportRenderStart"]).toBeGreaterThanOrEqual(7);
  });

  it("1b #2 到货时没有报告画它(停在别的回合 / 别的页面):记录作废,观察器断开", () => {
    const before = traces().length;
    beginOpen("m#2", "round");
    openDocArrived(currentOpen(), R2);
    openReportRender(R1);
    openReportAt("fill4Committed", R1);
    vi.advanceTimersByTime(1000);
    expect(openTraceActive()).toBe(false);
    expect(observers.at(-1)!.disconnect).toHaveBeenCalledTimes(1);
    expect(traces().length).toBe(before);
  });

  it("1b #2 离开正在打开的回合就作废;同一份报告卸载又挂回(StrictMode)不算离开", () => {
    beginOpen("m", "match");
    openDocArrived(currentOpen());
    // a match open is of the first source a report renders
    openReportRender(R1);
    openReportShows(R1);
    openReportLeft(R1);
    openReportShows(R1);
    vi.advanceTimersByTime(1);
    expect(openTraceActive()).toBe(true);
    openReportLeft(R1);
    vi.advanceTimersByTime(1);
    expect(openTraceActive()).toBe(false);
    expect(observers.at(-1)!.disconnect).toHaveBeenCalledTimes(1);
  });

  it("1b #1 同一回合的请求只发一次;回答记在最后一次点击的那次打开上", async () => {
    const inFlight = new Map<
      string,
      { trace: ReturnType<typeof currentOpen> }
    >();
    let resolve!: (v: object) => void;
    const request = vi.fn(() => new Promise<object>((r) => (resolve = r)));
    const answers: Array<[unknown, boolean, boolean]> = [];
    const answer = (
      v: object | undefined,
      t: ReturnType<typeof currentOpen>,
      failed: boolean,
    ) => {
      answers.push([v, t === currentOpen(), failed]);
      if (v) openDocArrived(t, v);
    };
    openOnce(inFlight, "m#2", "round", request, answer);
    const first = currentOpen();
    // still the open in flight: a second click changes nothing
    openOnce(inFlight, "m#2", "round", request, answer);
    expect(currentOpen()).toBe(first);
    // round 1 is asked for meanwhile, then round 2 again
    beginOpen("m#1", "round");
    vi.advanceTimersByTime(50);
    openOnce(inFlight, "m#2", "round", request, answer);
    expect(request).toHaveBeenCalledTimes(1);
    expect(currentOpen()).not.toBe(first);
    vi.advanceTimersByTime(30);
    resolve(R2);
    await vi.advanceTimersByTimeAsync(0);
    expect(answers).toEqual([[R2, true, false]]);
    expect(inFlight.size).toBe(0);
    openReportRender(R2);
    endOpen("settled", R2);
    vi.advanceTimersByTime(1000);
    const rec = traces().at(-1)!;
    expect(rec.id).toBe("m#2");
    // from the last click on round 2, not the first
    expect(rec.at["docArrived"]).toBe(30);
  });

  it("1b #3 抛错的请求也收尾:回答带 failed,由调用方取消", async () => {
    const inFlight = new Map<
      string,
      { trace: ReturnType<typeof currentOpen> }
    >();
    openOnce(
      inFlight,
      "m#3",
      "round",
      () => Promise.reject(new Error("io")),
      (_v, t, failed) => {
        expect(failed).toBe(true);
        cancelOpen(t);
      },
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(openTraceActive()).toBe(false);
    expect(inFlight.size).toBe(0);
    expect(observers.at(-1)!.disconnect).toHaveBeenCalledTimes(1);
  });

  it("1c #3 复用的请求,它自己的步骤也记到最后一次点击的那次打开上", async () => {
    const inFlight = new Map<
      string,
      { trace: ReturnType<typeof currentOpen> }
    >();
    let finish!: () => void;
    openOnce(
      inFlight,
      "m#2",
      "round",
      (traceOf) =>
        new Promise<object>((r) => {
          finish = () => {
            // the loader's parse, timed when it ends
            openTimed("parse", () => vi.advanceTimersByTime(7), false, traceOf);
            r(R2);
          };
        }),
      (v, t) => openDocArrived(t, v),
    );
    beginOpen("m#1", "round");
    openOnce(inFlight, "m#2", "round", vi.fn(), vi.fn());
    finish();
    await vi.advanceTimersByTimeAsync(0);
    openReportRender(R2);
    endOpen("settled", R2);
    vi.advanceTimersByTime(1000);
    const rec = traces().at(-1)!;
    expect(rec.id).toBe("m#2");
    expect(rec.dur["parse"]).toBe(7);
  });

  it("1c #4 给定来源的计时只进那个来源的打开,不看当前在渲染谁", () => {
    beginOpen("m#2", "round");
    openDocArrived(currentOpen(), R2);
    openReportRender(R2);
    // round 1's conversion, asked for after round 2 rendered
    openTimed(
      "toLegacy",
      () => vi.advanceTimersByTime(13),
      true,
      undefined,
      R1,
    );
    openTimed("toLegacy", () => vi.advanceTimersByTime(3), true, undefined, R2);
    endOpen("settled", R2);
    vi.advanceTimersByTime(1000);
    expect(traces().at(-1)!.dur["toLegacy"]).toBe(3);
  });

  it("1c #2 整档回退不换掉已经载入的回合对象", () => {
    const r0 = { id: "r0" };
    const r2 = { id: "r2" };
    const prev = { kind: "shuffle", data: { rounds: [r0, null, r2] } };
    const full = {
      kind: "shuffle",
      data: { rounds: [{ id: "r0" }, { id: "r1" }, { id: "r2" }] },
    };
    const next = keepLoadedRounds(prev, full);
    expect(next.data.rounds[0]).toBe(r0);
    expect(next.data.rounds[2]).toBe(r2);
    expect(next.data.rounds[1]).toBe(full.data.rounds[1]);
    // nothing to keep: the whole doc as it is
    expect(keepLoadedRounds(null, full)).toBe(full);
    expect(keepLoadedRounds(prev, { kind: "match", data: {} })).toEqual({
      kind: "match",
      data: {},
    });
  });

  it("1d 两个整档回退交叠:打开的记录跟着文档实际留下的回合对象走", () => {
    // rounds 2 and 3 clicked, both fall back to the whole doc; the trace in
    // flight is round 3's
    beginOpen("m#2", "round");
    const t2 = currentOpen();
    beginOpen("m#3", "round");
    const t3 = currentOpen();
    const r0 = { id: "r0" };
    let doc: { data: { rounds: Array<object | null> } } = {
      data: { rounds: [r0, null, null, null] },
    };
    const whole = () => ({
      data: {
        rounds: [{ id: "r0" }, { id: "r1" }, { id: "r2" }, { id: "r3" }],
      },
    });
    // round 2's fallback answers first and brings round 3 too
    doc = keepLoadedRounds(doc, whole());
    const kept = doc.data.rounds[3]!;
    openRoundsArrived("m", doc.data.rounds, t2);
    cancelUnarrived(t2);
    expect(openTraceActive()).toBe(true);
    openReportRender(kept);
    // round 3's own fallback: new objects, the doc keeps the first ones
    doc = keepLoadedRounds(doc, whole());
    expect(doc.data.rounds[3]).toBe(kept);
    openRoundsArrived("m", doc.data.rounds, t3);
    cancelUnarrived(t3);
    endOpen("settled", kept);
    vi.advanceTimersByTime(1000);
    const rec = traces().at(-1)!;
    expect(rec.id).toBe("m#3");
    expect(rec.at["reportRenderStart"]).toBeDefined();
    // brought by another request: its I/O timings are not this open's
    expect((rec as { io?: unknown }).io).toBeNull();
  });

  it("1d 自己的请求回来了、回合却没到:作废;别的对局的回合不算到货", () => {
    beginOpen("m#2", "round");
    const t = currentOpen();
    openRoundsArrived("other", [null, null, { id: "x" }], t);
    openRoundsArrived("m", [{ id: "r0" }, null, null], t);
    expect(openTraceActive()).toBe(true);
    cancelUnarrived(t);
    expect(openTraceActive()).toBe(false);
    expect(observers.at(-1)!.disconnect).toHaveBeenCalledTimes(1);
  });

  it("1d 载入单个回合:已经在的回合不换", () => {
    const r1 = { id: "r1" };
    const prev = { data: { rounds: [null, r1] } };
    const round = { id: "r0" };
    expect(withRound(prev, 0, round).data.rounds).toEqual([round, r1]);
    expect(withRound(prev, 1, { id: "again" })).toBe(prev);
    expect(withRound(null, 0, round)).toBeNull();
  });
});

it("慢对局在多帧后才开始渲染，仍然只记录自己一次完成", () => {
  const source = {};
  beginOpen("slow", "match");
  openDocArrived(currentOpen());
  vi.advanceTimersByTime(2000);
  expect(openTraceActive()).toBe(true);
  openReportRender(source);
  matchDocCommitted(currentOpen());
  endOpen("settled", source);
  vi.advanceTimersByTime(1000);
  expect(traces().at(-1)?.id).toBe("slow");
});

it("空文档提交才作废，不让同 ID 的迟到提交取消新请求", () => {
  beginOpen("same", "match");
  const first = currentOpen();
  openDocArrived(first);
  beginOpen("same", "match");
  const second = currentOpen();
  openDocArrived(second);
  matchDocCommitted(first);
  expect(currentOpen()).toBe(second);
  matchDocCommitted(second);
  expect(openTraceActive()).toBe(false);
  expect(observers.at(-1)!.disconnect).toHaveBeenCalledTimes(1);
});
