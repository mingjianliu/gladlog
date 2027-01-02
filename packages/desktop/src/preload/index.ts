import { contextBridge, ipcRenderer, webFrame } from "electron";

import type { AnalysisStageEvent } from "../shared/analysisStage";
import type { CoachConversationView, CoachProgress } from "../shared/globalCoach";
import type { Language } from "../shared/i18n/index";
import { OPEN_TRACE_CHANNEL, type OpenTraceIo } from "../shared/openTrace";
// Consumer-side parsing of the direct doc-bytes path: implementation and notes
// live in shared/parseDocBytes (the tests deep-equal it against the old
// pipeline directly).
import { parseDocBytes } from "../shared/parseDocBytes";
import {
  composeLazyDoc,
  type LazyDocPayload,
  parseRoundBytes,
} from "../shared/parseLazyDoc";
import { clampUiZoom } from "../shared/uiZoom";
import type { GladlogApi } from "./api";

function sub<T>(channel: string) {
  return (cb: (payload: T) => void): (() => void) => {
    const listener = (_e: unknown, payload: T) => cb(payload);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  };
}

// T93 open-path timings: the IPC round trip and the parse of the last
// getLazy / getRound, read by the page once the doc arrives.
let lastOpenIo: OpenTraceIo | null = null;
async function timedOpen<T>(
  invoke: () => Promise<unknown>,
  parse: (payload: unknown) => T | Promise<T>,
): Promise<T> {
  const t0 = performance.now();
  const payload = await invoke();
  const t1 = performance.now();
  const doc = await parse(payload);
  const t2 = performance.now();
  lastOpenIo = { invokeMs: t1 - t0, parseMs: t2 - t1, handedAt: t2 };
  return doc;
}

