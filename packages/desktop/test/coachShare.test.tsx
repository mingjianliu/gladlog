// @vitest-environment jsdom
import { ensureAnalysisData } from "@gladlog/analysis";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { CoachSharePage, parseCoachHash } from "../src/renderer/src/coach/CoachSharePage";
import { sharedTurns, shareMarkdown } from "../src/renderer/src/coach/share";
import { ShareDialog } from "../src/renderer/src/coach/ShareDialog";
import { LangProvider } from "../src/renderer/src/i18n/LangProvider";
import type { CoachConversationView, CoachMomentDetail, CoachTurn } from "../src/shared/globalCoach";
import { type MessageKey, type MessageParams, translate } from "../src/shared/i18n";

beforeAll(() => ensureAnalysisData());
afterEach(cleanup);

const T = new Date(2027, 0, 1, 15, 17).getTime();
const NAMES = ["Mooncaster-Area52", "Trapper-Illidan", "张三-Area52", "Fear-Area52"];
const turn = (o: Partial<CoachTurn> = {}): CoachTurn => ({
  id: "t1", askedAt: T, question: "{p2} 的控制被我打破了几次？", scope: { kind: "last", n: 10 }, status: "done", backend: "b", model: "m",
  answer: "**2 次**，{p1}(Fire Mage) 的 Polymorph 和 {p2}(Survival Hunter) 的 Freezing Trap。你是 me(Holy Priest)，还有 {p4}。",
  moments: [
    { r: 2, tS: 91.97, label: "Holy Fire 打破 {p1} 的 Polymorph" },
    { r: 1, tS: 15, label: "Smite 打破 Freezing Trap" },
  ],
  ...o,
});
const c: CoachConversationView = {
  v: 1, id: "c1", title: "Trapper 的控制", createdAt: T, updatedAt: T, lang: "zh",
  ledger: {
    rounds: [0, 4].map((roundIndex) => ({ roundId: `s-${roundIndex}`, matchId: "s", roundIndex, roundsInMatch: 6, matchStartMs: T, spec: "Holy Priest" })),
    players: NAMES.map((name) => ({ name, spec: "" })),
    me: ["Healbot-Area52"],
  },
  turns: [turn(), turn({ id: "t2", status: "failed", answer: undefined }), turn({ id: "t3", question: "第二问 {p3}", answer: "{p3} 和 {p1}", moments: undefined })],
};
const t = (k: MessageKey, p?: MessageParams) => translate("zh", k, p);
const DETAIL: CoachMomentDetail = {
  rows: [{ tS: 90, who: "me(Holy Priest)", what: "cast", spell: "Smite", target: "Felhunter[of {p2}]" }, { tS: 92, who: "{p2}(Survival Hunter)", what: "death", spell: null, target: null }],
  hp: [{ who: "{p1}(Fire Mage)", from: 80, to: 20 }],
};
const noNames = (s: string) => {
  for (const n of ["Mooncaster", "Trapper", "张三", "Healbot", "Area52", "Illidan"]) expect(s).not.toContain(n);
  expect(s).not.toMatch(/\{p\d/);
};

let written: string[];
let saved: { text: string; ext?: string; defaultName: string }[];
let images: object[];
let saveResult: unknown;
beforeEach(() => {
  written = []; saved = []; images = []; saveResult = "/x";
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (s: string) => void written.push(s) } });
  (window as unknown as { __gladlogFixture: unknown }).__gladlogFixture = {
    settings: { get: async () => ({ language: "zh" }), save: async () => ({}) },
    app: { saveTextFile: async (o: (typeof saved)[0]) => { saved.push(o); return saveResult; } },
    coach: {
      get: async (id: string) => (id === "c1" ? c : null),
      details: async () => [DETAIL, null],
      exportImage: async (o: object) => { images.push(o); return saveResult; },
    },
  };
});
const open = (conversation = c) => render(<LangProvider><ShareDialog conversation={conversation} onClose={vi.fn()} /></LangProvider>);

