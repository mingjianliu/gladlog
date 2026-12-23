import { CombatUnitSpec, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import { whitelistedIntervalsInDeathWindow } from "../src/utils/counterfactual";
import { createRoundDefense, DefensiveState } from "../src/utils/defensiveLifecycle";
import {
  enemyDefensiveEvents,
  fullImmunityIntervals,
} from "../src/utils/enemyDefensives";
import { makeUnit } from "./ported/testHelpers";
beforeAll(async () => {
  await ensureAnalysisData();
});
const T = 1000000;
const up = LogEvent.SPELL_AURA_APPLIED;
const off = LogEvent.SPELL_AURA_REMOVED;
function row(
  spellId: string,
  s: number,
  event: LogEvent = up,
  destUnitId = "ally",
) {
  const timestamp = T + s * 1000;
  return {
    spellId,
    srcUnitId: "pal",
    destUnitId,
    timestamp,
    logLine: { event, timestamp },
  };
}
function run({
  carrier = false,
  batch = true,
  simultaneous = false,
  from = 8,
  end = 10,
  hit = 8.5,
  dest = "ally",
  extra = [] as ReturnType<typeof row>[],
  inferredEnd = false,
} = {}) {
  const spell = carrier ? "432607" : "17";
  const at = carrier ? 7 : from;
  const caster = {
    id: "pal",
    spellCastEvents: [
      ...(simultaneous ? [row("99999", 1, LogEvent.SPELL_CAST_SUCCESS)] : []),
      row(carrier ? "432459" : spell, 1, LogEvent.SPELL_CAST_SUCCESS, dest),
    ],
  } as never;
  const unit = {
    id: "ally",
    spellCastEvents: [],
    auraEvents: [
      ...(carrier ? [row("432496", 2), row("432496", 7)] : []),
      ...(batch
        ? Array.from({ length: 6 }, (_, i) => row(String(900000 + i), at))
        : []),
      row(spell, from),
      ...extra,
      ...(inferredEnd ? [] : [row(spell, end, off)]),
    ].sort((a, b) => a.timestamp - b.timestamp),
    absorbsIn: hit ? [{ ...row(spell, hit), absorbedAmount: 100 }] : [],
  } as never;
  const iv = {
    spellId: spell,
    srcUnitId: "pal",
    fromS: from,
    toS: end,
    inferredEnd,
  } as never;
  const state = new DefensiveState();
  state.read(unit, iv, () => [iv], [unit, caster], [unit, caster], T);
  return state;
}
it.each([true, false])(
  "only covers the witnessed run (carrier %s)",
  (carrier) => {
    const s = run({ carrier });
    expect(s.lives[0]?.evidence?.via).toBe(
      carrier ? "carrier-relisted" : "shield-relisted",
    );
    expect(s.shieldAt("ally", T + 7999).state).toBe("unknown");
    expect(s.shieldAt("ally", T + 8500).state).toBe("covered");
    expect(s.shieldAt("ally", T + 10001).state).toBe("unknown");
    expect(s.shieldAt("pal", T + 8500).state).toBe("unknown");
    expect(
      run({ carrier, inferredEnd: true }).shieldAt("ally", T + 8501).state,
    ).toBe("unknown");
    for (const option of [
      { batch: false },
      { hit: 0 },
      { hit: 7 },
      { dest: "other" },
      { extra: [row(carrier ? "432496" : "17", 5, off)] },
      {
        extra: [row(carrier ? "432496" : "17", 5, LogEvent.SPELL_AURA_REFRESH)],
      },
      { extra: [row(carrier ? "432607" : "17", 8.2, off)] },
    ])
      expect(
        run({ carrier, ...option }).lives[0]?.evidence,
        JSON.stringify(option),
      ).toBeUndefined();
  },
);

it("does not pick a carrier from simultaneous casts", () => {
  expect(
    run({ carrier: true, simultaneous: true }).lives[0]?.evidence,
  ).toBeUndefined();
});
it("bounds a relisted direct shield by the press, not the batch", () => {
  expect(
    run({ end: 20, hit: 17, inferredEnd: true }).lives[0]?.evidence,
  ).toBeUndefined();
  expect(run({ end: 20 }).lives[0]?.coverage[0]?.toMs).toBe(T + 16000);
});
it("caps an unclosed carrier and honors an observed longer run", () => {
  const late = { carrier: true, from: 25, hit: 26, end: 27 };
  expect(run(late).lives[0]?.evidence).toBeUndefined();
  expect(
    run({ ...late, extra: [row("432496", 28, off)] }).lives[0]?.coverage[0]
      ?.toMs,
  ).toBe(T + 27000);
});
it("does not borrow the next application's removal or absorb", () => {
  const extra = [row("17", 9)];
  expect(run({ extra }).lives[0]?.coverage[0]?.toMs).toBe(T + 8500);
  expect(run({ extra, hit: 9 }).lives[0]?.evidence).toBeUndefined();
});
it("admits only the final pulse inside the carrier removal tolerance", () => {
  const pulse = (at: number) =>
    run({ carrier: true, extra: [row("432496", at, off)] }).lives[0];
  expect(pulse(7.999)?.coverage[0]?.toMs).toBe(T + 10000);
  expect(pulse(7.9)?.evidence).toBeDefined();
  expect(pulse(7.899)?.evidence).toBeUndefined();
});

const batch = (at: number, dest = "ally") =>
  Array.from({ length: 6 }, (_, i) => row(String(900000 + i), at, up, dest));

it("reports the ally's anti-magic shell absorbs on both sides of a relisted start", () => {
  const spell = "410358";
  const cast = row(spell, 1, LogEvent.SPELL_CAST_SUCCESS);
  const absorb = (at: number, amount: number, srcUnitId = "pal") => ({
    ...row(spell, at, LogEvent.SPELL_ABSORBED),
    srcUnitId,
    absorbedAmount: amount,
  });
  const amount = (
    hasCast: boolean,
    removed: boolean,
    state?: DefensiveState,
  ) => {
    const caster = makeUnit("pal", { spellCastEvents: hasCast ? [cast] : [] });
    const ally = makeUnit("ally", {
      auraEvents: [
        ...(removed ? [row(spell, 1.75, off)] : []),
        ...batch(3),
        row(spell, 3),
        row(spell, 6, off),
      ],
      absorbsIn: [
        absorb(0.9, 600),
        absorb(2, 700),
        absorb(2, 800, "other"),
        absorb(4, 900),
      ],
    });
    return enemyDefensiveEvents(
      caster,
      [caster, ally],
      {
        startTime: T,
        endTime: T + 20000,
      },
      undefined,
      state,
    ).filter((e) => e.spellId === spell && e.kind === "external");
  };
  expect(amount(true, false)).toEqual(
    amount(true, false, new DefensiveState()),
  );
  expect(amount(true, false, new DefensiveState())).toMatchObject([
    { atSeconds: 1, auraFromS: 1, absorbedAmount: 1600 },
  ]);
  expect(amount(false, false, new DefensiveState())).toMatchObject([
    { atSeconds: 3, absorbedAmount: 900 },
  ]);
  expect(
    amount(true, true, new DefensiveState()).map((e) => e.absorbedAmount),
  ).toEqual([undefined, 900]);
});

it.each([
  ["pal", 9],
  ["", 9],
  ["0000000000000000", 9],
  ["other", 12],
])("bounds a relisted Divine Shield with cast target %j", (target, end) => {
  const spell = "642";
  const caster = makeUnit("pal", {
    spellCastEvents: [row(spell, 1, LogEvent.SPELL_CAST_SUCCESS, target)],
    auraEvents: [...batch(4, "pal"), row(spell, 4, up, "pal")],
  });
  const combat = { startTime: T, endTime: T + 20000, units: { pal: caster } };
  const read = (state?: DefensiveState) =>
    whitelistedIntervalsInDeathWindow(caster, combat, 12, 12, state).find(
      (iv) => iv.spellId === spell,
    );
  expect(read()).toMatchObject({ overlapFrom: 4, overlapTo: end });
  expect(read(new DefensiveState())).toMatchObject({
    overlapFrom: 4,
    overlapTo: end,
  });
});

it("uses the same defended boundary for the self-only immunity query", () => {
  const spell = "642";
  const other = "45438";
  const caster = makeUnit("pal", {
    spellCastEvents: [row(spell, 1, LogEvent.SPELL_CAST_SUCCESS, "pal")],
    auraEvents: [
      ...batch(4, "pal"),
      { ...row(spell, 4, up, "pal"), srcUnitName: "pal" },
      { ...row(other, 6, up, "pal"), srcUnitId: "other", srcUnitName: "other" },
      {
        ...row(other, 8, off, "pal"),
        srcUnitId: "other",
        srcUnitName: "other",
      },
    ],
  });
  const combat = {
    startTime: T,
    endTime: T + 20000,
    units: { pal: caster, other: makeUnit("other") },
  };
  const state = new DefensiveState();
  const own = { spellId: spell, fromS: 4, toS: 9 };
  expect(fullImmunityIntervals(caster, combat, state, true)).toEqual([own]);
  expect(fullImmunityIntervals(caster, combat, state)).toEqual([
    own,
    { spellId: other, fromS: 6, toS: 8 },
  ]);
});

it.each([
  { targets: ["ally", "other"], paired: false },
  { targets: ["other", "ally"], paired: false },
  { targets: ["ally", "ally"], paired: true },
])(
  "resolves simultaneous shield rows independently of target order ($targets)",
  ({ targets, paired }) => {
    const spellId = "410358";
    const caster = makeUnit("pal", {
      spellCastEvents: targets.map((id) =>
        row(spellId, 1, LogEvent.SPELL_CAST_SUCCESS, id),
      ),
    });
    const ally = makeUnit("ally", {
      auraEvents: [...batch(3), row(spellId, 3), row(spellId, 6, off)],
      absorbsIn: [
        { ...row(spellId, 2, LogEvent.SPELL_ABSORBED), absorbedAmount: 700 },
        { ...row(spellId, 4, LogEvent.SPELL_ABSORBED), absorbedAmount: 900 },
      ],
    });
    const interval = {
      spellId,
      spellName: "Anti-Magic Shell",
      srcUnitId: caster.id,
      srcUnitName: caster.name,
      fromS: 3,
      toS: 6,
      inferredStart: false,
      inferredEnd: false,
    };
    const state = new DefensiveState();
    const match = state.relistedExternalShieldAura(
      ally,
      caster,
      spellId,
      [interval],
      T + 1000,
      T,
    );
    expect(match).toBe(paired ? interval : undefined);
    // The direct press cannot extend a different caster's application,
    // an inferred interval or a new life opened by a repress.
    const other = makeUnit("other");
    for (const invalid of [
      { ...interval, startedByRepress: true as const },
      { ...interval, inferredStart: true },
    ]) {
      expect(state.externalShieldAbsorbed(ally, caster, invalid, T, 1))
        .toBe(state.externalShieldAbsorbed(ally, caster, invalid, T));
    }
    expect(state.externalShieldAbsorbed(ally, other, interval, T, 1)).toBe(900);
    expect(state.externalShieldAbsorbed(ally, caster, interval, T)).toBe(
      paired ? 1600 : 900,
    );
  },
);

it("自放复制盾在同步后仍需对应的载体、脉冲和吸收，不把整段载体当成盾", () => {
  const copy = { carrier: true, dest: "pal" };
  const state = run(copy);
  expect(state.lives[0]?.evidence?.via).toBe("carrier-relisted");
  expect(state.shieldAt("ally", T + 7999).state).toBe("unknown");
  expect(state.shieldAt("ally", T + 8500).state).toBe("covered");
  expect(state.shieldAt("ally", T + 10001).state).toBe("unknown");
  for (const option of [
    {hit: 0}, {batch: false}, {simultaneous: true},
    {extra: [row("432496", 5, off)]},
    {extra: [row("432496", 5, LogEvent.SPELL_AURA_REFRESH)]},
  ]) {
    expect(run({...copy, ...option}).lives[0]?.coverage).toEqual([]);
  }
  expect(run({dest:"pal"}).lives[0]?.evidence).toBeUndefined();
});

function bloodShieldRound(variant?: string) {
  const self = "blood";
  const bloodRow = (id: string, at: number, event: LogEvent, lineIndex: number) => {
    const r = row(id, at, event, self);
    return {
      ...r,
      auraType: "BUFF",
      srcUnitId: self,
      srcUnitName: self,
      logLine: { ...r.logLine, lineIndex },
    };
  };
  const auras = [
    bloodRow("77535", 1, up, 10),
    bloodRow("77535", 2.999, LogEvent.SPELL_AURA_REFRESH, 30),
    bloodRow("77535", 5, off, 50),
  ];
  const heals = [
    bloodRow("45470", 1, LogEvent.SPELL_HEAL, 11),
    bloodRow("45470", 2.999, LogEvent.SPELL_HEAL, 31),
  ];
  const casts = [1, 3].map((s, i) => ({
    ...bloodRow("49998", s, LogEvent.SPELL_CAST_SUCCESS, 12 + 20 * i),
    destUnitId: "enemy",
  }));
  switch (variant) {
    case "no-heal":
      heals.shift();
      break;
    case "other-holder":
      heals[0]!.destUnitId = "other";
      break;
    case "other-source":
      heals[0]!.srcUnitId = "pet";
      break;
    case "duplicate-heal":
      heals.push(bloodRow("45470", 1, LogEvent.SPELL_HEAL, 9));
      break;
    case "duplicate-cast":
      casts.push({ ...casts[0]!, logLine: { ...casts[0]!.logLine, lineIndex: 13 } });
      break;
    case "too-early":
      heals[0]!.timestamp -= 2;
      heals[0]!.logLine.timestamp -= 2;
      break;
    case "unseen-aura":
      auras.shift();
      break;
    case "later-same-ms":
      heals[0]!.logLine.lineIndex = 13;
      break;
    case "no-raw-line":
      Reflect.deleteProperty(heals[0]!.logLine, "lineIndex");
      break;
    case "same-ms-remove":
      auras.splice(1, 0, bloodRow("77535", 1, off, 12));
      break;
    case "visibility-batch":
      auras.push(...Array.from({ length: 5 }, (_, i) =>
        bloodRow(String(900000 + i), 1.001, up, 14 + i)));
      break;
  }
  const blood = makeUnit(self, {
    name: self,
    spec: variant === "other-spec" ? CombatUnitSpec.DeathKnight_Frost : CombatUnitSpec.DeathKnight_Blood,
    auraEvents: auras,
    healIn: heals,
    spellCastEvents: casts,
    absorbsIn: [{ ...bloodRow("77535", 4, LogEvent.SPELL_ABSORBED, 40), absorbedAmount: 900 }],
  });
  const enemy = makeUnit("enemy");
  const combat = { startTime: T, endTime: T + 6000, units: { blood, enemy } };
  return createRoundDefense(combat as never, [blood], [enemy]);
}

it("links uniquely observed Death Strike self-heal and Blood Shield receipts without coverage", () => {
  const state = bloodShieldRound();
  const life = state.lives.find((entry) => entry.spellId === "77535");
  expect(life).toMatchObject({
    holderId: "blood",
    coverage: [],
    observedPresses: [
      { press: { ms: T + 1000, line: 12 }, heal: { ms: T + 1000, line: 11 },
        aura: { ms: T + 1000, line: 10, event: up } },
      { press: { ms: T + 3000, line: 32 }, heal: { ms: T + 2999, line: 31 },
        aura: { ms: T + 2999, line: 30, event: LogEvent.SPELL_AURA_REFRESH } },
    ],
  });
  expect(state.shieldAt("blood", T + 4000)).toEqual({ state: "unknown", active: [] });
});

it.each([
  "no-heal", "other-holder", "other-source", "duplicate-heal", "duplicate-cast",
  "later-same-ms", "no-raw-line", "same-ms-remove", "visibility-batch",
  "too-early", "unseen-aura", "other-spec",
])("does not attach incomplete or ambiguous Blood Shield receipt (%s)", (variant) => {
  const lives = bloodShieldRound(variant).lives.filter((life) => life.spellId === "77535");
  expect(lives.flatMap((life) => life.observedPresses ?? []).some((r) => r.press.line === 12)).toBe(false);
  expect(lives.every((life) => !life.coverage.length)).toBe(true);
});
