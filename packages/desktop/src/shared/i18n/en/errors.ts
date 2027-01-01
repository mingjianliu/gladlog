import type { MessageParams } from "../index";

// English dictionary for the `errors.*` namespace. Must mirror zh/errors.ts
// key-for-key (enforced by `satisfies Messages` in en/index.ts).
const CLI_LOGIN: Record<string, string> = {
  claude: "claude auth login",
  codex: "codex login",
};

const detailEn = (p: MessageParams): string => {
  const parts = [
    p.exit === undefined ? "" : `exit code ${p.exit}`,
    p.version === undefined ? "" : `version ${p.version}`,
  ].filter(Boolean);
  return parts.length > 0 ? ` (${parts.join(", ")})` : "";
};

export const enErrors = {
  "errors.ai.public.notLoggedIn": (p: MessageParams) =>
    `${p.tool} is not signed in, or the sign-in has expired. Run ${CLI_LOGIN[p.tool] ?? p.tool} in a terminal to sign in, then try again.`,
  "errors.ai.public.keyRejected":
    "The API key is wrong or lacks permission. Check it under Settings → AI analysis.",
  "errors.ai.public.quota":
    "The AI backend is out of quota, or requests are too frequent. Try again once the quota is back, or switch model or backend.",
  // appended to the line above it
  "errors.ai.public.quotaBack": " The quota should be back {time}.",
  "errors.ai.public.cliFailed": (p: MessageParams) =>
    `${p.tool} failed${detailEn(p)}. Run ${p.tool} once in a terminal to check that it answers, then try again.`,
  "errors.ai.public.unsafeArg":
    "A command-line argument contains a character Windows cannot handle safely (most likely from the user name or the temp folder path), so nothing was run. Switch to an API backend.",
  "errors.ai.public.modelUnavailable":
    "This account cannot use the selected model. Pick another one under Settings → AI analysis.",
  "errors.ai.public.timeout":
    "The AI backend took too long to give a complete answer, so waiting stopped. Try again, or pick a faster model.",
  "errors.ai.public.cutOff":
    "The AI backend disconnected midway and the answer is incomplete. Try again.",
  "errors.ai.public.busy":
    "The AI service is unavailable or too busy right now. Try again in a while.",
  "errors.ai.public.network":
    "Cannot reach the AI service. Check your network or proxy, then try again.",
  "errors.ai.public.rejected":
    "The AI service rejected this request (status {status}). Try again, or switch model or backend.",
  "errors.ai.public.noCorpus":
    "The cohort reference data did not load, so there is nothing to compare with. Restart the app and try again.",
  "errors.ai.public.unknown":
    "This run did not finish, and the reason is unknown. Try again; if it keeps failing, use the bug-report button to create a report package, which includes the full error record.",
  "errors.ai.nodeNotFound":
    "node not found (the .mjs wrapper-script mode needs Node.js): install Node.js, or clear the command path to call the auto-detected agy directly",
  "errors.ai.cliNotFound":
    "{tool} command not found: install it first, or enter its full path under Settings → AI analysis → Command path",
  "errors.ai.versionDetected": "detected {tool} version {version}",
  "errors.ai.versionProbeFailed": "version probe failed",
  "errors.ai.versionHint":
    "{message} ({hint}; the version may be incompatible)",
  "errors.ai.agyPromptTooLong":
    "The agy backend passes the prompt on the command line, and this one ({length} characters) exceeds the Windows command-line limit (about 32K): switch to the Claude CLI or Anthropic API backend",
  "errors.ai.agyTimeout": "agy timed out waiting for a complete response.",
  "errors.ai.claudeLogin": "{reason} Run claude auth login to sign in again.",
  "errors.ai.agyStatus": "agy returned status={status}",
  "errors.ai.cmdMetachar":
    "Internal error: an argument passed to {file} (a .cmd/.bat run through cmd.exe) contains a cmd.exe metacharacter (one of & | ^ % < >). cmd.exe would re-parse it as command syntax rather than literal text, so it was not run. Content like this must be written to a file first, with only the file path passed in argv.",
  "errors.ai.cmdUnbalancedQuote":
    "Internal error: an argument passed to {file} (a .cmd/.bat run through cmd.exe) contains an unbalanced double quote. cmd.exe would shift every following argument boundary when re-parsing it, so it was not run.",
  "errors.deepseek.timeout":
    "DeepSeek timed out: the request did not finish within {seconds}s",
  "errors.deepseek.stallConnect":
    "DeepSeek stream stalled: no response within {seconds}s of connecting",
  "errors.deepseek.stallStream":
    "DeepSeek stream stalled: no new data for {seconds}s",
  "errors.deepseek.earlyEnd":
    "DeepSeek stream ended early (no [DONE]): the server disconnected and the output may be truncated, so it was treated as a failure",
  "errors.chat.seedNoSession": "Seeding did not capture a session id",
  "errors.obs.authUnknown":
    "OBS authentication state unknown (a config field is missing or its format changed), so a password may be needed; tried connecting with the password that was found",
  "errors.update.installerDidNotTakeOver":
    "The update installer did not take over. Quit gladlog manually, then open it again.",
  "errors.recorder.obsNotInstalled":
    'OBS is not installed — click "Download and enable" on the Settings page',
  "errors.recorder.managedNotReady": "managed backend not ready",
  "errors.obs.timeout": "{label} timed out ({ms}ms)",
  "errors.obs.bmpInvalid":
    "Not a valid BMP (missing the 'BM' magic number, or the file is too short)",
  "errors.obs.bmpUnsupported":
    "Unsupported BMP format (bitCount={bitCount}, compression={compression}); captureProbe only requests uncompressed 24bpp",
  "errors.obs.requestNotConnected": "{req} failed: not connected",
  "errors.obs.requestFailed": "{req} failed: {error}",
  "errors.obs.ensureProcessFailed": "ensureProcess failed: {error}",
  "errors.obs.connectFailed": "Connection failed: {error}",
  "errors.obs.notReady": "OBS was not ready within {seconds}s: {error}",
  "errors.obs.recordNotStarted":
    "OBS did not actually start recording (StartRecord returned, but GetRecordStatus reports the output inactive) — most likely the output failed to start (encoder / recording folder / disk); the OBS log has the exact reason",
  "errors.obs.firstChunkUnknown":
    "First chunk path unknown: the STARTED event carried no outputPath and {dir} holds no mp4 written by this recording",
  "errors.obs.splitNotConnected": "splitChunk: not connected",
  "errors.obs.splitTimeout":
    "SplitRecordFile: timed out waiting for RecordFileChanged ({ms}ms)",
  "errors.obs.disconnectFailed": "disconnect failed: {error}",
  "errors.obs.probeNotConnected": "captureProbe: not connected",
  "errors.obs.probeDecodeFailed":
    "captureProbe: failed to read/decode the screenshot: {error}",
  "errors.obs.portableOff":
    "OBS portable mode did not take effect ({line}); check portable_mode.txt",
  "errors.obs.noLog":
    "OBS produced no log (no new file appeared in {dir} within {ms}ms of spawning)",
  "errors.obs.readyTimeout": (p: MessageParams) =>
    `OBS readiness timed out (${p.ms}ms). Last ${Number(p.n) === 1 ? "line" : `${p.n} lines`} of the new log:\n${p.tail}`,
  "errors.obs.exited":
    "The OBS process exited (code={code}, signal={signal}) before readiness was confirmed",
  "errors.obs.spawnFailed":
    "Failed to spawn the OBS process (it never started, as opposed to failing to connect): {error}",
};
