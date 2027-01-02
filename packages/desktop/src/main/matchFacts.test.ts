import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { GladLogParser, type GladMatch, type GladShuffle } from "@gladlog/parser";
import { afterEach, describe, expect, it, vi } from "vitest";

import { replaceFileSync } from "../shared/atomicWrite";
import type { FactsProducer, MatchFacts } from "../shared/matchFacts";
import { createMatchFactsService, type FactsRun } from "./matchFacts";
import { buildMatchFacts } from "./matchFactsBuild";
import {
  FACTS_FILE,
  FACTS_MAX_ATTEMPTS,
  FACTS_META_FILE,
  factsNeeded,
  noteFactsFailure,
  readFactsMeta,
  readMatchFacts,
  writeMatchFacts,
} from "./matchFactsFile";
import { MatchStore } from "./matchStore";

const V1: FactsProducer = { schema: 1, prompt: 1, app: "1.0.0" };
const V2: FactsProducer = { ...V1, app: "1.0.1" };
const roots: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});
const tmp = () => {
  const r = mkdtempSync(join(tmpdir(), "match-facts-"));
  roots.push(r);
  return r;
};
const facts = (producer: FactsProducer, matchId = "m"): MatchFacts => ({
  producer,
  matchId,
  kind: "match",
  dropped: 0,
  rounds: [],
});

describe("事实文件", () => {
  const stored = () => {
    const dir = tmp();
    writeFileSync(join(dir, "raw.txt"), "x");
    return dir;
  };

  it("没有、版本不同或文件丢了就要重算;同版本的不用", () => {
    const dir = stored();
    expect(factsNeeded(dir, V1)).toBe(true);
    writeMatchFacts(dir, facts(V1));
    expect(factsNeeded(dir, V1)).toBe(false);
    expect(factsNeeded(dir, V2)).toBe(true);
    rmSync(join(dir, FACTS_FILE));
    expect(factsNeeded(dir, V1)).toBe(true);
  });

  it("没有原始日志就不算,已有的事实留着", () => {
    const dir = stored();
    writeMatchFacts(dir, facts(V1));
    rmSync(join(dir, "raw.txt"));
    expect(factsNeeded(dir, V2)).toBe(false);
    expect(readMatchFacts(dir)?.producer).toEqual(V1);
  });

  it("新版本整份替换,不留旧内容", () => {
    const dir = stored();
    writeMatchFacts(dir, { ...facts(V1), dropped: 7 });
    writeMatchFacts(dir, facts(V2));
    expect(readMatchFacts(dir)).toEqual(facts(V2));
    expect(existsSync(join(dir, `${FACTS_FILE}.tmp`))).toBe(false);
  });

  it("算失败保留旧事实,试满次数后等下个版本", () => {
    const dir = stored();
    writeMatchFacts(dir, facts(V1));
    for (let i = 0; i < FACTS_MAX_ATTEMPTS; i++) {
      expect(factsNeeded(dir, V2)).toBe(true);
      noteFactsFailure(dir, V2, "boom");
    }
    expect(factsNeeded(dir, V2)).toBe(false);
    expect(readMatchFacts(dir)?.producer).toEqual(V1);
    expect(readFactsMeta(dir)).toMatchObject({ status: "failed", reason: "boom" });
    expect(factsNeeded(dir, { ...V2, app: "1.0.2" })).toBe(true);
  });

  it("目标被别的程序占住:新的写不进去,旧的还在", () => {
    const path = join(stored(), "f");
    writeFileSync(path, "old");
    expect(() =>
      replaceFileSync(path, "new", {
        writeFileSync,
        renameSync: () => {
          throw Object.assign(new Error("held"), { code: "EPERM" });
        },
        unlinkSync,
        sleep: () => {},
      }),
    ).toThrow("held");
    expect(readFileSync(path, "utf8")).toBe("old");
    expect(existsSync(`${path}.tmp`)).toBe(false);
  });

  it("坏文件当没有,不抛错", () => {
    const dir = stored();
    writeFileSync(join(dir, FACTS_FILE), "not gzip");
    writeFileSync(join(dir, FACTS_META_FILE), "{");
    expect(readMatchFacts(dir)).toBeNull();
    expect(factsNeeded(dir, V1)).toBe(true);
  });
});

