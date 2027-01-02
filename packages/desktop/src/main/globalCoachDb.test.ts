// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { COMPUTED_COLUMNS, LOG_COLUMNS } from "@gladlog/analysis";
import { MATCH_FACTS_SCHEMA_VERSION } from "@gladlog/analysis/src/matchFacts/types";
import { afterEach, describe, expect, it } from "vitest";

import {
  type CoachLedger,
  emptyCoachLedger,
  nameHider,
} from "../shared/globalCoach";
import type { MatchFacts, StoredRoundFacts } from "../shared/matchFacts";
import { type CoachDb, type FactsSource, openCoachDb } from "./globalCoachDb";
import { writeMatchFacts } from "./matchFactsFile";
import { appendMatchTurn, writeMatchAudit } from "./matchRecord";

const T0 = new Date(2027, 0, 1, 20, 0).getTime();
const NAMES = ["Mooncaster-Area52", "Trapper", "Bigbad-Illidan", "张三"];

type Rows = Partial<Record<string, (string | number | null)[][]>>;
function round(id: string, at: number, rows: Rows = {}, extra = {}): StoredRoundFacts {
  const tables = (cols: Record<string, readonly string[]>) =>
    Object.fromEntries(
      Object.entries(cols).map(([t, columns]) => [
        t,
        { columns, rows: rows[t] ?? [] },
      ]),
    );
  const player = (name: string, side: string, spec: string) => ({
    id: `Player-${name}`, name, player: true, side, owner: null, spec,
  });
  return {
    roundId: id,
    startMs: at,
    endMs: at + 120_000,
    analysedMs: 120_000,
    bracket: "Rated Solo Shuffle",
    zoneId: "1",
    me: 0,
    won: true,
    units: [
      player("Healbot-Area52", "me", "Holy Priest"),
      player(NAMES[0]!, "ally", "Fire Mage"),
      player(NAMES[1]!, "ally", "Survival Hunter"),
      player(NAMES[2]!, "enemy", "Arms Warrior"),
      player(NAMES[3]!, "enemy", "Mistweaver Monk"),
      { id: "Pet-1", name: "Felhunter", player: false, side: "enemy", owner: 3 },
    ],
    spells: { "118": ["Polymorph", "变形术"], "585": ["Smite", "惩击"] },
    computed: tables(COMPUTED_COLUMNS),
    log: tables(LOG_COLUMNS),
    errors: [],
    sequence: 0,
    report: {
      spec: "Holy Priest",
      candidates: [
        { id: `death:Player-60-0A1B2C3D:${NAMES[0]}`, type: "death", t: 50, unitNames: [NAMES[0]], facts: { killer: "Bigbad" } },
      ],
      context: "1 Mooncaster(Fire Mage)\n张三被Trapper困住",
    },
    ...extra,
  } as unknown as StoredRoundFacts;
}
const BREAK = [28_900, "118", 1, 3, 0, "585", 500, 5_500, 0];
const HIT = [1_000, 0, 3, "585", 100, 100, 0, null];

const roots: string[] = [];
const opened: CoachDb[] = [];
afterEach(() => {
  for (const d of opened.splice(0)) d.close();
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});
const library = () => {
  const r = mkdtempSync(join(tmpdir(), "coach-db-"));
  roots.push(r);
  return r;
};
const put = (
  lib: string,
  matchId: string,
  startMs: number,
  rounds: StoredRoundFacts[] | null,
  schema = MATCH_FACTS_SCHEMA_VERSION,
): FactsSource => {
  const dir = join(lib, matchId);
  mkdirSync(dir, { recursive: true });
  if (rounds)
    writeMatchFacts(dir, {
      producer: { schema, prompt: 1, app: "1" },
      matchId,
      kind: rounds.length > 1 ? "shuffle" : "match",
      dropped: 0,
      rounds,
    } as MatchFacts);
  return { matchId, dir, startMs };
};
const shuffle = (lib: string) =>
  put(lib, "s1", T0, [
    round("s1", T0, { damage: [HIT] }),
    round("s2", T0 + 200_000, { ccBreaks: [BREAK], damage: [HIT, HIT] }),
    round("s3", T0 + 400_000),
  ]);
const open = (lib: string, sources: FactsSource[], ledger?: CoachLedger) => {
  const d = openCoachDb({
    matchesDir: lib,
    sources,
    ledger: ledger ?? emptyCoachLedger(),
  });
  opened.push(d);
  return d;
};

