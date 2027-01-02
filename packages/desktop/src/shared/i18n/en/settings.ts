import type { MessageParams } from "../index";

// English dictionary for the `settings.*` namespace. Must mirror
// zh/settings.ts key-for-key (enforced by `satisfies Messages` in en/index.ts).
export const enSettings = {
  "settings.group.general": "General",
  "settings.language.label": "Language",
  "settings.language.hint":
    "Used for the interface and AI replies; takes effect immediately",
  "settings.language.saved": "Language changed",
  "settings.language.endonym": "English",
  "settings.language.pickerTitle": "Choose language",
  "settings.language.pickerHint":
    "You can change this later at the top of Settings",
  "settings.language.saveFailed":
    "Couldn't save the language setting; it applies to this session only",
  "settings.language.pickerSaveFailed":
    "Couldn't save the language setting. Pick again to continue; it will apply to this session only.",
  "settings.title": "Settings",
  "settings.loading": "Loading…",
  "settings.chooseFolder": "Choose folder…",
  "settings.toggle.enable": "Turn on",
  // state shown beside each on/off button (the button names the action)
  "settings.state.on": "On",
  "settings.state.off": "Off",
  "settings.toggle.disable": "Turn off",
  "settings.toggle.turnOn": "Turn on",
  "settings.toggle.turnOff": "Turn off",
  "settings.key.set": "Set",
  "settings.key.replacePlaceholder": "Type to replace",
  "settings.key.cleared": "Key cleared",
  "settings.key.clear": "Clear",
  "settings.group.game": "Game",
  "settings.group.ui": "Interface",
  "settings.group.ai": "AI analysis",
  "settings.group.recording": "Match recording (OBS)",
  "settings.group.about": "About",
  "settings.group.storage":
    "Storage",
  "settings.storage.note":
    "Clears only data the app can rebuild: the per-round indexes of Solo Shuffle matches. Raw combat logs, matches, analyses, your flags and coach chats are never touched.",
  "settings.storage.check":
    "Check",
  "settings.storage.summary":
    "Match library {total}, of which raw combat logs {raw} (always kept). Can be freed: {free} ({n} files).",
  "settings.storage.run":
    "Free up {free}",
  "settings.storage.done":
    "Freed {freed} ({n} files).",
  "settings.storage.nothing":
    "Nothing to clear.",
  "settings.storage.failed":
    "The cleanup could not run; nothing was removed that it could not rebuild.",
  "settings.wowDir.label": "WoW folder",
  "settings.wowDir.unset":
    "Not set: choose it and the combat log is watched automatically",
  "settings.history.label": "Historical logs",
  "settings.history.note": "Re-importing skips matches already imported",
  "settings.uiZoom.label": "UI zoom",
  "settings.uiZoom.hint":
    "Scales text and layout together; takes effect on click, no restart needed.",
  "settings.uiZoom.note":
    "Scales text and layout together; raise it on 4K / high-DPI screens",
  "settings.uiZoom.saved": "UI zoom saved",
  "settings.anthropicKey.unset":
    "Not set (without a key, analysis uses the deterministic fallback)",
  "settings.anthropicKey.saved": "API key saved",
  "settings.anthropicKey.guideTitle":
    "How to get an Anthropic API key",
  "settings.anthropicKey.guide1":
    "Sign in at console.anthropic.com (create an account if you have none).",
  "settings.anthropicKey.guide2":
    "Under API Keys, create a key; add credits under Billing if the console asks.",
  "settings.anthropicKey.guide3":
    "Paste the key above and click Save. It is stored only on this computer, encrypted with your system's keychain where available.",
  "settings.anthropicKey.guideOpen":
    "Open the Anthropic console",
  "settings.anthropicKey.guideAlt":
    "No key? A local CLI backend (Claude CLI, Codex, agy, CodeBuddy) works too: pick it under Backend.",
  "settings.deepseekKey.unset":
    "Not set (without a key, analysis uses the deterministic fallback; data is sent to api.deepseek.com)",
  "settings.deepseekKey.saveAria": "Save DeepSeek key",
  "settings.deepseekKey.saved": "DeepSeek key saved",
  "settings.openaiKey.unset":
    "Not set (without a key, analysis uses the deterministic fallback; data is sent to api.openai.com)",
  "settings.openaiKey.saveAria": "Save OpenAI key",
  "settings.openaiKey.saved": "OpenAI key saved",
  "settings.backend.label": "Backend",
  "settings.backend.aria": "AI backend",
  "settings.backend.saved": "Backend switched",
  "settings.backend.claudeCli": "Claude CLI (local)",
  "settings.backend.agy": "agy / Gemini (local)",
  "settings.backend.codex": "Codex (local)",
  "settings.backend.codebuddy": "CodeBuddy CLI (local)",
  "settings.backend.note":
    "CLI backends use the installed tool and its sign-in. The selected provider processes the match summary.",
  "settings.model.label": "Model",
  "settings.model.saved": "Model saved",
  "settings.model.option.hy3": "Hy3 (free)",
  "settings.model.option.glm5vTurbo": "GLM-5v-Turbo (x0.71, vision)",
  "settings.model.option.deepseekV4Flash": "DeepSeek-V4-Flash (x0.17, fast)",
  "settings.command.label": "Command path",
  "settings.command.placeholderAgy":
    "Leave empty to auto-detect, or enter the full path to the agy executable (.mjs uses the old wrapper script)",
  "settings.command.placeholder":
    "Leave empty to auto-detect, or enter the full path to the {tool} executable",
  "settings.command.saved": "Command path saved",
  "settings.command.codexLogin":
    "Install Codex CLI and run codex login in a terminal to sign in with ChatGPT.",
  "settings.command.detected": "Detected: {path}",
  "settings.command.notDetected":
    "{tool} not found; install it and reopen Settings, or enter the full path",
  "settings.autoAnalyze.label": "Auto-analyze new matches",
  "settings.autoAnalyze.note":
    "When a new live match is stored, analyze it automatically with the current default model (imported logs don't trigger it). Usually 3 AI calls per match (analysis, deep dive, comparison); for a shuffle, 3 per round.",
  "settings.autoAnalyze.offSaved": "Auto-analysis turned off",
  "settings.autoAnalyze.onSaved": "Auto-analysis turned on",
  "settings.selfReview.label": "AI self-review",
  "settings.selfReview.note":
    "After an analysis, the same model checks it once more against this match's data: it corrects or removes claims the data does not support and adds no new conclusions. Each analysis makes one more AI call: roughly double the usage and 1–2 minutes longer. Offline test (Opus, 51 matches): about two-thirds fewer wrong sentences. Off by default; after switching it, already-analyzed matches need to be analyzed again.",
  "settings.selfReview.offSaved": "AI self-review turned off",
  "settings.selfReview.onSaved": "AI self-review turned on",
  "settings.version.label": "Version",
  "settings.update.label": "Updates",
  "settings.update.unavailable": "Auto-update is not available here",
  "settings.update.checking": "Checking…",
  "settings.update.check": "Check for updates",
  "settings.update.schedule": (p: MessageParams) =>
    `Checks once ${p.delayS} ${Number(p.delayS) === 1 ? "second" : "seconds"} after launch, then every ${Number(p.hours) === 1 ? "hour" : `${p.hours} hours`}; downloads run in the background and install when you quit.`,
  "settings.autoCheck.label": "Check for updates automatically",
  "settings.autoCheck.offSaved": "Automatic checks turned off",
  "settings.autoCheck.onSaved": "Automatic checks turned on",
};
