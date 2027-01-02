import { randomBytes } from "node:crypto";

import datagenManifest from "@gladlog/analysis/src/data/datagen-manifest.json";
import { MATCH_FACTS_SCHEMA_VERSION } from "@gladlog/analysis/src/matchFacts/types";
import { app, BrowserWindow, safeStorage, screen, shell } from "electron";
import log from "electron-log/main";
import { existsSync, readdirSync } from "fs";
import { dirname, join } from "path";
import { pathToFileURL } from "url";

import type { LogsStatusSnapshot } from "../preload/api";
import { resolveRecordingDir } from "../shared/managedObsPrefs";
import { PROMPT_VERSION } from "../shared/promptVersion";
import type { WorkerConfig } from "../shared/protocol";
import { realClientFactory, stopAllAiActivity } from "./ai";
import { createAnalysisService } from "./analysis";
import { createBatchOwnership } from "./batchOwnership";
import type { CaptureBackend } from "./captureBackend";
import { createCompareService } from "./compare";
import { gameBuildFromManifest, loadBundledCorpus } from "./corpusLoader";
import {
  detectWowDirCandidates,
  realFsProbe,
  resolveLogsDir,
  responsiveWindowsDrives,
} from "./detectWowDir";
import { applyE2eEnv } from "./e2eEnv";
import { exportCoachImage, exportReportImage } from "./exportImage";
import { createGlobalCoach } from "./globalCoach";
import { type CoachDbClient, createCoachDbClient } from "./globalCoachDbClient";
import { spawnCoachDb } from "./globalCoachDbProcess";
import { importOldChats } from "./globalCoachImport";
import { createCoachStore } from "./globalCoachStore";
import { createIconCache } from "./iconCache";
import { registerIpc } from "./ipc";
import {
  adoptInstallerLanguage as adoptInstallerLanguageInto,
  effectiveLanguage,
  withEffectiveLanguage,
} from "./language";
import { createLearningService } from "./learning";
import { createMacUpdater } from "./macUpdater";
import {
  assembleManagedRecording,
  createManagedAssemblyState,
  createManagedRestartCoordinator,
  reactToManagedToggle,
  stopRecorderForQuit,
  teardownManagedRecording,
} from "./managedAssembly";
import { createManagedObsBackend } from "./managedObsBackend";
import { spawnManagedObs } from "./managedObsProcess";
import { createMatchFactsService, type MatchFactsService } from "./matchFacts";
import { MatchStore } from "./matchStore";
import { installNavigationGuard } from "./navigationGuard";
import { createObsAssets, type ObsInstallProgress } from "./obsAssets";
import { realObsClient } from "./obsClient";
import { clearSentinels, writeObsConfig } from "./obsConfigWriter";
import { liveWindow } from "./page";
import { createQuitLifecycleHandler } from "./quitLifecycle";
import {
  createRecorderService,
  isManagedActive,
  type RecorderService,
  type RecorderStatus,
} from "./recorder";
import { RecordingsStore } from "./recordingsStore";
import {
  type GladlogSettings,
  SettingsStore,
  type SettingsStoreWarning,
} from "./settingsStore";
import {
  createUpdaterService,
  evaluateGate,
  type UpdaterEnv,
  type UpdaterService,
  type UpdateState,
} from "./updater";
import { handleVodProtocol, registerVodScheme } from "./vodProtocol";
import { loadWindowState, MIN_WINDOW, saveWindowState } from "./windowState";
import { WorkerHost } from "./workerHost";
import {
  createWorkerMessageHandler,
  recoverStagedMatches,
} from "./workerMessageHandler";
import { createWowProcessWatch } from "./wowProcessWatch";

app.setName("gladlog");
// The privileged vod:// scheme must be registered before app ready
registerVodScheme();
// E2E: must come before any app.getPath('userData') call (settings below is
// one) and before log.initialize() — userData and main.log both move
applyE2eEnv(process.env, { app, log });

log.initialize();
process.on("uncaughtException", (e) => log.error("[main] uncaught:", e));
process.on("unhandledRejection", (e) =>
  log.error("[main] unhandled rejection:", e),
);

let win: BrowserWindow | null = null;
/** The window to send to: none once it is closed, though main may still work. */
const page = () => liveWindow(win);
let lastStatus: LogsStatusSnapshot | null = null;
let quitting = false;
let matchFacts: MatchFactsService | null = null;
let coachDb: CoachDbClient | null = null;
const quarantined: string[] = [];

const userData = () => app.getPath("userData");
// #21 item7: encrypt secrets at rest — safeStorage is an electron-specific
// dependency, so it is injected rather than letting settingsStore.ts import
// "electron" directly (keeping it electron-free and unit-testable under plain node).
const onSettingsWarn = (w: SettingsStoreWarning) =>
  log.warn(`[settings] ${w.kind}${w.field ? `(${w.field})` : ""}: ${w.detail}`);
