# 对局状态地基验收计划

2026-12-14，独立分支 codex/032-defensive-lifecycle，起点 d080c7abe。目标是让每条可见事实有来源、时间边界、反证和可复现的回归检查。阶段 1–4 可以在本地完成可验证的部分。阶段 5 的独立审查与修复交给 Claude。验收前保留旧路径，暂停新增决策评分、模拟策略和玩家失误判断。

## 顺序与交付物

1. 盘点第 0 层日志、解析及归属，第 1 层机制与版本，第 2 层状态查询，第 3 层核验。逐项列生产者、消费者、依赖、检查与盲区。冻结归档、视角、窗口、动作以及代码指纹。
2. 先核验检查器。用成功和明确拒绝双向反查，交叉检查不同消费者，截断未来记录，删除关键证据，注入已知错误。分别报告实际问题、未确认线索、注入检出与未测范围。
3. 按 A 原始数据、B 机制表、C 状态逐项定位问题。C01–11 依次为目标资格、读条、公共冷却、解控机制、后续动作、独立冷却、施法占用、存活、距离、视线和资源。记录缺算法、缺机制资料、日志不可观测或尚未归因。不能通过换分母、代表时点或降低证据要求达标。
4. 对相同版本全库配对，用未参与调试的新归档另跑。按内容哈希和回合开始时间加记录者排重，区分个人、公共、历史回归与新增样本。产品快照复用与实际重建分别披露。对未解释差异逐局留证。
5. Claude 独立逐组件审查、真实对局回归、确认问题与修复。交接时保留失败、未复现和证据不足。Prompt 回答对照另行安排。
6. 同一事实的所有消费者迁移并通过配对后才清理旧逻辑。复测内存、时延、缓存失效和版本漂移。
7. 通过验收再进入行动选择、反事实、决策价值、教练与长期成长。

## 验收条件

|指标|目标|证据|
|---|---|---|
|严重事实错误、无法解释的组件矛盾、未来信息泄漏|分别为零|相同输入的双向反查、截断查询和跨组件断言|
|已修缺陷复发、缺失必要证据却给出确定结论|分别为零|同一历史断言、删证与错误注入|
|已知机制登记与对应验证、未知原因分类、差异追溯|各 100%|可核实的分母与逐项证据，未覆盖单列|
|每类必要条件缺证|主库各类同时 ≤5,000 后改为 ≤4,000，逐轮减 1,000 至零|沿用未知动作代表时点口径。无法归类的未知单列并阻止进阶|
|独立新样本及外部审查|两者均通过|冻结版本、独立结论与遗留项清单|

无法直接观察的机制保留未知，估计误差单列。检查程序成功只代表执行完整，不能代替地基签字。未测、缺少机会、下游尚未接入、独立审查未完成都不能标为通过。

## 起始快照

主库 423 份归档、2,199 个视角、14,892 个窗口、221,935 个动作，未知 58,275，必要独立冷却缺证 5,261。另有 24 份归档、84 个视角用于再验证，已用于调试，不能充当新盲测。历史库 119 条中仍命中 33 条。日志、玩家标识及逐局证据仅保留在私有评测目录。

## 组件依赖与验收入口

```mermaid
flowchart TD
  Log[日志与行序] --> Parse[解析、归属、回合切分]
  Parse --> Raw[原始流与记录者]
  Parse --> Units[兼容层单位与事件]
  DB[版本表、天赋、技能身份] --> Ledger[冷却与充能]
  DB --> Control[控制与递减]
  DB --> Cast[施法与中止]
  DB --> Defense[防御、吸收与光环]
  Units --> Ledger & Control & Cast & Defense & Samples[血量、坐标、资源]
  Cast --> Control
  Raw --> Control
  Samples & Ledger & Control & Defense --> State[回合时点查询]
  State --> Rescue[救援与空间条件]
  State --> Desktop[桌面回放]
  Rescue --> Product[教练候选和事实]
  Defense & Cast & Ledger --> Product
  Product --> Cards[失误清单与 Prompt]
  State & Rescue --> Choices[离线动作核验]
  Raw & Choices & Cards & Desktop --> Audit[反查、同键对照与证据复核]
```

