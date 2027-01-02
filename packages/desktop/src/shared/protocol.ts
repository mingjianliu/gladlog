import type { CandidateEvent } from "@gladlog/analysis/src/analysis/types";
import type { GladMatch, GladShuffle } from "@gladlog/parser";

import type { StagedMatch } from "../main/matchStore";
import type { AiBackend } from "./aiModels";

/** Round-analysis IPC payload. Older callers may lack the roster lint input.
 * Explicit model comparisons write a different slot from the active model. */
export interface AnalysisInput {
  matchId: string;
  candidates: CandidateEvent[];
  richContext: string;
  spec: string;
  rosterSpecs?: string[];
  backendOverride?: { backend: AiBackend; model: string };
  /** The user knows that the last call may still run (`unstopped` of
   * getState), and wants this round all the same. */
  evenIfUnstopped?: true;
}

/** A first round the batch asks for. Main answers whether it may start. */
export interface BatchRun {
  /** The number `batch.begin` gave it. */
  id: number;
  /** false = 重新分析: a match with a current result runs again. */
  skipAnalyzed: boolean;
}

/** A comparison the batch asks for. Main answers whether it is needed. */
export interface BatchCompare {
  /** The number `batch.begin` gave it. */
  id: number;
  /** 重新分析: one saved before the batch began is made again. */
  again: boolean;
}

/** What became of one `compare.run`. */
export type CompareOutcome =
  /** Saved, or nothing to say and that is saved: not asked for again. The
   * batch gets this too when it was there already. */
  | "saved"
  /** It failed, or its result did not reach the disk. For the batch also: it
   * is missing, and this unit does not start it. */
  | "unsaved"
  /** Nothing was started: not needed, or nobody may start it by itself
   * (main/batchOwnership.ts). */
  | "refused"
  /** Cancelled, or replaced by another run of the match. */
  | "stopped";

export interface FileCheckpoint {
  offset: number; // byte offset past the last fully consumed line (safe boundary)
  firstLineChecksum: string | null; // sha1 hex of the file's first line; null for an empty file
  /** Set when the worker gave up on an open segment of this file (retired
   * it at startup, GH #211): where that segment opened, and how many bytes
   * the file had then. If the file ever grows past `size`, the worker
   * rewinds to `segmentStart` with a fresh parser, so a late END still
   * closes the match. Absent otherwise. */
  retired?: { segmentStart: number; size: number };
}

export interface WorkerConfig {
  logsDir: string;
  checkpointsPath: string; // absolute path of the checkpoint registry JSON
  quarantined: string[]; // skipped fileKeys (basename)
  flushIntervalMs: number; // default 2000
  quietPeriodMs: number; // default 5000
  /** the match store's root: the worker stages a parsed match there and posts
   * `matchStaged` (GH #149); absent → it posts the whole document */
  matchesDir?: string;
}

export type MainToWorker =
  | { type: "configure"; config: WorkerConfig }
  // main has durably stored (or deduped) the match/shuffle the worker sent
  // with this ackId. Until then the worker's persisted checkpoint stays at
  // or before that match's opening line, so a crash between the worker's
  // post and main's commit replays it instead of losing it (GH #211 review).
  | { type: "stored"; fileKey: string; ackId: string };

export interface FileStatus {
  fileKey: string;
  offset: number;
  size: number;
  quarantined: boolean;
}

export type WorkerToMain =
  // `ackId` on the three store messages: main answers with a `stored`
  // message carrying it once the match is on disk (see MainToWorker)
  | { type: "match"; fileKey: string; payload: GladMatch; ackId: string }
  | { type: "shuffle"; fileKey: string; payload: GladShuffle; ackId: string }
  // a match/shuffle the worker already wrote to the store's staging area
  // (GH #149); main commits it with MatchStore.commitStaged
  | {
      type: "matchStaged";
      fileKey: string;
      staged: StagedMatch;
      ackId: string;
    }
  | { type: "diagnostic"; fileKey?: string; code: string; detail?: string }
  // Match lifecycle (drives OBS recording; a shuffle lobby gets one open/close
  // pair for the whole lobby)
  | {
      type: "segmentOpen";
      fileKey: string;
      bracket: string;
      zoneId: string;
      isRated: boolean;
      startTime: number; // epoch ms of the opening line
    }
  | {
      type: "segmentClose";
      fileKey: string;
      endTime: number | null; // null on an abnormal close (log rotation / end)
      aborted: boolean;
    }
  | {
      type: "status";
      watching: boolean;
      logsDir: string;
      files: FileStatus[];
      latestQuarantinedFile?: string;
      current?: { fileKey: string; offset: number }; // position being processed (for crash attribution)
    };

/** Masked value returned when settings are read back (a protocol constant shared
 * by renderer and main; the renderer must never value-import a main module --
 * proven by the v0.0.4 build: it drags fs into the browser bundle). */
export const API_KEY_REDACTED = "__gladlog_api_key_set__";

/** Read-back sentinel for the OBS websocket password (same pattern as
 * API_KEY_REDACTED). This is the USER'S OWN OBS instance's password
 * (external/bypass mode, obsWebsocketPassword) -- see
 * MANAGED_WS_PASSWORD_REDACTED for the managed instance's own, separate,
 * auto-generated password. */
export const OBS_PASSWORD_REDACTED = "__gladlog_obs_password_set__";
/** Read-back sentinel for the managed OBS instance's auto-generated
 * websocket password (task-6 secret three-piece; same pattern as
 * OBS_PASSWORD_REDACTED but a different field: managedWsPassword, generated
 * on first managed enable, never typed by the user). */
export const MANAGED_WS_PASSWORD_REDACTED =
  "__gladlog_managed_ws_password_set__";
/** Read-back sentinel for the DeepSeek API key (same pattern as
 * API_KEY_REDACTED). */
export const DEEPSEEK_KEY_REDACTED = "__gladlog_deepseek_key_set__";
/** The same for the OpenAI API key. */
export const OPENAI_KEY_REDACTED = "__gladlog_openai_key_set__";
/** Default OBS 28+ websocket address (single-source, shared by the renderer
 * placeholder and the main-process connection). */
export const DEFAULT_OBS_WS_URL = "ws://127.0.0.1:4455";
