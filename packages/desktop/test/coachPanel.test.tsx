// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { StoredMatchMeta } from "../src/main/matchStore";
import App from "../src/renderer/src/App";
import type {
  CoachAsk,
  CoachConversationView,
  CoachProgress,
  CoachTurn,
} from "../src/shared/globalCoach";

// The report itself is not under test: what it is asked to show is.
const reports: { kind: string; round?: number; seek: unknown }[] = [];
vi.mock("../src/renderer/src/report/components/MatchReport", () => ({
  MatchReport: (p: { externalSeek?: unknown }) => {
    reports.push({ kind: "match", seek: p.externalSeek });
    return <div data-testid="report">report</div>;
  },
}));

const T = new Date(2027, 0, 1, 15, 17).getTime();
const meta = (id: string, startTime: number, kind = "shuffle"): StoredMatchMeta =>
  ({ id, kind, bracket: kind === "shuffle" ? "Rated Solo Shuffle" : "3v3", zoneId: "1", startTime, endTime: startTime + 1000, result: "win", storedAt: 1 }) as StoredMatchMeta;
const METAS = [meta("s1", T), meta("a1", T - 86_400_000, "match")];
const ROUND = (matchId: string, roundIndex: number, roundsInMatch: number, at: number, spec: string) => ({
  roundId: `${matchId}-${roundIndex}`, matchId, roundIndex, roundsInMatch, matchStartMs: at, spec,
});
const turn = (o: Partial<CoachTurn> = {}): CoachTurn => ({
  id: "t1", askedAt: T, question: "{p1} 的控制被我打破了几次？", scope: { kind: "last", n: 10 },
  status: "done", backend: "codex", model: "m",
  answer: "**3 次**，都是 {p1}(Fire Mage) 的 Dragon's Breath。{p9} 不算。",
  moments: [
    { r: 2, tS: 91.97, label: "Holy Fire 打破 Polymorph" },
    { r: 2, tS: 15.1, label: "Holy Fire 打破 Fear" },
    { r: 3, tS: 13, label: "在 3v3 里" },
    { r: 4, tS: 5, label: "已经删掉的那场" },
  ],
  coverage: { matches: 10, rounds: 55, logMatches: 10, missing: 2 },
  ...o,
});
const conversation = (o: Partial<CoachConversationView> = {}): CoachConversationView => ({
  v: 1, id: "c1", title: "打破了几次", createdAt: T, updatedAt: Date.now(), lang: "zh",
  ledger: {
    rounds: [
      ROUND("s1", 0, 6, T, "Holy Priest"),
      ROUND("s1", 4, 6, T, "Holy Priest"),
      ROUND("a1", 0, 1, T - 86_400_000, "Mistweaver Monk"),
      ROUND("gone", 1, 6, T - 9 * 86_400_000, "Restoration Druid"),
    ],
    players: [{ name: "Mooncaster-Area52", spec: "Fire Mage" }],
    me: ["Me"],
  },
  turns: [turn()],
  ...o,
});

