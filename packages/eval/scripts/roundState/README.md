# Round state · 对局状态

[机制维护索引 · 45 项裁决与证据边界](MECHANISMS.md) · [Mechanic rulings and verification paths (Chinese)](MECHANISMS.md)

The desktop Replay and Coach views use the same local time query. Initialize analysis data, cut at round over and select players on both sides from the cut combat. A defense object belongs to one round only. Event timestamps are absolute milliseconds. Query times are seconds relative to the arena start. The production context enables defense, witnessed returns and control evidence by default.

桌面回放和教练共用本地时点查询。先初始化分析表，按回合结束时间裁切，然后在裁切后的对局中选择两队玩家。每回合单独构建防御对象。事件使用绝对毫秒，查询使用开局后的秒数。正式分析默认启用防御生命周期、实按回转约束和控制证据。

```ts
await ensureAnalysisData();
const combat = combatUpToRoundOver(logged);
const players = Object.values(combat.units).filter(u => u.info);
const friends = players.filter(u => u.reaction === CombatUnitReaction.Friendly);
const enemies = players.filter(u => u.reaction === CombatUnitReaction.Hostile);
const defense = createRoundDefense(combat, friends, enemies);
const replay = roundState(combat, friends, enemies, defense, streams);
const at = Math.min(83.5, replay.duration);
const hp = replay.at(at, "live").unit(playerId).hp;
const review = replay.at(at, "review");
const rescue = buildRescueState(combat, replay);
const action = rescue.inspect(at, "review", playerId, spellId, targetId);
const evidence = roundEvidence(combat, replay, rescue);
const death = rescue.firstDeath(at, "review");
const risk = replay.riskAt(at);
const alternatives = analyzeMitigationTiming(combat);
const peers = peerMedallionWindows(combat, friends, enemies, owner);
```

The app needs neither Python nor a local training corpus. The optional streams are parsed from the right archive for each round. Old stored hits without the pre-mitigation field can support conditional estimates only. A null field marks a hit known to be unsuitable. Timing analysis shifts a single percentage reduction, holding other recorded events fixed. Peer cells contain rounded rates for disjoint health bands with minimum character and outcome counts. The app shows unavailable for an unsupported role. Only explicit actions insert evidence into the chat draft.

客户端无需 Python 或训练语料。可选的原始事件流按回合从对应归档获得。旧存档缺少减伤前数值时只作条件估算，字段为 null 表示该击明确不合格。时机试算只平移单一百分比减伤，其余事件固定。交章参照来自达到角色数和正反结果下限的匿名血量分档，显示取整比例。覆盖不足时显示未知。只有手动选择才会把证据加入草稿。

The live view targets past observations. Short batch-detection tolerances and combat metadata come from the parsed round. It has not been certified for online inference. The retrospective view can use later evidence. Unknown line of sight, coverage and readiness do not establish an error. Coverage of a shield and the amount it has absorbed are separate facts.

实时视图按已观察事件取样。批量重列识别有毫秒级容差，元数据来自整轮解析，尚未通过严格的流式验证。复盘允许使用后续证据。视线、覆盖或冷却未知不能用来判定失误。护盾覆盖与吸收量分开记录。

The report workbench shares one lazily evaluated round session. The production comparison renders the historical configuration again after the queries. A mismatch fails the comparison. Counts separate log-only spells, absent menu entries and position conflicts. None alone proves a bug.

综合复盘共用一份按需计算的回合数据。生产对照会在查询后重跑历史配置，输出变化则判定对照失败。仅有施法记录的技能、菜单缺项和位置冲突分别计数，均不能单独证明存在错误。

## Paired regression check · 逐局对账

Use the same private manifest (one log path per line) and two empty output directories. Both reads use the invoking checkout's parser. Each analysis loads its checkout's own workspace links. Compare the same new games on both sides. Inventory changes, missing evidence, changed outputs, and duplicate success credit fail the check. The JSON report separates existing cross-view discrepancies from new ones. Keep source paths and results private.

使用同一份私有清单，每行一个日志路径，输出到两个空目录。两边使用当前解析器，各自加载对应工作树的分析和桌面代码。新增日志也要两边各跑一次。视角增减、缺少证据、输出变化或重复认领成功事件都会导致检查失败。报告区分原有跨视图差异和新增差异。路径及结果留在本地。

```sh
tool=packages/eval/scripts/roundState
node --import tsx "$tool/reconcile.mjs" capture "$MANIFEST" "$RUN/before" "$GLADLOG_ROUND_REFERENCE"
node --import tsx "$tool/reconcile.mjs" capture "$MANIFEST" "$RUN/after"
node --import tsx "$tool/reconcile.mjs" compare "$RUN/before" "$RUN/after"
```

Set `GLADLOG_ROUND_REFERENCE` to a clean worktree at `6c5469655ed42eb34c856f0090123f961eb60f69` with dependencies installed before running these commands or the historical scans below. The historical feature switches live in that checkout only.

执行上述命令及下方历史实验前，将 `GLADLOG_ROUND_REFERENCE` 指向该提交的干净工作树，先安装依赖。历史模块开关只存在于该版本。

## Local experiment · 本地复现

Use a private directory outside the repository. The scan consumes a capture in `sample/sN/context/I-R-I.txt` per view. The first two lines are the archive path and owner name. I is the unique 1-based view index, R the 1-based round. Store existing default buildMatchContext output under `base/I.txt`. The manifest is a JSON array of tuples in index order, each containing source, label, archive path, round, owner and optional expected epoch in ms. Keep one immutable directory per experiment. The scan skips existing outputs.

在仓库外保管私有目录，每次试验使用不同目录。输入文件前两行分别为日志路径和玩家名，编号和回合从 1 开始。基线用默认上下文。manifest.json 数组按视角编号排序，每项依次为来源、日志简写、路径、回合、玩家名和预期开始毫秒。已有结果会跳过。模型依赖 NumPy 与 scikit-learn。

```sh
tool=packages/eval/scripts/roundState
node_modules/.bin/tsx "$tool/scan.ts" "$RUN"
python3 "$tool/risk.py" "$RUN"
python3 "$tool/pack.py" "$RUN"
python3 "$tool/query.py" "$RUN" 1 10 1 --mode live
```

Serve no data externally. Both HTML files contain player names. The query adapter returns JSON for a local client. The risk score is an out-of-fold diagnostic for the next five seconds up to first death. A local absorption sensitivity calculation holds all other events fixed. Neither predicts the result of a different decision.

两份 HTML 均含玩家名，只在本地打开。教练查询返回 JSON。风险曲线来自按角色分组的折外预测，目标为未来五秒内成为首个阵亡者。反事实仅固定其他事件后计算移除吸收的压力变化。两者均不能证明换个决策就会获胜。

## Component experiments · 分路测试

From the repository root, run `PYTHON=/path/to/venv/bin/python sh packages/eval/scripts/roundState/components.sh "$RUN"`. Use a fresh four-shard capture (s0 to s3) with its frozen baseline, Python 3.11+, NumPy, scikit-learn and threadpoolctl. The runner serializes expensive scans. Keep the original archives available. The HTML files in components contain locally identifiable data, including evidence from after the displayed frame. The desktop Replay and AI panels expose on-demand inspection. Only the explicit append action changes the chat draft.

从仓库根目录运行上面的命令。使用独立四分片样本和冻结基线，保留原始日志。分路脚本串行读档，结果在 components 下。网页按模块筛选对局，分项证据含赛后信息。桌面回放和 AI 面板按需查询，仅手动添加才会修改草稿。

|Output / 产物|Comparison / 对照|
|---|---|
|arms.json|Default, single modules and all enabled. Abort on baseline or combined drift. 默认、单开、全开，基线或全开漂移则停止。|
|defense.json|Raw absorption evidence and synthetic mutations on real seeds. 原始金额和基于实战的人工变异分开计数。|
|cooldown.json|Replay preceding a witnessed repeat cast. Unknown stays separate. 用实按前一帧检验回转，未知单列。|
|control.json|Raw control, cast and interrupt pairs. Live and review differ. 控制、读条与打断对账，区分当时和赛后。|
|space.json|Range and geometry checked against successful targeted heals. 用已成功治疗检验空间误拦。|
|scenario.json|Reconstruct observed damage before testing conditional timing shifts. 先回代实际伤害，再平移减伤时机。|
|peers.json|Character-separated first trinket behavior. 分角色检验首次交章行为。|
|ablation.json, drcheck.json|Paired held-out risk models and elapsed-time control. 逐项移除或增加特征，并控制已过时间。|
|querycheck.json|Frame selection and evidence boundaries. 时间取样、选人和证据边界。|


## Production verification · 正式链路验证

Run `sh packages/eval/scripts/roundState/production.sh "$RUN"` after the reference capture above. Compare five producer configurations to the frozen inputs and checks. The default is rendered twice per view to catch cross-arm cache drift. The analytical readers run on stored data without raw lines. The output directory contains private rendered contexts. Never commit those files.

在上面的对照捕获完成后运行该脚本，检查五种正式输出与冻结基线和历史检查键。默认配置每视角重复生成两次以检查缓存污染。状态查询在没有原始文本的存档上运行。输出目录含私有对局内容，不得提交。

### Cast evidence · 施法核对

The workbench reads successful casts by a healer with another player on the same team as the logged destination. Its review separates casts, companion effects, Stasis replays and unresolved events. It keeps the original line, any linked trigger and the matched ally aura for a copied defensive. Position conflicts use the past sample. Opening a confirmed record selects review mode, where later evidence can establish the recipient. The cooldown before a success is sampled one millisecond earlier. Multiple events sharing a timestamp cannot be separated by that sample.

工作台读取治疗角色对同队其他玩家的成功施法行。赛后分别显示施法、伴生、静滞重放、归属未确认的事件。保留原行、可关联的触发行和复制防御效果的光环行。位置冲突沿用当时的采样。点开已确认的记录进入赛后复核，允许用后续光环识别实际受益人。施法前冷却读取前一毫秒，无法区分同一毫秒内多次状态变化。

The separate `castAudit.ts` check selects raw witnesses before looking up the product rows by zero-based round line, actor, destination and spell. It checks corroborated casts missing from the log view, absent or conflicting ally copy recipients, and companion rows presented as active. A shared parser or roster omission is outside this check. `production.py` fails on missing check output or confirmed findings in `castFindings`. It lists ambiguous Stasis candidates in `unresolvedCasts` for manual review. Neither bucket measures player mistakes. Re-run the capture for older result files without these fields.

独立检查 `castAudit.ts` 先从原始行选择证据，再按回合行号（从 0 起）、来源、目标和技能匹配产品输出。检查有结果支持的施法漏记、复制防御的受益人缺失或不符、伴生记录被算作主动施法。共用解析器或阵容本身的遗漏超出此检查范围。缺少核对结果或 `castFindings` 有确证差异时，生产验证失败。无法区分静滞重放与主动施法的候选单列于 `unresolvedCasts`，留给人工复核。两者都不能用来判定玩家失误。旧结果没有核对字段时需要重新采集。

To deliberately refit the bundled risk weights use `python3 packages/eval/scripts/roundState/export_risk.py "$RUN"` and verify with `node_modules/.bin/tsx packages/eval/scripts/roundState/verifyRisk.ts "$RUN"`. This overwrites the tracked weight file. Training excludes rounds from 2026-12-01 UTC onwards and all connected player groups in that holdout. The score ranks the risk of being the first player to die within five seconds, with no scoring after first death. It is uncalibrated. To regenerate the anonymous peer table, run `publish_peers.py RUN OUTPUT` with the reference capture.

只有主动更新模型时才运行上述导出与验证命令，导出会覆盖仓库中的权重文件。训练排除 2026-12-01 UTC 及以后的对局及与留出对局共享角色的连通组。分数用于未来五秒首死风险排序，首死后停止，未校准为概率。匿名交章数据用上述脚本从对照捕获重建。

### Evidence and behavior checks · 证据与行为核验

The state audit checks each healer-to-teammate success against its raw line and verifies position anchors, the pre-cast clock and cooldown tolerance. Broken links block acceptance. A successful action that conflicts with a modeled cooldown, range or sight estimate is a diagnostic. Automatic effects use the existing effect classifier. An unlisted event can link a unique matching aura within the immediate post-cast window without becoming an active press.

状态核对逐条读取治疗指向队友的成功施法，检查位置来源、施法前时点和冷却容差。证据链断裂会阻止验收。成功施法与模型冷却、射程或视线估算冲突时单独记录。自动效果沿用已有事件分类。未收录事件可关联紧随其后的唯一同源同目标同技能光环，仍保留按键归属未知。

For legacy risk exports, verifyRisk checks that missing health yields an abstention and compares all supported predictions numerically. New exports keep the original training partition and exclude missing health from the scored test set. In the workbench, the last two seconds are for locating the death. Earlier paired readings through five seconds are for retrospective warning analysis.

旧风险导出中缺血量的行必须停止评分，其余逐一核验数值。新导出保留训练分区，只对有血量的测试行评分。工作台将首死前最后两秒用于临死定位，首死前二至五秒用于回看提前预警。

To rebuild the healer reference from a local public Solo Shuffle download, write the following output to a private directory. The input manifest identifies the recorder. The capture requires a matching healer and reads personal rating from the round. Each character contributes one deterministic witness per cohort. Five-fold evaluation removes overlapping roster members and archives from training. Publish health strata only when both pass held-out support and calibration and together match or improve on the pooled Brier score. Otherwise publish only a qualifying pooled estimate. The optional --table argument merges validated aggregate cells. Omit it for a read-only evaluation.

用本地公开单排归档重建治疗参照时，以下输出放在私有目录。清单记录者须与治疗角色匹配，个人分读取本回合信息。各分组每角色按固定规则取一个窗口。五折验证从训练集剔除与测试集共用角色或归档的数据。两个血量分组都满足留出样本和校准条件，且合计 Brier 分数不劣于整体时才分档。否则只发布通过验证的整体参照。去掉 --table 可以只生成报告。

```bash
mkdir -p "$PRIVATE"
node_modules/.bin/tsx packages/eval/scripts/roundState/capture_peers.ts "$DOWNLOAD_DIR" > "$PRIVATE/capture-0.jsonl"
python3 packages/eval/scripts/roundState/validate_peer_healers.py "$PRIVATE" "$EXPECTED_ARCHIVES" "$PRIVATE/report.json" --table packages/analysis/src/data/peerMedallionAggregate.json
```

## Spatial regression · 空间判定回归

Offline only. Capture observed allied casts from a sample directory or a
manifest of match logs. Use a separate manifest of 2v2 logs for controls.
A failed ally-only heal has no target in the log. We infer the only living
teammate and exclude dual-use spells. Failure coverage depends on the
recognized localized messages. Run all four shards into a new directory per
cohort. The report refuses duplicate start times and incorrect round counts.

离线运行。用 sample 目录或逐行列出日志路径的清单提取成功施法，另用独立
2v2 清单核验失败。失败行缺少目标，仅对限定友方的技能推断唯一存活队友，
排除可对敌施放的技能。失败统计受已识别的本地化消息限制。每批使用新目录，
跑齐四片，汇总时校验预期回合数和开局时间去重。

```sh
T=packages/eval/scripts/roundState
export NODE_OPTIONS=--max-old-space-size=8192
for i in 0 1 2 3
do
  npx tsx "$T/spaceCapture.ts" sample "$RUN/sample" "$OUT/sample" "$i"
  npx tsx "$T/spaceCapture.ts" matches "$MATCH_LIST" "$OUT/matches" "$i"
  npx tsx "$T/spaceCapture.ts" control "$CONTROL_LIST" "$OUT/control" "$i"
done
npx tsx "$T/spaceRegression.ts" "$HOME/.cache/gladlog-datagen" \
  "$SAMPLE_COUNT=$OUT/sample" "$MATCH_COUNT=$OUT/matches" \
  "$CONTROL_COUNT=$OUT/control" > "$OUT/spatial.json"
```

Compare the current algorithm, Spatial Paradox, transfer uncertainty and both
together. The pinned SpellLabel CSV is for build 12.1.7.71319. A successful
transfer recorded since either participant's latest coordinate (including its
millisecond) suspends both readings until a newer sample. Report withdrawals
separately from corrections. The combined arm exits nonzero on any newly
contradicted success or lost failure detection. Check per-map coverage and
unknown counts separately before considering production use.

报告分别比较原判定、空间悖论、位移不确定性和两者合用。SpellLabel 表固定为
12.1.7.71319。双方任一人的最近坐标采样起（含同毫秒）发生指定瞬移时，
在更新采样前将射程和遮挡标为未知。撤回与纠正分开统计。合用方案新增
任一成功冲突或漏掉任何原来命中的失败即返回非零。上线前仍需逐图核查覆盖
和未知数量。地图遮挡轮廓未改动。

The `referenceCoverage` counts partition the original unknowns from successful
casts. Missing distance takes precedence, followed by missing range, reference
mismatch, a unit-targeted reference and unverified targeting. These counts
do not change the eligibility model or score a logged selection as a hit.

`referenceCoverage` 按顺序把原有成功施法中的射程未知分成五类，依次为缺距离、
缺射程参考、采样超出参考范围、友方单位技能参考、目标适用性待核实。每条只记
一次。技能射程参考不改变救援资格，也不能证明日志里选中的目标收到了效果。

## Paired fact regression · 五项逐条回归

Run the same checker on both versions with the same ordered, private log list.
Each text line names one raw log. A round-state manifest.json selects specific
rounds instead (file path at column 3, start in milliseconds at column 6).
Use new directories outside the repository. The first invocation inventories
existing discrepancies. Supply that capture as the fourth argument to compare
after changing the engine. Both commands produce report.json.

两个版本使用同一份检查代码和同一份私有日志清单。文本清单每行一个文件，
也可用对局状态 manifest.json 选择指定回合（第 3 列文件路径，第 6 列开局毫秒）。
输出目录必须是仓库外的新目录。第一次建立基线并列出现存冲突，修改引擎后
将基线目录作为第四个参数重跑，两次都输出 report.json。

```sh
T=packages/eval/scripts/roundState
bash "$T/fact_check.sh" "$LOG_LIST" "$ROUND_COUNT" "$PRIVATE/before"
bash "$T/fact_check.sh" "$LOG_LIST" "$ROUND_COUNT" "$PRIVATE/after" "$PRIVATE/before"
python3 "$T/fact_mutations.py" "$PRIVATE/after" "$ROUND_COUNT"
```

The comparison refuses changed rounds, raw hashes, missing witnesses and new
contradictions, including a changed wrong answer and a reading that becomes
unknown. Existing conflicts stay visible. Missing evidence does not count as
a match. The mutation command alters captured readings only. It checks the
comparator and leaves both the raw files and captures untouched.

比较时回合、原文哈希或原有依据发生变化，读数丢失、原先有值变为未知、
新增冲突或一个错误变成另一个错误都会使检查失败。已有冲突单列，未知不计
一致。注入测试只在内存里改动读数以验证比较器，不修改原始文件和基线。

| Module 模块 | Scope and evidence 核验范围与依据 |
|---|---|
| Cooldown 冷却 | Availability 1 ms before an observed allied rescue or a tracked success with a matching press time. The two scopes can overlap. 队友救援成功和模型记录的按键分别核验前 1 毫秒状态，两组可能重叠。 |
| Defense / control 防御与控制 | Check live presence at APPLIED and absence at REMOVED for unambiguous source, target and spell pairs. Exclude refreshed intervals and ambiguous reopens. 核验同来源、目标、技能的明确起止边界，排除刷新及同毫秒重开歧义。不覆盖区间内每一刻或吸收量。 |
| Health 血量 | Compare whole-second sample identity, time, max and percentage. Live uses the logged maximum. Review may use later corroboration within the round. 按整秒核对来源行、时间、血量上限及百分比。实时使用原始上限，复盘可用本回合后续证据。 |
| Damage 伤害 | Incoming player damage by raw row, source, list owner, destination, spell, time and effective amount. Check swing twins once. 逐行核对玩家承伤的来源、列表归属、目标、技能、时间和有效值，近战双行去重。 |

Keys use zero-based log lines except health (unit and milliseconds since
start). The check shares the parser, classifications and normalization rules
with analysis. Common upstream mistakes can escape it. Captures and reports
contain private identifiers and stay local.

除血量按单位和开局后毫秒定位外，键中的行号从 0 开始。共享的解析器、技能
分类和数值校正若本身有错，检查可能漏报。产物含私有标识，保存在本地。

### Investigate gaps · 追查未知项

Run from the repository root with a text manifest (one log path per line),
matching fact captures and a new output directory. Run all four shards.
Use the same manifest and witness rules on both versions. Count ambiguous
events separately. A missing damage source stays empty even when a prior
action is found.

在仓库根目录运行。清单每行一个日志路径，使用对应的事实快照和新的输出目录。
四个分片都要跑，新旧版本使用相同清单和取证规则。边界不清的事件单列。
即使找到前序动作，也不回填缺失的伤害来源。

```sh
scripts=packages/eval/scripts/roundState
mkdir -p "$out"
for shard in 0 1 2 3; do
  node_modules/.bin/tsx "$scripts/factGaps.ts" "$manifest" "$captures" "$out/gaps" "$shard"
  node_modules/.bin/tsx "$scripts/effectCoverageAudit.ts" "$manifest" "$out/effects" "$shard"
done
node_modules/.bin/tsx "$scripts/healthAudit.ts" "$captures" "$manifest" "$out/health.json"
```

The effect audit's `havocBolts` records the existing target of an observed
Chaos Bolt completion and its separate result at the caster's Havoc target.
Only unambiguous observed damage or miss rows become evidence. The audit
skips competing projectiles, reflection returns, and ambiguous mark lives.

效果审计的 `havocBolts` 保留已见混乱之箭施放的原目标，同时记录该施法者
浩劫目标的独立结果。只有明确的实际伤害或未命中行才能进入回执。有竞争
弹道、反射回返或标记生命周期歧义的情况留待核实。

A paired tail tests the millisecond before an explicit removal in review.
Live reads do not use that future removal to extend the effect. Positive
stack counts prove presence at the recorded instant only.

配对尾部检查取复盘中明确移除前一毫秒。实时读数不会依据未来的移除延长效果。
正数层数只证明记录当刻效果存在。

