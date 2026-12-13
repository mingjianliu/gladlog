// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { PeerPanel } from "../src/renderer/src/report/components/PeerPanel";
import type { ReportSource } from "../src/renderer/src/report/derive/types";

const { read } = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("@gladlog/analysis", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@gladlog/analysis")>()),
  ensureAnalysisData: async () => undefined,
  combatUpToRoundOver: (source: unknown) => source,
  peerMedallionWindows: read,
}));
vi.mock("../src/renderer/src/report/derive/legacySource", () => ({
  toLegacySafe: () => ({
    playerId: "owner",
    units: { owner: { id: "owner", info: {}, reaction: 1 } },
  }),
}));
vi.mock("@gladlog/parser-compat", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@gladlog/parser-compat")>()),
  CombatUnitReaction: { Friendly: 1, Hostile: 2 },
}));

const source = { id: "new-round" } as ReportSource;
const window = (atSeconds: number, ratePct: number) => ({
  atSeconds,
  role: "other",
  ownHp: 88,
  partyMinHp: 55,
  control: { spellId: "119381", spellName: "扫堂腿" },
  observedPress: null,
  reference: {
    ratePct,
    sampleBand: "25–49",
    minimumPersonalRating: 2100,
    partyHealth: "atMost60",
  },
});

afterEach(() => read.mockReset());

it("opens on mount and adds only the selected cohort evidence to the draft", async () => {
  read.mockReturnValue([window(8, 40), window(19.5, 45)]);
  const append = vi.fn();
  render(<PeerPanel source={source} append={append} />);
  const select = await screen.findByRole("combobox", { name: "选取控场窗口" });
  expect(select.closest("details")?.open).toBe(true);
  fireEvent.change(select, { target: { value: "19.5" } });
  fireEvent.click(screen.getByTestId("append-peers"));
  expect(append).toHaveBeenCalledTimes(1);
  expect(append).toHaveBeenCalledWith(
    expect.stringMatching(/赛后交章同类参照 · 19\.5s.*非治疗[\s\S]*45%/),
  );
});

it("explicitly reports insufficient anonymous sample size", async () => {
  read.mockReturnValue([{ ...window(8, 40), reference: null }]);
  render(<PeerPanel source={{ ...source }} append={vi.fn()} />);
  expect(await screen.findByText("当前角色组的历史样本不足。")).toBeTruthy();
  expect(screen.queryByTestId("append-peers")).toBe(null);
});
