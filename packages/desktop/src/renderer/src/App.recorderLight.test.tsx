// @vitest-environment jsdom
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { StoredMatchMeta } from "../../main/matchStore";
import App from "./App";
import { bridge } from "./bridge";
import { matchWasRecorded, recorderLight } from "./recorderLight";

vi.mock("./bridge");

type Status = {
  enabled: boolean;
  connected: boolean;
  recording: boolean;
  lastError: string | null;
  sourceActive?: boolean | null;
  startFailed?: boolean;
};

function mountWith(status: Status) {
  let pushStatus: ((s: Status) => void) | null = null;
  const stored: Array<(m: StoredMatchMeta) => void> = [];
  (bridge as unknown as ReturnType<typeof vi.fn>).mockReturnValue({
    matches: {
      page: vi.fn().mockResolvedValue([]),
      get: vi.fn().mockResolvedValue(null),
      list: vi.fn(),
    },
    logs: {
      onMatchStored: (cb: (m: StoredMatchMeta) => void) => {
        stored.push(cb);
        return () => {};
      },
    },
    settings: { get: vi.fn().mockResolvedValue({ wowDirectory: "/wow" }) },
    recorder: {
      getStatus: vi.fn().mockResolvedValue(status),
      onStatus: vi.fn((cb: (s: Status) => void) => {
        pushStatus = cb;
        return () => {};
      }),
    },
  });
  const view = render(<App />);
  return {
    ...view,
    push: (s: Status) => act(() => pushStatus!(s)),
    // the app subscribes to onMatchStored more than once (the list, the
    // recorder): deliver to every subscriber, as main's broadcast does
    store: (m: StoredMatchMeta) => act(() => stored.forEach((cb) => cb(m))),
  };
}

/** a match the live watcher stored (`live: true`); `live` false = an
 * import / backfill */
const meta = (
  startTime: number,
  endTime: number,
  live = true,
): StoredMatchMeta =>
  ({
    ...(live ? { live: true } : {}),
    id: `m${startTime}`,
    kind: "match",
    bracket: "3v3",
    zoneId: "1505",
    startTime,
    endTime,
    result: "win",
    storedAt: 1,
    teams: [],
  }) as unknown as StoredMatchMeta;

const OFF: Status = {
  enabled: false,
  connected: false,
  recording: false,
  lastError: null,
};
const READY: Status = {
  enabled: true,
  connected: true,
  recording: false,
  lastError: null,
};
const REC: Status = { ...READY, recording: true };
const DOWN: Status = {
  enabled: true,
  connected: false,
  recording: false,
  lastError: null,
};

beforeEach(() => vi.clearAllMocks());

describe("recorderLight(T580)", () => {
  it("每种状态一个灯", () => {
    expect(recorderLight(OFF)).toBe("off");
    expect(recorderLight(READY)).toBe("ready");
    expect(recorderLight(REC)).toBe("recording");
    expect(recorderLight(DOWN)).toBe("notConnected");
    expect(recorderLight({ ...READY, sourceActive: false })).toBe("noPicture");
    expect(recorderLight({ ...READY, sourceActive: null })).toBe("ready");
    // a black frame while recording still shows (review T580-1 #2)
    expect(recorderLight({ ...REC, sourceActive: false })).toBe("noPicture");
    expect(recorderLight({ ...REC, sourceActive: true })).toBe("recording");
    // reachable, but the latest start failed (review #1 / #3)
    const failed: Status = {
      ...READY,
      lastError: "encoder failed",
      startFailed: true,
    };
    expect(recorderLight(failed)).toBe("startFailed");
    // an old diagnostic alone is not a failure
    const oldDiag: Status = { ...READY, lastError: "old" };
    expect(recorderLight(oldDiag)).toBe("ready");
  });

  it("matchWasRecorded:录制区间与对局重叠(含 30 s 宽限)才算录了", () => {
    expect(
      matchWasRecorded(100_000, 400_000, [[90_000, 410_000]], 500_000),
    ).toBe(true);
    expect(matchWasRecorded(100_000, 400_000, [[300_000, null]], 500_000)).toBe(
      true,
    );
    expect(matchWasRecorded(100_000, 400_000, [[420_000, null]], 500_000)).toBe(
      true,
    ); // within 30 s
    expect(matchWasRecorded(100_000, 400_000, [[440_000, null]], 500_000)).toBe(
      false,
    );
    expect(matchWasRecorded(100_000, 400_000, [[0, 60_000]], 500_000)).toBe(
      false,
    );
    expect(matchWasRecorded(100_000, 400_000, [], 500_000)).toBe(false);
  });
});

describe("App 顶栏录像灯", () => {
  it("没连上 → 红灯「未连接」;连上 → 绿灯;点它进设置页", async () => {
    const v = mountWith(DOWN);
    const light = await screen.findByTestId("rec-light");
    expect(light.className).toContain("rec-light-bad");
    expect(light.textContent).toContain("未连接");
    v.push(READY);
    expect(screen.getByTestId("rec-light").className).toContain("rec-light-ok");
    v.push({ ...READY, sourceActive: false });
    expect(screen.getByTestId("rec-light").className).toContain(
      "rec-light-warn",
    );
    fireEvent.click(screen.getByTestId("rec-light"));
    await waitFor(() =>
      expect(
        document.querySelector("[data-testid=settings-panel]"),
      ).toBeTruthy(),
    );
  });

  it("没开自动录像 → 灰灯「未启用」,不出任何横幅", async () => {
    const v = mountWith(OFF);
    const light = await screen.findByTestId("rec-light");
    expect(light.className).toContain("rec-light-off");
    const now = Date.now();
    v.store(meta(now - 300_000, now));
    expect(screen.queryByTestId("rec-unrecorded")).toBeNull();
  });
});

describe("App「打了没录」横幅", () => {
  it("开着自动录像、整场没录 → 横幅;点「知道了」收起", async () => {
    const v = mountWith(READY);
    await screen.findByTestId("rec-light");
    const now = Date.now();
    v.store(meta(now - 300_000, now + 1));
    expect(screen.getByTestId("rec-unrecorded").textContent).toContain(
      "没有录像",
    );
    fireEvent.click(
      screen.getByTestId("rec-unrecorded").querySelector("button")!,
    );
    expect(screen.queryByTestId("rec-unrecorded")).toBeNull();
  });

  it("这场录了 → 不出;下一场录了会收起上一场的横幅", async () => {
    const v = mountWith(READY);
    await screen.findByTestId("rec-light");
    const t0 = Date.now();
    v.store(meta(t0 - 300_000, t0 + 1)); // not recorded
    expect(screen.getByTestId("rec-unrecorded")).toBeTruthy();
    v.push(REC);
    v.push(READY);
    const t1 = Date.now();
    v.store(meta(t1 - 1_000, t1 + 1)); // overlaps the recording span
    expect(screen.queryByTestId("rec-unrecorded")).toBeNull();
  });

  it("导入的对局(没有 live)不算,哪怕是窗口开着时导入的(review #4)", async () => {
    const v = mountWith(READY);
    await screen.findByTestId("rec-light");
    const now = Date.now();
    v.store(meta(now - 300_000, now + 1, false));
    expect(screen.queryByTestId("rec-unrecorded")).toBeNull();
  });

  it("打开应用之前结束的对局(导入、补读旧日志)不算", async () => {
    const v = mountWith(READY);
    await screen.findByTestId("rec-light");
    v.store(meta(Date.now() - 3_600_000, Date.now() - 3_000_000));
    expect(screen.queryByTestId("rec-unrecorded")).toBeNull();
  });
});
