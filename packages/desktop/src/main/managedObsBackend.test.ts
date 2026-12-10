import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MANAGED_OBS_PREF_DEFAULTS } from "../shared/managedObsPrefs";
import type { CaptureBackend } from "./captureBackend";
import {
  assembleManagedRecording,
  createManagedAssemblyState,
  stopRecorderForQuit,
} from "./managedAssembly";
import { createManagedObsBackend } from "./managedObsBackend";
import type { ManagedObsWs } from "./managedObsClient";
import type { ObsClientLike } from "./obsClient";
import { MANAGED_CANVAS } from "./obsConfigWriter";
import { createQuitLifecycleHandler } from "./quitLifecycle";
import { createRecorderService } from "./recorder";
import { RecordingsStore } from "./recordingsStore";

/** POISON marker: task-4 brief rule 1 — StopRecord.outputPath keeps
 * returning the FIRST chunk after any split and must NEVER be read by the
 * backend. Modeled as a throwing getter so any access — not just a wrong
 * value slipping through — fails the test immediately ("读了就炸"). */
function poisonOutputPath(): { readonly outputPath: string } {
  return {
    get outputPath(): string {
      throw new Error(
        "POISON: StopRecord.outputPath 被读取了(规则1:分片后它只返回第一个分片,绝不可信)",
      );
    },
  };
}

/** Minimal writable 24bpp BMP encoder — just enough for captureProbe's
 * decoder to round-trip a fixed luminance. Real OBS writes the file at
 * imageFilePath as a side effect of SaveSourceScreenshot resolving; this
 * fake does the same so captureProbe's disk-read path is exercised for
 * real, not mocked away. */
function writeSolidBmp(
  path: string,
  width: number,
  height: number,
  gray: number,
): void {
  const rowSize = Math.ceil((width * 3) / 4) * 4;
  const pixelBytes = rowSize * height;
  const fileSize = 54 + pixelBytes;
  const buf = Buffer.alloc(fileSize);
  buf.write("BM", 0);
  buf.writeUInt32LE(fileSize, 2);
  buf.writeUInt32LE(0, 6);
  buf.writeUInt32LE(54, 10);
  buf.writeUInt32LE(40, 14);
  buf.writeInt32LE(width, 18);
  buf.writeInt32LE(height, 22);
  buf.writeUInt16LE(1, 26);
  buf.writeUInt16LE(24, 28);
  buf.writeUInt32LE(0, 30);
  buf.writeUInt32LE(pixelBytes, 34);
  for (let y = 0; y < height; y++) {
    const rowStart = 54 + y * rowSize;
    for (let x = 0; x < width; x++) {
      const off = rowStart + x * 3;
      buf[off] = gray; // B
      buf[off + 1] = gray; // G
      buf[off + 2] = gray; // R
    }
    // Remaining bytes in the row (padding to a 4-byte boundary) are already
    // zero from Buffer.alloc — nothing further to write.
  }
  writeFileSync(path, buf);
}

/** Records call/on ordering globally so tests can assert "listeners attached
 * before StartRecord" (task-4 brief rule 1). */
class FakeManagedObsWs implements ManagedObsWs {
  connectCalls: Array<{ url: string; password: string }> = [];
  callLog: Array<{ req: string; data?: Record<string, unknown> }> = [];
  onLog: string[] = [];
  callOrder: string[] = [];
  disconnectCalls = 0;
  listeners = new Map<string, Array<(d: Record<string, unknown>) => void>>();

  /** Test hook: what call() should do for a given request. Defaults below;
   * individual tests override entries to simulate failures/timeouts/side
   * effects (e.g. emitting an event synchronously, matching how close in
   * time obs-websocket's request-response and event delivery really are). */
  handlers: Record<
    string,
    (data?: Record<string, unknown>) => Promise<Record<string, unknown>>
  > = {
    StartRecord: async () => ({}),
    /** 默认是"输出真的起来了"。startContinuous 在没等到 STARTED 事件时会问这
     * 一句来分辨"事件迟到"和"输出压根没起来"(真机症状 2026-09-09)。 */
    GetRecordStatus: async () => ({ outputActive: true }),
    StopRecord: async () =>
      poisonOutputPath() as unknown as Record<string, unknown>,
    SplitRecordFile: async () => ({}),
    CreateInput: async () => ({ inputUuid: "fake-uuid" }),
    CreateRecordChapter: async () => ({}),
    SaveSourceScreenshot: async () => ({}),
    GetInputSettings: async () => ({ inputSettings: {} }),
    SetInputSettings: async () => ({}),
    // configureSession's fit/audio steps (2026-09-05 真机三症状). Defaults
    // describe a HEALTHY instance: 1920x1080 canvas, the capture item
    // present, and channel 1 already carrying the scene collection's desktop
    // audio source -- so these are no-ops unless a test says otherwise.
    GetVideoSettings: async () => ({ baseWidth: 1920, baseHeight: 1080 }),
    GetSceneItemId: async () => ({ sceneItemId: 7 }),
    SetSceneItemTransform: async () => ({}),
    GetSpecialInputs: async () => ({ desktop1: "Desktop Audio", mic1: null }),
    // ensureConnected's OBS-ready poll (OBS_READY_TIMEOUT_MS): ready at once
    GetSceneList: async () => ({ scenes: [{ sceneName: "gladlog" }] }),
  };

  async connect(url: string, password: string): Promise<void> {
    this.connectCalls.push({ url, password });
  }

  async call(
    req: string,
    data?: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    this.callLog.push({ req, data });
    this.callOrder.push(`call:${req}`);
    const h = this.handlers[req];
    if (!h) throw new Error(`FakeManagedObsWs: 未预设的请求 ${req}`);
    return h(data);
  }

  on(event: string, cb: (data: Record<string, unknown>) => void): void {
    this.onLog.push(event);
    this.callOrder.push(`on:${event}`);
    const arr = this.listeners.get(event) ?? [];
    arr.push(cb);
    this.listeners.set(event, arr);
  }

  async disconnect(): Promise<void> {
    this.disconnectCalls++;
  }

  /** Test-only: fire every registered listener for `event`. */
  emit(event: string, data: Record<string, unknown>): void {
    for (const cb of this.listeners.get(event) ?? []) cb(data);
  }
}

let recDir: string;
let fake: FakeManagedObsWs;
let ensureProcess: ReturnType<typeof vi.fn>;
let nowMs: number;
let now: () => number;

beforeEach(() => {
  recDir = mkdtempSync(join(tmpdir(), "gladlog-managed-obs-backend-"));
  fake = new FakeManagedObsWs();
  ensureProcess = vi.fn(async () => ({
    wsUrl: "ws://127.0.0.1:4466",
    wsPassword: "pw",
  }));
  nowMs = 1_000_000;
  now = () => nowMs;
});

afterEach(() => {
  rmSync(recDir, { recursive: true, force: true });
  vi.useRealTimers();
});

function makeBackend() {
  return createManagedObsBackend({
    ensureProcess,
    recDir,
    clientFactory: () => fake,
    now,
  });
}