const settings = new SettingsStore(
  join(app.getPath("userData"), "settings.json"),
  safeStorage,
  onSettingsWarn,
);
let store: MatchStore;
let host: WorkerHost | null = null;
let recorder: RecorderService | null = null;

// Task-5b: mutable box recorder.ts's `managedBackend`/`managedProcessStop`
// deps read from on every access (getters below, never cached) -- lets the
// assembly layer (managedAssembly.ts) inject/clear them across repeated
// runtime toggles without recorder.ts needing to know assembly exists.
const managedRefs: {
  backend?: CaptureBackend;
  processStop?: () => Promise<void>;
} = {};
// Task-5b: the one piece of cross-call assembly state (handle/backend/watch/
// running) that survives app-lifetime settings toggles; see
// managedAssembly.ts's own doc comment.
const managedAssemblyState = createManagedAssemblyState();

/** The app-default recording directory. The EFFECTIVE directory is
 * `resolveRecordingDir(defaultRecordingsDir(), settings)` (managed-OBS prefs,
 * 2026-09-04) — computed through that one shared function at every consumer
 * (assembly → basic.ini RecFilePath + backend scan; RecordingsStore's
 * video-dir scan), never re-derived by hand. */
const defaultRecordingsDir = () => join(userData(), "recordings");

// C2 fix: on exit we must wait for recorder.stop() (StopRecord's async round
// trip) to finish before actually calling app.quit(), or OBS will very likely
// keep recording forever after the process dies. See the semantics comment in
// quitLifecycle.ts; here we only wire in the three electron-specific dependencies.
const quitLifecycle = createQuitLifecycleHandler({
  stopRecorder: () => stopRecorderForQuit(managedAssemblyState, recorder),
  stopHost: () => host?.stop(),
  // #21 item9: for completeness, also shut down in-flight AI analysis (CLI
  // subprocesses / DeepSeek fetches); not a pre-existing bug (they would die
  // naturally once the host exits anyway).
  stopAiActivity: () => stopAllAiActivity(),
  quit: () => app.quit(),
  // Task-5b exit sequence point 2: the deps object above is constructed once,
  // at module scope, well before whenReady decides which mode is active --
  // a static number could never reflect that. Managed teardown stacks
  // stopContinuous + backend.shutdown + the OBS process's own graceful
  // stop()/GRACE_STOP_MS, so it needs more headroom (8s) than bypass's plain
  // StopRecord/disconnect round trip (4s, the existing default).
  //
  // 复核 I5 (review round 2, shared-predicate rule): this used to read
  // `isManagedActive(settings.get())`, but recorder.stop()'s managed branch
  // is gated on `deps.managedBackend` presence ALONE (deliberately, so a
  // settings flicker right before quit still tears down a live process --
  // see that branch's own comment). Those two predicates can disagree: a
  // settings flicker between "still managed" and "no longer managed" while
  // a managedBackend is still injected would make this getter pick the 4s
  // bypass cap while stop() still runs the (longer) managed teardown --
  // `app.quit()` could then fire mid-StopRecord, and will-quit's killSync
  // would kill OBS with the tail mp4 unfinalized. Reading `managedRefs.backend`
  // directly is the SAME fact `deps.managedBackend` resolves to (via the
  // getter below), not a second, independently-derived approximation of it.
  timeoutMs: () => (managedRefs.backend ? 8000 : 4000),
});
app.on("before-quit", (event) => quitLifecycle.onBeforeQuit(event));
// Task-5b exit sequence point 3: will-quit and process.on("exit") are the
// last-resort SYNCHRONOUS fallback if the graceful before-quit chain above
// never ran to completion (e.g. the process is being torn down by the OS
// rather than a normal app.quit()) -- handle.killSync() only, no async work,
// matching managedObsProcess.ts's own killSync() contract.
app.on("will-quit", () => managedAssemblyState.handle?.killSync());
process.on("exit", () => managedAssemblyState.handle?.killSync());

// managedAssets.installed()/ensureInstalled() need only userDataDir --
// app.getPath("userData") is already called at module scope above (the
// SettingsStore construction), so this is equally safe pre-whenReady.
const managedAssets = createObsAssets({ userDataDir: userData() });

/** Settings as main-side AI services see them: `language` resolved to a
 * concrete value (stored choice, else the OS locale -- never written back),
 * spec 2026-11-23 §6.1. The renderer still gets the raw settings (null =
 * not chosen yet) so it can show the first-run picker. */
function effectiveSettings() {
  return withEffectiveLanguage(settings.get(), app.getLocale());
}

/** §6.1 step 3 / §6.6: on Windows, adopt the language picked in the NSIS
 * installer -- only while the user has not chosen one. A missing or invalid
 * file leaves the setting null (the renderer then asks). */