A positive absorption with an identified owner, recipient and spell can
confirm a single instant. Check for a later removal on the same millisecond.
A removal and reapplication together cannot prove the preceding millisecond.
At a death boundary, a matching absorption on the last live millisecond
can still confirm that point.

同一来源、受益人和技能的正数吸收可证实当时有该效果，需排除同毫秒
后续移除。同毫秒移除又重开不能证明前一毫秒仍生效。死亡发生前一毫秒
若有对应吸收，仍可单独验证该点。

Count `deathObservations` separately from numeric health. A death record with
no later evidence of life can explain a missing value without supplying a
percentage. The live view can display a short estimate up to three seconds
after a stable pair of samples with no intervening activity affecting health,
or a dated reading up to ten seconds old. Both leave current health unknown
and stay out of risk scoring and coach drafts.

`deathObservations` 记录没有后续存活证据的死亡，单列统计，未知百分比
中仍包含这些点。实时视图遇到断样，若连续两次有效采样的上限一致且其后
未见相关变化，可展示三秒内的估计，否则可显示十秒内带时间的历史实测。
两者均保留当前血量未知，不参与风险评分或教练草稿。

### Cooldown return checks · 冷却回转核对

Run `node_modules/.bin/tsx "$scripts/replayReturns.ts" "$manifest" "$out/returns" "$shard"`
for shards 0 through 3 on each version. For large multi-round logs set
`NODE_OPTIONS=--max-old-space-size=9216`. Compare the same prior-spend
anchors on both versions. Successful recasts test the live read 1 ms before
the press. Check refusals separately after excluding recent successes in
the global cooldown window. Retain cast starts and interrupts for review.
A modeled cooldown return alone cannot establish that a cast was possible.

每个版本各跑 0 到 3 四个分片。大文件可按上面的设置增加 Node 堆空间。
按相同的前次消耗逐条配对，成功再按时检查按下前 1 毫秒的实时读数。
排除公共冷却窗口内刚有成功施法的情况后，单独核查服务器拒绝记录。
保留近期读条和打断作为复核线索。冷却回转本身不能证明当时一定能施放。

### Evidence limits · 证据边界

For old health captures that already used retrospective maximum HP,
pass `--legacy-caps` to `healthAudit.ts`. Keep these counts separate
from the live check. For Rage, replay first credits the minimum after
possible discounts. An exact drop in the next sample can confirm the
rest only on the same resource pool with no intervening press. The
additional credit starts at the confirming sample.

旧血量快照若已使用事后校正上限，可给 `healthAudit.ts` 加
`--legacy-caps`，与实时结果分开统计。怒气先按可能折扣后的最小值计算。
下一条同资源池样本若恰好扣除全额，且中间没有另一按键，才能从该样本时刻
算入剩余返还。不能倒推此前已经回转。

## Check one version against its logs · 单版本事实检查

Run these checks separately from the paired regression check. Use private
outputs. Feed the first command an acceptance capture with an archive path and
owner on the first two lines of each `sN/context/I-R-O.txt`, followed by the
actual rendered context. Include the menu there or in the corresponding
`sN/findings` file to check candidate claims. For large captures, run one shard
at a time by appending its name (e.g. `s0`). Publish a shard only on success.
Verify the view identities and per-rule counts against the input manifest.
A missing menu gives no candidate coverage.

以下命令与双版本对比独立运行。产物保留在私有目录。第一条命令读取
`sN/context/I-R-O.txt`，前两行依次为原日志路径、记录者名，随后为实际输出。
候选可以放在同一文件或同名的 `sN/findings` 文件。大库可在命令末尾加
`s0` 等分片名，成功退出后再合并结果，并核对视角清单和各项覆盖计数。
没有候选输入时不能声称做了候选检查。

```sh
tool=packages/eval/scripts/roundState
node --import tsx "$tool/claimAudit.ts" "$CAPTURE" > "$RUN/claims.jsonl"
node --import tsx "$tool/coachingChecks.ts" "$VIEWS" "$RUN/cards" "$VIEW_COUNT"
```

The second command reads one JSON file per view with `candidates` and
`rows` from the unredacted `createReader` result, before digesting. Use a
stable unique filename per view. The hashed paired captures alone cannot
reconstruct these fields. A review flag needs an event or UI check.
`inventory` separates nominal haste-scaled cooldowns. Unmapped buttons,
uncertain shield attribution and first-second presses require inspection.

第二条命令输入为 `createReader` 生成摘要前的结果，每视角一个独立命名的
JSON，含 `candidates` 与 `rows`。仅有哈希摘要无法还原两项字段。
预警须回查事件或界面。急速影响下显示的基础冷却计入 `inventory`。
按钮无法唯一匹配、护盾归属不清、开场第一秒的按键需要单独复核。

## Offline audit, regression and decision evidence · 离线审计、回归与决策证据

Run from the worktree root. Use a private output directory per corpus. Inputs
are a manifest of completed logs or a directory of .txt and .txt.gz archives
(one level). Use live mode to check a product change. Frozen mode verifies
previously rendered outputs against freshly parsed logs. It cannot measure
the effect of a new renderer. Neither mode sends a model request.

在工作树根目录运行。每套语料单独使用私有输出目录。输入为已结束的日志清单，
或只含日志的目录（读取本层 .txt 和 .txt.gz）。验证产品改动时用默认模式重建
桌面输出。冻结模式把旧渲染结果与重读的日志核对，无法反映新渲染代码的效果。
两种模式都在本机运行，不调用模型。

```sh
R=packages/eval/scripts/roundState
node --import tsx "$R/auditSystem.mjs" run "$MANIFEST" "$OUT" --jobs 3
node --import tsx "$R/auditSystem.mjs" watch "$LOG_DIR" "$WATCH_OUT" --interval 60
node --max-old-space-size=11500 --import tsx "$R/auditSystem.mjs" run "$MANIFEST" "$FROZEN_OUT" --snapshots "$SNAPSHOTS" --expect 2199
```

- **Audit.** The foreground watcher reopens the worktree for each cycle.
  Use `--cycles 2` for a finite check. Cache keys cover archive bytes, file path,
  snapshots, runtime, source and data files. A changed archive is reprocessed in
  full. Use immutable archive names, one writer per output directory and one
  copy of each view. Duplicate archive bytes or duplicate owner/start identities
  fail the run. An incomplete batch cannot advance `latest.json`. Without
  `--baseline previous.json` the last complete result in this directory is the
  comparison point. The report distinguishes first scan, new, changed,
  persistent, absent and lost coverage. A missing alert alone cannot prove a fix.
- **Evidence.** Each claim cites records and its scope. A combination inherits
  the weakest input. Conflicts and missing inputs stay unknown. Live readings
  exclude later observations. A recast bounds readiness only on the assumption
  of independent presses. A fixed-time alert without a unique matching
  interval or with ambiguous timing remains unresolved.
- **Discovery.** Compare repeated casts within specialization, spell, capacity
  and available build. Compare exposure in a common six-second prefix. A gap
  of at least that length between consecutive log events makes the overlapping
  interval ambiguous. This conservative filter does not certify shorter gaps.
  Split by character GUID. Replication, within-character checks, cross-spell
  patterns and build differences are leads. Missing headers may mix builds.
- **Alternatives.** Start with actual crises and deaths. Check modeled inputs
  on a 500 ms grid plus observed boundaries. Keep actual presses, conditional
  slots, movement hypotheses, blocked samples and unknowns separate. Movement
  attribution describes the recorded path. A local control removal only tests
  which buttons that control obstructs. No outcome or player fault is inferred.

- **审计。** 前台监看每轮重新加载工作树，可用 `--cycles 2` 限定次数。
  文件、内容、快照、运行时、源码或数据变化会让相关缓存失效。归档变动时整份重跑。
  同一目录只用一个写入进程。重复的文件内容或相同开局时间和记录者的视角会报错。
  未完成的批次不会替换 `latest.json`。默认与上次成功结果比较，也可指定
  `--baseline previous.json`。报告区分首轮、新增、变化、持续、未再命中与失去覆盖。
- **证据。** 直接观察、推导、上下界、假设和未知分别存储。合并时保留最弱依据。
  实时查询不读未来，证据冲突时保持未知。两次独立按键才能约束回转上界。
  固定冷却报警缺少唯一匹配的实按间隔，或时间证据不充分时，只标成待核。
- **机制。** 在相同专精、技能、充能上限和已知版本内比较重复施法。统一比较起始
  六秒内的事件。相邻日志事件空白至少六秒时，跨越空白的间隔归为不明确。
  较短缺口仍有可能影响统计。按角色标识隔离训练与验证，角色内对照、跨技能和
  版本差异都只用于寻找线索。无版本头的样本可能混合不同版本。
- **替代动作。** 从真实危机和死亡回溯，按半秒网格及已知状态边界评估。区分实按、
  条件成立、移动假设、各采样点受阻与未知。位移只拆解已发生的距离变化。
  移除控制只检查原先受限的技能。没有推断存活结果或玩家责任。

Each successful run writes `runs/<id>/index.html`, `REPORT.md`,
`summary.json`, `mechanisms.json` and `intake.json`. Keep the adjacent cache
for per-view details. The first report includes all eligible findings in the
intake. Subsequent reports include new or changed ones. Unresolved entries
stay in the audit. Treat these files as private player data.

每次成功发布的 `runs/<id>/` 包含可筛选的本地页面、统计、完整差异、机制线索和
待确认队列。保留同级目录树里的缓存供页面查看每局详情。首轮登记可复核报警，
之后只登记新增或变化项，证据不足仍在审计中展示。所有产物含对局信息，请私有保存。

### Real regression library · 真实回归库

```sh
node --import tsx "$R/regressionLibrary.ts" build "$HISTORICAL_AUDIT" "$SNAPSHOTS" "$LIBRARY" "$OLD_SNAPSHOTS"
node --import tsx "$R/regressionLibrary.ts" run "$LIBRARY"
node --import tsx "$R/regressionLibrary.ts" update "$LIBRARY" "$RUN_DIR/intake.json"
node --import tsx "$R/regressionLibrary.ts" run "$LIBRARY" --only history-040
node --import tsx "$R/regressionLibrary.ts" report "$LIBRARY"
```

Initialize a new library once from the historical ledger, links, saved
contexts and paired card witnesses. An update preserves existing evidence.
Promote a pending entry in a separate update only after validating its
positive control and detector (`RegressionDraft.confirm.automation`).
A raw replay checks the same subject and assertion in old and current
contexts. Card replay requires matching manifests and the original witness.
Use `--current DIR` for another matching snapshot set and `--strict` to
fail on a present case. Missing controls or unverifiable registered checks
fail even without strict mode. A selective run reports just its selection.

从历史台账、证据链接、保存的上下文和两套卡片见证初始化一次。更新时按来源键去重，
保留已有证据。待确认项需要复核正例和检测条件后，另一次更新才能注册自动检查。
原始重放核对同一对象与同一断言，卡片复核要求相同视角集合和原见证。
可用 `--current DIR` 替换当前快照。原正例丢失或无法验证会返回失败，
`--strict` 还会对仍命中的用例返回失败。选择性运行只报告所选条目。

## Alternative action coverage · 替代动作的冷却覆盖

Compare two completed audits of exactly the same archives. Preserve the first
summary and its cache before running the second. The comparison checks each
view identity, source digest, window, actor, target, button and option kind.
A newly recognized press may introduce a new option. An omitted option is
counted separately. An earlier representative sample can change when another
constraint becomes decisive. Inspect the two timestamps in the examples.

在同一批归档上完成两次审计，保留基线摘要和缓存。比较时按视角、原始归档摘要、
窗口、操作人、目标、技能和动作类型配对。新增或消失的选项单列。某个条件变化后，
整窗的代表采样点可能改变，例证同时给出前后两个时间。

```sh
python3 packages/eval/scripts/roundState/compare_action_cooldowns.py "$BEFORE/latest.json" "$AFTER/latest.json" "$AFTER/actions.json"
python3 packages/eval/scripts/roundState/test_compare_action_cooldowns.py
```

`cooldownUnknown` counts unknown options whose representative sample has a
required unknown cooldown. `oldUnknownNow` splits their new outcomes, excluding
unpaired options. An option can lose a cooldown gap and remain unknown because
other required evidence is missing. Inspect `stillMissingAtRepresentative`
to identify changes driven by another restriction.

`cooldownUnknown` 只统计结果未知、且代表时点缺必要冷却信息的选项。
`oldUnknownNow` 展示其中可配对且已退出该集合的去向。冷却有答案后，
射程等条件仍可能未知。若其他限制已足以改变最终分类，冷却可能依然未知，
需同时检查 `stillMissingAtRepresentative`。

The additional replay reader is opt-in for alternatives. Production keeps its
original menu. It shares charge, reduction and reset rules. A matched spend can
exclude an extra button while its fixed timer runs. Haste, companion rows
and spec-specific refunds require separate evidence. For first use, the
elapsed-time model requires affirmative loadout or equipment evidence and a
full recharge period of history since the start or most recent recording gap
of at least six seconds. It assumes no unlogged spends or additional lockout.
No recorded timer, an unresolved variable return, and an unobserved opening
stock remain separate. No action status is a coaching judgment.

只有替代动作检查主动启用额外冷却读取，桌面菜单保持原样。充能、减冷却和重置
共用回放逻辑。额外技能有匹配消耗、固定计时尚未结束时，可以判断受限。
急速、伴生施法和专精特有的返还需要独立证据。
按完整周期推断首次使用时，要求天赋或装备证据，且自开局或最近一次至少六秒的日志空白后，
已走完一个回转周期。它假定没有未记录的消耗和其他共享锁定。
未记录计时、动态回转未定与开局库存不明分开记录。动作结果不决定教练判罚。

### Variable cooldowns and controls · 动态冷却与反查

The offline action reader clips event histories before the sample, checks
a matching spend and reads the existing recharge ledger. This remains a
replay with round metadata. A returned charge supports the cooldown
condition only. A shortened clock credits observed reductions and faster
rates. A separate empirical estimate is limited to listed spec, spell and
stock combinations with a margin for early returns. Neither clock proves
the button was unavailable. Keep their codes and evidence when reviewing
blocked actions. Swiftmend and Tree of Life do not use these negative
estimates. An Evoker vetoes the extra estimate for affected movement spells.

离线备选动作读取器按取样时刻截断事件，匹配消耗后查询现有充能账本。
仍使用整轮元数据。充能恢复只支持冷却这一项。缩短的时钟计入已观察的减免和加速。
额外经验估算仅用于列出的专精、技能和充能数，且为提前恢复保留余量。
两种估算都不能证明技能不可用，复核受阻选项时应保留原因码和证据。
迅捷治愈和生命之树跳过这两类否定估算。有唤魔师时，受赠送影响的移动技能
跳过额外经验估算。

Two paid charges can fall inside the same 1,050 ms tick filter. Only the
cooldown reader reconciles the two successes. It requires separate matching
effect rows, a continuous history and a ledger that could fund every spend
at the accelerated rate. It can only estimate a restriction. It cannot
establish readiness, change the GCD clock or count an extra actual action.

两次消耗充能可能落在同一个 1050 毫秒去重窗口内。仅冷却读取器单独核对这两次成功，
要求各有匹配的生效记录、历史连续，且加速后的充能账本足以支付每一次消耗。
该证据只用于估计冷却限制，不能证明技能可用，不改变公共冷却计时或实际动作数。

For ally casts, both successes must name the same player and both effects
must reach that player. Require a positive mana cost on both presses for
Serenity, Pain Suppression, Time Dilation and Ice Barrier. Ignore pairs
less than 750 ms apart for Serenity and Ice Barrier as ambiguous.

队友技能的两次成功必须指向同一名玩家，且两次效果均需落在该玩家身上。
静、痛苦压制、时间膨胀与寒冰护体的两次按键都要有正法力消耗。
静和寒冰护体的两次成功若相距不足 750 毫秒，保留不确定性。

For Divine Steed, pair a single allied Time Spiral with the Paladin's
grant, free press and removal. Start with both charges after the removal
and its timing margin. Only estimate a restriction if later paid casts
exhaust this stock and the ally's shortened timer is also still running.
An ambiguous press during the grant cannot justify a negative estimate.

圣骑士的神圣马驹需核对队友的时间螺旋、本人获得增益、免费按键与移除行。
从移除并留足时间容差后按两次满充能重算。只有后续付费按键耗尽库存，
且队友按缩短计时仍未恢复时，才估算受阻。增益期间消耗归属不清时保留未知。

For Devastation and Preservation Hover, require a self-grant immediately
before the Time Spiral success in the same millisecond, one paired free
press and its removal. Restart with two charges at the first of the last
two paid casts. Each needs its own adjacent self-buff receipt. Require
both shortened clocks to remain unavailable and simultaneously allow
Bronze, Flow State and full Temporal Burst from the first paid cast onward.
Both Flow State rank curves (54422 and 64799) grant 5% then 10%. The
upper bound credits 10% without attributing a purchase to the player. Exclude
Time Skip, nearby resets and potential allied Steed acceleration. An
ambiguous spend during the grant cannot support a denial. This estimate
assumes continuous logging and cannot establish readiness.

湮灭和恩护的悬空只接受本人时间螺旋。增益须在施放成功的前一行且同毫秒，
并有一次配对的免费按键和移除记录。从最后两次付费按键的第一次按满两层重算，
每次都需紧邻的本人增益回执。两个缩短后的计时都未结束时，再假设全程同时
享受青铜祝福、心流和满层时光爆发的加速。心流等级曲线 54422、64799 均为
一级 5%、二级 10%。计算上界一律按 10%，不推断玩家实际购买等级。排除时光跳跃、邻近重置和可能的
队友神圣马驹加速。免费期间消耗归属不清时保留未知。此估算依赖连续记录，
只能判断受阻，不能证明可用。

When replay has no matching timer for Power Word: Shield, require a Void
Shield success and its self-buff removal in that order in the same
millisecond, followed by a separate, still active grant. Reject conflicting
shield applications on any recipient. This only rules out the base button.
It leaves the shared timer and replacement availability unresolved.

戒律牧的普通盾未匹配到回放计时器时，要求虚空之盾成功后在同一毫秒移除自身增益，
随后单独获得新的增益且仍生效。任意目标上出现冲突的施盾记录都会阻止推断。
据此只能排除普通盾，共享冷却和替换技能是否可用仍待核实。

For Discipline, group both shields for recovery. Exclude Radiance within
150 ms of Evangelism from paid spends. Price two charges sequentially
using a 14 s optimistic recharge and 500 ms boundary tolerance. A faster
actual sequence invalidates this estimate. A positive stock reading counts
ambiguous rows as paid. To reproduce the historical calibration, provide a
disjoint log manifest and the evaluated latest.json files. The maximum is
a retrospective ledger diagnostic, not a live error guarantee.

戒律牧两种盾共享冷却。福音前后 150 毫秒内的耀不作为确定消耗。
双充能按每次 14 秒顺序恢复，另留半秒边界。若之前发生过更快的连放，
则放弃该估算。判断还有库存时，将歧义记录也算作消耗。复算历史校准时，
传入互不重叠的日志清单和验证集索引。最大误差来自回看，不能保证实时误差上限。

```sh
R=packages/eval/scripts/roundState
node --import tsx "$R/calibrateActionTimers.mjs" "$TRAIN_LIST" "$FULL/latest.json" "$EXTRA/latest.json"
```

After selection, pressChecks queries the same reader 1 ms before successful
presses of candidate spells. The comparison reports all denials, including
form re-entry and same-millisecond grants. Missing controls are a separate
count. These checks detect false exclusions only at witnessed casts. They
cannot verify unused opportunities or prove that modeled readiness is correct.

选项生成后，pressChecks 在候选技能成功施放前 1 毫秒反查同一读取器。
比较报告保留所有冲突，包括形态重进和同毫秒先获得强化的记录，缺少反查的视角另计。
此项只能发现成功施放附近的错误排除，不能验证未使用的机会或证明可用判断正确。

### Opening evidence and zero recovery · 开局与独立冷却

The shorter opening path requires an arena start, the actor's simultaneous
combatant record and uninterrupted history. It applies only to an equipped
Medallion or a defensive already in the opening kit. Shared charge spends,
ambiguous auras and relevant lockouts can veto it. An opening reset is a
conditional assumption. It does not prove that the log captured every spend.

The offline generator reads the build pinned by the conditional cooldown
table. It requires unique unconditional DB2 rows, zero personal and category
recovery, positive global cooldown (GCD) fields and no charge pool. The reader
also checks the actual prior button or opening loadout and excludes modeled
modifiers. This evidence only covers the independent timer. Optional unknown
costs or GCDs can still occur on a conditional option. A matched companion
can supply GCD evidence without becoming an extra press.

The local 650 ms estimate for immediate execution requires extra evidence
for Discipline Purify and Destruction Wither. The recorder's nominally paid
instant must have one matching dispel or positive direct hit on the same
player in the next 0–5 ms, in raw line order. A DoT application alone cannot
distinguish a spread. Both lines are cited. This does not establish a queue
state, a rejection reason or readiness at expiry.

戒律牧的纯净术和毁灭术的枯萎使用本地 650 毫秒即时执行限制估计时，
除原有条件外，还需记录者本人带标称费用的瞬发成功后 0–5 毫秒内，
按原行顺序唯一匹配同目标玩家的驱散或正值直接伤害。只见持续伤害光环
无法排除扩散。保留成功与回执行号，不能推断按键队列、拒绝原因或到期就绪。

开局短于一个回转周期时，必须见到竞技场开始行、角色同毫秒的参赛记录以及
连续历史。只对已装备的徽章和开局已知的防御技能使用这个假设。共享充能消耗、
光环疑点或相关锁定都可能阻止推断。开局重置无法保证日志没有漏记按键。

离线生成器按条件冷却表记录的构建版本读取两张 DB2 表。仅接受各有唯一无条件
记录、个人与类别恢复均为零、有公共冷却字段且没有充能池的技能。读取时另查
此前同技能按键或开局配置，排除模型已知的修正项。独立冷却有依据后，备选项
仍可能缺少非必需的资源和公共冷却信息。伴生记录可以提供公共冷却证据，
但不会增加按键数。

```sh
R=packages/eval/scripts/roundState
python3 packages/analysis/scripts/datagen/actionWindows/refresh.py "$ACTION_INPUTS"
python3 -B "$R/diagnose_transitions.py" "$BEFORE/latest.json" "$AFTER/latest.json" "$AFTER/transitions.json"
```