describe("app quit during managed OBS recording", () => {
  const originalPlatform = process.platform;

  beforeEach(() => {
    Object.defineProperty(process, "platform", { value: "win32" });
    vi.useFakeTimers();
  });

  afterEach(() => {
    Object.defineProperty(process, "platform", { value: originalPlatform });
  });

  function latch() {
    let release!: () => void;
    const promise = new Promise<void>((resolve) => {
      release = resolve;
    });
    return { promise, release };
  }

  function makeQuittingApp(
    clients: FakeManagedObsWs[],
    opts?: { installed: boolean; externalClient: ObsClientLike },
  ) {
    const order: string[] = [];
    const recordings = new RecordingsStore(recDir);
    const state = createManagedAssemblyState();
    const getSettings = () => ({
      ...MANAGED_OBS_PREF_DEFAULTS,
      recordingEnabled: true,
      recordingMode: "managed" as const,
      recordingKeepCount: 20,
      recordingMaxBytes: 0,
      obsWebsocketUrl: null,
      obsWebsocketPassword: null,
    });
    let backend: CaptureBackend | undefined;
    let processStop: (() => Promise<void>) | undefined;
    const recorder = createRecorderService({
      getSettings,
      recordings,
      clientFactory: () => {
        if (opts) return opts.externalClient;
        throw new Error("unexpected external OBS client");
      },
      emit: () => {},
      get managedBackend() {
        return backend;
      },
      get managedProcessStop() {
        return processStop;
      },
      now,
    });
    let wowAppeared: () => void = () => {
      throw new Error("watcher did not start");
    };
    const assemble = () =>
      assembleManagedRecording({
        state,
        getSettings,
        getWsPassword: () => "pw",
        defaultRecDir: recDir,
        assets: { root: recDir, installed: () => opts?.installed ?? true },
        writeObsConfig: () => {},
        clearSentinels: () => {},
        spawnManagedObs: () => ({
          ready: Promise.resolve({ wsUrl: "ws://127.0.0.1:4466" }),
          onLogLine: () => () => {},
          stop: async () => {
            order.push("process.stop");
          },
          killSync: () => {},
          exited: () => null,
          pid: () => 4321,
        }),
        createManagedObsBackend: (deps) =>
          createManagedObsBackend({
            ...deps,
            clientFactory: () => {
              const next = clients.shift();
              if (!next) throw new Error("unexpected managed OBS connection");
              return next;
            },
            now,
          }),
        createWowProcessWatch: ({ onUp }) => ({
          start: () => {
            wowAppeared = onUp;
          },
          stop: () => {
            order.push("watch.stop");
          },
        }),
        setRecorderManagedBackend: (value) => {
          backend = value ?? undefined;
        },
        setRecorderManagedProcessStop: (value) => {
          processStop = value ?? undefined;
        },
        onWowUp: () => recorder.onWowUp(),
        onWowDown: () => recorder.onWowDown(),
        emitStatus: () => {},
      });
    const quit = createQuitLifecycleHandler({
      stopRecorder: () => stopRecorderForQuit(state, recorder),
      stopHost: () => {
        order.push("host.stop");
      },
      quit: () => {
        order.push("app.quit");
      },
      timeoutMs: 8_000,
    });
    const event = { preventDefault: vi.fn() };
    return {
      assemble,
      recorder,
      recordings,
      order,
      wowAppeared: () => wowAppeared(),
      quit,
      event,
    };
  }

  it.each(["during cleanup", "after cleanup"])(
    "does not start recording or index a chunk when a late handshake finishes %s",
    async (releaseAt) => {
      const first = new FakeManagedObsWs();
      first.connect = async () => {
        throw new Error("OBS was still starting");
      };
      const handshake = latch();
      const handshaking = latch();
      fake.connect = () => {
        handshaking.release();
        return handshake.promise;
      };
      const app = makeQuittingApp([first, fake]);
      await app.assemble();
      const tail = join(recDir, "unexpected.mp4");
      fake.handlers.StartRecord = async () => {
        writeFileSync(tail, "video");
        fake.emit("RecordStateChanged", {
          outputState: "OBS_WEBSOCKET_OUTPUT_STARTED",
          outputPath: tail,
        });
        return {};
      };

      app.wowAppeared();
      await handshaking.promise;
      app.quit.onBeforeQuit(app.event);
      app.quit.onBeforeQuit(app.event);
      if (releaseAt === "during cleanup") handshake.release();
      await vi.advanceTimersByTimeAsync(0);
      expect(app.order).toEqual([
        "watch.stop",
        "process.stop",
        "host.stop",
        "app.quit",
      ]);
      handshake.release();
      await app.quit.waitForIdle();
      await vi.advanceTimersByTimeAsync(0);

      expect(app.event.preventDefault).toHaveBeenCalledTimes(2);
      expect({
        starts: fake.callLog.filter(({ req }) => req === "StartRecord").length,
        chunks: app.recordings.list().length,
      }).toEqual({ starts: 0, chunks: 0 });
      expect(fake.disconnectCalls).toBe(1);
    },
  );

  it("blocks an assembly queued before the quit request from spawning managed OBS", async () => {
    const app = makeQuittingApp([fake]);
    const assembled = app.assemble();
    app.quit.onBeforeQuit(app.event);
    await assembled;
    await app.quit.waitForIdle();

    expect(fake.connectCalls).toHaveLength(0);
    expect(app.order).toEqual(["host.stop", "app.quit"]);
  });

  it("finalizes an active tail before quitting and discards a split queued by a match opening", async () => {
    const tail = join(recDir, "tail.mp4");
    const next = join(recDir, "unexpected-split.mp4");
    const app = makeQuittingApp([fake]);
    await app.assemble();
    const startReply = latch();
    const stopReply = latch();
    fake.handlers.StartRecord = async () => {
      writeFileSync(tail, "video");
      fake.emit("RecordStateChanged", {
        outputState: "OBS_WEBSOCKET_OUTPUT_STARTED",
        outputPath: tail,
      });
      await startReply.promise;
      return {};
    };
    fake.handlers.SplitRecordFile = async () => {
      writeFileSync(next, "video");
      fake.emit("RecordFileChanged", { newOutputPath: next });
      return {};
    };
    fake.handlers.StopRecord = async () => {
      app.order.push("StopRecord");
      await stopReply.promise;
      return poisonOutputPath();
    };
    app.wowAppeared();
    await vi.advanceTimersByTimeAsync(0);
    expect(app.recordings.list()).toMatchObject([
      { videoPath: tail, stoppedAt: null },
    ]);

    nowMs += 5_000;
    app.recorder.onSegmentOpen({ startTime: nowMs, bracket: "3v3" });
    app.quit.onBeforeQuit(app.event);
    const repeatedStop = app.recorder.stop();
    expect(app.order).toEqual(["watch.stop"]);
    startReply.release();
    await vi.advanceTimersByTimeAsync(0);
    expect(app.order).toEqual(["watch.stop", "StopRecord"]);
    stopReply.release();
    await app.quit.waitForIdle();
    await repeatedStop;

    expect(app.order).toEqual([
      "watch.stop",
      "StopRecord",
      "process.stop",
      "host.stop",
      "app.quit",
    ]);
    expect(app.recordings.list()).toMatchObject([
      { videoPath: tail, stoppedAt: nowMs },
    ]);
    expect(
      fake.callLog.filter(({ req }) => req === "SplitRecordFile"),
    ).toHaveLength(0);
    expect(fake.disconnectCalls).toBe(1);
  });

  it.each([
    { request: "StartRecord", splitEventDelay: 0 },
    { request: "SplitRecordFile", splitEventDelay: 0 },
    { request: "SplitRecordFile", splitEventDelay: 5_100 },
    { request: "CreateRecordChapter", splitEventDelay: 0 },
  ])(
    "stops and indexes the tail with a pending $request reply (file event delay $splitEventDelay ms)",
    async ({ request, splitEventDelay }) => {
      const initial = join(recDir, "initial.mp4");
      const split = join(recDir, "split.mp4");
      const reply = latch();
      const sendSplitEvent = () => {
        writeFileSync(split, "video");
        fake.emit("RecordFileChanged", { newOutputPath: split });
      };
      fake.handlers.StartRecord = async () => {
        writeFileSync(initial, "video");
        fake.emit("RecordStateChanged", {
          outputState: "OBS_WEBSOCKET_OUTPUT_STARTED",
          outputPath: initial,
        });
        if (request === "StartRecord") {
          await reply.promise;
          throw new Error("late OBS acknowledgement failure");
        }
        return {};
      };
      fake.handlers.SplitRecordFile = async () => {
        if (!splitEventDelay) sendSplitEvent();
        if (request !== "SplitRecordFile") return {};
        await reply.promise;
        throw new Error("late OBS acknowledgement failure");
      };
      fake.handlers.CreateRecordChapter = async () => {
        await reply.promise;
        throw new Error("late OBS acknowledgement failure");
      };

      const app = makeQuittingApp([fake]);
      fake.handlers.StopRecord = async () => {
        app.order.push("StopRecord");
        return poisonOutputPath();
      };
      await app.assemble();
      app.wowAppeared();
      await vi.advanceTimersByTimeAsync(0);
      if (request !== "StartRecord") {
        nowMs += 1_000;
        app.recorder.onSegmentOpen({ startTime: nowMs, bracket: "3v3" });
        await vi.advanceTimersByTimeAsync(splitEventDelay);
        if (splitEventDelay) {
          nowMs += splitEventDelay;
          sendSplitEvent();
        }
      }
      const paths = request === "StartRecord" ? [initial] : [initial, split];
      expect(app.recordings.list().map((row) => row.videoPath)).toEqual(paths);
      expect(fake.callLog.filter(({ req }) => req === request)).toHaveLength(1);

      app.quit.onBeforeQuit(app.event);
      await vi.advanceTimersByTimeAsync(8_000);
      await app.quit.waitForIdle();

      expect({
        stops: fake.callLog.filter(({ req }) => req === "StopRecord").length,
        openChunks: app.recordings
          .list()
          .filter((row) => row.stoppedAt === null).length,
      }).toEqual({ stops: 1, openChunks: 0 });
      expect(app.order).toEqual([
        "watch.stop",
        "StopRecord",
        "process.stop",
        "host.stop",
        "app.quit",
      ]);
      const finalized = app.recordings.list();
      expect(finalized.map((row) => row.videoPath)).toEqual(paths);
      reply.release();
      await vi.advanceTimersByTimeAsync(0);
      expect(app.recordings.list()).toEqual(finalized);
    },
  );

  it.each([1, 2])(
    "only the current split releases quit after %i timed-out split(s)",
    async (staleSplits) => {
      nowMs = Date.now();
      const paths = [
        join(recDir, "first.mp4"),
        ...Array.from({ length: staleSplits }, (_, i) =>
          join(recDir, `late-${i + 1}.mp4`),
        ),
        join(recDir, "tail.mp4"),
      ];
      const boundaries = [nowMs];
      const writeVideo = (path: string) => writeFileSync(path, "video");
      const reply = latch();
      const splitRequest = vi.fn(async () => {
        await reply.promise;
        return {};
      });
      for (let i = 0; i < staleSplits; i += 1)
        splitRequest.mockResolvedValueOnce({});
      fake.handlers.StartRecord = async () => {
        writeVideo(paths[0]!);
        fake.emit("RecordStateChanged", {
          outputState: "OBS_WEBSOCKET_OUTPUT_STARTED",
          outputPath: paths[0]!,
        });
        return {};
      };
      fake.handlers.SplitRecordFile = splitRequest;
      const app = makeQuittingApp([fake]);
      fake.handlers.StopRecord = async () => {
        app.order.push("StopRecord");
        return poisonOutputPath();
      };
      await app.assemble();
      app.wowAppeared();
      await vi.advanceTimersByTimeAsync(0);

      for (let i = 0; i < staleSplits; i += 1) {
        nowMs += 65_100;
        await vi.advanceTimersByTimeAsync(65_100); // idle split and event timeout
      }
      expect(splitRequest).toHaveBeenCalledTimes(staleSplits);
      app.recorder.onSegmentOpen({ startTime: nowMs, bracket: "3v3" });
      await vi.advanceTimersByTimeAsync(0);
      expect(splitRequest).toHaveBeenCalledTimes(staleSplits + 1);

      app.quit.onBeforeQuit(app.event);
      for (const path of paths.slice(1, -1)) {
        boundaries.push((nowMs += 100));
        writeVideo(path);
        fake.emit("RecordFileChanged", { newOutputPath: path });
        await vi.advanceTimersByTimeAsync(0);
        expect(app.order).not.toContain("StopRecord");
      }
      const tail = paths.at(-1)!;
      boundaries.push((nowMs += 100));
      writeVideo(tail);
      fake.emit("RecordFileChanged", { newOutputPath: tail });
      nowMs += 100;
      await vi.advanceTimersByTimeAsync(8_000);
      await app.quit.waitForIdle();

      expect({
        stops: fake.callLog.filter(({ req }) => req === "StopRecord").length,
        openChunks: app.recordings
          .list()
          .filter((row) => row.stoppedAt === null).length,
      }).toEqual({ stops: 1, openChunks: 0 });
      expect(app.order).toEqual([
        "watch.stop",
        "StopRecord",
        "process.stop",
        "host.stop",
        "app.quit",
      ]);
      expect(app.recordings.list()).toMatchObject(
        paths.map((videoPath, i) => ({
          videoPath,
          startedAt: boundaries[i],
          stoppedAt: boundaries[i + 1] ?? nowMs,
        })),
      );
      reply.release();
      await vi.advanceTimersByTimeAsync(0);
    },
  );

  it("T580 review 2: a StartRecord reply with no STARTED, a failed status poll and nothing on disk is no recording", async () => {
    fake.handlers.GetRecordStatus = async () => {
      throw new Error("status poll failed");
    };
    const app = makeQuittingApp([fake]);
    await app.assemble();
    app.wowAppeared();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(app.recorder.getStatus().recording).toBe(false);
    expect(app.recorder.getStatus().startFailed).toBe(true);
  });

  it("T580 review 2: a STARTED event after the start's checks turns the status to recording", async () => {
    const tail = join(recDir, "late.mp4");
    fake.handlers.GetRecordStatus = async () => ({ outputActive: false });
    const app = makeQuittingApp([fake]);
    await app.assemble();
    app.wowAppeared();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(app.recorder.getStatus().recording).toBe(false);
    writeFileSync(tail, "video");
    fake.emit("RecordStateChanged", {
      outputState: "OBS_WEBSOCKET_OUTPUT_STARTED",
      outputPath: tail,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(app.recorder.getStatus()).toMatchObject({
      recording: true,
      startFailed: false,
    });
  });

  it("stops and indexes a recording whose STARTED event arrives after an inactive status poll", async () => {
    const tail = join(recDir, "slow.mp4");
    fake.handlers.GetRecordStatus = async () => ({ outputActive: false });
    const app = makeQuittingApp([fake]);
    await app.assemble();
    app.wowAppeared();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(
      fake.callLog.filter(({ req }) => req === "GetRecordStatus"),
    ).toHaveLength(1);

    writeFileSync(tail, "video");
    fake.emit("RecordStateChanged", {
      outputState: "OBS_WEBSOCKET_OUTPUT_STARTED",
      outputPath: tail,
    });
    app.recorder.onWowDown();
    await vi.advanceTimersByTimeAsync(0);

    expect({
      stops: fake.callLog.filter(({ req }) => req === "StopRecord").length,
      indexed: app.recordings.list().length,
    }).toEqual({ stops: 1, indexed: 1 });
    expect(app.recordings.list()).toMatchObject([
      { videoPath: tail, stoppedAt: nowMs },
    ]);
  });

  it("skips external OBS starts after quit when managed OBS assets are absent", async () => {
    const connect = latch();
    const externalStart = vi.fn(async () => {});
    const app = makeQuittingApp([], {
      installed: false,
      externalClient: {
        connect: () => connect.promise,
        startRecord: externalStart,
        stopRecord: async () => ({ outputPath: join(recDir, "external.mp4") }),
        getRecordStatus: async () => ({ outputActive: false }),
        disconnect: async () => {},
        onClosed: () => {},
      },
    });
    await app.assemble();
    app.recorder.onSegmentOpen({ startTime: nowMs, bracket: "3v3" });
    await vi.advanceTimersByTimeAsync(0);
    app.quit.onBeforeQuit(app.event);
    app.recorder.onSegmentOpen({ startTime: nowMs, bracket: "3v3" });
    connect.release();
    await app.quit.waitForIdle();
    await vi.advanceTimersByTimeAsync(0);

    expect(externalStart).toHaveBeenCalledTimes(0);
    expect(app.recordings.list()).toEqual([]);
  });
});

describe("startContinuous — 监听顺序 + 首分片", () => {
  it("attaches RecordStateChanged/RecordFileChanged listeners BEFORE calling StartRecord", async () => {
    fake.handlers.StartRecord = async () => {
      fake.emit("RecordStateChanged", {
        outputState: "OBS_WEBSOCKET_OUTPUT_STARTED",
        outputPath: "/rec/chunk1.mp4",
      });
      return {};
    };
    const backend = makeBackend();
    await backend.startContinuous();
    const onIdx = fake.callOrder.indexOf("on:RecordStateChanged");
    const callIdx = fake.callOrder.indexOf("call:StartRecord");
    expect(onIdx).toBeGreaterThanOrEqual(0);
    expect(callIdx).toBeGreaterThanOrEqual(0);
    expect(onIdx).toBeLessThan(callIdx);
    const onFileIdx = fake.callOrder.indexOf("on:RecordFileChanged");
    expect(onFileIdx).toBeGreaterThanOrEqual(0);
    expect(onFileIdx).toBeLessThan(callIdx);
  });

  it("takes the first chunk's path from RecordStateChanged STARTED (undocumented outputPath), never from a directory scan when the event is present", async () => {
    fake.handlers.StartRecord = async () => {
      fake.emit("RecordStateChanged", {
        outputState: "OBS_WEBSOCKET_OUTPUT_STARTED",
        outputActive: true,
        outputPath: "/rec/chunk-from-event.mp4",
      });
      return {};
    };
    // Poison the directory scan path: if the backend falls back to scanning
    // despite having a perfectly good event, it would pick this file up and
    // get the WRONG path.
    writeFileSync(join(recDir, "decoy.mp4"), "decoy");

    const backend = makeBackend();
    const opened: Array<{ videoPath: string }> = [];
    backend.onChunkOpened((c) => opened.push(c));
    await backend.startContinuous();

    expect(opened).toHaveLength(1);
    expect(opened[0]!.videoPath).toBe("/rec/chunk-from-event.mp4");
  });

  it("falls back to scanning recDir for the newest mp4 when STARTED never carries outputPath", async () => {
    // StartRecord succeeds but (unlike the happy-path fake above) never
    // emits RecordStateChanged at all — simulating the undocumented
    // behavior simply not showing up.
    writeFileSync(join(recDir, "older.mp4"), "old");
    // Deterministic mtime ordering (no real-time sleep, which would be
    // pointless once fake timers freeze the clock below): backdate the
    // "older" file explicitly instead of racing the filesystem's clock
    // resolution.
    utimesSync(join(recDir, "older.mp4"), new Date(0), new Date(0));
    writeFileSync(join(recDir, "newest.mp4"), "new");

    vi.useFakeTimers();
    const backend = makeBackend();
    const opened: Array<{ videoPath: string }> = [];
    backend.onChunkOpened((c) => opened.push(c));
    const p = backend.startContinuous();
    await vi.runAllTimersAsync();
    await p;

    expect(opened).toHaveLength(1);
    expect(opened[0]!.videoPath).toBe(join(recDir, "newest.mp4"));
  });

  it("StartRecord 返回成功但输出并没起来时:报错、不认领任何分片、也不停留在 recording 态", async () => {
    // 真机症状 2026-09-09:OBS 弹了"启动录像失败"的模态框,而 StartRecord 照样
    // 回 200(obs-websocket 转调 obs_frontend_recording_start() 就立刻返回,不
    // 等输出真的起来)。此前这里会当成"STARTED 事件迟到",转去扫目录。
    fake.handlers.GetRecordStatus = async () => ({ outputActive: false });
    writeFileSync(join(recDir, "leftover.mp4"), "上一场遗留");

    vi.useFakeTimers();
    const backend = makeBackend();
    const opened: Array<{ videoPath: string }> = [];
    backend.onChunkOpened((c) => opened.push(c));
    const p = backend.startContinuous();
    await vi.runAllTimersAsync();
    await p;

    expect(opened).toHaveLength(0);
    const health = await backend.probe();
    expect(health.lastError).toMatch(/没有真正开始录制/);
    // continuousActive 必须复位,否则重试会被幂等守卫吞掉。
    const p2 = backend.startContinuous();
    await vi.runAllTimersAsync();
    await p2;
    expect(fake.callLog.filter((c) => c.req === "StartRecord")).toHaveLength(2);
  });

  it("兜底扫描不认领本次 StartRecord 之前就存在的 mp4(上一场的遗留分片)", async () => {
    // 目录里最新的 mp4 也可能跟这次录制毫无关系。认领它比报不出分片更坏 ——
    // 它看起来是成功的。
    nowMs = Date.now();
    writeFileSync(join(recDir, "leftover.mp4"), "上一场遗留");
    utimesSync(
      join(recDir, "leftover.mp4"),
      new Date(nowMs - 60_000),
      new Date(nowMs - 60_000),
    );

    vi.useFakeTimers();
    const backend = makeBackend();
    const opened: Array<{ videoPath: string }> = [];
    backend.onChunkOpened((c) => opened.push(c));
    const p = backend.startContinuous();
    await vi.runAllTimersAsync();
    await p;

    expect(opened).toHaveLength(0);
    const health = await backend.probe();
    expect(health.lastError).toMatch(/首个分片路径未知/);
  });

  it("is idempotent: calling startContinuous twice only calls StartRecord once", async () => {
    fake.handlers.StartRecord = async () => {
      fake.emit("RecordStateChanged", {
        outputState: "OBS_WEBSOCKET_OUTPUT_STARTED",
        outputPath: "/rec/chunk1.mp4",
      });
      return {};
    };
    const backend = makeBackend();
    await backend.startContinuous();
    await backend.startContinuous();
    const startCalls = fake.callLog.filter((c) => c.req === "StartRecord");
    expect(startCalls).toHaveLength(1);
  });
});

describe("splitChunk — 等事件才 resolve", () => {
  async function openFirstChunk(backend: ReturnType<typeof makeBackend>) {
    fake.handlers.StartRecord = async () => {
      fake.emit("RecordStateChanged", {
        outputState: "OBS_WEBSOCKET_OUTPUT_STARTED",
        outputPath: "/rec/chunk1.mp4",
      });
      return {};
    };
    await backend.startContinuous();
  }

  it("waits for RecordFileChanged before resolving, and the closed chunk's stoppedAt/videoPath are correct", async () => {
    const backend = makeBackend();
    await openFirstChunk(backend);
    nowMs = 1_000_500;

    fake.handlers.SplitRecordFile = async () => {
      // Event arrives asynchronously, after the request resolves —
      // exercising the "wait" path for real rather than a synchronous emit.
      queueMicrotask(() =>
        fake.emit("RecordFileChanged", { newOutputPath: "/rec/chunk2.mp4" }),
      );
      return {};
    };

    const closed = await backend.splitChunk();
    expect(closed).not.toBeNull();
    expect(closed!.videoPath).toBe("/rec/chunk1.mp4");
    expect(closed!.startedAt).toBe(1_000_000);
    expect(closed!.stoppedAt).toBe(1_000_500);
  });

  it("chains correctly across two splits: second split's closed chunk is chunk2, not chunk1", async () => {
    const backend = makeBackend();
    await openFirstChunk(backend);

    fake.handlers.SplitRecordFile = async () => {
      queueMicrotask(() =>
        fake.emit("RecordFileChanged", { newOutputPath: "/rec/chunk2.mp4" }),
      );
      return {};
    };
    nowMs = 1_000_500;
    const closed1 = await backend.splitChunk();
    expect(closed1!.videoPath).toBe("/rec/chunk1.mp4");

    fake.handlers.SplitRecordFile = async () => {
      queueMicrotask(() =>
        fake.emit("RecordFileChanged", { newOutputPath: "/rec/chunk3.mp4" }),
      );
      return {};
    };
    nowMs = 1_001_000;
    const closed2 = await backend.splitChunk();
    expect(closed2!.videoPath).toBe("/rec/chunk2.mp4");
    expect(closed2!.startedAt).toBe(1_000_500);
    expect(closed2!.stoppedAt).toBe(1_001_000);
  });

  it("times out after 5s if RecordFileChanged never arrives, and records lastError", async () => {
    vi.useFakeTimers();
    const backend = makeBackend();
    await openFirstChunk(backend);

    fake.handlers.SplitRecordFile = async () => ({}); // never emits the event

    const splitPromise = backend.splitChunk();
    await vi.advanceTimersByTimeAsync(5_001);
    const closed = await splitPromise;

    expect(closed).toBeNull();
    const health = await backend.probe();
    expect(health.lastError).toMatch(/RecordFileChanged|超时/);
  });

  it("serializes two concurrent splitChunk() calls: distinct chunks in order, not the same chunk twice", async () => {
    // Review Important #2(a): without serialization, two concurrent calls
    // both capture currentChunk=chunk1 as their expectation and the first
    // incoming event used to satisfy BOTH of them with the same closed
    // chunk. Fired without awaiting in between, on purpose.
    const backend = makeBackend();
    await openFirstChunk(backend);

    let splitCount = 0;
    fake.handlers.SplitRecordFile = async () => {
      splitCount++;
      const path = splitCount === 1 ? "/rec/chunk2.mp4" : "/rec/chunk3.mp4";
      queueMicrotask(() =>
        fake.emit("RecordFileChanged", { newOutputPath: path }),
      );
      return {};
    };

    const p1 = backend.splitChunk();
    const p2 = backend.splitChunk(); // concurrent — no await on p1 first

    const closed1 = await p1;
    const closed2 = await p2;

    expect(closed1).not.toBeNull();
    expect(closed2).not.toBeNull();
    expect(closed1!.videoPath).toBe("/rec/chunk1.mp4");
    expect(closed2!.videoPath).toBe("/rec/chunk2.mp4"); // NOT chunk1 again
    expect(closed1!.videoPath).not.toBe(closed2!.videoPath);

    const splitCalls = fake.callLog.filter((c) => c.req === "SplitRecordFile");
    expect(splitCalls).toHaveLength(2); // p2's request only went out after p1 settled
  });

  it("a late event from a timed-out split does not satisfy the NEXT split's wait with the wrong (older) chunk", async () => {
    // Review Important #2(b): A's SplitRecordFile request succeeds but its
    // RecordFileChanged never arrives inside A's 5s window — currentChunk is
    // still chunk1 when A gives up. B is then issued and (since nothing else
    // has moved currentChunk) also expects to close chunk1. When A's real,
    // late answer finally shows up, it must update the ledger but must NOT
    // be handed to B as if it were B's own answer.
    vi.useFakeTimers();
    const backend = makeBackend();
    await openFirstChunk(backend);

    fake.handlers.SplitRecordFile = async () => ({}); // test drives RecordFileChanged manually

    const pA = backend.splitChunk();
    await vi.advanceTimersByTimeAsync(5_001);
    expect(await pA).toBeNull(); // A gave up client-side

    const pB = backend.splitChunk();
    let bSettled = false;
    let bResult: unknown;
    pB.then((v) => {
      bSettled = true;
      bResult = v;
    });
    // Let doSplitOnce's synchronous prefix (capturing expectedClosingPath,
    // registering the waiter, issuing SplitRecordFile) actually run before
    // firing the orphan event.
    await Promise.resolve();
    await Promise.resolve();

    // A's real (late) answer arrives now — closes chunk1, opens chunk2.
    fake.emit("RecordFileChanged", { newOutputPath: "/rec/chunk2.mp4" });
    await Promise.resolve();
    await Promise.resolve();

    expect(bSettled).toBe(false); // must NOT have resolved to chunk1's data

    await vi.advanceTimersByTimeAsync(5_001);
    expect(bSettled).toBe(true);
    expect(bResult).toBeNull(); // safely times out rather than getting the wrong chunk

    const health = await backend.probe();
    expect(health.lastError).toMatch(/RecordFileChanged|超时/);
  });
});

describe("stopContinuous — 绝不读 StopRecord.outputPath", () => {
  it("returns the tracked current chunk (poisoned outputPath never accessed)", async () => {
    const backend = makeBackend();
    fake.handlers.StartRecord = async () => {
      fake.emit("RecordStateChanged", {
        outputState: "OBS_WEBSOCKET_OUTPUT_STARTED",
        outputPath: "/rec/chunk1.mp4",
      });
      return {};
    };
    await backend.startContinuous();
    nowMs = 1_002_000;

    const closed = await backend.stopContinuous();
    expect(closed).not.toBeNull();
    expect(closed!.videoPath).toBe("/rec/chunk1.mp4");
    expect(closed!.stoppedAt).toBe(1_002_000);
    // If the implementation had touched `.outputPath` on StopRecord's
    // response, the poisoned getter above would have thrown synchronously
    // inside the call and this test would already have failed loudly.
  });

  it("ignores a RecordFileChanged that arrives WHILE StopRecord is in flight — returns the pre-stop chunk, drops the phantom", async () => {
    // Review Important #1: a chunk event that lands mid-stop (e.g. a split
    // whose event was late past its own 5s timeout, then WoW exits right
    // after) must not silently become "the" chunk stopContinuous() reports.
    const backend = makeBackend();
    fake.handlers.StartRecord = async () => {
      fake.emit("RecordStateChanged", {
        outputState: "OBS_WEBSOCKET_OUTPUT_STARTED",
        outputPath: "/rec/chunk1.mp4",
      });
      return {};
    };
    await backend.startContinuous();
    nowMs = 1_002_000;

    const opened: string[] = [];
    backend.onChunkOpened((c) => opened.push(c.videoPath));

    fake.handlers.StopRecord = async () => {
      // Simulate the race: this event arrives synchronously as part of
      // processing StopRecord, i.e. strictly during the backend's await.
      fake.emit("RecordFileChanged", { newOutputPath: "/rec/phantom.mp4" });
      return poisonOutputPath() as unknown as Record<string, unknown>;
    };

    const closed = await backend.stopContinuous();
    expect(closed).not.toBeNull();
    expect(closed!.videoPath).toBe("/rec/chunk1.mp4");
    expect(closed!.stoppedAt).toBe(1_002_000);
    // The phantom open must never have reached onChunkOpened subscribers —
    // stopInFlight makes the handler a no-op, not just "return the right
    // value from stopContinuous while still notifying about the phantom".
    expect(opened).toEqual([]);
  });
});

describe("markChapter — 失败静默", () => {
  it("does not throw and does not surface an error when CreateRecordChapter rejects", async () => {
    const backend = makeBackend();
    fake.handlers.StartRecord = async () => {
      fake.emit("RecordStateChanged", {
        outputState: "OBS_WEBSOCKET_OUTPUT_STARTED",
        outputPath: "/rec/chunk1.mp4",
      });
      return {};
    };
    await backend.startContinuous();
    const before = (await backend.probe()).lastError;

    fake.handlers.CreateRecordChapter = async () => {
      throw new Error("hybrid_mp4 only, this container doesn't support it");
    };
    await expect(backend.markChapter("first blood")).resolves.toBeUndefined();

    const after = (await backend.probe()).lastError;
    expect(after).toBe(before);
  });

  it("calls CreateRecordChapter with the chapter name on success", async () => {
    const backend = makeBackend();
    fake.handlers.StartRecord = async () => {
      fake.emit("RecordStateChanged", {
        outputState: "OBS_WEBSOCKET_OUTPUT_STARTED",
        outputPath: "/rec/chunk1.mp4",
      });
      return {};
    };
    await backend.startContinuous();
    await backend.markChapter("first blood");
    const call = fake.callLog.find((c) => c.req === "CreateRecordChapter");
    expect(call?.data).toEqual({ chapterName: "first blood" });
  });
});

describe("onChunkOpened — 退订生效", () => {
  it("stops receiving callbacks after unsubscribing", async () => {
    const backend = makeBackend();
    const opened: string[] = [];
    const unsubscribe = backend.onChunkOpened((c) => opened.push(c.videoPath));

    fake.handlers.StartRecord = async () => {
      fake.emit("RecordStateChanged", {
        outputState: "OBS_WEBSOCKET_OUTPUT_STARTED",
        outputPath: "/rec/chunk1.mp4",
      });
      return {};
    };
    await backend.startContinuous();
    expect(opened).toEqual(["/rec/chunk1.mp4"]);

    unsubscribe();

    fake.handlers.SplitRecordFile = async () => {
      queueMicrotask(() =>
        fake.emit("RecordFileChanged", { newOutputPath: "/rec/chunk2.mp4" }),
      );
      return {};
    };
    await backend.splitChunk();
    expect(opened).toEqual(["/rec/chunk1.mp4"]); // unchanged — no chunk2 entry
  });
});

describe("startContinuous — 没有采集源绝不开录(黑屏修复)", () => {
  // Windows 真机 2026-11-12 22:05:装配层那次 configureSession 没走到
  // CreateInput 就失败了,watch 照样起来,onWowUp → StartRecord 了一个空场景:
  // 16 分钟只有声音的黑屏,OBS 日志里从头到尾没有 "User added source"。
  it("configureSession failed before → startContinuous configures first, then records", async () => {
    let failConnect = true;
    const backend = createManagedObsBackend({
      ensureProcess: async () => {
        if (failConnect) throw new Error("ECONNREFUSED");
        return { wsUrl: "ws://127.0.0.1:4466", wsPassword: "pw" };
      },
      recDir,
      clientFactory: () => fake,
      now,
    });
    fake.handlers.StartRecord = async () => {
      fake.emit("RecordStateChanged", {
        outputState: "OBS_WEBSOCKET_OUTPUT_STARTED",
        outputPath: "/rec/chunk1.mp4",
      });
      return {};
    };
    await backend.configureSession(); // 装配层那次:连不上,静默失败
    expect((await backend.probe()).ready).toBe(false);

    failConnect = false; // OBS 随后起来了(watch 的 onWowUp 这时才到)
    await backend.startContinuous();

    const reqs = fake.callLog.map((c) => c.req);
    const create = reqs.indexOf("CreateInput");
    const start = reqs.indexOf("StartRecord");
    expect(create).toBeGreaterThanOrEqual(0);
    expect(start).toBeGreaterThan(create);
    expect((await backend.probe()).ready).toBe(true);
  });

  it("capture source can't be created → no StartRecord at all; the next call (recorder's retry) tries again", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    fake.handlers.CreateInput = async () => {
      throw new Error("boom");
    };
    fake.handlers.GetInputSettings = async () => {
      throw new Error("No source was found");
    };
    const backend = makeBackend();
    await backend.startContinuous();
    expect(fake.callLog.some((c) => c.req === "StartRecord")).toBe(false);
    const health = await backend.probe();
    expect(health.ready).toBe(false);
    expect(health.lastError).toContain("GetInputSettings");
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("托管 OBS 会话未配好"),
    );

    // 下一次重试:OBS 这回肯建源了 → 补配成功后才开录
    fake.handlers.CreateInput = async () => ({ inputUuid: "fake-uuid" });
    fake.handlers.StartRecord = async () => {
      fake.emit("RecordStateChanged", {
        outputState: "OBS_WEBSOCKET_OUTPUT_STARTED",
        outputPath: "/rec/chunk1.mp4",
      });
      return {};
    };
    await backend.startContinuous();
    expect(fake.callLog.filter((c) => c.req === "CreateInput")).toHaveLength(
      2,
    );
    expect(fake.callLog.some((c) => c.req === "StartRecord")).toBe(true);
    warn.mockRestore();
  });
});

