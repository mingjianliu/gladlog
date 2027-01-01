# gladlog 开发者指南

[English](developer-guide.md) · **中文**

面向要读懂/修改这套代码的人。配套阅读:仓库根 `CLAUDE.md`(硬性纪律)、`docs/verifiability-roadmap.zh-CN.md`(验证体系全景)、[`docs/README.zh-CN.md`](README.zh-CN.md)(文档地图 —— 它说明哪些文档持续维护、哪些已冻结;设计史 2026-08-05 之前在 `docs/plans/` + `docs/specs/`,之后在 `docs/superpowers/`)。

## 开发环境依赖

- **Node 20+ / npm**:`npm install` 一次装完全部 workspace(产品构建只需要这个)。
- **rclone(可选)**:仅 `corpus-tools` 的 PvP 语料 Google Drive 归档用
  (`syncPvpLogsToDrive.ts`),不进产品包。装法:mac `brew install rclone`,
  win `winget install Rclone.Rclone`;一次性 `rclone config` 建名为 `gdrive`
  的 Google Drive remote(细节见 `.claude/skills/fetch-pvp-logs`)。脚本在
  未安装/未配置时会打印同样的指引,不会硬挂。

## 架构总览

```
WoWCombatLog*.txt
   │  (worker 进程 tail + checkpoint;或 importLogs 一次性全量)
   ▼
@gladlog/parser        L1 逐行解码 → L2 对局分段 → L3 收集成 GladMatch/GladShuffle doc
   │
   ▼
desktop main           MatchStore(逐场目录:meta.json + match.json + raw.txt,
   │                   NDJSON 索引)· AI 服务(findings 生成/缓存/标记/聚合)· IPC
   ▼
desktop renderer       report/derive/*(纯函数,吃 doc)→ 三视图 UI
   │                   需要分析谓词时:toLegacySafe(doc) → @gladlog/analysis
   ▼
@gladlog/analysis      战斗分析核心:CC/驱散/走位/死亡/窗口分析 + prompt 构建
                       (数据目录 = 策展白名单 + datagen 生成产物)
@gladlog/parser-compat 新 doc → 旧 ICombatUnit 形状的转换层(analysis 的输入)
@gladlog/eval          prompt/回复质量评测工具链(语料构建、覆盖门、评分校验)
```

包一览:`parser`(纯解析,无依赖)、`parser-compat`(形状转换)、`analysis`(分析 + prompt + 游戏数据)、`desktop`(Electron 应用)、`eval`(评测脚本)、`corpus-tools`、`log-pipeline`(跨机日志中继)。

上面这张图是简版。完整的那份 —— 主进程每个服务、数据落盘在哪(带实测体积)、
贯穿性约束、以及五条「从哪读起」的路径 —— 见[架构](architecture.zh-CN.md)。
另有两个包带自己的 README:
[`packages/analysis`](../packages/analysis/README.zh-CN.md) 与
[`packages/desktop`](../packages/desktop/README.zh-CN.md)。

新增任何「分析算 X、门规也验 X」的谓词之前,先查[谓词索引](predicate-index.zh-CN.md) ——
本仓最贵的反复性 bug,就是同一个事实被用两种略有差异的方式算了两遍。

## 三条铁律(违反过、都付出过代价)

1. **门规谓词即规范(shared-predicate rule)** —— 同一个事实的任意两个消费者(分析 vs 验证门、main vs renderer、prompt vs UI)必须 import 同一个常量/函数,且锚定在渲染值(floored 秒)上。历史上 11 个独立 bug 全是两套谓词悄悄分叉。修法永远是让消费方共享谓词,不是放松验证门。详见根 `CLAUDE.md`。
2. **白名单会腐烂** —— 任何策展 spell-id 集合(CC/驱散/打断/爆发 CD/图标)每个版本都在悄悄失效。新增追踪先做**语料实证**(挖 SPELL_CAST_SUCCESS/SPELL_DISPEL,看 per-spec **率**不是绝对数);缺数值(CD/时长)用语料实测(min inter-cast gap、buff applied→removed 中位数),不拍脑袋。数据刷新流程 `docs/commands/update-wow-data.md` 自带腐烂回归检查步。
3. **确定性验证优先** —— 能用确定性门(覆盖率、不变量、差分预言机)裁决的,不用 LLM 判官;能被门锚定的判官维度必须引用实测数字。改 prompt 构建器走 `/eval-ab`;例外是低频事件(A/B 功效不足时按先例采纳、下轮 baseline 验证并注明)。

