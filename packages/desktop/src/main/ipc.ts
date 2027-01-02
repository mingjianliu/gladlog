import { writeFile } from "node:fs/promises";

import { parseRawStreams } from "@gladlog/analysis/src/utils/rawStreams";
import {
  app,
  type BrowserWindow,
  dialog,
  ipcMain,
  type IpcMainInvokeEvent,
  shell,
  type WebContents,
} from "electron";
import { homedir } from "os";
import { join } from "path";

import type { LogsStatusSnapshot } from "../preload/api";
import { createActionReviewReader } from "./actionReviewHost";
import { listAiDebug } from "./aiDebugLog";
import { aiQuitting } from "./aiQuit";
import type { AnalysisService, DeepenInput } from "./analysis";
import type { BatchOwnership } from "./batchOwnership";
import { type BugReportInput, createBugReport } from "./bugReport";
import { detectCliForBackend } from "./cliDetect";
import type { createCoachChatService } from "./coachChat";
import type { CompareInput, CompareService } from "./compare";
import type { GlobalCoach } from "./globalCoach";
import { importLogFiles } from "./importLogs";
import { effectiveLanguage } from "./language";
import type { LearningService } from "./learning";
import {
  planLibraryCleanup,
  runLibraryCleanup,
  summarizeCleanup,
} from "./libraryCleanup";
import type { MatchStore } from "./matchStore";
import { isExternalWebUrl } from "./navigationGuard";
import type { RecorderService } from "./recorder";
import {
  type GladlogSettings,
  redactSettings,
  sanitizeSettingsPatch,
  type SettingsStore,
} from "./settingsStore";
import { fetchSpecTiming, specRadarConfig } from "./specRadar";
import type { UpdaterService } from "./updater";

type CoachChatService = ReturnType<typeof createCoachChatService>;
import { type Language, translate } from "../shared/i18n/index";
import {
  formatOpenTrace,
  OPEN_TRACE_CHANNEL,
  type OpenTraceRead,
  type OpenTraceRecord,
} from "../shared/openTrace";
import type {
  AnalysisInput,
  BatchCompare,
  BatchRun,
  CompareOutcome,
} from "../shared/protocol";
import type { SpecTimingQuery } from "../shared/specRadar";
import { vodUrl } from "../shared/vod";
import type { ObsAudioDevice } from "./managedObsBackend";
import type { ObsInstallProgress } from "./obsAssets";
import {
  detectObsRecordingPrefs,
  detectObsWebsocket,
  importedPrefsPatch,
  isAuthUnknownFailure,
  resolveAutoConfigPassword,
} from "./obsAutoConfig";

