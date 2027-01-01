# 菜单与位移检查的核对范围

B1 基线为 9120070adacaa125719bbeee3b0aac35901b68b5。以下是拟议范围，非实施结果。编号沿用原审计序号，行号指冻结头 packages/eval/src/quality/promptQualityCheck.ts。九门共七种菜单 type，另有一类 STAYED IN 位移行。首串沿用 B1 两种菜单中的 kick-eaten，另补 missed-sync-window。首串补项不计作第十道迁移门。

## 目标一　声明关系

|编号和门|主行及旁证|管|不管或证据边界|
|---|---|---|---|
|54 checkKickEatenCancelsCoverCastStopped L4907|kick-eaten、[CAST STOPPED]|yourCancels 读作非负整数，同局一致，不低于明确读条中止、未被踢且无邻近控制、沉默或击退的合格行数。区分没印台账与印了零|不把可见行数当总数，不由中止推断骗踢意图，不从缺失的进度重算中位数|
|99 checkCdHoardedOwnerFree L8574|cd-hoarded、单位表、菜单 units|ownerCc 与 ownerFreeS 成对，反应下限 ≤ 可操作秒数 ≤ 实际窗，分段时 0 ≤ 最长段 < 总量。核 owner、crisisUnit、own 与单位顺序及名单|不把所有控制都当作无法按键，不从控制行重算特殊技能可用时长，不重判是否应交技能|
|100 checkCdHoardedAttemptInWindow L8633|cd-hoarded、菜单时刻、可用的本人 [DEATH] 和 [MATCH END]|attemptedAt 单点或首末偏移、先后次序、最末不超有效窗，区分明确截短与生产端默认窗。死亡与回合末只约束可证的上界|允许生产端合法的负偏移，不由缺拒按流水断言没有尝试，不反推精确毫秒|
|104 checkKickEatenKickSilence L8922|kick-eaten、单位表、[SILENCE]、对应 [KICK]|按本人、同技能、踢当秒或下一秒双向核 kickSilence 有无和可比时长，含回合截断。取同一事件，不拼两条|徽章提前解除时只核可证关系，不从被截断时长反推原时长。不拿锁系时长代替沉默|
|109 checkStayedInForcedMove L9272|STAYED IN 下含 you moved 的 [* burst] 区间行、本人名单、[GRIP]|本人已命中的拉拽与区间内归因双向对应，所有列名强制位移在左闭右开区间，yourself 与强制位移互斥|未命中和他人拉拽不计，不由缺独立击退行否定击退，不复算位移码数|
|110 checkKickPriorityRefConsistency L9318|kick-priority-missed、kick-priority-team、单位表、菜单头、lookupKickPriorityPrior|两型分别核样本可用性、完成与打断两侧样本量、死亡率及 refContrast 对应关系。healer 与 units、t 与菜单时刻一致|不重算先验或推导因果；不从不完整位置、可用性或治疗流水判谁一定能踢，表中死亡率不是本局死亡|
|111 checkBacklashRefConsistency L9355|backlash-dispel、backlash-dispel-window、菜单头、名单、lookupBacklashPrior 和 lookupBacklashWorth|按行型和生产分支核 refKey、reason、样本门槛和应印的全部表值。核 target 与 units、t 与菜单时刻|不重算先验，不互借实际驱散和机会窗的字段，不从先验推断本局免疫或伤害|
|112 checkBacklashDispelWasPressed L9451|仅 backlash-dispel、[CLEANSE]、[MINOR DISPELS]|同秒同 debuff 有实际驱散，展开多效果及合并条目，能识别主体和目标时同一事件核对|不要求机会窗有按键，不把被动移除当按键，不为折叠行补造未印身份|
|115 checkCdWasteReadScope L9831|cd-waste、[MATCH END]、名单和菜单 units|readTo 与 logRanTo 成对，区分死亡截断、离场和正常结束，读到秒与回合末相符，日志终点不早于读取点且与明示终点一致。核 unit 与 units|离场未印精确日志终点不猜，整局项目不以 t=0 当施法时刻。共享冷却池另有门|