The transition report separates new options, changed press witnesses and
lost GCD restrictions. Nearby rows are leads for raw verification only.
转移报告区分新选项、按键见证变化和公共冷却限制消失。相邻行只作原始日志复核线索。

## Rechecking leads and historical cases · 复核线索与历史案例

```sh
R=packages/eval/scripts/roundState
node --import tsx "$R/mechanismReviewCli.ts" "$OUT" "$OUT/interval-review.json"
node --import tsx "$R/regressionLibrary.ts" build "$HISTORICAL_AUDIT" "$SNAPSHOTS" "$NEW_LIBRARY" "$OLD_SNAPSHOTS" "$HISTORICAL_EXTENSION_JSON"
```

The review reads the completed audit cache and checks view identities,
checksums, total interval count and both held-out arms against the original
discovery. For each replicated lead it pairs exposures within character,
recorded build and static cooldown, checks activity and co-occurring features,
and returns training and held-out witnesses with absolute round starts.
Match these starts to the original log. Incomplete rounds can break ordinal
matching. Verify the actual cast sequence and game data before assigning a
cause. Unknown builds cannot establish changes between patches.

复核读已完成的审计缓存，验证视角标识、校验和、区间总数及保留组双方的计数。
每条复现线索按角色、已记录版本和静态冷却做配对，再检查活动量与共现特征。
结果含训练和保留样例的开场绝对时间。原始日志里可能夹有不完整回合，应按绝对
开场时间核对技能顺序并查游戏数据。没有版本头的样本不能证明跨版本变化。

The optional historical extension points the library to further reviewed
witnesses and event checks. Keep it with the private fixtures. Scoped replay
uses Python 3 and the corresponding hash-pinned historical selectors. Run
only on a trusted local audit directory. A missing original hit, a current
output without the assertion, a missing witness key, insufficient evidence
and a current assertion that explicitly passes are distinct outcomes.
An archive-only case has no registered detector.

可选的历史扩展文件补充已核对的专项见证和事件规则，与私有样本一起保存。
定点回放依赖 Python 3 和对应的固定哈希历史选择器，只读取可信本地审计目录。
旧正例丢失、当前不再输出同一断言、原报警键未再命中、证据不足、当前同一断言明确
通过分别统计。仅存档项还没有注册检测器。

### Check nearby refusals · 核对相邻施法失败

```sh
R=packages/eval/scripts/roundState
node --import tsx "$R/mechanismReviewRefusals.ts" "$AFTER" "$AFTER/refusals.json" 500
```

Choose a new output path. This post-run check re-reads the pinned logs and
counts conditional spell options with a refusal by the same actor for the
same spell within the decision window. The example searches 500 ms either
side of first conditional evidence. Negative offsets precede that sample.
Later events never inform the live decision. A rejection at another instant
does not establish its target or that the cause persisted.

输出路径须未占用。复盘后重读已校验的日志，筛出同一窗口中同一角色、同一
技能有失败记录的有条件选项。示例查看首个满足条件时点前后各 500 毫秒，
负值表示此前。后续事件不会参与当时的判定。相邻失败不证明目标相同，
也不能证明限制在采样时仍然存在。

Historical event recipes can bind raw actors, spell IDs, relative times,
line order and absorb recipients. A missing or ambiguous witness fails the
binding. A case passes only when the corresponding current assertion can
be checked positively.
历史用例可绑定原始角色、技能、相对时刻、行序和吸收受益人。见证缺失或
不唯一时不能完成绑定。只有对照到当前同一断言的明确正面证据才计通过。

### Offline action checks · 离线动作核验

Run the two audits with the same archive manifest and snapshot policy. Keep
both caches available. The gate reads the paired view files and stops on
changed product digests, reconciliation findings, missing actions or windows,
changed press witnesses, unsupported conditional actions, or internally
inconsistent chains, exchanges, shifts or control totals. The separate refusal
check verifies archive and view checksums against the completed run.

两次审计需使用同一归档清单和快照策略，并同时保留缓存。下列检查逐视角配对，
发现产品摘要或对账结果改变、动作或窗口丢失、按键见证变化、条件缺证、
连招、替换、时移或反查计数不一致时退出并报错。拒绝记录检查另行核对
原始归档及视角文件的校验和。

```sh
R=packages/eval/scripts/roundState
python3 -B "$R/test_action_gate.py"
python3 -B "$R/action_gate.py" "$BEFORE/latest.json" "$AFTER/latest.json" "$AFTER/gate.json"
node --import tsx "$R/mechanismReviewRefusals.ts" "$AFTER" "$AFTER/refusals.json" 500
```

- Count a missing prerequisite only on an unknown option at its representative
  sample. Compare the union of target, reach, range and sight per option. A
  split into smaller checks can otherwise look like a gain. Review both
  entries and exits. A newly uncertain GCD can expose other missing inputs.
- Timed casts use prior completed bars, rating, known speed modifiers and
  witnessed instant effects. The finish estimate assumes uninterrupted casting.
  The GCD reader uses the per-button catalogue and the visible prefix. Recent
  presses leave the queue unresolved. Run the generator only with the matching
  default-difficulty SpellCooldowns export and catalogue.
- A chain removes matched controls, checks the remaining controls and reuses
  the other inputs at the same instant. Delay buckets only test time left.
  Replacements exchange an observed targeted instant for another instant at
  the same slot. Neither computes the resulting health. Timing shifts reuse
  the retrospective mitigation model and report damage deltas on retained
  events. Inspect readiness and exclusions separately.
- The sidecar `gate.leads.jsonl` keeps late completions, apparent exclusions
  and not-ready events with both timers clear for investigation. A failed
  spell lacks a reliable recipient. A 500 ms neighbor is a lead only. A
  successful gate does not certify coaching accuracy or authorize changes to
  player-facing judgments.

- 只统计未知动作在代表时点缺失的必要条件。目标资格、覆盖、射程和视线按动作
  取并集，避免拆分字段造成虚假改善。既看消除也看新增。公共冷却从受限变为
  不确定时，原有的其他缺证也会显露出来。
- 读条参考历史已完成施法、急速、已建模的速度变化及瞬发触发，假定不中断。
  公共冷却按技能目录及当时已见历史检查，近期按键不能证明队列状态。
  仅使用与技能目录版本匹配的默认难度 SpellCooldowns 导出文件重新生成计时表。
- 解控路径只移除匹配的控制，复查剩余控制并沿用同一时点的其他条件。
  延迟档只检验剩余时间。技能替换只在实按位置换一个同目标瞬发，两者均不推演血量。
  防御时移复用事后减伤模型，仅计算保留伤害事件的差值，另看就绪条件和排除项。
- `gate.leads.jsonl` 保留读条晚于预测、成功前被判受限、双计时均可用仍被拒的线索。
  失败事件缺少可靠目标，附近 500 毫秒命中也需复查。检查通过不保证教练判断
  正确，不能自动改变失误定性。

## Foundation checks · 基础验证

Use a completed `auditSystem.mjs` run with its cache as `AUDIT`. Set `N` to the expected number of recorder views and `OUT` to a fresh private directory. Run from the repository root. For the main sample and the comparison sample use the same code and separate output directories. Preserve hashes and revisions, especially when an old report provides only the archive and view list.

`AUDIT` 指向含缓存的完整审计目录，`N` 是预期记录者视角数，`OUT` 是新的私有输出目录。命令从仓库根运行。各组使用同一版代码，分别保存结果。旧报告可以只用于确定归档和视角，记录本次实际执行的版本与指纹。

```sh
R=packages/eval/scripts/roundState
mkdir -p "$OUT"
git rev-parse HEAD >"$OUT/revision"
node --import tsx "$R/foundationReplay.mjs" "$AUDIT" "$OUT/edges" 0 1 boundaries
node --import tsx "$R/foundationReplay.mjs" "$AUDIT" "$OUT/edges" merge "$N" boundaries
node --import tsx "$R/rawWitnesses.mjs" "$AUDIT" "$OUT/raw"
python3 -B "$R/recorder_pairs.py" --group "$OUT/raw" "$N" --out "$OUT/pairs.json"
node --import tsx "$R/mechanismReviewRefusals.ts" "$AUDIT" "$OUT/refusals.json" 500
python3 -B "$R/foundation_inventory.py" "$AUDIT" "$N" "$OUT/refusals.json" "$OUT/inventory.json"
python3 -B "$R/action_mutations.py" "$AUDIT" "$N" >"$OUT/mutations.json"
python3 -B -m unittest discover -s "$R" -p 'test_*.py'
```

- For parallel replay replace `0 1` with each shard index and the same shard count. Merge only after every worker succeeds. The merge writes the report before returning failure for differences. Omitting `boundaries` from both calls runs the smaller probe in its own directory. Both keep the roster, talents and end fixed. They clip parsed time series and selected streams. The larger probe also clips raw rows for the history clock, asks cooldown questions, and samples before, at and after selected events. It does not simulate the parser receiving a live file.
- Raw witnesses independently decode player success prefixes in already segmented rounds. Missing source lines, reassignment and duplicate keys are separate failures. Non-player and out-of-roster rows are counted separately. The recorder comparison requires two distinct recorders with the same six players and nearby stated start times. Give multiple `--group DIRECTORY COUNT` arguments to check across sets. Each pair is a lead. Offset estimation and matching never use the selected target. Absent or ambiguous targets provide no confirmation. A successful run with zero pairs gives no evidence about agreement.
- For a new cohort add one `--exclude PREVIOUS/latest.json` per prior run to the inventory command. File hashes and start-plus-recorder identities must be disjoint. This does not exclude every other perspective of the same game. Inspect the between-group recorder pairs too. Gap categories overlap. A nearby refusal has no reliable target. Mutations test one conditional action per eligible window in memory. These probes do not grade a player's choice or an AI response.

- 并行回放时将 `0 1` 换成各分片序号和统一的分片数。所有分片成功后再合并。发现差异会先写报告，再以失败状态退出。两条命令同时省略 `boundaries` 可在另一目录跑常规抽查。两种模式保留阵容、天赋和回合终点，截断解析后的时序数据和部分事件流。扩展模式还截断时钟读取的原始行，检查独立冷却，并在选定事件前后各 1 毫秒和事件当刻取样。这里未模拟解析器实时接收文件。
- 原始行检查从已切分回合的施法成功行反查玩家施法列表，区分遗漏、归属不符和重复。非玩家、阵容外来源单列。跨记录者比较要求六人阵容相同、记录者不同、日志声明的开场时间相近。可重复传入 `--group 目录 数量` 核对多组。配对仅作线索，计算时钟偏移和配对时均不使用目标。缺目标或无法唯一配对时不能判为一致。零配对只说明没有比较机会。
- 新样本盘点为每个已用组追加 `--exclude PREVIOUS/latest.json`，排除重复归档和同开场同记录者。另查跨组配对，避免同一场的不同记录者流入两组。缺证原因有重叠。邻近拒绝事件无法可靠绑定目标。错误注入在内存里对每个有条件动作窗口抽一项，检验程序能否发现破坏。以上均不评判玩家决策或 AI 答案。

### Unknown targets / 未知项阶段目标

The paired action gate reports `unknownTargets` before and after. The first
outstanding ceiling starts at 5,000 per family and falls by 1,000 when every
family meets it, adding a 500 checkpoint before zero. An unknown with no required gap prevents advancement.
Keep the original main corpus separate from additional samples. Counts may
overlap. A numeric pass alone cannot establish correctness.

动作配对报告的 `unknownTargets` 同时列出前后结果。每类上限从 5,000 开始，
全部达到后下调 1,000，在零之前另检查 500。无法归类的未知阻止进阶。主库和新增样本分开，
同一个动作可能涉及多项缺证。数量达标仍需核验证据。

### Frozen test inheritance · 冻结旧测试验收

Use two disposable worktrees. In the candidate tree restore the baseline test files
and fixtures, excluding tests introduced since the baseline. Check the resulting
test tree against the baseline before running Vitest in each tree. Keep JSON
reporter output for each project in a separate directory. List every expected
test file once in the manifest with repository-relative paths. Run the current
test suite separately on the unmodified candidate.

用两个临时工作树。候选工作树还原基线测试及夹具，排除之后新增的测试。核对两边的测试文件一致后，分别跑 Vitest，各项目的 JSON 报告分目录保存。清单按仓库相对路径逐行列出所有应跑测试文件，不得重复。原候选版本另跑当前完整测试集。

```sh
python3 packages/eval/scripts/roundState/inheritance_gate.py frozen-tests.txt changes.json \
  --base "$BASE_ROOT" baseline/*.json --trial "$TRIAL_ROOT" candidate/*.json
```

The gate pairs file, full test name and occurrence in declaration order. It rejects
missing files, extra files, changed case inventories and incomplete reports. A
failure or status change returns nonzero even when previously documented. Review
the changed assertions against the original cases before retiring a reader.
Replaying the same tests cannot establish that all old bugs had tests.

按文件、测试全名及同名用例出现次序配对。缺文件、多文件、用例集合变化或报告不完整都会报错。失败和状态变化即使已有解释也返回非零。退役旧读取路径前要结合原案例检查差异。重跑旧测试无法证明历史问题都有用例覆盖。

### Frame evidence and regression selection · 帧证据与回归选择

Use `replay.at(seconds, mode).facts(playerId)` for health and pressed-shield
evidence. The query keeps the frame's absolute millisecond, recorder, round
start and subject. Store the archive digest alongside persistent comparisons.
A health event can carry a zero-based line or a null line on legacy input.
A death never supplies a numeric percentage. The review-only shield list
comes from one lifecycle query per subject and frame. It retains each matching
caster. Live mode, a missing reader and absent evidence are three different
unknowns. The raw health witness checks the live 1,500 ms limit independently
of the production reader. Both sides still depend on parsing the same log.

通过 `replay.at(seconds, mode).facts(playerId)` 读取血量和主动护盾证据。
帧内保留绝对毫秒、记录者、回合起点和查询对象。持久化对照另带归档哈希。
血量行号从零开始，旧数据可缺行号。死亡事件不能换算成百分比。复盘的
护盾覆盖按角色和时点查询一次，保留同时生效的各施法者。实时不可见、
未加载读取器和没有覆盖依据分别解释。血量对账独立验证实时 1,500 毫秒
时限，两侧仍依赖同一份日志解析。

The same facts expose active controls, school locks and diminishing returns
through `control`, plus `cast`, `cooldowns` and `cooldown(spellId)`.
A modeled lock deadline can lie in the future. Live control and cast rows
withhold later observed endpoints. A missing timer does not establish readiness.
For sparse press checks, `replay.cooldownAt(playerId, spellId, absoluteMs, mode)`
uses the same timer reader. The frame inspector keeps `position.past` in both
modes. Rescue checks use `position.pair()` to compare raw and selected points.
Only review may interpolate. Rescue eligibility and range or sight conflicts
remain in `buildRescueState(...).inspect`. A sample alone cannot prove reach.

同一帧的 `control` 提供控制、法术系锁定与递减证据。`cast` 表示施法，
`cooldowns` 和 `cooldown(spellId)` 提供冷却读数。锁定的模型截止时间可以
晚于查询时刻，实时控制与施法不会借用后来观测的结束行。缺少计时不能
证明技能就绪。单次按键核对用 `replay.cooldownAt`，时间参数为绝对毫秒。
检查器始终展示 `position.past`。救援用 `position.pair()` 比较原始和
选定的坐标，只有复盘允许插值。射程、视线冲突及救援资格仍由
`buildRescueState(...).inspect` 判断，不能仅凭坐标认定能救。

Start in the eval workspace. 从 `packages/eval` 目录开始运行。

```sh
cd ../..
npm run state:impact -- HEAD
npm run state:impact -- HEAD --run
```

Replace HEAD with a pinned comparison commit to include committed changes.
The plan also includes staged, unstaged and untracked paths. The second
command runs the selected Vitest suites. The file contracts in
`scripts/state-contracts.mjs` describe selected dependencies only.
Unmapped paths or an empty diff select all registered suites. Always run
presubmit separately. Both CI and local `verify:state` discover the
standard-library Python tests. Set PYTHON to override the Python 3 executable.

把 HEAD 换成固定基线提交可包含已提交的改动。计划同时读取暂存、未暂存
和未跟踪的路径。第二条命令执行选中的 Vitest 套件。
`scripts/state-contracts.mjs` 仅登记部分依赖。遇到未映射的路径或空差异，
执行全部已登记套件。完整的 presubmit 仍需单独运行。CI 与本地
`verify:state` 自动发现 Python 标准库测试，可设置 PYTHON 指定 Python 3。

Changes to the selector or mechanism inventory select every registered suite.
The downstream contracts connect per-instant checks, candidates, prompt generation,
answer filtering and the report. A change to the candidate producer therefore
exercises the UI and audit path as well as its direct tests. A selected suite
is a test plan, not evidence that the tests ran or a verdict about a match.

修改选择器或机制登记时会选中所有已登记套件。依赖关系覆盖时点判定、
候选、提示词、回答过滤和报告。修改候选生产者时，同时检查审计和展示路径。
选中清单只描述计划，需另行记录执行结果和真实对局的差异。

### Preventing recurrence · 防止同类问题复发

Start with one confirmed event and identify its mechanism. Check the source tables
behind `mechanismRulesFor` in `packages/analysis/src/utils/mechanismRegistry.ts`.
An edge records a possible relationship. The reader still checks the actor,
target, loadout, ordering and available prefix. A shared charge category alone
does not prove a spend. Keep deliberate differences between live evidence and
retrospective review. Add positive, negative and boundary tests before removing a reader.

从已确认的事件定位机制，先查 `mechanismRegistry.ts` 中 `mechanismRulesFor` 引用的原表。
登记关系只代表存在这种可能，读取器仍需核对施者、目标、配置、行序和当时已可见的证据。
例如同充能池不能直接证明已扣费。实时判断与复盘有意不同的语义要保留。
删除旧读取路径前应补齐正例、反例和边界测试。

Start in the eval workspace. 从 `packages/eval` 目录开始运行。

```sh
cd ../..
npm run verify:state
node --import tsx scripts/state-inventory.mjs --print
```

The first command also runs in CI and presubmit. The inventory freezes the
registered relationships independently of the generated tests. The second
command prints the candidate TSV. Compare its diff with the reviewed source
changes before replacing `scripts/state-inventory.tsv`. A matching inventory
does not validate all numerical modifiers. Exercise the reader too.

第一条命令已接入 CI 和 presubmit。关系清单独立于自动生成的测试，避免删除规则时连带删除测试。
第二条打印候选 TSV。先核对原表变更和差异，再更新 `scripts/state-inventory.tsv`。
清单一致不能验证所有数值修正，仍需运行读取器的行为测试。

The AST check scans the desktop renderer, candidate analysis and context builders.
It flags selected raw event reads, timer arithmetic, spell ID branches and local
copies of named producers. Existing accesses are pinned by file, symbol, statement
and multiplicity in `scripts/state-boundaries.json`. Prefer the shared reader.
Remove the corresponding signature when deleting an old read. Changes to a
legitimate raw event display need an explicit, narrow inventory diff.
Aliases and semantically equivalent code can evade syntax checks.

静态检查扫描桌面渲染层、候选分析和上下文生成器，识别部分原始事件读取、冷却运算、技能编号分支
和同名生产函数。既有访问在 `scripts/state-boundaries.json` 按文件、符号、语句和次数锁定。
优先调用统一读取器。删除旧读法时同步删除签名。确需展示原始事件时只调整对应的清单项。
别名和等价改写仍可能绕过语法检查。

Run the following from the repository root against two completed audit directories.
Keep the original cache paths and logs. Use a new private output directory.
Use `--exact` for a pure refactor. Omit it for an intended sampling change.
The default rejects every lost conditional action, even if overall coverage improves.
For a joint refactor, record each checkout's full commit SHA and worker source
hash at launch. Pass `--pins "$BEFORE_SHA:$BEFORE_HASH" "$AFTER_SHA:$AFTER_HASH"`
to require exact comparisons and verify every archive cache key against a live
rebuild. This does not authenticate the checkout or replace a clean-tree check.

联合重构时，启动前记录两个干净工作树的完整提交和各自的运行源码指纹。
使用 `--pins "$BEFORE_SHA:$BEFORE_HASH" "$AFTER_SHA:$AFTER_HASH"` 强制精确比较，
逐归档验证从原始日志重建的缓存标识。此检查不负责认证来源或检测工作树是否干净。

The command checks the product digests, inventories, injected mutations and
[traceable evidence](mechanismReviewTrace.md). Only a completed `summary.json`
with `passed: true` and zero exit status passes this check. An increased number
of modeled options alone cannot demonstrate better coaching.

在仓库根目录对两个完整审计目录运行以下命令，保留原缓存路径和日志。输出使用新的私有目录。
纯重构使用 `--exact`，有意改变取样时省略。即使整体覆盖率改善，任何已有条件可行项丢失仍会失败。
命令核对产品摘要、候选清单、注入的错误及[可追溯的证据](mechanismReviewTrace.md)。
只有退出码为零且完整的 `summary.json` 标明 `passed: true` 才算通过本项检查。
模型认为可行的选项增加，不能单独证明教练建议改善。

```sh
R=packages/eval/scripts/roundState
python3 "$R/state_acceptance.py" "$BEFORE" "$AFTER" "$PRIVATE_OUTPUT" --expect "$VIEWS" --jobs 2 --exact
```

### Historical regressions / 历史回归

Run at the repository root with the historical Git objects available.
Keep inputs and outputs private. The first command inspects changes to guarded
readers. The second scores existing paired Vitest reports. It does not apply
patches. Use a plan mapping each tested ticket to its commit, source paths,
linked test cases and metadata. The reports directory holds clean base-*.json
shards and one T*.json with its matching .patch per ticket. List added test
paths one per line. Use --supplement only for disjoint tests on the same patches.

在有完整历史的仓库根目录执行，输入和输出均保存在私有目录。第一步检查受保护的读取点变化。
第二步对已完成的 Vitest 反向实验计分，不会应用补丁。实验计划按工单列出提交、源码路径、
关联测试和元数据。报告目录包含干净基线 base-*.json 和每单的 T*.json 及同名 .patch。
新增测试路径每行一条。仅在相同补丁上补跑互不重复的测试时使用 --supplement。

