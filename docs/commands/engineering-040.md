# 0.4.0 工程验收与问题定位

配合[独立审计说明](claude-040-audit.md)使用。先固定两个提交、对局清单、数据版本、视角、语言和运行参数。所有原始对局、玩家信息、模型回答和逐条追踪都留在私有评测目录。下面从仓库根目录运行，美元符号开头的变量由操作者指定。路径变量均使用绝对路径。分别用 BASE_WORKTREE、NEXT_WORKTREE 指向已安装依赖的两个版本，禁止复用输出目录。

## 先判断改动影响哪一层

```sh
npm run verify:state
npm run state:impact -- "$BASE_SHA"
node scripts/coach-state-retirement.mjs --show
```

[组件清单](../../scripts/coach-state-retirement.json)逐项记录保留理由、删除条件、验证与回退路径。按键、充能、护盾、血量、施法、控制、位置、救援和提示词这九处共享事实，仍要支持历史记录。状态帧与回答各保留独立对照，动作和候选只完成部分替换，桌面报告还有运行时回退。每次删除一条路径，要先用相同视角证明其替代实现没有漏掉事实或错误放行。

- 受击应对读取结构化可用技能，打断后的时间图例使用生产者标记。菜单解析共享同一边界。英文文案解码器只在历史对照测试中保留，生产与评测均不调用。新增业务判断用类型字段或枚举，不要从英语措辞推断状态。
- 静态检查能拦截已列出的字段、导入和常见字符串读法。它无法追踪任意别名或跨函数数据流。旧档兼容、模型自由文本核验和显示文案仍需要语言测试。
- 新机制先写一个真实反例和一个方向相反的对照，保留事件身份、原始行号与时间边界。纯展示变动也要检查中英文的技能名、单位与否定范围。

## 原始日志回归

两个私有目录各放一份相同的 `library.json`，原始文件必须可读。分别用两版的运行器运行。旧版若没有筛选参数，用同一组原始案例 ID 逐一传入 `--only`。比较步骤使用新版。以下各步单独执行。若旧版缺整个运行器或不支持相同判据，将该组标为无法比较。

```sh
cd "$BASE_WORKTREE" || exit 1
node --import tsx packages/eval/scripts/roundState/regressionLibrary.ts run "$BASE_DIR" --raw-only --strict
cd "$NEXT_WORKTREE" || exit 1
node --import tsx packages/eval/scripts/roundState/regressionLibrary.ts run "$NEXT_DIR" --raw-only --strict
node --import tsx packages/eval/scripts/roundState/regressionLibrary.ts compare "$BASE_DIR" "$NEXT_DIR"
```

严格模式仍命中会返回 1。先核对报错、结果文件和分母，不能直接忽略退出码。比较会校验案例和判据，状态有变化返回 2，逐条复查改善和退步。无变化也可能两版都命中。单列证据不足、快照和手动项，禁止用未跑的案例充当通过数。

## 同一批视角的前后对比

每个版本保存一份 UTF-8 JSONL，每行一个视角。`key` 必须在两版稳定且唯一，包含对局、轮次、玩家和语言。`prompt` 原样保存，`promptHash` 为原始字符串的 SHA-256 小写十六进制。新档从对应清单复制 `decisionArchive`，保留空记录。N 取独立冻结清单的视角数，KEY 取要追踪的 key。先对比输入，只有需要考察生成差异时再按审计说明跑模型。

```sh
cd "$BASE_WORKTREE" || exit 1
node --import tsx packages/eval/scripts/coachReplay.ts --mode prompts --structured --expect "$N" --input "$BASE_CAPTURE" > "$BASE_REPORT"
cd "$NEXT_WORKTREE" || exit 1
node --import tsx packages/eval/scripts/coachReplay.ts --mode prompts --structured --expect "$N" --input "$NEXT_CAPTURE" --against "$BASE_REPORT" --trace "$KEY" > "$NEXT_REPORT"
node --import tsx packages/eval/scripts/coachReplay.ts --mode answers --structured --expect "$N" --input "$ANSWER_CAPTURE" --trace "$KEY" > "$ANSWER_REPORT"
```

