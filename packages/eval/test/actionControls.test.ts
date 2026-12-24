import {
  castCompletionTimes,
  sameMillisecondCastSuccessLines,
} from "@gladlog/analysis/src/utils/castBarOutcomes";
import { historyClock } from "@gladlog/analysis/src/utils/openingHistory";
import {
  type AtomicArenaCombat,
  CombatResult,
  CombatUnitClass,
  CombatUnitSpec,
  type ISpellEvent,
  LogEvent,
} from "@gladlog/parser-compat";
import { expect, it } from "vitest";

import { makeSpellCastEvent, makeUnit } from "../../analysis/test/ported/testHelpers";
import { breakLedger } from "../scripts/roundState/actionBreak";
import { buildActionChannel } from "../scripts/roundState/actionChannel";
import { verifyActionEvidence } from "../scripts/roundState/actionControls";
import { buildActionCooldown } from "../scripts/roundState/actionCooldown";
import { buildActionGcd } from "../scripts/roundState/actionGcd";
import { actionLife } from "../scripts/roundState/actionLife";
import { buildActionReach } from "../scripts/roundState/actionReach";
import { buildActorTimeStop } from "../scripts/roundState/actionRecipient";
import { buildActionTiming } from "../scripts/roundState/actionTiming";
import { type ActionActor, actionHistory } from "../scripts/roundState/alternatives";

const owner = "Player-1-000000AA";
const ally = "Player-1-000000BB";
const radiance = "194509";
const evangelism = "472433";
const opened = 1000;
const castAt = 2000;
const later = 4621;
const closed = 6000;

function spell(
  id: string,
  at: number,
  line: number | undefined,
  event = LogEvent.SPELL_CAST_SUCCESS,
  source = owner,
): ISpellEvent {
  const row = makeSpellCastEvent(id, at, ally, "Ally", source) as ISpellEvent;
  return { ...row, logLine: { ...row.logLine, lineIndex: line, event } };
}

function audit({
  early = spell(radiance, castAt, 11),
  startSource = owner,
  anotherStart = false,
  companion = true,
}: {
  early?: ISpellEvent;
  startSource?: string;
  anotherStart?: boolean;
  companion?: boolean;
} = {}) {
  const unit = makeUnit(owner, {
    class: CombatUnitClass.Priest,
    spec: CombatUnitSpec.Priest_Discipline,
    spellCastEvents: [
      early,
      ...(companion ? [spell(evangelism, castAt + 1, 14)] : []),
      spell("47540", castAt + 1150, 20),
      spell(radiance, later, 30),
    ],
    castStartEvents: [
      spell(radiance, castAt, 10, LogEvent.SPELL_CAST_START, startSource),
      ...(anotherStart ? [spell(radiance, castAt, 9, LogEvent.SPELL_CAST_START)] : []),
    ],
  });
  const combat: AtomicArenaCombat = {
    dataType: "ArenaMatch",
    startTime: opened,
    endTime: closed,
    playerId: owner,
    playerTeamId: null,
    winningTeamId: null,
    units: { [owner]: unit },
    result: CombatResult.Unknown,
    startInfo: { bracket: "3v3", zoneId: "0", isRanked: true },
    rawLines: [],
    durationInSeconds: (closed - opened) / 1000,
    hasAdvancedLogging: true,
    timezone: "UTC",
    wowVersion: "retail",
  };
  const clock = historyClock(opened, combat.rawLines);
  const history = actionHistory(unit, opened, closed);
  const actor: ActionActor = {
    unit,
    ...history,
    clock,
    life: actionLife(combat.units, clock, opened, combat.rawLines),
    breaks: breakLedger(unit, opened, combat.units),
    timeStop: buildActorTimeStop(unit, opened, combat.units),
    channel: buildActionChannel(combat, unit, null, clock),
    timing: buildActionTiming(combat, unit, clock),
    gcd: buildActionGcd(unit, opened, closed, null, combat),
    cooldown: buildActionCooldown(combat, unit, clock),
  };
  const result = verifyActionEvidence(
    combat, new Map([[owner, actor]]), new Set([owner + "/" + radiance]),
    [], buildActionReach(combat, { players: [] }), [],
  );
  const localFloorChecks = Object.entries(result.counts)
    .filter(([key]) => key.startsWith("local-floor-control/"))
    .reduce((sum, [, n]) => sum + n, 0);
  return { ...result, presses: history.presses, localFloorChecks };
}