```sh
R=packages/eval/scripts/roundState
node "$R/history_boundaries.mjs" "$IMPACTS" "$BOUNDARIES"
python3 "$R/history_prevention.py" "$IMPACTS" "$BOUNDARIES" "$PLAN" "$REPORTS" "$ADDED" "$CSV" --require-all
```

Report assertion failures, execution errors, changed test inventories and
untested tickets separately. A changed reader signature alone cannot establish a defect.

分别统计断言失败、运行异常、用例清单变化和未实验工单。仅凭读取语句签名变化无法认定缺陷。

To generate the plan and reports, run this before scoring. Use trusted revisions
and an unused private output directory. Omit --run for a plan without test execution.
Set PLAN, REPORTS and ADDED to candidates.json, matrix and added.list under that directory.
The base determines which test files are new. The target supplies the isolated source tree.

如需生成实验计划和报告，计分前执行下列命令。使用可信提交和全新的私有目录。
去掉 --run 则只生成计划。将 PLAN、REPORTS 和 ADDED 分别设为输出目录内的
candidates.json、matrix 和 added.list。基线用于确定新增测试文件，目标提交提供隔离源码。

```sh
python3 "$R/history_reverse.py" "$IMPACTS" "$EVIDENCE" "$PRIVATE_RUN" --base "$BASE_SHA" --target "$TARGET_SHA" --run
```

#### Break-control applicability / 解控是否适用

A break option means removing a recorded control to expose a follow-up.
It does not evaluate all uses of a multi-purpose ability. A restricted
`no-control-to-remove` sample needs a continuous log since round start,
recent actor evidence, no live control and no ambiguous or unclosed raw
control application. The removal millisecond stays uncertain. Sample the
first millisecond after each opening and refresh to catch short controls.
Keep actual presses and count affected options separately in `noRemovalSlots`.
This tests applicability to the modeled control ledger, not client input rejection.

解控候选只检查能否移除记录中的控制，为后续动作创造条件。多用途技能的其他用途不在此项内。
标记“没有可移除的控制”要求开场至今日志连续、角色有近期观测、当前无控制、原始控制记录
没有歧义或未关闭项。移除同毫秒保留不确定性。施加和刷新后一毫秒单独复查，防止漏掉短控制。
保留实际施放记录，另按动作统计出现这类时点的次数。不能由此推断客户端拒绝按键。

For a tracked ally defensive, a reset timer alone cannot establish a
follow-up. Attach the independent active talent and opening roster evidence
only for the same button and ally side, with the spend, companion, aura and
healing checks through the query time. A caster's Rallying Cry aura (97463)
or Divine Hymn heal (64844) can precede its success row. Either trace on
any recipient withholds the corresponding opening proof. Preserve the timer verdict. Control,
target, timing and other mandatory gates still apply at that same instant.

队友防御技能即使有开场冷却记录，也要独立核对主动天赋、开场名单和同队身份，
并排查截至该时点的施放、关联触发、光环和治疗记录，才可补充解控后续动作的证据。
集结呐喊的光环（97463）和神圣赞美诗的治疗（64844）可能先于成功行出现。
只要看到了施法者给任意受益者的对应记录，就暂缓确认该技能的开场证据。
冷却结论保持原样，控制、目标、时序等必要条件仍须在同一时点通过。

After a full timer has elapsed, keep the elapsed verdict. Reuse opening
evidence only with uninterrupted history from the gate and a roster row
for this specific ally. A channel start and an initial pulse do not
establish later ticks or a completed channel.

技能冷却计满后，保留原有计时结论。要沿用开场证据，还要确认从开场到当前的
记录连续，并引用这名受益者的同队名单行。引导起手和首跳不能证明后续跳数或完整引导。

For Spellwarden (410320), verify the selected PvP slot on the caster's
opening roster row before estimating initial availability of the ally
Anti-Magic Shell (410358). Both shell variants must have the same known
single-charge timer. Require readable opening auras for every player.
An empty list must be explicit in the raw slot following equipment.
An earlier or same-time cast or aura for either shell on any recipient
withholds the estimate if the source is this caster or is unidentified.
Later recharges and the active talent check for a follow-up require
separate evidence.

估算队友反魔法护罩（410358）的开场可用性前，须从本人开场记录确认已选
PvP 天赋 410320。两种护罩均须有相同的单充能冷却，且所有玩家的开场光环
列表均须可读。空列表须在装备后的原始字段明确记为 `[]`。在查询时或之前，
任一种护罩的施放或光环只要来自本人或来源不明，无论给了谁，都不作此推断。
后续充能和解控后手的独立天赋条件仍需另外核实。

Smoke Screen (430709) can trigger the Survival of the Fittest aura
without spending the button. Check the opening talent and initial
auras, a single complete three-second self effect within the 100 ms
row allowance, and the matching Exhilaration success and self-heal.
Wait more than 500 ms after removal. A direct press, refresh or
ambiguous source withholds the Smoke Screen estimate. If another unit
also receives the aura, require a matching pet copy with a simultaneous
pet heal identifying the owner and an expiry within 1 ms of the hunter's.

猎人的烟幕天赋（430709）可触发优胜劣汰光环而不消耗主动技能。
须核对开场天赋与初始光环、本人意气风发的成功和自疗，以及唯一一段完整的
自身光环。持续时间须在三秒前后 100 毫秒内，移除后超过 500 毫秒才可判断。
若已有主动施放、光环刷新或来源存疑，就不作烟幕触发推断。
若另有受益者，须有同毫秒的宠物治疗记录证明宠物与主人身份，并且宠物光环
和本人光环的移除时间相差不超过 1 毫秒。

When a lethal sample is the only restriction on an otherwise eligible
observation probe, retain the existing observation times strictly before
the hit. A separate unresolved sample keeps its usual window. Each probe
rechecks all conditions from its own prefix, including life. The hit
itself supplies no new probe time and grants no action.

若某采样点原本符合观测补查条件，唯一阻断来自致命伤，则保留伤害前已有的
观测补查时点。其他独立未决样本仍按原窗口复查。每次只用当时已知的记录重算
存活等全部条件。致命伤本身不增加采样点，也不证明动作可行。

For an unresolved break with a recorded removable control, revisit
the actor and the potential recipient after new observations. Both
the break and the exposed instant action must satisfy the existing
checks at the same new time. The resulting chain says nothing about
actual input latency or a successful rescue. The first qualifying check
depends on sample density. A spell event may carry the position sample.

解控候选已有可移除的控制，但后续动作仍缺证时，在施法者或潜在受益者有新观测后复查。
解控和后续瞬发动作必须同时通过原有检查。不能由此断言实际输入时延或救援结果。
首次通过的复查时点受观测密度影响。位置样本也可能来自技能事件。

During friendly Time Stop (378441), withhold support for an ordinary
action by the frozen player, including the removal millisecond. Match
early removal to its source and recheck all conditions one millisecond
later. For both actors and recipients, allow the usual natural expiry
jitter when a removal is missing. Recheck the actor after that limit.
Keep other control evidence. A position alone cannot establish a movement
opportunity during stasis. Medallion use has been observed inside
the freeze. Removing another control cannot establish that stasis ended.
Reactivating Time Stop to cancel it does not establish another freeze.

友方时间停止（378441）期间，暂不确认受影响角色能执行普通动作。提前移除需核对来源，
移除同毫秒仍不确定，下一毫秒重查全部条件。施法者与受益者均按已有自然到期误差处理缺失的
移除记录，超过时限后一毫秒复查施法者。并存的其他控制证据仍需保留。停滞期间单凭位置
不能确认有移动机会。停滞期间有真实解控饰品按键，但移除其他控制不能证明停滞已结束。再次按下时间停止
以提前结束效果，也不能据此确认又施加了一次停滞。

#### Life prerequisites / 动作存活条件

A zero alone leaves life unknown. A strictly earlier damage row can block a
slot if its victim's own latest sample has zero HP and positive maximum HP,
with positive overkill or an immediately preceding PARTY_KILL at the same
time from the same source to that victim. The first such slot retains the
hit and optional kill line even if the representative changes. The check
uses no later death or round boundary. With no fresh percentage,
the last valid positive own reading from the existing estimate or history
reader may support life only if it is still the latest sample, has a source
line, and there is no logging gap, incoming damage, death, unconsciousness
or resurrection since that sample. This assumes recorded incoming damage.
Never propagate a past percentage, position or resource balance. The release
gate still reports any formerly conditional slots lost to this correction.

单独零血保留未知。仅当严格早于采样的伤害行记录受击者本人最新血量为零、上限为正，
且该行有正过量伤害，或紧邻前一行有同毫秒同施受的 PARTY_KILL 时，才可据此判受阻。
即使代表点改变，首次受阻的伤害行和配对击杀行仍单独保留。不得借用之后的死亡行或回合结束时间。
当前血量不可用时，只在估计或历史读取器提供的最后一条本人正血量实测仍为最新、
有来源行，且之后没有日志断档、受伤、死亡、失去意识或复活时，才按伤害完整记录
的前提支持存活。不能沿用旧百分比、坐标或资源。因纠正零血量误读而失去的原可行项
仍由验收程序逐项报告。

#### Action evidence and exchange slots / 动作证据与替换时点

Compare the same window, actor, target, spell and purpose across runs.
An opening talent must be selected, active and attributable to the actor.
A shared shield grant needs matching source rows. Count paid Radiance casts
separately from triggered copies. A form timer can resume only after the
matching form ends. Verify restrictions against actual casts and keep
contradictions visible, including a grant between the probe and success.

比较前后版本时固定窗口、施法者、目标、技能和动作目的。开场天赋需确认本人选择了主动技能。
共享护盾要核对赠送来源，耀的实际消耗与触发副本分开记账，变身结束后才能恢复对应冷却判断。
逐次对照实按，保留所有冲突，包括探测与成功之间刚好出现新赠送的情况。

A root alone restricts movement. It cannot supply a cast barrier for an
instant follow-up. Keep an unresolved stun or ambiguous non-root record.
A known enemy-only immunity or ally-only external fails the proposed self
intervention. A zero-base periodic modifier, an unverified enemy anchor or
uncertain recipient immunity can leave the action unknown. Group trigger
channels with an extra initial period need room for log lag. Otherwise
budget a full nominal period. Neither route establishes delivery, channel
completion or the outcome of a rescue.

单纯定身限制移动，无法证明它妨碍了瞬发后续动作。保留未解决的昏迷和其他控制歧义。
敌方受控者获得的免疫和只能给队友的外部减伤不能当作施法者自保。零基础值周期效果、
缺少敌方选取证据和不确定的受益人免疫都可能使结论保持未知。带有起始跳标记的群体引导
需预留日志延迟，其他路径按一个完整标称周期预算。两者都不证明治疗送达、引导完成或救人成功。

A prior pair of direct presses can corroborate a personal haste estimate.
An actual targeted instant can instead witness a single exchange slot.
Both buttons need a matching global category and distinct evidence. Check
the prefix before the original press and give up its effect. Count exchanges
in witnessedExchanges, including swapWhileUnknown where insertion stays open.

同一角色此前连续的直接施法可用于核实急速估计。已发生的定向瞬发也能单独为一个替换提供证据。
两技能须有同一公共冷却类别及各自的依据。只读原施法前缀，替换时放弃原动作效果。
witnessedExchanges 记录替换次数，swapWhileUnknown 单列仍无法确认额外施法的候选。

The main count uses required gaps at the original representative instant.
For each unknown option, gapSets groups actual sampled instants with identical
missing inputs. everySlot counts families needed at every unresolved instant,
singleFamilySlot counts those that are the only missing family somewhere, and
minimumFamilies reports how many families must be supplied together at best.
A family can appear in several counts. Missing historical paths are reported
as legacy. These diagnostics never change the action verdict or credit a fix.

主统计仍按代表时点的必需缺口计数。gapSets 按同时缺失的输入汇总同一候选的未知时点。
everySlot 统计所有未知时点都缺的类别，singleFamilySlot 统计至少有一个时点只缺该类别的候选，
minimumFamilies 统计在最有利时点至少要同时补几类。各类别可重叠。旧记录缺少全时点信息时
单列 legacy。诊断统计不改变结论，不折算成修复量。

### Evidence between scans / 两次扫描之间的证据

The offline reader follows a continuing channel across compatible spells.
Only documented parallel casts receive an exception. A one millisecond
inversion of opening roster metadata and aura cleanup is tolerated only
when state changes remain ordered. A witnessed instant modifier schedules a
spell-specific recheck one millisecond later. A break chain needs the
unspent modifier, the actor and spell stamp, its log line and a zero-length
bar at the proposed time. It still has to pass all other gates.

离线查询在兼容施法后继续跟踪引导，只给有依据的并行施法放行。仅在状态变化仍有序时，
允许开场名单与光环清理相差一毫秒的倒序。瞬发增益出现后一毫秒复查受影响的技能。
解控后的瞬发还要核对增益未消耗、角色、技能、原始行及同刻完成的读条，其他条件照常检查。

After collecting both refusal reports with the same radius, compare the same
windows and actions. The command writes the review list and exits nonzero on
any added exact hit or matching reason before and after the proposed input.
It checks repeated rows in overlapping searches. An attempted cast may have
a different recipient. This comparison cannot estimate the false positive rate.

两轮用相同半径采集失败记录后，按相同窗口和动作对账。新出现的同刻失败、或前后两侧
都有同一失败原因时，命令写出复核清单并返回非零。重叠区内重复事件也须一致。
实际尝试的目标可能不同，不能把邻近失败占比当成误报率。

```sh
python3 -B "$R/refusal_delta.py" "$BEFORE" "$AFTER" "$OLD/refusals.json" "$OUT/refusals.json" "$OUT/delta.json" --expect "$N"
```

### Binding real activations / 实际按键归属

An empty selected target can establish a self activation for a healing
candidate only with a raw success and caster selection on every targeted
direct effect in the pinned build. The log target remains empty. This does
not prove a positive heal. For an area press with no direct selection of
this ally, areaReceipt requires an approved button and effect pair, a
matching caster and recipient, and a nonperiodic heal or new aura within
100 ms after the press, including the same millisecond, inside the window.
For a unit button, only a reviewed group effect with the same spell ID
can establish receipt by another ally. Radiance (194509) heals multiple
allies directly. Serenity (2050) on one ally can trigger a partial heal
(1250581) on another. The second ally remains a separate candidate for
the direct cast.

For Spirit Link Totem only, the offline receipt joins three ordered raw
lines. An actual untargeted 98008 success must summon a unique 53006
Creature via 98008. That exact GUID must newly apply 325174 to another
teammate within the same window and within 100 ms of the press. Each
recipient needs a separate application. This establishes buff delivery
only. It leaves selection empty and does not establish health redistribution
or damage reduction. Enemy defensive and crisis text still report the cast only.

Spell 392302 and the Soul of the Forest aura text (114108) identify
Rejuvenation and Regrowth as the shared spells. SpellEffect 1030404 gives
two additional allies. For a Restoration druid with that talent, require a
fresh Soul of the Forest grant within 200 ms of Swiftmend and its removal
at the unique Rejuvenation or Regrowth press, before the success line.
Both the selected ally and the additional recipient must receive a new
same-ID aura after that line within 100 ms. Regrowth must also directly
heal both. Preserve the single selected target and the original press.
Exclude competing casts, re-statements and effects outside the window.
The trace rebuilds team membership from the parsed roster on the side
of the player under pressure before checking the receipt and raw lines.

In a multi-target Germination batch, the retained 155777 success may
name another player or a pet. Its selection and timestamp stay intact.
The offline `areaReceipt.germination` proof links Swiftmend, the Soul grant
and removal, the other player's 155777 success and its same-target 774
companion. Require distinct new 155777 buff lines for the retained target
and recipient within 100 ms of the retained success and before the window
ends. The nominal mana field cannot establish selection, payment or a
second input. Only the recipient's 155777 delivery is credited, never 774.

Power Word: Shield (17) and Void Shield (1253593) spend the same cooldown
pool. Consuming the last replacement stack does not reset it. Even before
the first cast of the requested form, a verified spend of its counterpart
can restrict the action within the existing recovery bound. A ready pool
does not prove ownership or establish the current form.

真言术：盾（17）和虚空之盾（1253593）共用冷却充能池。消耗最后一层替换效果时，
切回普通盾不会重置充能。即使当前形态尚未施放过，另一形态已核实的扣次也可在
原有恢复下限内判定受阻。池已恢复不能证明拥有技能或当前形态可选。

For Wild Growth (48438) and Void Shield (1253593), offline review can also
bind a same-source refresh. The original success must be paid and have an
empty target. Require a prior application from the same caster on that ally
within its duration, a separate same-batch application on the caster's team,
and an unambiguous in-window refresh. Wild Growth requires the adjacent
start row. Void Shield requires the witnessed consumption of its carrier.
Keep the raw refresh event, the original empty selection and the original
success. Check the closed raw batch for competing casts, aura changes,
death and resurrection. The trace independently checks the recorded line
order, costs and events. Apply this receipt only after evaluating the
options and follow-up chains.

Ambiguous parents are excluded. The trace checks both raw lines. This
post-pass cannot grant a hypothetical cast. Historical conditional rows
that become observed stay in the strict review ledger.

治疗候选在日志中没有选中目标时，只在原始施法成功、且当前版本的直接效果凡有目标都
指向施法者时确认自用。日志目标保留为空，也不保证存在正治疗量。群体技能没有直接选中
该队友时，需在同一窗口内核对按钮与效果的对应关系、施法者及受益者，只收从按键同毫秒
到其后 100 毫秒内的直接治疗或新增光环。多个可能来源不予归属。追溯检查按键与效果
两行。单体选中技能必须有已核实的同技能群体效果，才能据此确认其他队友也收到该效果。
真言术：耀（194509）直接治疗多名队友。圣言术：静（2050）给另一名队友触发的
部分治疗（1250581）不能确认对他直接施放过静。
灵魂链接图腾只在离线回顾时核对三条有序原始行。窗口内已有的非指向 98008 成功后，
同一人须以该技能召唤唯一的 53006 图腾，再由该图腾的完整 GUID 在同窗且施放后
100 毫秒内给另一名队友新加 325174。每位队友须有自己的应用行。选中目标仍为空，
不据此认定均血或实际减伤，敌方防御和危机文案仍只写施放。

大德鲁伊的力量（392302）和丛林之魂（114108）说明均指向回春术和愈合，
SpellEffect 1030404 给出两名额外盟友。恢复德鲁伊选取该天赋时，
迅捷治愈后 200 毫秒内必须新获丛林之魂，
且移除行与唯一的回春术或愈合按键同毫秒，早于施法成功行。原选中目标和额外受益者
均须在成功行之后、100 毫秒内新获同编号光环，愈合还需两人的直接治疗行。保留唯一
选中目标和原按键。排除其他可能的施法来源、重新同步批次和窗口外的效果。
复核程序从解析后的阵容重建受压玩家所在队伍，再比对受益记录与原始行。

同批萌芽可能保留另一名玩家或宠物的 155777 成功行，原选中目标与时间不变。
离线回执 `areaReceipt.germination` 关联迅捷治愈、森林之魂获得与移除、
队友的 155777 成功及同目标 774 伴随行。要求原目标和队友各有独立的新萌芽光环行，
均在保留行后 100 毫秒内且早于窗尾。费用字段不能单独证明选中目标、付款或另一次输入。
只核实该队友收到萌芽，不增加回春观测。

野性成长（48438）和虚空之盾（1253593）允许在离线回顾时绑定同源刷新。要求原成功行
有实际扣费且选中目标为空，受益者先前的光环仍在有效期，施法者同队另有独立的同批新
应用，并能在窗口内唯一绑定该次刷新。野性成长还要求紧邻的起手行，虚空之盾还要求
已记录的替换载体消耗。保留原始刷新、空选中目标和成功记录。完整批次须排查其他
施放、光环变化、死亡和复活。复核直接核对原始行序、费用与事件。先完成候选与
后手链判定，再在回顾中追加回执。

该事后核对不能用于假设施法。原先满足条件、现在确认已按的条目仍保留在严格复核清单。

### GCD sensitivity / 公共冷却敏感性

For unknown candidates, gcdBudget compares sampled instants whose sole required
gap is the GCD. Take the latest native timer end among recent confirmed global
inputs at each instant. Keep the smallest difference between that end and the
proposed time. The lag-only band includes equality through 100 ms past the
native end. Unsupported timers, uncertain inputs and mixed categories stay
unpriced. A partial record has both priced and unpriced instants.

The controls use the same bands one millisecond before actual instant successes
and independent not-ready refusals. Counts are opportunities in these logs.
The refusal reason can also describe the button cooldown. These counts measure
neither queue length nor the probability of an available action. They never
change the verdict. Direct and area recipients under a banish or allegiance
change also need delivery evidence. A success alone can coexist with such
control. Recheck after its observed removal and after fresh geometry samples.

gcdBudget 只比较其余必需条件在同一时点都已满足、仅公共冷却未知的样本。每个时点先取
近期已确认公共冷却按钮中最晚的基础计时终点，再从这些时点中选取终点减查询时刻的
最小值。恰好到期至到期后 100 毫秒记作 lag-only。计时缺失、输入未确认和混合计时类别
不估算。有些候选仅部分时点可估算。

对实际瞬发成功和去重后的未就绪失败，查询前一毫秒并按相同区间计数。未就绪也可能来自
技能自身冷却。该统计不能衡量输入队列长度或可用概率，不改变动作判定。队友被放逐或改变
阵营时，定向与群体效果都需额外核实受益资格。此时仍可能记录施法成功，解除控制后和新空间
采样后会重新检查所有前提。

### Barrier Diffusion / 法师屏障返还

For Frost Ice Barrier and Arcane Prismatic Barrier, an observed end of the
mage’s own barrier can move the estimated recharge forward by 2.5 seconds.
Pair the self aura with the immediately following cast success within 1 ms.
A paired refresh closes the prior barrier before spending the next charge.
Wait until the 5 ms relisting interval has closed. Exclude stolen copies,
missing ends and Fire’s Blazing Barrier. This estimate cannot grant readiness.

