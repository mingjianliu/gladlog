import { parseLine } from "./l1/parseLine";
import {
  type SegmentCloseInfo,
  Segmenter,
  type SegmentOpenInfo,
} from "./l2/segmenter";
import { Segment, ShuffleClose } from "./l2/types";
import { buildMatch, buildShuffle } from "./l3/compose";
import type { GladMatch, GladShuffle } from "./l3/model";

export type { SegmentCloseInfo, SegmentOpenInfo };

interface EventMap {
  matchSegment: (seg: Segment) => void;
  shuffleSegments: (s: ShuffleClose) => void;
  diagnostic: (d: { code: string; lineRef?: string }) => void;
  match: (m: GladMatch) => void;
  shuffle: (s: GladShuffle) => void;
  segmentOpen: (info: SegmentOpenInfo) => void;
  segmentClose: (info: SegmentCloseInfo) => void;
}

export class GladLogParser {
  private timezone?: string;
  private wowVersion?: "retail";
  private segmenter: Segmenter;

  private linesTotal = 0;
  private linesDropped = 0;
  private segmentsDropped = 0;

  private listeners: {
    [K in keyof EventMap]?: EventMap[K][];
  } = {};

  constructor(opts?: { timezone?: string; wowVersion?: "retail" }) {
    this.timezone = opts?.timezone;
    this.wowVersion = opts?.wowVersion;
    this.segmenter = new Segmenter();

    this.segmenter.onMatch((seg, end) => {
      this.emit("matchSegment", seg);
      try {
        const m = buildMatch(seg, end, this.timezone);
        this.emit("match", m);
      } catch {
        this.emit("diagnostic", { code: "BUILD_FAILED" });
      }
    });

    this.segmenter.onShuffle((s) => {
      this.emit("shuffleSegments", s);
      try {
        const shuffle = buildShuffle(s, this.timezone);
        this.emit("shuffle", shuffle);
      } catch {
        this.emit("diagnostic", { code: "BUILD_FAILED" });
      }
    });

    this.segmenter.onOpen((info) => this.emit("segmentOpen", info));
    this.segmenter.onClose((info) => this.emit("segmentClose", info));

    this.segmenter.onDiagnostic((d) => {
      this.emit("diagnostic", d);
      if (d.code === "UNCLOSED_SEGMENT" || d.code === "DOUBLE_START") {
        this.segmentsDropped++;
      }
    });
  }

  public push(rawLine: string): void {
    // Splitting a CRLF log on \n leaves a trailing \r, which contaminates the
    // last parameter of every event (confirmed: the UNIT_DIED feign flag
    // "1\r" !== "1", so every Feign Death was recorded as a real death)
    if (rawLine.endsWith("\r")) {
      rawLine = rawLine.slice(0, -1);
    }
    if (rawLine.length === 0) return;
    const firstChar = rawLine.charCodeAt(0);
    if (firstChar <= 0x20 && rawLine.trim().length === 0) return;
    this.linesTotal++;
    const parsed = parseLine(rawLine, { timezone: this.timezone });
    if (parsed === null) {
      this.linesDropped++;
    } else {
      this.segmenter.push(parsed, rawLine);
    }
  }

  public end(): void {
    this.segmenter.end();
  }

  public on<K extends keyof EventMap>(event: K, cb: EventMap[K]): this {
    if (!this.listeners[event]) {
      this.listeners[event] = [];
    }
    this.listeners[event]!.push(cb);
    return this;
  }

  public stats(): {
    linesTotal: number;
    linesDropped: number;
    segmentsDropped: number;
  } {
    return {
      linesTotal: this.linesTotal,
      linesDropped: this.linesDropped,
      segmentsDropped: this.segmentsDropped,
    };
  }

  public hasOpenSegment(): boolean {
    return this.segmenter.hasOpenSegment();
  }

  private emit<K extends keyof EventMap>(
    event: K,
    data: Parameters<EventMap[K]>[0],
  ): void {
    const list = this.listeners[event];
    if (list) {
      for (const cb of list) {
        cb(data as any);
      }
    }
  }
}
