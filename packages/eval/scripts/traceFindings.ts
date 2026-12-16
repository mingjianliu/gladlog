import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual, parseArgs } from "node:util";

import { ensureAnalysisData } from "@gladlog/analysis";
import { toLegacyMatch } from "@gladlog/parser-compat";

import { digest, verifyReceipt } from "../src/ab/coachingBatch";
import {
  deathAnchor,
  desktopEvidence,
  traceFindings,
} from "../src/ab/traceFindings";
import {
  candidatesAsTheAppRuns,
  roundRawStreams,
} from "../src/corpus/appCandidates";
import { rawStreamsOfLines, readLogLines } from "../src/corpus/logLines";
import { externalWindows } from "./roundState/externalWindow";
import { parseLines } from "./verify/rounds";

const { arm, ordinal, log, owner, desktop } = parseArgs({
  options: {
    arm: { type: "string" },
    ordinal: { type: "string" },
    log: { type: "string" },
    desktop: { type: "string" },
    owner: { type: "string" },
  },
}).values;
if (!arm || !ordinal || !log || !/^\d+$/.test(ordinal))
  throw new Error(
    "Expected --arm DIR --ordinal N --log FILE [--owner GUID] [--desktop SNAPSHOT]",
  );
const read = (...parts: string[]) => readFileSync(join(arm, ...parts), "utf8");
const entries: {
  ordinal: number;
  file: string;
  matchId: string;
  sha256?: string;
}[] = JSON.parse(read("index.json"));
const rows = entries.filter((r) => r.ordinal === Number(ordinal));
if (rows.length !== 1) throw new Error("Ambiguous or missing ordinal");
const { matchId, file, sha256 } = rows[0];
const k = String(Number(ordinal)).padStart(3, "0");
if (
  file !== "prompts/" + k + ".txt" &&
  file !== "prompts/" + k + "-" + matchId.slice(0, 8) + ".txt"
)
  throw new Error("Unexpected prompt file");
const prompt = read(file),
  promptHash = digest(prompt);
if (sha256 && sha256 !== promptHash) throw new Error("Prompt drift");
const raw =
  desktop && !existsSync(join(arm, "responses", k + ".txt"))
    ? null
    : read("responses", k + ".txt");
const receipt =
  raw !== null && existsSync(join(arm, "responses", k + ".json"))
    ? JSON.parse(
        verifyReceipt(
          JSON.parse(read("responses", k + ".json")),
          promptHash,
          raw,
        ),
      )
    : null;
await ensureAnalysisData();
const lines = readLogLines(log);
const matches = parseLines(lines).filter((m) => m.id === matchId);
if (matches.length !== 1) throw new Error("Ambiguous or missing raw match");
const match = matches[0];
const combat = toLegacyMatch(match);
const actor = owner ?? combat.playerId;
if (!actor || !combat.units[actor]?.info) throw new Error("Missing owner");
const content = rawStreamsOfLines(lines);
const candidates = candidatesAsTheAppRuns(combat, actor, content);
const roster = Object.values(combat.units)
  .filter((u) => u.info)
  .map((u) => String(u.spec));
const trace = traceFindings(matchId, prompt, raw, candidates, roster);
const existing = existsSync(join(arm, "responses-interpolated", k + ".txt"));
if (existing && read("responses-interpolated", k + ".txt") !== trace.rendered)
  throw new Error("Rendered output drift");
const windows = externalWindows(
  combat,
  combat.units[actor],
  candidates,
  roundRawStreams(combat, content),
  lines,
);
const manifestText = existsSync(join(arm, "manifests", k + ".json"))
  ? read("manifests", k + ".json")
  : null;
const manifest = manifestText !== null ? JSON.parse(manifestText) : { matchId };
if (manifest.matchId !== matchId) throw new Error("Manifest mismatch");
// Check the previous exact schema as well as the current one. Empty
// objects and incomplete historical rows must never pass this comparison.
const originalSchema = windows.map(({ id, spell, deathS, points }) => ({
  id,
  spell,
  deathS,
  points: points.map(({ ms, checks }) => ({ ms, checks })),
}));
const windowCheck =
  manifest.externalWindows === undefined
    ? "unrecorded"
    : isDeepStrictEqual(windows, manifest.externalWindows)
      ? "matches"
      : isDeepStrictEqual(originalSchema, manifest.externalWindows)
        ? "matches-original-schema"
        : "drift";
const hash = createHash("sha256");
for (const line of lines) hash.update(line).update("\n");
const identity = {
  matchId,
  owner: actor,
  promptHash,
  responseHash: raw === null ? null : digest(raw),
  roundHash: digest(match.rawLines.join("\n")),
};
const desktopFinal = desktopEvidence(
  desktop ? JSON.parse(readFileSync(desktop, "utf8")) : undefined,
  identity,
  trace,
  candidates,
  roster,
);
console.log(
  JSON.stringify(
    {
      ...trace,
      ...identity,
      desktopFinal,
      recorder: combat.playerId,
      startMs: combat.startTime,
      logHash: hash.digest("hex"),
      manifestHash: manifestText === null ? null : digest(manifestText),
      windowCheck,
      recordedWindows: manifest.externalWindows,

      receipt,
      verifiedRendered: existing,
      events: trace.events.map((e) => ({
        ...e,
        replayedWindow: windows.find((w) => w.id === e.candidate.id),
        deathAnchor: deathAnchor(match, combat, actor, e.candidate),
      })),
    },
    null,
    2,
  ),
);
