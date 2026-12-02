// @vitest-environment jsdom
// T385 (codex 85-claude-b-T382-5 follow-ups): a zh <-> en switch re-derives
// translated rows / labels; what the user was looking at must survive it.
import { act, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { EventsPanel } from "../src/renderer/src/report/components/EventsPanel";
import { GcdSwimlane } from "../src/renderer/src/report/components/GcdSwimlane";
import { VideoTab } from "../src/renderer/src/report/components/VideoTab";
import { deriveReplay } from "../src/renderer/src/report/derive/replay";
import type { ReportSource } from "../src/renderer/src/report/derive/types";
import { type Language, makeT } from "../src/shared/i18n";
import { loadRealMatchFixture } from "./fixtures/loadFixture";

const lang = vi.hoisted(() => ({ cur: "zh" as "zh" | "en" }));
vi.mock("../src/renderer/src/i18n/LangProvider", async (orig) => {
  const actual =
    await orig<typeof import("../src/renderer/src/i18n/LangProvider")>();
  return {
    ...actual,
    useT: () => ({
      t: makeT(lang.cur as Language),
      lang: lang.cur,
      setLang: async () => false,
      namesVersion: 0,
    }),
  };
});

afterEach(() => {
  lang.cur = "zh";
});

const m = loadRealMatchFixture();

/** jsdom keeps no scroll position; give the list one it can hold. */
function holdScroll(el: HTMLElement) {
  let v = 0;
  Object.defineProperty(el, "scrollTop", {
    configurable: true,
    get: () => v,
    set: (x: number) => {
      v = x;
    },
  });
}

describe("事件列表 — 切换语言不把滚动位置打回顶部(T385 #1)", () => {
  it("滚到 1100 px 后 zh → en:位置不变;改排序仍回到顶部", () => {
    const el = () => document.querySelector<HTMLElement>(".rpt-events-scroll")!;
    const { rerender, container } = render(
      <EventsPanel source={m} bands={[]} globalRange={null} />,
    );
    holdScroll(el());
    el().scrollTop = 1100;
    fireEvent.scroll(el());
    lang.cur = "en";
    rerender(<EventsPanel source={m} bands={[]} globalRange={null} />);
    expect(container.textContent).toMatch(/Damage|Heal|Cast/);
    expect(el().scrollTop).toBe(1100);
    act(() => {
      fireEvent.click(
        container.querySelectorAll<HTMLElement>(".rpt-events-th button")[1]!,
      );
    });
    expect(el().scrollTop).toBe(0);
  });
});

describe("事件列表 — 切换语言改变了行序时回到顶部(codex 85-claude-b-T385-1 #1)", () => {
  it("按技能名排序、滚到 1100 px 后 zh → en:行序变了,回到顶部", () => {
    const el = () => document.querySelector<HTMLElement>(".rpt-events-scroll")!;
    const { rerender, container } = render(
      <EventsPanel source={m} bands={[]} globalRange={null} />,
    );
    holdScroll(el());
    act(() => {
      fireEvent.click(
        container.querySelectorAll<HTMLElement>(".rpt-events-th button")[4]!,
      );
    });
    el().scrollTop = 1100;
    fireEvent.scroll(el());
    lang.cur = "en";
    rerender(<EventsPanel source={m} bands={[]} globalRange={null} />);
    expect(el().scrollTop).toBe(0);
  });
});

describe("GCD 泳道密度按钮 — 切换语言不丢焦点(T385 #2)", () => {
  it("聚焦「紧凑」后 zh → en:还是同一个按钮、焦点还在它上面", () => {
    const rep = deriveReplay(m);
    const lane = () => (
      <GcdSwimlane
        source={m}
        tracks={rep.tracks}
        t={m.startTime}
        startTime={m.startTime}
        endTime={m.endTime}
        selUnits={Object.fromEntries(rep.tracks.map((tr) => [tr.unitId, true]))}
        onToggle={() => {}}
        playing={false}
        onCompactChange={() => {}}
      />
    );
    const { rerender, container } = render(lane());
    const buttons = () =>
      Array.from(
        container.querySelectorAll<HTMLButtonElement>(
          ".rpt-gcd-density button",
        ),
      );
    const compactZh = buttons()[1]!;
    const zhText = compactZh.textContent;
    compactZh.focus();
    expect(document.activeElement).toBe(compactZh);
    lang.cur = "en";
    rerender(lane());
    expect(buttons()[1]!.textContent).not.toBe(zhText);
    expect(buttons()[1]).toBe(compactZh);
    expect(document.activeElement).toBe(compactZh);
  });
});

describe("录像 feed — 切换语言清掉旧语言的 AI 条目(T385 #3)", () => {
  beforeAll(() => {
    for (const k of ["play", "pause"] as const)
      Object.defineProperty(HTMLMediaElement.prototype, k, {
        configurable: true,
        value: vi.fn(),
      });
  });

  it("暂停时 zh → en,小幅回退重播:只有英文那条 AI 条目", async () => {
    const src = m as unknown as ReportSource;
    const chip = (label: string, contentLang: string) => ({
      contentLang,
      findings: [
        {
          eventIds: [],
          severity: "low",
          category: "x",
          title: "x",
          explanation: "",
          deepDive: { chips: [{ t: 30, label }] },
        },
      ],
    });
    (window as unknown as { __gladlogFixture: unknown }).__gladlogFixture = {
      analysis: {
        getCached: vi.fn(async () =>
          lang.cur === "zh" ? chip("踢断", "zh") : chip("Kicked", "en"),
        ),
        onDone: () => () => {},
      },
    };
    const tab = () => (
      <VideoTab
        url="vod://x"
        startedAt={src.startTime}
        source={src}
        matchId="m1"
      />
    );
    const { container, rerender } = render(tab());
    const video = container.querySelector<HTMLVideoElement>(
      ".rpt-video-tab video",
    )!;
    Object.defineProperty(video, "duration", {
      configurable: true,
      value: 200,
    });
    Object.defineProperty(video, "readyState", {
      configurable: true,
      value: 1,
    });
    fireEvent.loadedMetadata(video);
    fireEvent.click(
      container.querySelector('[data-testid="video-side-feed"]')!,
    );
    let at = 0;
    Object.defineProperty(video, "currentTime", {
      configurable: true,
      get: () => at,
      set: (x: number) => {
        at = x;
      },
    });
    const playTo = (s: number) => {
      at = s;
      act(() => {
        fireEvent.timeUpdate(video);
      });
    };
    const aiLabels = () =>
      Array.from(container.querySelectorAll(".rpt-video-feed-item"))
        .filter((el) => el.textContent?.includes("🤖"))
        .map((el) => el.querySelector(".rpt-video-feed-label")!.textContent);
    await vi.waitFor(() =>
      expect(container.querySelector(".rpt-video-strip-ai")).toBeTruthy(),
    );
    playTo(29.8);
    playTo(30.2);
    expect(aiLabels()).toEqual(["踢断"]);

    lang.cur = "en";
    rerender(tab());
    await vi.waitFor(() =>
      expect(
        container.querySelector<HTMLElement>(".rpt-video-strip-ai")?.title ??
          container.textContent,
      ).toMatch(/Kicked/),
    );
    expect(aiLabels()).toEqual([]);
    playTo(29.8); // small rewind (< 0.5 s): the resident rows stay
    playTo(30.2);
    expect(aiLabels()).toEqual(["Kicked"]);
  });
});

describe("录像 feed — 两种语言都有的同一条 AI 条目切换后留着(codex 85-claude-b-T385-1 #2)", () => {
  it("暂停时 zh → en,英文缓存读回前来一次心跳:Kick 仍在", async () => {
    const src = m as unknown as ReportSource;
    const chip = (contentLang: string) => ({
      contentLang,
      findings: [
        {
          eventIds: [],
          severity: "low",
          category: "x",
          title: "x",
          explanation: "",
          deepDive: { chips: [{ t: 30, label: "Kick" }] },
        },
      ],
    });
    let release: () => void = () => {};
    (window as unknown as { __gladlogFixture: unknown }).__gladlogFixture = {
      analysis: {
        getCached: vi.fn(() =>
          lang.cur === "zh"
            ? Promise.resolve(chip("zh"))
            : new Promise((r) => {
                release = () => r(chip("en"));
              }),
        ),
        onDone: () => () => {},
      },
    };
    const tab = () => (
      <VideoTab
        url="vod://x"
        startedAt={src.startTime}
        source={src}
        matchId="m1"
      />
    );
    const { container, rerender } = render(tab());
    const video = container.querySelector<HTMLVideoElement>(
      ".rpt-video-tab video",
    )!;
    Object.defineProperty(video, "duration", {
      configurable: true,
      value: 200,
    });
    Object.defineProperty(video, "readyState", {
      configurable: true,
      value: 1,
    });
    fireEvent.loadedMetadata(video);
    fireEvent.click(
      container.querySelector('[data-testid="video-side-feed"]')!,
    );
    let at = 0;
    Object.defineProperty(video, "currentTime", {
      configurable: true,
      get: () => at,
      set: (x: number) => {
        at = x;
      },
    });
    const playTo = (s: number) => {
      at = s;
      act(() => {
        fireEvent.timeUpdate(video);
      });
    };
    const aiLabels = () =>
      Array.from(container.querySelectorAll(".rpt-video-feed-item"))
        .filter((el) => el.textContent?.includes("🤖"))
        .map((el) => el.querySelector(".rpt-video-feed-label")!.textContent);
    await vi.waitFor(() =>
      expect(container.querySelector(".rpt-video-strip-ai")).toBeTruthy(),
    );
    playTo(29.8);
    playTo(30.2);
    expect(aiLabels()).toEqual(["Kick"]);

    lang.cur = "en";
    rerender(tab());
    playTo(30.2); // a feed tick while the en read is pending
    expect(aiLabels()).toEqual(["Kick"]);
    await act(async () => {
      release();
    });
    await vi.waitFor(() =>
      expect(container.querySelector(".rpt-video-strip-ai")).toBeTruthy(),
    );
    playTo(30.2);
    expect(aiLabels()).toEqual(["Kick"]);
  });
});