let coach: {
  asked: CoachAsk[];
  stored: Map<string, CoachConversationView>;
  change(c: CoachConversationView): void;
  progress(p: CoachProgress): void;
  result: unknown;
  ok: boolean;
  stop: ReturnType<typeof vi.fn>;
  removed: string[];
};
beforeEach(() => {
  reports.length = 0;
  let onChange = (_: CoachConversationView) => {};
  let onProgress = (_: CoachProgress) => {};
  const stored = new Map<string, CoachConversationView>();
  coach = {
    asked: [], stored, removed: [], ok: true, stop: vi.fn(async () => {}),
    result: { status: "started", id: "c1", turnId: "t1" },
    change: (c) => act(() => { stored.set(c.id, c); onChange(c); }),
    progress: (p) => act(() => onProgress(p)),
  };
  const round = (i: number) => ({ id: `s1-${i}`, startTime: T, endTime: T + 1000, units: {}, sequenceNumber: i });
  (window as unknown as { __gladlogFixture: unknown }).__gladlogFixture = {
    settings: { get: async () => ({ wowDirectory: "/w", language: "zh", aiModels: {}, aiBackend: "codex" }), save: async (x: object) => x },
    app: { getVersion: async () => "1", openExternal: async () => {} },
    matches: {
      page: async () => METAS,
      list: async () => METAS,
      get: async (id: string) =>
        id === "s1"
          ? { kind: "shuffle", data: { kind: "shuffle", result: "win", rounds: [0, 1, 2, 3, 4, 5].map(round) } }
          : { kind: "match", data: round(0) },
    },
    logs: { onMatchStored: () => () => {}, onImportProgress: () => () => {} },
    analysis: { listAnalyzed: async () => [] },
    coach: {
      available: async () => coach.ok,
      list: async () => [...stored.values()].map((c) => ({ id: c.id, title: c.title, updatedAt: c.updatedAt, scope: c.turns.at(-1)!.scope })),
      get: async (id: string) => stored.get(id) ?? null,
      remove: async (id: string) => { coach.removed.push(id); stored.delete(id); },
      ask: async (i: CoachAsk) => { coach.asked.push(i); return coach.result; },
      stop: () => coach.stop(),
      onChange: (f: typeof onChange) => { onChange = f; return () => {}; },
      onProgress: (f: typeof onProgress) => { onProgress = f; return () => {}; },
    },
  };
});
afterEach(cleanup);

const button = () => screen.queryByRole("button", { name: /^问教练/ });
const panel = () => screen.queryByRole("region", { name: "教练" });
const input = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "问教练" });
const tab = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const start = async () => {
  render(<App />);
  await screen.findByTestId("report");
  fireEvent.click(button()!);
};
const showAnswer = async (c = conversation()) => {
  coach.stored.set(c.id, c);
  await start();
  fireEvent.click(screen.getByRole("button", { name: "全部对话" }));
  fireEvent.click(await screen.findByText(c.title));
  await waitFor(() => expect(screen.queryByRole("searchbox")).toBeNull());
};

describe("在哪里出现", () => {
  it("只在对局和战绩两页;开着时去设置页再回来,草稿和范围都还在", async () => {
    await start();
    expect(panel()).toBeTruthy();
    fireEvent.change(input(), { target: { value: "写了一半" } });
    fireEvent.change(screen.getByRole("combobox", { name: "范围" }), { target: { value: "yesterday" } });
    tab("战绩");
    expect(input().value).toBe("写了一半");
    tab("设置");
    expect([button(), panel()]).toEqual([null, null]);
    tab("开发者");
    expect([button(), panel()]).toEqual([null, null]);
    tab("对局");
    expect(input().value).toBe("写了一半");
    expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "范围" }).value).toBe("yesterday");
  });

  it("Ctrl+K 打开并把光标放进输入框;设置页按了没反应", async () => {
    render(<App />);
    await screen.findByTestId("report");
    tab("设置");
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    tab("对局");
    expect(panel()).toBeNull();
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    await waitFor(() => expect(document.activeElement).toBe(input()));
  });

  it("换对局不改变范围;整页和停靠来回切,对局页不重新挂载", async () => {
    await start();
    const before = screen.getByTestId("match-list");
    fireEvent.click(screen.getByRole("button", { name: "放大成整页" }));
    expect(document.querySelector(".has-coach-page")).toBeTruthy();
    expect(screen.getByRole("searchbox")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "停靠到右侧" }));
    expect(screen.getByTestId("match-list")).toBe(before);
    fireEvent.click(within(before).getAllByRole("listitem").at(-1)!);
    expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "范围" }).value).toBe("last");
  });
});

describe("窗口窄得放不下两栏", () => {
  it("停靠就是整页;打开时刻时收起教练,露出那一刻;再打开还是那段对话", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    coach.stored.set("c1", conversation());
    await start();
    expect(document.querySelector(".has-coach-page")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "停靠到右侧" })).toBeNull();
    fireEvent.click(await screen.findByText("打破了几次"));
    fireEvent.click((await screen.findAllByRole("button", { name: /，第 5 轮，/ }))[0]!);
    expect(panel()).toBeNull();
    await waitFor(() => expect(reports.at(-1)!.seek).toMatchObject({ round: 4, tSeconds: 15.1 }));
    fireEvent.click(button()!);
    expect(screen.getByText("3 次")).toBeTruthy();
    vi.unstubAllGlobals();
  });
});