下表按责任列入口，箭头表示数据依赖。桌面和教练仍有直接使用底层组件的路径。实时读取只看事件前缀，事后读取允许使用结束见证。对照两种模式时必须先固定口径。

|层|组件及实现入口|消费方|验证入口与未覆盖风险|
|---|---|---|---|
|0|parser 的 api、l1–l3、completeness、invariants|parser-compat/convert、原始流|解析器测试、factCapture 的伤害源与落点。未闭合回合单列|
|0|rawStreams、arenaLeave、roundEnd、splitTeams|roundState、auditRound|roundManifest、realLogGates。截断和同秒顺序分开验证|
|1|abilityProfile、spellTargeting、talentEffectInventoryGenerated|rescueState、actionReach、actionTiming|官方表登记和正反向覆盖。未登记变体不推断|
|1|offGcdGenerated、actionGcdTimers、castPress|actionGcd、actionIdentity|逐项比对目录与计时表。原生时长不能证明排队状态|
|2|castBarOutcomes、castCommitSpans、castStopEvidence|replayControl、actionTiming|castAudit、actionTiming.test。成功与效果落地不同|
|2|controlLifecycle、replayControl|roundState、peerMedallion|controlAudit、factCapture。区分活动控制和实际禁止|
|2|cooldownLifecycle、replayCooldown、replayReductions|roundState、actionCooldown|pressChecks、actionControls。分开记录独立冷却与 GCD|
|2|defensiveLifecycle、ownShieldAbsorb|roundState、enemyDefensives、offensiveWindows|defense、factCapture。已知护盾读取仅用于回顾|
|2|roundSamples、replayHealthEstimate、vitalTimeline|roundState、roundRisk|healthAudit、factCapture。直接血量与估算分别核验|
|2|replayPosition、positionSampling、losAnalysis|rescueState、actionReach|spaceRegression、actionReach.test。坐标不能证明特定目标视线|
|2|roundState、roundEvidence、rescueState|roundInspector、alternatives|roundState.test、跨时点前缀检查。缺资源记录保留未知|
|3|reconciliation、claimAudit、coachingChecks|auditRound、auditSystem|核对候选、角色、文本摘要及下游投影，不评价 AI 答案|
|3|alternatives、actionSequence、actionControls|action_gate、mechanismReviewRefusals|相同按键、替换、解控路径和拒绝。后验信息不进入实时判断|
|3|fact_gate、fact_mutations、regressionLibrary|离线验收与 Claude 交接|按断言统计，未复现不能代替通过|

维护时从 [回合审计命令](../../packages/eval/scripts/roundState/README.md) 和 [谓词索引](../predicate-index.zh-CN.md) 查具体入口。每次验收同时记录源码版本、归档哈希、快照模式、各类机会数、检查器漏检与实际冲突，原始归档不入库。


## 分阶段减少未知（2026-12-14）

每轮按同一主库配对，额外样本独立列出。按动作去重统计每类必要条件，一个动作可出现在多类中。目标、触及、距离和视线沿用 geometry 合并口径，同时保留明细。按单项最高值推进，保留每轮新增及退出记录。达标只代表数量符合目标，不能代替事实审查。不能凭经验推断按键排队、玩家选择或未记录的控制移除。

|主库类别|首次完整基线|降到 5,000 还需减少|
|---|---:|---:|
|公共冷却|26,838|21,838|
|解控后续动作|20,939|15,939|
|解控机制|18,069|13,069|
|目标与空间|15,076|10,076|
|施法占用|5,273|273|
|独立冷却|5,261|261|
|读条时间|4,264|0|
|存活|4,013|0|
|资源|175|0|