describe("configureSession — 画面适配画布(4K 裁剪修复)", () => {
  /** 真机 2026-09-05:4K 显示器上录像只有左上角 1/4。CreateInput 建出来的场景项
   * 没有 transform,OBS 按原始像素摆在 (0,0) 不缩放,1920x1080 画布把
   * 3840x2160 裁成左上角。 */
  it("sets a SCALE_INNER bounding box the size of the live canvas on the capture item", async () => {
    const backend = makeBackend();
    fake.handlers.SaveSourceScreenshot = async (data) => {
      writeSolidBmp(data!.imageFilePath as string, 4, 4, 180);
      return {};
    };
    await backend.configureSession();

    const fit = fake.callLog.find((c) => c.req === "SetSceneItemTransform");
    expect(fit?.data).toMatchObject({
      sceneName: "gladlog",
      sceneItemId: 7,
      sceneItemTransform: {
        boundsType: "OBS_BOUNDS_SCALE_INNER",
        boundsWidth: 1920,
        boundsHeight: 1080,
        positionX: 0,
        positionY: 0,
        cropLeft: 0,
        cropTop: 0,
      },
    });
  });

  it("uses the LIVE canvas from GetVideoSettings, not the config-writer constant", async () => {
    const backend = makeBackend();
    fake.handlers.GetVideoSettings = async () => ({
      baseWidth: 2560,
      baseHeight: 1440,
    });
    fake.handlers.SaveSourceScreenshot = async (data) => {
      writeSolidBmp(data!.imageFilePath as string, 4, 4, 180);
      return {};
    };
    await backend.configureSession();

    const fit = fake.callLog.find((c) => c.req === "SetSceneItemTransform");
    expect(fit?.data).toMatchObject({
      sceneItemTransform: { boundsWidth: 2560, boundsHeight: 1440 },
    });
  });

  it("falls back to the shared canvas constants when GetVideoSettings fails, and still fits", async () => {
    const backend = makeBackend();
    fake.handlers.GetVideoSettings = async () => {
      throw new Error("boom");
    };
    fake.handlers.SaveSourceScreenshot = async (data) => {
      writeSolidBmp(data!.imageFilePath as string, 4, 4, 180);
      return {};
    };
    await backend.configureSession();

    const fit = fake.callLog.find((c) => c.req === "SetSceneItemTransform");
    expect(fit?.data).toMatchObject({
      sceneItemTransform: {
        boundsWidth: MANAGED_CANVAS.width,
        boundsHeight: MANAGED_CANVAS.height,
      },
    });
  });

  it("a failing transform does not block the session (encoder still pinned)", async () => {
    const backend = makeBackend();
    fake.handlers.SetSceneItemTransform = async () => {
      throw new Error("nope");
    };
    fake.handlers.SaveSourceScreenshot = async (data) => {
      writeSolidBmp(data!.imageFilePath as string, 4, 4, 180);
      return {};
    };
    await backend.configureSession();
    const health = await backend.probe();
    expect(health.encoder).toBe("obs_x264");
  });
});

