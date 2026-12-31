/** castlessPressScan.ts — 「不写施放行的按键」清单(`CASTLESS_PRESSES`)的正反向检查。
 *
 * 每个键、每个该职业的玩家、每个回合:
 *  - rows:写出来的施放行数;castless:台账靠光环 / 标记认出的按键数(整回合);
 *  - 反向:一个键两样都是 0,这份样本就证明不了它还活着;
 *  - 台账认出的按键里,三种不该由证据来扣:旁边有自己的施放行(paired,由那一行扣)、升腾赠送的
 *    毁灭之风(gift)、猎人没有生存战术时那一行假死(excluded,cooldownLifecycle.test.ts 钉住不扣);
 *  - 正向:剩下的每一次(expected),实时回放和行动栈在配对时限过去后有没有扣;
 *  - 触发也会挂的标记(`CASTLESS_NO_SPEND` 的 trigger):按键 / 触发 / 说不清各多少;
 *  - early:写出来的那一次,它自己的施放行之前就被说成「没好」、而上一毫秒之前还不是 —— 应为 0。
 * 回放没扣、栈说好了、early 任一非 0 时以非零退出。
 *
 *   npx tsx packages/eval/scripts/castlessPressScan.ts [--part n/m] [--manifest 清单] <日志> …
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import { setActionStack } from "@gladlog/analysis/src/actionWindows/enable";
import {
  CASTLESS_NO_SPEND,
  CASTLESS_PRESSES,
} from "@gladlog/analysis/src/data/auraActivation";
import { prepareAnalysedRound } from "@gladlog/analysis/src/utils/arenaLeave";
import { SAVE_CAST_AURA_PAIR_S } from "@gladlog/analysis/src/utils/auraIntervals";
import { castlessPressesMs } from "@gladlog/analysis/src/utils/cooldowns";
import {
  castlessMarkerAt,
} from "@gladlog/analysis/src/utils/hiddenPress";
import { ascendanceGiftMs } from "@gladlog/analysis/src/utils/offensiveAuraOccurrences";
import { makeReplayCooldown } from "@gladlog/analysis/src/utils/replayCooldown";
import { roundEndMs } from "@gladlog/analysis/src/utils/roundEnd";
import {
  stackProvider,
  stackRoundOf,
} from "@gladlog/analysis/src/utils/stackReadiness";
import { type AtomicArenaCombat, LogEvent } from "@gladlog/parser-compat";

import {
  legacyOf,
  logRounds,
  shortName,
  takeOption,
} from "../src/actionStack/logRounds";
import { roundRawStreams } from "../src/corpus/appCandidates";
import { readManifest } from "../src/corpus/logLines";

const args = process.argv.slice(2);
const [part, parts] = (takeOption(args, "--part") ?? "0/1").split("/").map(Number);
const manifest = takeOption(args, "--manifest");
const files = [...args, ...(manifest ? readManifest(manifest, {}) : [])];

const count = () => ({
  players: 0,
  rows: 0,
  castless: 0,
  paired: 0,
  gift: 0,
  excluded: 0,
  expected: 0,
  atEnd: 0,
  replayMissed: 0,
  stackDown: 0,
  stackUnknown: 0,
  stackReady: 0,
  early: 0,
});
const tally = new Map(Object.keys(CASTLESS_PRESSES).map((id) => [id, count()]));
const markers = new Map<string, Record<ReturnType<typeof castlessMarkerAt>, number>>();
const examples: string[] = [];

await ensureAnalysisData();
setActionStack("D");
let rounds = 0;
for (const [i, file] of files.entries()) {
  if (i % parts! !== part) continue;
  const log = logRounds(file);
  for (const [r, m] of log.rounds.entries()) {
    rounds++;
    const logged = legacyOf(m) as unknown as AtomicArenaCombat;
    const { combat } = prepareAnalysedRound(logged, roundRawStreams(logged as never, log.streams)!);
    const round = stackRoundOf(combat);
    const [start, end] = [combat.startTime, roundEndMs(combat)];
    for (const unit of Object.values(combat.units)) {
      if (!unit.info) continue;
      for (const [id, { trigger }] of Object.entries(CASTLESS_NO_SPEND)) {
        if (!trigger || unit.class !== trigger.holder) continue;
        const kinds = markers.get(id) ?? { press: 0, trigger: 0, unexplained: 0 };
        markers.set(id, kinds);
        for (const a of unit.auraEvents)
          if (
            a.spellId === id &&
            a.srcUnitId === unit.id &&
            a.destUnitId === unit.id &&
            a.logLine.event === LogEvent.SPELL_AURA_APPLIED
          )
            kinds[castlessMarkerAt(unit, id, a.timestamp)]++;
      }
      for (const [id, { holder, rowWithinPairs }] of Object.entries(CASTLESS_PRESSES)) {
        if (unit.class !== holder) continue;
        const t = tally.get(id)!;
        t.players++;
        const ask = (ms: number, cut?: { line: number }) =>
          stackProvider().cooldown(round, unit.id, id, ms, undefined, cut);
        const say = (ms: number, what: string) =>
          examples.push(`${id} ${shortName(file)} r${r} ${((ms - start) / 1000).toFixed(3)} ${what}`);
        const rows = unit.spellCastEvents.filter(
          (c) =>
            c.spellId === id &&
            c.srcUnitId === unit.id &&
            c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
            c.logLine.timestamp >= start &&
            c.logLine.timestamp <= end,
        );
        t.rows += rows.length;
        const waitMs = rowWithinPairs * SAVE_CAST_AURA_PAIR_S * 1000;
        for (const { logLine } of rows) {
          const line = logLine.lineIndex;
          if (line == null) continue;
          if (
            ask(logLine.timestamp, { line })?.state === "down" &&
            ask(logLine.timestamp - waitMs - 1)?.state !== "down"
          ) {
            t.early++;
            say(logLine.timestamp, "down before its own row");
          }
        }
        const presses = castlessPressesMs(unit, id, start, end).filter((ms) => ms >= start && ms <= end);
        t.castless += presses.length;
        const shown = castlessPressesMs({ ...unit, unconsciousRecords: [] }, id, start, end);
        const replay = presses.length
          ? makeReplayCooldown(combat, unit, undefined, undefined, undefined, {
              landings: true,
              castless: true,
            })
          : undefined;
        for (const ms of presses) {
          const other = rows.some((c) => Math.abs(c.logLine.timestamp - ms) <= waitMs)
            ? "paired"
            : id === "384352" && ascendanceGiftMs(unit, ms) !== undefined
              ? "gift"
              : shown.includes(ms)
                ? undefined
                : "excluded";
          if (other) {
            t[other]++;
            continue;
          }
          t.expected++;
          const at = ms + waitMs + 1;
          if (at > end) {
            t.atEnd++;
            continue;
          }
          const live = replay!(at, "live").find((x) => x.id === id);
          if (live?.pressMs !== ms) t.replayMissed++;
          const said = ask(at);
          if (said?.state === "down") t.stackDown++;
          else if (said?.state === "ready") t.stackReady++;
          else t.stackUnknown++;
          if (examples.length < 200)
            say(ms, `live ${live?.state}@${live?.pressMs === ms} stack ${ask(ms - 1)?.state} → ${ask(ms + 1)?.state}/${ask(ms + 1)?.code} → ${said?.state}/${said?.code}`);
        }
      }
    }
  }
}
console.log(`files ${files.filter((_, i) => i % parts! === part).length}, rounds ${rounds}`);
console.table(Object.fromEntries(tally));
console.table(Object.fromEntries(markers));
for (const e of examples) console.log(e);
const all = [...tally.values()];
for (const [id, t] of tally)
  if (!t.rows && !t.castless) console.log(`${id}: neither a row nor evidence in this sample`);
process.exitCode = all.some((t) => t.early || t.stackReady || t.replayMissed) ? 1 : 0;
