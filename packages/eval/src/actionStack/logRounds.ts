/** logRounds.ts — a log file as the action stack's scripts read it: its rounds
 * and the file's raw streams with the opening's lines. */
import {
  type RawStreamsAbsolute,
  rawStreamsAbsoluteCollector,
} from "@gladlog/analysis/src/utils/rawStreams";
import { GladLogParser, type GladMatch } from "@gladlog/parser";
import { toLegacyMatch } from "@gladlog/parser-compat";

import { forEachLogFileLine } from "../corpus/logLines";

export type Legacy = ReturnType<typeof toLegacyMatch>;

export function logRounds(file: string): {
  rounds: GladMatch[];
  /** the rounds of each Solo Shuffle of the file, in log order */
  lobbies: GladMatch[][];
  streams: RawStreamsAbsolute;
} {
  const rounds: GladMatch[] = [];
  const lobbies: GladMatch[][] = [];
  const raw = rawStreamsAbsoluteCollector({ roundLines: true });
  const parser = new GladLogParser();
  parser.on("match", (m) => rounds.push(m));
  parser.on("shuffle", (s) => {
    const lobby = s.rounds as unknown as GladMatch[];
    lobbies.push(lobby);
    rounds.push(...lobby);
  });
  forEachLogFileLine(file, (line) => {
    raw.push(line);
    parser.push(line);
  });
  parser.end();
  return { rounds, lobbies, streams: raw.result() };
}

/** A round object of its own: nothing another reading kept is on it. */
export const legacyOf = (m: GladMatch): Legacy =>
  toLegacyMatch({ ...m, rawLines: [] } as GladMatch);

export const shortName = (file: string) => file.split("/").pop()!.slice(0, 8);

/** `--name value` taken out of an argument list. */
export function takeOption(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i < 0 ? undefined : args.splice(i, 2)[1];
}