冰法寒冰护体和奥法棱光护体明确结束时，可将回充估算提前 2.5 秒。本人施加行
须与紧邻的本人施放成功行配对，间隔 0–1 毫秒。成对刷新先结束旧屏障，再扣新一层。
等 5 毫秒重报区间结束后才计入。被偷取的副本、缺失的结束行和火法炽热屏障不参与。
估算不能直接判定技能可用。

### Holy Word recovery / 圣言术回充

Holy priests get a 6-second base reduction on Serenity (2050) from their own
successful Flash Heal or Benediction (2061 / 1262763). Prayer of Mending
(33076) contributes 4 seconds with talent 390994. Use the recorded rank of
196985 and fold duplicate cast rows across variants. Only use visible rows
after the opening second and wait until the 5 ms resync interval closes.
Exclude automatic casts, re-stated rows and Prayer of Mending while Epiphany
is active. The estimate omits the Apotheosis multiplier. It can invalidate
a cooldown restriction but cannot establish availability.

神牧本人快速治疗或其变体（2061 / 1262763）成功，圣言术：静（2050）基础减
6 秒。开场选有 390994 时，愈合祷言（33076）基础减 4 秒。按 196985 的实际
等级修正，变体重复行只算一次。只读开场一秒后的可见成功行，等 5 毫秒重报
区间结束再计入。跳过自动施放、重报和灵启期间的愈合祷言。估算暂不计算神圣
化身的额外倍率。与普通计时冲突时可撤销冷却限制，不能据此判定技能可用。

### Crash Lightning recovery / 毁灭闪电回充

The Enhancement four-piece set reduces Crash Lightning's estimated cooldown
by 1 second in PvP when a new self-applied Short Circuit (1299991) is followed
in the same millisecond by the same Shaman's Fire Nova hit (333977).
Use the opening equipment and wait for the relisting interval to close.
Count the pair once across targets and a matching Fire Nova success row.
An unmatched application, a refresh, or a repeated application while the
aura is still active adds no credit. This receipt gives a cooldown estimate.

增强萨开场穿满四件套时，本人新获短路（1299991），且同一毫秒随后有本人的火焰
新星实中（333977），可让毁灭闪电的 PvP 冷却估算提前 1 秒。等重报区间闭合再
计入，多目标爆炸和配对的火焰新星成功合计一次。孤立施加、刷新或光环仍在时的重复
施加不减时。这条回执只供冷却估算。

### Pyrocosm recovery / 火法陨星回充

A Fire Mage with Pyrocosm and Glorious Incandescence can reduce Fire Blast's
estimated cooldown by 0.5 seconds from one witnessed meteorite. The estimate
requires a unique Fireball hit followed about one second later by one direct
meteorite hit from the same mage on the same target. It waits for the short
arrival interval to close. Nearby Fire Blast use, multi-target and overlapping
landings, and any prior evidence of the mage's Phoenix phase keep the original
estimate. This receipt is a cooldown adjustment.

火法开场确认 Pyrocosm 和 Glorious Incandescence 后，只在本人的唯一火球实中约
一秒后观察到本人陨星独立命中同一目标，才将火焰冲击冷却估算提前 0.5 秒。等待
这一小段落地区间闭合，附近有火焰冲击、多目标或重叠落地，以及此前已见本人的
凤凰阶段，均沿用原估算。这项回执只调整冷却估算。

### Millisecond boundaries / 毫秒边界

The action reader keeps the rendered-second tolerance out of exact recharge
decisions. When the replay has no charge yet and only the displayed second
includes its modeled return, display-slack-only remains unknown. The scanner
also probes the actual timer boundary inside the open window. A lengthening
effect at control application can outlive its own buff. Between the ordinary
end and the adjusted upper bound, an unclosed control can withhold support
for affected spells. Neither rule proves a hard rejection or uses a later
failed attempt as an input.

离线动作判断按毫秒检查充能。只有显示秒数的容差覆盖预计回转时，仍记未知，并在窗口内的
预计回转点重新检查。延长控制的效果按控制落地时读取，即使增益提前结束，控制也可能仍在。
普通时长结束至修正上界之间，未闭合的控制会影响相关技能的可行性。两项都不据此判定必然
拒绝，也不拿后续按键失败反推此前状态。

## Tactical review · 战术复核

`node --import tsx packages/eval/scripts/roundState/tacticalReplay.ts captures.json` reads a private JSON array. Each row carries a unique `key`, `archive`, `startTime` (epoch ms), `ownerGuid`, `rawHash` (SHA-256 of JSON-serialized round raw streams), and the displayed `findings` with original event IDs. Keep the input and JSONL output private. Pin the code and capture together. A failed run can leave partial output. Check the exit status and reconcile all keys and ranks.

从仓库根目录执行上述命令。输入为私有 JSON 数组，每行提供唯一键、归档路径、开局绝对毫秒、本人 GUID、回合原始流 JSON 的 SHA-256 和带原始事件 ID 的展示建议。固定代码和样本版本，输入与 JSONL 输出均留在私有目录。运行失败可留下部分结果，需检查退出码并逐条对齐键和排名。

The English explanation checks cover selected target and movement restrictions, timing, already observed responses, cues visible at decision time, and effects versus activations. Each review lead includes the event ID, round-relative milliseconds and one-based **round-local** log lines. The input hash validates the streams, not the authorship of the answer. No model is called. No finding is suppressed. `unassessed` means no supported conflict was flagged. Missing anchors are separate from review leads. Count a finding once even when several checks fire. Manually verify leads before labeling errors.

检查对象为英文建议正文，覆盖部分目标及移动限制、操作时间、已有回应、决策时可见信号和技能生效与启动的区别。线索包含事件 ID、回合相对毫秒和从 1 起算的**回合内**日志行号。哈希只校验原始流，回答来源需另行确认。不会调用模型或隐藏建议。未评估表示没有触发已支持的冲突检查，缺失时间锚点另列。同一条建议即使多次触发也只计一次，需人工核实后才算错误。

`observations` preserves selected measured constraints even for unrecognized wording. Target restrictions describe what the aura blocks, not whether the caster owns the spell. Only `signals` requests review. Observations and signals can reference the same witness.

`observations` 保留部分不依赖措辞的实测限制。目标限制只说明光环会阻止哪些技能，不能据此判断施法者拥有这些技能。仅 `signals` 触发复核，两者可引用同一证据。

### Structured tactical replay / 结构化战术建议回放

Run `node --import tsx packages/eval/scripts/roundState/structuredReplay.ts pairs.json` from the repo root. Supply a private JSON array of unique perspectives with `key, archive, startTime, ownerGuid, rawHash, control, treatment`. Each arm contains `promptHash` (SHA-256 of the exact UTF-8 user prompt), `raw` (answer text) and optional `repair` (answer to the normal repair request). Use the same system prompt and model. Generate treatment with `withTacticalPlans(controlPrompt)`. Keep answers and per-pair JSONL private.

从仓库根目录运行上面的命令。输入为私有对局数组，每个视角只出现一次。两组固定同一模型和系统提示词，实验组额外要求先核对可行性，再为每条发现的主要建议附上行动者、目标、条件、触发事件和原句。哈希不符时停止。原文、修订和逐盘结果留在私有目录。

The normal audit sees prose only. Inspect `plans` alongside retained findings. A bound quote and a unique source/spell/second timestamp do not establish semantic agreement, spell ownership, adequate reaction time or tactical value. A cast probe samples the boundary at −1/0/+1 ms only. Missing, ambiguous and rewritten evidence must stay separate. This experiment leaves desktop output unchanged.

常规审核只读正文。按顺序对照保留的发现与 plans。原句匹配、同来源同技能同秒唯一时点都不能证明建议符合语义或战术合理。施法检查只读边界前一毫秒、当时或后一毫秒，无法据此确认角色拥有技能或有足够反应时间。缺失、歧义、改写分别记录。桌面端行为不变。

### Tactical timing review / 战术时机复核

Set `windowReview: true` on a pair to emit `treatment.windows.text` and its SHA-256. Send that text to the reviewer as a standalone prompt. Replay the same pair with `windowReview` set to `{promptHash, raw}` containing the captured review answer. The review addresses the original treatment array by zero-based index. Use the original raw hash and one-based round-local line together to identify an event. Keep all generated inputs and outputs private.

先在每组输入中设 windowReview 为 true，取实验组返回的复核提示和哈希。单独调用模型后，将复核字段换成含提示哈希与回答原文的对象再回放。建议索引从零开始，事件按本局原始数据哈希与局内行号定位，行号从一开始。仅复核已绑定的主要建议。

The menu includes nearby evidence within 12 seconds of the indicated second. This is a context budget, never a time limit on a play. The review measures control gaps for the log owner only. A missing deadline, unknown action ID or short gap cannot establish a missed play. Reviewer-selected references are hypotheses. Only a replacement predating its proposed trigger or a fully control-covered interval may yield an offline draft. The ordinary audit must still pass. Never reuse the old plan for edited prose.

事件菜单的前后 12 秒只控制上下文长度。只对日志本人检查控制空隙。没有截止点、技能不明、空隙过短都不能认定失误。模型选的行仍需核对语义。只有建议替换的动作早于触发点，或整个建议窗口都受控，才允许产生离线改写草稿。草稿仍需通过原有审核，改写后不沿用旧计划。不会自动修改桌面报告。

### Timing evidence before generation / 生成前的行动证据

Run `node --import tsx packages/eval/scripts/roundState/structuredReplay.ts pairs.json --prepare-timing` to rebuild each perspective from its archive and emit the experimental treatment text, SHA-256, and evidence. Supply the ordinary control and this new treatment answer, then set `preflight: true` on each pair for replay without the flag. The existing structured mode is unchanged when omitted. Never place private outputs in the repository.

生成前按上面的命令从归档重建提示。按原来的方式准备对照回答，实验组使用新提示词。去掉命令行开关，在每组输入中设 preflight 为 true 再回放。未设置时沿用旧流程。私有对局数据不入库。

Evidence uses cast-bar outcomes, recorded channels, exact interrupt receipts and the existing alternatives engine. It selects hostile casts starting within six seconds before a menu death on the recipient, plus linked avoidable controls. The preceding three seconds provide context only. A control gap is a generic interval, not proof of a free global. Owner action snapshots are tied to exact death and crisis events and recipients. Asterisks denote optional checks. A matched line, short gap or conditional option is a review lead only. No automatic player judgment or rewrite follows.

读条和引导分别使用现有判定。敌方时序覆盖菜单中死亡者死前六秒内开始的针对性施法，以及可绑定的控制。前三秒的近期动作只补充上下文。行动快照按本人的动作、目标和事件时刻关联，星号表示非必需检查。控制空隙不保证公共冷却已好。回答回放分别检查计划和正文引用，短窗口只供核验，不据此判错或自动改写。

### Sequence replay · 连续动作复核

Set `sequences: true` on a structured replay pair for both preparation
(`--prepare-timing`) and replay. This implies preflight. To recheck a frozen
timing answer without changing its prompt, use `preflight: true, auditSequences: true`.
Inspect `treatment.sequenceReview`. Nullifying Shroud is modeled for a single
overlapping control on a short reaction bar. Consumption is conditional.
Medallion pairs are local interventions, never permission at a later time.
Only a narrow English sentence pattern can produce an audited draft. Other
flagged plans need review. Silence does not verify prose. No desktop changes.

在结构化回放的准备和复跑阶段都设置 `sequences: true` 即可启用。核查旧版时序回答时用
`preflight: true, auditSequences: true` 保持原提示不变。结果见
`treatment.sequenceReview`。免控只检查短反应窗口中单段前置控制与 Nullifying Shroud 的时长，消耗是假设条件。解控接技能仅模拟同一时点。
只有特定英文句式会生成经原流程复核的草稿，其余标记需人工复核。没有标记不代表建议正确。桌面输出不变。

### Decision context · 战术建议的证据边界

Use `decisionContext: true` in both preparation and replay to include sequence
checks and up to twelve seconds of context ending at each eligible menu time.
Read `treatment.decisionReview`. Short gaps between selected control categories
do not prove a traversable path. Repeated starts do not predict future casts.
A teammate interrupt identifies a past action against a caster only. English
text flags select passages for review and never remove or rewrite findings.

准备和回放均设置 `decisionContext: true`，自动包含连续动作检查。以指定菜单事件的
时间为截止点，最多回看十二秒。查看 `treatment.decisionReview`。控制空隙无法证明
路径可达，重复起手无法预测下一次施法，队友打断记录只对应当时的施法者。
英文关键词仅用于挑选待复核的段落，不修改或删除建议。

### Cast start observations · 起手证据

Set `observations: true` during both preparation and replay. This includes
decision context. Inspect `treatment.observationReview`. A roster target on
the start row is not evidence of player perception. Confirmed teammate
interrupt kits are sampled in live mode one millisecond before a start.
A kick receipt can identify the eventual enemy retrospectively. Never assume
the enemy was known earlier, the spell was interruptible or the teammate
could act. Own reach may include area radius. Nominal interrupt range and
initial separation do not determine the final outcome.

准备与复跑均使用 `observations: true`，自动包含战术上下文。结果在
`treatment.observationReview`。只读取起手行上的名单目标，不凭后续命中推断玩家
当时知道目标。起手前一毫秒读取队友已确认打断技能的状态。事后才能确认谁打断了本人。
自身覆盖范围可能包含效果半径。敌方打断标称距离、起手间距和命中距离分开保留。
关键词只用于人工复核。

### Filtered comparison · 证据筛选与建议验收

Pass `acceptance: true` to both `--prepare-timing` and replay. In this mode
controlText and controlHash refer to the **full observation** prompt. The
treatment retains the same underlying decision context, sending only compact
interrupt evidence and restrictions. Both arms keep their original findings.
Inspect `acceptance.reports`, `findings` and `remaining` under each arm.
Only unambiguous start-distance placeholders qualify for a local correction.
The entire answer is audited again. Plan limits refer to the original plan
and sampled instant, never to edited text. An empty review queue is not a
certificate of correctness. Desktop behavior is unchanged.

准备与回放都指定 `acceptance: true`。此模式下对照组是完整观测提示，实验组保留相同的
战术上下文，只追加紧凑的打断证据和限制。两组都保留原始建议。各组的
`acceptance.reports` 记录原文风险和修改结果，`findings` 是重新审核后的草稿，
`remaining` 标记仍需人工查看的表述。仅在单事件和明确起手距离占位符可绑定时
局部修正。原计划的时点限制不传给改写结果。没有标记并不表示战术一定正确。桌面行为不变。

The original event menu remains intact, including `kickLandedFromYd` when
present and `outRangeable`. The shorter block repeats the landing value as
`impact`. Nearby start snapshots, teammate distances and sight stay in local
review data. Nominal range alone does not establish inability to act.

原菜单保留命中距离字段和射程判断。精简段的 `impact` 重述菜单中已有的
`kickLandedFromYd`。附近的起手快照、队友距离和视线只用于本地核验。
不能只凭标称距离判断队友无法行动。

When a control that blocked the candidate at the preceding millisecond
ends in the same millisecond as a different instant on the actor's global
cooldown, the earlier timer and later control state cannot establish one
usable instant. Match the removal by actor, source and spell, require a
confirmed direct press, and recheck inside the window one millisecond later.
This leaves the ordering unresolved. It does not attribute the release to
the press or reject an observed success.

若前一毫秒仍阻止候选的控制被移除，而施法者在移除当毫秒又用掉同一公共冷却，
先前的计时和解除后的控制状态不能拼出可用时点。按受控者、来源和技能核对移除行，
确认另一项瞬发按键后，在窗口内的下一毫秒重新判断。行间因果仍然未知，不能据此
认定按键造成解控，也不否认实战成功记录。

The simultaneous release counts as a GCD gap with no priced margin.
The next sample can price the new press once the full batch is visible.

解除当毫秒仍计入公共冷却缺口，但无法估算余量。下一次采样才有完整的当批记录，
可据此检查新按键的计时。

A late batch containing the end of Arena Preparation can restate an
earlier Blind. If the same target already shows that control and the
first Feint buff appears unusually short, test the charge ledger with
that first spend shifted back by the missing duration. Keep all later
spends. A disagreement with the original denial leaves the return unknown.
Neither the shifted spend nor a recovered charge becomes a fact.

含有竞技场准备移除的延迟批次可能重述致盲成功。若同一目标已先出现该控制，
且第一段佯攻增益异常短，则按缺失时长将首笔开销提前作对照，保留后续所有开销。
两种充能回放对原拒绝结论有分歧时，恢复时刻保持未知。不能据此确认提前的按键
时间或获得额外充能。

A movement row may arrive too late to time the original key. If the
recorded button is a known control break for the removed mechanic and
shares the global category, the simultaneous slot remains unresolved.
This check uses a named blocker with an opening line. It does not resolve
uncertain control effects or duration tails. A later sample's nominal
margin describes insertion after that recorded press only. It cannot price
the exchange or establish the order of events in the original millisecond.

位移成功行可能晚于按键。若该技能可解除刚消失的控制机制，并与候选共享公共冷却，
则同毫秒的插入时机仍然未知。这里只检查有施加行且明确阻断候选的控制，尚未覆盖
限制关系不明或仅有时长上界的情况。后续采样的标称余量仅描述在已记录按键之后插入
动作的情况，不能用于计算替换的余量或证明当毫秒的事件先后。

A cast bar can complete just before the caster gains Surge of Light
(114255) and logs another Flash Heal (2061) or Benediction (1262763)
success. When the usual duplicate filter folds the second row and the
log has no second start, preserve a possible global timer from the
second success. Require the same spell, the caster's own newly applied
aura between the successes, player recipients and ordered source lines.
A time-only read waits until after that batch. It never depends on a
later aura removal or heal. A logged second start already has its own
timer. Actual press counts and the shared duplicate filter are unchanged.

读条完成后，施法者可能先获得圣光涌动（114255），随即再次成功施放快速治疗（2061）
或祈福（1262763）。若第二条成功行被通用去重合并，且没有第二条开始行，公共冷却还
可能从第二次成功起算。两次须为同一技能，目标须为玩家，施法者本人在两次成功之间新获
该增益，原始行顺序可查。仅按时间查询时须等这一批日志结束，后续移除和治疗量不参与判断。
第二条开始行已有独立计时。实际按键数和通用去重逻辑不变。

The Surge check also covers a target row followed by a folded self row.
It requires a fresh application, since a refresh or a dose does not
establish the same transition in the checked pairs. The simultaneous
control release check requires an actual removal in the same millisecond.
It does not join adjacent batches or infer a school lockout ending from a
timer alone. Both unresolved histories route to the input queue diagnostic.

圣光涌动核对也包括先给队友、随后给自己的折叠记录。只接受新施加，现有样本不足以
将刷新或增层视作同一过程。同毫秒解控的判断要求同一毫秒有移除记录，不拼接相邻批次，
也不从计时器单独推断学派锁定解除。两类未决记录均归入输入队列待查。

For Hover, charge availability and the one-second button interval are
separate. Recheck a spare charge from replay or the variable ledger
against the short timer only with a matched personal application and
continuous history. Within the last half second of the interval retain
uncertainty. Skip this check for nearby personal resets, Time Spiral and recharge
rate auras. An earlier grant requires a matching removal from the same
source before the timing margin. Effects on the short interval, client
queue and actual acceptance remain unobserved.

悬空的充能和一秒的按键间隔分别核对。回放或动态台账给出剩余充能时，还要有本人
施加记录和连续历史才能使用短计时。最后半秒仍保留未知。遇到本人邻近的充能重置、时间螺旋
或加速充能的光环时，跳过这项检查。更早的光环需要在计时误差范围之前已有同来源、
同技能移除记录。加速是否影响短计时、客户端队列和是否实际接受按键仍不可见。

For Hover, verify the same player's opening roster and a readable,
nonempty aura list before using the short interval. A missing list and
an unreadable one can look identical. A sole opening Bronze (381748)
can be supplied by another player. SpellEffect 1012782 shortens recharge
by 15%. Even if this also applied to the one-second button interval, the
earliest expiry would be 850 ms. Keep the same 500 ms margin, so the
350–999 ms region remains unknown. Never grant an earlier ready time.
An additional opening modifier or a live grant prevents this check.

悬空的短间隔还需核对同一人的开场名单和非空光环记录。空列表也可能来自解析失败。
开场唯一相关光环为青铜龙军团的祝福（381748）时，允许由队友提供。SpellEffect
1012782 将充能耗时缩短 15%。即便这一比例也作用于一秒按键间隔，最早也是
850 毫秒。保留既有 500 毫秒误差余量，350–999 毫秒维持未知，不据此提前宣告可用。
若开场还有其他相关光环或局内记录有未排除的增益，则跳过短间隔判断。

The opening global timer uses rating alone. A specialization mask only
identifies a button whose timer scales with haste. It cannot authorize
a separate talent multiplier. A missing line number, an unconfirmed start
or a shorter native interval cannot establish a hasted 1500 ms timer.

开场公共冷却的急速估算只计急速等级。专精掩码仅说明相应按钮受急速影响，
不能据此单独增加天赋倍率。缺少行号、尚未确认的起手或原生间隔较短的按钮，
均不能用作 1500 毫秒公共冷却的加速证据。

For Devastation only, the Scales estimate needs a recorded rank of
Obsidian Bulwark, the same purchase in the opening roster, complete
history, two charges and a 90-second timer. Require a nonempty opening
aura list and no spend in the opening second. Confirm each spend with a
unique self-application. Ignore ally copies. A prior spend that the
full timer cannot explain, a resynchronization batch, a rate modifier or
an unpriced effect rules out this estimate. Replay the same charge
sequence with two seconds deducted from each recharge. Withhold the
restriction if that faster timer could return a charge within the
display allowance. The estimate depends on complete logging.

只对湮灭专精的黑曜鳞片核对这项估算。开场名单和天赋记录均需确认本人已选
黑曜壁垒，历史连续，充能两次，每次 90 秒。开场光环列表不能为空，首秒不得有消耗。
每次花费均需配对唯一的本人光环，
队友副本不计。若原计时无法解释先前按键、有重新同步的批次、变速或无法定价的
效果，则不作这项判断。用每次充能提前两秒的同一序列复查，若在显示误差以内
可能回转，不据此判定受阻。这项估算依赖完整日志。