function adoptInstallerLanguage(): void {
  adoptInstallerLanguageInto({
    platform: process.platform,
    current: settings.get().language,
    exeDir: () => dirname(app.getPath("exe")),
    save: (patch) => settings.save(patch),
    logError: (m) => log.error(m),
  });
}

/** Task-5b brief step 2: `settings.managedWsPassword ?? generate 32 hex
 * random → save`. Task 6 landed `managedWsPassword` as a real (secret,
 * three-piece-protected) `GladlogSettings` field, so this reads/writes it
 * directly -- no more structural cast. */
function resolveManagedWsPassword(): string {
  const s = settings.get();
  if (s.managedWsPassword) return s.managedWsPassword;
  const generated = randomBytes(16).toString("hex"); // 32 hex chars
  settings.save({ managedWsPassword: generated });
  return generated;
}

/** Runs (or no-ops if already running / not managed-active) the task-5b
 * startup sequence. Called once at app launch and again on every
 * false→true runtime settings toggle (复核 NEW-3) and after a successful
 * install — assembleManagedRecording itself re-checks isManagedActive() and
 * state.running, so calling this liberally is always safe. */
async function ensureManagedAssembly(): Promise<void> {
  await assembleManagedRecording({
    state: managedAssemblyState,
    // Effective language resolved: assembly's status text follows the UI.
    getSettings: effectiveSettings,
    getWsPassword: resolveManagedWsPassword,
    defaultRecDir: defaultRecordingsDir(),
    assets: managedAssets,
    writeObsConfig,
    clearSentinels,
    spawnManagedObs,
    createManagedObsBackend,
    createWowProcessWatch,
    setRecorderManagedBackend: (b) => {
      managedRefs.backend = b ?? undefined;
    },
    setRecorderManagedProcessStop: (fn) => {
      managedRefs.processStop = fn ?? undefined;
    },
    onWowUp: () => recorder?.onWowUp(),
    onWowDown: () => recorder?.onWowDown(),
    emitStatus: (status) =>
      page()?.webContents.send("gladlog:recorder:status", status),
  });
}

/** true→false runtime settings toggle counterpart (复核 NEW-3). No-ops if
 * assembly was never running. */
async function ensureManagedTeardown(): Promise<void> {
  await teardownManagedRecording({
    state: managedAssemblyState,
    stopRecorder: () => recorder?.stop() ?? Promise.resolve(),
    setRecorderManagedBackend: (b) => {
      managedRefs.backend = b ?? undefined;
    },
    setRecorderManagedProcessStop: (fn) => {
      managedRefs.processStop = fn ?? undefined;
    },
    recordingEnabled: settings.get().recordingEnabled,
    emitStatus: (status) =>
      page()?.webContents.send("gladlog:recorder:status", status),
  });
}

/** IPC surface (recorder:installObs): the renderer's "下载并启用" action is
 * the ONLY thing that ever calls assets.ensureInstalled() -- task-5b
 * user-approved deviation, 179MB must be a visible user action, never a
 * silent background download. Re-runs the same runtime-toggle assembly path
 * on success so recording starts without an app restart. */
async function installObs(
  onProgress: (p: ObsInstallProgress) => void,
): Promise<void> {
  await managedAssets.ensureInstalled(onProgress);
  await ensureManagedAssembly();
}

/** 复核 I4 (review round 2): "not installed" only ever got announced via a
 * one-shot `emitStatus` push at whatever moment `ensureManagedAssembly()`
 * happened to run (app launch, before the renderer's status subscription
 * even mounts) -- a managed-enabled + OBS-not-installed + fresh-launch user
 * would see 未启用/未连接 forever, never 待安装, since the durable
 * `recorder:getStatus` query (which the settings row DOES call on mount)
 * knows nothing about install state at all. This is a synchronous,
 * pollable fact (unlike recording status, no in-flight session to
 * describe), so it gets its own tiny durable query rather than trying to
 * retrofit it into RecorderStatus's push-only shape. Renders it is Task 6's
 * job; this is the data plumbing Task 6 needs.
 *
 * `platformSupported` (task-6 addition, NEW-7): managed recording is
 * win32-only (isManagedActive's third term) -- the settings page needs this
 * to render the managed radio disabled-with-explanation on mac/linux rather
 * than re-deriving `process.platform === "win32"` itself in the renderer
 * (which has no direct access to `process.platform` in the first place). */
function getObsInstallState(): {
  installed: boolean;
  platformSupported: boolean;
} {
  return {
    installed: managedAssets.installed(),
    platformSupported: process.platform === "win32",
  };
}

