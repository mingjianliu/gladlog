import { describe, expect, it, vi } from "vitest";

import { createBatchOwnership } from "./batchOwnership";

/** The index, or the part of it that is there. */
const ROUNDS = ["r1", "r2", "r3"];
const lobbies = () => new Map(ROUNDS.map((r) => [r, { lobbyId: "r1" }]));
const roundsOf = (id: string) => (id === "r1" ? ROUNDS : [id]);

describe("批量的归属", () => {
  it("一开始就拥有整场单排的每一轮;落定一轮放一轮", () => {
    const o = createBatchOwnership({ lobbies, roundsOf });
    o.begin(["r1", "m"]);
    const holds = () => ["r1", "r2", "r3", "m", "x"].map((id) => o.hold(id));
    expect(holds()).toEqual(["batch", "batch", "batch", "batch", null]);
    o.settle(["r2"]);
    expect(holds()).toEqual(["batch", null, "batch", "batch", null]);
    o.end(true);
    expect(holds()).toEqual(["stopped", null, "stopped", "stopped", null]);
    o.end(false); // nothing left to end
    expect(holds()).toEqual(["stopped", null, "stopped", "stopped", null]);
    o.begin(["m"]);
    o.end(false);
    expect(o.hold("m")).toBeNull();
    expect(o.hold("r1")).toBe("stopped");
  });

  it("点分析放开这一场,失败记录也清;点对比只清对比的失败", () => {
    const o = createBatchOwnership();
    const may = () =>
      (["dive", "compare"] as const).map((s) => o.mayAuto("m", s, "zh"));
    o.ended("m", "dive", "zh", false);
    o.ended("m", "compare", "zh", false);
    o.ended("m2", "dive", "zh", false);
    expect(may()).toEqual([false, false]);
    expect(o.mayAuto("m", "dive", "en")).toBe(true);
    o.clicked("m", "compare");
    expect(may()).toEqual([false, true]);
    o.ended("m", "compare", "zh", false);
    o.clicked("m", "analysis");
    expect(may()).toEqual([true, true]);
    expect(o.mayAuto("m2", "dive", "zh")).toBe(false);
  });

  it("批量付过的一步,落定之后同一批里页面也不再起;新的分析另算一次深挖", () => {
    const o = createBatchOwnership();
    const id = o.begin(["m", "other"]);
    for (const step of ["dive", "compare"] as const)
      o.batchPermit(id, "m", step, "zh").sent!();
    o.settle(["m"]);
    expect(o.mayAuto("m", "dive", "zh")).toBe(false);
    o.clicked("m", "analysis");
    expect(o.mayAuto("m", "dive", "zh")).toBe(true);
    expect(o.mayAuto("m", "compare", "zh")).toBe(false);
    o.end(false);
    expect(o.mayAuto("m", "compare", "zh")).toBe(true);
  });

  it("批量要的一步:是它的、还没落定、没付过,才准;每种语言各算各的", () => {
    const o = createBatchOwnership({ lobbies, roundsOf });
    const admits = (id: string, lang: "zh" | "en" = "zh") =>
      o.admits(id, "analysis", lang);
    expect(admits("m")).toBe(false); // no batch
    const id = o.begin(["m", "m", "r1"]);
    expect(["m", "r2", "x"].map((u) => admits(u))).toEqual([true, true, false]);
    const first = o.batchPermit(id, "m", "analysis", "zh");
    expect([first.may(), admits("m")]).toEqual([true, true]);
    first.sent!();
    expect([admits("m"), admits("m", "en")]).toEqual([false, true]);
    expect(first.may()).toBe(true); // its repair
    expect(o.admits("m", "dive", "zh")).toBe(true);
    o.settle(["m", "r2"]);
    o.own(["m"], "m"); // said before, arriving again
    expect(admits("m", "en")).toBe(false);
    o.own(["r1", "r2", "r3"], "r1");
    o.settle(["r2"]);
    o.own(["r1", "r2", "r3"], "r1");
    expect(["r2", "r3"].map((u) => admits(u))).toEqual([false, true]);
    o.end(false);
    // what its work set off later is no step of the next one
    o.begin(["m"]);
    first.sent!();
    expect(admits("m")).toBe(true);
  });

  it("等别人:做完、到时限、批量结束,哪个先到都不留定时器", async () => {
    vi.useFakeTimers();
    try {
      const o = createBatchOwnership();
      o.begin(["m"]);
      const until = Date.now() + 1_000;
      const wait = (work: Promise<unknown>) => o.waitFor(work, until, o.over());
      expect(await wait(Promise.reject(new Error("x")))).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
      const late = wait(new Promise(() => {}));
      await vi.advanceTimersByTimeAsync(1_000);
      expect(await late).toBe(false);
      const over = o.over();
      const cut = o.waitFor(new Promise(() => {}), Date.now() + 1_000, over);
      o.end(true);
      expect(await cut).toBe(false);
      expect(await o.waitFor(Promise.resolve(), until, over)).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("索引里没有的单排:读到它之前,认不出的轮次都算它的;点过的那一轮放开", () => {
    let known = new Map<string, { lobbyId: string }>();
    const o = createBatchOwnership({
      lobbies: () => known,
      roundsOf: (id) => (id !== "r1" ? [id] : known.size === 0 ? null : ROUNDS),
      listed: (id) => ["r1", "m", "x1"].includes(id),
    });
    o.begin(["r1"]);
    expect(["r2", "r3", "m"].map(o.hold)).toEqual(["batch", "batch", null]);
    o.end(true); // never read
    expect(["r1", "r2", "r3", "m"].map(o.hold)).toEqual([
      "stopped",
      "stopped",
      "stopped",
      null,
    ]);
    o.clicked("r3", "compare");
    expect(["r2", "r3"].map(o.hold)).toEqual(["stopped", null]);
    // the index names them: another lobby's round was never this one's
    known = new Map([...lobbies(), ["x2", { lobbyId: "x1" }] as const]);
    expect(["r2", "r3", "x2"].map(o.hold)).toEqual(["stopped", null, null]);
    o.begin(["r1"]);
    o.end(false);
    expect(["r1", "r2", "r3"].map(o.hold)).toEqual([null, null, null]);
  });

  it("取消之后才读完的单排:不再听它的,轮次照样不放开;读不出来的一场不再占着别人", () => {
    const o = createBatchOwnership({
      roundsOf: () => null,
      listed: (id) => id === "r1" || id === "s1",
    });
    o.begin(["r1", "s1"]);
    o.end(true);
    o.own(["r1", "r2"], "r1"); // the driver was still at it
    expect(o.hold("r2")).toBe("stopped");
    const p = createBatchOwnership({
      roundsOf: () => null,
      listed: (id) => id === "s1",
    });
    p.begin(["s1"]);
    expect(p.hold("other")).toBe("batch");
    p.settle(["s1"]);
    expect(p.hold("other")).toBeNull();
  });

  it("上一批读过、索引还没有的单排:下一批没读到它就取消,轮次照样停住", () => {
    const o = createBatchOwnership({
      roundsOf: () => null,
      listed: (id) => id === "r1",
    });
    o.begin(["r1"]);
    o.own(["r1", "r2"], "r1");
    o.end(false);
    expect(o.hold("r2")).toBeNull();
    o.begin(["r1"]);
    expect(o.hold("r2")).toBe("batch");
    o.end(true);
    expect(o.hold("r2")).toBe("stopped");
  });

  it("页面的许可:发出去才记账,记在那一刻的批量上,之后每次都再问归属", () => {
    const o = createBatchOwnership();
    const before = o.permit("m", "compare", "zh");
    expect(before.may()).toBe(true);
    o.begin(["m", "n"]);
    expect(before.may()).toBe(false);
    expect(before.refused).toBe(true);
    o.settle(["m"]);
    const first = o.permit("m", "compare", "zh");
    expect([first.may(), first.may()]).toEqual([true, true]);
    // asked, but nothing has gone out: nobody has paid
    expect(o.permit("m", "compare", "zh").may()).toBe(true);
    first.sent!();
    expect(first.may()).toBe(true); // its repair
    expect(o.permit("m", "compare", "zh").may()).toBe(false);
    expect(o.permit("m", "compare", "en").may()).toBe(true);
  });

  it("问的时候没有批量,发的时候有:算这一批的", () => {
    const o = createBatchOwnership();
    const early = o.permit("m", "compare", "zh");
    expect(early.may()).toBe(true);
    o.begin(["n"]);
    early.sent!();
    expect(o.permit("m", "compare", "zh").may()).toBe(false);
  });

  it("批量的许可:取消就没了,下一批、点击都不会让它回来;正常结束的还在", () => {
    const o = createBatchOwnership();
    const first = o.begin(["m"]);
    const done = o.batchPermit(first, "m", "analysis", "zh");
    o.end(false);
    const second = o.begin(["m"]);
    expect(second).not.toBe(first);
    const cut = o.batchPermit(second, "m", "analysis", "zh");
    expect(cut.may()).toBe(true);
    o.end(true);
    o.clicked("m", "analysis");
    o.begin(["m"]);
    expect([done.may(), cut.may()]).toEqual([true, false]);
  });

  it("没人点、也不是批量引起的事:取消之后不做,点过或开了下一批再做", () => {
    const o = createBatchOwnership();
    const atStart = o.unasked();
    expect(atStart.may()).toBe(true);
    o.begin(["m"]);
    o.end(true);
    expect([atStart.may(), o.unasked().may()]).toEqual([false, false]);
    o.clicked("x", "compare");
    expect([atStart.may(), o.unasked().may()]).toEqual([false, true]);
    o.begin(["m"]);
    o.end(true);
    o.begin(["m"]);
    expect(o.unasked().may()).toBe(true);
  });
});