Solar Grace (431404) adds 5% haste for Holy. Retribution's passive
137027 modifies its first effect by −3 percentage points via label 6331,
leaving 2%. The evaluation reads this from the opening loadout for both
cast work and global recovery. Require one matching entry at rank one
and a resolved loadout. Keep the rating and Rush of Light checks separate.
The extra global check needs a confirmed instant, the triggering spell's
own specialization mask, a native 1,500 ms timer, a failure stream and
no intervening not-ready response. Retain the inclusive row lag. The
estimate assumes complete logging and no slowing effects.

灼阳恩典（431404）给神圣骑士增加 5% 急速。惩戒专精被动 137027 通过标签
6331 将第一项效果降低 3 个百分点，实际为 2%。评估中的读条和公共冷却共用
开场天赋记录，要求天赋可解析且该节点唯一匹配、等级为一。保留单独的急速
等级和急促圣光检查。额外的公共冷却复查仅适用于已确认的瞬发，要求前招自身
匹配专精掩码，原始时长为 1,500 毫秒，原始尝试流存在且期间无未恢复拒绝。
保留日志行延迟余量，估算依赖日志完整且没有减速效果。

For a Retribution paladin, a visible self-application of Rush of Light
(407065) can support an additional check of a confirmed instant's global
timer. Use the same unrestricted 5% haste effect as the cast-time reader.
Require its own specialization mask and a native 1,500 ms global interval.
A refresh needs a logged grant with no gap reaching the base ten seconds.
The last grant or refresh must precede the first recent press by more
than 100 ms. A later refresh or a stack change rules out this estimate. Require more than
100 ms until estimated expiry at the query. Discard a re-statement, an
intervening removal or an earlier
not-ready failure since the trigger. Recheck the original rating and
native boundaries separately. This gives a conditional time estimate
under complete logging and no slowing effects. It cannot establish that
an input would queue.

惩戒骑士本人明确获得急促圣光（407065）后，可对已确认瞬发的公共冷却增加一次
检查。沿用施法时间读取的无学派限制 5% 急速，起始按钮须匹配本专精掩码和原生
1,500 毫秒公共冷却。刷新必须追溯到明确的新增行，相邻间隔均小于基础时长十秒。
最近一次施加或刷新须早于首个近期按键超过 100 毫秒，按键后再次刷新或层数变化则放弃估算。
查询到预估到期也要留出超过 100 毫秒。遇到重新同步、期间移除
或起始按键以后已见未恢复失败，放弃这项估算。仍分别复查急速等级与原生时间边界。
这项估算依赖日志连续且没有减速效果，不能据此确认输入可以排队。

For Touch of Karma (122470), a Windwalker can demonstrate a selectable
enemy just after a direct Tiger Palm (100780), Blackout Kick (100784), or
Rising Sun Kick (107428 → 185099) impact. If the hit arrives after the
press, require an available failure stream and match within 100 ms. Require a living source
sample on the press row, a living enemy sample on the hit row, and
consistent positions for both at impact. Reject competing casts or hits,
intervening cast starts or failures, immunity transitions and missing roster evidence. Check the normal range
and line of sight only for the millisecond immediately after the impact.
Schedule the check using the completed impact batch. A new sample or
immunity on the query millisecond can still veto support. The press
identifies its own target. The log cannot establish that the player
kept that target selected or that Karma landed.

踏风武僧的业报之触（122470）需要有可选敌人。猛虎掌（100780）、
幻灭踢（100784）或旭日东升踢（107428 → 185099）直接命中所选敌人时，
只在命中后的第一毫秒复查。延迟命中须能读取原始施法失败记录且在按键后 100 毫秒内，按键行与伤害行须
分别有本人和敌方的存活样本，命中时双方须有一致的坐标记录。存在竞争按键、
读条开始、施法失败、多次命中、免疫变动或名单证据不足时，不根据延迟命中补证。仍需核对射程和视线。
只根据已结束的命中批次安排检查。查询当毫秒的新采样或免疫仍能否决。
按键行只标识该次施法的目标。日志看不到中途的目标选择变化，也不能据此确认业报生效。

A verified direct enemy attack can also identify a nearby opponent for
Karma. Match the enemy press and the hit on the monk in one millisecond.
At the next millisecond require living positions, a clear path and the
last recorded facing toward that opponent. Movement, competing actions
or uncertain hostility can invalidate this evidence. It does not prove
that the monk selected the attacker.

敌方对武僧的直接攻击也能指明业报附近的敌人。敌方按键和命中须在同一毫秒，
下一毫秒须能核对双方存活位置、视线和武僧最后记录的朝向。位移、竞争动作
或敌对关系不明确时撤回这项证据。无法由此确认武僧实际选中了攻击者。

For Balance and Restoration Starsurge (78674 and 197626), check the
global recovery estimate only after a confirmed instant on another player
with a logged positive Astral Power or mana cost matching the specialization.
Require an earlier confirmed instant of the same paid variant immediately
followed by a confirmed global instant. A repeat of that variant must
also be paid. The generated table verifies single-enemy direct damage,
normal spell flags and the cost type. Use the slower of the earlier gap
and opening-rating interval, then the existing row-lag allowance.
Preserve the native checks and reject gaps in history or intervening
not-ready failures. Free casts provide no such timing evidence.

平衡专精的星涌术（78674）消耗星界能量，恢复专精的星涌术（197626）消耗法力。
仅当日志确认瞬发、对象为其他玩家并记录对应资源的正数消耗时，才额外估算公共冷却。
要求同一角色此前有相同编号的实付瞬发，紧接另一次已确认的公共冷却瞬发。
若后者为同编号星涌术，也必须有实付记录。生成表核对单敌直接伤害、普通法术标志和
资源类型。按已观测间隔与开场急速估算值中较长的一个计算，并保留原有日志行延迟余量。
保留原生复查时点，历史中断或期间出现未恢复失败则放弃该估算。免费施放不提供此证据。

A missing raw attempt stream disables earlier checks based on observed
intervals or Rush of Light. Those checks need to rule out an intervening
not-ready response. A confirmed empty list still allows them. The native
schedule and the independent rating calculation are unchanged.

原始尝试记录缺失时，无法排除期间的未恢复拒绝，停用依赖既往施法间隔或急促圣光的提前复查。
若确认读到空列表，仍可使用这两种证据。原生复查时点和独立的急速评分计算保持不变。

Holy Shock (20473) uses the same paid timing check for Holy Paladins.
One automatic Reclamation (415388) from the same player may occur between
the earlier press and the next confirmed global instant, in strict line
order and within 100 ms of Holy Shock. Keep the passive row as evidence.
The timing check establishes neither an actual refund nor a heal or damage.

神圣骑士的神圣震击（20473）沿用实付瞬发的计时复查。此前该按键与紧接的公共冷却瞬发之间，
允许出现一次同人的被动回收复用（415388），须在神圣震击后 100 毫秒内且原始行序严格递增。
保留被动行作为证据。该计时不推断实际返还资源、治疗或伤害。

For paid Starsurge and Holy Shock intervals, a visible success whose raw
line falls between the two presses invalidates the pair if its timestamp
sorts it outside that interval. A missing interruption stream also leaves
a possible Soothing Mist channel unresolved and prevents a cast start from
absorbing a later success. A possible second Surge of Light timer still
uses the timestamp of the repeat.

星涌术和神圣震击的实付间隔内，若原始行号居中的成功记录因时间戳倒序排到区间外，
放弃使用这对按键。缺少中断记录时，保留抚慰之雾引导的不确定性，也不将后续成功归给
先前读条。圣光涌动可能触发的第二段计时仍从重复成功行起算。

The Warrior class passive (137047, SpellEffect 188987) is linked through
SkillLineAbility 31155 and SkillRaceClassInfo 1084. For a Warrior, recheck
a single confirmed global instant only if its class mask matches, it has
one positive logged rage cost, and no attempt failed between the press
and the query. Require the raw attempt stream. Use the opening haste rating
plus the existing lag allowance and keep the native check. This is a
conditional estimate of global recovery only.

战士职业被动（137047，SpellEffect 188987）由 SkillLineAbility 31155 和
SkillRaceClassInfo 1084 关联。只有一个已确认的公共冷却瞬发、命中职业技能掩码、
日志仅有一项正数怒气消耗，且按键至查询前没有失败时，才按开场急速评分和既有
延迟余量复查。原始尝试流缺失时停用，保留原生复查时点。仅估算公共冷却。

Death Knights use the same checks for Runic Power only (137005,
SpellEffect 188986). Enhancement uses mana only (137038, SpellEffect
190241). Require an exact class-family mask match on the preceding
instant. Runes, zero costs, multiple resources, and any intervening
failure are excluded. An existing timing estimate takes precedence.

死亡骑士仅核对符能（137005，SpellEffect 188986），增强萨满仅核对法力
（137038，SpellEffect 190241）。前一个瞬发须命中对应职业的技能族掩码。
排除符文、零消耗、多种资源和期间有任何失败的情况。已有的计时估算优先。

For Restoration Swiftmend (18562) with recorded 200383 and resolved
absence of 392410, restrict a recipient only after explicit application
or refresh and removal of Regrowth, Wild Growth and both Rejuvenation
effects by this caster on that recipient in continuous history. Keep the
existing checks on ambiguous ordering, recent removals, re-statements or
later unpaired casts or heals. After a closed sample, a fresh matching
application and press in one batch schedule a new check 1 ms later,
including for break chains. The entire action must still pass.

恢复德鲁伊的迅捷治愈（18562）要求已记录 200383 且确认未选 392410。
只有连续记录显示施法者在该目标上的愈合、野性成长和两种回春术均有施加
或刷新及后续移除，才判目标受限。顺序不清、刚移除、重新同步或随后出现
未配对施法或治疗时保留原判据。受限后若同批出现匹配的新效果和施法记录，
在 1 毫秒后重新检查整个动作，包括解控后续动作。

After those four effects have ended, a later cast (even on a different
ally) or heal without matching recipient aura evidence makes this
prerequisite unknown. Keep independent spatial checks. Only a direct
press and application on the same recipient schedule the extra sample.

四个效果均结束后，若后续出现施法（包括对另一名队友施法）或治疗，
但没有相应的目标光环证据，该前提保留未知。距离和视线仍独立核对。
只有按键和施加记录指向同一目标，才新增复查时点。

For Balance and Restoration Cyclone (33786), require two completed
casts on other players with a single positive mana cost each. Measure
the earlier cast from its start to the next confirmed global instant.
Only check the newer start after seeing its own completion. Do not infer
that Cyclone landed or that a failed cast occupied the same interval.

平衡和恢复德鲁伊的旋风（33786）需要两次对其他玩家的完整读条，
且每次只有一笔正法力消耗。从前一次起读量到下一次确认占用公共冷却的
瞬发按键。当前一次也须看到对应的成功记录才计时。不能由此认定旋风生效，
也不把失败读条当成相同的公共冷却证据。

Psychic Scream (8122) uses only the priest's own successful casts with
an explicit zero destination GUID and a single positive mana payment.
The previous interval opener and the current cast must both qualify.
Use the same uninterrupted timing and refusal checks as other paid
instants. This gives no evidence of fear, range or any recipient.

心灵尖啸（8122）仅采信牧师自己的成功施放，目标 GUID 必须明确为全零，
且只有一笔正法力消耗。历史间隔起点与当前按键都须符合条件，沿用实付
瞬发的连续时序与拒绝核验。此记录不证明恐惧生效、距离或命中对象。

Shadow Word: Madness (335467) requires Shadow specialization, a single
positive Insanity payment and another player as the target. Both the
current cast and the earlier interval opener must qualify. A repeated
335467 at the end must also qualify. Any intervening success, including
a Shadowy Apparition, disqualifies that pair. The timing supports only
a conditional follow-up, without claiming damage or aura application.

暗言术：癫（335467）仅限暗影专精对其他玩家施放，且只记录一笔正狂乱值
消耗。当前施放、历史间隔起点以及同技能的间隔终点都要满足上述条件。
中间出现任何其他成功记录（包括暗影幻灵）都舍弃该间隔。此计时仅支持
有条件的后续动作，不证明伤害或光环已生效。

Preservation's Merithra's Blessing (1256581) uses the same paid-instant
timing check. Require one positive mana cost, a different player target
and an earlier paid pair with a confirmed global press. The five-target
heal effect (1264152) and cost row (313278) identify the button. Neither
the healed allies nor their health changes are inferred from the press.

恩护的麦琳瑟拉的祝福（1256581）沿用实付瞬发计时。必须只有一项正法力
消耗，目标为另一名玩家，并已有同一技能实付后紧接确认的公共冷却按键的
记录。五目标治疗效果（1264152）和消耗行（313278）用于识别按键，
不据此推断实际受益者或生命变化。

For Holy Lay on Hands (471195), check one recorded use in a continuous
prefix with Unbreakable Spirit (114154), Laying Down Arms (432866) and
a resolved Tirion's Devotion choice (414720). The observed recast distribution
can include Armament discounts. Independently shorten its floor and the
resolved base by the existing 20% allowance. Apply every matched 15 s
credit to the shortened base. Estimate a restriction only while both
clocks still run. Require every self refresh or removal to match a ledger
credit at that instant. If Sacred Weapon (432502) meets the batch
threshold, wait for the entire batch window. Require one matching self
energize at the aura's millisecond, then the actor's weapon summon,
216331 activation and successful cast in raw row order. Check every
Armament boundary individually. Unresolved rates, foreign Armaments,
relisted live auras and mismatched spend prices leave the restriction
unverified.

神圣圣骑士的圣疗术（471195）仅核对连续记录中的一次实际施放，要求已选
114154、432866 且 414720 选择明确。实战复用间隔可能已包含武装减免。
按既有两成余量分别缩短经验下界和天赋基础冷却，再从后者逐笔扣除 15 秒。
只有两种估算都尚未结束时才估计受限。自身武装刷新或移除须与减免逐毫秒
匹配。圣洁武器（432502）达到批次阈值时，须等完整批次收齐，再按原始行
顺序核对同毫秒唯一对应的本人回能、本人武器召唤、216331 光环及实际施放。
前缀内每个武装边界均须单独核对。速率不明、外来武装、仍活跃的光环重报或
单次价格不符时，受限仍无法验证。

### Aura Mastery with two Paladins / 两名圣骑士的光环掌握

A teammate's Concentration Aura can coexist with the caster's Devotion.
Require explicit Devotion from the caster on both the caster and recipient,
and explicit Concentration from another roster ally on that ally and the
caster. If the source row follows the recipient row, allow at most
5 ms between them. Keep the geometry and recipient checks. This does not establish
that a hypothetical press would reduce damage.

队友的专注光环可与施法者自己的虔诚光环并存。要求本人和受益者身上都有
本人提供虔诚的记录，另一名同队圣骑士身上和施法者身上也都有该队友提供
专注的记录。来源自身的记录若较晚，最多允许 5 毫秒偏差。
仍须核对位置、视线和受益者状态。不能由此认定实际减伤。

For Retribution, also try the product of the two haste factors while
both the confirmed opening passive and the uninterrupted self buff
hold. Retain both independent checks. At each new sample re-read the
whole prefix, including aura removals and failures. An additional
sample alone never establishes the client's queue state.

惩戒骑士同时具备已核对的开场常驻天赋与连续的本人急促圣光时，额外按两个
急速系数相乘复查。保留单独计时，在新采样点重新核对可见历史，包括光环移除
和未恢复记录。不能从额外采样推断客户端队列状态。

#### Swiftmend charge estimate / 迅捷治愈充能估算

For a Restoration Druid with recorded Prosperity and Renewing Surge,
exclude Early Spring, Sylvan Beckoning, Spirit of the Thicket, their Dryad
summons and visible rate changes. The
initial two charges can pay for two presses. For any suffix of N successful
presses, the next one requires at least N−1 recharges. Estimate 15 seconds
per recharge and give every press the full 4.5 second credit immediately,
including a second spend while a charge is already recovering. This allows
a third press 6 seconds after the first. The single discounted interval
of 10.5 seconds conflicts with real successes. The estimate grants extra
credit across partial refills and cannot establish readiness.

Only report an estimated restriction if this model and the prefix ledger
both exceed the existing 20% allowance (3 seconds of base recharge).
Require continuous opening evidence, matching successful casts, and no
earlier success while the estimate still predicts a wait. Unrecorded grants and
resets may invalidate the estimate.

恢复德鲁伊须确认已选双充能与返还天赋（200383、470562），排除 428937、
1264614、1264899、相关树精召唤和可见的恢复变速。初始两层充能，任意连续 N 次成功后再按至少要回充
N−1 次。每次回充按 15 秒计，每次施放都立即给予 4.5 秒的最大返还，包括前一层
尚未恢复时的第二次施放。这样第三次最快可在第一次后 6 秒出现。只扣一次得到的
10.5 秒与实战成功矛盾。该估算会额外让出部分回充时间，不能据此确认可用。

仅当此估算与此前记录的充能账本都超过原有 20% 余量（3 秒）时才估计受阻。
要求从开局连续、有对应成功行，此前只要有一次早于估算的成功就放弃判断。漏记的充能授予
或重置可能导致估算失效。

### Rapid paid casts on the global clock / 快速完成的耗蓝施法与公共冷却

For a catalogued single-ally global spell with a 1,500 ms base timer,
a START and a matching SUCCESS up to 100 ms later can support a conditional
estimate. Both the previous and the current pair need ordered lines, a
player target on success and a single positive mana debit. The previous
start must lead to a distinct direct global instant at a gap within 100 ms
of the opening rating estimate. Keep the slower interval, start it at the
current completion, and wait through the inclusive 100 ms logging allowance.
Intervening actions, failures, clock discontinuities or missing evidence
invalidate this route. Recheck all gates at the additional sample and keep
the original schedule. This establishes neither a particular instant proc
nor a free queue slot.

对目录中基础公共冷却 1,500 毫秒的单体友方技能，起手后 0 至 100 毫秒内
的成功行可用于有条件估算。前后两次均须有序、成功行指向玩家，且只有
一笔正数法力消耗。前一次从起手到独立瞬发公共技能的间隔，与开场急速
估算相差不得超过 100 毫秒。取较慢值，从本次成功行开始计算，再等过
含端点的 100 毫秒日志余量。区间内插入其他动作、失败、时钟断裂或证据
缺失均不采用。保留原采样，在新增时点复查全部条件。不能据此确认具体
瞬发触发机制或断言输入队列可用。

### Rejuvenation and Germination / 回春术与萌芽

For the conditional global estimate, a paid 774 alone and a matching
155777 followed by a paid 774 are separate patterns. In the second
pattern, the same player and recipient must appear on both ordered rows.
Require zero mana on the first row and positive mana on the second.
Neither a nearby unmatched row nor a second aura on a different ally can
supply another press. Let the entire row-lag interval pass before using a
match. Require an earlier instance of the same pattern immediately followed
by a distinct direct global instant. Wait from the latest debit for the
slower of that debit-to-press interval and the opening rating estimate, plus row
lag. All other gates are checked again at the added time. This does not
establish delivery, input queue state or readiness of the spell itself.

估算公共冷却时，独立耗蓝的回春术与萌芽后紧接的耗蓝回春术分别取证。
后者要求两行的施法者和目标一致，萌芽行明确零法力消耗，随后回春术行
明确正数消耗，合计只算一次。邻近的错目标记录和其他队友身上的光环
不能补成第二次按键。待日志余量过去，再用此前相同形式接另一独立瞬发
公共技能的实测间隔复核。以当前扣蓝行为计时起点，取实测和开场急速
估算两者中较慢值并保留日志余量。在新增时点复查全部条件，不据此断言
技能已送达、可以排队或自身冷却已结束。

### Historical follow-up / 历史后手确认

For Restoration Swiftmend, a previous paid Rejuvenation follow-up may
still be pending on its own line. Recheck both presses after the full
row-lag allowance and before the current Swiftmend. Keep the actual
press-to-press interval. Require two paid Swiftmends and a standalone
paid Rejuvenation. Reject competing rows, intervening attempts and
same-tick aura changes on the Swiftmend caster. The conditional GCD
estimate still assumes stable haste and complete logging.

恢复德鲁伊的迅捷治愈若曾接一次耗蓝回春术，在回春术本行尚无法确认
其独立性时，可以等日志余量结束后再核对两次按键。复核时点必须早于
本次迅捷治愈，间隔仍取历史两次按键的原始时间。两次迅捷治愈都必须
有耗蓝记录，回春术也须单独耗蓝。排除竞争行、中间的施法尝试以及
迅捷治愈时施法者同毫秒的光环变化。公共冷却估算仍假设急速稳定且
日志完整。

### Unhinged and Rallying Cry / 自动致死打击与集结呐喊

For Arms with Unhinged, Rallying Cry can pass the global check when only
automatic Mortal Strikes remain. Require explicit zero Rage, a preceding
self Bladestorm cast and self application within 100 ms of each other,
and a strike during that effect within its six-second base duration.
Require failure logging and no intervening not-ready reply. Recheck raw strikes hidden by row folding. Keep the observed actions,
other candidates, and skill cooldowns unchanged.

武器战已选 Unhinged 时，若公共冷却只剩自动致死打击，集结呐喊可通过
该项核查。要求怒气消耗明确为零，本人剑刃风暴按键和自身光环已出现、
两行相隔不超过 100 毫秒，且触发时光环仍在并处于基础六秒以内。
失败记录须可用，期间不能有未恢复提示。合并隐藏的致死打击原始行也须逐条符合。保留真实动作、其他候选和技能冷却。

A teammate’s Power Infusion (10060) can shorten the estimated GCD for
four paid instant casts with paired attack-haste controls on build
12.1.7.71319. They are Retribution 20271 and 383328, Unholy 1242174
(paired with 47541), and Arms 202168. Apply the bonus once to the
opening rating. Require a single unambiguous application before the
press, a known teammate, and a continuous history without observed
slowing effects or intervening failures. This conditional estimate
does not certify readiness or change spell cast times.

队友的能量灌注（10060）可缩短四种实际消耗资源的瞬发技能的公共冷却估算。
12.1.7.71319 版本中有攻击急速配对对照的组合为惩戒骑 20271 和 383328、
邪恶死亡骑士 1242174（对应 47541）与武器战 202168。仅在按键前有唯一明确
的施加记录、确认同队、历史连续且未见相关减速或中间失败时，才在开场急速
基础上计算一次增益。此条件估算不证明技能已就绪，也不改变读条时长。

