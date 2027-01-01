import type { MessageParams } from "../index";

// Baseline (zh) dictionary for the `errors.*` namespace: error text the main
// process hands to the renderer (thrown AI-client errors, recorder status,
// update state, OBS auto-config hints).
const detailZh = (p: MessageParams): string => {
  const parts = [
    p.exit === undefined ? "" : `退出码 ${p.exit}`,
    p.version === undefined ? "" : `版本 ${p.version}`,
  ].filter(Boolean);
  return parts.length > 0 ? `(${parts.join(",")})` : "";
};

const CLI_LOGIN: Record<string, string> = {
  claude: "claude auth login",
  codex: "codex login",
};

export const zhErrors = {
  // What a failed AI call shows (main/aiErrors.ts). Fixed text: only a tool
  // name, a number or a version goes in, never the backend's own words.
  "errors.ai.public.notLoggedIn": (p: MessageParams) =>
    `${p.tool} 没有登录,或登录已过期。请在终端运行 ${CLI_LOGIN[p.tool] ?? p.tool} 登录,再重试。`,
  "errors.ai.public.keyRejected":
    "API key 不对或没有权限。请到 设置 → AI 分析 检查 key。",
  "errors.ai.public.quota":
    "AI 后端的额度用完了,或请求太频繁。请等额度恢复后重试,也可以换一个模型或后端。",
  // appended to the line above it
  "errors.ai.public.quotaBack": "额度预计 {time} 恢复。",
  "errors.ai.public.cliFailed": (p: MessageParams) =>
    `${p.tool} 运行出错${detailZh(p)}。请在终端里运行一次 ${p.tool},确认它能正常回答,再重试。`,
  "errors.ai.public.unsafeArg":
    "命令行参数里有 Windows 不能安全处理的字符(多半来自用户名或临时目录的路径),所以没有运行。请换用 API 后端。",
  "errors.ai.public.modelUnavailable":
    "当前账户用不了选中的模型。请到 设置 → AI 分析 换一个模型。",
  "errors.ai.public.timeout":
    "AI 后端太久没有给出完整回答,已停止等待。请重试,也可以换一个更快的模型。",
  "errors.ai.public.cutOff": "AI 后端中途断开,回答不完整。请重试。",
  "errors.ai.public.busy": "AI 服务暂时不可用或太忙。请过一会儿重试。",
  "errors.ai.public.network": "连不上 AI 服务。请检查网络或代理,再重试。",
  "errors.ai.public.rejected":
    "AI 服务拒绝了这次请求(状态码 {status})。请重试,也可以换一个模型或后端。",
  "errors.ai.public.noCorpus":
    "没有载入高手参照数据,暂时不能对比。请重启应用后再试。",
  "errors.ai.public.unknown":
    "这次没有完成,原因不明。请重试;还是不行的话,点「报告问题」生成报告包,里面有完整的错误记录。",
  "errors.ai.nodeNotFound":
    "未检测到 node(.mjs 包装脚本模式需要 Node.js):请安装 Node.js,或清空命令路径改用自动检测的 agy 直调",
  "errors.ai.cliNotFound":
    "未检测到 {tool} 命令:请先安装,或在 设置 → AI 分析 → 命令路径 填写完整路径",
  "errors.ai.versionDetected": "检测到的 {tool} 版本 {version}",
  "errors.ai.versionProbeFailed": "版本探测失败",
  "errors.ai.versionHint": "{message}({hint},可能版本不兼容)",
  "errors.ai.agyPromptTooLong":
    "agy 后端经命令行传入 prompt,本次 {length} 字符超出 Windows 命令行上限(约 32K):请改用 Claude CLI 或 Anthropic API 后端",
  "errors.ai.agyTimeout": "agy 等待完整回复超时。",
  "errors.ai.claudeLogin": "{reason} 请运行 claude auth login 重新登录。",
  "errors.ai.agyStatus": "agy 返回 status={status}",
  "errors.ai.cmdMetachar":
    "内部错误:传给 {file}(经 cmd.exe 执行的 .cmd/.bat)的参数含 cmd.exe 元字符(& | ^ % < > 之一)——cmd.exe 重新解析 argv 时会把它当命令 语法而非字面文本,已拒绝执行。这类内容必须先落盘,argv 只传文件路径。",
  "errors.ai.cmdUnbalancedQuote":
    "内部错误:传给 {file}(经 cmd.exe 执行的 .cmd/.bat)的参数含不平衡的 双引号——cmd.exe 重新解析时会让后续参数边界整体错位,已拒绝执行。",
  "errors.deepseek.timeout": "DeepSeek 超时:请求整体超过 {seconds}s 未完成",
  "errors.deepseek.stallConnect":
    "DeepSeek 流停滞:连接阶段超过 {seconds}s 未收到响应",
  "errors.deepseek.stallStream": "DeepSeek 流停滞:超过 {seconds}s 未收到新数据",
  "errors.deepseek.earlyEnd":
    "DeepSeek 流异常提前结束(未收到 [DONE]):服务端提前断连,输出可能被截断,已按失败处理",
  "errors.chat.seedNoSession": "播种未捕获到会话 id",
  "errors.obs.authUnknown":
    "OBS 鉴权状态未知(配置字段缺失或格式有变),可能需要密码;已尝试携带读到的密码连接",
  "errors.update.installerDidNotTakeOver":
    "更新安装器未能接管,请手动退出 gladlog 后重新打开",
  "errors.recorder.obsNotInstalled":
    "OBS 未安装 —— 请在设置页点击「下载并启用」",
  "errors.recorder.managedNotReady": "managed backend 未就绪",
  "errors.obs.timeout": "{label} 超时({ms}ms)",
  "errors.obs.bmpInvalid": "不是有效的 BMP(缺 'BM' 幻数或文件过短)",
  "errors.obs.bmpUnsupported":
    "不支持的 BMP 格式(bitCount={bitCount}, compression={compression});captureProbe 只请求 24bpp 无压缩",
  "errors.obs.requestNotConnected": "{req} 失败: 未连接",
  "errors.obs.requestFailed": "{req} 失败: {error}",
  "errors.obs.ensureProcessFailed": "ensureProcess 失败: {error}",
  "errors.obs.connectFailed": "连接失败: {error}",
  "errors.obs.notReady": "OBS 在 {seconds}s 内没有就绪: {error}",
  "errors.obs.recordNotStarted":
    "OBS 没有真正开始录制(StartRecord 已返回,但 GetRecordStatus 报告输出未激活)——多半是输出启动失败(编码器/录制目录/磁盘),OBS 日志里有确切原因",
  "errors.obs.firstChunkUnknown":
    "首个分片路径未知:STARTED 事件未带 outputPath 且 {dir} 下没有本次录制写出的 mp4 文件",
  "errors.obs.splitNotConnected": "splitChunk: 未连接",
  "errors.obs.splitTimeout":
    "SplitRecordFile: 等待 RecordFileChanged 超时({ms}ms)",
  "errors.obs.disconnectFailed": "disconnect 失败: {error}",
  "errors.obs.probeNotConnected": "captureProbe: 未连接",
  "errors.obs.probeDecodeFailed": "captureProbe: 读取/解码截图失败: {error}",
  "errors.obs.portableOff": "OBS 便携模式未生效({line});检查 portable_mode.txt",
  "errors.obs.noLog":
    "OBS 未产出日志(spawn 后 {ms}ms 内 {dir} 下没有出现新文件)",
  "errors.obs.readyTimeout": "OBS 就绪超时({ms}ms)。新日志尾部 {n} 行:\n{tail}",
  "errors.obs.exited":
    "OBS 进程已退出(code={code}, signal={signal})且未确认就绪",
  "errors.obs.spawnFailed":
    "OBS 进程 spawn 失败(不是连不上,是根本没起来):{error}",
};
