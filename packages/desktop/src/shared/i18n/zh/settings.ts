// Baseline (zh) dictionary for the `settings.*` namespace (settings page and
// the first-run language picker).
export const zhSettings = {
  "settings.group.general": "通用",
  // Each side holds its own language's word; the bilingual
  // "语言 / Language" label is composed from both dictionaries (bilingual()).
  "settings.language.label": "语言",
  "settings.language.hint": "界面和 AI 回复都用这个语言,点击即生效",
  "settings.language.saved": "语言已切换",
  // The language's own name (endonym): rendered via translate(l, …) so each
  // option shows in its own language whatever the current UI language is.
  "settings.language.endonym": "中文",
  "settings.language.pickerTitle": "选择语言",
  "settings.language.pickerHint": "以后可以在设置页最上面修改",
  "settings.language.saveFailed": "语言设置没能保存,只在本次运行有效",
  "settings.language.pickerSaveFailed":
    "语言设置没能保存。再选一次即可进入，只在本次运行有效",
  "settings.title": "设置",
  "settings.loading": "加载中…",
  "settings.chooseFolder": "选择目录…",
  "settings.toggle.enable": "启用",
  // state shown beside each on/off button (the button names the action)
  "settings.state.on": "已开",
  "settings.state.off": "未开",
  "settings.toggle.disable": "停用",
  "settings.toggle.turnOn": "开启",
  "settings.toggle.turnOff": "关闭",
  "settings.key.set": "已设置",
  "settings.key.replacePlaceholder": "输入以更换",
  "settings.key.cleared": "已清除 key",
  "settings.key.clear": "清除",
  "settings.group.game": "游戏",
  "settings.group.ui": "界面",
  "settings.group.ai": "AI 分析",
  "settings.group.recording": "对局录像(OBS)",
  "settings.group.about": "关于",
  "settings.group.storage":
    "存储",
  "settings.storage.note":
    "只清理应用能自己重建的数据:单排对局的逐轮索引。原始战斗日志、对局、分析结果、你的标记和教练对话永远不动。",
  "settings.storage.check":
    "检查",
  "settings.storage.summary":
    "对局库共 {total},其中原始战斗日志 {raw}(始终保留)。可释放:{free}({n} 个文件)。",
  "settings.storage.run":
    "释放 {free}",
  "settings.storage.done":
    "已释放 {freed}({n} 个文件)。",
  "settings.storage.nothing":
    "没有可清理的内容。",
  "settings.storage.failed":
    "清理没能完成;没有删掉任何不能重建的东西。",
  "settings.wowDir.label": "WoW 目录",
  "settings.wowDir.unset": "未设置 —— 选择后自动开始监控战斗日志",
  "settings.history.label": "历史日志",
  "settings.history.note": "重复导入按场次自动去重",
  "settings.uiZoom.label": "界面缩放",
  "settings.uiZoom.hint": "文字与布局同比放大,点击即生效,无需重启。",
  "settings.uiZoom.note": "文字与布局同比放大,4K/高分屏按需调大",
  "settings.uiZoom.saved": "界面缩放已保存",
  "settings.anthropicKey.unset": "未设置(没有 key 时分析走确定性回退)",
  "settings.anthropicKey.saved": "API key 已保存",
  "settings.anthropicKey.guideTitle":
    "如何获取 Anthropic API key",
  "settings.anthropicKey.guide1":
    "登录 console.anthropic.com(没有账号先注册)。",
  "settings.anthropicKey.guide2":
    "在 API Keys 里新建一个 key;控制台提示时在 Billing 里充值。",
  "settings.anthropicKey.guide3":
    "把 key 粘到上面并点「保存」。key 只存在这台电脑上(系统支持时由钥匙串加密)。",
  "settings.anthropicKey.guideOpen":
    "打开 Anthropic 控制台",
  "settings.anthropicKey.guideAlt":
    "没有 key?也可以用本地 CLI 后端(Claude CLI、Codex、agy、CodeBuddy):在「后端」里选。",
  "settings.deepseekKey.unset":
    "未设置(没有 key 时分析走确定性回退;数据会发送到 api.deepseek.com)",
  "settings.deepseekKey.saveAria": "保存 DeepSeek key",
  "settings.deepseekKey.saved": "DeepSeek key 已保存",
  "settings.openaiKey.unset":
    "未设置(没有 key 时分析走确定性回退;数据会发送到 api.openai.com)",
  "settings.openaiKey.saveAria": "保存 OpenAI key",
  "settings.openaiKey.saved": "OpenAI key 已保存",
  "settings.backend.label": "后端",
  "settings.backend.aria": "AI 后端",
  "settings.backend.saved": "后端已切换",
  "settings.backend.claudeCli": "Claude CLI(本地)",
  "settings.backend.agy": "agy / Gemini(本地)",
  "settings.backend.codex": "Codex(本地)",
  "settings.backend.codebuddy": "CodeBuddy CLI(本地)",
  "settings.backend.note":
    "CLI 后端使用本机已安装的工具和登录状态。所选服务商会处理对局摘要。",
  "settings.model.label": "模型",
  "settings.model.saved": "模型已保存",
  // Model option labels that carry a translatable note (shared/aiModels.ts).
  "settings.model.option.hy3": "Hy3(免费)",
  "settings.model.option.glm5vTurbo": "GLM-5v-Turbo(x0.71,视觉)",
  "settings.model.option.deepseekV4Flash": "DeepSeek-V4-Flash(x0.17,快)",
  "settings.command.label": "命令路径",
  "settings.command.placeholderAgy":
    "留空自动检测;或填 agy 可执行文件完整路径(.mjs 走旧包装脚本)",
  "settings.command.placeholder": "留空自动检测;或填 {tool} 可执行文件完整路径",
  "settings.command.saved": "命令路径已保存",
  "settings.command.codexLogin":
    "安装 Codex CLI 后，在终端运行 codex login 并用 ChatGPT 账号登录。",
  "settings.command.detected": "已检测到:{path}",
  "settings.command.notDetected":
    "未检测到 {tool},请安装后重开设置页,或填写完整路径",
  "settings.autoAnalyze.label": "自动分析新对局",
  "settings.autoAnalyze.note":
    "实时监听到新对局入库后,自动用当前默认模型分析(历史导入不触发)。通常每场 3 次 AI 调用(分析、深挖、对比),shuffle 每盘 3 次。",
  "settings.autoAnalyze.offSaved": "已停用自动分析",
  "settings.autoAnalyze.onSaved": "已启用自动分析",
  "settings.selfReview.label": "AI 自查",
  "settings.selfReview.note":
    "分析出结果后,让同一个模型对照本场数据再核对一遍:改正或删掉没有依据的说法,不新增结论。每次分析多一次 AI 调用,用量约翻倍,多等 1–2 分钟。离线实测(Opus,51 场):说错的句子少约三分之二。默认关闭;切换后已分析的对局需要重新分析。",
  "settings.selfReview.offSaved": "已关闭 AI 自查",
  "settings.selfReview.onSaved": "已开启 AI 自查",
  "settings.version.label": "版本",
  "settings.update.label": "更新",
  "settings.update.unavailable": "此环境不提供自动更新",
  "settings.update.checking": "检查中…",
  "settings.update.check": "检查更新",
  "settings.update.schedule":
    "启动 {delayS} 秒后检查一次,之后每 {hours} 小时一次;下载在后台进行,退出时安装。",
  "settings.autoCheck.label": "自动检查更新",
  "settings.autoCheck.offSaved": "已停用自动检查",
  "settings.autoCheck.onSaved": "已启用自动检查",
};