For Devastation Time Stop (378441), keep existing variable cooldown
decisions first. When an actual cast and its matching application
identify one spend, a complete 3v3 roster, resolved talents and no
recorded acceleration can support a remaining 45-second timer.
Only restrict before the earlier row plus 45 seconds minus timing
slack. Ending the effect does not prove that the caster can use it
again. This check never grants readiness.

湮灭唤魔师的时间停止（378441）优先沿用既有冷却判定。实按与同目标的应用
记录能对应同一次消耗、3v3 双方名单完整、天赋可解析且未见加速时，才补查
45 秒冷却。从较早一行起算并扣除时间余量，只在此前补充受阻证据。目标效果
结束不能证明施法者已能再次使用，这条规则也不会直接判定技能就绪。

For Devastation Cauterizing Flame (374251), a cast alone cannot prove
a spend. Require a matching dispel from that caster on the same ally
within 50 ms. Multiple effects can belong to one press. Withhold this
check when their targets conflict. Apply the same roster and recovery
checks as Time Stop and require a 60-second known floor. Use the earliest receipt or cast plus 60 seconds
less timing slack as an exclusive limit for a remaining cooldown.
An earlier empty cast cannot replace the latest confirmed dispel.

湮灭唤魔师的灼烧之焰（374251）须在施放前后 50 毫秒内看到同一施法者对同一
友方的实际驱散。一次按键可以移除多个效果，目标冲突时不补判。要求已知冷却下限为 60 秒，沿用时间停止的
名单和回充检查，从施放与驱散的最早记录起算 60 秒并扣除时间余量，只在界限
之前补充受阻证据。更早的空施不能代替最近一次有实证的驱散。

On build 12.1.7.71319, allow the 3% Dark Enlightenment haste estimate
only for a matching opening roster, selected rank and paid instant.
Require continuous history from the start of the round and no intervening
failed press by the caster. Discipline covers 17, 1253593, 589, 8122 and 32379, Holy covers 8122
and 32379, and Shadow covers 8122. Only the caster's own Unwavering Will
may be ignored when its GCD modifier mask misses the trigger. Use opening
rating and keep the cast-row timing margin. Additional haste is excluded
from this estimate. Personal cooldown and queue state remain independent.

在 12.1.7.71319 版本，开场名单、天赋等级和瞬发法力实耗一致时，才按黑暗启迪
的 3% 急速估算公共冷却。要求从开场起记录连续，且起手至取样前本人没有失败按键。
戒律限 17、1253593、589、8122、32379，神圣限
8122 和 32379，暗影限 8122。只有本人坚定意志的公共冷却修正掩码不覆盖起手
技能时，才忽略该效果。使用开场急速等级，保留日志时差余量，不叠加额外急速，
技能冷却和排队状态单独判断。

Holy Paladin cast estimates ignore the 3% haste row on Avenging Wrath
(31884). On build 12.1.7.71319 the spell description conditions effect
11 on Crusade (1253598). Holy does not grant that talent. Solar Grace
and independently witnessed haste effects retain their own checks.
This rule makes no inference about Retribution stacks or instant casts.

神圣骑士的读条估算不计复仇之怒（31884）上的 3% 急速。12.1.7.71319 的
技能说明要求先有征伐（1253598），神圣专精没有这项天赋。灼阳恩典与其他
有独立证据的急速效果仍分别判断。本规则不推断惩戒层数或瞬发次数。

For Wild Growth (48438) and Sheilun's Gift (399491), an unambiguous
row in the opening batch can establish a zero cast time. An interrupt, or a start
without one matching success within 1 ms, vetoes this shortcut once visible. Wild Growth needs its
base node and the PvP talent Early Spring (203624). Sheilun's Gift needs its base
node and Emperor's Favor (471761). This covers activation only. Wild
Growth heals periodically and the recipient of a tick is a separate
question. No extra break sequence, resource, cooldown or reach evidence
is inferred. The ordinary bar estimate remains for incomplete choices.

野性成长（48438）要求开场批次唯一名单中选中技能本体和 PvP 天赋万物复苏（203624），
神龙之赐（399491）要求选中本体和皇帝的垂青（471761）。满足条件时仅
将读条时间置零。若此前同技能被打断或起手后 1 毫秒内未见唯一配对成功，则停用此推断。野性成长的周期治疗何时到达、落在哪名队员身上须另验。
这条证据不证明解控后手、资源、冷却或距离。缺少选择记录时保留原读条估算。

### Mistweaver button replacement

The replacement agrees across the checked 12.1.0, 12.1.5 and 12.1.7
tables. Require a log dated since 12.1 with no cutover ambiguity.
The opening Mistweaver selection 101120/124904/1 maps to Sheilun's
Gift (399491). TraitDefinition 129742 replaces Vivify (116670).
The isolated replacement probe reports this selection for testing. Its
historical withdrawals failed the cumulative acceptance check. Neither
the live option nor its follow-up consumes this probe. A failed request can still name the
old button. An actual start, success or second roster row from that
actor invalidates this evidence from that point on. Neither the cast
time nor the availability of Sheilun's Gift follows from this check.

### 织雾技能替换

已核对 12.1.0、12.1.5、12.1.7 的替换关系一致。只适用于日志时间可确认
在 12.1 上线后的对局，切换时间不明确时保留原判断。
开场织雾天赋 101120/124904/1 指向神龙之赐（399491），按
TraitDefinition 129742 替换活血术（116670）。历史撤回未通过累计验收，
这条证据仅供独立测试，不参与候选与解控后手的判定。失败请求仍可能使用旧编号。
同一角色如出现活血术起手、成功或新名单行，从该时点起停用这条证据。
神龙之赐的施法时间和可用性另行核查。

### Shield cooldown immediately after a paid press / 耗蓝施放护盾后的冷却

For Discipline, the first 150 ms after a direct paid shield require a
matching single-charge timer that still shows the exact press on cooldown,
continuous history and a completed resync check. An ordinary 17 needs the
application on the named teammate or self. For 1253593, require the caster's
own shield and the removal of a previously observed, still valid 1253591.
The effect and its resync window must already be in the observed prefix.
The result concerns the timer of 17 only. It does not identify the recipients
of the untargeted spell or establish the availability of any other action.

戒律牧师直接耗蓝施放护盾后，前 150 毫秒内要有对应本次按键、仍在冷却的
单层计时读数和连续记录。普通盾 17 须在指定队友或自己身上有施加记录。
1253593 须有本人护盾，且已观察到的有效 1253591 随本次按键移除。
只有相关效果及其重同步检查区间均已过，才据此判断 17 的冷却。
保留无目标施法的受益者和其他动作的独立判据。

### Late effect rows / 延后的效果行

Time Stop and Cauterizing Flame can record an effect after its paid
cast. Before using it to prove a cooldown, wait until the entire five
millisecond resync check after the effect falls strictly before the
query. Waiting from the cast alone would allow a later aura row to
change the reading.

时间停止和灼烧烈焰的效果可能晚于施放记录。用效果证明冷却前，还须等
效果本身之后的 5 毫秒重同步检查区间完整落入查询之前。若只从施放时计时，
较晚的光环记录就可能改变先前读数。

### Regrowth in Tree of Life / 生命之树形态下的愈合

For Restoration on build 12.1.7.71319, a fresh pair of self-applied
33891 and 117679 markers within 1 ms supports instant Regrowth for
less than eight seconds from the earlier marker. Both applications
must precede the query. A removal, refresh, conflicting application
batch or intervening death invalidates the pair. This only addresses
cast time. It does not prove GCD readiness, healing arrival or a
follow-up after a control break.

在 12.1.7.71319 版本，恢复德鲁伊本人施加且本人获得的 33891 与 117679
须在相差不超过 1 毫秒时出现，且两行均早于查询。自较早一行起不足 8 秒
时，可据此判断愈合无需读条。移除、刷新、同批冲突或期间死亡使这对证据
失效。该判断不能证明公共冷却已结束、治疗已生效或解控后可以接上愈合。

Arms Execute and the global cooldown

For a zero-Rage Execute (281000), the class haste estimate also accepts
a witnessed Sudden Death (52437) spend. Require a fresh self application,
a complete removal or a documented 1 → 2 → 1 spend with a matching refresh
before expiry, a single matching hit (260798) on the same
player and no competing Execute in the ownership window. Check both
timestamps and raw line order for competing spends. Keep the existing
positive-cost route. The estimate assumes stable haste and complete logging.
It cannot establish that a particular follow-up was ready.

武器战斩杀与公共冷却

零怒气斩杀（281000）可凭猝死（52437）的消耗证据估算公共冷却。
要求本人新获得光环，到期前完整移除或有 1 → 2 → 1 层的消耗和对应刷新。
同时核对时间戳和原始行序，排除竞争消耗。同一玩家目标上须恰有一次对应伤害
（260798），归属区间内没有其他可能消耗光环的斩杀。原有正消耗路径不变。
估算依赖急速稳定、日志完整，不能据此认定某个后续技能已就绪。

Tree of Life and Spiritfont timing

For Regrowth (8936), wait for both self markers to settle. A mass aura
restatement at either marker or later in the interval invalidates the instant
cast estimate, even if the new batch omits both markers. For Mistweaver
Enveloping Mist (124682), Spiritfont (1260565) halves the modeled cast time
only with the matching build and a witnessed unspent application. A remaining
dose needs a matching paid cast and refresh. Neither stacking nor a residual
dose extends the original expiry. These estimates do not establish range,
line of sight or global cooldown readiness.

生命之树和灵泉的施法时间

判断愈合（8936）瞬发前先等两个自身标记所在的批次结束。任一标记落在
光环集中重报批次内，或其后又有重报，即使重报中没有这两个标记，也撤回
瞬发推断。织雾的氤氲之雾（124682）只在版本匹配且有未消耗的灵泉
（1260565）证据时将估算读条减半。余下一层需要对应的付费施法和刷新。
叠层或余层均不延长首次施加的有效期。读条估算不证明射程、视野或公共冷却就绪。

### Chastise and Dark Enlightenment / 神圣牧师的罚与黑暗启迪

For a Holy priest with the matching opening talent, a paid Holy Word:
Chastise (88625) requires an earlier, equally priced use followed by
a distinct confirmed instant on the global cooldown. Keep the longer
of the adjusted opening interval and the witnessed gap, plus the usual
row lag. A refusal can still reflect the next spell's own cooldown.

对开场天赋有记录的神圣牧师，圣言术：罚（88625）须有同局更早的同额法力
消耗，且随后直接接另一个已确认占用公共冷却的瞬发技能。取开场急速及天赋
推算值与实测间隔中的较长者，另加原有日志延迟余量。后一个技能被拒绝
仍可能是其自身冷却所致。

For Shadow, the same talent can shorten the estimated global interval
after Shadow Word: Pain (589) or Shadow Word: Madness (335467) on another
player. Require exactly 750 mana or 5,000 Insanity respectively in the
logged units. A failure in the visible interval vetoes this estimate.

暗影专精持有相同天赋时，可对施于其他玩家的 589 和 335467 估算缩短后的公共冷却。
按日志单位分别要求 750 法力或 5,000 狂乱值，已见的区间内失败记录会否决估算。

For Devastation Time Stop and Cauterizing Flame, use only casts before
the query. Match the last visible cast to the paid spend. A successful
attempt before the fixed cooldown should have ended invalidates the
timer, even if that attempt dispelled nothing. An earlier empty attempt
starts no timer.

湮灭专精的时间停止与灼烧之焰只读取查询前的施法，最后一次可见施法须与
实际消耗对应。固定冷却到期前再次施放成功，即使未驱散任何效果，也要撤回
该计时判断。更早的空按本身不启动冷却。
### Area evidence and first ticks · 范围证据与首次周期

A missing footprint and an unresolved sample have separate codes. On a known
route, inspect `areaGap` and `footprint` before adding data. Range, radius and
distance are yards. The centre may be the caster, a proposed unit, or a ground
point. Distance outside the proposed centre does not exclude other placements.
Never infer a recipient from the hostile radius, a self heal, or a later tick.
The inventory uses codes only. Replay older uncoded records before comparing
cause counts. A positive percentage channel can supply a nominal period,
not a confirmed heal. A zero-base modifier cannot establish one by itself.

缺少范围模型和采样证据不足使用不同的代码。已建模的路线先查 `areaGap`
和 `footprint`。射程、半径和距离的单位均为码。中心可能是施法者、
拟选单位或地面点。距离超过拟选中心的限制不能排除其他落点。
敌方伤害半径、自疗和稍后发生的周期效果均不能证明友方受益者。
统计只读取结构化代码，旧档无代码时需重放再比较原因分布。
正百分比引导治疗只提供名义周期，不能确认治疗落地。零基础值的修正
单独不足以证明有治疗。

### Medallion diagnostics / 徽章分层诊断

For 336126, optional `medallion` describes only `atMs = snapshotMs`.
`button` evaluates the press gates. `removal` independently checks the control match.
`followUp` requires both before reporting a conditional newly exposed step.
`root-only` concerns instant steps only. `prerequisite-unmet` includes missing evidence.
Only `firstFollowUpOnlyGapMs` looks across unresolved slots, for the first one
missing just a follow-up. Null does not establish unavailability. Neither this
projection nor a later observed press changes status, chain eligibility or coaching.

336126 的可选字段 medallion 分别记录代表时刻的按键条件、可解控制匹配、解控后新增的动作。
只剩定身时，root-only 仅描述瞬发后手，不能用于否定走位价值。prerequisite-unmet 也包括前提未明。
firstFollowUpOnlyGapMs 单独标记未决采样点中最早只缺后手的时刻，空值不能证明按钮不可用。
原始控制和后招 ID 见 localChange，原因与来源见 constraints。实按时间另见 firstObservedMs。
这些字段只用于离线诊断，不改变整链结论或教练建议。
At the exact recorded press millisecond, button is observed even if that
press has already started its timer. This does not prove a removal or a step.
同毫秒实按优先于已经计入自身消耗的冷却读数，不确认解控成功或后手实际发生。
See localChange for IDs, constraints for evidence and firstObservedMs for the
actual press. A conditional follow-up only identifies an exposed action.
The underlying follow-up remains unobserved even when its requirement is waived.
后手有条件可行只表示解控后出现一个可选动作，未观察到玩家实际接招或效果落地。

### Control, delivery and form checks / 控制、送达与形态检查

A hard control can end an active cast before its channel aura disappears.
Match effects individually. A Medallion can clear a root or disarm without
making an unrelated heal possible. A break event needs unique attribution.
Neither an immunity nor a damage split alone proves an existing control ended.

硬控落地可以中止当前施法，引导光环可稍后消失。徽章逐个核对可解的效果，
解除定身或缴械不一定让治疗变得可按。破控事件须能唯一归属。
免疫增益和分摊伤害本身均不能证明已有控制结束。

The 12.1.7 player rulings apply to specific effects. Holy Nova's friendly
pulse (281265) tolerates a mapped obstacle. Keep the sampled lines and
footprint. For Spirit Link (98008) during Time Stop, the exception covers
health redistribution alone. It proves neither placement nor mitigation.
Check concurrent banishes. A Balance druid needs an earlier Bear Form for
Frenzied Regeneration. A missing shift leaves the form unconfirmed.

按 12.1.7 实战裁决，神圣新星友方治疗 281265 可穿柱，仍须引用采样行和
作用范围。时间停止期间，灵魂链接图腾 98008 仅允许参与均血，不证明落点、
减伤或实际获益，仍检查同时存在的放逐。平衡德使用狂暴回复前要先切熊，
缺少切形态证据时保留未知。

Glide and Shadow Dance are excluded only as direct heals. Keep the full
button inventory in independent checks and all actual presses in the window.
Report menu retirements separately from changes among retained candidates.

滑翔和暗影之舞只从直接治疗候选里撤下。独立验证保留原按钮范围，
窗口保留真实按键。撤回的候选与同一候选的判断变化分开统计。

### 解控后手的资源证据 / Follow-up resource evidence

`step.payment` 只估算解控时点的基础费用。按开场专精和实际按钮计价，保留原始效果编号。
`no-base-debit` 要求同版冷却表、无基础费用行、主库至少两份归档的本人成功行全部显式零费用。
`mana/covered` 要求单一法力费用、近 1500 毫秒本人有效读数且期间无可疑收支。预留主库同口径相邻采样最大下降量 30546 法力，样本上限和时间范围只作估计。
免费效果只记录最近符合条件的光环证据。组合费用、缺表、过旧或偏低的读数均保留资源疑问。
这不会证实技能一定可用，也不能外推到延迟后的时刻。其他条件、实际动作和整窗分类各自独立。

`step.payment` estimates the nominal budget at the break instant only.
Resolve the payer button and opening spec separately from the effect ID.
A no-base-debit estimate needs a cooldown row, no SpellPower row and
explicitly zero self-reported costs across at least two training archives
with no exceptions. A mana estimate requires a single-resource shape and
an uncontested, valid own sample within 1500 ms, with 30546 mana reserved for the largest unexplained adjacent drop in calibration. Neither parameter is a game guarantee.
Grants are observations only. Composite costs and stale, low or missing
readings stay open. No execution, delay, or window classification follows.

Rebuild from the pinned DB2 tables and distinct main-cohort files only.
Keep recent and additional archives separate for validation.
仅用主库去重归档重建，近期和追加组留作独立核验。

```sh
T=packages/eval/scripts/roundState
npx tsx "$T/paymentCensus.mts" "$OUT" "${archives[@]}"
npx tsx "$T/paymentCensus.mts" "$HELD" "${holdouts[@]}"
python3 packages/analysis/scripts/datagen/actionWindows/refresh.py "$ACTION_INPUTS"
```

2026-12-20 · 12.1.7.71319 · 423 主库归档、24 近期、30 追加。留出组不得参与校准或跨组重复。
398 个候选编号在主库满足零扣费校验，运行时另排除有配对事件的编号。留出组零反例，最大下降 14190。
Use separate empty output paths. Calibration used 423 archives and challenged the 398 zero-debit IDs
on 24 recent and 30 additional archives, with no counterexamples and a maximum drop of 14190.
Paired IDs are excluded at runtime. All estimates are scoped to the observed build.

若只有一次明确无基础扣费且无伴随行的读条起手，严格在读数和查询之间，可保留预算估计并附行号。
这不放宽施法占用和控制，边界同刻、施法成功、重复起手和未定价技能仍阻止沿用余额。
One intervening cast start with corroborated zero base debit and no companion can retain the estimate
strictly inside the interval. This does not waive occupancy or control. Endpoints, success rows,
multiple starts and unknown prices still invalidate the reading.

按解控再后手的顺序累计基础法力，余量只预留一次。解控未定价、费用组合不清时保留疑问。
For a mana-priced break, budget both actions together with one reserve. Unknown or composite
break costs leave the resource input open, even if the follow-up has no base debit.

### 分项费用、免费授权和引导 / Component costs, grants and channels

从仓库根目录运行。训练和留出均用不同的空目录，输入是同版归档的路径数组。
Run from the repository root with distinct empty directories and arrays of same-build archives.

```sh
T=packages/eval/scripts/roundState
npx tsx "$T/powerWitness.mts" "$TRAIN" "${archives[@]}"
npx tsx "$T/powerWitness.mts" "$CHECK" "${holdouts[@]}"
python3 packages/analysis/scripts/datagen/actionWindows/refresh.py "$ACTION_INPUTS"
```

先用开场专精选 SpellPower 行。一次性费用及按秒费率分别建模，回响等组合费用逐池验证。
能量、精华、神圣能量不借用未来恢复。成功行的余额要先扣该行明确费用。
授权须有同版同法术族的百分之百减免掩码、本人光环及至少两份主库归档的相邻减层或移除。
多次成功挤在前后 5 毫秒的样本不参与授权校准。每一池都要有自己的减免证据。
引导重新起算，分别给首周期与整段名义预算，整段预算满足才关闭资源疑问。不会因此确认治疗落地。

Select SpellPower rows by opening spec before combining costs. Check each pool separately.
Never borrow future regeneration. Deduct an explicit spend from a success-row reading before reuse.
A token waiver requires a matching family and full discount mask, a self-owned aura and matching
dose loss or removal near isolated success rows in at least two training archives. Competing successes
within five milliseconds cannot nominate a waiver. Other pools remain independently priced.
A fresh channel has separate first-period and full nominal budgets. Only the latter can close
the resource question. Neither implies delivery or an uninterrupted channel.

生成器将每组价格和授权对应的校准、留出归档数写到标准输出，留出为零表示尚无该组独立样本。
PowerCost0 只能豁免 OrderIndex 0 对应的资源。授权后出现竞争起手，或授权前已有可能消费该资源且未确认结束的读条时，保持未决。
The generator prints file coverage for each price and grant. Zero challenge files means no held-out
witness. PowerCost0 applies only to order index zero. An intervening cast start that may spend
the same pool prevents granting a second waiver. Also check for an unfinished competing cast
that began before the grant. Both grant and balance checks reject a pending spend.
在途扣费同时约束授权和余额，不能用读条期间的余额绕过。

野性德鲁伊的节能施法（135700）可豁免撕碎（5221）和横扫（106785）的能量费用。
校准仅计本人光环消耗与明码零能量相邻的孤立成功行。
Feral Clearcasting (135700) can waive the Energy price of Shred (5221) and Swipe (106785).
Calibration uses isolated successes with explicit zero Energy next to loss of the self-owned aura.

后续明确结束读条的按键也可关闭旧起手，排除队列重叠和静滞重放。
A later cast-ending press can retire a stale start outside queue overlap and Stasis replay.

#### Composite discounts and instant casts · 复合减免与瞬发

A second full family mask can waive mana in its own original DB2 slot only
(PowerCost1 uses modifier 34, PowerCost2 uses 39) and only
when the isolated training receipts explicitly report zero mana and the independent
check has no conflict. Keep the nominal price, both effect IDs and the aura line.
A refresh cannot restore a spent balance. The breaker still needs its own budget.
This covers Echo with Essence Burst and Holy Word of Glory and Light of Dawn with
Divine Purpose. Holy Eternal Flame uses slot 2 (effect 1222178) even after spec filtering. Reversion has no essence price.
A sampled integer does not reveal recharge progress or all intervening haste changes.

