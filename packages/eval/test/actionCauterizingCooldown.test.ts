import * as cooldowns from "@gladlog/analysis/src/utils/cooldowns";
import { parseRawTimestamp } from "@gladlog/analysis/src/utils/rawStreams";
import {
  type AtomicArenaCombat, CombatUnitClass, CombatUnitSpec, type ICombatUnit, type ISpellEvent, LogEvent,
} from "@gladlog/parser-compat";
import { describe, expect, it, vi } from "vitest";

import { makeAuraEvent, makeDispelAction, makeSpellCastEvent, makeUnit } from "../../analysis/test/ported/testHelpers";
import { devastationCauterizingWait } from "../scripts/roundState/actionCauterizingCooldown";
import { buildActionCooldown, historyClock } from "../scripts/roundState/actionCooldown";
import { buildVariableProbe } from "../scripts/roundState/actionVariable";

const cauterize = "374251";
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
  compressed?: boolean;
  earlierDelayed?: boolean;
  splitLag?: boolean;
  self?: boolean;
  mixedTarget?: boolean;
  secondSuccess?: boolean;
  earlierEmpty?: boolean;
  wrongSpell?: boolean;
  removed?: string;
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
  auraList?: string;
  rawSpec?: string;
  offset?: number;
  direct?: boolean;
  restatedTarget?: boolean;
  laterPaid?: number[];
  matchFirst?: boolean;
  emptyAfterFirstAt?: number;
  missingLedgerAnchor?: boolean;
}

function inspect({
  spec = CombatUnitSpec.Evoker_Devastation,
  compressed = false,
  earlierDelayed = false,
  splitLag = false,
  self = false,
  mixedTarget = false,
  secondSuccess = false,
  earlierEmpty = false,
  wrongSpell = false,
  removed = "80240",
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
  auraList = "Player-2,465,1",
  rawSpec = "1467",
  offset = 52000,
  direct = false,
  restatedTarget = false,
  laterPaid = [],
  matchFirst = false,
  emptyAfterFirstAt,
  missingLedgerAnchor = false,
}: Options = {}) {
  const spend = makeSpellCastEvent(cauterize, spendAt, self ? actorId : targetId, "target", actorId) as ISpellEvent;
  const later = laterPaid.map((seconds, i) => {
    const press = makeSpellCastEvent(cauterize, start + seconds, targetId, "target", actorId) as ISpellEvent;
    press.logLine.lineIndex = 80 + 3 * i;
    return press;
  });
  const anchor = matchFirst ? spend : later.at(-1) ?? spend;
  const extraEnd = later.length ? Math.max(anchor.timestamp + offset, later.at(-1)!.timestamp) - start + 10_000 : 0;
  const effects = Array.from({ length: effectCopies }, (_, index) =>
    makeDispelAction(splitLag && index ? spendAt + 51 : effectTime, effectSource, self ? actorId : mixedTarget && index ? otherAllyId : effectTarget,
      wrongSpell ? "365585" : cauterize, index ? "262115" : removed, "Removed"),
  );
  for (const [i, press] of later.entries()) {
    const effect = makeDispelAction(press.timestamp - 1, actorId, targetId, cauterize, "80240", "Removed");
    effect.logLine.lineIndex = 81 + 3 * i;
    effects.push(effect);
  }
  if (earlierDelayed) effects.unshift(makeDispelAction(start + 1600, actorId, targetId, cauterize, "80240", "Removed"));
  const second = makeSpellCastEvent(cauterize, spendAt - 1, otherAllyId, "other", actorId);
  const empty = makeSpellCastEvent(cauterize, start + 1500, targetId, "target", actorId);
  const emptyAfterFirst = emptyAfterFirstAt == null ? [] : [
    makeSpellCastEvent(cauterize, start + emptyAfterFirstAt, targetId, "target", actorId),
  ];
  const spells = [...(earlierEmpty ? [empty] : []), ...(secondSuccess ? [second] : []), spend, ...emptyAfterFirst, ...later];
  const actor = makeUnit(actorId, {
    spec,
    class: CombatUnitClass.Evoker,
    info: { teamId: "0", talents: unresolved ? [] : [{ id1: 93294, id2: 115602, count: 1 }], pvpTalents: [] },
    spellCastEvents: spells,
    actionOut: effects,
    auraEvents: rateAura ? [
      makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, rateAura, spendAt + 100, otherAllyId, actorId),
    ] : [],
  }) as ICombatUnit;
  const target = makeUnit(targetId, {
    class: unknownAlly ? CombatUnitClass.None : CombatUnitClass.Priest,
    spec: unknownAlly ? CombatUnitSpec.None : CombatUnitSpec.Priest_Holy,
    info: { teamId: "0" },
    auraEvents: Array.from({ length: restatedTarget ? 6 : 0 }, (_, i) =>
      makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, String(100 + i), effectTime + 5, otherAllyId, targetId)),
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
          ? "," + "0,".repeat(22) + rawSpec + ",[(93294,115602,1)],(),[],[" + auraList + "],0,0"
          : "")),
    ...Array.from({ length: Math.max(65, Math.ceil(extraEnd / 1000)) }, (_, index) => (index + 1) * 1000)
      .filter((ms) => !gap || ms < 8000 || ms > 15000)
      .map((ms) => timestamp(ms) + "  SPELL_HEAL"),
  ];
  const combat = {
    startTime: start,
    endTime: start + Math.max(68000, extraEnd),
    rawLines,
    units: Object.fromEntries(roster.map((unit) => [unit.id, unit])),
  } as unknown as AtomicArenaCombat;
  const read = {
    id: cauterize, name: "Cauterizing Flame", kind: "defensive" as const, state: "unknown" as const,
    pressMs: anchor.timestamp, readyMs: null, nextPressMs: null,
    variableRecovery: true, basis: "冷却可能提前恢复",
  };
  const prior = anchor;
  if (direct) {
    const entry = cooldowns.unitCooldownEntry(actor, combat, cauterize)!;
    if (missingLedgerAnchor)
      entry.casts = entry.casts.map(c => ({ ...c, timeSeconds: c.timeSeconds + 0.001 }));
    return devastationCauterizingWait(combat, actor, anchor.timestamp + offset, prior, read, start, () => false, entry);
  }
  return compressed
    ? buildVariableProbe(combat, actor, () => true)(cauterize, anchor.timestamp + offset, prior, read, start)
    : buildActionCooldown(combat, actor, historyClock(start, rawLines))(
      cauterize, anchor.timestamp + offset, read, offset > 0 ? prior : undefined, targetId,
    );
}