describe("configureSession — 音频通道兜底(没声音修复)", () => {
  function makeAudioBackend(
    desktopAudioDeviceId: string | null,
    micDeviceId: string | null = null,
  ) {
    return createManagedObsBackend({
      ensureProcess,
      recDir,
      clientFactory: () => fake,
      now,
      desktopAudioDeviceId,
      micDeviceId,
    });
  }
  function brightShot() {
    fake.handlers.SaveSourceScreenshot = async (data) => {
      writeSolidBmp(data!.imageFilePath as string, 4, 4, 180);
      return {};
    };
  }

  it("channel 1 already wired by the scene collection → creates NO extra audio input (no double audio)", async () => {
    brightShot();
    await makeAudioBackend("default").configureSession();
    const audioCreates = fake.callLog.filter(
      (c) =>
        c.req === "CreateInput" &&
        c.data?.["inputKind"] === "wasapi_output_capture",
    );
    expect(audioCreates).toHaveLength(0);
  });

  it("channel 1 EMPTY → repairs it by creating the desktop-audio input the same way the game capture is created", async () => {
    brightShot();
    fake.handlers.GetSpecialInputs = async () => ({ desktop1: null });
    await makeAudioBackend("default").configureSession();
    const audioCreate = fake.callLog.find(
      (c) =>
        c.req === "CreateInput" &&
        c.data?.["inputKind"] === "wasapi_output_capture",
    );
    expect(audioCreate?.data).toMatchObject({
      sceneName: "gladlog",
      inputSettings: { device_id: "default" },
    });
    // 必须可见:libobs 只混活跃树里的源,隐藏的场景项是静音的。
    expect(audioCreate?.data?.["sceneItemEnabled"]).toBeUndefined();
  });

  it("desktop audio set to 不录 (null) → never repairs, even with an empty channel", async () => {
    brightShot();
    fake.handlers.GetSpecialInputs = async () => ({ desktop1: null });
    await makeAudioBackend(null).configureSession();
    const audioCreates = fake.callLog.filter(
      (c) =>
        c.req === "CreateInput" &&
        c.data?.["inputKind"] === "wasapi_output_capture",
    );
    expect(audioCreates).toHaveLength(0);
  });

  it("mic requested but channel 3 empty → repairs the mic input too", async () => {
    brightShot();
    fake.handlers.GetSpecialInputs = async () => ({
      desktop1: "Desktop Audio",
      mic1: null,
    });
    await makeAudioBackend("default", "mic-endpoint-id").configureSession();
    const micCreate = fake.callLog.find(
      (c) =>
        c.req === "CreateInput" &&
        c.data?.["inputKind"] === "wasapi_input_capture",
    );
    expect(micCreate?.data).toMatchObject({
      inputSettings: { device_id: "mic-endpoint-id" },
    });
  });

  it("GetSpecialInputs unanswerable → does NOT guess (creates nothing)", async () => {
    brightShot();
    fake.handlers.GetSpecialInputs = async () => {
      throw new Error("boom");
    };
    await makeAudioBackend("default").configureSession();
    const audioCreates = fake.callLog.filter(
      (c) =>
        c.req === "CreateInput" &&
        c.data?.["inputKind"] === "wasapi_output_capture",
    );
    expect(audioCreates).toHaveLength(0);
  });

  it("caller that predates the prefs (undefined) keeps the old behaviour: no GetSpecialInputs at all", async () => {
    brightShot();
    await makeBackend().configureSession();
    expect(fake.callLog.some((c) => c.req === "GetSpecialInputs")).toBe(false);
  });
});

