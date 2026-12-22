import { unitCooldownEntry } from "@gladlog/analysis/src/utils/cooldowns";
import { parseRawTimestamp } from "@gladlog/analysis/src/utils/rawStreams";
import {
  type AtomicArenaCombat, CombatUnitClass, CombatUnitSpec, type ICombatUnit, type ISpellEvent, LogEvent,
} from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import { makeAuraEvent, makeSpellCastEvent, makeUnit } from "../../analysis/test/ported/testHelpers";
import { buildActionCooldown, historyClock } from "../scripts/roundState/actionCooldown";
import { unmodifiedDevastationLedger } from "../scripts/roundState/actionDevastationRecovery";
import { devastationTimeStopWait, unmodifiedTimeStopLedger } from "../scripts/roundState/actionTimeStopCooldown";

const timeStop = "378441";
const actorId = "Player-1";
const targetId = "Player-2";
const otherAllyId = "Player-3";
const timestamp = (offset: number) => {
  const minute = String(Math.floor(offset / 60_000)).padStart(2, "0");
  const second = ((offset % 60_000) / 1000).toFixed(3).padStart(6, "0");
  return "12/6/2026 17:" + minute + ":" + second + "-6";
};
const start = parseRawTimestamp(timestamp(0))!;
const spendAt = start + 3000;
const effectAt = spendAt - 1;

interface Options {
  spec?: CombatUnitSpec;
  selected?: boolean;
  effectSource?: string;
  effectTarget?: string;
  effectTime?: number;
  effectCopies?: number;
  rateAura?: string;
  paladinAlly?: boolean;
  missingRoster?: boolean;
  gap?: boolean;
  unknownAlly?: boolean;
  unresolved?: boolean;
  rawPick?: string;
  auraList?: string;
  rawSpec?: string;
  offset?: number;
  direct?: boolean;
  restatedTarget?: boolean;
  laterPaid?: number[];
  matchFirst?: boolean;
  missingLedgerAnchor?: boolean;
}

