// @vitest-environment jsdom
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";

import type { StoredMatchMeta } from "../src/main/matchStore";
import App from "../src/renderer/src/App";

const NOW = Date.now();
const H = 3600_000;
const meta = (i: number): StoredMatchMeta => ({
  id: `m${i}`,
  kind: "match",
  bracket: "3v3",
  zoneId: "1505",
  startTime: NOW - i * H,
  endTime: NOW - i * H + 300_000,
  result: i % 2 ? "win" : "loss",
  storedAt: 1,
  durationS: 300,
  avgRating: 2300 + i,
  playerRating: 2300 + i,
  teams: [[{ specId: 105, classId: 11 }], [{ specId: 64, classId: 8 }]],
});
const rowsOf = (list: HTMLElement) =>
  Array.from(
    list.querySelectorAll<HTMLElement>("li:not(.mlr-group):not(.loading-more)"),
  );

describe("match list renders only the rows in view (T575)", () => {
  it("1,100 matches: a window of rows, a filter re-windows, a row still opens", async () => {
    const all = Array.from({ length: 1100 }, (_, i) => meta(i));
    let pages = 0;
    (window as unknown as { __gladlogFixture: unknown }).__gladlogFixture = {
      matches: {
        page: async (o: { before?: number; limit: number }) => {
          pages++;
          return all
            .filter((m) => m.startTime < (o.before ?? Infinity))
            .slice(0, o.limit);
        },
        get: async () => null,
        list: async () => all,
      },
      logs: { onMatchStored: () => () => {} },
      settings: { get: async () => ({ wowDirectory: null }) },
    };
    render(<App />);
    const list = await screen.findByTestId("match-list");
    // jsdom has no layout: give the list a viewport so the window applies
    Object.defineProperty(list, "clientHeight", {
      configurable: true,
      get: () => 600,
    });
    act(() => {
      list.dispatchEvent(new Event("scroll"));
    });
    await waitFor(() => expect(pages).toBe(12), { timeout: 20_000 });
    await waitFor(() => expect(list.querySelector(".loading-more")).toBeNull());

    const shown = rowsOf(list);
    expect(shown.length).toBeGreaterThan(5);
    expect(shown.length).toBeLessThan(60);
    // the rows below the window are the list's ::after (a CSS variable),
    // not elements — and not padding on the list, a flex item that padding
    // would grow (codex 85-tk-L14-T575-1 #1)
    expect(
      parseFloat(list.style.getPropertyValue("--vl-bottom")),
    ).toBeGreaterThan(50_000);
    expect(list.style.paddingTop).toBe("");
    expect(list.style.paddingBottom).toBe("");
    expect(list.dataset.rows).toBe("1100");
    expect(list.dataset.backfill).toBe("done");
    // each mounted row carries its ordinal among the match rows
    expect(shown[0]!.dataset.row).toBe("0");

    const filter = screen.getByTestId("list-filter");
    const [, winBtn] = Array.from(
      filter.querySelectorAll<HTMLButtonElement>(".mlf-seg button"),
    );
    act(() => {
      fireEvent.click(winBtn!);
    });
    const wins = rowsOf(list);
    expect(wins.length).toBeGreaterThan(5);
    expect(wins.length).toBeLessThan(60);
    // every shown row is a win (odd index), newest first
    expect(wins[0]!.textContent).toBe(rowsOf(list)[0]!.textContent);
    const shownIds = Array.from(
      list.querySelectorAll<HTMLElement>("li[data-vkey]:not(.mlr-group)"),
    ).map((li) => li.dataset.vkey);
    expect(shownIds.every((id) => Number(id!.slice(1)) % 2 === 1)).toBe(true);

    act(() => {
      fireEvent.click(wins[1]!);
    });
    expect(wins[1]!.className).toBe("sel");
  }, 30_000);
});