describe("configureSession + captureProbe — 黑帧判定进 sourceActive", () => {
  it("configureSession creates the game_capture input with the pinned settings", async () => {
    const backend = makeBackend();
    fake.handlers.SaveSourceScreenshot = async (data) => {
      writeSolidBmp(data!.imageFilePath as string, 4, 4, 0); // black
      return {};
    };
    await backend.configureSession();

    const create = fake.callLog.find((c) => c.req === "CreateInput");
    // 窗口模式按类名钩 WoW(不是 any_fullscreen:那个只钩前台窗口,而托管 OBS
    // 隐藏的主窗口会抢前台 —— Windows 真机 2026-11-12)
    expect(create?.data).toMatchObject({
      inputKind: "game_capture",
      inputSettings: {
        capture_mode: "window",
        window: "World of Warcraft:waApplication Window:Wow.exe",
        priority: 0,
        anti_cheat_hook: true,
      },
    });
    const health = await backend.probe();
    expect(health.encoder).toBe("obs_x264");
  });

  it("captureProbe calls SaveSourceScreenshot and a black screenshot flips sourceActive to false", async () => {
    const backend = makeBackend();
    fake.handlers.SaveSourceScreenshot = async (data) => {
      writeSolidBmp(data!.imageFilePath as string, 4, 4, 0); // all-black
      return {};
    };
    await backend.configureSession();

    const shotCall = fake.callLog.find((c) => c.req === "SaveSourceScreenshot");
    expect(shotCall).toBeDefined();

    const { black } = await backend.captureProbe();
    expect(black).toBe(true);
    const health = await backend.probe();
    expect(health.sourceActive).toBe(false);
  });

  it("captureProbe with a normal (bright) screenshot flips sourceActive to true", async () => {
    const backend = makeBackend();
    fake.handlers.SaveSourceScreenshot = async (data) => {
      writeSolidBmp(data!.imageFilePath as string, 4, 4, 180); // bright
      return {};
    };
    await backend.configureSession();

    const { black } = await backend.captureProbe();
    expect(black).toBe(false);
    const health = await backend.probe();
    expect(health.sourceActive).toBe(true);
  });

  it("re-entrancy: treats CreateInput's 'already exists' failure as success via GetInputSettings", async () => {
    // Review Important #3: reconnecting to a still-running managed OBS
    // instance hits this on every configureSession() after the first —
    // the game_capture input from the earlier connect() is still there.
    const backend = makeBackend();
    fake.handlers.CreateInput = async () => {
      throw new Error("already exists");
    };
    fake.handlers.GetInputSettings = async () => ({
      inputSettings: { capture_mode: "any_fullscreen" },
    });
    fake.handlers.SaveSourceScreenshot = async (data) => {
      writeSolidBmp(data!.imageFilePath as string, 4, 4, 180); // bright
      return {};
    };

    await backend.configureSession();

    const health = await backend.probe();
    expect(health.ready).toBe(true);
    expect(health.encoder).toBe("obs_x264");
    // The CreateInput failure was recovered — it must not linger as the
    // reported error once GetInputSettings confirms the input is fine.
    expect(health.lastError).toBeNull();

    const getCall = fake.callLog.find((c) => c.req === "GetInputSettings");
    expect(getCall?.data).toEqual({ inputName: "gladlog-capture" });
    // The probe screenshot still happens — configuration succeeded, capture
    // is fine, sourceActive should reflect the (bright) screenshot.
    const shotCall = fake.callLog.find((c) => c.req === "SaveSourceScreenshot");
    expect(shotCall).toBeDefined();
    expect(health.sourceActive).toBe(true);
  });

  it("re-entrancy: a genuine CreateInput failure (input truly doesn't exist and GetInputSettings also fails) stays unconfigured", async () => {
    const backend = makeBackend();
    fake.handlers.CreateInput = async () => {
      throw new Error("some real websocket error");
    };
    fake.handlers.GetInputSettings = async () => {
      throw new Error("no source was found by the name of gladlog-capture");
    };

    await backend.configureSession();

    const health = await backend.probe();
    expect(health.ready).toBe(false);
    expect(health.encoder).toBeNull();
    expect(health.lastError).toMatch(/GetInputSettings/);
  });
});

