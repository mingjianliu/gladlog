import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { findingKey } from "../shared/findingKey";
import { PROMPT_VERSION } from "./ai";
import { createAnalysisService } from "./analysis";

// Count the scan's file reads: analysis.ts reads through `promises` of "fs".
vi.mock("fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("fs")>();
  return {
    ...actual,
    promises: {
      ...actual.promises,
      readFile: vi.fn(actual.promises.readFile),
    },
  };
});
const { promises } = await import("fs");

// The scan does not keep a row read from a file modified within its racy
// window (3 s), so files the tests mean to be settled are written with an
// mtime a minute old. Their ctime (and usually inode) still changes.
const put = (path: string, text: string) => {
  writeFileSync(path, text);
  const old = Date.now() / 1000 - 60;
  utimesSync(path, old, old);
};
const readFileMock = promises.readFile as unknown as ReturnType<typeof vi.fn>;

type F = {
  eventIds: string[];
  severity: string;
  category: string;
  title: string;
  explanation: string;
};
const f = (category: string, title: string, ev: string): F => ({
  eventIds: [ev],
  severity: "high",
  category,
  title,
  explanation: "x",
});

let dir: string;
let lang: "zh" | "en";
let selfReview: boolean;
let lobbies: Map<
  string,
  {
    lobbyId: string;
    index: number;
    startTime: number | null;
    win: boolean | null;
  }
>;

const cacheDoc = (startTime: number, findings: F[]) =>
  JSON.stringify({
    schemaVersion: 1,
    promptVersion: PROMPT_VERSION,
    language: "zh",
    createdAt: startTime,
    result: { findings, dropped: 0, hadNarration: true },
  });
const writeCache = (
  id: string,
  file: string,
  startTime: number,
  findings: F[],
) => put(join(dir, id, file), cacheDoc(startTime, findings));
const writeMeta = (id: string, startTime: number, result = "Win") =>
  put(
    join(dir, id, "meta.json"),
    JSON.stringify({ id, startTime, zoneId: "1505", result, bracket: "3v3" }),
  );
const writeMatch = (id: string, startTime: number, findings: F[]) => {
  mkdirSync(join(dir, id), { recursive: true });
  writeCache(id, "analysis-v2.zh.json", startTime, findings);
  writeMeta(id, startTime);
};
const service = () =>
  createAnalysisService({
    getSettings: () => ({ language: lang, aiSelfReview: selfReview }) as never,
    matchesDir: dir,
    clientFactory: () => null as never,
    emit: () => {},
    roundLobbies: () => lobbies,
  });
const titles = async (s: ReturnType<typeof service>) =>
  (await s.notebook())
    .flatMap((g) => g.entries.map((e) => `${e.matchId}:${e.title}`))
    .sort();

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "gl-scanmemo-"));
  lang = "zh";
  selfReview = false;
  lobbies = new Map();
  writeMatch("a", 1000, [f("生存", "a1", "e1")]);
  writeMatch("b", 2000, [f("打断", "b1", "e2")]);
  readFileMock.mockClear();
});
afterEach(async () => {
  rmSync(dir, { recursive: true, force: true });
  const actual = await vi.importActual<typeof import("fs")>("fs");
  readFileMock.mockImplementation(actual.promises.readFile);
});

