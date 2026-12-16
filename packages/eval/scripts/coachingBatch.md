# Coaching evidence batches

Internal runbook. Keep all inputs, answers and decisions in the private eval directory.
Start with a frozen production arm containing index.json, prompts and manifests.
Run from the repository root with BASE pointing to that arm and RUN to a new sibling directory.

```sh
batch() {
  node --import tsx packages/eval/scripts/coachingBatch.ts "$1" "$BASE" "$RUN" kick-ownership
}
batch stage
batch check
# Generate both arms for all changed ordinals, then run
batch answers
# Review the shuffled pairs and complete review.json, then run
batch accept
```

- Register one conditional note in analysis/coachingBatches.ts per hypothesis. Use the shared event facts. The optional fourth argument of buildFindingsPrompt lists active batches newest first. It defaults to empty. This path only changes instructions. Rebuild the input corpus separately for changes to upstream facts, eligibility or answer filtering.
- Define the expected improvement, scope, counterexamples and rejection conditions before sampling. For kick-ownership, check whether the player's interrupted cast is described using someone else's offensive cooldown as their own. Count omitted references separately. Check explicit self casts and mixed ownership too.
- Stage makes a new pair and plan.json. Check verifies each prompt, index and manifest against the base and evaluates both with checkMatch. Nonmatching games must remain byte identical.
- Follow docs/commands/eval-ab.md for generation and blinded review. For each changed ordinal and arm, capture responses/NNN.txt including the MATCHID header and responses/NNN.json containing promptHash, responseHash (SHA-256 of the complete UTF-8 files), model and harness (include effort, tools and instruction version). Capture from the generator. These are local integrity checks, not proof of provider identity.
- Answers reruns product interpolation. Inspect lost findings, changed attribution and any new overclaims in the rendered text. Keep the next trial in a fresh directory. Repeat ambiguous improvements on held-out cases. Do not interpret model scores without calibration.
- Copy review-template.json to review.json, record reviewer and a decision with evidence for every changed ordinal. Leave pass false for unresolved cases. Accept recomputes against the same inputs and review. It only validates the recorded sample decisions. It never flips production defaults. Use the accepted treatment as the next baseline after approval.

Keep the original RUN/treatment directory and its sibling plan.json when chaining. The parent check applies to that layout. Renamed snapshots or control directories are treated as independent baselines. A successful accept writes accepted.sha256 for the treatment index, manifests, plan, paired evidence and decisions. Re-run accept to check the source responses again. Generated summary files are disposable.

### Defensive refusals

For `death-attempts`, start from a findings corpus rebuilt with the current producer. Its manifests include one entry per friendly death, even when no refusal was observed. Old manifests without this evidence cannot establish that the window was checked. The batch uses the owner's defensive press evidence only. It cannot establish the intended recipient, action availability or player intent. Review dropped findings separately from visible ones. Check whether a refusal was acknowledged, whether its target was inferred and whether the answer still offers useful guidance.

### Direct external saves / 单目标救援

Build a findings corpus with `GLADLOG_EXTERNAL_WINDOWS=1`, then stage `external-window`. The manifest must account for every external-unused event, including empty lists for unsupported delivery models. Each pre-death half-second sample intersects spell-specific control, cooldown including reaction margin, global cooldown, mana, range and sight. A failed constraint takes precedence over missing evidence. Only six positive readings count as jointly supported. Overlapping restrictions can exceed the number of restricted samples.

用同一批对局检查教练是否把 freeGapS 当成连续可按时间、是否把未知当受阻、是否把一次采样当成必能救下。逐条核对最终展示文本和消失的建议。区域救援不套用单体模型。证据不足、错误归因或建议质量退化时保留未通过状态。此开关只生成评测数据，不改变默认建议。

### Replay a finding / 追踪单局建议

Run from the repository root. Use the original raw archive and a findings arm with a frozen response. For another player, add `--owner GUID`. Keep the output private because it includes player identifiers and model prose.

```sh
node --import tsx packages/eval/scripts/traceFindings.ts --arm "$RUN/treatment" --ordinal 7 --log "$LOG" >trace.json
```

按回合、记录者与分析对象重建候选。每条事件的 `answerIndices` 对应原始回答的零基序号，空数组表示没有引用。分别检查 `evalAudit` 的过滤原因、排序与展示文本，以及带阵容检查的 `desktopBeforeReview`。后者止于桌面首次审计，不包含后续自审、回退或前端本地化。未生成过展示文件时 `verifiedRendered` 为 false，缺失模型回执时 `receipt` 为空。历史证据与当前重新计算的救援条件分列，`windowCheck` 为 drift 时先复核变化。原始死亡行只绑定死亡与救援候选，`lineIndex` 从本回合 rawLines 的 0 开始，仅证明死亡锚点。无直接行证据保留 null。

The command rejects a wrong match, candidate menu drift, mismatched receipts or a changed rendered answer. The log hash covers decoded input lines with a trailing LF per line. The round hash joins the parser's raw round lines with LF. Neither digest describes compressed file bytes.

### Desktop result capture / 桌面最终证据

Without `--desktop SNAPSHOT.json`, `desktopFinal.status` is `not-captured`. An evaluation answer is never promoted to an observed desktop result. Missing manifests yield `windowCheck: unrecorded`. A historical display produced by recursively expanding placeholders may differ from the single product interpolation. The trace stops on that mismatch to preserve the archived evidence.

A private capture pairs the original inputs with the unmodified v2 cache document from that same run. Use these fields in the snapshot.

- `schemaVersion` is 1 for the capture. `cache` is the complete v2 desktop document. `language`, `slotKey` and `selfReviewOn` record the displayed language, active model slot and review setting.
- `identity` contains exactly `matchId`, `owner` (GUID), `roundHash`, `promptHash` and `responseHash`. Use lowercase SHA-256 of the original UTF-8 round text (LF-joined rawLines), prompt and response file (including the MATCHID header). Capture these from the actual inputs. For no-client or no-candidates, omit the response file and use null for responseHash. A cache file alone cannot establish this binding.
- Keep captures private. They can contain session identifiers and player names. Input consistency checks do not authenticate who created the snapshot.

桌面结果按实际槽位、提示版本及自审版本核对。记录初审到终审的删除、修改和保留，以及无候选、无客户端、无效 JSON、空数组回退。自审失败保留初审，成功时用产品规则复核最终正文。仅比较存储的最终建议，不推断未记录的自审原话、深挖结果、前端本地化或屏幕实际曝光。