function inspect({
  spec = CombatUnitSpec.Evoker_Devastation,
  selected = true,
  effectSource = actorId,
  effectTarget = targetId,
  effectTime = effectAt,
  effectCopies = 1,
  rateAura,
  paladinAlly = false,
  missingRoster = false,
  gap = false,
  unknownAlly = false,
  unresolved = false,
  rawPick = timeStop,
  auraList = "Player-2,465,1",
  rawSpec = "1467",
  offset = 40000,
  direct = false,
  restatedTarget = false,
  laterPaid = [],
  matchFirst = false,
  missingLedgerAnchor = false,
}: Options = {}) {
  const spend = makeSpellCastEvent(timeStop, spendAt, targetId, "target", actorId) as ISpellEvent;
  const later = laterPaid.map((seconds, i) => {
    const press = makeSpellCastEvent(timeStop, start + seconds, targetId, "target", actorId) as ISpellEvent;
    press.logLine.lineIndex = 80 + 3 * i;
    return press;
  });
  const anchor = matchFirst ? spend : later.at(-1) ?? spend;
  const extraEnd = later.length ? Math.max(anchor.timestamp + offset, later.at(-1)!.timestamp) - start + 10_000 : 0;
  const actor = makeUnit(actorId, {
    spec,
    class: CombatUnitClass.Evoker,
    info: { teamId: "0", talents: unresolved ? [] : [{ id1: 93294, id2: 115602, count: 1 }], pvpTalents: selected ? [timeStop] : [] },
    spellCastEvents: [spend, ...later],
    auraEvents: rateAura ? [
      makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, rateAura, spendAt + 100, otherAllyId, actorId),
    ] : [],
  }) as ICombatUnit;
  const target = makeUnit(targetId, {
    class: unknownAlly ? CombatUnitClass.None : CombatUnitClass.Priest,
    spec: unknownAlly ? CombatUnitSpec.None : CombatUnitSpec.Priest_Holy,
    info: { teamId: "0" },
    auraEvents: [...Array.from({ length: effectCopies }, () =>
      makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, timeStop, effectTime, effectSource, effectTarget)),
      ...later.map((press, i) => {
        const aura = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, timeStop, press.timestamp - 1, actorId, targetId);
        aura.logLine.lineIndex = 81 + 3 * i;
        return aura;
      }),
      ...Array.from({ length: restatedTarget ? 5 : 0 }, (_, i) =>
        makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, String(100 + i), effectTime + 5, otherAllyId, targetId))],
  }) as ICombatUnit;
  const roster = [actor, target, ...Array.from({ length: 4 }, (_, index) => {
    const paladin = index === 0 && paladinAlly;
    return makeUnit("Player-" + (index + 3), {
      spec: paladin ? CombatUnitSpec.Paladin_Holy : CombatUnitSpec.Priest_Holy,
      class: paladin ? CombatUnitClass.Paladin : CombatUnitClass.Priest,
      info: { teamId: index === 0 ? "0" : "1" },
    }) as ICombatUnit;
  })];
  const rawLines = [
    timestamp(0) + "  ARENA_MATCH_START,572,42,Rated Solo Shuffle,0",
    ...roster.filter((unit) => !missingRoster || unit.id !== otherAllyId)
      .map((unit) => timestamp(0) + "  COMBATANT_INFO," + unit.id + "," + unit.info!.teamId +
        (unit.id === actorId
          ? "," + "0,".repeat(22) + rawSpec + ",[(93294,115602,1)],(" + rawPick + "),[],[" + auraList + "],0,0"
          : "")),
    ...Array.from({ length: Math.max(50, Math.ceil(extraEnd / 1000)) }, (_, index) => (index + 1) * 1000)
      .filter((ms) => !gap || ms < 8000 || ms > 15000)
      .map((ms) => timestamp(ms) + "  SPELL_HEAL"),
  ];
  const combat = {
    startTime: start,
    endTime: start + Math.max(55000, extraEnd),
    rawLines,
    units: Object.fromEntries(roster.map((unit) => [unit.id, unit])),
  } as unknown as AtomicArenaCombat;
  if (direct) {
    const entry = unitCooldownEntry(actor, combat, timeStop)!;
    if (missingLedgerAnchor)
      entry.casts = entry.casts.map(c => ({ ...c, timeSeconds: c.timeSeconds + 0.001 }));
    return devastationTimeStopWait(combat, actor, anchor.timestamp + offset, anchor,
      { pressMs: anchor.timestamp, variableRecovery: true, basis: "冷却可能提前恢复" }, start, () => false, entry) ?? { code: "unknown" };
  }
  return buildActionCooldown(combat, actor, historyClock(start, rawLines))(
    timeStop, anchor.timestamp + offset,
    {
      id: timeStop, name: "Time Stop", kind: "defensive", state: "unknown",
      pressMs: anchor.timestamp, readyMs: null, nextPressMs: null,
      variableRecovery: true, basis: "冷却可能提前恢复",
    },
    offset > 0 ? anchor : undefined,
    targetId,
  );
}

describe("Devastation Time Stop personal cooldown", () => {
  it("fills an otherwise unknown fixed timer from the caster and beneficiary", () => {
    expect(inspect()).toMatchObject({
      state: "restricted",
      code: "devastation-time-stop-timer",
      refs: expect.arrayContaining(["roster-relative-line:2", "timer-ms:45000"]),
    });
  });

  it.each([
    ["Augmentation", { spec: CombatUnitSpec.Evoker_Augmentation }],
    ["Preservation", { spec: CombatUnitSpec.Evoker_Preservation }],
    ["no PvP selection", { selected: false }],
    ["other source", { effectSource: otherAllyId }],
    ["wrong recipient", { effectTarget: otherAllyId }],
    ["without a receipt", { effectCopies: 0 }],
    ["two receipts", { effectCopies: 2 }],
    ["a future receipt", { effectTime: spendAt + 40001 }],
    ["Flow State", { rateAura: "390148" }],
    ["Time Skip", { rateAura: "404977" }],
    ["Temporal Burst", { rateAura: "431698" }],
    ["external rate aura", { rateAura: "328622" }],
    ["possible external caster", { paladinAlly: true }],
    ["missing roster witness", { missingRoster: true }],
    ["opening acceleration", { auraList: "Player-2,328622,1" }],
    ["missing opening auras", { auraList: "" }],
    ["different opening spec", { rawSpec: "1468" }],
    ["missing raw selection", { rawPick: "378444" }],
    ["unresolved loadout", { unresolved: true }],
    ["unknown allied class", { unknownAlly: true }],
    ["a clock gap", { gap: true }],
    ["the activation timestamp", { offset: 0 }],
  ] as const)("keeps the prior result for %s", (_, options) => {
    expect(inspect(options).code).not.toBe("devastation-time-stop-timer");
  });

  it("waits for the complete restatement interval following a late recipient effect", () => {
    expect(inspect({ effectTime: spendAt + 10, offset: 15, direct: true }).code).toBe("unknown");
    expect(inspect({ effectTime: spendAt + 10, offset: 16, direct: true }).code).toBe("devastation-time-stop-timer");
    expect(inspect({ effectTime: spendAt + 10, offset: 16, direct: true, restatedTarget: true }).code).toBe("unknown");
  });

  it("preserves the existing stronger prefix result", () => {
    expect(inspect({ offset: 2000 }).code).toBe("variable-prefix-floor");
  });

  it("ends at the conservative millisecond boundary from the earlier aura", () => {
    expect(inspect({ offset: 44498 }).code).toBe("devastation-time-stop-timer");
    expect(inspect({ offset: 44499 }).code).not.toBe("devastation-time-stop-timer");
  });
});