## 开发环回

```bash
npm ci
npm -w @gladlog/desktop run dev                         # 真 Electron(VITE_FIXTURE_MODE=1 npm -w @gladlog/desktop run dev = 免真数据预览)
npm -w @gladlog/desktop run dev:ui   # 纯浏览器 report UI 测试台,HMR,http://localhost:5199
npm run typecheck                   # 全仓(绝不 tsc -b,会往 src 吐 .js)
npm test --workspaces
```

**push 前统一校验**（运行 `npm run presubmit` —— 切勿手敲旧版三件套）：

```bash
npm run presubmit
```

`npm run presubmit` 是 CI `test` 工作流中 `static` 和 `unit` 任务的超集——`verify:doc-commands` 只在本地跑（根目录 `eslint .` + `verify:doc-commands` + `typecheck` + 全工作区单测 + `verify:vision` + `electron-vite build`）。**切勿手敲旧版三件套**（`npm test --workspace=packages/desktop && npm run typecheck && npx eslint .`）：它会跳过 `verify:vision` 和生产构建，而生产构建是本地唯一能拦截 renderer 误从 `src/main/*` 导入值的手段（开发模式和 vitest 都会放行直到打包崩溃）。push 后用 `gh run watch <显式 run id> --exit-status` 盯绿。

lint 警告数有棘轮：`npm run lint` 带着当前计数跑 `--max-warnings`（2026-10-20 为 1,572——1,570 条 `no-explicit-any`、2 条 `react-hooks/exhaustive-deps`），新增一条警告就会让 lint、presubmit 和 CI 失败。修掉警告，不要调大这个数；减少了警告，就在同一个提交里把根目录 `package.json` 的数字调低。`npm run lint:fix` 会排序 import，但会把副作用 import（`import "./x.css"`）提到最前，可能改变执行顺序和 CSS 层叠；import 顺序有讲究的文件在开头禁用 `simple-import-sort/imports` 并写明原因（`packages/desktop/src/renderer/src/main.tsx`）。

**`analysis` 与 `eval` 的本地测试隔离。** 本地在这两个包里跑 `npm test` 分两遍:列在包内 `vitest.shared.json` 里的测试文件在每个 worker 里共用一份模块缓存(大数据表只加载一次而不是每个文件一次 —— 2026-09-12 交替实测三轮,analysis + eval 的 `npm test` 中位数 146 s → 52 s,内存峰值也更低),其余文件照旧隔离运行。CI 始终全量隔离。准入是 fail-closed:新测试文件在加进 `vitest.shared.json` 之前都隔离运行,只有它不改模块、全局或进程状态时才应加入;已在名单里的文件一旦开始这么做(`vi.mock`、`vi.spyOn`、写 `process.env` ……)会被自动否决。开关单例(`CANDIDATE_TYPE_FLAGS`、`DISPEL_FEATURE_FLAGS`、`HEALER_OFFENSE_FLAGS`)必须用保存的副本还原 —— 守卫会让任何没还原的测试失败。某个失败只在本地出现时,用 `GLADLOG_TEST_ISOLATE=all npm test --workspace=packages/analysis` 重跑,区分状态泄漏和真 bug。细节见 `packages/analysis/test/support/testIsolation.ts`。

