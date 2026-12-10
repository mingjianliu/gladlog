import type { ParsedLine } from "../l1/types";
import { Segment, ShuffleClose } from "./types";

/** Segment lifecycle events (used to trigger OBS recording): emitted only on a
 * real IDLE<->open transition -- once for a whole shuffle lobby, and not
 * re-emitted when DOUBLE_START swaps segments. */
export interface SegmentOpenInfo {
  bracket: string;
  zoneId: string;
  isRated: boolean;
  /** Epoch ms of the match start line. */
  startTime: number;
}
export interface SegmentCloseInfo {
  /** Epoch ms of the ARENA_MATCH_END line; null for an abnormal close
   * (end() / file rotation). */
  endTime: number | null;
  aborted: boolean;
}

export class Segmenter {
  private matchCallback?: (seg: Segment, end: ParsedLine) => void;
  private shuffleCallback?: (s: ShuffleClose) => void;
  private diagnosticCallback?: (d: { code: string; lineRef?: string }) => void;
  private openCallback?: (info: SegmentOpenInfo) => void;
  private closeCallback?: (info: SegmentCloseInfo) => void;

  private state: "IDLE" | "IN_MATCH" | "IN_SHUFFLE" = "IDLE";
  private currentSegment?: Segment;
  private rounds: Segment[] = [];
  /** The log header's ADVANCED_LOG_ENABLED (COMBAT_LOG_VERSION row), when
   * one was read: false makes every later segment basic whatever its rows
   * decode to (T581 review: a basic row still decodes an empty advanced
   * object). Undefined — no header seen (a tail-started watcher, a sliced
   * archive) — leaves the rows' own reading. */
  private headerAdvanced: boolean | undefined;

  public onMatch(cb: (seg: Segment, end: ParsedLine) => void): void {
    this.matchCallback = cb;
  }

  public onShuffle(cb: (s: ShuffleClose) => void): void {
    this.shuffleCallback = cb;
  }

  public onDiagnostic(
    cb: (d: { code: string; lineRef?: string }) => void,
  ): void {
    this.diagnosticCallback = cb;
  }

  public onOpen(cb: (info: SegmentOpenInfo) => void): void {
    this.openCallback = cb;
  }

  public onClose(cb: (info: SegmentCloseInfo) => void): void {
    this.closeCallback = cb;
  }

  private emitOpen(line: ParsedLine): void {
    this.openCallback?.({
      bracket: line.arenaStart?.bracket ?? "",
      zoneId: line.arenaStart?.zoneId ?? "",
      isRated: line.arenaStart?.isRated ?? false,
      startTime: line.timestamp,
    });
  }

