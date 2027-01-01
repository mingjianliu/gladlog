// Baseline (zh) dictionary for the `batch.*` namespace: the batch AI
// analysis bar at the top of the match list.
export const zhBatch = {
  "batch.title": "批量 AI 分析",
  "batch.titleHint":
    "默认从最新往旧取 N 场;在下方列表勾选后改为只分析勾选的对局(shuffle 一勾整场 6 盘)。最多三路并行,输出与手动逐场分析一致(含深挖和同水平对比)。通常每场 3 次 AI 调用(分析、深挖、对比),shuffle 每盘 3 次。",
  "batch.empty.selected": "勾选的对局都已分析",
  "batch.empty.recent": "没有未分析的对局",
  "batch.running": "批量分析中 {done}/{total}",
  "batch.cancel": "取消",
  "batch.cancelledPrefix": "已取消:",
  "batch.finishedPrefix": "批量完成:",
  "batch.summary": "成功 {ok} · 跳过 {skipped} · 失败 {failed}",
  // Follows batch.summary, only when there is one to report.
  "batch.summaryCompare": " · 对比未完成 {n} 场",
  "batch.dismissAria": "关闭小结",
  "batch.noData": "技能和天赋数据没有加载成功,这 {n} 场都没有分析。",
  "batch.selected": "已勾选 {n} 场",
  "batch.clearSelection": "清除勾选",
  // Around the number input: "最近 [N] 场".
  "batch.recentBefore": "最近",
  "batch.recentAfter": "场",
  "batch.skip": "跳过已分析",
  "batch.skipHint":
    "勾选(默认):已有分析缓存的对局不重新分析;shuffle 里已分析、但缺深挖或对比的盘会补上。跳过的 2v2 / 3v3 如果缺,打开它的 AI 分析页时会自动补,每样通常 1 次 AI 调用。取消勾选:重新分析并覆盖旧结果(与单场面板的「重新分析」一致);你自己正在分析的对局,批量会等它做完。",
  "batch.startSelected": "分析勾选的 {n} 场",
  "batch.start": "开始",
};
