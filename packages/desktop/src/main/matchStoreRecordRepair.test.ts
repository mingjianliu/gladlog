import { mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { GladMatch } from "@gladlog/parser";
import { describe, expect, it } from "vitest";

import { appendMatchTurn, readMatchRecord } from "./matchRecord";
import { MatchStore, stageMatch } from "./matchStore";

const match = (id: string, t: number): GladMatch =>
  ({
    kind: "match",
    id,
    bracket: "2v2",
    zoneId: "0",
    startTime: t,
    endTime: t + 1,
    result: 0,
    rawLines: ["L1", "L2"],
  }) as unknown as GladMatch;

const turn = {
  turnId: "t1",
  askedAt: 5,
  backend: "cli",
  model: "m",
  question: "why did I die?",
  answer: "no trinket",
};

// codex review 80-WSL-B288b-1 P2: a fresh copy of a stored match replaces
// its directory when the stored meta.json is broken. The review record
// (GH #262) lives in that directory and exists nowhere else, so the copy
// carries it over instead of the replacement deleting it.
describe("a match repaired from a fresh copy keeps its review record (T569)", () => {
  it("truncated meta.json + valid record: the staged copy's commit keeps the record", () => {
    const dir = mkdtempSync(join(tmpdir(), "ms-rec-"));
    const s = new MatchStore(dir);
    s.init();
    s.store(match("m1", 1));
    expect(appendMatchTurn(dir, "m1", turn)).toBe(true);
    writeFileSync(join(dir, "m1", "meta.json"), '{"id":"m'); // truncated
    const staged = stageMatch(dir, match("m1", 1), 9)!;
    expect(staged).not.toBeNull();
    expect(s.commitStaged(staged).stored).toBe(true);
    expect(readMatchRecord(dir, "m1")?.turns.map((t) => t.question)).toEqual([
      "why did I die?",
    ]);
    expect(readdirSync(dir).filter((n) => n.startsWith("."))).toEqual([]);
  });

  it("store() of the same match over a broken meta.json keeps the record too", () => {
    const dir = mkdtempSync(join(tmpdir(), "ms-rec-store-"));
    const s = new MatchStore(dir);
    s.init();
    s.store(match("m1", 1));
    appendMatchTurn(dir, "m1", turn);
    writeFileSync(join(dir, "m1", "meta.json"), "{");
    expect(s.store(match("m1", 1)).stored).toBe(true);
    expect(readMatchRecord(dir, "m1")?.turns).toHaveLength(1);
  });

  it("a match with no record is replaced as before", () => {
    const dir = mkdtempSync(join(tmpdir(), "ms-rec-none-"));
    const s = new MatchStore(dir);
    s.init();
    s.store(match("m1", 1));
    writeFileSync(join(dir, "m1", "meta.json"), "{");
    expect(s.commitStaged(stageMatch(dir, match("m1", 1), 9)!).stored).toBe(
      true,
    );
    expect(readdirSync(join(dir, "m1")).sort()).toEqual([
      "match.json",
      "meta.json",
      "raw.txt",
    ]);
  });
});
