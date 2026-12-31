/** actionStackEarlier.ts — 单排前几回合按过这个按钮,能不能当「有这个按钮」的证据(替换预演,2026-12-31)。
 *
 * 开关 ACTION_STACK_FLAGS.earlierRounds 默认关,产品里没有接前几回合;这里把同一场的回合交给它,
 * 同一回合同一批问题各读一遍(都开着对敌开场证明),只报变了的格子:由未知变已知的按钮秒数、
 * 之后的按键(支持)和被拒的按键(反驳)。真值的读法全在 src/actionStack/logTruth.ts。
 *
 *   npx tsx packages/eval/scripts/actionStackEarlier.ts <单排日志> …
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import { withEarlierRounds } from "@gladlog/analysis/src/actionWindows/earlierRounds";
import { setActionStack } from "@gladlog/analysis/src/actionWindows/enable";
import { prepareAnalysedRound } from "@gladlog/analysis/src/utils/arenaLeave";

import { legacyOf, logRounds, shortName } from "../src/actionStack/logRounds";
import { bump, type Example, type Tally, truthOf } from "../src/actionStack/logTruth";
import { roundRawStreams } from "../src/corpus/appCandidates";

const files = process.argv.slice(2);
if (!files.length) {
  console.error("usage: actionStackEarlier.ts <log> …");
  process.exit(2);
}
await ensureAnalysisData();
const before: Tally = {};
const after: Tally = {};
const against: string[] = [];
let rounds = 0;
for (const file of files) {
  const log = logRounds(file);
  const lobby = log.rounds.map(legacyOf);
  if (lobby.length < 2) continue;
  for (const [i, legacy] of lobby.entries()) {
    rounds++;
    const read = (earlierRounds: boolean) => {
      const back = setActionStack("D", { foeOpening: true, earlierRounds });
      try {
        const { combat, rawStreams } = prepareAnalysedRound(
          withEarlierRounds(legacy as never, lobby as never) as never,
          roundRawStreams(legacy, log.streams),
        );
        return truthOf(combat as never, rawStreams!, legacy.playerId as string);
      } finally {
        back();
      }
    };
    const [a, b] = [read(false), read(true)];
    for (const [k, n] of Object.entries(a.tally)) bump(before, k, n);
    for (const [k, n] of Object.entries(b.tally)) bump(after, k, n);
    const key = (e: Example) => `${e.kind}|${e.unit}|${e.id}|${e.t}`;
    const known = new Set(a.examples.map(key));
    for (const e of b.examples)
      if (!known.has(key(e)) && /ready refused|refused-but-ready/.test(e.kind))
        against.push(`${shortName(file)} r${i} ${JSON.stringify(e)}`);
  }
}
console.log(`回合 ${rounds}`);
for (const k of [...new Set([...Object.keys(before), ...Object.keys(after)])].sort())
  if ((before[k] ?? 0) !== (after[k] ?? 0))
    console.log(`${k}: ${before[k] ?? 0} → ${after[k] ?? 0}`);
console.log(`被拒的按键反驳:${against.length}`);
for (const line of against) console.log(line);