/** settings:save hook (复核 NEW-3): compares isManagedActive() before/after
 * the save and runs assembly or teardown accordingly, so a managed toggle
 * takes effect immediately instead of needing an app restart.
 *
 * Task 8 review fix: delegates the actual await-or-not decision to
 * `reactToManagedToggle` (managedAssembly.ts) -- the false→true (enable)
 * branch is fire-and-forget (matches startup's `void ensureManagedAssembly()`
 * below), so this settings:save hook -- and therefore the IPC reply -- no
 * longer blocks on the full assembly sequence's ~30s readiness timeout. The
 * true→false (disable) branch stays awaited; see that function's doc comment
 * for the full rationale. */
async function onManagedActiveMaybeChanged(
  prev: GladlogSettings,
  next: GladlogSettings,
): Promise<void> {
  const before = isManagedActive(prev);
  const after = isManagedActive(next);
  // Managed-OBS prefs (2026-09-04): a directory/audio-device change while
  // managed stays active restarts the instance (deferred past a recording
  // in progress). Ordered BEFORE the toggle: a disable must cancel a
  // deferred restart before the teardown's own recording=false status push
  // reaches the coordinator (agy review #3).
  await managedRestart.onSettingsSaved(prev, next);
  await reactToManagedToggle(before, after, {
    assemble: ensureManagedAssembly,
    teardown: ensureManagedTeardown,
  });
}

/** Restart-on-prefs-change coordinator. Fed every recorder status push
 * (see the `emit` wrapper at createRecorderService below) so a restart
 * deferred by an in-progress recording fires the moment recording ends. */
const managedRestart = createManagedRestartCoordinator({
  isRecording: () => recorder?.getStatus().recording ?? false,
  teardown: ensureManagedTeardown,
  assemble: ensureManagedAssembly,
});

// Auto-update wiring (design doc §4.2/§4.4). The gate is evaluated
// synchronously right here so getState() can answer correctly from the very
// first IPC call, but electron-updater itself is imported only after the gate
// passes: it pulls in js-yaml + fs-extra + semver + lodash on EVERY start
// otherwise, and cold start is budgeted at 2600ms (qa/budgets.ts:44).
const updaterEnv: UpdaterEnv = {
  platform: process.platform,
  isPackaged: app.isPackaged,
  execDir: dirname(process.execPath),
  readDir: (dir) => readdirSync(dir),
  // Passed straight through, with no GLADLOG_E2E special-casing: evaluateGate
  // checks `!isPackaged → dev` BEFORE it validates the test feed, so a dev or
  // E2E run can never throw on a stale value left in a developer's shell.
  // Zeroing it out under E2E would instead break §6.2 — the dummy-release
  // client is a PACKAGED build launched with both GLADLOG_E2E=1 (userData
  // isolation) and GLADLOG_UPDATER_TEST_FEED.
  testFeed: process.env["GLADLOG_UPDATER_TEST_FEED"],
};
// The same predicate on both sides: evaluateGate is exported precisely so this
// call site cannot drift from the one inside createUpdaterService (CLAUDE.md —
// one predicate, two importers).
//
// Settling an open question from an earlier handoff note ("make sure this
// can't become an uncaught startup crash"): when packaged and
// GLADLOG_UPDATER_TEST_FEED is set but malformed, evaluateGate throws
// synchronously (see its own comment: "set-but-invalid throws instead of
// falling back"), and nothing here catches it -- Electron shows its default
// uncaught-exception dialog and the app fails to start. That IS the intended
// behavior, per spec §4.2.1 "throw, don't silently fall back": a bad test
// feed must never look like a passing dummy-release verification. This path
// can only be hit by a malformed GLADLOG_UPDATER_TEST_FEED on a packaged
// build (an internal test knob), never by an ordinary user, so a loud startup
// failure is the correct trade-off, not a bug to fix.
const macUpdates =
  app.isPackaged &&
  process.platform === "darwin" &&
  existsSync(join(process.resourcesPath, "mac-update.node"));
const updaterGate = evaluateGate(updaterEnv);
let updaterService: UpdaterService | null = macUpdates
  ? createMacUpdater(
      process.resourcesPath,
      () => settings.get().autoCheckUpdates,
      pushUpdateState,
    )
  : null;

function pushUpdateState(state: UpdateState): void {
  page()?.webContents.send("gladlog:update:state", state);
}

/** IPC-facing facade: valid before initUpdater() has finished loading
 *  electron-updater, and delegating forever after. */
const updaterFacade = {
  getState: (): UpdateState =>
    updaterService?.getState() ??
    (updaterGate.ok
      ? { phase: "idle", lastCheckedAt: null }
      : { phase: "disabled", reason: updaterGate.reason }),
  check: async (): Promise<void> => {
    await updaterService?.check();
  },
  install: async (): Promise<void> => {
    await updaterService?.install();
  },
};