describe("提问", () => {
  it("Enter 发送,Shift+Enter 换行;选词时的 Enter 不发", async () => {
    await start();
    fireEvent.change(input(), { target: { value: " 几次？ " } });
    fireEvent.keyDown(input(), { key: "Enter", isComposing: true });
    fireEvent.keyDown(input(), { key: "Enter", shiftKey: true });
    expect(coach.asked).toEqual([]);
    fireEvent.keyDown(input(), { key: "Enter" });
    await waitFor(() => expect(coach.asked).toEqual([{ id: null, question: "几次？", scope: { kind: "last", n: 10 }, retry: undefined }]));
    expect(input().value).toBe("");
  });

  it("依次说明在做什么,能停止;答完显示答案", async () => {
    await start();
    const pending = conversation({ turns: [turn({ status: "pending", answer: undefined, moments: undefined, coverage: undefined })] });
    coach.stored.set("c1", pending);
    fireEvent.click(screen.getByRole("button", { name: /我打破了几次队友的控制/ }));
    expect(await screen.findByText("正在读取对局")).toBeTruthy();
    coach.progress({ id: "c1", phase: "querying", step: 2 });
    expect(screen.getByText("正在查数据（第 2 步）")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "停止" }));
    expect(coach.stop).toHaveBeenCalled();
    coach.change(conversation());
    expect(screen.getByText("3 次")).toBeTruthy();
    expect(screen.getByRole("button", { name: "发送" })).toBeTruthy();
  });

  it("正在答别的问题:说明原因,问题留在框里", async () => {
    await start();
    coach.result = { status: "busy" };
    fireEvent.change(input(), { target: { value: "再问一个" } });
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    expect(await screen.findByText(/正在回答另一个问题/)).toBeTruthy();
    expect(input().value).toBe("再问一个");
  });

  it("没有可用的后端:说明并能去设置", async () => {
    coach.ok = false;
    await start();
    fireEvent.click(await screen.findByRole("button", { name: "去设置" }));
    expect(panel()).toBeNull();
    expect(await screen.findByTestId("settings-panel")).toBeTruthy();
  });

  it("失败:说原因,重试沿用同一问", async () => {
    await showAnswer(conversation({ turns: [turn({ status: "failed", error: "额度用完了", answer: undefined, moments: undefined })] }));
    expect(screen.getByText("额度用完了")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(coach.asked[0]).toMatchObject({ id: "c1", retry: "t1" }));
  });
});

describe("对话列表", () => {
  it("从列表打开一段对话:范围换成它最后问的那个,接着问不会问到别的轮", async () => {
    const scope = { kind: "round" as const, matchId: "s1", roundIndex: 2 };
    await showAnswer(conversation({ turns: [turn(), turn({ id: "t2", scope })] }));
    expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "范围" }).value).toBe("round:s1:2");
    fireEvent.change(input(), { target: { value: "然后呢" } });
    fireEvent.keyDown(input(), { key: "Enter" });
    await waitFor(() => expect(coach.asked.at(-1)?.scope).toEqual(scope));
  });

  it("页面重新载入后打开正在回答的那段:可以停止", async () => {
    coach.stored.set("c1", conversation({ turns: [turn({ status: "pending", answer: undefined })] }));
    await start();
    fireEvent.click(screen.getByRole("button", { name: "全部对话" }));
    fireEvent.click(await screen.findByText("打破了几次"));
    fireEvent.click(await screen.findByRole("button", { name: "停止" }));
    expect(coach.stop).toHaveBeenCalled();
  });

  it("按日期分组,能搜,删除要再点一次", async () => {
    coach.stored.set("c1", conversation());
    coach.stored.set("c2", conversation({ id: "c2", title: "防御交早了吗", updatedAt: Date.now() - 3 * 86_400_000 }));
    coach.stored.set("c3", conversation({ id: "c3", title: "很久以前", updatedAt: Date.now() - 30 * 86_400_000 }));
    await start();
    fireEvent.click(screen.getByRole("button", { name: "全部对话" }));
    await screen.findByText("防御交早了吗");
    expect(screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual(["今天", "过去 7 天", "更早"]);
    fireEvent.click(screen.getByRole("button", { name: "删除对话「防御交早了吗」" }));
    expect(coach.removed).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "删除" }));
    await waitFor(() => expect(screen.queryByText("防御交早了吗")).toBeNull());
    expect(coach.removed).toEqual(["c2"]);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "没有这个" } });
    expect(screen.getByText("没有标题含这几个字的对话。")).toBeTruthy();
  });
});

