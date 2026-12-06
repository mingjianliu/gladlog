import { expect, test } from "@playwright/test";
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "fs";
import { join } from "path";

import type { GladlogApi } from "../../src/preload/api";
import type { StoredMatch, StoredShuffle, StoredShuffleRound } from "../../src/renderer/src/report/derive/types";
import { parseRoundHeads, scanRoundOffsets } from "../../src/shared/roundOffsets";
import { BOOT_TIMEOUT_MS, freshUserData, launchApp, matchRows } from "../support/launch";
import { seedAnalysis } from "../support/seedAnalysis";

test("旧单排打开后由实际 worker 回填，笔记本能定位到第 2 轮", async () => {
  const userData = freshUserData("gladlog-e2e-legacy-shuffle-");
  const lobbyId = "old-lobby";
  const round2Id = "old-round-2";
  const dir = join(userData, "matches", lobbyId);
  const file = join(dir, "match.json");
  const idxPath = join(dir, "rounds.idx.json");
  const findingTitle = "旧单排第 2 轮的复盘";
  let app: Awaited<ReturnType<typeof launchApp>>["app"] | undefined;

  try {
    mkdirSync(dir, { recursive: true });
    const match = JSON.parse(
      readFileSync(new URL("../../test/fixtures/report-match.json", import.meta.url), "utf8"),
    ) as StoredMatch;
    const lobbyStart = match.startTime;
    const round2Start = match.endTime + 5_000;
    const bracket = "Rated Solo Shuffle";
    const first: StoredShuffleRound = {
      ...match,
      kind: "shuffleRound",
      id: lobbyId,
      sequenceNumber: 0,
      bracket,
      statedStartTime: lobbyStart,
      lobbyStatedStartTime: undefined,
    };
    const shiftMs = round2Start - lobbyStart;
    const second = JSON.parse(
      JSON.stringify(first, (_key, value: unknown) =>
        typeof value === "number" &&
        value >= match.startTime &&
        value <= match.endTime
          ? value + shiftMs
          : value,
      ),
    ) as StoredShuffleRound;
    const rounds = [
      first,
      {
        ...second,
        id: round2Id,
        sequenceNumber: 1,
        result: "Lose" as const,
        winningTeamId: 1 - match.playerTeamId!,
      },
    ];
    const lobby: StoredShuffle = {
      kind: "shuffle",
      startTime: lobbyStart,
      endTime: rounds[1]!.endTime,
      result: "Draw",
      rounds,
    };
    const meta = {
      id: lobbyId,
      kind: "shuffle",
      bracket,
      zoneId: match.zoneId,
      startTime: lobbyStart,
      endTime: rounds[1]!.endTime,
      result: lobby.result,
      storedAt: lobbyStart,
      statedInstant: true,
      slimmed: true,
      absorbVictims: true,
    };
    const bytes = Buffer.from(JSON.stringify({
      schemaVersion: 1, storedAt: lobbyStart, kind: "shuffle",
      data: lobby,
    }));
    writeFileSync(file, bytes);
    writeFileSync(join(dir, "meta.json"), JSON.stringify(meta));
    const offsets = scanRoundOffsets(bytes)!;
    const before = statSync(file);
    writeFileSync(idxPath, JSON.stringify({
      v: 2, ...offsets, fileSize: before.size, mtimeMs: before.mtimeMs,
      heads: parseRoundHeads(bytes, offsets.rounds),
    }));
    seedAnalysis(userData, round2Id, [{
      eventIds: ["r2"], severity: "high", category: "目标选择",
      title: findingTitle, explanation: "从笔记本打开原大厅的第二轮。",
    }]);

    const launched = await launchApp(userData, { disableLibraryMaintenance: true });
    app = launched.app;
    const { page } = launched;
    await expect(matchRows(page).first()).toBeVisible({
      timeout: BOOT_TIMEOUT_MS,
    });
    // The renderer automatically opens its newest match. Leave that first
    // read to the app, and wait for the heal and rebuild before probing IPC.
    const getLazyMode = () => page.evaluate(async (id) => {
      const bridge = (window as Window & { gladlog: GladlogApi }).gladlog;
      return (await bridge.matches.getLazyRaw(id))?.mode;
    }, lobbyId);
    await expect.poll(() => {
      const doc = JSON.parse(readFileSync(file, "utf8")) as {
        data: { rounds: Array<{ lobbyStatedStartTime?: number }> };
      };
      return doc.data.rounds.map((round) => round.lobbyStatedStartTime);
    }, { timeout: BOOT_TIMEOUT_MS }).toEqual([lobbyStart, lobbyStart]);
    await expect.poll(() => {
      const idx = JSON.parse(readFileSync(idxPath, "utf8")) as {
        v: number; fileSize: number; heads: Array<{ id: string }>;
      };
      return [idx.v, idx.fileSize, idx.heads[1]?.id];
    }, { timeout: BOOT_TIMEOUT_MS }).toEqual([2, statSync(file).size, round2Id]);
    expect(await getLazyMode()).toBe("perRound");

    const round = await page.evaluate(async ({ title }) => {
      const bridge = (window as Window & { gladlog: GladlogApi }).gladlog;
      return (await bridge.analysis.notebook())
        .flatMap((group) => group.entries)
        .find((entry) => entry.title === title);
    }, { title: findingTitle });
    expect(round).toMatchObject({
      matchId: round2Id,
      lobbyId,
      roundIndex: 1,
      startTime: round2Start,
      result: "Lose",
    });
    await page.getByRole("button", { name: "战绩", exact: true }).click();
    const notebook = page.getByTestId("dash-notebook");
    await notebook.locator(".dash-nb-head").click({ timeout: BOOT_TIMEOUT_MS });
    const entry = notebook.locator(".dash-nb-entry").filter({ hasText: findingTitle });
    await entry.getByRole("button", { name: "打开该场 →" }).click();
    await expect(page.getByRole("tab", { name: /^回合 2/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await page.getByRole("button", { name: "AI 分析", exact: true }).click();
    await expect(page.getByText(findingTitle, { exact: true })).toBeVisible({
      timeout: BOOT_TIMEOUT_MS,
    });
  } finally {
    await app?.close();
    rmSync(userData, { recursive: true, force: true });
  }
});