const api: GladlogApi = {
  logs: {
    getStatus: () => ipcRenderer.invoke("gladlog:logs:getStatus"),
    onStatusChanged: sub("gladlog:logs:statusChanged"),
    onMatchStored: sub("gladlog:logs:matchStored"),
    onDiagnostic: sub("gladlog:logs:diagnostic"),
    importFiles: () => ipcRenderer.invoke("gladlog:logs:importFiles"),
    onImportProgress: sub("gladlog:import:progress"),
  },
  matches: {
    cleanupPlan: () => ipcRenderer.invoke("gladlog:library:cleanupPlan"),
    cleanupRun: () => ipcRenderer.invoke("gladlog:library:cleanupRun"),
    list: () => ipcRenderer.invoke("gladlog:matches:list"),
    get: (id) =>
      ipcRenderer
        .invoke("gladlog:matches:get", id)
        .then((buf) => parseDocBytes(buf)),
    // perf-1: per-round lazy open. Any failure in the lazy compose falls back
    // to the whole-doc bytes (fail-open — worst case is the old cost).
    getLazy: (id) =>
      timedOpen(
        () => ipcRenderer.invoke("gladlog:matches:getLazy", id),
        (raw) => {
          const payload = raw as
            | { mode: "full"; bytes: unknown }
            | {
                mode: "perRound";
                shell: unknown;
                round0: unknown;
                roundCount: number;
              }
            | null;
          if (!payload) return null;
          if (payload.mode === "perRound") {
            const doc = composeLazyDoc(
              payload.shell,
              payload.round0,
              payload.roundCount,
            );
            if (doc) return doc;
          } else if (payload.mode === "full") {
            return parseDocBytes(payload.bytes);
          }
          return ipcRenderer
            .invoke("gladlog:matches:get", id)
            .then((buf) => parseDocBytes(buf));
        },
      ),
    getRound: (id, roundIndex) =>
      timedOpen(
        () => ipcRenderer.invoke("gladlog:matches:getRound", id, roundIndex),
        (buf) => parseRoundBytes(buf),
      ),
    // T93: the bytes themselves, parsed by the page. A doc parsed here is
    // deep-copied object by object on its way across the context bridge
    // (measured 0.2-1.0 s on 15-68 MB matches, more than the parse itself);
    // a byte array crosses as one block.
    getLazyRaw: (id) =>
      timedOpen(
        () => ipcRenderer.invoke("gladlog:matches:getLazy", id),
        (raw) => raw as LazyDocPayload | null,
      ),
    getRoundRaw: (id, roundIndex) =>
      timedOpen(
        () => ipcRenderer.invoke("gladlog:matches:getRound", id, roundIndex),
        (buf) => (buf as Uint8Array | null) ?? null,
      ),
    getActionReview: (storageId, roundId, startMs) =>
      ipcRenderer.invoke(
        "gladlog:matches:getActionReview",
        storageId,
        roundId,
        startMs,
      ),
    prefetch: (id) => ipcRenderer.invoke("gladlog:matches:prefetch", id),
    page: (opts) => ipcRenderer.invoke("gladlog:matches:page", opts),
    rebuildIndex: () => ipcRenderer.invoke("gladlog:matches:rebuildIndex"),
    onRebuildProgress: sub<{ i: number; n: number; id: string }>(
      "gladlog:matches:rebuildProgress",
    ),
    reparse: (id) => ipcRenderer.invoke("gladlog:matches:reparse", id),
    openDir: (id) => ipcRenderer.invoke("gladlog:matches:openDir", id),
    rawLine: (id, opts) =>
      ipcRenderer.invoke("gladlog:matches:rawLine", id, opts),
    exportImage: (opts) =>
      ipcRenderer.invoke("gladlog:matches:exportImage", opts),
    getRawStreams: (id, baseMs, roundDurationS) =>
      ipcRenderer.invoke(
        "gladlog:matches:getRawStreams",
        id,
        baseMs,
        roundDurationS,
      ),
  },
  settings: {
    get: () => ipcRenderer.invoke("gladlog:settings:get"),
    save: (partial) => ipcRenderer.invoke("gladlog:settings:save", partial),
  },
  app: {
    getVersion: () => ipcRenderer.invoke("gladlog:app:getVersion"),
    selectDirectory: () => ipcRenderer.invoke("gladlog:app:selectDirectory"),
    openExternal: (url) => ipcRenderer.invoke("gladlog:app:openExternal", url),
    saveTextFile: (opts) =>
      ipcRenderer.invoke("gladlog:app:saveTextFile", opts),
  },
  update: {
    getState: () => ipcRenderer.invoke("gladlog:update:getState"),
    check: () => ipcRenderer.invoke("gladlog:update:check"),
    install: () => ipcRenderer.invoke("gladlog:update:install"),
    onState: sub("gladlog:update:state"),
  },
  batch: {
    begin: (items) => ipcRenderer.invoke("gladlog:batch:begin", items),
    own: (id, units, item) =>
      ipcRenderer.invoke("gladlog:batch:own", id, units, item),
    settle: (id, units) =>
      ipcRenderer.invoke("gladlog:batch:settle", id, units),
    end: (id, cancelled) =>
      ipcRenderer.invoke("gladlog:batch:end", id, cancelled),
    onChanged: sub<void>("gladlog:batch:changed"),
  },
  compare: {
    run: (input, batch) =>
      ipcRenderer.invoke("gladlog:compare:run", input, batch),
    getCached: (matchId) =>
      ipcRenderer.invoke("gladlog:compare:getCached", matchId),
    getState: (matchId) =>
      ipcRenderer.invoke("gladlog:compare:getState", matchId),
    onDelta: sub<{ matchId: string }>("gladlog:compare:delta"),
    onCancelled: sub<{ matchId: string }>("gladlog:compare:cancelled"),
    onDone: sub<{ matchId: string; result: unknown; contentLang?: Language }>(
      "gladlog:compare:done",
    ),
    onError: sub<{
      matchId: string;
      code: string;
      message: string;
      resetAt?: number;
      contentLang?: Language;
    }>("gladlog:compare:error"),
  },
  analysis: {
    run: (input, batch) =>
      ipcRenderer.invoke("gladlog:analysis:run", input, batch),
    idle: (matchId, batch) =>
      ipcRenderer.invoke("gladlog:analysis:idle", matchId, batch),
    getState: (matchId) =>
      ipcRenderer.invoke("gladlog:analysis:getState", matchId),
    getCached: (matchId, slotKey) =>
      ipcRenderer.invoke("gladlog:analysis:getCached", matchId, slotKey),
    getFlags: (matchId) =>
      ipcRenderer.invoke("gladlog:analysis:getFlags", matchId),
    aggregate: () => ipcRenderer.invoke("gladlog:analysis:aggregate"),
    listAnalyzed: () => ipcRenderer.invoke("gladlog:analysis:listAnalyzed"),
    notebook: () => ipcRenderer.invoke("gladlog:analysis:notebook"),
    deepen: (input, batch) =>
      ipcRenderer.invoke("gladlog:analysis:deepen", input, batch),
    analyzeWindow: (input) =>
      ipcRenderer.invoke("gladlog:analysis:analyzeWindow", input),
    setFlag: (matchId, key, flag) =>
      ipcRenderer.invoke("gladlog:analysis:setFlag", matchId, key, flag),
    onStage: sub<AnalysisStageEvent>("gladlog:analysis:stage"),
    onCancelled: sub<{ matchId: string; unstopped?: true }>(
      "gladlog:analysis:cancelled",
    ),
    onDone: sub<{ matchId: string; result: unknown; slotKey?: string }>(
      "gladlog:analysis:done",
    ),
    onError: sub<{
      matchId: string;
      code: string;
      message: string;
      resetAt?: number;
    }>("gladlog:analysis:error"),
  },
  chat: {
    getState: (matchId) => ipcRenderer.invoke("gladlog:chat:getState", matchId),
    send: (input) => ipcRenderer.invoke("gladlog:chat:send", input),
    cancel: (matchId) => ipcRenderer.invoke("gladlog:chat:cancel", matchId),
  },
  coach: {
    available: () => ipcRenderer.invoke("gladlog:coach:available"),
    list: () => ipcRenderer.invoke("gladlog:coach:list"),
    get: (id) => ipcRenderer.invoke("gladlog:coach:get", id),
    remove: (id) => ipcRenderer.invoke("gladlog:coach:remove", id),
    ask: (input) => ipcRenderer.invoke("gladlog:coach:ask", input),
    stop: () => ipcRenderer.invoke("gladlog:coach:stop"),
    details: (id, turnId) =>
      ipcRenderer.invoke("gladlog:coach:details", id, turnId),
    exportImage: (opts) =>
      ipcRenderer.invoke("gladlog:coach:exportImage", opts),
    onProgress: sub<CoachProgress>("gladlog:coach:progress"),
    onChange: sub<CoachConversationView>("gladlog:coach:change"),
  },
  learning: {
    getRules: () => ipcRenderer.invoke("gladlog:learning:getRules"),
    getState: () => ipcRenderer.invoke("gladlog:learning:getState"),
    consolidate: () => ipcRenderer.invoke("gladlog:learning:consolidate"),
    onRoundsReady: sub<void>("gladlog:learning:rounds-ready"),
    onProgress: sub<{ scanned: number; total: number }>(
      "gladlog:learning:progress",
    ),
    onDone: sub<{
      rules: number;
      distilled: number;
      dropped: number;
      distillError?: { message: string; resetAt?: number };
    }>("gladlog:learning:done"),
    onError: sub<{ message: string }>("gladlog:learning:error"),
  },
  bugReport: {
    create: (input) => ipcRenderer.invoke("gladlog:bugreport:create", input),
  },
  recorder: {
    getStatus: () => ipcRenderer.invoke("gladlog:recorder:getStatus"),
    testConnection: (overrides) =>
      ipcRenderer.invoke("gladlog:recorder:testConnection", overrides),
    autoConfig: () => ipcRenderer.invoke("gladlog:recorder:autoConfig"),
    getForMatch: (matchId) =>
      ipcRenderer.invoke("gladlog:recorder:getForMatch", matchId),
    onStatus: sub("gladlog:recorder:status"),
    installObs: () => ipcRenderer.invoke("gladlog:recorder:installObs"),
    onInstallProgress: sub("gladlog:recorder:installProgress"),
    getObsInstallState: () =>
      ipcRenderer.invoke("gladlog:recorder:obsInstallState"),
    listAudioDevices: () =>
      ipcRenderer.invoke("gladlog:recorder:listAudioDevices"),
    importObsPrefs: () => ipcRenderer.invoke("gladlog:recorder:importObsPrefs"),
    selectRecordingDirectory: () =>
      ipcRenderer.invoke("gladlog:recorder:selectRecordingDirectory"),
  },
  icon: {
    get: (name) => ipcRenderer.invoke("gladlog:icon:get", name),
  },
  specRadar: {
    getConfig: () => ipcRenderer.invoke("gladlog:specRadar:getConfig"),
    fetch: (q) => ipcRenderer.invoke("gladlog:specRadar:fetch", q),
  },
  ui: {
    // Clamped here as well as in settingsStore, not out of superstition: this
    // is the last line before the value reaches Chromium, and it is also the
    // only guard on the "preview immediately" path, where the renderer applies
    // a factor it has not round-tripped through the main process yet. A 0 or
    // NaN factor blanks the window with no way back through the UI.
    setZoomFactor: (factor) => webFrame.setZoomFactor(clampUiZoom(factor)),
  },
  debug: {
    aiCalls: () => ipcRenderer.invoke("gladlog:debug:aiCalls"),
    lastOpenIo: () => lastOpenIo,
    openTrace: (rec) => ipcRenderer.invoke(OPEN_TRACE_CHANNEL, rec),
  },
  ai: {
    detectCli: (backend) => ipcRenderer.invoke("gladlog:ai:detectCli", backend),
  },
};
contextBridge.exposeInMainWorld("gladlog", api);
