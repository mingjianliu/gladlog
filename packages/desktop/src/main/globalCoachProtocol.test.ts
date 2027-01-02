import { describe, expect, it } from "vitest";

import {
  checkMessage,
  parseReply,
  questionMessage,
  resultsMessage,
  systemPrompt,
} from "./globalCoachProtocol";

describe("读模型的回复", () => {
  it("有查询就先当查询,同一条回复里的正文不当答案", () => {
    expect(
      parseReply("先查一下\n<query>SELECT 1 AS a</query>\n<query>\nSELECT 2 AS b;\n</query>"),
    ).toEqual({ kind: "queries", sql: ["SELECT 1 AS a", "SELECT 2 AS b;"] });
  });
  it("查询外面或里面包了代码围栏也认得", () => {
    expect(parseReply("<query>```sql\nSELECT 1 AS a\n```</query>")).toEqual({
      kind: "queries",
      sql: ["SELECT 1 AS a"],
    });
    expect(parseReply("```\n<query>SELECT 1 AS a</query>\n```")).toEqual({
      kind: "queries",
      sql: ["SELECT 1 AS a"],
    });
  });
  it("moments 从正文里切掉,围着它的代码围栏一并切掉", () => {
    expect(
      parseReply("15 次\n\n```\n<moments>SELECT r,t_s,label FROM x</moments>\n```"),
    ).toEqual({ kind: "answer", text: "15 次", momentsSql: "SELECT r,t_s,label FROM x" });
    expect(parseReply("没有")).toEqual({ kind: "answer", text: "没有", momentsSql: null });
  });
  it("没收尾的块不会漏到屏幕上", () => {
    expect(parseReply("15 次\n<moments>SELECT r, t_s")).toEqual({
      kind: "answer",
      text: "15 次",
      momentsSql: null,
    });
    // cut off inside a query: nothing to run and nothing to show
    expect(parseReply("<query>SELECT r FROM")).toEqual({ kind: "answer", text: "", momentsSql: null });
  });
  it("一次最多六条查询", () => {
    const r = parseReply("<query>SELECT 1 AS a</query>".repeat(9));
    expect(r.kind === "queries" && r.sql.length).toBe(6);
  });
});

describe("发给模型的消息", () => {
  const rows = (n: number, total = n) => ({
    columns: ["a", "b"],
    rows: Array.from({ length: n }, (_, i) => [i, "x"]),
    total,
  });
  it("结果注明真实行数,截断时说明;错误原样带回", () => {
    const m = resultsMessage(
      [rows(2), rows(200, 352), { error: "no such column: foo" }],
      false,
    );
    expect(m).toContain("RESULT 1: 2 rows\n[\"a\",\"b\"]\n[0,\"x\"]\n[1,\"x\"]");
    expect(m).toContain("RESULT 2: 352 rows, first 200 shown");
    expect(m).toContain("RESULT 3: ERROR: no such column: foo");
    expect(m).not.toContain("final answer now");
    expect(resultsMessage([rows(1)], true)).toContain("final answer now");
  });
  it("太长的结果按整行截断,并说明", () => {
    const wide = { columns: ["a"], rows: Array.from({ length: 200 }, () => ["y".repeat(500)]), total: 200 };
    const m = resultsMessage([wide], false);
    expect(m.length).toBeLessThan(21_000);
    expect(m).toMatch(/cut: select fewer columns/);
    for (const line of m.split("\n").filter((l) => l.startsWith('["y')))
      expect(() => JSON.parse(line)).not.toThrow();
  });
  it("日期、范围和对局清单在问题里,不在系统指令里(缓存要求开头不变)", () => {
    const q = questionMessage({
      question: "几次?",
      now: new Date(2027, 0, 2, 9, 5),
      scope: "the last 10 matches",
      coverage: { matches: 9, rounds: 50, logMatches: 9, missing: 1 },
      matches: [{ r: 1, start: "2027-01-01 20:00", bracket: "Rated Solo Shuffle", rounds: 6, spec: "Holy Priest" }],
    });
    expect(q).toContain("Today is 2027-01-02 (Saturday)");
    expect(q).toContain("yesterday = 2027-01-01");
    expect(q).toContain("1 more match is in scope but its data is not ready");
    expect(q).toContain('{"r":1,');
    expect(q.trimEnd().endsWith("几次?")).toBe(true);
    const sys = systemPrompt({ lang: "zh", schema: "deaths(r, t_s)" });
    expect(sys).toContain("deaths(r, t_s)");
    expect(sys).not.toMatch(/2027|Today is/);
  });
  it("逐条日志只覆盖一部分场次时要告诉模型", () => {
    const q = questionMessage({
      question: "?", now: new Date(), scope: "all",
      coverage: { matches: 80, rounds: 400, logMatches: 30, missing: 0 },
      matches: [],
    });
    expect(q).toContain("only the newest 30 matches");
  });
  it("核对:带上时刻的行和真实的处数、轮数;查询失败时要求改", () => {
    const ok = checkMessage({ moments: [{ r: 1, tS: 2, label: "a" }, { r: 1, tS: 3, label: "b" }], dropped: 0 });
    expect(ok).toContain("2 moments in 1 rounds");
    expect(ok).toContain('[1,2,"a"]');
    expect(checkMessage({ error: "no such column: q" })).toContain("no such column: q");
    expect(checkMessage(null)).toContain("Recount");
  });
  it("系统指令写明:代号、r 不进正文、不判输赢原因、没认可的口径要说明", () => {
    const sys = systemPrompt({ lang: "zh", schema: "" });
    for (const must of [
      /Keep the tag exactly/,
      /never by r/,
      /Do not say what won or lost/,
      /say which test you used/,
      /avoid_in_time is settled/,
      /as they are stored/,
      /Simplified Chinese/,
      /spell and spec names.*English/i,
    ])
      expect(sys).toMatch(must);
    expect(systemPrompt({ lang: "en", schema: "" })).not.toMatch(/Chinese/);
  });
});
