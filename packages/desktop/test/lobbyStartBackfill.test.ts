import { mkdtempSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

import { needsHeal, stageMatch } from "../src/main/matchStore";
import { backfillLobbyStart } from "../src/shared/statedStartBackfill";
import { loadMatchFixture } from "./fixtures/loadFixture";

// pipeline T446 (codex 85-tk-L2-T438-1 #1): a Solo Shuffle stored before the
// parser kept lobbyStatedStartTime (T268) — the report converts each round
// alone, so every round must carry its lobby's instant.

describe("backfillLobbyStart", () => {
  const A = 1_800_000_000_000;

  it("shuffle:每个缺字段的回合写入序号 0 回合的 statedStartTime(存档顺序无关)", () => {
    const doc = {
      data: {
        rounds: [
          { sequenceNumber: 2, statedStartTime: A + 200_000 },
          { sequenceNumber: 0, statedStartTime: A },
          { sequenceNumber: 1, statedStartTime: A + 100_000 },
        ],
      },
    };
    expect(backfillLobbyStart(doc)).toEqual({ changed: true, complete: true });
    expect(
      doc.data.rounds.map(
        (r) => (r as { lobbyStatedStartTime?: number }).lobbyStatedStartTime,
      ),
    ).toEqual([A, A, A]);
  });

  it("序号 0 回合的开局行没写偏移(null)→ 大厅时刻也是 null,与解析器一致", () => {
    const doc = {
      data: {
        rounds: [
          { sequenceNumber: 0, statedStartTime: null },
          { sequenceNumber: 1, statedStartTime: A },
        ],
      },
    };
    expect(backfillLobbyStart(doc)).toEqual({ changed: true, complete: true });
    expect(
      doc.data.rounds.map(
        (r) =>
          (r as { lobbyStatedStartTime?: number | null }).lobbyStatedStartTime,
      ),
    ).toEqual([null, null]);
  });

  it("已有字段(数字或 null)不动;全都有 → changed false、complete true", () => {
    const doc = {
      data: {
        rounds: [
          {
            sequenceNumber: 0,
            statedStartTime: A,
            lobbyStatedStartTime: A - 1,
          },
          {
            sequenceNumber: 1,
            statedStartTime: A + 1,
            lobbyStatedStartTime: null,
          },
        ],
      },
    };
    expect(backfillLobbyStart(doc)).toEqual({ changed: false, complete: true });
    expect(doc.data.rounds[0]!.lobbyStatedStartTime).toBe(A - 1);
    expect(doc.data.rounds[1]!.lobbyStatedStartTime).toBeNull();
  });

  it("没有序号 0、序号 0 重复、或序号 0 没有 statedStartTime → 什么都不写,complete false", () => {
    for (const rounds of [
      [
        { sequenceNumber: 1, statedStartTime: A },
        { sequenceNumber: 2, statedStartTime: A + 1 },
      ],
      [
        { sequenceNumber: 0, statedStartTime: A },
        { sequenceNumber: 0, statedStartTime: A + 1 },
      ],
      [{ sequenceNumber: 0 }, { sequenceNumber: 1, statedStartTime: A }],
    ]) {
      const doc = { data: { rounds } };
      expect(backfillLobbyStart(doc)).toEqual({
        changed: false,
        complete: false,
      });
      expect(
        rounds.every((r) => !("lobbyStatedStartTime" in (r as object))),
      ).toBe(true);
    }
  });

  it("普通对局(没有回合)→ 不写,complete true;没有 data → complete false", () => {
    const doc = { data: { statedStartTime: A } };
    expect(backfillLobbyStart(doc)).toEqual({ changed: false, complete: true });
    expect("lobbyStatedStartTime" in doc.data).toBe(false);
    expect(backfillLobbyStart({})).toEqual({ changed: false, complete: false });
  });
});

describe("needsHeal:读档时是否排后台自愈", () => {
  // every other mark set (GH #256 Pa5's absorbVictims, T469): what these
  // cases vary is the lobby / slim / stated marks
  const base = {
    id: "x",
    startTime: 1,
    endTime: 2,
    result: "1",
    storedAt: 1,
    absorbVictims: true,
  };

  it("已标 statedInstant 但没有 lobbyInstant 的 shuffle → 再自愈一次", () => {
    expect(
      needsHeal({
        ...base,
        kind: "shuffle",
        slimmed: true,
        statedInstant: true,
      } as never),
    ).toBe(true);
    expect(
      needsHeal({
        ...base,
        kind: "shuffle",
        slimmed: true,
        statedInstant: true,
        lobbyInstant: true,
      } as never),
    ).toBe(false);
  });

  it("普通对局不看 lobbyInstant;slimmed / statedInstant 缺一照旧自愈", () => {
    expect(
      needsHeal({
        ...base,
        kind: "match",
        slimmed: true,
        statedInstant: true,
      } as never),
    ).toBe(false);
    expect(needsHeal({ ...base, kind: "match", slimmed: true } as never)).toBe(
      true,
    );
    expect(
      needsHeal({
        ...base,
        kind: "shuffle",
        statedInstant: true,
        lobbyInstant: true,
      } as never),
    ).toBe(true);
  });

  it("T469:吸收行受害者未确认(absorbVictims 缺)的文档也排一次自愈 —— 与大厅补全同一条路径", () => {
    const { absorbVictims: _drop, ...noMark } = base;
    expect(
      needsHeal({
        ...noMark,
        kind: "shuffle",
        slimmed: true,
        statedInstant: true,
        lobbyInstant: true,
      } as never),
    ).toBe(true);
  });
});

describe("stageMatch:lobbyInstant 按实际写入的回合算(codex 85-tk-L2-T446-1 #4)", () => {
  const A = 1_792_022_000_000;
  const shuffleOf = (lobbies: Array<number | null | undefined>) => {
    const m = loadMatchFixture();
    return {
      kind: "shuffle",
      startTime: m.startTime,
      endTime: m.endTime,
      result: m.result,
      rawLines: [],
      rounds: lobbies.map((l, i) => ({
        ...m,
        id: `r${i}`,
        kind: "shuffleRound",
        sequenceNumber: i,
        rawLines: [],
        ...(l === undefined ? {} : { lobbyStatedStartTime: l }),
      })),
    };
  };

  it("每回合都带字段(数字或 null)→ true;有一回合缺 → false,needsHeal 仍排自愈", () => {
    const dir = mkdtempSync(join(tmpdir(), "gl-stage-lobby-"));
    const all = stageMatch(dir, shuffleOf([A, A, null]) as never, 1);
    expect(all?.meta.lobbyInstant).toBe(true);
    const gap = stageMatch(
      mkdtempSync(join(tmpdir(), "gl-stage-lobby-")),
      shuffleOf([A, undefined, A]) as never,
      1,
    );
    expect(gap?.meta.lobbyInstant).toBe(false);
    expect(needsHeal(gap!.meta)).toBe(true);
  });
});
