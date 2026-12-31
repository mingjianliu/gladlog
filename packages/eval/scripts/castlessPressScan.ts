/** castlessPressScan.ts — 「可能不写施放行的按键」三张表(`data/auraActivation.ts`)在真实日志上的正反向检查。
 *
 * 从不写行的键(`CASTLESS_PRESSES`):台账认出的每一次,实时回放扣没扣(replayMissed)、行动栈有没有说好了
 * (ready);猎人没有生存战术时那一行假死不扣(excluded,cooldownLifecycle.test.ts 钉住)。
 *
 * 平时写行的键(`CASTLESS_DOUBTS`):每一次证据光环,整回合看旁边有什么 —— 自己的施放行(row)、赠送它的那一行
 * (given)、什么都没有(alone)。行动栈的规则是证据只产生「不知道」,这里在这些时刻去问:
 *  - 证据那一行刚写下、解释它的行还没写的时候:必须是不知道(opened / openedSaid);
 *  - alone 的,之后每 5 秒一次直到它自己的冷却也该转完,中间没有新的施放行:必须是不知道(held / heldSaid)。
 *
 * 一个键什么都没出现过,这份样本就证明不了它还活着。任何一条「必须」不成立时以非零退出。
 *
 *   npx tsx packages/eval/scripts/castlessPressScan.ts [--part n/m] [--manifest 清单] <日志> …
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import { setActionStack } from "@gladlog/analysis/src/actionWindows/enable";
import {
  CASTLESS_DOUBTS,
  CASTLESS_PRESSES,
} from "@gladlog/analysis/src/data/auraActivation";
import { effectiveCooldownSeconds } from "@gladlog/analysis/src/data/spellEffectData";
import { prepareAnalysedRound } from "@gladlog/analysis/src/utils/arenaLeave";
import { SAVE_CAST_AURA_PAIR_S } from "@gladlog/analysis/src/utils/auraIntervals";
import { castlessPressesMs } from "@gladlog/analysis/src/utils/cooldowns";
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

const spent = new Map(
  Object.keys(CASTLESS_PRESSES).map((id) => [
    id,
    { players: 0, castless: 0, excluded: 0, replayMissed: 0, down: 0, unknown: 0, ready: 0 },
  ]),
);
const doubts = new Map(
  Object.keys(CASTLESS_DOUBTS).map((id) => [
    id,
    { players: 0, rows: 0, evidence: 0, row: 0, given: 0, alone: 0, opened: 0, openedSaid: 0, held: 0, heldSaid: 0 },
  ]),
);
const examples: string[] = [];
const PAIR_MS = SAVE_CAST_AURA_PAIR_S * 1000;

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
    const say = (id: string, ms: number, what: string) =>
      examples.push(`${id} ${shortName(file)} r${r} ${((ms - start) / 1000).toFixed(3)} ${what}`);
    for (const unit of Object.values(combat.units)) {
      if (!unit.info) continue;
      const inside = (ms: number) => ms >= start && ms <= end;
      const casts = (id: string) =>
        unit.spellCastEvents.flatMap((c) =>
          c.spellId === id && c.srcUnitId === unit.id && c.logLine.event === LogEvent.SPELL_CAST_SUCCESS && inside(c.timestamp)
            ? [{ ms: c.timestamp, line: c.logLine.lineIndex }]
            : [],
        );
      const auras = (id: string, own: boolean) =>
        unit.auraEvents.flatMap((a) =>
          a.spellId === id && a.destUnitId === unit.id && (!own || a.srcUnitId === unit.id) &&
          a.logLine.event === LogEvent.SPELL_AURA_APPLIED && inside(a.timestamp)
            ? [{ ms: a.timestamp, line: a.logLine.lineIndex }]
            : [],
        );
      for (const [id, holder] of Object.entries(CASTLESS_PRESSES)) {
        if (unit.class !== holder) continue;
        const t = spent.get(id)!;
        t.players++;
        const presses = castlessPressesMs(unit, id, start, end).filter(inside);
        const shown = castlessPressesMs({ ...unit, unconsciousRecords: [] }, id, start, end);
        t.castless += presses.length;
        const replay = presses.length ? makeReplayCooldown(combat, unit) : undefined;
        for (const ms of presses) {
          if (!shown.includes(ms)) {
            t.excluded++;
            continue;
          }
          if (replay!(ms, "live").find((x) => x.id === id)?.pressMs !== ms) t.replayMissed++;
          const { state } = stackProvider().cooldown(round, unit.id, id, ms, undefined, "after")!;
          t[state]++;
          if (state === "ready") say(id, ms, "ready at its own evidence");
        }
      }
      for (const [id, { holder, auraId, given }] of Object.entries(CASTLESS_DOUBTS)) {
        if (unit.class !== holder) continue;
        const t = doubts.get(id)!;
        t.players++;
        const rows = casts(id);
        t.rows += rows.length;
        const gifts = !given ? [] : given.by === "cast" ? casts(given.id) : auras(given.id, false);
        const awayMs = effectiveCooldownSeconds(id)! * 1000;
        for (const { ms, line } of auras(auraId, true)) {
          t.evidence++;
          const near = (x: { ms: number }, w: number) => Math.abs(x.ms - ms) <= w;
          const row = rows.filter((x) => near(x, PAIR_MS));
          const gift = gifts.filter((x) => near(x, given!.withinMs));
          t[row.length ? "row" : gift.length ? "given" : "alone"]++;
          if (line === undefined) continue;
          // 解释它的行都写在它后面
          if ([...row, ...gift].every((x) => x.line !== undefined && x.line > line)) {
            t.opened++;
            const said = stackProvider().cooldown(round, unit.id, id, ms, undefined, { line: line + 1 })!;
            if (said.state !== "unknown") {
              t.openedSaid++;
              say(id, ms, `${said.state}/${said.code} on its own evidence`);
            }
          }
          if (row.length || gift.length) continue;
          const next = rows.find((x) => x.ms > ms)?.ms ?? Infinity;
          for (let at = ms + 1; at < Math.min(ms + awayMs, next, end); at += 5000) {
            t.held++;
            const said = stackProvider().cooldown(round, unit.id, id, at, undefined, "after")!;
            if (said.state !== "unknown") {
              t.heldSaid++;
              say(id, at, `${said.state}/${said.code} ${at - ms} ms after evidence nothing explains`);
            }
          }
        }
      }
    }
  }
}
console.log(`files ${files.filter((_, i) => i % parts! === part).length}, rounds ${rounds}`);
console.table(Object.fromEntries(spent));
console.table(Object.fromEntries(doubts));
for (const e of examples.slice(0, 200)) console.log(e);
for (const [id, t] of spent) if (!t.castless) console.log(`${id}: no evidence in this sample`);
for (const [id, t] of doubts) if (!t.rows && !t.evidence) console.log(`${id}: neither a row nor evidence in this sample`);
process.exitCode =
  [...spent.values()].some((t) => t.replayMissed || t.ready) ||
  [...doubts.values()].some((t) => t.openedSaid || t.heldSaid)
    ? 1
    : 0;