describe("分享的文字", () => {
  const md = (hide: boolean, turnId: string | null = null) => shareMarkdown(c, sharedTurns(c, turnId), { hide, lang: "zh", t });
  it("隐藏时哪里都没有玩家名;同一个人在整份里是同一个字母", () => {
    const s = md(true);
    noNames(s);
    expect(s).toContain("## 玩家A 的控制被我打破了几次？");
    expect(s).toContain("玩家B(火焰法师) 的 变形术 和 玩家A(生存猎人) 的 冰冻陷阱");
    expect(s).toContain("你是 我(神圣牧师)");
    expect(s).toContain("玩家D 和 玩家B");
  });
  it("问题里留着原名(问的时候还不认识这个人,或带着服务器名):隐藏时照样换掉", () => {
    const raw = { ...c, turns: [turn({ question: "昨天为什么输给 Trapper-Illidan？张三呢", answer: "mooncaster 更强", moments: [{ r: 1, tS: 1, label: "Trapper 倒下" }] })] };
    const s = shareMarkdown(raw, raw.turns, { hide: true, lang: "zh", t });
    noNames(s);
    expect(s).toContain("昨天为什么输给 玩家A？玩家B呢");
    expect(s).toContain("玩家A 倒下");
  });
  it("不隐藏时用短名;名字恰好是法术名也不翻译", () => {
    const s = md(false);
    expect(s).toContain("Mooncaster(火焰法师)");
    expect(s).toContain("还有 Fear。");
    expect(s).not.toContain("Area52");
  });
  it("只分享答完的;时刻写明哪天哪轮几分几秒", () => {
    const s = md(true, "t1");
    expect(s).not.toContain("第二问");
    expect(s).toContain("- 1月1日 15:17 第 5 轮 1:31 神圣之火 打破 玩家B 的 变形术");
    expect(sharedTurns(c, null).map((x) => x.id)).toEqual(["t1", "t3"]);
  });
});

describe("分享窗口", () => {
  it("默认:图片、隐藏名字、只这一条;取消保存框不算失败", async () => {
    saveResult = null;
    open();
    noNames(document.body.textContent!);
    fireEvent.click(await screen.findByRole("button", { name: "保存图片" }));
    await waitFor(() => expect(images).toEqual([{ id: "c1", turnId: "t3", hide: true }]));
    expect(screen.getByRole("status").textContent).toBe("");
  });
  it("网页文件:整段、没有脚本、不引用外部、每个时刻能展开,数据没了的说明", async () => {
    open();
    fireEvent.click(await screen.findByRole("radio", { name: /网页文件/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: "整段对话（2 个问题）" }));
    fireEvent.click(screen.getByRole("button", { name: "保存网页文件" }));
    await waitFor(() => expect(saved).toHaveLength(1));
    const { text, ext } = saved[0]!;
    expect(ext).toBe("html");
    noNames(text);
    expect(text).not.toMatch(/<script|https?:|\bsrc=|url\(/i);
    expect(text).toContain("default-src 'none'");
    const doc = new DOMParser().parseFromString(text, "text/html");
    const details = [...doc.querySelectorAll("details")];
    expect(details.map((d) => d.querySelector("summary")!.textContent)).toEqual([
      "0:15 惩击 打破 冰冻陷阱1月1日 15:17 第 1 轮",
      "1:31 神圣之火 打破 玩家B 的 变形术1月1日 15:17 第 5 轮",
    ]);
    // the details come in the answer's order, which is not the page's
    expect(details[0]!.textContent).toContain("这场的数据已经不在了");
    expect(details[1]!.textContent).toContain("我(神圣牧师)施放 惩击玩家A的Felhunter");
    expect(details[1]!.textContent).toContain("玩家B(火焰法师) 血量 80% 到 20%");
    expect(await screen.findByText("已保存。")).toBeTruthy();
  });
  it("文字:复制到剪贴板;选了显示名字就带名字", async () => {
    open();
    fireEvent.click(await screen.findByRole("radio", { name: /文字/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: "隐藏其他玩家的名字" }));
    fireEvent.click(screen.getByRole("button", { name: "复制文字" }));
    await waitFor(() => expect(written[0]).toContain("张三 和 Mooncaster"));
    expect(screen.getByText("已复制。")).toBeTruthy();
  });
});

describe("拍照用的页面", () => {
  const state = () => (window as unknown as { __gladlogExport?: string }).__gladlogExport;
  beforeEach(() => delete (window as unknown as { __gladlogExport?: string }).__gladlogExport);
  it("地址里没说显示名字就是隐藏", () => {
    expect(parseCoachHash("#export-coach=c1&turn=t1")).toEqual({ id: "c1", turnId: "t1", hide: true });
    expect(parseCoachHash("#export-coach=c1&names=1")).toEqual({ id: "c1", turnId: null, hide: false });
    expect(parseCoachHash("#export-report=m")).toBeNull();
  });
  it("画好了报 ready;对话不在了报 error", async () => {
    render(<LangProvider><CoachSharePage id="c1" turnId="t1" hide /></LangProvider>);
    await waitFor(() => expect(state()).toBe("ready"));
    noNames(document.querySelector("main")!.textContent!);
    cleanup();
    render(<LangProvider><CoachSharePage id="gone" turnId={null} hide /></LangProvider>);
    await waitFor(() => expect(state()).toBe("error"));
  });
});
