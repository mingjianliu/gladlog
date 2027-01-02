// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";

import { CoachProvider, useCoach } from "../src/renderer/src/coach/coachContext";
import { CoachPanel } from "../src/renderer/src/coach/CoachPanel";
import { MatchReport } from "../src/renderer/src/report/components/MatchReport";
import type { CoachScope } from "../src/shared/globalCoach";
import { loadRealMatchFixture } from "./fixtures/loadFixture";

const source = loadRealMatchFixture();
beforeEach(() => {
  (window as unknown as { __gladlogFixture: unknown }).__gladlogFixture = {
    settings: { get: async () => ({ language: "zh" }), save: async () => ({}) },
    analysis: { getState: async () => ({ cached: null, running: false }), getCached: async () => null },
    compare: { getState: async () => null, getCached: async () => null, onDelta: () => () => {}, onDone: () => () => {}, onError: () => () => {} },
    coach: { available: async () => true, list: async () => [], onChange: () => () => {}, onProgress: () => () => {} },
  };
});
afterEach(cleanup);

/** What the inspector's "put this in a question" does. */
function Append() {
  const { open } = useCoach();
  return <button onClick={() => open({ scope: ROUND, draft: "治疗 12.50s 72%" })}>append</button>;
}
const ROUND: CoachScope = { kind: "round", matchId: "s1", roundIndex: 2 };
const show = (coachScope?: CoachScope) =>
  render(
    <CoachProvider>
      <MatchReport source={source} matchId="m1" coachScope={coachScope} />
      <Append />
      <CoachPanel shown metas={[]} selected={null} onOpenMoment={() => {}} onOpenSettings={() => {}} />
    </CoachProvider>,
  );
const scope = () => screen.getByRole<HTMLSelectElement>("combobox", { name: "范围" }).value;
const box = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "问教练" });

it("战报侧栏和 AI 页各有一个入口:打开教练,范围就是这一轮", () => {
  show(ROUND);
  fireEvent.click(screen.getByRole("button", { name: "问教练这一轮" }));
  expect(scope()).toBe("round:s1:2");
  expect(screen.getByRole("option", { name: "单场" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "AI 分析" }));
  expect(screen.getByRole("button", { name: "问教练这一轮" })).toBeTruthy();
});

it("3v3 写「这一场」;没有可问的对局(导出图片等)时没有入口", () => {
  show({ kind: "match", matchId: "a1" });
  expect(screen.getByRole("button", { name: "问教练这一场" })).toBeTruthy();
  cleanup();
  show();
  expect(screen.queryByRole("button", { name: /^问教练这一/ })).toBeNull();
});

it("把时刻加进提问:接在已写的后面,不覆盖、不发送", () => {
  show(ROUND);
  fireEvent.click(screen.getByText("append"));
  expect(box().value).toBe("治疗 12.50s 72%");
  fireEvent.change(box(), { target: { value: "已有的问题" } });
  fireEvent.click(screen.getByText("append"));
  expect(box().value).toBe("已有的问题\n治疗 12.50s 72%");
  expect(scope()).toBe("round:s1:2");
});