- 对照报告应由对照版本产生并保留最后一行汇总。旧版缺该格式时，只能用同一回放器对两份历史输入做对比，并注明无法验证旧版回放器行为。默认强制结构化归档。缺档的历史输入只能用 `--mode prompts --legacy` 分组清点菜单，不能从文案推断信号或审核回答。请从原始对局重新采集取代缺档输入。新档会检查删除、改写说明文字后决策语义是否稳定。
- 命令返回 1 时先排查输入或自动检查失败，返回 2 时按差异逐项裁定。追踪从候选身份、事实、证据、未知项一直看到引用和最终输出。首个变化点用于缩小排查范围，根因仍需回到原日志。未知计数只覆盖已建模的证据字段。
- 回答档另带 `matchId` 和 `reply`，其中保留 `promptHash`、原始回答 `raw`、当时实际展示文本 `rendered`。可选的顶层 `usage` 含 `inputTokens`、`outputTokens` 和可选 `costUsd`。在同目录运行记录里注明缓存口径和模型，分开报告有计量与有账单的视角数，缺报价不可当作免费。
- 人工或独立审查结果放在 `reply.review`，用 `outputHash` 绑定完整展示文本的 SHA-256。`items` 每项记录从零开始的展示序号 `index`、事实 `fact`、战术 `tactic`、证据使用 `use` 和可复查的中文依据 `witness`。允许值见[回放器](../../packages/eval/src/ab/coachReplay.ts)。例如确认事实有误可记 `contradicted`，没有证据判断战术就记 `insufficient`。不允许把旧判定套给另一版文案。
- 分开报告引用覆盖率、事实核实率、战术可行性和未审数量。自动检查未报错不能代替独立审查。若做消融，每次只动一个组件，保留未用于调参的对局，并让评审看不到版本。

## 性能复测

```sh
node --import tsx packages/eval/scripts/profilePipeline.ts --manifest "$MANIFEST" --json
npm -w @gladlog/desktop run build
node --import tsx packages/desktop/scripts/openStageProbe.mts "$TEMP_USER_DATA" "$OUTPUT" "$(seq 1 99 | paste -sd, -),0" 1
```

桌面使用独立临时数据副本。关闭应用后，将测试库的 matches 目录和 settings.json 复制到新的空目录 TEMP_USER_DATA，确认正好 100 场且初选第 0 行。输出文件 OUTPUT 放在副本外。末尾两个参数是点击顺序和启动次数。重复打开组可改成 1,2,1,2 和 1，多次启动组改成 1 和 5。每次核对实际打开的身份和完成标记。记录首屏与稳定显示的中位数、P95、最大值，以及渲染进程工作集的起始、采样峰值、系统报告的峰值和末值。命令行按阶段报告 CPU 时间与墙钟时间，RSS 是采样值。区分冷启动、重复打开和并行负载，单次峰值不能证明泄漏。

### 决策归档签名 / Decision archive signatures

v2 用 Ed25519 签署图例之前的对局上下文、候选菜单和关联的结构化证据。验签能发现改写后重算摘要的归档。签名不覆盖图例之后的教练文案和回答，也不能证明原始日志或战术判断正确。缺签名的 v1 必须从原始对局重新生成。只做历史菜单清点时，另存仅含菜单输入的副本，去掉归档和回答，再使用 `--mode prompts --legacy`。不要给历史证据补签。

本机第一次采集时会创建 `~/.gladlog/keys/decision-v2.pem`，也可以通过 `GLADLOG_ARCHIVE_SIGNING_KEY` 指定独立的 Ed25519 私钥 PEM 路径。私钥只留在可信采集端。下面的命令导出默认身份的公钥。通过独立可信渠道把公钥交给复核端，例如 WSL。复核端只配置 `GLADLOG_ARCHIVE_VERIFY_KEY` 指向收到的公钥，不接受归档自带的公钥。两端配置不匹配或私钥丢失时，先核实密钥来源。保留旧公钥以便核验旧批次。

```sh
openssl pkey -in "$HOME/.gladlog/keys/decision-v2.pem" -pubout -out decision-v2.pub
# 复核端 / Verification host
export GLADLOG_ARCHIVE_VERIFY_KEY=/trusted/path/decision-v2.pub
```

Version 2 signs the round context and menu before the legend plus structured entries. It excludes subsequent prose and replies. It authenticates the signer without establishing gameplay truth. Rebuild unsigned v1 captures from source. For inventory only, strip archives and replies from a copy and use `--mode prompts --legacy`. Keep the local or explicitly configured signing key on the capture host. Pin the public key independently on verification hosts and retain it for that batch.
