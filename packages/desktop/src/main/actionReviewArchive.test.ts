import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { GladLogParser, type GladMatch, type GladShuffle, type GladShuffleRound } from "@gladlog/parser";
import { afterEach, describe, expect, it, vi } from "vitest";

import { inspectStoredActions } from "./actionReviewArchive";
import { MatchStore } from "./matchStore";

const { inspect } = vi.hoisted(() => ({ inspect: vi.fn() }));
vi.mock("@gladlog/analysis/src/actionWindows/inspect", () => ({ inspectActions: inspect }));

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  inspect.mockReset();
});

const open = (second: string, bracket: string) =>
  `6/30/2026 12:00:${second}.000-4  ARENA_MATCH_START,1825,41,${bracket},1`;
const cast = (second: string, spell: number) =>
  `6/30/2026 12:00:${second}.000-4  SPELL_CAST_SUCCESS,Player-1-A,"Alice-X",0x511,0x80000000,0000000000000000,nil,0x80000000,0x80000000,${spell},"Test Spell",0x1,Player-1-A,0000000000000000,100,100,0,0,0,0,0,0,3,10,10,0,1.00,-1.00,0,1.0,70`;
const close = "6/30/2026 12:00:30.000-4  ARENA_MATCH_END,1,30,1500,1501";

function archive(lines: string[]) {
  const docs: (GladMatch | GladShuffle)[] = [];
  const parser = new GladLogParser().on("match", doc => docs.push(doc)).on("shuffle", doc => docs.push(doc));
  for (const line of lines) parser.push(line);
  parser.end();
  expect(docs).toHaveLength(1);
  const root = mkdtempSync(join(tmpdir(), "action-review-"));
  roots.push(root);
  const store = new MatchStore(root);
  const { meta } = store.store(docs[0]!);
  expect(meta).not.toBeNull();
  const dir = store.dirOf(meta!.id)!;
  return { doc: docs[0]!, dir, storageId: meta!.id };
}

const match = (spell = 2983) => archive([open("00", "3v3"), cast("01", spell), close]);
const shuffle = () => archive([
  open("00", "Rated Solo Shuffle"), cast("01", 2983),
  open("10", "Rated Solo Shuffle"), cast("11", 1953),
  open("20", "Rated Solo Shuffle"), cast("21", 642), close,
]);

function mockReview() {
  inspect.mockImplementation(async (item: GladMatch | GladShuffleRound) => ({
    startMs: item.startTime, endMs: item.endTime, windows: [], rawLines: item.rawLines,
  }));
}

describe("归档行动窗口", () => {
  it("以完整原档重解析单场，只返回结构化查询结果", async () => {
    mockReview();
    const { doc, dir, storageId } = match();
    expect(await inspectStoredActions(dir, { storageId, roundId: storageId, startMs: doc.startTime }))
      .toEqual({ startMs: doc.startTime, endMs: doc.endTime, windows: [] });
    const item = inspect.mock.calls[0]?.[0];
    expect(item.rawLines).toContain(cast("01", 2983));
    expect(item.units["Player-1-A"].casts[0].spellId).toBe(2983);
  });

  it("单排可选第二轮，满载回执只与请求轮对应", async () => {
    mockReview();
    const { doc, dir, storageId } = shuffle();
    expect(doc.kind).toBe("shuffle");
    if (doc.kind !== "shuffle") return;
    const round = doc.rounds[1]!;
    expect(await inspectStoredActions(dir, { storageId, roundId: round.id, startMs: round.startTime }))
      .toEqual({ startMs: round.startTime, endMs: round.endTime, windows: [] });
    expect(inspect).toHaveBeenCalledTimes(1);
    const item = inspect.mock.calls[0]?.[0];
    expect(item.id).toBe(round.id);
    expect(item.sequenceNumber).toBe(1);
    expect(item.rawLines).toContain(cast("11", 1953));
    expect(item.rawLines).not.toContain(cast("01", 2983));
    expect(item.rawLines).not.toContain(cast("21", 642));
    expect(item.units["Player-1-A"].casts.map((r: { spellId: number }) => r.spellId)).toEqual([1953]);
  });

  it("拒绝不一致的库号、回合号、开场时间和被替换的原档", async () => {
    mockReview();
    const { doc, dir, storageId } = shuffle();
    if (doc.kind !== "shuffle") throw new Error("expected shuffle");
    const round = doc.rounds[1]!;
    const other = match(642);
    for (const req of [
      { storageId: other.storageId, roundId: round.id, startMs: round.startTime },
      { storageId, roundId: doc.rounds[2]!.id, startMs: round.startTime },
      { storageId, roundId: round.id, startMs: round.startTime + 1 },
    ]) expect(await inspectStoredActions(dir, req)).toBeNull();
    writeFileSync(join(dir, "raw.txt"), other.doc.rawLines.join("\n"));
    expect(await inspectStoredActions(dir, { storageId, roundId: round.id, startMs: round.startTime })).toBeNull();
    expect(inspect).not.toHaveBeenCalled();
  });

  it("缺失或截断原档时不计算", async () => {
    const { doc, dir, storageId } = match();
    const req = { storageId, roundId: storageId, startMs: doc.startTime };
    rmSync(join(dir, "raw.txt"));
    expect(await inspectStoredActions(dir, req)).toBeNull();
    writeFileSync(join(dir, "raw.txt"), open("00", "3v3"));
    expect(await inspectStoredActions(dir, req)).toBeNull();
    expect(inspect).not.toHaveBeenCalled();
  });
});