describe("Devastation Cauterizing Flame personal cooldown", () => {
  it("fills an otherwise unknown fixed timer from the caster and beneficiary", () => {
    expect(inspect()).toMatchObject({
      state: "restricted",
      code: "devastation-cauterizing-dispel-timer",
      refs: expect.arrayContaining(["roster-relative-line:2", "timer-ms:60000"]),
    });
  });

  it.each([
    ["Augmentation", { spec: CombatUnitSpec.Evoker_Augmentation }],
    ["Preservation", { spec: CombatUnitSpec.Evoker_Preservation }],
    ["other source", { effectSource: otherAllyId }],
    ["wrong recipient", { effectTarget: otherAllyId }],
    ["without a receipt", { effectCopies: 0 }],
    ["an earlier ambiguous empty cast", { earlierEmpty: true, earlierDelayed: true }],
    ["an on-time dispel and a late one", { effectCopies: 2, splitLag: true }],
    ["conflicting targets", { mixedTarget: true, effectCopies: 2 }],
    ["late dispel", { effectTime: spendAt + 51 }],
    ["early dispel", { effectTime: spendAt - 51 }],
    ["other cleanse", { wrongSpell: true }],
    ["no removed spell", { removed: "0" }],
    ["overlapping successful casts", { secondSuccess: true }],
    ["a compressed clock", { compressed: true }],
    ["a future receipt", { effectTime: spendAt + 52001 }],
    ["Flow State", { rateAura: "390148" }],
    ["Time Skip", { rateAura: "404977" }],
    ["Temporal Burst", { rateAura: "431698" }],
    ["external rate aura", { rateAura: "328622" }],
    ["possible external caster", { paladinAlly: true }],
    ["missing roster witness", { missingRoster: true }],
    ["opening acceleration", { auraList: "Player-2,328622,1" }],
    ["missing opening auras", { auraList: "" }],
    ["different opening spec", { rawSpec: "1468" }],
    ["unresolved loadout", { unresolved: true }],
    ["unknown allied class", { unknownAlly: true }],
    ["a clock gap", { gap: true }],
    ["the activation timestamp", { offset: 0 }],
  ] as const)("keeps the prior result for %s", (_, options) => {
    expect(inspect(options)?.code).not.toBe("devastation-cauterizing-dispel-timer");
  });

  it.each([-50, 50])("accepts a receipt at the ledger boundary (%i ms)", (delta) => {
    expect(inspect({ effectTime: spendAt + delta })?.code).toBe("devastation-cauterizing-dispel-timer");
  });

  it("waits for the complete restatement interval following a late dispel effect", () => {
    expect(inspect({ effectTime: spendAt + 10, offset: 15, direct: true })).toBeUndefined();
    expect(inspect({ effectTime: spendAt + 10, offset: 16, direct: true })?.code).toBe("devastation-cauterizing-dispel-timer");
    expect(inspect({ effectTime: spendAt + 10, offset: 16, direct: true, restatedTarget: true })).toBeUndefined();
  });

  it("does not override a shorter known floor", () => {
    const floor = vi.spyOn(cooldowns, "earliestCooldownSecondsFor").mockReturnValue(55);
    try {
      expect(inspect()?.code).not.toBe("devastation-cauterizing-dispel-timer");
      expect(floor).toHaveBeenCalled();
    } finally {
      floor.mockRestore();
    }
    expect(inspect()?.code).toBe("devastation-cauterizing-dispel-timer");
  });

  it("accepts a matched self dispel", () => {
    expect(inspect({ self: true })?.code).toBe("devastation-cauterizing-dispel-timer");
  });

  it("accepts different effects removed by one press", () => {
    expect(inspect({ effectCopies: 2 })?.code).toBe("devastation-cauterizing-dispel-timer");
  });

  it("does not let a separately logged earlier empty press erase the later confirmed spend", () => {
    expect(inspect({ earlierEmpty: true })?.code).toBe("devastation-cauterizing-dispel-timer");
  });

  it("preserves the existing stronger prefix result", () => {
    expect(inspect({ offset: 2000 })?.code).toBe("variable-prefix-floor");
  });

  it("ends at the conservative millisecond boundary from the earlier dispel", () => {
    expect(inspect({ offset: 59498 })?.code).toBe("devastation-cauterizing-dispel-timer");
    expect(inspect({ offset: 59499 })?.code).not.toBe("devastation-cauterizing-dispel-timer");
  });
});