**desktop 代码约定**(数据流三通路、seekReq nonce 模式、fixture 合成注入测试法等)集中在 `.claude/skills/desktop-dev/SKILL.md` —— 改 `packages/desktop` 前先读。

**parser 改动**必须过私有仓的差分预言机(`oracle/`,`npm run gate`,对 164 对真实对局比对新旧 parser)。

## 测试地图

- `packages/parser/test` —— L1/L2/L3 合成行单测 + fixtures。
- `packages/analysis/test` —— 600+ 用例:分析谓词、prompt 构建、门规一致性。
- `packages/desktop`(`test/` + 源内 `*.test.tsx`)—— derive 纯函数、组件渲染(jsdom)、
  真实匿名 fixture(`test/fixtures/real-match-sample.json`,裁前 90s、无玩家死亡 ——
  测死亡类路径用克隆 + 注入合成事件)。
- `packages/eval` —— 覆盖门与评分契约的单测。

### 真实日志、日志形态与测试的牙齿(2026-10-24)

对三周修复做的一次根因复盘(299 个修复,没有一个是单测抓到的;被修的函数 86% 修之前就有直接单测)发现:测试只见过作者想象中的日志。下面四样工具是对此的回答,写任何读日志事件的新代码都要用上:

- **真实日志。** wowarenalogs 的公开测试日志(第三方数据,绝不进仓库 —— [DATA-COMPLIANCE](DATA-COMPLIANCE.zh-CN.md) §4)在 CI 的 `real-logs` job 里按固定提交跑:parser 的真实日志套件、每一条 COMBATANT_INFO 都要能解码,以及每个竞技场回合 × 治疗 / DPS / 录像者三个视角 → prompt → 全部 hardFailure gate,零容忍(`packages/eval/test/realLogGates.test.ts`)。本地:`GLADLOG_FIXTURES=<放 .txt 日志的目录> npx vitest run --root packages/eval realLogGates`。
- **日志形态矩阵。** `packages/analysis/test/support/logShapes.ts` 把一个合成场景按真实日志的怪癖做变形(丢 REMOVED、同毫秒重播、小数毫秒时间戳、宠物伤害并进主人、DoT 跳伤、aura 先于 cast 行的延迟、同毫秒行序反转),每一种都附了实测频率。新的读者要写明:哪些中性变形下结果必须不变,对它有影响的那种变形下结果有什么上界(`logShapeMatrix.test.ts`)。新发现的怪癖只需要加进列表一次。
- **像真事件的 helper。** `test/ported/testHelpers.ts` 按生产约定写伤害符号、带 `logLine.lineIndex`,不带真实事件没有的字段;`testHelpersContract.test.ts` 用转换后的真实 fixture 把它们钉住。测试文件里自己写的 helper 也应当符合同样的形状。
- **测试的牙齿。** `npx tsx packages/eval/scripts/mutationProbe.ts <源文件>` 对文件逐个变异运算符,列出没有任何测试杀掉的变异。说一个谓词的测试"写完了"之前先跑一遍。`packages/eval/test/gateWiring.test.ts` 保证每个 `check*` gate 都接进了 `checkMatch`。

## 语料验证(`packages/eval/scripts/verify/`)

事实层的修复在两份语料上量:605(605 个日志、3,519 个视角)和 wide(728 个日志、10,039 个视角)。`verify/cycle.ts` 是唯一入口:伤害 id 门(回合内命中过的 id,伤害类别表一个都不能没问过;几秒)、采集、门规、对基线的 family diff、全部扫描、逐条检查对比。

```
npx tsx packages/eval/scripts/verify/cycle.ts --manifest <list> --out <dir> [--base <earlier pass>] [--ledger <file>]
```

在它之前,每个扫描都是独立进程,各自解析整份语料:一次跑解析九遍,每个视角重建一次 legacy 对局,605 要 94 分钟,wide 要 5.5 小时。同样九个扫描现在分别是 6 分钟和 17 分钟。`verify/run.ts` 只走一遍采集,把每个视角的上下文交给所有扫描。工作进程各读一段连续的上下文,从不切开一个归档;累加器按顺序合并,所以报告和串行跑逐条检查相同,顺序固定(归档、回合、视角)。保持这一点靠的是:

- **一个扫描是 `{ run, report, state, load }`**(`verify/scan.ts`)。`report` 读到的一切都必须在 `state()` 里:`test/verifyRunner.test.ts` 会让没跨过合并的累加器变红。不是简单相加的字段(有上限的列表、定长数组、id 的名字)在 `merge` 里写自己的规则。
- **行是共享的。** 每回合一份 legacy 对局服务所有视角和所有扫描,检查绝不能写它:不能对 `auraEvents` 原地 `.sort`。`--freeze` 深冻结这些行来证明这一点。
- **判定不能依赖「已经读到哪」。** 分段之后没有「到目前为止」;全语料级的判定放在 `finalize` 里,在合并后的状态上做(`scan5/singles1.ts`)。
- **失败即停。** 报告先写到暂存目录,上下文数、未映射清单和每个扫描自己的退出状态都通过后才发布;上一轮的报告在开始时就删掉。工作进程死掉、状态文件截断、门规抛错、采集为空或收到信号,都不留报告、不留工作进程、不留临时文件。唯一保留的是走完了但合并时抛错的那一遍:它的累加器留在磁盘上,`--join-from <dir>` 直接合并、不再重走(目录里记着采集、切分和扫描清单,对不上的一律不收)。`verify/capture.ts` 拒绝已有内容的目录、读不了的归档和列了两次的归档,`capture.sha256` 只在采集通过时写出。`verify/compare.ts` 在有未签的上涨时失败,带不带 `--ledger` 都一样;报告或检查只出现在一侧也失败。每个工作进程的堆上限 4 GB,空闲内存低于 20 % 时停掉工作进程。
- **内存保持平稳。** 堆超过 1 GB 后,工作进程在下一个归档边界把累加器写到磁盘并从头开始。序列化会复制字符串,保留下来的行片段不再钉住整个归档的文本。没有这一步时 wide 把机器压到只剩 15 % 空闲;有了它最低读数是 46 %,合并时按顺序读各段。
- **wide 还有两道限制。** `--chunks N` 把整遍切成 N 段,同时跑 `--workers` 段,于是没有哪个进程拿着三分之一的语料;某一段的 node 死于 SIGILL(WSL 主机上出现过)时只重走这一段,最多三次。扫描的 `--json` 报告分块写出(`verify/jsonWrite.ts`):一次 `JSON.stringify` 的话,wide 的违规清单超过 V8 的字符串上限。两者都不改报告的任何一个字节(`test/verifyRunner.test.ts`;已在 605 上实测)。

三种规模只差一份清单:**覆盖集**(`verify/run.ts --coverage` 再 `verify/coverSet.ts`:两份语料 1,332 个归档里的 117 个、约 7 % 的原始字节,跑到每一条在用检查和每一条失败的检查,只有少数在合并后才判定的除外:它们列在 `coverage-gaps.json` 里,由 605 那一轮读到)、605 和 wide。每批跑哪一种由维护者逐批决定:小改动可以一轮语料都不跑。覆盖集只把计入报告总数的违规类型算作失败:每个扫描的 `inTotal` 同时被它的报告和 `verify/coverage.ts` 读取。2026-11-02 实测:修正前覆盖集只复现全量里 91 条失败检查中的 85 条,修正后 90 条,剩下一条是合并后才判定的。失败数上涨的检查必须在台账里签 `real` 或 `lag`(`verify/compare.ts`);未签的上涨让这一轮失败。`capture.sha256` 对渲染出的 prompt 取哈希,与分片数无关,也与语料放在哪里无关(归档路径按采集的归档根取相对路径,见 `verify/captureHash.ts`;`verify/capture.ts --rehash <captureDir>` 按这个口径重算旧采集的哈希),同一棵树的两轮——同一台机器或两台机器——可以直接比:这取代了为验证确定性而重跑整条链。