describe("从原始日志重算", () => {
  const open = (s: string, bracket: string) =>
    `6/30/2026 12:00:${s}.000-4  ARENA_MATCH_START,1825,41,${bracket},1`;
  // a pet: a player without COMBATANT_INFO is an outsider and is left out
  const cast = (s: string, spell: number) =>
    `6/30/2026 12:00:${s}.000-4  SPELL_CAST_SUCCESS,Pet-0-1-2-3-4-0000000001,"Cat",0x1111,0x80000000,0000000000000000,nil,0x80000000,0x80000000,${spell},"Test Spell",0x1,Pet-0-1-2-3-4-0000000001,0000000000000000,100,100,0,0,0,0,0,0,3,10,10,0,1.00,-1.00,0,1.0,70`;
  const close = "6/30/2026 12:00:30.000-4  ARENA_MATCH_END,1,30,1500,1501";
  const store = (lines: string[]) => {
    const docs: (GladMatch | GladShuffle)[] = [];
    const parser = new GladLogParser()
      .on("match", (d) => docs.push(d))
      .on("shuffle", (d) => docs.push(d));
    for (const l of lines) parser.push(l);
    parser.end();
    const s = new MatchStore(tmp());
    const heard: string[] = [];
    s.onStored = (id) => heard.push(id);
    const { meta } = s.store(docs[0]!);
    s.store(docs[0]!);
    // told once: the second store is a duplicate
    expect(heard).toEqual([meta!.id]);
    return { dir: s.dirOf(meta!.id)!, doc: docs[0]! };
  };
  const shuffle = [
    open("00", "Rated Solo Shuffle"), cast("01", 2983),
    open("10", "Rated Solo Shuffle"), cast("11", 1953),
    open("20", "Rated Solo Shuffle"), cast("21", 642), close,
  ];

  it("单排按轮各一份,每轮只有自己的事件", async () => {
    const { dir, doc } = store(shuffle);
    const f = await buildMatchFacts(dir, V1);
    if (doc.kind !== "shuffle") throw new Error("not a shuffle");
    expect(f.rounds.map((r) => r.roundId)).toEqual(doc.rounds.map((r) => r.id));
    expect(f.rounds.map((r) => r.sequence)).toEqual(
      doc.rounds.map((r) => r.sequenceNumber),
    );
    const at = f.rounds[0]!.log.events.columns.indexOf("spell");
    expect(f.rounds.map((r) => r.log.events.rows.map((e) => e[at]))).toEqual([
      ["2983"], ["1953"], ["642"],
    ]);
  });

  it("原始日志和存下的对局对不上就报错,不写别场的事实", async () => {
    const { dir } = store(shuffle);
    const meta = join(dir, "meta.json");
    writeFileSync(
      meta,
      JSON.stringify({ ...JSON.parse(readFileSync(meta, "utf8")), id: "other" }),
    );
    await expect(buildMatchFacts(dir, V1)).rejects.toThrow("another match");
  });
});

