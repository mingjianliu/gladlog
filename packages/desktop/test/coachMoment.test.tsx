// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { StoredMatchMeta } from "../src/main/matchStore";
import App from "../src/renderer/src/App";
import type {
  CoachAsk,
  CoachConversationView,
  CoachProgress,
  CoachTurn,
} from "../src/shared/globalCoach";

// The report itself is not under test: what it is asked to show is.
// The report stands in for both kinds; stats only for its "open this match".
const seen: { round?: number; seek: unknown }[] = [];
vi.mock("../src/renderer/src/report/components/ShuffleReport", async () => {
  const { useEffect } = await import("react");
  return {
    ShuffleReport: (p: { initialRound?: number; goTo?: { nonce: number } | null; onSought?: () => void }) => {
      seen.push({ round: p.initialRound, seek: p.goTo });
      const { goTo, onSought } = p;
      useEffect(() => { if (goTo) onSought?.(); }, [goTo, onSought]);
      return <div data-testid="report">report</div>;
    },
  };
});
vi.mock("../src/renderer/src/components/StatsDashboard", () => ({
  StatsDashboard: (p: { onOpenMatch: (id: string, round?: number) => void }) => (
    <button onClick={() => p.onOpenMatch("s1", 1)}>第 2 轮的笔记</button>
  ),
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
  seen.length = 0;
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

it("看过教练指的时刻,再从战绩的笔记打开同一场的另一轮:开的是笔记那一轮,不再跳回那个时刻", async () => {
  await showAnswer();
  fireEvent.click((await screen.findAllByRole("button", { name: /，第 5 轮，/ }))[0]!);
  await waitFor(() => expect(seen.some((x) => (x.seek as { round: number } | null)?.round === 4)).toBe(true));
  // done once it has been gone to: a report built again does not go there again
  await waitFor(() => expect(seen.at(-1)!.seek).toBeNull());
  tab("战绩");
  fireEvent.click(await screen.findByText("第 2 轮的笔记"));
  await waitFor(() => expect(seen.at(-1)).toEqual({ round: 1, seek: null }));
});