async function initUpdater(): Promise<void> {
  if (macUpdates) return;
  if (!updaterGate.ok) {
    log.info(`[updater] disabled: ${updaterGate.reason}`);
    pushUpdateState(updaterFacade.getState());
    return;
  }
  // electron-updater is CommonJS and exposes `autoUpdater` as an
  // Object.defineProperty getter, which cjs-module-lexer does NOT detect:
  // under node ESM `(await import("electron-updater")).autoUpdater` is
  // undefined (verified 2026-08-02 — the namespace keys are AppUpdater,
  // NsisUpdater, …, default). The value has to be read off module.exports,
  // which node exposes as `default`.
  const mod = await import("electron-updater");
  const autoUpdater = (mod as unknown as { default: typeof mod }).default
    .autoUpdater;
  // §4.2: route electron-updater's own logs into electron-log. Without this
  // the AppUpdater keeps its default `console` logger (AppUpdater.js:179) and
  // the "Checking for update" / "Found version X" lines never reach
  // ~/Library/Logs/gladlog/main.log — the evidence channel the §6.2
  // dummy-release verification reads. `log` is already imported at :2.
  autoUpdater.logger = log;
  updaterService = createUpdaterService({
    autoUpdater,
    env: updaterEnv,
    now: () => Date.now(),
    emit: pushUpdateState,
    // §4.3: exactly one cleanup chain — install() awaits this before the NSIS
    // installer is spawned.
    shutdown: () => quitLifecycle.shutdown(),
    isAutoCheckEnabled: () => settings.get().autoCheckUpdates,
    getLanguage: () => effectiveLanguage(settings.get(), app.getLocale()),
  });
  log.info(
    `[updater] armed${
      updaterGate.feed
        ? ` (test feed ${updaterGate.feed.owner}/${updaterGate.feed.repo})`
        : ""
    }`,
  );
  // The first check and the periodic poll are started by createUpdaterService
  // itself, from the single schedule owned by shared/updateSchedule.ts. Do
  // NOT add timers here: a second set would double every check and fork the
  // schedule into two literals that drift silently.
  pushUpdateState(updaterService.getState());
}

// A second before-quit listener rather than a new quitLifecycle dependency:
// its dependency shape is fixed, and preventDefault from the first listener
// does not stop the remaining ones from running. dispose() stops the service's
// own scheduled timers (without it, the periodic poll keeps the process alive)
// and cancels any armed install watchdog — on the success path the process is
// going away anyway; the failure path (BaseUpdater.install() returned false,
// so quitAndInstall never called app.quit()) never reaches before-quit at
// all, which is exactly why the watchdog still fires there.
app.on("before-quit", () => {
  updaterService?.dispose();
  quitting = true; // 让 sidecar 回填在两场之间收手
  matchFacts?.stop();
  coachDb?.stop();
});