export function registerIpc(deps: {
  store: MatchStore;
  settings: SettingsStore;
  getStatus: () => LogsStatusSnapshot | null;
  getWindow: () => BrowserWindow | null;
  onWowDirectoryChanged: (settings: GladlogSettings) => void;
  /** Task-5b runtime toggle (复核 NEW-3): called after every settings:save
   * with the settings before/after the patch, so index.ts can compare
   * isManagedActive() and run assembly/teardown without an app restart.
   * Awaited before settings:save resolves, but (task 8 review fix) the
   * enable direction is itself fire-and-forget inside index.ts's
   * `onManagedActiveMaybeChanged` -- awaiting THIS callback no longer means
   * awaiting the full ~30s assembly readiness sequence, only the (fast)
   * decision of which direction to kick off. The disable direction is still
   * genuinely awaited end-to-end; see `reactToManagedToggle`
   * (managedAssembly.ts) for the full rationale. Optional so tests that
   * don't care about managed recording can omit it. */
  onSettingsSaved?: (
    prev: GladlogSettings,
    next: GladlogSettings,
  ) => void | Promise<void>;
  /** Task-5b: the renderer's "下载并启用" action (recorder:installObs IPC).
   * Wraps assets.ensureInstalled() + a post-install assembly run; index.ts
   * owns both the ObsAssets instance and the assembly re-run so this module
   * stays electron-and-OBS-agnostic like every other IPC handler here. */
  installObs: (onProgress: (p: ObsInstallProgress) => void) => Promise<void>;
  /** 复核 I4 (task-5b review round 2): a durable, pollable "is managed OBS
   * installed" query the settings row can call ON MOUNT — the push-only
   * `gladlog:recorder:status` channel only announces 待安装 at whatever
   * moment assembly happens to run (typically before the renderer has even
   * subscribed), so a fresh launch with OBS not yet installed showed 未连接
   * forever, never 待安装. */
  getObsInstallState: () => { installed: boolean; platformSupported: boolean };
  /** Managed-OBS prefs (2026-09-04): device enumeration via the running
   * managed instance's websocket; index.ts answers empty lists when no
   * managed backend is assembled. */
  listAudioDevices: () => Promise<{
    output: ObsAudioDevice[];
    input: ObsAudioDevice[];
  }>;
  compare: CompareService;
  analysis: AnalysisService;
  ownership: BatchOwnership;
  learning: LearningService;
  recorder: RecorderService;
  /** Auto-update (§4.4). Only the three renderer-facing methods: the push
   *  channel is emitted by main/index.ts (which owns the window handle), same
   *  split as compare/analysis/learning. */
  updater: Pick<UpdaterService, "getState" | "check" | "install">;
  chat: CoachChatService;
  /** The coach across matches; progress and answers are pushed (index.ts). */
  coach: GlobalCoach;
  icons: { get(name: string): Promise<string | null> };
  /** main.log sink for the `[open]` stage line (T93). */
  logInfo?: (line: string) => void;
  exportImage: (opts: {
    matchId: string;
    roundSeq?: number | null;
    range?: { fromS: number; toS: number } | null;
    savePath?: string;
  }) => Promise<{ path: string; width: number; height: number } | null>;
  exportCoachImage: (opts: {
    id: string;
    turnId: string | null;
    hide: boolean;
    savePath?: string;
  }) => Promise<{ path: string; width: number; height: number } | null>;
}): void {
  /** The UI language for main-side copy (dialog titles, hints). */
  const uiLang = (): Language =>
    effectiveLanguage(deps.settings.get(), app.getLocale());
  /** Stops watching the page of the batch in progress. */
  let page: { id: number; sender: WebContents; leave(): void } | null = null;
  ipcMain.handle("gladlog:logs:getStatus", () => deps.getStatus());
  ipcMain.handle("gladlog:icon:get", (_e, name: string) =>
    deps.icons.get(String(name)),
  );
  ipcMain.handle("gladlog:specRadar:getConfig", () => specRadarConfig());
  ipcMain.handle("gladlog:specRadar:fetch", (_e, q: SpecTimingQuery) =>
    fetchSpecTiming(q),
  );
  ipcMain.handle("gladlog:matches:list", () => deps.store.list());
  ipcMain.handle("gladlog:matches:get", (_e, id: string) => deps.store.get(id));
  const readActionReview = createActionReviewReader(id => deps.store.dirOf(id));
  ipcMain.handle(
    "gladlog:matches:getActionReview",
    (_e, storageId: unknown, roundId: unknown, startMs: unknown) => readActionReview(storageId, roundId, startMs),
  );
  // perf-1 lazy per-round open path + perf-2 warm-up (see MatchStore)
  // T93: what the last read of an id cost on this side (disk only), joined
  // into the renderer's stage record when it reports the open.
  const lastRead = new Map<string, OpenTraceRead>();
  const noteRead = (key: string, read: OpenTraceRead) => {
    lastRead.delete(key);
    lastRead.set(key, read);
    while (lastRead.size > 8) lastRead.delete(lastRead.keys().next().value!);
  };
  ipcMain.handle("gladlog:matches:getLazy", async (_e, id: string) => {
    const t0 = performance.now();
    const r = await deps.store.getLazy(String(id));
    noteRead(String(id), {
      readMs: performance.now() - t0,
      bytes: !r
        ? 0
        : r.mode === "full"
          ? r.bytes.length
          : r.shell.length + r.round0.length,
      mode: r?.mode ?? "miss",
    });
    return r;
  });
  ipcMain.handle(
    "gladlog:matches:getRound",
    async (_e, id: string, roundIndex: number) => {
      const t0 = performance.now();
      const r = await deps.store.getRound(String(id), Number(roundIndex));
      noteRead(`${String(id)}#${Number(roundIndex)}`, {
        readMs: performance.now() - t0,
        bytes: r?.length ?? 0,
        mode: r ? "round" : "miss",
      });
      return r;
    },
  );
  ipcMain.handle(OPEN_TRACE_CHANNEL, (_e, rec: OpenTraceRecord) => {
    if (!rec || typeof rec.id !== "string") return;
    deps.logInfo?.(formatOpenTrace(rec, lastRead.get(rec.id) ?? null));
  });
  ipcMain.handle("gladlog:matches:prefetch", (_e, id: string) =>
    deps.store.prefetch(String(id)),
  );
  ipcMain.handle(
    "gladlog:matches:page",
    (_e, opts: { before?: number; limit: number }) => deps.store.page(opts),
  );
  // Progress goes over an emit channel (same pattern as logs:importProgress):
  // a whole-library rebuild takes minutes, and the developer page wants to
  // show x/n inline instead of popping an alert once it finishes.
  ipcMain.handle("gladlog:matches:rebuildIndex", () =>
    deps.store.rebuildIndex((p) => {
      deps.getWindow()?.webContents.send("gladlog:matches:rebuildProgress", p);
    }),
  );
  ipcMain.handle("gladlog:matches:reparse", (_e, id: string) =>
    deps.store.reparse(String(id)),
  );
  // The directory path is resolved by the store from its index; the renderer
  // only passes an id — no opening for an outside caller to construct an
  // arbitrary shell.openPath argument.
  ipcMain.handle("gladlog:matches:openDir", async (_e, id: string) => {
    const dir = deps.store.dirOf(String(id));
    if (!dir) return false;
    const err = await shell.openPath(dir);
    return err === "";
  });
  // Bug report (2026-08-02): bundle that match's raw.txt + the AI
  // prompt/response + the user's comment, write it to ~/gladlog-sync/bugreports
  // (a Drive-synced folder, so writing uploads it) or keep it locally, and
  // reveal the result in the file manager right after it is generated.
  ipcMain.handle("gladlog:bugreport:create", (_e, input: BugReportInput) => {
    const r = createBugReport({
      input: {
        matchId: input?.matchId ?? null,
        roundSeq: input?.roundSeq ?? null,
        comment: String(input?.comment ?? ""),
      },
      matchesDir: join(app.getPath("userData"), "matches"),
      getMeta: (id) => deps.store.list().find((m) => m.id === id) ?? null,
      appVersion: app.getVersion(),
      platform: process.platform,
      homeDir: homedir(),
      userDataDir: app.getPath("userData"),
    });
    shell.showItemInFolder(r.dir);
    return r;
  });
  // T642 (ruling R202): disk cleanup of regenerable data; raw.txt is never
  // touched. The page only ever sees sizes; the run re-plans here.
  const cleanupDir = () => join(app.getPath("userData"), "matches");
  ipcMain.handle("gladlog:library:cleanupPlan", async () =>
    summarizeCleanup(await planLibraryCleanup(cleanupDir())),
  );
  ipcMain.handle("gladlog:library:cleanupRun", async () => {
    const dir = cleanupDir();
    return runLibraryCleanup(dir, await planLibraryCleanup(dir));
  });
  ipcMain.handle(
    "gladlog:matches:exportImage",
    (
      _e,
      opts: {
        matchId: string;
        roundSeq?: number | null;
        range?: { fromS: number; toS: number } | null;
        savePath?: string;
      },
    ) => deps.exportImage(opts),
  );
  ipcMain.handle(
    "gladlog:matches:rawLine",
    (_e, id: string, opts: { roundSeq?: number | null; lineIndex: number }) =>
      deps.store.rawLine(String(id), {
        roundSeq: opts?.roundSeq ?? null,
        lineIndex: Number(opts?.lineIndex),
      }),
  );
  // Intent guard (BACKLOG #26 Task 2): the renderer cannot read raw.txt
  // itself (fs is main-only), so it asks main to read + parse it and hands
  // back the small structured RawStreams instead of the raw text (which can
  // reach tens of MB — Task 1's perf table — not worth shipping across IPC
  // wholesale, especially once a shuffle's 6 rounds each request it). `baseMs`
  // is the CALLER's match/round startTime (same time base every other
  // tSeconds fact in this codebase uses — see rawStreams.ts's own doc
  // comment); main does not — cannot — infer it, since main never builds the
  // legacy match object. `roundDurationS` (BACKLOG #32): same reasoning —
  // only the caller (rawStreamsCache.ts, which HAS the legacy round object)
  // knows the round's own duration, so it is threaded through as a 3rd,
  // optional arg rather than inferred here.
  ipcMain.handle(
    "gladlog:matches:getRawStreams",
    async (_e, id: string, baseMs: number, roundDurationS?: number) => {
      const text = await deps.store.readRawText(String(id));
      return parseRawStreams(
        text,
        Number(baseMs),
        roundDurationS === undefined ? undefined : Number(roundDurationS),
      );
    },
  );
  ipcMain.handle("gladlog:logs:importFiles", async () => {
    const win = deps.getWindow();
    if (!win) return null;
    const r = await dialog.showOpenDialog(win, {
      title: translate(uiLang(), "dialogs.importLogs"),
      properties: ["openFile", "multiSelections"],
      filters: [{ name: "Combat Log", extensions: ["txt", "log"] }],
    });
    if (r.canceled || r.filePaths.length === 0) return null;
    return importLogFiles(r.filePaths, deps.store, (ch, payload) => {
      deps.getWindow()?.webContents.send(ch, payload);
    });
  });
  ipcMain.handle("gladlog:settings:get", () =>
    redactSettings(deps.settings.get()),
  );
  /** The one settings write path: sanitize → save → the two post-save hooks.
   * settings:save, the recording-directory picker and the OBS-prefs import
   * all go through here, so a managed-OBS restart (onSettingsSaved) fires
   * for every way a pref can change — not only the generic save. */
  async function applySettingsPatch(
    rawPartial: Partial<GladlogSettings>,
  ): Promise<GladlogSettings> {
    const partial = sanitizeSettingsPatch(rawPartial);
    const prev = deps.settings.get();
    const next = deps.settings.save(partial);
    if ("wowDirectory" in partial) deps.onWowDirectoryChanged(next);
    // Task-5b runtime toggle (复核 NEW-3): awaited, but (task 8 review fix)
    // an enable no longer blocks this on the full assembly sequence -- see
    // the `onSettingsSaved` doc comment above.
    await deps.onSettingsSaved?.(prev, next);
    return next;
  }
  ipcMain.handle(
    "gladlog:settings:save",
    async (_e, rawPartial: Partial<GladlogSettings>) =>
      redactSettings(await applySettingsPatch(rawPartial)),
  );
  ipcMain.handle("gladlog:app:getVersion", () => app.getVersion());
  // Auto-update (2026-08-02, design doc §4.4). getState is the pull side: the
  // renderer mounts later than the first push, so a snapshot getter is
  // mandatory — same shape as logs:getStatus. check() deliberately ignores the
  // autoCheckUpdates toggle (§4.2: turning automatic checks off must still
  // leave a manual entry point, or that switch kills the feature outright).
  ipcMain.handle("gladlog:update:getState", () => deps.updater.getState());
  ipcMain.handle("gladlog:update:check", () => deps.updater.check());
  ipcMain.handle("gladlog:update:install", () => deps.updater.install());
  ipcMain.handle("gladlog:app:selectDirectory", async () => {
    const win = deps.getWindow();
    if (!win) return null;
    const r = await dialog.showOpenDialog(win, {
      properties: ["openDirectory"],
    });
    if (r.canceled || r.filePaths.length === 0) return null;
    const dirPath = r.filePaths[0]!;
    deps.onWowDirectoryChanged(deps.settings.save({ wowDirectory: dirPath }));
    return dirPath;
  });
  ipcMain.handle("gladlog:app:openExternal", (_e, url: string) => {
    if (isExternalWebUrl(url)) return shell.openExternal(url);
    return undefined;
  });
  // Write text to disk + system save dialog (the developer page's "export
  // redacted fixture"). Redaction happens in the renderer — it already holds
  // the parsed doc, and making main re-parse another 62MB would be pure waste.
  ipcMain.handle(
    "gladlog:app:saveTextFile",
    async (
      _e,
      opts: { defaultName: string; text: string; ext?: "json" | "html" },
    ) => {
      const win = deps.getWindow();
      if (!win) return null;
      const r = await dialog.showSaveDialog(win, {
        title: translate(uiLang(), "dialogs.saveFile"),
        defaultPath: String(opts?.defaultName ?? "export.json"),
        filters: [
          opts?.ext === "html"
            ? { name: "HTML", extensions: ["html"] }
            : { name: "JSON", extensions: ["json"] },
        ],
      });
      if (r.canceled || !r.filePath) return null;
      await writeFile(r.filePath, String(opts?.text ?? ""), "utf-8");
      return r.filePath;
    },
  );
  /** A page that is gone may still have messages on the way. What it wanted by
   * itself nobody waits for any more. */
  const isGone = (e: IpcMainInvokeEvent) => e.senderFrame === null;
  /** Does this come from the page of the batch in progress, about that batch? */
  const ofBatch = (e: IpcMainInvokeEvent, id: unknown) =>
    page !== null && page.id === id && page.sender === e.sender && !isGone(e);
  ipcMain.handle("gladlog:batch:begin", (e, items: string[]) => {
    const { sender } = e;
    // One batch at a time, from the app's window: a second request is an old
    // one or a repeated one, and must not cut off what is running.
    if (page || isGone(e) || deps.getWindow()?.webContents !== sender)
      return null;
    const id = deps.ownership.begin(items);
    // The driver lives in the page and ends with it. Crashed or loaded anew
    // while the app goes on, its batch is given up like a cancelled one. With
    // the window the app itself ends (window-all-closed), and on some systems
    // the page goes before the quit has begun.
    const end = (toTheQuit: boolean) => {
      page?.leave();
      deps.ownership.end(true, toTheQuit);
    };
    const gone = () => end(aiQuitting());
    const closed = () => end(true);
    const leave = () => {
      page = null;
      sender.off("destroyed", closed);
      sender.off("render-process-gone", gone);
      sender.off("did-navigate", gone);
    };
    page = { id, sender, leave };
    sender.once("destroyed", closed);
    sender.once("render-process-gone", gone);
    sender.once("did-navigate", gone);
    return id;
  });
  ipcMain.handle(
    "gladlog:batch:own",
    (e, id: number, units: string[], item: string) => {
      if (ofBatch(e, id)) deps.ownership.own(units, item);
    },
  );
  ipcMain.handle("gladlog:batch:settle", (e, id: number, units: string[]) => {
    if (ofBatch(e, id)) deps.ownership.settle(units);
  });
  ipcMain.handle("gladlog:batch:end", (e, id: number, cancelled: boolean) => {
    if (!ofBatch(e, id)) return;
    page?.leave();
    deps.ownership.end(cancelled);
  });
  ipcMain.handle(
    "gladlog:compare:run",
    (e, input: CompareInput, batch?: BatchCompare): Promise<CompareOutcome> => {
      if (batch && !ofBatch(e, batch.id)) return Promise.resolve("stopped");
      if (!batch && input.autoTriggered && isGone(e))
        return Promise.resolve("refused");
      return deps.compare.run(input, batch);
    },
  );
  ipcMain.handle("gladlog:compare:getCached", (_e, matchId: string) =>
    deps.compare.getCached(matchId),
  );
  ipcMain.handle("gladlog:compare:getState", (_e, matchId: string) =>
    deps.compare.getState(matchId),
  );
  ipcMain.handle(
    "gladlog:analysis:run",
    (e, input: AnalysisInput, batch?: BatchRun) =>
      batch && !ofBatch(e, batch.id) ? false : deps.analysis.run(input, batch),
  );
  ipcMain.handle("gladlog:analysis:idle", (e, matchId: string, id: number) =>
    ofBatch(e, id) ? deps.analysis.idle(matchId) : false,
  );
  ipcMain.handle("gladlog:analysis:getState", (_e, matchId: string) =>
    deps.analysis.getState(matchId),
  );
  ipcMain.handle(
    "gladlog:analysis:getCached",
    (_e, matchId: string, slotKey?: string) =>
      deps.analysis.getCached(matchId, slotKey),
  );
  ipcMain.handle("gladlog:analysis:getFlags", (_e, matchId: string) =>
    deps.analysis.getFlags(matchId),
  );
  ipcMain.handle("gladlog:analysis:aggregate", () => deps.analysis.aggregate());
  ipcMain.handle("gladlog:analysis:listAnalyzed", () =>
    deps.analysis.listAnalyzed(),
  );
  ipcMain.handle("gladlog:debug:aiCalls", () => listAiDebug());
  ipcMain.handle("gladlog:ai:detectCli", (_e, backend: string) =>
    detectCliForBackend(String(backend)),
  );
  ipcMain.handle("gladlog:analysis:notebook", () => deps.analysis.notebook());
  ipcMain.handle(
    "gladlog:analysis:deepen",
    async (e, input: DeepenInput, batch?: number) => {
      // nobody presses a button for one
      if (batch === undefined ? isGone(e) : !ofBatch(e, batch)) return;
      await deps.analysis.deepen(input, batch);
    },
  );
  ipcMain.handle("gladlog:analysis:analyzeWindow", (_e, input) =>
    deps.analysis.analyzeWindow(input),
  );
  ipcMain.handle(
    "gladlog:analysis:setFlag",
    (_e, matchId: string, key: string, flag: "done" | "recurring" | null) =>
      deps.analysis.setFlag(matchId, key, flag),
  );
  ipcMain.handle("gladlog:recorder:getStatus", () => deps.recorder.getStatus());
  ipcMain.handle(
    "gladlog:recorder:testConnection",
    (_e, overrides?: { url?: string | null; password?: string | null }) =>
      deps.recorder.testConnection(overrides),
  );
  ipcMain.handle("gladlog:recorder:autoConfig", async () => {
    const d = detectObsWebsocket();
    if (!d.found) return { found: false, enabled: false, ok: false };
    const url = `ws://127.0.0.1:${d.port ?? 4455}`;
    const password = resolveAutoConfigPassword(d);
    // Persist directly (the main-side true value, not the sentinel); what the
    // renderer gets back later is masked
    deps.settings.save({
      obsWebsocketUrl: url,
      obsWebsocketPassword: password,
    });
    if (!d.enabled) return { found: true, enabled: false, ok: false };
    const r = await deps.recorder.testConnection({ url, password });
    // The raw connection error and the auth-unknown flag stay separate: the
    // settings page words the hint in the current UI language at render time.
    return {
      found: true,
      enabled: true,
      ok: r.ok,
      error: r.error,
      authUnknown: isAuthUnknownFailure(d.authRequired, r.ok),
    };
  });
  // Task-5b: the renderer's "下载并启用" action. Progress is pushed on a
  // separate emit channel (same pattern as logs:importProgress /
  // matches:rebuildProgress above) since a 179MB download takes real time
  // and the settings page wants live x/total, not a single alert at the end.
  ipcMain.handle("gladlog:recorder:installObs", async () => {
    try {
      await deps.installObs((p) => {
        deps
          .getWindow()
          ?.webContents.send("gladlog:recorder:installProgress", p);
      });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: String(e) };
    }
  });
  // 复核 I4: durable query, callable on mount (unlike the push-only status
  // channel) so the settings row can render 待安装 immediately instead of
  // waiting for a status push that may have already fired before it mounted.
  ipcMain.handle("gladlog:recorder:obsInstallState", () =>
    deps.getObsInstallState(),
  );
  // -- Managed-OBS prefs (2026-09-04) --
  ipcMain.handle("gladlog:recorder:listAudioDevices", () =>
    deps.listAudioDevices(),
  );
  // Read-only on the user's OBS (same rule as autoConfig above); the patch
  // goes through applySettingsPatch so the restart-on-change hook runs.
  ipcMain.handle("gladlog:recorder:importObsPrefs", async () => {
    const d = detectObsRecordingPrefs();
    if (!d.found) return { found: false };
    const applied = importedPrefsPatch(d);
    await applySettingsPatch(applied);
    return { found: true, configRoot: d.configRoot, applied };
  });
  ipcMain.handle("gladlog:recorder:selectRecordingDirectory", async () => {
    const win = deps.getWindow();
    if (!win) return null;
    const r = await dialog.showOpenDialog(win, {
      title: translate(uiLang(), "dialogs.recordingDir"),
      properties: ["openDirectory", "createDirectory"],
    });
    if (r.canceled || r.filePaths.length === 0) return null;
    const dirPath = r.filePaths[0]!;
    await applySettingsPatch({ recordingDirectory: dirPath });
    return dirPath;
  });
  ipcMain.handle("gladlog:recorder:getForMatch", (_e, matchId: string) => {
    const r = deps.recorder.getForMatch(String(matchId));
    return r
      ? {
          url: vodUrl(r.videoPath),
          startedAt: r.startedAt,
          stoppedAt: r.stoppedAt,
        }
      : null;
  });
  ipcMain.handle("gladlog:learning:getRules", () => deps.learning.getRules());
  ipcMain.handle("gladlog:learning:getState", () => deps.learning.getState());
  ipcMain.handle("gladlog:learning:consolidate", () =>
    deps.learning.consolidate(),
  );
  ipcMain.handle("gladlog:chat:getState", (_e, matchId: string) =>
    deps.chat.getState(String(matchId)),
  );
  ipcMain.handle("gladlog:chat:send", (_e, input) => deps.chat.send(input));
  ipcMain.handle("gladlog:chat:cancel", (_e, matchId: string) =>
    deps.chat.cancel(String(matchId)),
  );
  ipcMain.handle("gladlog:coach:available", () => deps.coach.available());
  ipcMain.handle("gladlog:coach:list", () => deps.coach.list());
  ipcMain.handle("gladlog:coach:get", (_e, id: string) =>
    deps.coach.get(String(id)),
  );
  ipcMain.handle("gladlog:coach:remove", (_e, id: string) =>
    deps.coach.remove(String(id)),
  );
  ipcMain.handle("gladlog:coach:ask", (_e, input) => deps.coach.ask(input));
  ipcMain.handle("gladlog:coach:stop", () => deps.coach.stop());
  ipcMain.handle("gladlog:coach:details", (_e, id: string, turnId: string) =>
    deps.coach.details(String(id), String(turnId)),
  );
  ipcMain.handle("gladlog:coach:exportImage", (_e, opts) =>
    deps.exportCoachImage(opts),
  );
}
