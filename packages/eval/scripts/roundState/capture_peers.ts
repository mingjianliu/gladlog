/** Capture anonymous-rate inputs using the production peer window reader.
 * Input is a local public Solo Shuffle download manifest and its raw archives.
 * Output includes private cohort keys for offline disjoint validation only. */
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

import {
  combatUpToRoundOver,
  ensureAnalysisData,
  isHealerSpec,
  peerMedallionWindows,
} from "@gladlog/analysis";
import { type CombatUnitSpec } from "@gladlog/parser-compat";

import aggregate from "../../../analysis/src/data/peerMedallionAggregate.json";
import { parseLogCombats } from "../../src/corpus/candidateMenu";
import { readLogLines } from "../../src/corpus/logLines";
import { splitTeams } from "../../src/explore/storeAccess";

const MIN_RATING = aggregate.minimumPersonalRating;
interface PublicDownload {
  bracket: string;
  fileName: string;
  recorder?: { name: string; spec: string };
}

const [root, shardArg = "0", shardsArg = "1"] = process.argv.slice(2);
const shard = Number(shardArg);
const shards = Number(shardsArg);
if (
  !root ||
  !Number.isInteger(shard) ||
  !Number.isInteger(shards) ||
  shard < 0 ||
  shard >= shards
) {
  throw Error("usage: capture_peers.ts DOWNLOAD_DIR [SHARD SHARDS]");
}
const manifest = JSON.parse(
  readFileSync(join(root, "manifest.json"), "utf8"),
) as PublicDownload[];
const candidates = manifest
  .filter(
    ({ bracket, fileName, recorder }) =>
      bracket === "Rated Solo Shuffle" &&
      fileName === basename(fileName) &&
      /^[a-f0-9]{32}\.txt$/.test(fileName) &&
      existsSync(join(root, fileName)) &&
      !!recorder &&
      isHealerSpec(recorder.spec as CombatUnitSpec),
  )
  .sort((a, b) => a.fileName.localeCompare(b.fileName));
await ensureAnalysisData();
for (const [index, entry] of candidates.entries()) {
  if (index % shards !== shard) continue;
  const archive = entry.fileName;
  const counts = { rounds: 0, verifiedRecorder: 0, eligibleRating: 0 };
  const windows = [];
  try {
    for (const { legacy } of parseLogCombats(
      readLogLines(join(root, archive)),
    )) {
      counts.rounds++;
      const combat = combatUpToRoundOver(legacy);
      const { friends, enemies } = splitTeams(combat);
      // Resolve only the actual recorder. splitTeams also has a fallback for
      // display, unsuitable as cohort or rating evidence.
      const owner = friends.find((p) => p.id === combat.playerId);
      if (
        !owner?.info ||
        owner.name !== entry.recorder?.name ||
        !isHealerSpec(owner.spec)
      )
        continue;
      counts.verifiedRecorder++;
      if (owner.info.personalRating < MIN_RATING) continue;
      counts.eligibleRating++;
      const roster = [...friends, ...enemies].map((p) => p.id).sort();
      for (const window of peerMedallionWindows(
        combat,
        friends,
        enemies,
        owner,
      )) {
        windows.push({
          start: combat.startTime,
          player: owner.id,
          roster,
          rating: owner.info.personalRating,
          spec: owner.spec,
          time: window.atSeconds,
          partyMinHp: window.partyMinHp,
          outcome: window.observedPress !== null,
        });
      }
    }
    console.log(JSON.stringify({ archive, ...counts, windows }));
  } catch (error) {
    console.log(
      JSON.stringify({ archive, error: String(error), ...counts, windows: [] }),
    );
  }
}