function createWindow(): BrowserWindow {
  // UI redesign 2026-08-01: the two-column layout only kicks in at ≥1440px, so
  // the old 1200 default could never show it — the default is raised to
  // 1600×1000 (clamped to the work area on small screens) and the last bounds
  // are remembered.
  const statePath = join(userData(), "window-state.json");
  const saved = loadWindowState(statePath);
  const work = screen.getPrimaryDisplay().workAreaSize;
  const width = Math.min(saved?.width ?? 1600, work.width);
  const height = Math.min(saved?.height ?? 1000, work.height);
  // The saved position must leave a minimum visible area on some display (agy
  // review #4: checking only the top-left corner meant a window flush against
  // the right screen edge could restore with just a few draggable pixels left,
  // effectively invisible) — the intersection with some work area must be
  // ≥ 200×100; otherwise drop the position and let the OS place the window.
  const posValid =
    saved?.x !== undefined &&
    saved?.y !== undefined &&
    screen.getAllDisplays().some((d) => {
      const a = d.workArea;
      const visW =
        Math.min(saved.x! + width, a.x + a.width) - Math.max(saved.x!, a.x);
      const visH =
        Math.min(saved.y! + height, a.y + a.height) - Math.max(saved.y!, a.y);
      return visW >= 200 && visH >= 100;
    });
  const w = new BrowserWindow({
    width,
    height,
    ...(posValid ? { x: saved!.x, y: saved!.y } : {}),
    minWidth: MIN_WINDOW.width,
    minHeight: MIN_WINDOW.height,
    // --bg (styles.css): the frame is this colour from its first paint, not
    // white until the renderer's stylesheet arrives.
    backgroundColor: "#17191e",
    webPreferences: {
      preload: join(import.meta.dirname, "../preload/index.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  if (saved?.maximized) w.maximize();
  // getNormalBounds is still reliable at close time (it is not after destroy);
  // when maximized we store the restored size plus the maximized flag, so next
  // launch opens maximized with the correct restored size.
  w.on("close", () => {
    const b = w.getNormalBounds();
    saveWindowState(statePath, {
      width: b.width,
      height: b.height,
      x: b.x,
      y: b.y,
      maximized: w.isMaximized(),
    });
  });
  w.on("closed", () => {
    if (win === w) win = null;
  });
  w.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  const rendererFile = join(import.meta.dirname, "../renderer/index.html");
  // T578: the window only ever shows the app document; any other navigation
  // is refused and a web link opens in the system browser. One condition
  // picks both the document loaded and the one guarded (an empty
  // ELECTRON_RENDERER_URL loads the file, so the file is guarded).
  const devUrl = process.env["ELECTRON_RENDERER_URL"];
  installNavigationGuard(
    w.webContents,
    devUrl ? devUrl : pathToFileURL(rendererFile).href,
    (url) => shell.openExternal(url),
    (url) => log.warn(`[nav] refused navigation to ${url.slice(0, 200)}`),
  );
  if (devUrl) w.loadURL(devUrl);
  else w.loadFile(rendererFile);
  return w;
}

function workerConfig(wowDirectory: string): WorkerConfig {
  return {
    logsDir: resolveLogsDir(wowDirectory),
    checkpointsPath: join(userData(), "checkpoints.json"),
    quarantined,
    flushIntervalMs: 2000,
    quietPeriodMs: 5000,
    matchesDir: join(userData(), "matches"),
  };
}

// The message routing itself lives in workerMessageHandler.ts (pure and
// testable); here we only wire in electron-specific dependencies (store /
// recorder / win are module-level `let`s captured by closure at handler
// construction, and calls only happen after whenReady has assigned them all —
// equivalent to the old direct closure references).
const onWorkerMessage = createWorkerMessageHandler({
  store: {
    store: (item) => store.store(item),
    commitStaged: (staged) => store.commitStaged(staged),
  },
  recorder: {
    associate: (m) => recorder?.associate(m),
    onSegmentOpen: (o) => recorder?.onSegmentOpen(o),
    onSegmentClose: (o) => recorder?.onSegmentClose(o),
  },
  emit: (ch, payload) => page()?.webContents.send(ch, payload),
  setStatus: (s) => {
    lastStatus = s;
  },
  logWarn: (m) => log.warn(m),
  ack: (fileKey, ackId) => host?.ack(fileKey, ackId),
  inArena: (now) => matchFacts?.inArena(now),
});

function startMonitoring(s: GladlogSettings): void {
  const dir = s.wowDirectory;
  if (dir) {
    watchWowDir(dir);
    return;
  }
  // An end-to-end run must not find this machine's real logs.
  if (process.env["GLADLOG_E2E"] === "1") return;
  // No folder yet: look for an install (T577). The drive letters are probed
  // off the main thread with a timeout first — a disconnected mapped drive
  // must not stall startup — and a folder the player picks meanwhile wins.
  void (async () => {
    const drives =
      process.platform === "win32" ? await responsiveWindowsDrives() : [];
    const found =
      detectWowDirCandidates({
        platform: process.platform,
        probe: realFsProbe(),
        drives,
      })[0] ?? null;
    if (!found || settings.get().wowDirectory) return; // wait for a manual pick
    settings.save({ wowDirectory: found });
    watchWowDir(found);
  })().catch((e) => log.warn(`[detectWowDir] ${String(e)}`));
}

function watchWowDir(dir: string): void {
  const config = workerConfig(dir);
  if (host) host.reconfigure(config);
  else {
    host = new WorkerHost({
      workerModulePath: join(import.meta.dirname, "worker.js"),
      onMessage: onWorkerMessage,
      onQuarantine: (fileKey) => {
        quarantined.push(fileKey);
        log.error(`quarantined ${fileKey}`);
      },
      log: { info: (m) => log.info(m), error: (m) => log.error(m) },
    });
    host.start(config);
  }
}

const single = app.requestSingleInstanceLock();
if (!single) app.quit();
else {
  app.whenReady().then(() => {
    adoptInstallerLanguage();
    store = new MatchStore(join(userData(), "matches"));
    const initialMetas = store.init();
    // Not under E2E: a second core at work moves its timing budgets.
    if (process.env["GLADLOG_E2E"] !== "1") {
      const facts = (matchFacts = createMatchFactsService({
        producer: {
          schema: MATCH_FACTS_SCHEMA_VERSION,
          prompt: PROMPT_VERSION,
          app: app.getVersion(),
        },
        ids: () => store.list().map((m) => m.id),
        dirOf: (id) => store.dirOf(id),
        log: (line) => log.info(line),
      }));
      store.onStored = (id) => facts.add(id);
      // after the warm-up and the sidecar backfill below have had their turn
      setTimeout(() => facts.refresh(), 30_000);
    }
    win = createWindow();
    // The legacy-shuffle E2E drives the open path itself, without a second
    // reader that could heal the fixture before the open or repair its index.
    const deferLibraryMaintenanceForE2E =
      process.env.GLADLOG_E2E === "1" &&
      process.env.GLADLOG_E2E_DISABLE_LIBRARY_MAINTENANCE === "1";
    if (!deferLibraryMaintenanceForE2E) {
      // perf-2 startup warm-up: the most recent match is the likeliest first
      // click — ensure its per-round sidecar exists and its pages are warm.
      // Delayed so it never competes with window startup IO.
      setTimeout(() => {
        const latest = initialMetas.reduce(
          (a, b) => (b.startTime > (a?.startTime ?? -Infinity) ? b : a),
          null as (typeof initialMetas)[number] | null,
        );
        if (latest) void store?.prefetch(latest.id);
      }, 3000);
      // perf-1 sidecar backfill: one worker at a time over shuffles that lack a
      // valid rounds.idx.json (one-time per library; later startups stat-check
      // and skip in milliseconds). Starts after the warm-up window, stops at
      // quit between matches.
      setTimeout(() => {
        void store
          ?.backfillRoundsIdx(() => quitting)
          .then((r) => {
            if (!quitting) learning.refreshRounds();
            if (r.built > 0)
              log.info(`[roundsIdx] backfilled ${r.built} sidecars`);
          });
      }, 10_000);
    }
    // SP-B2.1: the userData override path takes priority over the bundled corpus
    // — shipping a new reference_vectors.json needs no new installer, just drop
    // the file into the user data directory and restart the app. If the override
    // file is missing, corrupt, or the wrong shape, it transparently falls back
    // to the bundled version (see corpusLoader.loadBundledCorpus).
    const corpusPaths = () => [
      join(userData(), "reference_vectors.json"),
      app.isPackaged
        ? join(process.resourcesPath, "reference_vectors.json")
        : join(
            import.meta.dirname,
            "../../../corpus-tools/data/reference_vectors.json",
          ),
    ];

    const ownership = createBatchOwnership({
      lobbies: () => store.roundLobbyMap(),
      roundsOf: (id) => store.roundsOf(id),
      listed: (id) => store.isListed(id),
      changed: () => page()?.webContents.send("gladlog:batch:changed"),
    });
    const compare = createCompareService({
      ownership,
      getSettings: effectiveSettings,
      matchesDir: join(userData(), "matches"),
      loadCorpus: loadBundledCorpus(
        corpusPaths,
        (info) =>
          log.info(
            `[corpus] loaded ${info.path} (wowPatchVersion=${info.wowPatchVersion}, builtAt=${info.builtAt})`,
          ),
        (info) => log.warn(`[corpus] skipped ${info.path}: ${info.reason}`),
      ),
      gameBuild: () =>
        gameBuildFromManifest(datagenManifest as { build?: string }),
      emit: (ch, payload) => page()?.webContents.send(ch, payload),
    });
    const learning = createLearningService({
      getSettings: effectiveSettings,
      matchesDir: join(userData(), "matches"),
      ownership,
      learningDir: join(userData(), "learning"),
      roundLobbies: () => store.roundLobbyMap(),
      clientFactory: realClientFactory,
      emit: (ch, payload) => page()?.webContents.send(ch, payload),
    });
    store.onRoundsIndexed = () => {
      if (quitting) return;
      if (learning.hasPendingRounds()) learning.refreshRounds();
      else page()?.webContents.send("gladlog:learning:rounds-ready");
    };
    const analysis = createAnalysisService({
      ownership,
      getSettings: effectiveSettings,
      matchesDir: join(userData(), "matches"),
      clientFactory: realClientFactory,
      emit: (ch, payload) => page()?.webContents.send(ch, payload),
      roundLobbies: () => store.roundLobbyMap(),
      onFindings: (e) => learning.recordAnalysis(e),
    });
    const coachStore = createCoachStore(join(userData(), "coach"));
    coachDb = createCoachDbClient({ spawn: spawnCoachDb });
    const globalCoach = createGlobalCoach({
      getSettings: effectiveSettings,
      matchesDir: join(userData(), "matches"),
      matches: () => store.list(),
      dirOf: (id) => store.dirOf(id),
      store: coachStore,
      db: coachDb,
      log: (line) => log.info(line),
      onProgress: (p) => page()?.webContents.send("gladlog:coach:progress", p),
      onChange: (c) => page()?.webContents.send("gladlog:coach:change", c),
    });
    // once nobody is waiting for the window; what had no facts yet comes over
    // at a later start
    setTimeout(() => {
      try {
        const lobbies = store.roundLobbyMap();
        const n = importOldChats({
          matchesDir: join(userData(), "matches"),
          dir: join(userData(), "coach"),
          store: coachStore,
          matchOf: (roundId) => lobbies.get(roundId)?.lobbyId ?? roundId,
          dirOf: (id) => store.dirOf(id),
        });
        if (n > 0) log.info(`[coach] brought over ${n} single-match chats`);
      } catch (e) {
        log.warn(`[coach] old chats: ${String(e)}`);
      }
    }, 20_000);
    const icons = createIconCache({
      cacheDir: join(app.getPath("userData"), "icons"),
      // No network under E2E (visual regression): see iconCache's offline comment.
      offline: process.env["GLADLOG_E2E"] === "1",
    });
    const recordings = new RecordingsStore(
      defaultRecordingsDir(), // the index always lives here
      (m) => log.info(m),
      () => resolveRecordingDir(defaultRecordingsDir(), settings.get()),
    );
    recorder = createRecorderService({
      // Effective language resolved: the recorder's status text follows the UI.
      getSettings: effectiveSettings,
      recordings,
      clientFactory: realObsClient,
      emit: (ch, payload) => {
        if (ch === "gladlog:recorder:status")
          managedRestart.onRecorderStatus(payload as RecorderStatus);
        page()?.webContents.send(ch, payload);
      },
      // Task-5b: read fresh from managedRefs on every access (never cached)
      // -- the assembly layer mutates managedRefs across repeated runtime
      // toggles, and recorder.ts's own doc comment on this field already
      // documents that every read is a live property access, never a
      // captured local, so a getter here is exactly what it expects.
      get managedBackend() {
        return managedRefs.backend;
      },
      get managedProcessStop() {
        return managedRefs.processStop;
      },
    });
    // GH #214: matches the worker staged before a crash are committed now,
    // through the live path's own steps (recording link, announcement) --
    // after the recorder exists, before its start-up pruning (a recording
    // that belongs to one of them is still unlinked, and pruning unlinked
    // chunks first could delete it) and before the worker starts and
    // replays the log. The window may still be loading: its announcement waits for the
    // page, as the replay's used to arrive after the worker's first parse.
    const recovered = recoverStagedMatches({
      store,
      recorder,
      emit: (ch, payload) => {
        const wc = page()?.webContents;
        if (!wc) return;
        if (wc.isLoading())
          wc.once("did-finish-load", () => wc.send(ch, payload));
        else wc.send(ch, payload);
      },
      logWarn: (m) => log.warn(m),
    });
    if (recovered > 0)
      log.info(`[matchStore] recovered ${recovered} staged match(es)`);
    recorder.pruneNow();
    // Review Important #2: connect once at startup so a healthy setup does
    // not show "未连接" until the first match opens. Fire-and-forget -- it
    // never throws (degrades to lastError + pushStatus internally) and window
    // creation must not wait on OBS being reachable.
    void recorder.connectAtStartup();
    // Task-5b startup sequence: gated end-to-end by isManagedActive() inside
    // assembleManagedRecording itself -- on non-win32/external/disabled this
    // is a zero-cost no-op (no downloads, no spawns, no timers; this is what
    // the ubuntu E2E suite enforces by running the real main process).
    void ensureManagedAssembly();
    handleVodProtocol((p) => recordings.list().some((r) => r.videoPath === p));
    const exportWindow = () => ({
      lang: effectiveLanguage(settings.get(), app.getLocale()),
      parent: win,
      preloadPath: join(import.meta.dirname, "../preload/index.cjs"),
      rendererUrl: process.env["ELECTRON_RENDERER_URL"] ?? null,
      rendererFile: join(import.meta.dirname, "../renderer/index.html"),
    });
    registerIpc({
      logInfo: (line) => log.info(line),
      recorder,
      updater: updaterFacade,
      store,
      settings,
      getStatus: () => lastStatus,
      getWindow: page,
      onWowDirectoryChanged: (s) => startMonitoring(s),
      onSettingsSaved: (prev, next) => onManagedActiveMaybeChanged(prev, next),
      installObs,
      getObsInstallState,
      listAudioDevices: () =>
        managedAssemblyState.backend?.listAudioDevices() ??
        Promise.resolve({ output: [], input: [] }),
      ownership,
      compare,
      analysis,
      learning,
      coach: globalCoach,
      icons,
      exportImage: (opts) => exportReportImage({ ...opts, ...exportWindow() }),
      exportCoachImage: (opts) =>
        exportCoachImage({ ...opts, ...exportWindow() }),
    });
    // Must come after registerIpc: pushUpdateState writes to the page,
    // and win is created above in this same block.
    void initUpdater().catch((e) => log.error("[updater] init failed:", e));
    learning.init();
    startMonitoring(settings.get());
  });
  app.on("window-all-closed", () => {
    // Recording and worker teardown are handled uniformly by the before-quit
    // hook above (quitLifecycle) — app.quit() triggers it and only exits once
    // recorder.stop() has actually finished (with a capped timeout).
    app.quit();
  });
}