生产依据在 packages/analysis/src/analysis 下。candidateFindings.ts:558、2228、2699、2779，kickPressure.ts:84、256–265，candidates/cooldownTiming.ts:2695、2960–3005，candidates/kickPriority.ts:933、1073，candidates/backlashDispel.ts:683、773。109 沿用 forcedDisplacement.ts 的区间约定。迁移前用实际生产样本核定条件分支，不以单个样本设必填规则。

## 首串甲类及边界

- kick-eaten 的 ourDeathUnit、ourDeathT、theirDeathUnit、theirDeathT 按阵营成对核对名单、[DEATH]、[MATCH END]。沿用 kickPressure.ts 的首次死亡口径，起点为踢，终点为锁结束加 KICK_OUTCOME_S（当前 5 秒）。在证据完整且顺序可分时查整对漏印。同秒多死、精度损失和截断单列，不从整秒猜毫秒。kickSilence 归 104。
- interrupted、kick、source 已由 B1 checkKickEatenRangeFacts 核同一受害者、同秒同一条 [KICK]、名单和宠物后缀。保留回归，不重复计覆盖。ourLow*、theirLow* 为乙类，等分析端槽值共享谓词对齐。射程、距离、低血采样、引导、爆发台账、最近打断者均不扩。

### missed-sync-window 七键

|键|管|不管|
|---|---|---|
|alsoHeldAt|后续所列时刻能配到敌方治疗的控制，双治疗按实际记录配对|不要求后续目标固定为第一次的治疗，不把所有后续控制都当作漏掉的窗口|
|alsoHeldSetupBy|时刻属于 alsoHeldAt，所称本人施放的技能与对应控制行施法者一致|不把反射当作本人施放，不把队友施放拼进本人名下|
|ownerFollowUpCc|同一治疗后续控制的本人身份、技能和可比时间范围|不从整秒反推精确小数|
|enteredNextLock|可见技能、出手时刻与随后一段治疗控制的时间和控制名相符|允许生产端定义的提前出手或效果延续，不从缺行推断未按|
|pressedAfter|列出的技能归属与可见按键的时刻相容|不从整秒反推精确小数，不从缺行推断未按，也不从按键推断一定生效|
|endedBy|明确印出的破控者、命中技能、徽章与对应解除记录一致，保留回合截断检查|不从前序伤害推断破控归因|
|dr|只比同一控制的 [CC ON ENEMY] 明示档位。连锁取匹配首环|不重算 DR，不把无标记解释为 Full，不借用其他控制的档位|

全表适用两条边界。**不从整秒反推精确小数。不从缺行推断未按。** 旁证不完整须单列，明确记录缺哪一项，不能用作已判。保留生产端的即时读数。backlash 两型的 targetHpPct 取决策瞬间。涉及按键行和 [UNNECESSARY … at N% HP] 时沿用分析端的 PRESS_HP_LINE_TAGS 和共享谓词，不改读格点。

## 目标二及验证

每门每行型逐键列出生产全集、核对关系、旁证完整性、读者影响、换值、改数、删除的目标门与完整检查分母。109 按生产端印出的区间、移动主体、码数、限定词和逐项位移类型及时刻列栏，不虚构菜单键。甲类只纳入有完整旁证且会造成玩家身份、死亡或时刻错误断言的关系。其他项如实登记，不设覆盖率门槛。

声明关系须有合法、违规和格式变异对照，保留原报警，生产往返与解析数、应判未判零断言、键同源及稀有分支均需验证。公开和固定样本分别记数。在同配置同范围下比较改前改后警告，净增必须为零，不抬高上限，不加抑制，不靠无关修改抵数。第 110 和 111 门逐对象比较旧门读旧输出、新门读新输出、新门读旧输出。保留既有报警，新增或消失逐条归因。