describe("跨对局查询库", () => {
  it("谁打破了谁的控制分得开,秒和英文法术名都换好了", () => {
    const lib = library();
    const d = open(lib, [shuffle(lib)]);
    expect(
      d.query(
        "SELECT r, t_s, spell, remaining_s, caster, breaker FROM cc_breaks WHERE breaker_side='me' AND caster_side='ally'",
      ),
    ).toEqual({
      columns: ["r", "t_s", "spell", "remaining_s", "caster", "breaker"],
      rows: [[2, 28.9, "Polymorph", 5.5, "{p1}(Fire Mage)", "me(Holy Priest)"]],
      total: 1,
    });
    expect(
      d.query("SELECT r, round, rounds_in_match, start_local, day, my_spec, result FROM rounds WHERE r=2").rows,
    ).toEqual([[2, 2, 3, "2027-01-01 20:03", "2027-01-01", "Holy Priest", "win"]]);
  });

  it("日志表第一次被查到时才装,只装最近 30 场", () => {
    const lib = library();
    const sources = Array.from({ length: 31 }, (_, i) =>
      put(lib, `m${i}`, T0 - i * 1000, [
        round(`m${i}`, T0 - i * 1000, { damage: [HIT], deaths: [[1, 1]] }),
      ]),
    );
    const d = open(lib, sources);
    // first asked for under quotes: an empty table would be a wrong answer
    expect(d.query('SELECT COUNT(*) AS n FROM "damage"').rows).toEqual([[30]]);
    expect(d.query("SELECT COUNT(DISTINCT r) AS n FROM damage").rows).toEqual([[30]]);
    expect(d.query("SELECT COUNT(DISTINCT r) AS n FROM deaths").rows).toEqual([[31]]);
    expect(d.coverage).toEqual({ matches: 31, rounds: 31, logMatches: 30, missing: 0 });
  });

  it("没有事实、或事实结构版本不同的场次记为缺,不报错", () => {
    const lib = library();
    const d = open(lib, [
      shuffle(lib),
      put(lib, "none", T0, null),
      put(lib, "old", T0, [round("old", T0)], MATCH_FACTS_SCHEMA_VERSION + 1),
    ]);
    expect(d.coverage).toMatchObject({ matches: 1, rounds: 3, missing: 2 });
  });

  it("只要一轮时只装那一轮", () => {
    const lib = library();
    const d = open(lib, [{ ...shuffle(lib), roundIndex: 1 }]);
    expect(d.query("SELECT r, round FROM rounds").rows).toEqual([[1, 2]]);
  });

  it("换范围后老轮次的 r 和老玩家的代号不变,新的接着往后编", () => {
    const lib = library();
    const a = open(lib, [shuffle(lib)]);
    const arena = put(lib, "a1", T0 + 9e6, [
      round("a1", T0 + 9e6, { deaths: [[5_000, 1]] }, {
        units: [
          { id: "x", name: "Healbot-Area52", player: true, side: "me", owner: null, spec: "Holy Priest" },
          { id: "y", name: "Newcomer", player: true, side: "ally", owner: null, spec: "Fury Warrior" },
        ],
      }),
    ]);
    const before = structuredClone(a.ledger);
    const b = open(lib, [arena, shuffle(lib)], a.ledger);
    expect(a.ledger).toEqual(before);
    expect(b.ledger.rounds.slice(0, 3)).toEqual(before.rounds);
    expect(b.ledger.players.slice(0, 4)).toEqual(before.players);
    expect(b.query("SELECT r, unit FROM deaths").rows).toEqual([[4, "{p5}(Fury Warrior)"]]);
  });

  it("库里任何文字都不含玩家名,旧报告、旧问答和事实文本里的也换掉", () => {
    const lib = library();
    const src = shuffle(lib);
    writeMatchAudit(lib, "s2", {
      auditedAt: 1, backend: "b", model: "m",
      findings: [{ title: "救 Mooncaster 慢了", explanation: "Bigbad-Illidan 在打他", category: "x" }] as never,
    });
    appendMatchTurn(lib, "s2", {
      turnId: "t", askedAt: T0, backend: "b", model: "m",
      question: "Trapper 呢", answer: "healbot 该给张三",
    });
    const d = open(lib, [src]);
    const all = d
      .query("SELECT name FROM sqlite_master WHERE type='table'")
      .rows.map(([t]) => JSON.stringify(d.query(`SELECT * FROM ${String(t)}`).rows))
      .join("\n");
    expect(all).toContain("救 {p1} 慢了");
    expect(all).toContain("me 该给{p4}");
    expect(all).toContain("{p4}被{p2}困住");
    for (const n of [...NAMES, "Mooncaster", "Bigbad", "Healbot"])
      expect(all).not.toContain(n);
  });

  it.each([
    "DELETE FROM deaths",
    "WITH x AS (SELECT 1) DELETE FROM deaths",
    "ATTACH 'a' AS b",
    "PRAGMA query_only=OFF",
    "SELECT 1 AS a; SELECT 2 AS b",
  ])("只准一条读查询:%s", (sql) => {
    const lib = library();
    const d = open(lib, [shuffle(lib)]);
    expect(() => d.query(sql)).toThrow();
    expect(d.query("SELECT ';' AS a; -- ok").rows).toEqual([[";"]]);
  });

  it("两列同名也照样给,不白费一步", () => {
    const lib = library();
    const d = open(lib, [shuffle(lib)]);
    expect(
      d.query("SELECT b.spell, d.spell FROM cc_breaks b JOIN damage d ON d.r=b.r LIMIT 1"),
    ).toEqual({ columns: ["spell", "spell"], rows: [["Polymorph", "Smite"]], total: 1 });
  });

  it("没有一列带着玩家名或玩家的 GUID(事件的 id 里两样都有)", () => {
    const lib = library();
    const d = open(lib, [shuffle(lib)]);
    for (const line of d.schema.split("\n")) {
      const text = JSON.stringify(d.query(`SELECT * FROM ${line.slice(0, line.indexOf("("))}`).rows);
      for (const n of [...NAMES, "Mooncaster", "Bigbad", "Healbot", "Player-"]) expect(text, line).not.toContain(n);
    }
    expect(d.query("SELECT COUNT(*) FROM candidates").rows).toEqual([[3]]);
  });

  it("日志表的名字写在单引号里也算查到它,不会静默数出 0", () => {
    const lib = library();
    const d = open(lib, [shuffle(lib)]);
    expect(d.query("SELECT COUNT(*) FROM 'damage'").rows).toEqual([[3]]);
  });

  it("最多给 200 行,总行数照实说", () => {
    const lib = library();
    const d = open(lib, [shuffle(lib)]);
    const r = d.query(
      "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<352) SELECT i FROM n",
    );
    expect([r.rows.length, r.total]).toEqual([200, 352]);
  });

  it("时刻:轮次不存在、时间在回合外的行丢掉,最多 500 条,标签最多 120 字", () => {
    const lib = library();
    const d = open(lib, [shuffle(lib)]);
    expect(
      d.moments(
        "SELECT 2 AS r, 28.9 AS t_s, 'ok' AS label UNION ALL SELECT 9, 1, 'x' UNION ALL SELECT 2, 500, 'x' UNION ALL SELECT 2, NULL, 'x'",
      ),
    ).toEqual({ moments: [{ r: 2, tS: 28.9, label: "ok" }], dropped: 3 });
    const many = d.moments(
      "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<600) SELECT 1 AS r, 1 AS t_s, printf('%.200c','x') AS label FROM n",
    );
    expect([many.moments.length, many.moments[0]!.label.length, many.dropped]).toEqual([500, 120, 100]);
    expect(() => d.moments("SELECT 1 AS r")).toThrow(/r, t_s, label/);
  });
});

