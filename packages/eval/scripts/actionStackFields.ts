/** actionStackFields.ts — 切出的回合与「写到那一处为止的原始行重新解析」逐字段比(第 3 轮「丙」,2026-12-31)。
 *
 * 比法与具名的合法差异在 src/actionStack/cutFields.ts。重解析一侧每处从头解析一遍,不留缓存。
 * 每个回合:开头、中间、末尾三段各均匀取 --even 处;另在每一类「后来的行会改写前面」的行两侧取点
 * (名单变化、近战双行、无名攻击者、最大生命值迟到、COMBATANT_INFO),每类至多 --most 处。
 * 有未具名的差异、有字段因没有证据退回整回合的值、有一处解析抛错、或一处也没比,都以非零退出。
 *
 *   npx tsx packages/eval/scripts/actionStackFields.ts [--even 6] [--most 6] [--part n/m] [--manifest 清单] <日志> …
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import { setActionStack } from "@gladlog/analysis/src/actionWindows/enable";
import { prepareAnalysedRound } from "@gladlog/analysis/src/utils/arenaLeave";
import { stackRoundOf } from "@gladlog/analysis/src/utils/stackReadiness";

import {
  cutDifferences,
  cutFallbacks,
  cutPlaces,
} from "../src/actionStack/cutFields";
import {
  legacyOf,
  logRounds,
  shortName,
  takeOption,
} from "../src/actionStack/logRounds";
import { rawPrefixes } from "../src/actionStack/rawPrefix";
import { roundRawStreams } from "../src/corpus/appCandidates";
import { readManifest } from "../src/corpus/logLines";

const args = process.argv.slice(2);
const even = Number(takeOption(args, "--even") ?? 6);
const most = Number(takeOption(args, "--most") ?? 6);
const [part, parts] = (takeOption(args, "--part") ?? "0/1").split("/").map(Number);
const manifest = takeOption(args, "--manifest");
const files = [
  ...args,
  ...(manifest ? readManifest(manifest, {}) : []),
];

const seen = new Map<string, { places: Set<string>; files: Set<string>; n: number; ex: string }>();
const note = (path: string, file: string, at: string, ex: string) => {
  const d = seen.get(path) ?? { places: new Set(), files: new Set(), n: 0, ex: `${at} ${ex}` };
  seen.set(path, d);
  d.places.add(at);
  d.files.add(file);
  d.n++;
};
const text = (v: unknown) => (JSON.stringify(v) ?? "undefined").slice(0, 90);

await ensureAnalysisData();
setActionStack("D");
let places = 0;
let rounds = 0;
let read = 0;
for (const [i, file] of files.entries()) {
  if (i % parts! !== part) continue;
  read++;
  const log = logRounds(file);
  for (const [r, m] of log.rounds.entries()) {
    const logged = legacyOf(m);
    const { combat } = prepareAnalysedRound(logged as never, roundRawStreams(logged, log.streams)!);
    const round = stackRoundOf(combat);
    const name = `${shortName(file)} r${r}`;
    rounds++;
    for (const f of cutFallbacks(round)) note(`fallback ${f.split("|")[0]}`, file, name, f);
    const rawAt = rawPrefixes(m.rawLines, round.combat.endTime);
    for (const place of cutPlaces(round, { even, most })) {
      const at = `${name} ${((place.ms - round.combat.startTime) / 1000).toFixed(3)} ${text(place.cut)}`;
      places++;
      try {
        for (const d of cutDifferences(round, rawAt(place.ms, place.cut), place))
          note(d.path, file, at, `cut=${text(d.cut)} raw=${text(d.raw)}`);
      } catch (e) {
        note("threw", file, at, String((e as Error).stack).slice(0, 400));
      }
    }
  }
}
console.log(`files read ${read}, rounds ${rounds}, places compared ${places}, differing paths ${seen.size}`);
for (const [path, d] of [...seen].sort((a, b) => b[1].places.size - a[1].places.size))
  console.log(`${path} | places ${d.places.size} files ${d.files.size} n ${d.n} | ${d.ex}`);
process.exitCode = seen.size || !places ? 1 : 0;