describe("listAudioDevices (managed-OBS prefs, 2026-09-04)", () => {
  it("每种 kind:建禁用的探针输入 → 查 device_id 列表 → 删探针;禁用项与空 id 过滤", async () => {
    fake.handlers.GetInputPropertiesListPropertyItems = async (data) => {
      const name = String(data?.["inputName"]);
      return name.endsWith("wasapi_output_capture")
        ? {
            propertyItems: [
              { itemName: "默认", itemValue: "default", itemEnabled: true },
              { itemName: "Speakers", itemValue: "{out}", itemEnabled: true },
              { itemName: "Gone", itemValue: "{gone}", itemEnabled: false },
            ],
          }
        : {
            propertyItems: [
              { itemName: "Mic", itemValue: "{mic}", itemEnabled: true },
              { itemName: "Empty", itemValue: "", itemEnabled: true },
            ],
          };
    };
    fake.handlers.RemoveInput = async () => ({});
    const b = makeBackend();
    const r = await b.listAudioDevices();
    expect(r).toEqual({
      output: [
        { id: "default", name: "默认" },
        { id: "{out}", name: "Speakers" },
      ],
      input: [{ id: "{mic}", name: "Mic" }],
    });
    const probeCreates = fake.callLog.filter(
      (c) =>
        c.req === "CreateInput" &&
        String(c.data?.["inputName"]).startsWith("gladlog-audio-probe-"),
    );
    expect(probeCreates).toHaveLength(2);
    for (const c of probeCreates) {
      expect(c.data).toMatchObject({
        sceneName: "gladlog",
        sceneItemEnabled: false,
      });
    }
    const removes = fake.callLog.filter((c) => c.req === "RemoveInput");
    expect(removes.map((c) => c.data?.["inputName"])).toEqual(
      probeCreates.map((c) => c.data?.["inputName"]),
    );
  });

  it("枚举失败 → 空列表,探针仍被删除,且不污染 probe().lastError", async () => {
    fake.handlers.GetInputPropertiesListPropertyItems = async () => {
      throw new Error("boom");
    };
    fake.handlers.RemoveInput = async () => ({});
    const b = makeBackend();
    await b.configureSession();
    const before = (await b.probe()).lastError;
    const r = await b.listAudioDevices();
    expect(r).toEqual({ output: [], input: [] });
    expect(fake.callLog.filter((c) => c.req === "RemoveInput")).toHaveLength(2);
    expect((await b.probe()).lastError).toBe(before);
  });

  it("(agy #4) 枚举期间落下的真实失败不会被枚举收尾抹掉", async () => {
    const b = makeBackend();
    await b.configureSession();
    fake.handlers.GetInputPropertiesListPropertyItems = async () => {
      // A concurrent, lastError-bearing call fails while enumeration is in
      // flight (captureProbe goes through callWithTimeout; markChapter is
      // deliberately silent and would not exercise this).
      fake.handlers.SaveSourceScreenshot = async () => {
        throw new Error("shot boom");
      };
      await b.captureProbe();
      return { propertyItems: [] };
    };
    fake.handlers.RemoveInput = async () => ({});
    await b.listAudioDevices();
    expect((await b.probe()).lastError).toMatch(/shot boom/);
  });

  it("(agy #1) 录制进行中 → 不建探针、不发任何 websocket 请求,直接空列表", async () => {
    fake.handlers.StartRecord = async () => {
      fake.emit("RecordStateChanged", {
        outputState: "OBS_WEBSOCKET_OUTPUT_STARTED",
        outputPath: "/rec/chunk1.mp4",
      });
      return {};
    };
    const b = makeBackend();
    await b.startContinuous();
    const callsBefore = fake.callLog.length;
    expect(await b.listAudioDevices()).toEqual({ output: [], input: [] });
    expect(fake.callLog.length).toBe(callsBefore);
  });
});