it("requires an unmodified Time Stop ledger", () => {
  type Entry = Parameters<typeof unmodifiedTimeStopLedger>[0];
  const entry = { spellId: timeStop, charges: 1, cooldownSeconds: 45, casts: [{}] } as Entry;
  expect(unmodifiedTimeStopLedger(entry)).toBe(true);
  for (const changed of [
    { earliestCooldownSeconds: 35 }, { rateWindows: [{}] },
    { casts: [{ reductions: [{ atSeconds: 2, seconds: 5 }] }] },
    { casts: [{ freeRecast: true }] }, { casts: [{ timedAtLatest: true }] },
    { casts: [{ unreleased: true }] }, { casts: [{ cooldownSecondsOverride: 30 }] },
  ]) expect(unmodifiedTimeStopLedger({ ...entry, ...changed } as Entry)).toBe(false);
});

it.each([
  ["378441", 45_000, false],
  ["374251", 60_000, true],
] as const)("accounts for earlier paid casts of %s at the exact recovery boundary", (id, timer, emptyAllowed) => {
  const early = { timeSeconds: 5 };
  const empty = { timeSeconds: 1, freeRecast: true, unreleased: true, cooldownSecondsOverride: 0 } as const;
  const history = emptyAllowed ? [empty, early] : [early];
  const entry = { spellId: id, charges: 1, cooldownSeconds: timer / 1000 };
  expect(unmodifiedDevastationLedger({
    ...entry, casts: [...history, { timeSeconds: (5000 + timer) / 1000 }],
  }, id, timer, emptyAllowed)).toBe(true);
  expect(unmodifiedDevastationLedger({
    ...entry, casts: [...history, { timeSeconds: (4999 + timer) / 1000 }],
  }, id, timer, emptyAllowed)).toBe(false);
});

it("keeps the Time Stop wait at 43 seconds when 47- and 51-second presses are still outside the prefix", () => {
  for (const direct of [false, true]) {
    for (const offset of [40000, 44000]) {
      const read = inspect({ laterPaid: [47000, 51000], matchFirst: true, direct, offset });
      expect(read).toMatchObject({ code: "devastation-time-stop-timer", state: "restricted" });
    }
  }
  const stale = inspect({ laterPaid: [47000], matchFirst: true, offset: 44100, direct: true });
  expect(stale.code).toBe("unknown");
});

it("withdraws the Time Stop wait for 44999ms but keeps it for 45000ms between two visible paid presses", () => {
  const short = inspect({ laterPaid: [47999], offset: 40000 });
  expect(short).toMatchObject({ code: "variable", state: "unknown" });
  const exact = inspect({ laterPaid: [48000], offset: 40000 });
  expect(exact).toMatchObject({ code: "devastation-time-stop-timer", state: "restricted" });
});

it("requires the matched Time Stop to exist in the clipped ledger even for a single spend", () => {
  expect(inspect({ direct: true }).code).toBe("devastation-time-stop-timer");
  expect(inspect({ direct: true, missingLedgerAnchor: true }).code).toBe("unknown");
});

it("allows an empty Cauterizing Flame success at the full timer, and no earlier", () => {
  const paid = { timeSeconds: 5 };
  const last = { timeSeconds: 130 };
  const before = { timeSeconds: 1, freeRecast: true, unreleased: true, cooldownSecondsOverride: 0 } as const;
  const entry = { spellId: "374251", charges: 1, cooldownSeconds: 60 };
  for (const [at, expected] of [[10, false], [64.999, false], [65, true], [70, true]] as const) {
    expect(unmodifiedDevastationLedger({
      ...entry, casts: [before, paid, { ...before, timeSeconds: at }, last],
    }, "374251", 60_000, true)).toBe(expected);
  }
});