## eval 体系(prompt/回复质量)

eval 的 runbook 在 `docs/commands/`(全部十条、每条一句话的清单见 [`docs/README.zh-CN.md`](README.zh-CN.md)),产物落私有仓 `$GLADLOG_EVAL_HOME`。最常用的三条:

- **/eval-baseline** —— 现状评测找问题:构建语料 → 确定性质量门(覆盖率/噪声/偏向词)→ 生成回复 → 三遍法评分(锚定 rubric + 判别效度)→ 报告 + 台账。
- **/eval-ab** —— 受控 A/B 验证某个 prompt 构建器改动(同语料、盲评、bootstrap CI)。注意 worktree 必须 `npm ci`(符号链接会静默用回主仓代码)。
- **/calibrate-judge** —— 信任判官分数之前先校准判官。

已知测量事实:在 Sonnet 下单轮 accuracy Δ≲0.6 属噪声(2026-07-20 test-retest 实测,配对 SD ≈ 1.3,n=50);在 Opus 5.0 下(2026-09-15 判官校准 7/7),A/B 实测配对 SD 为 accuracy 0.57、focusCalibration 0.92(n=40,2026-09-16);在 Opus 5.5 下(2026-09-23 起的判官,校准 7/7),正式 test-retest(n=50)得 accuracy 配对 SD 0.65(MDE 0.18)、focusCalibration 0.40。批量 responder/judge 子代理用 Opus 5.5(`claude-opus-5-5`,2026-09-23 起),与产品 coach 默认模型(`AI_DEFAULT_MODEL`)一致。2026-09-12 至 2026-09-22 两者都是 Opus 5.0,更早是 Sonnet:噪声底、判官校准和基线都绑定测量它们的模型,不能直接跨切换比较 —— 跨切换比较前先重跑 `/calibrate-judge` 和一轮新基线。

## 游戏数据管线

`packages/analysis/scripts/datagen/`:从 wago.tools 拉 DB2 表生成 spell 名/效果/天赋/图标等产物,build 记录在 `datagen-manifest.json`。新版本刷新按 `docs/commands/update-wow-data.md` 步骤走(含策展目录人工裁决门与白名单腐烂回归检查)。

## 发布

GitHub Actions 在 tag 上原生构建 Windows x64 / macOS 安装包(免 Wine)。electron-builder 的坑(pin electronVersion、别加 `files`、`extraResources`、mac ad-hoc 签名)见 `docs/BUILD-WINDOWS.zh-CN.md` 与提交历史。

## 语言政策

面向用户的文档是双语的:`CLAUDE.md`「双语文档规则」列出的那批(十三份顶层文档,加上每个有 `.zh-CN.md` 副本的 `packages/<pkg>/README.md`)以英文为正本,中文副本必须与之等价 —— 两边一起改,或者都不改。其余一切刻意不做约束、且大多是中文:源码注释、CI 与提交信息、`.claude/skills`、`docs/plans` / `docs/specs` / `docs/superpowers`、`docs/BACKLOG.md`、`docs/commands/` 下的 runbook、以及已归档的交接文档。不要把它们「修」成英文,也不要给不在清单上的文档加 `.zh-CN.md` 副本;新文档若面向用户,就把它加进清单并两种语言一起出。

## 从哪里开始读代码

- 一场对局怎么变成战报:`packages/parser/src/api.ts` → `packages/desktop/src/main/matchStore.ts` → `packages/desktop/src/renderer/src/report/derive/` → `report/components/MatchReport.tsx`。
- 一场对局怎么变成 AI prompt:`packages/analysis/src/context/buildMatchContext.ts`(`useTimelinePrompt` 路径)→ `matchTimeline.ts`。
- 一条 finding 怎么被验证:`packages/analysis/src/analysis/`(candidateFindings → buildFindingsPrompt → auditFindings)。
