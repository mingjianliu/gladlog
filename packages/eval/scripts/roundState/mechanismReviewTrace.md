# 对局事实追踪 / Round fact tracing

从仓库根目录读取已完成的 `auditSystem` 目录。保留采集时的时区、原始日志路径和 `cache`。新版读取器复算旧产物时，结果差异需要复核。工具不调用模型，不写入审计目录。

From the repository root, point the reader at a completed audit with its original log paths, timezone and cache. The current checkout checks the recorded revision. Differences across revisions need review. No model calls or writes to the audit directory.

```sh
trace=packages/eval/scripts/roundState/mechanismReviewTrace.ts
node --import tsx "$trace" "$AUDIT_ROOT" --verify --jobs 4 > trace-check.json
node --import tsx "$trace" "$AUDIT_ROOT" --start 1796086846012 --anchor 118000 --spell 124682
```

`--verify` 逐档检查输入哈希、缓存、视角身份、桌面产物摘要及计数，再回到原始对局检查来源。省略 `--jobs` 会串行运行。核对失败或查询无匹配时退出码非零。并行执行时只读最后的汇总结果。

Verification checks archive and cache hashes, viewpoint identity, product digests and totals, then resolves evidence against the raw rounds. Omit `--jobs` for serial verification. A failed check or empty selection returns a nonzero status. Read the aggregate when running workers.

`--start` 是视角起点的毫秒时间戳。按需增加 `--actor GUID`、`--target GUID`、`--spell ID`（移动用 `move`）、`--anchor`（相对起点的毫秒数）。锚点对动作匹配窗口、对冷却区间匹配包含该时刻的区间、对生命或位置匹配采样时刻。清除过滤条件可见整个视角的审计发现。查询的 `counts` 包含匹配视角的所有校验，`matches` 只展示所选事实。

Select a viewpoint by start epoch in milliseconds. Optional filters identify the actor, target, spell (or `move`) and offset from round start in milliseconds. The offset selects a window anchor, a recast interval containing that instant or an exact sample. Omit filters to include findings. Counts cover whole viewpoints, even when only selected facts are displayed.

- `snapshotMs` 是模型取样时刻，`firstObservedMs` 才是首次实际按键。条件满足不能证明能救活。选中目标与实际受益者可能不同。
  The sampled slot and first observed button are distinct. Feasibility does not guarantee a save. Selection does not prove receipt.
- `rows.line` 是本轮原始行的零基序号。普通 `L` 引用从零计，开门/阵容相对引用从一计。引用次数包含重复。无行号约束单列，时间标记、配置表和推导值不充当原始行。
  Resolved rows use zero-based indices within a round. Opening and roster tokens are originally one-based. Reference totals include repeated uses. Timestamps, tables and deductions are not raw records.
- `roster-relative-line` 核对行动者，`ally-relative-line` 核对救援目标。`spiral-relative-line` 和 `concentration-relative-line` 分别核对同队的时间螺旋和专注光环来源，并要求引用该来源给行动者施加对应光环的原始行。
  The roster reference identifies the actor and the ally reference identifies the rescue target. Time Spiral and Concentration Aura provider references require a teammate on the opening roster and a cited application from that teammate to the actor.
- `candidateRulesFromCurrentCheckout` 列出当前注册表的候选关系。区间支持两次使用的时间差，无法单独确认重置机制。消费者只展示审计代码中可核实的关系。产品摘要无法证明某项动作已被写入桌面或 Prompt。
  Registry entries are current candidate rules. A recast interval alone cannot identify a reset. Consumer names describe verified audit paths. Hashes do not show that an action reached a product surface.
- 请将结果保存在私有目录，输出可能包含角色标识和本地证据引用。
  Keep reports private. They may contain player identifiers and local evidence references.
