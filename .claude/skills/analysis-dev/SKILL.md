---
name: analysis-dev
description: 改 packages/analysis 的任何东西之前读这个 —— 谓词、候选、上下文行、spellCategories / MITIGATION_TABLE 之类的手工表、生成数据、时长 / 冷却 / 控制的数值。也用于用户给出一条游戏事实裁决(「X 永远是 6 秒」「Y 应该算控制」)要落进数据层的时候。与 desktop-dev 对称。
---

# analysis 开发约定(2026-09-01 至 09-03 二十余个提交沉淀)

## 改之前:五件事先量

0. **用户给的 id 先查活没活**:`grep -c '\b<id>\b' packages/analysis/src/data/observedSpellIdsGenerated.json`
   和 `$GLADLOG_EVAL_HOME/corpus/observedSpellIds-S2-archive-*.json`。零出现 = 改号或已删(GH #23 形状),
   先按名字在原始日志里找现行 id,找不到就问;登记一个死 id 看起来权威,永远不触发。
   09-04 两个独立计划都把 Shining Force 204263 查成零出现 —— 经验玩家给的 id 也会过期。
1. **树是不是共享的**:`git status --short && git log -1 --oneline`。「脏」= `packages/*` 下有不认识的改动;
   只有 docs / `.claude` 脏 → 照常干,但显式路径模式。基线必须在 `packages/*` 干净时采
   (missed-cleanse +17 差点被误归因给自己)。细则见 `parallel-sessions`。
2. **基线先采**:`npx tsx packages/eval/scripts/acceptanceCapture.ts --manifest
   $GLADLOG_EVAL_HOME/corpus/manifest-archive-2026-08-28-newseason.txt --every 30 --needle "<关键字>"`
   (当前语料 = 新赛季归档,`--every 30` ≈ 605 场,09-02 六轮验收全用它;findings 哈希 + context 哈希 +
   healer:/dps: 逐类计数 + 关键字行)或 `acceptanceHash.ts`(本机库,只看治疗 findings)。
   改完再采一份,diff。基线数字**同时写进对话和提交信息**,scratchpad 会随会话消失。
3. **一个事实的所有消费者**:`grep -rn <符号>` 到 packages/analysis、desktop、eval 三处。
   `ccSpellIds` 有 15 个 analysis 消费者 + 3 个 eval 门规消费者,而且**混着两种语义**:「被控中」
   ([CC] 行、被控覆盖、coverage 门)与「不能施法」(crisis 豁免、`cannotCastIntervals`、healer-offense
   「没放控制」)—— 击退 / 减速这种「被控但能施法」的东西直接 `cc()` 会发 3 秒施法豁免、
   把 dispel `getPriority` 的 `case "cc"` 抬成 Critical、还会进 DR 链。`SPELL_CATEGORIES.type`
   这三个暗读者(`isCastBlockingAuraType` / dispel 优先级 / DR 路径)每次都要过一遍。
   只看候选计数会漏掉上下文行的变化。查「表里有没有」要连消费者一起查:
   `talentMitigationGenerated.json` 早就有 473909 = 30%,零消费者,等于没有。
4. **用户给一条 id 事实时,先拉整张表**:手工值 vs DB2(`spellEffectGenerated.json`)vs 语料实测三列。
   「羊 6 秒」一句话拉出来是 22 条分歧 21 条手工错。语料寿命 / 锁定扫描很便宜
   (`ccLifetimeScan.ts`、`kickLockoutScan.ts`,605 场一分钟)。**官方表也要实测**:束缚射击 DB2 2 s、
   实测 3.0 s ×1084,进 `CORPUS_DURATION_PATCHES` 而不是回填手工表。

## 改的时候

- **谓词单源**:同一事实在 analysis 与 eval 门规之间、以及 analysis 内部两个消费者之间,import 同一个函数/常量。
  查 `docs/predicate-index.md`;新配对登记进去(中英两份),`packages/eval/test/predicateIndex.test.ts` 会钉住符号名。
- **新增手工 id 表 → 登记 `packages/analysis/src/data/curatedIdRegistry.ts`**(93 张),否则 rotScan /
  gapScan 看不见它。往已登记的表(`SPELL_CATEGORIES`、`MITIGATION_TABLE`…)里加条目不用再登记,
  从它们派生的集合(`ccSpellIds`、`rootSpellIds`)也已覆盖 —— 先 `grep` 注册表再决定。
  删掉的手工时长要有测试拒绝回填(`test/ccFullDuration.test.ts` 的形状)。
- **数值先算方向再叫「保守」**:踢锁定偏短 = 少豁免 = 多冤枉,注释写的「conservative 3 s」是反的。
- **改共享谓词必须重生成参照表**,1–2 小时,渲染整数几乎不变也得跑(`update-wow-data.md` 6b-pre 段有跑法)。
  触发对照:`crisisDecisionPoints` / 应对分类 → `behaviorPriorGenerated`;`burstWindowDecisionPoints` /
  进攻 CD 表 → burst-window 参照;`enemyHealerCcWindows` / 控制集 → sync-window 参照;`cdAvailableAt` 容差
  → 三张都动。`emit-table > 同名 json` 会先截断脚本自己 import 的文件,先写临时文件再 cp。
- **`PROMPT_VERSION`**(`packages/desktop/src/shared/promptVersion.ts`):prompt 文本或候选菜单变了就 bump,
  一批改动 bump 一次。
- 读生成物先确认形状:`observedSpellIdsGenerated.json` 是数组,`Object.keys` 拿到的是下标,曾造出「只有 1 个 observed」的假象。
- 门规:渲染出来的数字(参照率、时刻、时长)加 `promptQualityCheck.ts` 的 hardFailure 一类,而不是靠 A/B 发现矛盾。
- **新读者过日志形态矩阵**(2026-10-24 根因复盘:三周 299 个修复没有一个是单测抓到的,同几种日志怪癖被一个谓词接一个谓词地重新踩):
  在 `test/logShapeMatrix.test.ts` 里给它写不变式 —— `NEUTRAL_SHAPES`(重播、小数毫秒、宠物伤害并主、DoT、cast 行延迟、同毫秒倒序)下结果不变,
  `lostRemoved` 下有上界。新踩到的怪癖加进 `test/support/logShapes.ts` 一次,所有矩阵测试自动遇上它。
- **测试的牙齿**:写完测试跑一遍 `npx tsx packages/eval/scripts/mutationProbe.ts <源文件>`,存活项逐条分辨等价、缺夹具、漏断言和未完成。
  合成事件用 `test/ported/testHelpers.ts`(生产符号、带 `lineIndex`),别在测试里另造一份更"干净"的。
- **真实日志**:`GLADLOG_FIXTURES=<目录> npx vitest run --root packages/eval realLogGates` 本地就能跑全链路;CI 的 `real-logs` job 每次推送都跑。

### 反例要命中预期行为

旧版先跑同一个可执行的场景，写明错值和预期值。接口缺失、脚本异常、超时或另一道门先拦下都不能证明目标断言有效。每种变异使用独立夹具，核拒绝的具体原因。探针会改文件时用隔离副本，设单次限时，退出后核源码和进程。模拟通过与真实环境实跑分列。

## 改完:验收与归因

- 先按[配对核对](../../../docs/commands/agent-workflows.md)确认两侧都没漏。分开核候选 ID、事实字段、说明和顺序。例：给被拒原因补译文，可能让两种原来同属“未翻译”的按键分组拆开。还要查共用词表的连按、控制归类、扫描分母。
- 时间窗分别核起点、落点、同毫秒行序、下一次同源施放和截断点。位移类判断在新终点重采样，延长窗口可能同时增删候选。改共享谓词要查派生参照表和其他读者。

- 同一 manifest 前后两份采集 diff:哈希不动 = 逐字节不变;动了则逐类计数指认候选层落点、关键字行指认上下文层落点,
  **每个非零 delta 解释到机制**。
- 两项改动混在一批:临时禁用一项(`?? undefined` 那种一行改),再采一份,三份两两相减归因;恢复后 grep 确认。
- 台账 / 候选 / 死亡行三方比对:同 manifest `buildCorpus` 建前后两个 run,跑 `qualityCheck.ts`,逐 prompt diff,
  只允许目标类失败数和 approxTokens 动。
- **新测试文件默认隔离运行**(本地混合隔离,fail-closed):不改模块 / 全局 / 进程状态的测试,顺手把路径加进 `packages/<pkg>/vitest.shared.json`(保持排序),本地 presubmit 才会变快;用了 `vi.mock` / `spyOn` / 写 `process.env` 的别加,加了也会被检测器否决。改 `*_FLAGS` 开关单例必须 `const savedFlags = { ...X }` + `finally { Object.assign(X, savedFlags) }`,写死值还原会被守卫判红。只在本地红的失败先 `GLADLOG_TEST_ISOLATE=all` 重跑区分状态泄漏。
- `npm run presubmit`;跑单包测试用 `npx vitest run --root packages/analysis <子串>`(`cd` 进去反而 "no tests",
  zsh glob 不匹配整条命令失败,`grep --include=*.ts` 也要加引号);scratchpad 脚本用 `npx tsx` 从仓库根跑、绝对路径 import。
- 提交信息:前后数字、哪些 delta 不是自己的、用户裁决原话和日期。

## 跨读者的回归例

同一事实从原始行一路核到精简存档和最终消费处。长短两种吸收行在精简后可能同长，不能只凭长度或缺失字段认挥击。施法窗口同时测原始毫秒、显示整秒、同刻成功与下一次施法。显示改动也要检查离线反查、共享参照表及候选内容。固定输入后按候选 ID 分开报新增、撤销和同 ID 内容变化。

把时间边界测到最终拼装处。单独传入正确的截止时间，测不到上层忘传的错误。分别验证截止同毫秒和晚一毫秒，按赛制区分友方首死、敌方首死、互换和离场。显示取整的估计值不能直接当作下限。