describe("后台重算", () => {
  const library = (ids: string[]) => {
    const root = tmp();
    for (const id of ids) {
      mkdirSync(join(root, id));
      writeFileSync(join(root, id, "raw.txt"), "x");
    }
    return root;
  };
  const service = (root: string, ids: string[], run?: FactsRun) => {
    const ran: string[] = [];
    const log: string[] = [];
    const s = createMatchFactsService({
      producer: V1,
      ids: () => ids,
      dirOf: (id) => join(root, id),
      log: (l) => log.push(l),
      restMs: 0,
      run: async (dir, producer, signal) => {
        ran.push(dir.slice(root.length + 1));
        if (run) return run(dir, producer, signal);
        writeMatchFacts(dir, facts(producer));
        return { ok: true };
      },
    });
    return { s, ran, log };
  };

  it("从最新的开始逐场算;已是当前版本的跳过", async () => {
    const ids = ["c", "b", "a"];
    const root = library(ids);
    writeMatchFacts(join(root, "b"), facts(V1));
    const { s, ran } = service(root, ids);
    s.refresh();
    await s.idle();
    expect(ran).toEqual(["c", "a"]);
    s.refresh();
    await s.idle();
    expect(ran).toEqual(["c", "a"]);
  });

  it("刚打完的插到旧对局前面,同时只算一场", async () => {
    const ids = ["c", "b", "a"];
    const root = library([...ids, "new"]);
    let running = 0;
    const { s, ran } = service(root, ids, async (dir, producer) => {
      expect(++running).toBe(1);
      if (dir.endsWith("c")) s.add("new");
      await Promise.resolve();
      writeMatchFacts(dir, facts(producer));
      running--;
      return { ok: true };
    });
    s.refresh();
    await s.idle();
    expect(ran).toEqual(["c", "new", "b", "a"]);
  });

  it("竞技场里不算,出来后接着算", async () => {
    const root = library(["a"]);
    const { s, ran } = service(root, ["a"]);
    s.inArena(true);
    s.refresh();
    await new Promise((r) => setTimeout(r, 20));
    expect(ran).toEqual([]);
    s.inArena(false);
    await s.idle();
    expect(ran).toEqual(["a"]);
  });

  it("算到一半进了竞技场:停下,出来重算,不算失败", async () => {
    const root = library(["a"]);
    let tries = 0;
    const { s, ran } = service(root, ["a"], (dir, producer, signal) => {
      if (++tries > 1) {
        writeMatchFacts(dir, facts(producer));
        return Promise.resolve({ ok: true });
      }
      return new Promise((resolve) => {
        signal.addEventListener("abort", () =>
          resolve({ ok: false, reason: "interrupted" }),
        );
        setTimeout(() => s.inArena(true), 0);
      });
    });
    s.refresh();
    await vi.waitFor(() => expect(tries).toBe(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(ran).toEqual(["a"]);
    expect(readFactsMeta(join(root, "a"))).toBeNull();
    s.inArena(false);
    await s.idle();
    expect(ran).toEqual(["a", "a"]);
    expect(readFactsMeta(join(root, "a"))?.status).toBe("ok");
  });

  it("一次存进很多场(导入):后存的先算;启动阶段先等着", async () => {
    const root = library(["x", "y", "z"]);
    const { s, ran } = service(root, []);
    for (const id of ["x", "y", "z"]) s.add(id);
    await new Promise((r) => setTimeout(r, 10));
    expect(ran).toEqual([]);
    s.refresh();
    await s.idle();
    expect(ran).toEqual(["z", "y", "x"]);
  });

  it("一场失败不挡后面的,并记下次数", async () => {
    const root = library(["b", "a"]);
    const { s, ran, log } = service(root, ["b", "a"], async (dir, producer) => {
      if (dir.endsWith("b")) return { ok: false, reason: "bad log" };
      writeMatchFacts(dir, facts(producer));
      return { ok: true };
    });
    s.refresh();
    await s.idle();
    expect(ran).toEqual(["b", "a"]);
    expect(readFactsMeta(join(root, "b"))).toMatchObject({ attempts: 1 });
    expect(log.join()).toContain("bad log");
  });

  it("退出后不再开新的,被打断的不算失败", async () => {
    const root = library(["b", "a"]);
    const { s, ran } = service(root, ["b", "a"], async () => {
      s.stop();
      return { ok: false, reason: "worker exited (1)" };
    });
    s.refresh();
    await s.idle();
    expect(ran).toEqual(["b"]);
    expect(readFactsMeta(join(root, "b"))).toBeNull();
  });
});