it("keeps the Cauterizing Flame wait before later paid presses can enter the read", () => {
  for (const direct of [false, true]) {
    for (const offset of [52000, 55000]) {
      const read = inspect({ laterPaid: [58000, 62000], matchFirst: true, direct, offset });
      expect(read).toMatchObject({ code: "devastation-cauterizing-dispel-timer", state: "restricted" });
    }
  }
  const stale = inspect({ laterPaid: [58000], matchFirst: true, offset: 55100, direct: true });
  expect(stale).toBeUndefined();
});

it("withdraws the Cauterizing Flame wait for 59999ms but keeps it for 60000ms between true dispels", () => {
  const short = inspect({ laterPaid: [62999] });
  expect(short).toMatchObject({ code: "variable", state: "unknown" });
  const exact = inspect({ laterPaid: [63000] });
  expect(exact).toMatchObject({ code: "devastation-cauterizing-dispel-timer", state: "restricted" });
});

it("withholds a fixed wait after a paid dispel and an empty success within its timer", () => {
  const paidThenEmpty = inspect({ laterPaid: [63000], emptyAfterFirstAt: 10000 });
  expect(paidThenEmpty).toMatchObject({ code: "variable", state: "unknown" });
  const beforePayment = inspect({ earlierEmpty: true, laterPaid: [63000] });
  expect(beforePayment).toMatchObject({ code: "devastation-cauterizing-dispel-timer", state: "restricted" });
});

it("requires the matched Cauterizing Flame to exist in the clipped ledger even for a single spend", () => {
  expect(inspect({ direct: true })).toMatchObject({ code: "devastation-cauterizing-dispel-timer" });
  expect(inspect({ direct: true, missingLedgerAnchor: true })).toBeUndefined();
});