describe("把玩家名换成代号", () => {
  const hide = nameHider({
    rounds: [],
    me: ["Healbot-Area52"],
    players: [
      { name: "Moon-Area52", spec: "" },
      { name: "Moonlight-Area52", spec: "" },
      { name: "张三", spec: "" },
    ],
  });
  it("长名字先换,不拆开更长的词,中文里夹着也认得", () => {
    expect(hide("Moonlight 和Moon打了 Mooner,张三没动")).toBe(
      "{p2} 和{p1}打了 Mooner,{p3}没动",
    );
    expect(hide("moon-area52 healbot")).toBe("{p1} me");
  });
});

describe("玩家自己打的字里的名字", () => {
  const hide = nameHider(
    {
      rounds: [],
      me: [],
      players: ["Hunter-Area52-US", "队友-Illidan", "Trapper-Illidan-US", "恐惧-Illidan"].map((name) => ({ name, spec: "" })),
    },
    { typed: true },
  );
  it("名字恰好是常用词时不换,带上服务器才换", () => {
    expect(hide("Why do I die to a Survival Hunter?")).toBe("Why do I die to a Survival Hunter?");
    expect(hide("我的队友为什么死,恐惧断了几次")).toBe("我的队友为什么死,恐惧断了几次");
    expect(hide("Hunter-Area52 呢")).toBe("{p1} 呢");
  });
  it("服务器名不留下来,带不带地区都一样", () => {
    expect(hide("Trapper-Illidan 和 trapper 和 Trapper-Illidan-US")).toBe("{p3} 和 {p3} 和 {p3}");
  });
});