describe("回答里的列表", () => {
  it("缩进的条目跟着上一条;编号不因为中间有条目从头数", async () => {
    await showAnswer(conversation({ turns: [turn({ moments: undefined, answer: "1. 甲\n   - 甲的细节\n2. 乙\n\n段落\n\n3. 丙" })] }));
    const lists = [...document.querySelectorAll(".coach-thread ol")];
    expect(lists.map((l) => [...l.children].map((x) => `${x.className}|${x.textContent}`))).toEqual([["|甲", "coach-md-sub|甲的细节", "|乙"], ["|丙"]]);
    expect([...document.querySelectorAll(".coach-thread ol > li:not(.coach-md-sub)")].map((x) => x.getAttribute("value"))).toEqual(["1", "2", "3"]);
  });
});

describe("回答", () => {
  it("代号换成名字,不认识的写成某位玩家;写明看了多少、缺多少", async () => {
    await showAnswer();
    expect([...document.querySelectorAll(".coach-name")].map((n) => n.textContent)).toEqual(["Mooncaster", "Mooncaster火焰法师", "某位玩家"]);

    expect(panel()!.textContent).not.toMatch(/\{p\d/);
    expect(screen.getByText(/看了 10 场，共 55 轮。 另有 2 场的数据还没算好/)).toBeTruthy();
  });

  it("格子:一场一行,单排六格、3v3 一格;数字是那一轮的处数", async () => {
    await showAnswer();
    expect(screen.getByText("共 4 处，分布在 3 轮。点一格，就打开那一刻。")).toBeTruthy();
    const cells = screen.getAllByRole("button", { name: /，第 \d 轮，/ });
    expect(cells.map((c) => c.textContent)).toEqual(["2", "1", "1"]);
    expect(cells[0]!.getAttribute("aria-label")).toMatch(/^神圣牧师 1月1日 15:17，第 5 轮，2 处，打开 0:15$/);
    expect(cells[2]!.hasAttribute("disabled")).toBe(true);
    expect(cells[2]!.title).toBe("这场对局已不在对局库里");
  });

  it("点一格:整页先变回停靠,打开那一轮的那一秒;下一处接着走,不再挂载一次战报", async () => {
    await showAnswer();
    tab("战绩");
    fireEvent.click(screen.getByRole("button", { name: "放大成整页" }));
    fireEvent.click(screen.getAllByRole("button", { name: /，第 5 轮，/ })[0]!);
    expect(document.querySelector(".has-coach-page")).toBeNull();
    await waitFor(() => expect(reports.at(-1)!.seek).toMatchObject({ round: 4, tSeconds: 15.1 }));
    const report = screen.getByTestId("report");
    expect(screen.getByText("0:15")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "下一处" }));
    await waitFor(() => expect(reports.at(-1)!.seek).toMatchObject({ round: 4, tSeconds: 91.97 }));
    expect(screen.getByTestId("report")).toBe(report);
    expect(screen.getByText("1:31")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "下一处" }));
    await waitFor(() => expect(reports.at(-1)!.seek).toMatchObject({ round: 0, tSeconds: 13 }));
  });
});
