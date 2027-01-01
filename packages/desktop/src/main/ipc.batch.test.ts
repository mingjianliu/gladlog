import { EventEmitter } from "node:events";

import { describe, expect, it, vi } from "vitest";

const handlers = vi.hoisted(
  () => new Map<string, (...a: unknown[]) => unknown>(),
);
vi.mock("electron", () => ({
  ipcMain: {
    handle: (ch: string, fn: (...a: unknown[]) => unknown) =>
      handlers.set(ch, fn),
  },
  app: { getPath: () => "/tmp", getVersion: () => "0.0.0" },
  dialog: {},
  shell: {},
}));

import { createBatchOwnership } from "./batchOwnership";
import { registerIpc } from "./ipc";

// 批量驱动住在页面里:页面没了,批量也就没了,它的对局不能一直被它占着。

function setup() {
  const ownership = createBatchOwnership();
  const analysis = {
    run: vi.fn(async () => true),
    deepen: vi.fn(async () => {}),
    idle: vi.fn(async () => true),
  };
  const compare = { run: vi.fn(async () => "saved") };
  const sender = new EventEmitter();
  const window = { webContents: sender };
  const getWindow = () => window;
  registerIpc({ ownership, analysis, compare, getWindow } as never);
  const from =
    (who: EventEmitter, senderFrame: object | null = {}) =>
    (ch: string, ...a: unknown[]) =>
      handlers.get(`gladlog:${ch}`)!({ sender: who, senderFrame }, ...a);
  const asked = () =>
    [analysis.run, analysis.deepen, analysis.idle, compare.run].map(
      (f) => f.mock.calls.length,
    );
  return { ownership, sender, window, from, send: from(sender), asked };
}
const listeners = (e: EventEmitter) =>
  e.eventNames().reduce((n, name) => n + e.listenerCount(name), 0);

describe("批量的归属和页面的生死", () => {
  it.each(["destroyed", "render-process-gone", "did-navigate"])(
    "%s:当作取消,不留监听",
    (event) => {
      const { ownership, sender, send } = setup();
      const id = send("batch:begin", ["a", "b"]);
      send("batch:settle", id, ["a"]);
      sender.emit(event);
      expect([ownership.hold("a"), ownership.hold("b")]).toEqual([
        null,
        "stopped",
      ]);
      expect(listeners(sender)).toBe(0);
    },
  );

  it("正常结束之后页面再没:不算取消;连着两批也只听一份;在跑时再开的拒绝", () => {
    const { ownership, sender, send } = setup();
    const first = send("batch:begin", ["a"]);
    const one = listeners(sender);
    send("batch:end", first, false);
    expect(listeners(sender)).toBe(0);
    const last = send("batch:begin", ["b"]);
    expect(send("batch:begin", ["c"])).toBeNull();
    expect([ownership.hold("b"), ownership.hold("c")]).toEqual(["batch", null]);
    expect(listeners(sender)).toBe(one);
    send("batch:own", last, ["b2"], "b");
    expect(ownership.hold("b2")).toBe("batch");
    send("batch:end", last, false);
    sender.emit("destroyed");
    expect(ownership.hold("b")).toBeNull();
  });

  it("只认应用的窗口:别的窗口开不出批量,换了新窗口才认新的", () => {
    const { ownership, sender, window, from, send } = setup();
    const next = new EventEmitter();
    expect(from(next)("batch:begin", ["a"])).toBeNull();
    expect(ownership.hold("a")).toBeNull();
    send("batch:begin", ["a"]);
    expect(from(next)("batch:begin", ["b"])).toBeNull();
    expect(ownership.hold("a")).toBe("batch");
    sender.emit("destroyed");
    window.webContents = next;
    expect(send("batch:begin", ["a"])).toBeNull();
    expect(from(next)("batch:begin", ["a"])).toEqual(expect.any(Number));
  });

  it("没有能从页面停掉分析或对比的消息:批量的取消只有结束这一条", () => {
    setup();
    expect([...handlers.keys()].filter((c) => c.endsWith(":cancel"))).toEqual([
      "gladlog:chat:cancel",
    ]);
  });
});

// 第 6 单复审 t6r4:旧页面、旧批量迟到的消息一条都不算数
describe("批量的消息认代号,也认窗口", () => {
  const askAll = async (
    send: (ch: string, ...a: unknown[]) => unknown,
    id: unknown,
  ) => [
    await send("analysis:run", {}, { id, skipAnalyzed: true }),
    await send("analysis:deepen", {}, id),
    await send("analysis:idle", "a", id),
    await send("compare:run", {}, { id, again: false }),
  ];
  const REFUSED = [false, undefined, false, "stopped"];

  it("这一批、这个窗口的:照办", async () => {
    const { send, asked } = setup();
    const id = send("batch:begin", ["a"]);
    expect(await askAll(send, id)).toEqual([true, undefined, true, "saved"]);
    expect(asked()).toEqual([1, 1, 1, 1]);
  });

  it("页面没了、上一批的代号、别的窗口、没有代号:什么都不起", async () => {
    const { sender, from, send, asked } = setup();
    const old = send("batch:begin", ["a"]);
    sender.emit("did-navigate");
    expect(await askAll(send, old)).toEqual(REFUSED);
    const id = send("batch:begin", ["a"]);
    for (const [who, what] of [
      [send, old],
      [send, undefined],
      [from(new EventEmitter()), id],
      [from(sender, null), id],
    ] as const)
      if (what !== undefined) expect(await askAll(who, what)).toEqual(REFUSED);
      else
        expect(await who("compare:run", {}, { again: false })).toBe("stopped");
    expect(asked()).toEqual([0, 0, 0, 0]);
  });

  it("旧的占有、落定、结束动不了新的一批;没了的页面开不出批量", () => {
    const { ownership, sender, from, send } = setup();
    const old = send("batch:begin", ["a"]);
    send("batch:end", old, false);
    const id = send("batch:begin", ["a", "b"]);
    const gone = from(sender, null);
    send("batch:own", old, ["x"], "a");
    send("batch:settle", old, ["a"]);
    send("batch:end", old, true);
    gone("batch:settle", id, ["a"]);
    gone("batch:end", id, true);
    expect(gone("batch:begin", ["z"])).toBeNull();
    expect(["a", "b", "x", "z"].map(ownership.hold)).toEqual([
      "batch",
      "batch",
      null,
      null,
    ]);
  });

  it("没了的页面自己想要的深挖和对比:不起;它点过的照做", async () => {
    const { sender, from, asked } = setup();
    const gone = from(sender, null);
    await gone("analysis:deepen", {});
    expect(await gone("compare:run", { autoTriggered: true })).toBe("refused");
    expect(asked()).toEqual([0, 0, 0, 0]);
    await gone("analysis:run", {});
    await gone("compare:run", {});
    expect(asked()).toEqual([1, 0, 0, 1]);
  });
});