const order = (f: FakeManagedObsWs) =>
  f.callOrder.filter((c) => c.startsWith("call:"));

describe("ensureConnected — OBS 就绪等待(NotReady 207,2026-11-12 黑屏的根因)", () => {
  function makeBackendWithSleep() {
    return createManagedObsBackend({
      ensureProcess,
      recDir,
      clientFactory: () => fake,
      now,
      sleep: async (ms) => {
        nowMs += ms;
      },
    });
  }

  it("websocket 连上但 OBS 还没加载完(NotReady)时先等,就绪后才 CreateInput", async () => {
    let notReady = 3;
    fake.handlers.GetSceneList = async () => {
      if (notReady-- > 0)
        throw new Error("OBS is not ready to perform the request.");
      return { scenes: [] };
    };
    // every gated request answers NotReady until the poll has drained it
    const gated = (ok: Record<string, unknown>) => async () => {
      if (notReady >= 0)
        throw new Error("OBS is not ready to perform the request.");
      return ok;
    };
    fake.handlers.CreateInput = gated({ inputUuid: "u" });
    fake.handlers.GetInputSettings = gated({ inputSettings: {} });
    const backend = makeBackendWithSleep();
    await backend.configureSession();
    const order = fake.callOrder.filter((c) => c.startsWith("call:"));
    const lastPoll = order.lastIndexOf("call:GetSceneList");
    expect(lastPoll).toBeGreaterThanOrEqual(0);
    expect(order.indexOf("call:CreateInput")).toBeGreaterThan(lastPoll);
    expect((await backend.probe()).ready).toBe(true);
  });

  it("30 s 内一直 NotReady:不卡死,lastError 写明没就绪", async () => {
    fake.handlers.GetSceneList = async () => {
      throw new Error("OBS is not ready to perform the request.");
    };
    const notReady = async () => {
      throw new Error("OBS is not ready to perform the request.");
    };
    fake.handlers.CreateInput = notReady;
    fake.handlers.GetInputSettings = notReady;
    const backend = makeBackendWithSleep();
    await backend.configureSession();
    // polled every 500 ms for 30 s, then gave up and carried on
    const polls = fake.callOrder.filter((c) => c === "call:GetSceneList");
    expect(polls.length).toBeGreaterThanOrEqual(60);
    expect(polls.length).toBeLessThanOrEqual(62);
    const health = await backend.probe();
    expect(health.ready).toBe(false);
    expect(health.lastError).toBeTruthy();
    // the never-ready connection is dropped, not kept as "connected": the
    // next call goes back through ensureProcess and connects afresh
    expect(fake.disconnectCalls).toBe(1);
    expect(order(fake).includes("call:CreateInput")).toBe(false);
    fake.handlers.GetSceneList = async () => ({ scenes: [] });
    fake.handlers.CreateInput = async () => ({ inputUuid: "u" });
    fake.handlers.GetInputSettings = async () => ({ inputSettings: {} });
    await backend.configureSession();
    expect(fake.connectCalls).toHaveLength(2);
    expect(ensureProcess).toHaveBeenCalledTimes(2);
    expect((await backend.probe()).ready).toBe(true);
  });

  it("一个请求挂住也不会把 30 s 的等待拖长(每个请求的超时不超过剩余预算)", async () => {
    vi.useFakeTimers();
    const t0 = Date.now();
    fake.handlers.GetSceneList = async () => {
      if (Date.now() - t0 < 29_000)
        throw new Error("OBS is not ready to perform the request.");
      return new Promise(() => {}); // hangs
    };
    const backend = createManagedObsBackend({
      ensureProcess,
      recDir,
      clientFactory: () => fake,
      now: () => Date.now(),
    });
    let done = false;
    void backend.configureSession().then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(31_500);
    expect(done).toBe(true); // was 44.5 s with a fixed 15 s per request
  });

  it("配置与开录同时进来(启动装配 + onWowUp):只连一次,两边都等就绪,先建源再 StartRecord", async () => {
    let notReady = 3;
    let ready = false;
    fake.handlers.GetSceneList = async () => {
      if (notReady-- > 0)
        throw new Error("OBS is not ready to perform the request.");
      ready = true;
      return { scenes: [] };
    };
    const gated = (ok: Record<string, unknown>) => async () => {
      if (!ready) throw new Error("OBS is not ready to perform the request.");
      return ok;
    };
    fake.handlers.CreateInput = gated({ inputUuid: "u" });
    fake.handlers.GetInputSettings = gated({ inputSettings: {} });
    fake.handlers.StartRecord = async () => {
      if (!ready) throw new Error("OBS is not ready to perform the request.");
      fake.emit("RecordStateChanged", {
        outputActive: true,
        outputState: "OBS_WEBSOCKET_OUTPUT_STARTED",
        outputPath: join(recDir, "a.mp4"),
      });
      return {};
    };
    const backend = makeBackendWithSleep();
    await Promise.all([backend.configureSession(), backend.startContinuous()]);
    expect(fake.connectCalls).toHaveLength(1);
    const order = fake.callOrder.filter((c) => c.startsWith("call:"));
    const lastPoll = order.lastIndexOf("call:GetSceneList");
    expect(order.indexOf("call:CreateInput")).toBeGreaterThan(lastPoll);
    expect(order).toContain("call:StartRecord");
    expect(order.indexOf("call:StartRecord")).toBeGreaterThan(lastPoll);
  });

  it("就绪超时清理的 disconnect 还挂着时 shutdown:之后不再起新连接(shutdown 是终态,GH #213)", async () => {
    vi.useFakeTimers();
    const fakeA = new FakeManagedObsWs();
    fakeA.handlers.GetSceneList = async () => {
      throw new Error("OBS is not ready to perform the request.");
    };
    fakeA.disconnect = () => new Promise<void>(() => {}); // hangs
    const clients = [fakeA, fake];
    const backend = createManagedObsBackend({
      ensureProcess,
      recDir,
      clientFactory: () => clients.shift()!,
      now: () => Date.now(),
    });
    const first = backend.configureSession();
    await vi.advanceTimersByTimeAsync(30_500); // readiness timed out, cleanup's disconnect pending
    const down = backend.shutdown();
    await vi.advanceTimersByTimeAsync(2_000); // cleanup gives up on A
    await first;
    await down;
    await backend.configureSession();
    expect(clients).toHaveLength(1); // B never made
    expect(ensureProcess).toHaveBeenCalledTimes(1);
    expect((await backend.probe()).ready).toBe(false);
  });
});