describe("whole-library scan memo (T574)", () => {
  it("an unchanged library is answered without reading a file, with the same result", async () => {
    const s = service();
    const first = await s.notebook();
    const reads = readFileMock.mock.calls.length;
    expect(reads).toBeGreaterThan(0);
    readFileMock.mockClear();
    expect(await s.notebook()).toEqual(first);
    expect(await s.aggregate()).toEqual(await service().aggregate());
    readFileMock.mockClear();
    await s.notebook();
    await s.aggregate();
    expect(readFileMock.mock.calls.length).toBe(0);
  });

  it("re-reads after a flag change", async () => {
    const s = service();
    await s.notebook();
    await s.setFlag("a", findingKey(f("生存", "a1", "e1")), "done");
    const nb = await s.notebook();
    expect(nb.find((g) => g.category === "survival")!.done).toBe(1);
    // and after a flags file written by someone else, replaced by rename
    const tmp = join(dir, "b", "findingFlags.json.tmp");
    put(
      tmp,
      JSON.stringify({ [findingKey(f("打断", "b1", "e2"))]: "recurring" }),
    );
    renameSync(tmp, join(dir, "b", "findingFlags.json"));
    const aged = Date.now() / 1000 - 60;
    utimesSync(join(dir, "b", "findingFlags.json"), aged, aged);
    expect(
      (await s.notebook()).find((g) => g.category === "interrupts")!.recurring,
    ).toBe(1);
  });

  it("re-reads after an analysis rewrite, including a same-size in-place rewrite", async () => {
    const s = service();
    expect(await titles(s)).toEqual(["a:a1", "b:b1"]);
    writeCache("a", "analysis-v2.zh.json", 1000, [f("生存", "a2", "e1")]);
    expect(await titles(s)).toEqual(["a:a2", "b:b1"]);
    const before = readFileSync(join(dir, "a", "analysis-v2.zh.json"), "utf-8");
    writeCache("a", "analysis-v2.zh.json", 1000, [f("生存", "a3", "e1")]);
    expect(
      readFileSync(join(dir, "a", "analysis-v2.zh.json"), "utf-8").length,
    ).toBe(before.length);
    expect(await titles(s)).toEqual(["a:a3", "b:b1"]);
  });

  it("re-reads after a meta.json rewrite (MatchStore store / index rebuild)", async () => {
    const s = service();
    await s.notebook();
    writeMeta("a", 1000, "Lose");
    const e = (await s.notebook())
      .flatMap((g) => g.entries)
      .find((x) => x.matchId === "a")!;
    expect(e.result).toBe("Lose");
  });

  it("follows matches added and removed", async () => {
    const s = service();
    await s.notebook();
    writeMatch("c", 3000, [f("生存", "c1", "e3")]);
    expect(await titles(s)).toEqual(["a:a1", "b:b1", "c:c1"]);
    rmSync(join(dir, "b"), { recursive: true });
    expect(await titles(s)).toEqual(["a:a1", "c:c1"]);
    // a re-created directory with other content is not answered from the old row
    writeMatch("b", 2000, [f("打断", "b9", "e2")]);
    expect(await titles(s)).toEqual(["a:a1", "b:b9", "c:c1"]);
  });

  it("an earlier candidate that appears or becomes valid takes over", async () => {
    rmSync(join(dir, "a", "analysis-v2.zh.json"));
    writeCache("a", "analysis-v2.en.json", 1000, [f("生存", "a-en", "e1")]);
    const s = service();
    let e = (await s.notebook())
      .flatMap((g) => g.entries)
      .find((x) => x.matchId === "a")!;
    expect([e.title, e.contentLang]).toEqual(["a-en", "en"]);
    put(join(dir, "a", "analysis-v2.zh.json"), "{corrupt");
    e = (await s.notebook())
      .flatMap((g) => g.entries)
      .find((x) => x.matchId === "a")!;
    expect(e.title).toBe("a-en");
    writeCache("a", "analysis-v2.zh.json", 1000, [f("生存", "a-zh", "e1")]);
    e = (await s.notebook())
      .flatMap((g) => g.entries)
      .find((x) => x.matchId === "a")!;
    expect([e.title, e.contentLang]).toEqual(["a-zh", "zh"]);
  });

  it("a language switch re-reads with the other language first", async () => {
    writeCache("a", "analysis-v2.en.json", 1000, [f("生存", "a-en", "e1")]);
    const s = service();
    expect(await titles(s)).toEqual(["a:a1", "b:b1"]);
    lang = "en";
    expect(await titles(s)).toEqual(["a:a-en", "b:b1"]);
    lang = "zh";
    expect(await titles(s)).toEqual(["a:a1", "b:b1"]);
  });

  it("a stale PROMPT_VERSION slot stays out, and its rewrite to the current version comes in", async () => {
    put(
      join(dir, "b", "analysis-v2.zh.json"),
      JSON.stringify({
        schemaVersion: 1,
        promptVersion: PROMPT_VERSION - 1,
        language: "zh",
        createdAt: 2000,
        result: {
          findings: [f("打断", "old", "e2")],
          dropped: 0,
          hadNarration: true,
        },
      }),
    );
    const s = service();
    expect(await titles(s)).toEqual(["a:a1"]);
    expect(await s.listAnalyzed()).toEqual(["a"]);
    writeCache("b", "analysis-v2.zh.json", 2000, [f("打断", "b2", "e2")]);
    expect(await titles(s)).toEqual(["a:a1", "b:b2"]);
  });

  it("a changed round ref re-reads the round's facts", async () => {
    mkdirSync(join(dir, "r2"), { recursive: true });
    writeCache("r2", "analysis-v2.zh.json", 1500, [f("生存", "r2", "e9")]);
    lobbies.set("r2", { lobbyId: "a", index: 1, startTime: 1500, win: true });
    const s = service();
    let e = (await s.notebook())
      .flatMap((g) => g.entries)
      .find((x) => x.matchId === "r2")!;
    expect([e.result, e.lobbyId, e.roundIndex]).toEqual(["Win", "a", 1]);
    lobbies.set("r2", { lobbyId: "a", index: 1, startTime: 1500, win: false });
    e = (await s.notebook())
      .flatMap((g) => g.entries)
      .find((x) => x.matchId === "r2")!;
    expect(e.result).toBe("Lose");
    // the lobby's meta.json is read for a round without its own: its rewrite counts
    put(
      join(dir, "a", "meta.json"),
      JSON.stringify({
        id: "a",
        startTime: 1000,
        zoneId: "9999",
        result: "Win",
        bracket: "3v3",
      }),
    );
    e = (await s.notebook())
      .flatMap((g) => g.entries)
      .find((x) => x.matchId === "r2")!;
    expect(e.zoneId).toBe("9999");
  });

  it("listAnalyzed keeps its own memo and follows the self-review switch", async () => {
    const s = service();
    expect((await s.listAnalyzed()).sort()).toEqual(["a", "b"]);
    await s.notebook();
    readFileMock.mockClear();
    expect((await s.listAnalyzed()).sort()).toEqual(["a", "b"]);
    expect(readFileMock.mock.calls.length).toBe(0);
    selfReview = true; // a self-review-off result is not current with the switch on
    expect(await s.listAnalyzed()).toEqual([]);
    selfReview = false;
    expect((await s.listAnalyzed()).sort()).toEqual(["a", "b"]);
  });
  it("a file modified within the racy window is read again on the next scan", async () => {
    const fresh = join(dir, "a", "analysis-v2.zh.json");
    writeFileSync(fresh, cacheDoc(1000, [f("生存", "fresh", "e1")]));
    // An mtime an hour ahead stays inside the window however long the
    // worker pauses (a future mtime never counts as settled).
    const ahead = Date.now() / 1000 + 3600;
    utimesSync(fresh, ahead, ahead);
    const s = service();
    expect(await titles(s)).toEqual(["a:fresh", "b:b1"]);
    readFileMock.mockClear();
    expect(await titles(s)).toEqual(["a:fresh", "b:b1"]);
    const paths = readFileMock.mock.calls.map((c) => String(c[0]));
    expect(
      paths.some((p) => p.endsWith(join("a", "analysis-v2.zh.json"))),
    ).toBe(true);
    expect(paths.some((p) => p.includes(join(dir, "b")))).toBe(false);
  });

  it("a transient read error is not kept: the next scan reads the file again", async () => {
    await service().setFlag("a", findingKey(f("生存", "a1", "e1")), "done");
    const flags = join(dir, "a", "findingFlags.json");
    const aged = Date.now() / 1000 - 60;
    utimesSync(flags, aged, aged);
    const s = service();
    // the scan reads in parallel: route the one EBUSY to the flags file only
    let busyServed = false;
    readFileMock.mockImplementation(
      async (path: unknown, ...rest: unknown[]) => {
        const actual = await vi.importActual<typeof import("fs")>("fs");
        if (String(path) === flags && !busyServed) {
          busyServed = true;
          throw Object.assign(new Error("busy"), { code: "EBUSY" });
        }
        return actual.promises.readFile(
          path as string,
          ...(rest as [BufferEncoding]),
        );
      },
    );
    const done = async () =>
      (await s.notebook()).find((g) => g.category === "survival")!.done;
    expect(await done()).toBe(0);
    expect(busyServed).toBe(true);
    expect(await done()).toBe(1);
    expect(await done()).toBe(1);
  });

  it("a malformed finding entry does not drop the match", async () => {
    put(
      join(dir, "b", "analysis-v2.zh.json"),
      JSON.stringify({
        schemaVersion: 1,
        promptVersion: PROMPT_VERSION,
        language: "zh",
        createdAt: 2000,
        result: {
          findings: [null, f("打断", "b5", "e2")],
          dropped: 0,
          hadNarration: true,
        },
      }),
    );
    const s = service();
    expect((await s.listAnalyzed()).sort()).toEqual(["a", "b"]);
    expect(await titles(s)).toEqual(["a:a1", "b:b5"]);
  });
});
