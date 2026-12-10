import type { MessageKey } from "../../shared/i18n";

/**
 * The recorder's state as one light (T580, GH #152 §12). One reading for the
 * top-bar light, the "not connected" banner and the settings page's status
 * row, so the three never disagree.
 *
 * - off: auto-record is turned off (grey);
 * - recording / ready: connected, recording now or armed for the next match
 *   (green);
 * - noPicture: connected, but the managed capture's probe saw a black frame
 *   (yellow: a recording would be blank — or is: a black frame while
 *   recording still shows, T580 review);
 * - startFailed: OBS is reachable but the latest start failed (red: this
 *   match is not being recorded, T580 review);
 * - notConnected: auto-record is on but OBS is not connected and nothing is
 *   recording — the next match will not be recorded (red).
 */
export type RecorderLight =
  | "off"
  | "recording"
  | "ready"
  | "noPicture"
  | "startFailed"
  | "notConnected";

export interface RecorderLightInput {
  enabled: boolean;
  connected: boolean;
  recording: boolean;
  sourceActive?: boolean | null;
  startFailed?: boolean;
}

export function recorderLight(s: RecorderLightInput): RecorderLight {
  if (!s.enabled) return "off";
  if (s.recording)
    return s.connected && s.sourceActive === false ? "noPicture" : "recording";
  if (!s.connected) return "notConnected";
  if (s.startFailed) return "startFailed";
  if (s.sourceActive === false) return "noPicture";
  return "ready";
}

export const RECORDER_LIGHT_LABEL: Record<RecorderLight, MessageKey> = {
  off: "recorder.status.disabled",
  recording: "recorder.status.recording",
  ready: "recorder.status.ready",
  noPicture: "recorder.status.noPicture",
  startFailed: "recorder.status.startFailed",
  notConnected: "recorder.status.notConnected",
};

/** The light's colour class: green / yellow / red, grey when off. */
export const RECORDER_LIGHT_TONE: Record<
  RecorderLight,
  "ok" | "warn" | "bad" | "off"
> = {
  off: "off",
  recording: "ok",
  ready: "ok",
  noPicture: "warn",
  startFailed: "bad",
  notConnected: "bad",
};

/**
 * Whether a match played between `startMs` and `endMs` (epoch ms) overlapped
 * any span the recorder reported itself recording (`spans`: [from, to], `to`
 * null while still recording), allowing `slackMs` for the log's clock and the
 * status push's latency.
 */
export function matchWasRecorded(
  startMs: number,
  endMs: number,
  spans: ReadonlyArray<readonly [number, number | null]>,
  nowMs: number,
  slackMs = 30_000,
): boolean {
  return spans.some(
    ([from, to]) =>
      from <= endMs + slackMs && (to ?? nowMs) >= startMs - slackMs,
  );
}