// GH #213: shutdown() had no fence against a connect already in flight.
describe("shutdown 与在途连接(GH #213)", () => {
  it("进程查找还没回来时 shutdown:查找回来后不建连接、不开录,probe 不 ready", async () => {
    let resolveProc!: (v: { wsUrl: string; wsPassword: string }) => void;
    ensureProcess.mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolveProc = r;
        }),
    );
    let made = 0;
    const backend = createManagedObsBackend({
      ensureProcess,
      recDir,
      clientFactory: () => {
        made++;
        return fake;
      },
      now,
    });
    const start = backend.startContinuous();
    await vi.waitFor(() => expect(ensureProcess).toHaveBeenCalledTimes(1));
    await backend.shutdown();
    resolveProc({ wsUrl: "ws://127.0.0.1:4466", wsPassword: "pw" });
    await start;
    expect(made).toBe(0);
    expect(fake.connectCalls).toHaveLength(0);
    expect(order(fake)).not.toContain("call:StartRecord");
    expect((await backend.probe()).ready).toBe(false);
  });

  it("握手途中 shutdown:握手完成后这条连接被断开,迟到的事件不开分片", async () => {
    let finishHandshake!: () => void;
    fake.connect = async (url: string, password: string) => {
      fake.connectCalls.push({ url, password });
      await new Promise<void>((r) => {
        finishHandshake = r;
      });
    };
    const backend = makeBackend();
    const opened: string[] = [];
    backend.onChunkOpened((c) => opened.push(c.videoPath));
    const start = backend.startContinuous();
    await vi.waitFor(() => expect(fake.connectCalls).toHaveLength(1));
    await backend.shutdown();
    expect(fake.disconnectCalls).toBe(0); // shutdown skipped it: not connected yet
    finishHandshake();
    await start;
    expect(fake.disconnectCalls).toBe(1); // closed by the overtaken connect
    expect(order(fake)).not.toContain("call:StartRecord");
    fake.emit("RecordStateChanged", {
      outputState: "OBS_WEBSOCKET_OUTPUT_STARTED",
      outputPath: "/rec/late.mp4",
    });
    expect(opened).toEqual([]);
    expect((await backend.probe()).ready).toBe(false);
  });

  it("握手超时的连接被断开:之后才完成的握手不会留下没人关的 socket(复审 #1)", async () => {
    vi.useFakeTimers();
    fake.connect = async (url: string, password: string) => {
      fake.connectCalls.push({ url, password });
      await new Promise<void>(() => {}); // the handshake never answers in time
    };
    const backend = createManagedObsBackend({
      ensureProcess,
      recDir,
      clientFactory: () => fake,
      now: () => Date.now(),
    });
    const start = backend.startContinuous();
    await vi.advanceTimersByTimeAsync(15_500); // connect times out
    await start;
    expect(fake.disconnectCalls).toBe(1);
    expect((await backend.probe()).lastError).toBeTruthy();
    await backend.shutdown();
    expect((await backend.probe()).ready).toBe(false);
  });

  it("shutdown 后、旧的进程查找还挂着时再调:什么都不连(复审 #2;shutdown 是终态)", async () => {
    let resolveProc!: (v: { wsUrl: string; wsPassword: string }) => void;
    ensureProcess.mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolveProc = r;
        }),
    );
    const made: FakeManagedObsWs[] = [];
    const backend = createManagedObsBackend({
      ensureProcess,
      recDir,
      clientFactory: () => {
        const f = new FakeManagedObsWs();
        made.push(f);
        return f;
      },
      now,
    });
    const start = backend.startContinuous();
    await vi.waitFor(() => expect(ensureProcess).toHaveBeenCalledTimes(1));
    await backend.shutdown();
    await backend.configureSession(); // returns at once, no new lookup
    expect(ensureProcess).toHaveBeenCalledTimes(1);
    resolveProc({ wsUrl: "ws://127.0.0.1:4466", wsPassword: "pw" });
    await start;
    expect(made).toHaveLength(0);
    expect((await backend.probe()).ready).toBe(false);
  });

  it("shutdown 等 disconnect 期间迟到的分片事件不开新分片(复审 #3)", async () => {
    fake.handlers.StartRecord = async () => {
      fake.emit("RecordStateChanged", {
        outputState: "OBS_WEBSOCKET_OUTPUT_STARTED",
        outputPath: "/rec/chunk1.mp4",
      });
      return {};
    };
    const backend = makeBackend();
    const opened: string[] = [];
    backend.onChunkOpened((c) => opened.push(c.videoPath));
    await backend.startContinuous();
    expect(opened).toEqual(["/rec/chunk1.mp4"]);
    let releaseDisconnect!: () => void;
    fake.disconnect = async () => {
      fake.disconnectCalls++;
      await new Promise<void>((r) => {
        releaseDisconnect = r;
      });
    };
    const down = backend.shutdown();
    await vi.waitFor(() => expect(fake.disconnectCalls).toBe(1));
    fake.emit("RecordFileChanged", { newOutputPath: "/rec/late.mp4" });
    fake.emit("RecordStateChanged", {
      outputState: "OBS_WEBSOCKET_OUTPUT_STARTED",
      outputPath: "/rec/late2.mp4",
    });
    releaseDisconnect();
    await down;
    expect(opened).toEqual(["/rec/chunk1.mp4"]);
  });

  it("就绪轮询途中 shutdown:shutdown 断开了这条连接,轮询成功后不再断第二次(复审 #4)", async () => {
    let releaseReady!: () => void;
    fake.handlers.GetSceneList = () =>
      new Promise((r) => {
        releaseReady = () => r({ scenes: [] });
      });
    const backend = makeBackend();
    const conf = backend.configureSession();
    await vi.waitFor(() =>
      expect(order(fake)).toContain("call:GetSceneList"),
    );
    await backend.shutdown();
    expect(fake.disconnectCalls).toBe(1);
    releaseReady();
    await conf;
    expect(fake.disconnectCalls).toBe(1);
    expect(order(fake)).not.toContain("call:CreateInput");
    expect((await backend.probe()).ready).toBe(false);
  });

  it("shutdown 等 disconnect 时再调:不复用正在关的连接,也不另起新连接(复审二 #1)", async () => {
    const fakeA = new FakeManagedObsWs();
    let releaseReadyA!: () => void;
    fakeA.handlers.GetSceneList = () =>
      new Promise((r) => {
        releaseReadyA = () => r({ scenes: [] });
      });
    let releaseDisconnectA!: () => void;
    fakeA.disconnect = async () => {
      fakeA.disconnectCalls++;
      await new Promise<void>((r) => {
        releaseDisconnectA = r;
      });
    };
    const clients = [fakeA, fake];
    const backend = createManagedObsBackend({
      ensureProcess,
      recDir,
      clientFactory: () => clients.shift()!,
      now,
    });
    const first = backend.configureSession();
    await vi.waitFor(() =>
      expect(order(fakeA)).toContain("call:GetSceneList"),
    );
    const down = backend.shutdown();
    await vi.waitFor(() => expect(fakeA.disconnectCalls).toBe(1));
    await backend.configureSession(); // while A is still closing
    expect(order(fakeA)).not.toContain("call:CreateInput");
    expect(clients).toHaveLength(1); // no second client
    expect(ensureProcess).toHaveBeenCalledTimes(1);
    releaseReadyA();
    await first;
    releaseDisconnectA();
    await down;
    expect(fakeA.disconnectCalls).toBe(1);
    expect(order(fakeA)).not.toContain("call:CreateInput");
    expect((await backend.probe()).ready).toBe(false);
  });

  it("就绪轮询失败的收尾在 shutdown 之后:不重复断开(复审二 #2)", async () => {
    vi.useFakeTimers();
    fake.handlers.GetSceneList = async () => {
      throw new Error("OBS is not ready to perform the request.");
    };
    const backend = createManagedObsBackend({
      ensureProcess,
      recDir,
      clientFactory: () => fake,
      now: () => Date.now(),
    });
    const conf = backend.configureSession();
    await vi.advanceTimersByTimeAsync(29_000);
    let releaseDisconnect!: () => void;
    fake.disconnect = async () => {
      fake.disconnectCalls++;
      await new Promise<void>((r) => {
        releaseDisconnect = r;
      });
    };
    const down = backend.shutdown();
    await vi.advanceTimersByTimeAsync(2_000); // the poll reaches its deadline
    await conf;
    releaseDisconnect();
    await down;
    expect(fake.disconnectCalls).toBe(1);
  });

  it("被 shutdown 丢下的连接,就绪轮询到期时不再写 lastError(复审二 #3)", async () => {
    vi.useFakeTimers();
    fake.handlers.GetSceneList = () => new Promise(() => {}); // hangs
    const backend = createManagedObsBackend({
      ensureProcess,
      recDir,
      clientFactory: () => fake,
      now: () => Date.now(),
    });
    const first = backend.configureSession();
    await vi.advanceTimersByTimeAsync(20_000); // mid-poll
    await backend.shutdown();
    const before = (await backend.probe()).lastError;
    await vi.advanceTimersByTimeAsync(12_000); // the poll hits its deadline
    await first;
    expect((await backend.probe()).lastError).toBe(before);
  });

  it("配置途中 shutdown:配置的后半段不把会话标成配好、不跑截图探针,probe 报 disposed(复审四)", async () => {
    let releaseItem!: () => void;
    fake.handlers.GetSceneItemId = () =>
      new Promise((r) => {
        releaseItem = () => r({ sceneItemId: 7 });
      });
    const backend = makeBackend();
    const conf = backend.configureSession();
    await vi.waitFor(() =>
      expect(order(fake)).toContain("call:GetSceneItemId"),
    );
    await backend.shutdown();
    releaseItem();
    await conf;
    expect(order(fake)).not.toContain("call:SaveSourceScreenshot");
    const health = await backend.probe();
    expect(health.disposed).toBe(true);
    expect(health.ready).toBe(false);
    expect(health.encoder).toBeNull();
  });

  it("shutdown 之后每个入口都不再连 OBS(shutdown 是终态;复审三 #1)", async () => {
    const backend = makeBackend();
    await backend.configureSession();
    expect((await backend.probe()).ready).toBe(true);
    // a start issued in the same turn as the shutdown
    const start = backend.startContinuous();
    await backend.shutdown();
    await start;
    await backend.configureSession();
    await backend.startContinuous();
    expect(await backend.splitChunk()).toBeNull();
    expect(fake.connectCalls).toHaveLength(1);
    expect(order(fake)).not.toContain("call:StartRecord");
    expect((await backend.probe()).ready).toBe(false);
  });
});