只有第二个全额法术族掩码与原始费用行对应（序号 1 用修正 34，序号 2 用修正 39）、独立的训练回执明确零法力且留出无冲突，才同时免法力。
保留标称价、两项效果编号和光环行。刷新不能恢复已消费的余额，前招仍须单独支付。
涵盖精华迸发下的回响及神圣骑士神圣意图下的荣耀圣令和黎明之光。神圣专精永恒之火的法力在序号 2（效果 1222178），按专精过滤后保留原序号。
逆转没有精华费用。整数采样看不到恢复进度和全部急速变化。

For an already tracked Lava Burst, the trace can report a fresh self Lava Surge
within ten seconds, until a competing start, success or aura change. An isolated
own Flame Shock periodic damage or miss within the five-millisecond batch can also
support a one-charge estimate after the batch is visible. The tick alone grants
nothing. Neither fact removes a spend. Ambiguous starts, Ascendance, refreshes
and relists cannot establish an immediate refund. Do not infer a retained proc
from completion alone, including casts with Ancestral Swiftness.

对已跟踪的熔岩爆裂，十秒内本人新获的熔岩奔腾可作为瞬发记录，遇竞争起手、成功或相关光环变化即停止引用。
同一五毫秒邻域仅见一条本人烈焰震击周期伤害或未命中，且可见完整批次时，才可另估返一层。
仅见周期事件不授权。两项均保留原扣次。起手未明、升腾、刷新或重列不能证明立即返还。
仅见完成不能推断保留奔腾，包括与先祖迅捷并存的情况。

For Enhancement with Elemental Tempo, a complete self Maelstrom Weapon
stack sequence ending in a full removal within five milliseconds after a
unique Lightning Bolt or Chain Lightning success supports a 300 ms per stack
estimate on Stormstrike, Windstrike and Lava Lash. Check both storage and
consumption limits. No extra press, free charge or confirmed readiness follows.

增强萨满点出元素节奏时，须见本人漩涡武器完整逐层叠加，且唯一闪电箭或闪电链成功后五毫秒内清空。
分别核对储存上限和单次消费上限，再对风暴打击、风切和熔岩猛击估计每层减 300 毫秒。
不据此增加按键、免扣充能或确认就绪。

With Stormblast selected, estimate one returned strike charge only after
a unique strike in the preceding 100 ms, a fresh self Stormsurge, and one
subsequent self Stormblast application within 25 ms. Wait for the matching
interval and its resync check to close. These are receipt filters, not
proc timers. Keep the original spend and distinguish the two buttons.

选中风暴轰击时，须见前 100 毫秒内唯一一次打击、本人新获风暴汹涌及随后 25 毫秒内唯一一次本人新获风暴轰击。
等配对区间及重报检查结束后才估返一层。时间范围用于筛选回执，不代表触发计时。保留原扣次和按钮身份。

Ashen Catalyst estimates two seconds only for a positive nominal mana
Lava Lash with its own direct damage after the cast. Require a recent
same-caster Flame Shock on the original target and a renewal between the
cast and that hit in the same five-millisecond batch. Initial spread to a
new target, zero-cost delivery and same-clock hits remain unresolved.

灰烬催化只在熔岩猛击标称法力为正、原目标近期已有本人的烈焰震击、同一五毫秒批次内先续上该效果再看到该目标直接伤害时估减两秒。
新扩散、零标价投送和与施法同毫秒的伤害不作推定。

#### Essence recovery estimates · 精华恢复估算

Build 71319 uses 0.2 Essence per second scaled by attack haste. After
an explicit self debit, integrate the opening rating and supported
percentage windows with Power Swell (376850, effect 1004197). A refresh
extends one window. Unknown fractional progress yields two possible
integers unless the cap or an integral gain resolves it. This range
is conditional on the recorded modifiers. It cannot clear resource
uncertainty or change a stale sample into a fresh balance. The private
sequence card omits estimates and row numbers and retains separate fee effect IDs.
A nominal three-Essence Disintegrate may consume one Imminent Destruction
dose (411055, effect 1077334). Adjust only the projected starting balance
with an adjacent same-time dose loss by the same payer. A competing
Essence Burst or ambiguous dose withholds the projection.
For three-Essence Eruption, require a recorded Volcanism purchase
(406904, effect 1070005) for the one-unit reduction. Withhold estimates
when free use or other cost modifiers could overlap.
If a success reports two Essence against a nominal three, only a verified
one-unit reduction can support a recovery estimate from zero. Require a
five- or six-unit pool. Keep the payment unresolved, without granting
a waiver or treating projected regeneration as available.

仅在本人实付可核对、期间没有其他可能改变余额的事件时估算精华。
起始攻击和法术急速评分需一致，按时间段叠加已支持的急速与能量汹涌，
刷新只延长一次增益。未观测到的小数进度和未建模的修正仍有影响。
区间不能消除资源未知，也不改变余额新鲜度。私有序列摘要分别保留
法力和其他资源的减免效果编号，省略恢复估算与原始行号。裂解标称消耗三格时，只有紧邻
同毫秒的本人毁灭将至减层才能在预测起点加回一格。免费施法有冲突或
减层归属不清时不做此估算，原始费用和付款结论均保留。
增辉喷发标称三格时，须核对开场确选 406904 后才按减一格估算。
其他减免或免费触发有歧义时保留未知。
成功行只有两格精华、标称三格时，仅在上限为五或六格且已独立核实减一格时，从零估算恢复。
原付款仍未确定，不由此授予免费施法或计入可用余额。

### Refusal evidence across components · 拒绝事件的跨组件核验

After the options and chains are frozen, `analyzeAlternatives` writes
`actionChecks.refusals` for the whole round, including spells outside the
menu and repeated attempts. The index is in the original failure stream.
The one-based failure line may refer to an archive. Success and control
indices are zero-based within the segment. A same-ms success needs a matched
segment row and earlier line. An unavailable stream differs from an empty
stream. Missing actors and out-of-round events stay in the count.

候选和后手链冻结后才生成审计记录。每条保留原始技能、角色、时刻、
失败流下标和原行。失败行从 1 开始，可能来自整档。成功和控制索引在
回合内从 0 开始。同毫秒只有能对应本段失败原行且行序更早的成功才纳入。
无失败流、空流、角色不在名单和时刻越界分别记录。沿用所有客户端的
NOT_READY_REASONS，保留菜单外技能和重复尝试。

The expanded cooldown ledger and GCD are read at refusal time minus 1 ms.
A school lock or control must also persist at refusal time. A control that
only affects one target choice cannot prove a block. A cast bar, filtered
success in the preceding 1.5 s, or simultaneous proc is context only.
The audit never reconstructs a target, turns an estimate into readiness,
or assigns a player mistake. No new cooldown charge follows from an effect.

独立冷却和公共冷却取失败前一毫秒。锁系和控制还要求在失败时刻仍是同一
实例。失败没有可靠目标，同时检查对自己和对别人的限制。施法占用、
连按和邻近成功只供复查。自动攻击、复制行、已识别的附带施法和独立按键
分开保留。核验不猜测目标，不从效果推断扣次，不更改玩家定性。

Only in this offline audit, `rapid-success` identifies a collapsed paid
instant success on a different player. Both successes must have positive
costs and matching same-source aura applications or refreshes on their
respective targets within 100 ms, in line order, before the next success
and refusal respectively. Exclude possible companion and loose impact IDs.
Earlier lines in the refusal millisecond can identify a resync batch but
cannot supply a receipt. Prefer the unique same-ID aura over a distinct
secondary effect, otherwise require a unique mapped aura. Both receipts
must agree on the aura ID. The `rapidSuccess` counter tracks affected refusals. This adds filtered context
and can restore a same-spell repeat within 300 ms. It does not count inputs
or change charges, the GCD, candidates or coaching.

仅在离线核验中，`rapid-success` 标记被折叠的同技能跨玩家目标瞬发成功。
两次均须有正费用，各自目标在成功后 100 毫秒内按行序收到同来源、同一
对应光环的应用或刷新。第一条回执须早于第二次成功，第二条须早于拒绝，
排除伴生、可错序的命中行及重报批次。拒绝同毫秒较早行只能帮助识别重报，
不能当作回执。优先取唯一同编号光环，缺少时才取唯一映射光环，
两次回执的光环编号必须一致。成功和光环行号从零开始，拒绝行号从一开始。
`rapidSuccess` 按受影响的拒绝计数。仅补附近上下文和 300 毫秒内同技能
连按标记，不计算真实按键次数，不改充能、公共冷却、候选或教练结论。

For a collapsed pair on the same player, the offline audit may attach
`nearby[].resourceDrops` to the second success of the refused spell. Each
success and its first later reading (within 150 ms) have zero-based raw
line indices and timestamps. Both windows must close before the next
success or refusal, respectively, with no intervening payment barrier.
The same actor, power type and capacity must agree. Each refusal keeps
all matching pairs. The two net decreases establish neither prices nor
input count and leave the nearby kind and repeat flag unchanged.

同一玩家目标上的连续成功若被折叠，离线核验可在被拒技能的后一次成功上附加
`nearby[].resourceDrops`。每次成功和 150 毫秒内首个较晚的同池读数都记录
零基行号和时间。两段读数须分别早于下次成功和拒绝，且各段内无其他收支隔断。
角色、资源类型和上限必须一致。每条拒绝保留所有符合条件的成功对。
两次净降不能证明实际费用或按键次数，附近行分类和连按标记不变。

When the aura pair is unavailable, the audit can instead use two direct
receipts. Each success must have exactly one raw `SPELL_DAMAGE`,
`SPELL_MISSED` or `SPELL_DISPEL` for its own caster, player target and
numeric cast ID within 100 ms. Each must precede the next cast or refusal
in both time and line order. The `rapid` proof stores `firstReceipt` and
`secondReceipt` with the exact event, zero-based lineIndex and ms in place
of the aura fields. A miss records delivery only. Multiple dispels,
periodic effects and melee swings cannot supply this proof.

双光环证据不成立时，才独立核对两次直接回执。每次成功后 100 毫秒内，
同施法者、各自原玩家目标、原技能数字编号必须各有唯一一条伤害、未命中
或驱散回执，时间与行序均早于下一次施放或拒绝。两条回执分别保留原始
事件名、从零开始的行号与毫秒时间，不混用光环字段。未命中只证交付。
多次驱散、周期效果和普通挥击均不能据此补标。

For a hunter's Feign Death (5384) refusal, `cooldown.activation` can
document a self-applied Survival Tactics buff (202748). It records the
source, beneficiary, event, time, zero-based roster and aura line indices,
and talent-adjusted duration. Require an intact opening and visible history,
wait through the 5 ms resync window and exclude the last 500 ms of the
modeled interval. A nearby unconscious marker adds no second activation.
`feignContext` counts refusals with this evidence. It can supply context
only, never a timer block, repeated input, ally save or player judgment.

猎人假死（5384）遭拒时，`cooldown.activation` 可记录本人施加的生存战术
（202748），保留来源、受益者、事件、时间、从零开始的阵容与光环行号及
天赋调整后的时长。要求开局与此前记录连续，等过 5 毫秒重报窗口，排除
模型到期前最后 500 毫秒及过期记录。相邻假死标记不重复计次。
`feignContext` 按拒绝计数，仅补上下文，不判冷却阻断、连按、救队友或失误。

For a refusal on a zero-base charge category, `cooldown.poolHistory`
records direct same-button successes in one static recharge interval.
It includes the resolved category, capacity, interval length, opening
roster row and the exact success rows. The history depends on continuous
pre-refusal evidence and resolved purchased talent entries. The check excludes buttons that require a temporary
override and categories with a grant that could overlap the interval.
Scripted adjustments from selected regular or PvP talents, same-pool
variants, repeats and ambiguous input can also leave it unresolved.
`conditionalPoolContext` counts this as contextual evidence. The
successes describe the log history. Payment and availability use their
existing readers.

基础零层的充能技能遭拒时，`cooldown.poolHistory` 记录同一静态回充周期内
本人的同技能直接成功行，附类别、容量、周期长度、开场阵容行与成功行。
要求拒绝前的证据连续，已购天赋条目均已解析。排除依赖临时替换的按钮，以及该周期内可能生效的
临时充能授权。已选常规或 PvP 天赋的脚本修改、同池变体、连按或按键
归属不明时也保留未知。`conditionalPoolContext` 只补上下文，实际扣次
和可用性继续由既有读取器判定。

For a refused pet interrupt command, `cooldown.petHistory` can reference
a prior pet cast success whose own raw row names the pet and its owner in
the complete advanced block. A death, an owner's pet summon or release,
or relevant aura restatement can leave the history unresolved. The history uses the pet spell's existing duration
as a search bound and records the opening roster and the exact execution
row. An additional command reference requires the same target and one
unique match in both directions after both pairing windows have closed.
`petExecutionContext` and `petCommandContext` count the distinct
evidence. Both describe history only. The existing readers determine
timing, repeated input and successful interrupts.

宠物打断命令遭拒时，`cooldown.petHistory` 可引用前一条宠物成功施法。
执行行本身的完整高级字段须确认施法宠物和主人。死亡、本人召唤或解除宠物、
相关光环重报可使历史保留未知。以既有宠物技能时长为查找
边界，并保留开场阵容行和实际执行行。可选的命令引用还要求原始目标相同、
双向唯一，以及配对的两个时间窗在拒绝前已闭合。`petExecutionContext`
和 `petCommandContext` 分别统计两种证据。它们仅描述历史，计时、连按
和成功打断继续由既有读取器判定。

Run the usual paired `action_gate.py` comparison. The `refusals` counters
overlap except for the four `group/` buckets. In priority order they are a
concurrent non-timer restriction, only the independent timer among modeled
restrictions, contextual evidence alone, and no such evidence. The last
group still includes missing models. Pair identities are enforced once the
baseline contains the stream. Legacy views carry no inferred denominator.

照常运行配对验收。refusals 下各项允许交叠，只有 group/ 下四项互斥。
按优先次序分别是另有限制、仅独立计时提示限制、仅有上下文和仍缺解释。
缺解释包含模型未覆盖的情况。两边都有核验数据时逐条核对身份。旧档
缺少这项数据时单列，不能当成零拒绝。原有验收计数和线索不被新分类抵消。

### Recovery evidence and refusal context · 回充证据与拒绝上下文

The replay estimate keeps successful deliveries separate from spends. An
automatic strike can leave the timer intact. A witnessed refund adds at most
one missing charge. A reduction advances the running timer. Neither a proc
chance nor a short gap proves a refund. Adjusted estimates alone never grant
eligibility. See [the maintenance notes](MECHANISMS.md) and
`analysis/test/replayRecharge.test.ts` for receipt and ownership requirements.

回放按原样保留成功交付，另算扣次。自动攻击可能不启动独立冷却，单次返还
只补一个缺层，减秒只推进计时。不能凭触发概率或两次成功间隔推断返还。
修正后的估算本身不证明动作可行。具体的回执和归属条件见维护索引与回归测试。

Two optional overlapping diagnostics retain all four groups. `displaySlack`
means ready in the display model with a deadline later than the pre-failure
sample. `sharedChargeContext` identifies a distinct button in the same
charge category recorded after the last spend within a recovery duration.
This is a lead, not another debit. A missing field in an older archive gives
no evidence about sibling presses.

两个可交叠的诊断标记不改四组归类。displaySlack 表示拒绝前一毫秒显示
就绪但尚未到普通计时终点。sharedChargeContext 表示上次使用后、一个
回充时长内有另一个同池按钮的记录。只保留复核线索，不追加扣次。旧档
缺少该字段时无法断言没有同池记录。
The sibling count is a lower bound. It requires an existing same-button
history and a known recovery duration. A first refusal with no such history
is outside this diagnostic. 同池计数只取已有同按钮历史且已知回充时长的样本，
因此是下界，首次使用前的拒绝不在这项诊断范围内。

### Grant and consumption evidence · 套装与消费回执

The offline refusal reader can attach `cooldown.grantContext` to a query
at the millisecond before a refusal. It links a self-applied set aura to a
single later same-pool success and its existing tea receipt. The grant
line and receipt lines are zero-based. The nominal aura expiry and query
time bound the observation. A missing removal does not establish that the
grant remains usable, or exclude simultaneous consumption. This field
does not participate in recovery, availability or refusal classification.

离线拒绝核验在拒绝前一毫秒读取 `cooldown.grantContext`。该字段串联本人
套装光环上身、之后唯一一次同池成功和已有的耗茶回执，记录从零开始的
原始行号、光环标称到期时间与查询时刻。尚未看到套装移除，不能据此认定
仍可使用，也不能排除共同消耗。该字段不参与回充、可用性或拒绝分类。

### Repeated direct-heal casts · 连续直疗读条

A review window can include a direct-heal repeat witness even when the existing
cast inventory folds the second success. Each cast has its own start, success,
and direct heal by the caster on that cast's selected player. A same-millisecond
start and success is insufficient. The second start and the closed evidence
prefix must be inside the window. The witness leaves the original press
inventory, observation timestamps, feasibility samples, and follow-up chains
in place.

同一技能的第二笔成功被旧实按记录折叠时，回顾窗口可附上连续直疗证据。两次施法
各自有起手、成功及由本人给各自选中玩家的直接治疗。同刻起手和成功不足以证明是
独立输入。第二次起手及完成证据全部落在本窗口。原实按、首次观察时间、可用性
采样及后手链沿用原读数。

### Replay recovery witnesses / 回放中的冷却证据

The 71319 estimate distinguishes a witnessed one-charge return (Tactician,
Reaping, Empower Rune Weapon and the two Keg Smash sources), a reset (Grand
Crusader and Breath of Fire), a reduction (Wildfire Infusion), and a cast
that starts no timer. For the last case, Improved Garrote needs the recorded
passive and the owner's timed aura 392401 before the press. The base window
is six seconds. Subterfuge (108208) adds three seconds per recorded rank
(effect 322830, label 2890). Two ranks give twelve seconds. The common
twelve-second display fallback cannot prove either purchase. Refreshes and
indefinite stealth do not extend this window. All four keep the original press,
resource cost, and ordinary clock. A conflicting veto becomes uncertain.
No extra ready button can be inferred from these estimates.

71319 的恢复估算把四类事实分开记录。战术大师、收割、符文武器增效和醉酿投的
两种返还各自最多恢复一层。大十字军和火焰之息按重置处理，野火灌注按减秒处理。
强化锁喉属于本次不启动计时，要求已选天赋且实按前已有本人限时光环 392401。
基础时长为 6 秒。开场记录证实选了诡诈（108208）时，每点延长 3 秒
（效果 322830，标签 2890）。两点为 12 秒。缺少点数证据时，显示层的
12 秒典型值不能延长豁免。刷新和无限期潜行也不延长豁免。
四类规则都保留原实按、资源消耗和普通计时。估算与冷却否决冲突时只撤到未知，
不由此确认技能就绪。

The duration scan now also reports `recordedRanks` per candidate. Each group
counts measured lifetimes by recorded passive rank. The top three durations
are rounded to half seconds. Holder lifetimes without a verified rank, including
older data shards, go to `unrankedLives`. This breakdown preserves the original
cell verdict. Compare it to the build's rank curve before adopting a modifier.

在 `durationTalentScan.ts` 的每条结果里，`recordedRanks` 按实际购买的被动天赋
等级统计光环持续时间。每组列出样本数和按半秒取整后最常见的三个时长。
已知持有但缺少点数的样本（包括旧分片）计入 `unrankedLives`。原来的判定按
施法者和回合统计，保持不变。接入规则前要核对同版等级曲线。旧版 12.1.5 的
缺口清单保留当时的扫描结果，强化锁喉在 12.1.7 已按上述规则接入。

### Missing cast-time modifiers / 补齐读条修正

Use the same live build for the SimC query, the DB2 cache, and the talent
inventory. Keep the two powerWitness cohorts disjoint. The audit file includes
all nominal cast-time, cooldown and power-cost reductions of at least 100%.
Only positive-duration cast-time rows missing from the effect graph qualify
for the additional reader. PvP scaling is applied before classification. The
training set must contain the same ability, owner specialization and adjacent
self-buff removal in at least two archives. Comparison counts are reported
separately. Proximity alone never proves consumption.

SimC 查询、DB2 缓存和天赋清单必须同版，powerWitness 两组归档不能重复。
核查文件列出名义减免至少 100% 的读条、冷却和资源关系。实际读条入口只补充
天赋效果表遗漏、光环有明确时长、计入 PvP 修正后仍然瞬发的普通读条技能。
训练组至少两份归档需要出现同一专精、按钮与相邻的本人光环移除，比较组数量
单列。日志相邻只能作为筛选条件，不能单独证明消耗。

```sh
"$SIMC" 'spell_query=spell.id>0' | gzip > "$QUERY"
python3 packages/analysis/scripts/datagen/actionWindows/refresh.py "$ACTION_INPUTS"
npm run test -w @gladlog/eval -- instantModifiers actionTiming
```

The reader checks a fresh self application, its unchanged lifetime, time
continuity, line ordering, re-entry, removal, death and dispels. A possible
consumer blocks reuse even if the consuming spell has only a partial or
conditional modifier. Examples include Drain Soul under Nightfall and
Cyclone under Owlkin Adept. This timing proof applies only to a new cast.
It does not waive power costs, reset charges, complete a channel, or prove
the effect landed. Verify the generated diff, long-bar counterexamples and
all replay views before admitting a new table.

读数依赖本人新获得的增益、原时长、连续时间、行序、重报、移除、死亡和驱散。
即使其他技能只有部分或有条件的读条修正，也能阻止复用同一个增益。夜幕下的吸魂、
枭兽天赋下的旋风都属于这种情况。瞬发证据只用于新的起手，不能解释为费用豁免、
充能重置、引导完成或效果落地。更新表后要核对生成差异、真实长读条反例与全库回放。

生存猎人月神之赐只在本人选择哨兵及对应天赋、并能匹配敌方玩家新印记时估算野火炸弹回充。狩魂一击需皎月呼唤，爆裂火铳需同时消耗本人利矛之刃。行号、目标、时间和重报窗口分别核验。射击猎人的减秒系数有分歧，保持独立。

For Survival, Moon's Blessing advances the Wildfire Bomb estimate only on a
fresh hostile player mark attributed to a talented hunter. Takedown requires
Lunar Calling. Boomstick also requires a witnessed Tip of the Spear loss.
The Marksmanship coefficient remains unresolved. Neither model establishes
readiness from an estimate.