it("耀的同毫秒回执因福音被过滤时，后续耀保留按键但不再充当起手的读条终点", () => {
  const result = audit();
  expect(result.presses.filter(row => row.spellId === radiance).map(row => row.timestamp)).toEqual([later]);
  expect(result.localFloorChecks).toBe(5);
  expect(result.counts["completion/untrusted-pairing"]).toBe(1);
  expect(result.counts["completion/later-than-model"]).toBeUndefined();
  expect(Object.keys(result.counts).filter(k => /^(estimate|deadline1500)\//.test(k))).toEqual([]);
  expect(result.leads.some(lead => lead.test.startsWith("completion/"))).toBe(false);
  expect(result.untrustedCompletions).toEqual([{
    actor: owner, spell: radiance, ms: castAt,
    startLine: 10, sameMillisecondSuccessLine: 11, discardedEndMs: later,
  }]);
});

it.each([
  ["其他技能", { early: spell(evangelism, castAt, 11) }],
  ["其他施法者", { early: spell(radiance, castAt, 11, LogEvent.SPELL_CAST_SUCCESS, ally) }],
  ["混入他人的起手", { startSource: ally }],
  ["其他事件", { early: spell(radiance, castAt, 11, LogEvent.SPELL_HEAL) }],
  ["早一毫秒的耀", { early: spell(radiance, castAt - 1, 8) }],
  ["同毫秒早于起手", { early: spell(radiance, castAt, 8) }],
  ["缺原始行序", { early: spell(radiance, castAt, undefined) }],
  ["多个同刻起手", { anotherStart: true }],
] as const)("遇到%s仍保留后续完成的原核验", (_name, options) => {
  const result = audit(options);
  expect(result.counts["completion/later-than-model"]).toBe(1);
  expect(result.counts["completion/untrusted-pairing"]).toBeUndefined();
  expect(result.untrustedCompletions).toBeUndefined();
  expect(result.leads).toContainEqual(expect.objectContaining({
    test: "completion/later-than-model",
    ms: castAt,
    refs: expect.arrayContaining(["observed-end:" + later]),
  }));
});

it("过滤后仍有同毫秒耀时沿用原配对和原始控制", () => {
  const result = audit({ companion: false });
  expect(result.presses.filter(row => row.spellId === radiance).map(row => row.timestamp)).toEqual([castAt, later]);
  expect(result.counts["completion/untrusted-pairing"]).toBeUndefined();
  expect(result.counts["completion/later-than-model"]).toBeUndefined();
  expect(result.localFloorChecks).toBe(4);
});

it("同刻有多个成功或起手行序缺失时保留歧义，原配对仍一次只认一行", () => {
  const start = { timestamp: castAt, spellId: radiance, lineIndex: 10 };
  const success = { ...start, lineIndex: 11 };
  const other = { ...success, lineIndex: 12 };
  const laterSuccess = { ...success, timestamp: later, lineIndex: 30 };
  expect(sameMillisecondCastSuccessLines([start], [success, other])).toEqual([undefined]);
  expect(sameMillisecondCastSuccessLines([{ ...start, lineIndex: undefined }], [success])).toEqual([undefined]);
  expect(castCompletionTimes([start], [laterSuccess], 4000)).toEqual([later]);
  expect(castCompletionTimes([start], [laterSuccess, success], 4000)).toEqual([castAt]);
});