  public push(line: ParsedLine, raw: string): void {
    if (line.eventName === "COMBAT_LOG_VERSION") {
      const i = line.params.indexOf("ADVANCED_LOG_ENABLED");
      if (i >= 0) this.headerAdvanced = line.params[i + 1] === "1";
    }
    if (line.eventName === "ARENA_MATCH_START") {
      const isShuffle = line.arenaStart?.bracket === "Rated Solo Shuffle";
      if (this.state === "IDLE") {
        if (isShuffle) {
          this.state = "IN_SHUFFLE";
          this.rounds = [];
          this.currentSegment = {
            kind: "shuffleRound",
            bracket: line.arenaStart?.bracket ?? "",
            zoneId: line.arenaStart?.zoneId ?? "",
            isRated: line.arenaStart?.isRated ?? false,
            startLine: line,
            records: [],
            rawLines: [raw],
            sequenceNumber: 0,
          };
        } else {
          this.state = "IN_MATCH";
          this.currentSegment = {
            kind: "match",
            bracket: line.arenaStart?.bracket ?? "",
            zoneId: line.arenaStart?.zoneId ?? "",
            isRated: line.arenaStart?.isRated ?? false,
            startLine: line,
            records: [],
            rawLines: [raw],
          };
        }
        this.emitOpen(line);
      } else if (this.state === "IN_MATCH") {
        this.diagnosticCallback?.({ code: "DOUBLE_START" });
        if (isShuffle) {
          this.state = "IN_SHUFFLE";
          this.rounds = [];
          this.currentSegment = {
            kind: "shuffleRound",
            bracket: line.arenaStart?.bracket ?? "",
            zoneId: line.arenaStart?.zoneId ?? "",
            isRated: line.arenaStart?.isRated ?? false,
            startLine: line,
            records: [],
            rawLines: [raw],
            sequenceNumber: 0,
          };
        } else {
          this.state = "IN_MATCH";
          this.currentSegment = {
            kind: "match",
            bracket: line.arenaStart?.bracket ?? "",
            zoneId: line.arenaStart?.zoneId ?? "",
            isRated: line.arenaStart?.isRated ?? false,
            startLine: line,
            records: [],
            rawLines: [raw],
          };
        }
      } else if (this.state === "IN_SHUFFLE") {
        if (this.currentSegment) {
          this.rounds.push(this.currentSegment);
        }
        this.currentSegment = {
          kind: "shuffleRound",
          bracket: line.arenaStart?.bracket ?? "",
          zoneId: line.arenaStart?.zoneId ?? "",
          isRated: line.arenaStart?.isRated ?? false,
          startLine: line,
          records: [],
          rawLines: [raw],
          sequenceNumber: this.rounds.length,
        };
      }
    } else if (line.eventName === "ARENA_MATCH_END") {
      if (this.state === "IN_MATCH") {
        if (this.currentSegment) {
          this.matchCallback?.(this.currentSegment, line);
        }
        this.state = "IDLE";
        this.currentSegment = undefined;
        this.closeCallback?.({ endTime: line.timestamp, aborted: false });
      } else if (this.state === "IN_SHUFFLE") {
        if (this.currentSegment) {
          this.rounds.push(this.currentSegment);
        }
        this.shuffleCallback?.({
          rounds: this.rounds,
          end: line,
        });
        this.state = "IDLE";
        this.currentSegment = undefined;
        this.rounds = [];
        this.closeCallback?.({ endTime: line.timestamp, aborted: false });
      } else {
        this.diagnosticCallback?.({ code: "ORPHAN_END" });
      }
    } else {
      if (this.state !== "IDLE" && this.currentSegment) {
        // records and rawLines advance in lockstep; lineIndex must equal the
        // index the raw line is about to land at -- this is the only
        // alignment point for the event -> raw.txt line-number deep link (B2).
        line.lineIndex = this.currentSegment.rawLines.length;
        this.currentSegment.records.push(line);
        this.currentSegment.rawLines.push(raw);
        if (
          this.headerAdvanced !== false &&
          line.advanced &&
          carriesAdvancedData(line.advanced)
        ) {
          this.currentSegment.hasAdvancedLogging = true;
        }
      }
    }
  }

  public end(): void {
    if (this.state === "IDLE") return;
    if (
      this.state === "IN_SHUFFLE" &&
      this.rounds.length > 0 &&
      this.currentSegment
    ) {
      // Log EOF / mid-shuffle file rotation (#21.8): the rounds already in
      // `this.rounds` are complete, self-contained Segments -- each was
      // pushed the moment the *next* round's ARENA_MATCH_START was seen, and
      // buildShuffleRound derives everything (including its own end time)
      // from the round's own records, never from the shuffle-level `end`
      // line. Only `currentSegment` (the round with no following
      // ARENA_MATCH_START / ARENA_MATCH_END, i.e. genuinely truncated by
      // EOF) is dropped. Flushing here is what stops a rotation from
      // permanently orphaning the recording segments for the rounds that did
      // finish (BACKLOG #1's recording-association surface depends on this
      // per-round callback).
      //
      // `end` is set to the truncated round's own ARENA_MATCH_START line --
      // a real line already captured off the log, not synthesized. It has no
      // `arenaEnd`, so buildShuffle's derived winner/result fall through to
      // the existing "Unknown" outcome (same as any other no-ARENA_MATCH_END
      // case) instead of inventing new shuffle-end semantics.
      this.shuffleCallback?.({
        rounds: this.rounds,
        end: this.currentSegment.startLine,
      });
    }
    this.diagnosticCallback?.({ code: "UNCLOSED_SEGMENT" });
    this.state = "IDLE";
    this.currentSegment = undefined;
    this.rounds = [];
    this.closeCallback?.({ endTime: null, aborted: true });
  }

  public hasOpenSegment(): boolean {
    return this.state !== "IDLE";
  }
}

/** Whether a decoded advanced block is one: it carries the unit's position
 * (`decodeAdvanced` finds the x/y pair; null or NaN when the row has none). A
 * basic-logging row still decodes to an object — empty on a cast, and on a
 * damage or heal row its amounts read as actor and HP (T581 review) —
 * which is no evidence of advanced logging. */
function carriesAdvancedData(a: NonNullable<ParsedLine["advanced"]>): boolean {
  return Number.isFinite(a.x) && Number.isFinite(a.y);
}
