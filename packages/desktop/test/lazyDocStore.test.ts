import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";

import { MatchStore } from "../src/main/matchStore";
import { parseDocBytes } from "../src/shared/parseDocBytes";
import { composeLazyDoc, parseRoundBytes } from "../src/shared/parseLazyDoc";
import {
  parseRoundHeads,
  type RoundHead,
  scanRoundOffsets,
} from "../src/shared/roundOffsets";
import { loadMatchFixture } from "./fixtures/loadFixture";

/** perf-1 端到端判据:getLazy(shell+round0) + getRound 逐轮补齐后,与
 * get() 整档字节 → parseDocBytes 的结果深等。sidecar 由测试直写(生产由
 * roundsIdxWorker 写同一格式;格式漂移会被这里的 stat 守卫/深等抓住)。 */
describe("MatchStore 懒加载路径", () => {
  const dir = mkdtempSync(join(tmpdir(), "gl-lazy-"));
  const id = "lobby1";
  const m = loadMatchFixture();
  const doc = {
    schemaVersion: 1,
    storedAt: 1,
    kind: "shuffle",
    data: {
      kind: "shuffle",
      startTime: 1,
      endTime: 2,
      result: "3/6",
      // a document the parser wrote with its lobby's instant (T268)
      rounds: [
        { ...m, lobbyStatedStartTime: null },
        {
          id: "r2",
          sequenceNumber: 1,
          startTime: 500,
          winningTeamId: 1,
          playerTeamId: 0,
          units: {},
          lobbyStatedStartTime: null,
        },
        {
          id: "r3",
          sequenceNumber: 2,
          startTime: 900,
          playerTeamId: 0,
          units: {},
          lobbyStatedStartTime: null,
        },
      ],
    },
  };

  const writeSidecar = (matchDir: string, buf: Buffer) => {
    const off = scanRoundOffsets(buf)!;
    const st = statSync(join(matchDir, "match.json"));
    writeFileSync(
      join(matchDir, "rounds.idx.json"),
      JSON.stringify({
        v: 1,
        fileSize: st.size,
        mtimeMs: st.mtimeMs,
        arrayOpenEnd: off.arrayOpenEnd,
        arrayClose: off.arrayClose,
        rounds: off.rounds,
      }),
    );
  };

  const setup = () => {
    const matchDir = join(dir, id);
    mkdirSync(matchDir, { recursive: true });
    const buf = Buffer.from(JSON.stringify(doc));
    writeFileSync(join(matchDir, "match.json"), buf);
    writeFileSync(
      join(matchDir, "meta.json"),
      JSON.stringify({ id, kind: "shuffle", startTime: 1, endTime: 2 }),
    );
    writeSidecar(matchDir, buf);
    const s = new MatchStore(dir);
    (s as unknown as { index: Map<string, unknown> }).index.set(id, {
      id,
      kind: "shuffle",
      slimmed: true,
      statedInstant: true,
      lobbyInstant: true,
      // a doc stored by the current parser (GH #256 Pa5 mark)
      absorbVictims: true,
    });
    return s;
  };
  /** A fresh store over the files as they are now (no re-write). */
  const setup2 = () => {
    const s = new MatchStore(dir);
    (s as unknown as { index: Map<string, unknown> }).index.set(id, {
      id,
      kind: "shuffle",
      slimmed: true,
    });
    return s;
  };

  it("perRound:shell+round0+逐轮 getRound == 整档 parseDocBytes", async () => {
    const s = setup();
    const lazy = await s.getLazy(id);
    expect(lazy?.mode).toBe("perRound");
    if (lazy?.mode !== "perRound") return;
    expect(lazy.roundCount).toBe(3);
    const composed = composeLazyDoc(
      lazy.shell,
      lazy.round0,
      lazy.roundCount,
    ) as { data: { rounds: unknown[] } };
    expect(composed).not.toBeNull();
    for (let i = 1; i < lazy.roundCount; i++) {
      const rb = await s.getRound(id, i);
      expect(rb).toBeInstanceOf(Buffer);
      composed.data.rounds[i] = parseRoundBytes(rb);
    }
    const whole = parseDocBytes(await s.get(id));
    expect(composed).toEqual(whole);
  });

  // T446 (codex 85-tk-L2-T446-1 #1): a round read alone cannot reach round
  // 0's instant — a shuffle stored before the parser kept the lobby's opens
  // whole, and the consumer backfills every round from round 0
  it("没有 lobbyInstant 的 shuffle:回落整档 full,消费侧每回合补上序号 0 的时刻", async () => {
    const lid = "lobby-old";
    const A = 1_792_022_000_000;
    const old = {
      ...doc,
      data: {
        ...doc.data,
        rounds: [
          { id: "q1", sequenceNumber: 0, units: {}, statedStartTime: A },
          {
            id: "q2",
            sequenceNumber: 1,
            units: {},
            statedStartTime: A + 700_000,
          },
        ],
      },
    };
    const matchDir = join(dir, lid);
    mkdirSync(matchDir, { recursive: true });
    const buf = Buffer.from(JSON.stringify(old));
    writeFileSync(join(matchDir, "match.json"), buf);
    writeSidecar(matchDir, buf);
    const s = new MatchStore(dir);
    (s as unknown as { index: Map<string, unknown> }).index.set(lid, {
      id: lid,
      kind: "shuffle",
      slimmed: true,
      statedInstant: true,
    });
    const lazy = await s.getLazy(lid);
    expect(lazy?.mode).toBe("full");
    if (lazy?.mode !== "full") return;
    const parsed = parseDocBytes(lazy.bytes) as {
      data: { rounds: Array<{ lobbyStatedStartTime?: number | null }> };
    };
    expect(parsed.data.rounds.map((r) => r.lobbyStatedStartTime)).toEqual([
      A,
      A,
    ]);
  });

  it("未标记、第 0 轮也没有 victimId(GH #256 Pa5 的老文档):有 raw.txt 才整档打开", async () => {
    const s = setup();
    const inner = s as unknown as {
      index: Map<string, Record<string, unknown>>;
    };
    const { absorbVictims: _drop, ...meta } = inner.index.get(id)!;
    inner.index.set(id, meta);
    // no raw.txt: nothing can backfill it, the lazy path stays (codex T469-1b #2)
    expect((await s.getLazy(id))?.mode).toBe("perRound");
    // with raw.txt: the whole doc is opened, whose read decides
    writeFileSync(join(dir, id, "raw.txt"), "x\n");
    try {
      expect((await s.getLazy(id))?.mode).toBe("full");
    } finally {
      rmSync(join(dir, id, "raw.txt"));
    }
  });

  it("越界轮号:null", async () => {
    const s = setup();
    expect(await s.getRound(id, 99)).toBeNull();
    expect(await s.getRound("nope", 0)).toBeNull();
  });

  it("sidecar 过期(match.json 被重写):回落整档 full 模式", async () => {
    const s = setup();
    // 重写 match.json(模拟 slim 自愈)但不更新 sidecar → stat 守卫失配
    const matchDir = join(dir, id);
    writeFileSync(
      join(matchDir, "match.json"),
      JSON.stringify({ ...doc, storedAt: 2 }),
    );
    const lazy = await s.getLazy(id);
    expect(lazy?.mode).toBe("full");
    if (lazy?.mode !== "full") return;
    expect(parseDocBytes(lazy.bytes)).toEqual(parseDocBytes(await s.get(id)));
    expect(await s.getRound(id, 1)).toBeNull();
  });

  // T220 codex #1 (folded into T200): the sidecar is validated by a stat of
  // the path, the file is opened after it. A self-heal that replaces
  // match.json in between must not have its bytes read at the old offsets.
  it("校验之后、打开之前文件被换掉:不按旧偏移读(否则读到的是另一轮的合法 JSON)", async () => {
    const s = setup();
    const matchDir = join(dir, id);
    // same byte length, rounds 2 and 3 swapped: the old offsets of round 2
    // address round 3's bytes, and they parse
    const swapped = {
      ...doc,
      data: {
        ...doc.data,
        rounds: [doc.data.rounds[0], doc.data.rounds[2], doc.data.rounds[1]],
      },
    };
    const inner = s as unknown as {
      readRoundsIdx: (id: string) => unknown;
    };
    const validate = inner.readRoundsIdx.bind(s);
    let swaps = 0;
    inner.readRoundsIdx = (x: string) => {
      const idx = validate(x);
      // the heal's atomic replace lands here
      const tmp = join(matchDir, "match.json.tmp");
      writeFileSync(tmp, JSON.stringify(swapped));
      const later = new Date(Date.now() + 5_000 + swaps++ * 1_000);
      utimesSync(tmp, later, later);
      renameSync(tmp, join(matchDir, "match.json"));
      return idx;
    };
    // before the handle check this returned {"id":"r3","sequenceNumber":2,…}
    expect(await s.getRound(id, 1)).toBeNull();
    const lazy = await s.getLazy(id);
    expect(lazy?.mode).toBe("full");
    if (lazy?.mode !== "full") return;
    // the whole document, as it is on disk now
    const now = parseDocBytes(lazy.bytes) as typeof swapped;
    expect(now.data.rounds.map((r) => (r as { id?: string }).id)).toEqual(
      swapped.data.rounds.map((r) => (r as { id?: string }).id),
    );
  });

  // GH #255 M4: rounds 2+ keep their analysis cache under their own id, with
  // no meta.json; the v2 sidecar records the round ids so they map back.
  it("parseRoundHeads:按 rounds 顺序取每轮 id、开始时间、胜负(不知道就是 null)", () => {
    const buf = Buffer.from(JSON.stringify(doc));
    const off = scanRoundOffsets(buf)!;
    const heads = parseRoundHeads(buf, off.rounds);
    expect(heads.map((h) => h.id)).toEqual([
      (m as { id?: string }).id ?? null,
      "r2",
      "r3",
    ]);
    expect(heads[1]).toEqual({ id: "r2", startTime: 500, win: false });
    expect(heads[2]).toEqual({ id: "r3", startTime: 900, win: null });
  });

  const heads: RoundHead[] = [
    { id, startTime: 1, win: true },
    { id: "r2", startTime: 500, win: false },
    { id: "r3", startTime: 900, win: null },
  ];

  it("roundLobbyMap:v2 sidecar 的每轮 → 大厅、轮序号、本轮开始与胜负;v1 不映射(GH #255 M4)", () => {
    const s = setup(); // v1 sidecar
    expect(s.roundLobbyMap().size).toBe(0);
    // the batch's owner (batchOwnership.ts) is told which lobbies these are
    expect([id, "r2"].map((x) => s.roundsOf(x))).toEqual([null, ["r2"]]);
    expect([id, "r2"].map((x) => s.isListed(x))).toEqual([true, false]);
    const idxPath = join(dir, id, "rounds.idx.json");
    const v1 = JSON.parse(readFileSync(idxPath, "utf-8")) as Record<
      string,
      unknown
    >;
    writeFileSync(idxPath, JSON.stringify({ ...v1, v: 2, heads }));
    expect(setup2().roundsOf(id)).toEqual([id, "r2", "r3"]);
    // not whole: a round short, or one without its id
    for (const part of [
      heads.slice(0, 1),
      [...heads.slice(0, 2), { ...heads[2], id: null }],
    ]) {
      writeFileSync(idxPath, JSON.stringify({ ...v1, v: 2, heads: part }));
      expect(setup2().roundsOf(id)).toBeNull();
    }
    writeFileSync(idxPath, JSON.stringify({ ...v1, v: 2, heads }));
    const map = setup2().roundLobbyMap();
    expect(map.get(id)).toEqual({
      lobbyId: id,
      index: 0,
      startTime: 1,
      win: true,
    });
    expect(map.get("r2")).toEqual({
      lobbyId: id,
      index: 1,
      startTime: 500,
      win: false,
    });
    expect(map.get("r3")).toEqual({
      lobbyId: id,
      index: 2,
      startTime: 900,
      win: null,
    });
    // a malformed v2 (heads not an array) maps nothing and does not throw
    writeFileSync(idxPath, JSON.stringify({ ...v1, v: 2, heads: {} }));
    expect(setup2().roundLobbyMap().size).toBe(0);
    expect(setup2().roundsOf(id)).toBeNull();
  });

  it("自愈改写了 shuffle 的 match.json → 等在途的构建结束后重建 v2 sidecar,第 2 轮起照样找得到大厅(B284 #3)", async () => {
    const matchDir = join(dir, id);
    const writeV2 = () => {
      writeSidecar(matchDir, readFileSync(join(matchDir, "match.json")));
      const idxPath = join(matchDir, "rounds.idx.json");
      const v1 = JSON.parse(readFileSync(idxPath, "utf-8")) as object;
      writeFileSync(idxPath, JSON.stringify({ ...v1, v: 2, heads }));
    };
    const run = async (changed: boolean) => {
      const s = setup();
      writeV2();
      expect(s.roundLobbyMap().get("r2")?.lobbyId).toBe(id);
      const inner = s as unknown as {
        index: Map<string, Record<string, unknown>>;
        idxBuilding: Map<string, Promise<boolean>>;
        runSlimHeal: (f: string) => Promise<{ ok: boolean; changed?: boolean }>;
        runRoundsIdxBuild: (x: string) => Promise<boolean>;
        queueSlimHeal: (x: string) => Promise<void> | undefined;
      };
      inner.index.set(id, { ...inner.index.get(id), slimmed: false });
      inner.runSlimHeal = async (f) => {
        // the worker writes the slimmed doc back: size and mtime move
        if (changed) writeFileSync(f, `${readFileSync(f, "utf-8")}\n`);
        return { ok: true, changed };
      };
      const built: string[] = [];
      inner.runRoundsIdxBuild = async (x) => {
        built.push(x);
        writeV2();
        return true;
      };
      // a build already running read the bytes before the heal
      let finishInFlight!: () => void;
      inner.idxBuilding.set(
        id,
        new Promise<boolean>((r) => {
          finishInFlight = () => r(true);
        }),
      );
      await inner.queueSlimHeal(id);
      if (changed) expect(s.roundLobbyMap().has("r2")).toBe(false);
      expect(built).toEqual([]);
      inner.idxBuilding.delete(id);
      finishInFlight();
      await new Promise((r) => setTimeout(r, 0));
      return { s, built };
    };
    const healed = await run(true);
    expect(healed.built).toEqual([id]);
    expect(healed.s.roundLobbyMap().get("r2")).toEqual({
      lobbyId: id,
      index: 1,
      startTime: 500,
      win: false,
    });
    // mutation: a heal that wrote nothing back leaves the sidecar alone
    expect((await run(false)).built).toEqual([]);
  });

  it("启动回填:v1 sidecar 照样懒打开，但会被重建成 v2;v2 跳过(GH #255 M4)", async () => {
    const s = setup(); // v1
    const inner = s as unknown as {
      runRoundsIdxBuild: (id: string) => Promise<boolean>;
    };
    const built: string[] = [];
    inner.runRoundsIdxBuild = async (x: string) => {
      built.push(x);
      return true;
    };
    expect((await s.getLazy(id))?.mode).toBe("perRound");
    expect(await s.backfillRoundsIdx()).toEqual({ built: 1 });
    expect(built).toEqual([id]);

    const idxPath = join(dir, id, "rounds.idx.json");
    const v1 = JSON.parse(readFileSync(idxPath, "utf-8")) as Record<
      string,
      unknown
    >;
    writeFileSync(idxPath, JSON.stringify({ ...v1, v: 2, heads }));
    const s2 = setup2();
    const inner2 = s2 as unknown as typeof inner;
    built.length = 0;
    inner2.runRoundsIdxBuild = async (x: string) => {
      built.push(x);
      return true;
    };
    expect(await s2.backfillRoundsIdx()).toEqual({ built: 0 });
    expect(built).toEqual([]);
  });

  it("非 shuffle:full 模式", async () => {
    const s = setup();
    const mid = "arena1";
    mkdirSync(join(dir, mid), { recursive: true });
    writeFileSync(
      join(dir, mid, "match.json"),
      JSON.stringify({ schemaVersion: 1, kind: "match", data: m }),
    );
    (s as unknown as { index: Map<string, unknown> }).index.set(mid, {
      id: mid,
      kind: "match",
      slimmed: true,
    });
    const lazy = await s.getLazy(mid);
    expect(lazy?.mode).toBe("full");
  });
});
