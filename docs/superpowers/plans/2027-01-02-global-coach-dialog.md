# 全局教练对话框 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在对局页和战绩页放一个常驻的“问教练”对话框，可以跨对局、跨单排轮次提问，保存并接着聊旧对话，点回答里的时刻直接打开那一刻，还能分享给朋友。

**Architecture:** 每场已存的 `facts.json.gz`(`91ca39f4f`)按提问范围装进一个后台线程里的内存 SQLite。模型在回复里写 `<query>`,软件执行后把结果作为下一条消息发回，直到它给出答案(本地 CLI 续同一个会话，API 后端每次带上这一题的全部消息)；答案里的 `<moments>` 也是一条查询，由软件执行并画成格子。对话存在应用数据目录，一段一个文件。界面是 App 级的停靠栏，可放大成整页。

**Tech Stack:** TypeScript、React 19、Electron 38(自带 `node:sqlite`,不加依赖)、worker_threads、vitest 2、Playwright。

**Spec:** 用户已认可的[交互样稿](https://claude.ai/artifact/9YTpwzgkHPAixW1SvA8ggH)，加上下面的“设计决定”。

## 已核实的前提(2027-01-02,最近 10 场真实对局、55 轮)

| 问题                                          | 结果                                                                                                                                                                  |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Electron 38.8.6 里能用 `node:sqlite` 吗       | 能，不用开关；在 worker 线程里也能用                                                                                                                                  |
| 装载速度                                      | 全部表 2.2 s、数据库 135 MB;只装算好的表 0.3 s、2 MB                                                                                                                  |
| 存下的事实答得对吗                            | “打破队友控制”一条 SQL 得 15 次、其中 7 次剩 ≥2 s,与此前核对过的答案一致                                                                                              |
| 不接工具、只靠回复里写查询行不行              | Claude、Codex、Antigravity 都得 15 次，查询零报错；用时 53 s、41 s、374 s。CodeBuddy 本机没装，没试                                                                   |
| 正文里的小计可靠吗                            | **不可靠**:总数都对，但 Claude 写错过小计(龙息术写成 5 次、6 次，实为 7 次；占比写成 35%,实为 29%)。加一步交稿前核对后，4 次试验里的 2 次错稿都改对了，每题多 16–27 s |
| 玩家名换成 `{p46}` 这样的代号，模型会不会写坏 | Claude、Codex 各 1 次，代号都原样保留，结果仍是 15 次                                                                                                                 |

试验脚本和原始输出在私有评测仓 `probe/2027-01-01-ask-matches/app-loop/`。

## 设计决定

1. **入口**：顶栏“问教练”按钮，只在“对局”和“战绩”两页出现；设置、开发者、择时雷达页没有。`Ctrl/Cmd+K` 打开并聚焦输入框。
2. **停靠栏**：右侧 430 px,可放大成整页(左边对话列表 260 px)。窗口宽度小于 900 px 时直接用整页。换对局、换页签时，对话、草稿和滚动位置都不变，范围也不会自己变。
3. **范围**：最近 10 场(默认)、昨天、这场、这一轮、全部对局。单排六轮算一场；“昨天”按本机日历日。“全部”最多取最近 200 场，超过时选项写成“最近 200 场”。
4. **逐条数据有上限**：算好的表覆盖整个范围；逐条日志表(伤害、吸收、治疗、事件、采样、施法失败)只装范围里最近 30 场，用到哪张装哪张。回答下面如实写出覆盖了多少。
5. **数字由软件兜底**：格子和它的“N 处，M 轮”由软件从查询结果算；正文在交稿前强制核对一次。
6. **玩家名不交给模型**：送出的数据里只有代号，显示时换回名字。录制者写作 `me(Spec)`。用户在问题里打的名字，发送前也换成代号。
7. **AI 能读到每场的旧结论**：每场报告的结论和单场问答(`matchRecord.json`)也装成表。
8. **口径**：只把用户认可过的写进内置口径(过度反应)，另加两条计数规则：“一次按键”怎么合并、“有 CD 的控制”不含哪几个。“没打出压力”的口径用户还没确认，不写进去；被问到时 AI 要说明自己用的标准。
9. **单场的“问教练”并入**：战报侧栏和 AI 页的聊天卡改成按钮，打开这个对话框并把范围设成这一轮。旧的单场对话搬进列表，原文件不删。代价：单场回答不再附“分析步骤 + 引用事件”(GH #262)，改由时刻格子指向证据；问答本身仍记进 `matchRecord.json`。
10. **一次只回答一个问题**。可以随时停止；停止、失败、应用中途退出后，问题都还在，可以重试。
11. **全部后端都支持**：本地 CLI(Claude、Codex、Antigravity、CodeBuddy)和 API key(Anthropic、DeepSeek)。查询由软件执行，不依赖 CLI 的任何能力。**上下文、数据、查询方式、核对步骤全部相同**，只有“谁记住前面的来回”不同：CLI 自己记，API 由软件存下整段来回(含查询、结果和 Anthropic 返回的 thinking 块)并每次原样带上。没选 CLI、也没填 key 时，提示去设置里二选一。
12. **API 的重发靠缓存省钱**：系统指令、表结构和旧来回都只追加、不改写，日期和范围放在当次问题里，这样前缀一字不差。Anthropic 请求带顶层 `cache_control: { type: "ephemeral" }`(Opus 5.5 命中按输入价的 0.05 倍，首次写入 1.25 倍，默认保留 5 分钟);DeepSeek 自动缓存，不用改代码。
13. **不做**：改标题、云同步、分享链接。

## Global Constraints

- 事实文件只读；这个功能不改 `facts.json.gz` 的结构，也不升 `PROMPT_VERSION`。
- 新的 main 文件平铺在 `packages/desktop/src/main/`(`aiQuit.test.ts` 只扫这一层),前缀 `globalCoach`。
- renderer 和 preload 从 `src/main/*` 只能 `import type`;共用的类型和纯函数放 `src/shared/globalCoach.ts`。
- `node:sqlite` 只能用 `process.getBuiltinModule("node:sqlite")` 取：vitest 2 会把 `import … from "node:sqlite"` 解析成找不到的 `sqlite`(已实测)。用到它的测试文件首行写 `// @vitest-environment node`。
- 用户可见文字全部进 `src/shared/i18n/{zh,en}/coach.ts`,源码里不写死中文。法术和专精名保持英文，由 `derive/inlineRich.tsx` 显示成界面语言。
- 每次模型调用都走 `byClick("global coach", …)`(在 `FREE_TO_ASK` 登记)和 `asAiJob`。
- 落盘一律用 `replaceFileSync`。
- 公开仓的测试和文档不放真实对局、角色名；测试用合成事实或已匿名的 fixture。
- 每个任务结束时：本任务测试、`npm run typecheck`、仓库根目录 `npx eslint .` 通过。推送前跑 `npm run presubmit` 并过独立审查。
- 提交和推送要先有用户的话；分支从最新的 `origin/dev/v0.4.0` 拉。

## Review Focus

1. **范围里有几场还没算好事实、或算失败** → 能答的照答，并写明“N 场的数据还没算好，没有算进去”。测试在 Task 1。
2. **同一段对话里换了范围，或中间新打了几场** → 轮次编号 `r` 和玩家代号不变，旧答案里的时刻照样能打开。测试在 Task 1、Task 4。
3. **引用的对局后来从库里删掉了** → 旧回答照常显示，点那一格时提示“这场对局已不在库里”。测试在 Task 7。
4. **范围里一场都没有(昨天没打)** → 不调用模型，直接说没有对局，并给出最近一次打是哪天。测试在 Task 5。
5. **分享时选了隐藏名字，但用户自己在问题里写了队友名字** → 分享出去的问题里也是“玩家A”。测试在 Task 8。

---

### Task 1: 把事实装进可查询的库

**Files:**

- Create: `packages/desktop/src/shared/globalCoach.ts`、`packages/desktop/src/main/globalCoachDb.ts`
- Test: `packages/desktop/src/main/globalCoachDb.test.ts`

**Interfaces:**

- Consumes: `readMatchFacts(dir)`、`readMatchRecord(matchesDir, roundId)`、`COMPUTED_COLUMNS`、`LOG_COLUMNS`、`MATCH_FACTS_SCHEMA_VERSION`。
- Produces:

```ts
// shared/globalCoach.ts
export type CoachScope =
  | { kind: "last"; n: 10 }
  | { kind: "yesterday" }
  | { kind: "match"; matchId: string }
  | { kind: "round"; matchId: string; roundIndex: number }
  | { kind: "all" };
/** 编号只增不改：整段对话里 r = index + 1，代号 = {p<index+1>}。 */
export interface CoachLedger {
  rounds: {
    roundId: string;
    matchId: string;
    roundIndex: number;
    roundsInMatch: number;
    matchStartMs: number;
    spec: string | null;
  }[];
  players: { name: string; spec: string }[];
}
export interface CoachCoverage {
  matches: number;
  rounds: number;
  /** 逐条日志表覆盖的场数。 */
  logMatches: number;
  /** 在范围里、但没有可用事实的场数。 */
  missing: number;
}
export interface CoachMoment {
  r: number;
  tS: number;
  label: string;
}
export const LOG_MATCH_CAP = 30;
export const ALL_MATCH_CAP = 200;

// main/globalCoachDb.ts
export interface FactsSource {
  matchId: string;
  dir: string;
  startMs: number;
  roundIndex?: number;
}
export function openCoachDb(o: {
  matchesDir: string;
  sources: FactsSource[]; // 新的在前
  ledger: CoachLedger;
}): CoachDb;
export interface CoachDb {
  ledger: CoachLedger;
  coverage: CoachCoverage;
  schema: string;
  query(sql: string): { columns: string[]; rows: unknown[][]; total: number };
  moments(sql: string): { moments: CoachMoment[]; dropped: number };
  close(): void;
}
export const aliasText: (text: string, ledger: CoachLedger) => string;
```

表：`rounds(r, match_id, round, rounds_in_match, bracket, match_start, start_local, day, duration_s, my_spec, result, allies, enemies)`、`candidates`、两组事实表(列名转 snake_case)、`reports(r, title, explanation, category)`、`talks(r, asked_at, question, answer)`、`report_text(r, n, line)`。列的转换：`*Unit` → `x` 和 `x_side`,值为 `{p3}(Fire Mage)`、`me(Holy Priest)` 或 `宠物名[of {p3}]`;`ms` → `t_s`;`*Ms` → `*_s`(秒);`spell` 和 `*Spell` → 英文名。

- [ ] **Step 1: 写失败的测试**(合成的 `MatchFacts`:两场，一场三轮单排、一场 3v3)

```ts
it("打破控制按 me / ally 分得开，秒和英文法术名都换好了", () => {
  const d = open([shuffle, arena]);
  expect(
    d.query(
      "SELECT r,t_s,spell,remaining_s FROM cc_breaks WHERE breaker_side='me' AND caster_side='ally'",
    ).rows,
  ).toEqual([[2, 28.9, "Polymorph", 5.5]]);
});
it("日志表第一次被查到时才装，只装最近 30 场", () => {
  const d = open(manyMatches(31));
  expect(d.query("SELECT COUNT(DISTINCT r) FROM damage").rows).toEqual([[30]]);
  expect(d.query("SELECT COUNT(DISTINCT r) FROM deaths").rows).toEqual([[31]]);
  expect(d.coverage.logMatches).toBe(30);
});
it("没有事实、或事实结构版本不同的场次记为 missing，不报错", () => {
  expect(open([shuffle, noFactsFile, oldSchema]).coverage).toMatchObject({
    matches: 1,
    missing: 2,
  });
});
it("换范围后老轮次的 r 和老玩家的代号不变，新的接着往后编", () => {
  const a = open([shuffle]);
  const b = open([arena, shuffle], a.ledger);
  expect(b.ledger.rounds.slice(0, 3)).toEqual(a.ledger.rounds);
  expect(b.ledger.players.slice(0, a.ledger.players.length)).toEqual(
    a.ledger.players,
  );
});
it("库里任何文字都不含玩家名，旧报告和旧问答里的也换成代号", () => {
  const all = dumpAllText(open([shuffleWithRecord]));
  for (const p of playerNames) expect(all).not.toContain(p);
});
it.each([
  "DELETE FROM deaths",
  "WITH x AS (SELECT 1) DELETE FROM deaths",
  "ATTACH 'a' AS b",
  "PRAGMA query_only=OFF",
  "SELECT 1; SELECT 2",
])("只准一条读查询：%s", (sql) =>
  expect(() => open([arena]).query(sql)).toThrow(),
);
it("moments 丢掉轮次不存在或时间在回合外的行，最多 500 条，标签最多 120 字", () => {
  /* 各一行 */
});
```

- [ ] **Step 2: 运行，确认失败** — `npx vitest run src/main/globalCoachDb.test.ts`(在 `packages/desktop`),预期：找不到模块。
- [ ] **Step 3: 实现 `openCoachDb`**。内存库；建好所有空表再装算好的表；日志表按 SQL 里出现的表名(`\b(damage|absorbs|…)\b`)惰性装入。装完 `PRAGMA query_only=ON`,补装日志表时临时关闭。`query` 只收以 `SELECT`/`WITH` 开头的单条语句，最多返回 200 行，`total` 是真实行数，数到 2,000,000 行报错。`aliasText` 按名字长度从长到短替换整词，带服务器名和不带的都换。可参照私有仓 `app-loop/db3.cjs`。
- [ ] **Step 4: 运行，确认通过**；再跑 `packages/eval/test/wholeFileLogReads.test.ts`,若它拦下新的读取，在它的登记表写明“衍生的事实文件，不是日志”。
- [ ] **Step 5: 提交** `feat(desktop): open stored match facts as a queryable database`

### Task 2: 后台线程

**Files:**

- Create: `packages/desktop/src/main/globalCoachDbWorker.ts`、`packages/desktop/src/main/globalCoachDbClient.ts`
- Modify: `packages/desktop/electron.vite.config.ts`(main 的 `input` 加 `globalCoachDbWorker`)
- Test: `packages/desktop/src/main/globalCoachDbClient.test.ts`

**Interfaces:**

- Produces:

```ts
export function createCoachDbClient(o?: {
  spawn?: () => CoachWorkerLike;
  queryTimeoutMs?: number;
  idleMs?: number;
}): {
  open(a: {
    matchesDir: string;
    sources: FactsSource[];
    ledger: CoachLedger;
  }): Promise<{ ledger: CoachLedger; coverage: CoachCoverage; schema: string }>;
  query(
    sql: string,
  ): Promise<{ columns: string[]; rows: unknown[][]; total: number }>;
  moments(sql: string): Promise<{ moments: CoachMoment[]; dropped: number }>;
  stop(): Promise<void>;
};
```

- [ ] **Step 1: 写失败的测试**(注入假 worker 和假时钟):查询超过 20 s → 线程被结束、这条查询以 `query took too long` 失败、下一条查询会先用原来的参数重开库再执行；空闲 10 分钟 → 线程结束，再查时自动重开；来源和各 `facts.meta.json` 的修改时间都没变时，第二次 `open` 不重装；`stop()` 后不留线程。
- [ ] **Step 2: 确认失败 → Step 3: 实现**。用 `mainEntryScript` 找脚本，`resourceLimits.maxOldGenerationSizeMb: 1536`。
- [ ] **Step 4: 确认通过**；跑 `npm run build --workspace=packages/desktop`,确认 `out/main/globalCoachDbWorker.js` 存在，再用 `ELECTRON_RUN_AS_NODE=1` 的 Electron 起一次这个产物并查询一行。
- [ ] **Step 5: 提交** `feat(desktop): run coach queries off the main thread`

### Task 3: 与模型的约定

**Files:**

- Create: `packages/desktop/src/main/globalCoachProtocol.ts`
- Test: `packages/desktop/src/main/globalCoachProtocol.test.ts`

**Interfaces:**

- Produces:

```ts
export const MAX_REPLIES = 12,
  MAX_QUERIES_PER_REPLY = 6,
  RESULT_CHARS = 20_000;
export function systemPrompt(o: { lang: Language; schema: string }): string;
export function questionMessage(o: {
  question: string;
  now: Date;
  scopeLabel: string;
  coverage: CoachCoverage;
  matches: {
    r: number;
    start: string;
    bracket: string;
    rounds: number;
    spec: string | null;
  }[];
}): string;
export type Reply =
  | { kind: "queries"; sql: string[] }
  | { kind: "answer"; text: string; momentsSql: string | null };
export function parseReply(raw: string): Reply;
export function resultsMessage(results: QueryOutcome[], last: boolean): string;
export function checkMessage(o: {
  rows: unknown[][] | null;
  roundCount: number;
  momentsError?: string;
}): string;
```

- [ ] **Step 1: 写失败的测试**

````ts
it("有查询就先当查询，同一条回复里的正文不当答案", () =>
  expect(parseReply("先查一下\n<query>SELECT 1</query>").kind).toBe("queries"));
it("moments 从正文里切掉，代码围栏一并切掉", () =>
  expect(
    parseReply("15 次\n```\n<moments>SELECT r,t_s,label FROM x</moments>\n```"),
  ).toEqual({
    kind: "answer",
    text: "15 次",
    momentsSql: "SELECT r,t_s,label FROM x",
  }));
it("没收尾的 <query> 或 <moments> 不会漏到屏幕上", () => {
  /* text 不含 "<" 标签 */
});
it("结果注明真实行数，截断时说明", () =>
  expect(resultsMessage([rows(200, 352)], false)).toContain(
    "352 rows, first 200 shown",
  ));
it("系统指令含：只用代号、r 不进正文、不判断输赢原因、没认可的口径要自己说明", () => {
  /* 逐句断言 */
});
````

- [ ] **Step 2: 确认失败 → Step 3: 实现**。指令以试验通过的 `app-loop/loop3.mts` 里的 `SYS` 为底本，改四处：
  - 法术和专精名在正文与 `label` 里都保持英文(试验中模型自译出过“冰霜之息”“幽冥掌”);
  - 轮次写成“12月17日 02:40 第 1 轮”,日期时间用 `rounds.match_start`;
  - 加内置口径“过度反应”(全文照 `definitions.md`)、“一次按键”(同一施法者同一法术 1 秒内的多行算一次，Song of Chi-Ji 4 秒)、“有 CD 的控制”(不含 Cyclone、Mind Control、Rake、Maim);
  - `reports`、`talks` 是 AI 以前的说法，不是事实，引用时要说明。

  `checkMessage` 照 `loop2.mts` 的核对文字。

- [ ] **Step 4: 确认通过 → Step 5: 提交** `feat(desktop): define how the coach asks for match data`

### Task 4: 保存对话

**Files:**

- Create: `packages/desktop/src/main/globalCoachStore.ts`
- Modify: `packages/desktop/src/shared/globalCoach.ts`
- Test: `packages/desktop/src/main/globalCoachStore.test.ts`

**Interfaces:**

- Produces(类型在 shared):

```ts
export interface CoachTurn {
  id: string;
  askedAt: number;
  question: string /* 含代号 */;
  scope: CoachScope;
  status: "pending" | "done" | "stopped" | "failed";
  error?: string;
  answer?: string /* 含代号 */;
  moments?: CoachMoment[];
  coverage?: CoachCoverage;
  backend: string;
  model: string;
}
export interface CoachConversation {
  v: 1;
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  lang: Language;
  session: { backend: string; model: string; id: string } | null;
  ledger: CoachLedger;
  turns: CoachTurn[];
  /** 与模型的全部来回，含查询和结果。API 后端每次都发它，CLI 续不上时用它重开。
   * 超过 400,000 字时，从最早的一题起只留问答、去掉查询和结果。 */
  transcript: { role: "user" | "assistant"; content: string; /** Anthropic 原样返回的内容块 */ blocks?: unknown[] }[];
  /** 由旧的单场对话搬来：`<matchId>/<文件名>#<backend>`。 */
  importedFrom?: string;
}
export interface CoachConversationSummary {
  id: string;
  title: string;
  updatedAt: number;
  scope: CoachScope;
}

export function createCoachStore(dir: string): {
  list(): CoachConversationSummary[]; // 最近更新的在前
  get(id: string): CoachConversation | null;
  save(c: CoachConversation): void;
  remove(id: string): void;
};
```

目录是 `userData/coach`,每段 `<id>.json`,`id` 必须是 UUID(它来自界面，不能拼出别的路径)。

- [ ] **Step 1: 写失败的测试**:存取往返；列表按更新时间倒序；坏文件和 `v: 2` 的文件不出现在列表里，也不被改写；`get("../settings")` 返回 null;应用重启后 `pending` 读出来是 `failed`;标题取首个问题去掉换行后的前 30 个字；换范围再存，`ledger` 前段不变。
- [ ] **Step 2: 确认失败 → Step 3: 实现 → Step 4: 确认通过 → Step 5: 提交** `feat(desktop): store coach conversations`

### Task 5: 问答服务和接口

**Files:**

- Create: `packages/desktop/src/main/globalCoach.ts`、`packages/desktop/src/main/cliSession.ts`、`packages/desktop/src/main/globalCoachModel.ts`
- Modify: `ai.ts`(`AnthropicLike` 和 `realClientFactory` 的 `messages` 接受 `role: "assistant"`)、`deepseekClient.ts`(同前)、`aiBudgets.ts`(加 `globalCoach: 32_000`)、`coachChat.ts`(`seedNewSession` 改用 `startCliSession`)、`aiQuit.ts`(`FREE_TO_ASK` 加 `"global coach"`)、`ipc.ts`、`index.ts`(组装；退出时 `stop()`)、`preload/api.ts`、`preload/index.ts`、`renderer/src/fixtureBridge.ts`
- Test: `packages/desktop/src/main/globalCoach.test.ts`

**Interfaces:**

- Produces:

```ts
// globalCoachModel.ts：一题里的来回，问答服务只认这个接口，不分后端
export interface CoachTalk {
  /** 第一次调用送出系统指令和问题，之后每次送出查询结果或核对要求。 */
  say(text: string, signal: AbortSignal): Promise<string>;
  /** 可存下来续用的 CLI 会话；API 后端恒为 null。 */
  session(): { backend: string; model: string; id: string } | null;
}
export function openTalk(o: { backend: AiBackend; model: string; lang: Language; system: string;
  resume: { id: string } | null; transcript: CoachConversation["transcript"]; settings: AiClientSettings }): CoachTalk | null; // null = 没有可用的后端

// cliSession.ts
export function startCliSession(o: { backend: CliChatBackend; cmd?: string; lang: Language; model: string;
  system: string; prompt: string; signal: AbortSignal; client?: AnthropicLike }): Promise<{ sessionId: string; reply: string }>;

// preload: window.gladlog.coach
coach: {
  available(): Promise<boolean>; // 选了本地 CLI，或当前 API 后端填了 key
  list(): Promise<CoachConversationSummary[]>;
  get(id: string): Promise<CoachConversation | null>;
  remove(id: string): Promise<void>;
  /** id 为 null = 新对话。立即返回，回答经 onChange 送达。 */
  ask(i: { id: string | null; question: string; scope: CoachScope }):
    Promise<{ status: "started"; id: string; turnId: string } | { status: "busy" | "unsupported" }>;
  stop(): Promise<void>;
  onProgress(cb: (p: { id: string; phase: "loading" | "thinking" | "querying" | "checking"; step: number }) => void): () => void;
  onChange(cb: (c: CoachConversation) => void): () => void;
}
```

一次提问的流程：解析范围 → 装库 → 把问题里的玩家名换成代号 → 有会话就续，没有就新开 → 循环(查询 → 执行 → 发回)→ 跑过查询的答案再核对一次 → 执行最终的 `<moments>` → 存盘并通知界面。范围是 `round` 时，另用 `appendMatchTurn` 记进那一轮的 `matchRecord.json`(代号换回名字)。

- [ ] **Step 1: 写失败的测试**(注入假模型和假库)

```ts
it("查询 → 结果 → 草稿 → 核对 → 定稿；存的是核对后的那版", async () => {
  model.replies(
    "<query>Q1</query>",
    "共 14 次",
    "共 15 次<moments>M</moments>",
  );
  const c = await askAndWait("我打破了几次？");
  expect(c.turns[0]).toMatchObject({ status: "done", answer: "共 15 次" });
  expect(c.turns[0]!.moments).toHaveLength(15);
});
it("范围里没有对局：不调用模型，回答最近一次打是哪天", async () => {
  /* model.calls === 0 */
});
it("查询出错把错误发回去，让模型改", async () => {
  /* 第 2 条消息含 "ERROR: no such column" */
});
it("第 12 条回复仍在查询：要求直接作答；再不作答就记为 failed", async () => {});
it("续会话失败：新开会话，带上存下的整段来回", async () => {});
it("换了后端、模型或界面语言：新开会话，不续旧的", async () => {});
it("停止：进程被中止，状态是 stopped，问题还在，重试沿用同一个 turn", async () => {});
it("正在回答时再问，返回 busy", async () => {});
it("moments 查询失败：正文照常保存，没有格子", async () => {});
it("问题里的队友名字发给模型前换成代号", async () => {
  /* 所有 prompt 都不含该名字 */
});
```

  API 后端另加三条：第 n 次请求带着前面全部的 user / assistant 消息，顺序不乱；接着问时，上一题的查询和结果也在里面；没填 key 时 `ask` 返回 `unsupported`,不发请求；第 n+1 次请求的开头与第 n 次逐字节相同(Anthropic 含 thinking 块),且带 `cache_control`。改了模型或裁剪过旧来回时，去掉全部 thinking 块。

- [ ] **Step 2: 确认失败 → Step 3: 实现 → Step 4: 确认通过**；跑 `coachChat.test.ts`,确认抽出 `startCliSession` 没改变单场对话。
- [ ] **Step 5: 真模型验收**。在私有仓写 `app-loop/accept.mts`,直接用产品服务和真 CLI 跑那 10 场，四题并行：

| 题                          | 通过标准                                            |
| --------------------------- | --------------------------------------------------- |
| 打破队友控制几次            | 15 次，时刻 15 条；Claude 连跑 3 遍、Codex 1 遍都对 |
| 有 CD 的控制打在递减上几次  | 按“一次按键”合并，71 / 212                          |
| 防御技能过度反应几次        | 10 次(Claude 3 遍)                                  |
| 哪些 4 秒以上的控制来得及躲 | 5 次，其中 Peaceweaver 3 次                         |

任一题不过：先看是查询错还是口径没写清，改 Task 3 的指令，不改标准。正文里每个数字再人工对一遍查询结果，记下错了几处。

  API 后端用第一题各跑 1 遍，标准相同。这会花用户 key 的钱，**跑之前先问用户**；没有 key 就写明没实测。记下每题的输入、命中缓存、输出 token;Anthropic 另把 `effort` 的 medium(5.5 的默认值)和 high 各跑一遍，答对率相同就用 medium。

- [ ] **Step 6: 提交** `feat(desktop): answer questions across stored matches`
- [ ] **Step 7: 停下来给用户看**这四题的完整回答，认可后再做界面(价值门)。

### Task 6: 停靠栏、整页和对话列表

**Files:**

- Create: `packages/desktop/src/renderer/src/coach/CoachProvider.tsx`、`CoachPanel.tsx`、`CoachHistory.tsx`、`CoachComposer.tsx`、`coach.css`
- Modify: `App.tsx`、`styles.css`、`src/shared/i18n/{zh,en}/index.ts` 和新的 `coach.ts`
- Test: `packages/desktop/test/coachPanel.test.tsx`

**Interfaces:**

- Produces: `useCoach(): { open(o?: { scope?: CoachScope; draft?: string }): void; toggle(): void; mode: "closed" | "dock" | "page"; setMode(m): void; … }`

布局：App 现有的页面内容包一层始终存在的 `.app-body > .app-body-main`,旁边是 `<CoachPanel>`。关着时两层都是 `display: contents`,现有布局一个像素都不变；打开时 `.app-body` 是 `minmax(0,1fr) 430px` 的栅格，左列自己滚动。整页时左列隐藏但不卸载。

- [ ] **Step 1: 写失败的测试**:按钮只在对局和战绩两页；`Ctrl+K` 打开并聚焦，在设置页按没有反应；草稿在换对局、换页签、去设置页再回来之后都还在；打开对局不改变范围；停靠与整页来回切换时，对局页的组件没有重新挂载；新对话 → 空状态有三个示例问题，点了就发；列表按“今天 / 过去 7 天 / 更早”分组，搜标题，没有命中时显示“没有标题含这几个字的对话”;删除要再点一次确认；没有可用后端时显示“先在设置里选一个本地 CLI，或填 API key”,并能点过去。
- [ ] **Step 2: 确认失败 → Step 3: 按样稿实现**。颜色全用 `styles.css` 现有变量。文案照样稿。
- [ ] **Step 4: 确认通过**，并用 `dev:ui` 截图比对样稿：停靠、整页、空状态、列表，各看 1440 和 960 宽。
- [ ] **Step 5: 提交** `feat(desktop): dock the coach beside matches and stats`

### Task 7: 回答、格子、打开那一刻

**Files:**

- Create: `packages/desktop/src/renderer/src/coach/CoachThread.tsx`、`MomentGrid.tsx`、`coachText.tsx`
- Modify: `App.tsx`(`openRound` 扩成 `{ id; index: number | null; tSeconds?: number; seq }`,并提供 `openMoment`)、`ShuffleReport.tsx`(把 `externalSeek` 传给首个打开的那一轮)
- Test: `packages/desktop/test/coachThread.test.tsx`、`packages/desktop/test/openMoment.test.tsx`

**Interfaces:**

- Consumes: `MatchReport` 已有的 `externalSeek: { tSeconds; unitNames; nonce }`。
- Produces: `renderCoachText(text, ledger, { names: "real" | "hidden" }): ReactNode` 和 `coachPlainText(同参数, lang): string`。`hidden` 时代号按首次出现的顺序变成“玩家A、玩家B”。

- [ ] **Step 1: 写失败的测试**

```tsx
it("代号显示成名字，不认识的代号显示成“某位玩家”", …);
it("格子：一场一行、六轮六格，数字是那一轮的时刻数；下面写“15 处，11 轮”", …);
it("3v3 一场只有一格", …);
it("点一格：切到对局页、打开那一场那一轮、回放停在那一秒；整页模式先变回停靠", …);
it("一格有多个时刻：上一处 / 下一处 依次走，标签和 m:ss 跟着变", …);
it("同一场同一轮再点另一个时刻，也会跳过去", …);
it("对局已不在库里：那一格不可点，说明原因", …);
it("回答时依次显示 正在读取对局 / 正在查数据（第 2 步）/ 正在核对数字，并有停止按钮", …);
it("覆盖说明：看了 10 场，共 55 轮；有缺的再写 2 场的数据还没算好，没有算进去", …);
```

- [ ] **Step 2: 确认失败 → Step 3: 实现**。“上一处 / 下一处”放在格子下面(样稿画在左侧对局页，那边是现成的回放，不改)。法术名用 `makeRichText` 显示，传空 source。
- [ ] **Step 4: 确认通过 → Step 5: 提交** `feat(desktop): open the moment an answer points at`
- [ ] **Step 6: 停下来给用户看**：`VITE_FIXTURE_MODE` 之外，用私有仓那 10 场建一个独立的数据目录跑真应用，录一段从提问到打开时刻的过程。

### Task 8: 分享

**Files:**

- Create: `packages/desktop/src/renderer/src/coach/ShareDialog.tsx`、`CoachSharePage.tsx`、`shareHtml.tsx`
- Modify: `exportImage.ts`(抽出 `capturePage({ hash, width, defaultName })`,战报导出改用它)、`renderer/src/main.tsx`(`#export-coach=<id>&turn=<id>&names=0|1`)、`ipc.ts`(`coach:exportImage`;`saveTextFile` 加可选 `ext: "json" | "html"`)、`globalCoachDb.ts`(`momentDetail`)
- Test: `packages/desktop/test/coachShare.test.tsx`、`qa/e2e/exportCoach.spec.ts`

**Interfaces:**

- Produces: `momentDetail(r: number, tS: number): { fromS: number; toS: number; rows: { tS: number; who: string; what: string; target: string | null }[]; hp: { who: string; fromPct: number; toPct: number }[] }`,取前后各 5 秒，只列施法成功、硬控落地、死亡。

- [ ] **Step 1: 写失败的测试**

```tsx
it("默认勾选隐藏其他玩家的名字；图片、网页、文字里都搜不到任何玩家名，包括问题里用户自己写的", …);
it("同一个人在一份分享里始终是同一个字母，录制者写作“我”", …);
it("默认只分享当前这条问答；对话多于一条时可选整段", …);
it("网页文件不含 script，不引用外部地址，每个时刻能展开看到前后 5 秒", …);
it("事实文件已不在时，网页照样能存，时刻不可展开", …);
it("文字：复制到剪贴板，法术名是界面语言", …);
it("取消保存框不算失败，不提示错误", …);
```

- [ ] **Step 2: 确认失败 → Step 3: 实现**。网页用 `renderToStaticMarkup` 和 `<details>`,样式内联，CSP `default-src 'none'; style-src 'unsafe-inline'`。图片宽 760 px。
- [ ] **Step 4: 确认通过**，战报图片导出的 E2E 也要过；用真对局各导一份，打开看过。
- [ ] **Step 5: 提交** `feat(desktop): share a coach answer as an image, a page or text`

### Task 9: 单场“问教练”并入，收尾

**Files:**

- Create: `packages/desktop/src/main/globalCoachImport.ts`(及测试)、`packages/desktop/src/renderer/src/coach/AskCoachButton.tsx`
- Modify: `MatchReport.tsx`、`ReplayView.tsx`、`RoundInspector.tsx` 的接线、`index.ts`、`ipc.ts`、`preload/api.ts`、`aiQuit.ts`、`fixtureBridge.ts`、`dev/scenes.ts`(加 `coach` 场景)、`qa/visual/scenes.spec.ts`、`docs/user-guide*.md`、`docs/architecture*.md`、`CHANGELOG*.md`
- Delete: `CoachChatCard.tsx`、`coachChat.ts`、`coachChatAnalysis.ts`、`derive/chatEvidence.ts`、`shared/chatProtocol.ts` 及各自的测试，删前逐个确认没有别的引用

**Interfaces:**

- Produces: `importOldChats(matchesDir, store): number`,把 `coachChat.<lang>.json` 的每个线程转成一段对话，`session: null`,范围是那一轮，靠 `importedFrom` 去重。

- [ ] **Step 1: 写失败的测试**:搬两次不重复；中英文各自成段；原文件字节不变；坏文件跳过；用户删掉搬来的对话后，下次启动不再出现(`coach/imported.json` 记下已搬过的)；战报侧栏和 AI 页的按钮打开对话框，范围是这一轮；回放和时刻查看器的“加到提问”写进对话框草稿，不覆盖已有草稿。
- [ ] **Step 2: 确认失败 → Step 3: 实现**。启动 30 秒后在空闲时搬。
- [ ] **Step 4: 确认通过**，跑 `npm run presubmit`。
- [ ] **Step 5: 刷新截图基线**：`matchlist`、`dashboard`、`report-*` 会因新按钮和拿掉聊天卡而变，按 `desktop-dev` 的流程在 CI 生成、逐张看过再提交。`settings` 基线在这项工作之前就是红的，单独说明，不混进来。
- [ ] **Step 6: 独立审查 → 提交** `feat(desktop): move the single-match coach chat into the dock`

## 没有在方案里解决的

- **“没打出压力”的口径**要用户确认后才能写进内置口径。
- **Antigravity 一题约 6 分钟**，慢在模型每步 50–120 秒。界面会显示进度、可以停止，不另做处理。
- **Windows 上没有实测过**，发版前要在真机问一题、导出一次图片。
- **CodeBuddy 没有实测过**，它和另外三家走同一套接口。
- **API 后端没有实测过**。试验只跑了三家 CLI。
- 装 30 场逐条数据的时间和内存是从 10 场推算的(约 7 s、约 400 MB),Task 2 要实测；明显超出就把 `LOG_MATCH_CAP` 调小。
