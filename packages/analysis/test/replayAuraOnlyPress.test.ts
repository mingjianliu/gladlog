/**
 * Review work order 06 / P1 (2026-12-28): the per-second replay reader keyed
 * a press on its SPELL_CAST_SUCCESS row only, so a button that writes none
 * read "unknown" for the whole round while the prompt's ledger had already
 * spent its cooldown from the evidence a press leaves
 * (`auraOnlyActivationSeconds`). Five reviewed rounds named Feign Death.
 * Scope here: Feign Death 5384 through its Survival Tactics 202748 aura and
 * Rain from Above 206803 through its own — auras only a press leaves. A
 * hunter without Survival Tactics (the `unconscious=1` row alone) is not
 * covered: that row still only establishes the button, as
 * cooldownLifecycle.test.ts has pinned since 2026-12-14.
 */
import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { AURA_ONLY_ACTIVATION_IDS } from "../src/data/auraActivation";
import { ensureAnalysisData } from "../src/data/ensure";
import { auraOnlyActivationSeconds } from "../src/utils/cooldowns";
import {
  makeReplayCooldown,
  REPLAY_EVIDENCE_PRESS_IDS,
} from "../src/utils/replayCooldown";
import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

const start = Date.UTC(2026, 11, 28);
const playerId = "Player-owner";
const FEIGN = "5384";
const TACTICS = "202748";
const RAIN = "206803";

beforeAll(async () => {
  await ensureAnalysisData();
});

const aura = (
  id: string,
  seconds: number,
  event: LogEvent = LogEvent.SPELL_AURA_APPLIED,
) =>
  makeAuraEvent(event, id, start + seconds * 1000, playerId, playerId, "BUFF");
const row = (seconds: number) => ({ timestamp: start + seconds * 1000 });

function unitOf(
  rows: {
    auras?: ReturnType<typeof aura>[];
    casts?: ReturnType<typeof makeSpellCastEvent>[];
    unconscious?: { timestamp: number }[];
    deaths?: { timestamp: number }[];
  },
  hunter = true,
) {
  return makeUnit(playerId, {
    name: "Owner-Time",
    spec: hunter
      ? CombatUnitSpec.Hunter_Survival
      : CombatUnitSpec.DemonHunter_Havoc,
    class: hunter ? CombatUnitClass.Hunter : CombatUnitClass.DemonHunter,
    auraEvents: rows.auras ?? [],
    spellCastEvents: rows.casts ?? [],
    unconsciousRecords: rows.unconscious ?? [],
    deathRecords: rows.deaths ?? [],
  });
}
function reader(rows: Parameters<typeof unitOf>[0], hunter = true) {
  const owner = unitOf(rows, hunter);
  const combat = {
    startTime: start,
    endTime: start + 240_000,
    units: { [owner.id]: owner },
    startInfo: {},
    rawLines: [],
  } as unknown as AtomicArenaCombat;
  const read = makeReplayCooldown(combat, owner);
  return {
    owner,
    all: (seconds: number, mode: "live" | "review") =>
      read(start + seconds * 1000, mode),
    at: (seconds: number, mode: "live" | "review", id = FEIGN) =>
      read(start + seconds * 1000, mode).find((spell) => spell.id === id),
  };
}
/** every press the reading names as its latest spend, second by second */
const spent = (r: ReturnType<typeof reader>, mode: "live" | "review") => {
  const seen = new Set<number>();
  for (let second = 0; second <= 239; second++) {
    const ms = r.at(second, mode)?.pressMs;
    if (ms != null) seen.add(ms);
  }
  return [...seen].sort((a, b) => a - b);
};

describe("回放冷却：不写施法成功行的按键按它留下的证据记消费", () => {
  it("名单只有假死和天降火雨,各归自己的职业,都在共享的增益证据表里", () => {
    expect(REPLAY_EVIDENCE_PRESS_IDS).toEqual({
      [FEIGN]: CombatUnitClass.Hunter,
      [RAIN]: CombatUnitClass.DemonHunter,
    });
    for (const id of Object.keys(REPLAY_EVIDENCE_PRESS_IDS))
      expect(AURA_ONLY_ACTIVATION_IDS[id], id).toBeDefined();
  });

  it("假死:生存战术挂上那一刻起记一次消费,之前不知道,冷却转完后就绪", () => {
    const r = reader({
      auras: [
        aura(TACTICS, 30),
        aura(TACTICS, 31.5, LogEvent.SPELL_AURA_REMOVED),
      ],
    });
    for (const mode of ["live", "review"] as const) {
      const cooling = r.at(40, mode);
      expect(cooling?.state, mode).toBe("on-cooldown-modeled");
      expect(cooling?.readyMs, mode).toBeGreaterThan(start + 40_000);
      const readyAt = cooling!.readyMs!;
      expect(r.at((readyAt - start) / 1000 + 1, mode)?.state, mode).toBe(
        "ready-modeled",
      );
    }
    // before the press the live reading knows of no spend: this bare
    // fixture has no loadout, so the button is not even on its list yet
    expect(r.at(20, "live")?.pressMs ?? null).toBeNull();
    expect(r.at(20, "live")?.state ?? "unknown").toBe("unknown");
    expect(spent(r, "live")).toEqual([start + 30_000]);
    expect(spent(r, "review")).toEqual([start + 30_000]);
  });

  it("和提示那边同一份证据:回放记下的消费时刻就是 auraOnlyActivationSeconds 给的", () => {
    const rows = {
      auras: [
        aura(TACTICS, 30),
        aura(TACTICS, 31.5, LogEvent.SPELL_AURA_REMOVED),
        aura(TACTICS, 95),
        aura(TACTICS, 96, LogEvent.SPELL_AURA_REMOVED),
      ],
    };
    const r = reader(rows);
    const ledger = auraOnlyActivationSeconds(
      r.owner,
      FEIGN,
      start,
      start + 240_000,
    ).map((s) => Math.round(start + s * 1000));
    expect(ledger).toEqual([start + 30_000, start + 95_000]);
    expect(spent(r, "review")).toEqual(ledger);
    expect(spent(r, "live")).toEqual(ledger);
  });

  it("增益还挂着时又列出一次(没有移除行)不算第二次按键", () => {
    const r = reader({ auras: [aura(TACTICS, 30), aura(TACTICS, 33)] });
    expect(spent(r, "live")).toEqual([start + 30_000]);
    expect(spent(r, "review")).toEqual([start + 30_000]);
  });

  it("同一毫秒移除又挂上(重播)是一次按键", () => {
    // 1.2 s after the application: outside the window in which two rows are
    // one press anyway, so only the ledger's own rebroadcast rule can drop it
    // (independent review P1 round 1: at 0.4 s the merge hid a broken rule)
    const r = reader({
      auras: [
        aura(TACTICS, 30),
        aura(TACTICS, 31.2, LogEvent.SPELL_AURA_REMOVED),
        aura(TACTICS, 31.2),
        aura(TACTICS, 32.5, LogEvent.SPELL_AURA_REMOVED),
      ],
    });
    expect(spent(r, "live")).toEqual([start + 30_000]);
    expect(spent(r, "review")).toEqual([start + 30_000]);
  });

  it("没覆盖:没有生存战术的猎人只有 unconscious 行,按键仍不计价;真实死亡也不是按键", () => {
    const feign = reader({ unconscious: [row(50)] });
    // the ledger does take that row as the press …
    expect(
      auraOnlyActivationSeconds(feign.owner, FEIGN, start, start + 240_000),
    ).toEqual([50]);
    // … this reader only lists the button from it, as before
    expect(spent(feign, "live")).toEqual([]);
    expect(spent(feign, "review")).toEqual([]);
    expect(feign.at(55, "live")).toMatchObject({
      state: "unknown",
      pressMs: null,
    });
    const died = reader({ deaths: [row(50)] });
    expect(spent(died, "live")).toEqual([]);
    expect(spent(died, "review")).toEqual([]);
    expect(died.at(55, "live")).toBeUndefined();
  });

  it.each([
    ["先 unconscious 行、后增益", 50, 50.2],
    ["先增益、后 unconscious 行", 50.2, 50],
  ])(
    "同一次假死的两条证据只记一次,记在增益那一行(%s)",
    (_name, rowS, auraS) => {
      const r = reader({
        auras: [aura(TACTICS, auraS)],
        unconscious: [row(rowS)],
      });
      expect(spent(r, "live")).toEqual([start + auraS * 1000]);
      expect(spent(r, "review")).toEqual([start + auraS * 1000]);
      // nothing is read before the aura row, whichever row came first
      expect(r.at(auraS - 0.1, "live")?.pressMs ?? null).toBeNull();
    },
  );

  it("之后才出现的 unconscious 行不改之前的实时读数,也不改列出的顺序", () => {
    // independent review P1 round 1: Survival of the Fittest at 20 s,
    // Survival Tactics at 30 s; an unconscious row at 70 s used to move
    // Feign Death ahead of it in the live list at 40 s
    const SOTF = "264735";
    const rows = {
      auras: [aura(TACTICS, 30)],
      casts: [
        makeSpellCastEvent(SOTF, start + 20_000, playerId, playerId, playerId),
      ],
    };
    const list = (r: ReturnType<typeof reader>, second: number) =>
      r.all(second, "live").map((spell) => spell.id);
    const plain = reader(rows);
    const later = reader({ ...rows, unconscious: [row(70)] });
    expect(list(plain, 40)).toContain(FEIGN);
    expect(list(plain, 40)).toContain(SOTF);
    for (const second of [10, 25, 29, 30, 40, 69])
      expect(later.all(second, "live"), String(second)).toEqual(
        plain.all(second, "live"),
      );
  });

  it("不是该职业的单位不接:圣骑士身上的同编号增益和 unconscious 行都不产生假死读数", () => {
    const paladin = makeUnit(playerId, {
      name: "Owner-Time",
      spec: CombatUnitSpec.Paladin_Retribution,
      class: CombatUnitClass.Paladin,
      auraEvents: [aura(TACTICS, 30)],
      unconsciousRecords: [row(31)],
    });
    const combat = {
      startTime: start,
      endTime: start + 240_000,
      units: { [paladin.id]: paladin },
      startInfo: {},
      rawLines: [],
    } as unknown as AtomicArenaCombat;
    const read = makeReplayCooldown(combat, paladin);
    for (const mode of ["live", "review"] as const)
      expect(
        read(start + 40_000, mode).find((spell) => spell.id === FEIGN)
          ?.pressMs ?? null,
      ).toBeNull();
  });

  it("实时读数不被之后的行回改:后面的秒数看到新按键,前面的秒数读数不变", () => {
    const one = reader({ auras: [aura(TACTICS, 30)] });
    const two = reader({
      auras: [
        aura(TACTICS, 30),
        aura(TACTICS, 31, LogEvent.SPELL_AURA_REMOVED),
        aura(TACTICS, 120),
      ],
    });
    for (const second of [10, 29, 30, 45, 80, 119])
      expect(two.at(second, "live"), String(second)).toEqual(
        one.at(second, "live"),
      );
    expect(two.at(125, "live")?.state).toBe("on-cooldown-modeled");
  });

  it("之后才记下的行不改实时读数:本轮后面出现施法成功行时,台账整轮不再认增益,实时读数照旧", () => {
    const later = makeSpellCastEvent(
      FEIGN,
      start + 120_000,
      playerId,
      playerId,
      playerId,
    );
    const auras = [aura(TACTICS, 30)];
    const plain = reader({ auras });
    const withCast = reader({ auras, casts: [later] });
    // the ledger reads the whole round: one logged cast and the aura-only
    // activations all stand down
    expect(
      auraOnlyActivationSeconds(withCast.owner, FEIGN, start, start + 240_000),
    ).toEqual([]);
    for (const second of [29, 30, 31, 40, 60, 119]) {
      const live = withCast.at(second, "live");
      // `nextPressMs` is the review-only upper bound; nothing else may differ
      expect(live?.state, String(second)).toBe(plain.at(second, "live")?.state);
      expect(live?.pressMs ?? null, String(second)).toBe(
        plain.at(second, "live")?.pressMs ?? null,
      );
    }
    expect(withCast.at(40, "live")?.pressMs).toBe(start + 30_000);
    expect(withCast.at(125, "live")?.pressMs).toBe(start + 120_000);
    // review follows the ledger: the logged cast only (not covered here: the
    // aura press the ledger gave up is not in the review reading either)
    expect(spent(withCast, "review")).toEqual([start + 120_000]);
  });

  // Independent review P1 round 2: four inputs where matching an aura row to
  // a ledger press "within a second" gave a press the predicate had turned
  // down, or let a later row take one away. Each runs for both buttons.
  describe.each([
    ["假死", FEIGN, TACTICS, true],
    ["天降火雨", RAIN, RAIN, false],
  ] as const)(
    "%s:只认谓词在该时刻给出的按键",
    (_name, button, buff, hunter) => {
      const press = (seconds: number) =>
        makeSpellCastEvent(
          button,
          start + seconds * 1000,
          playerId,
          playerId,
          playerId,
        );
      const reading = (
        rows: Parameters<typeof unitOf>[0],
        seconds: number,
        mode: "live" | "review" = "live",
      ) => reader(rows, hunter).at(seconds, mode, button);

      it("增益之后 1 秒内才记下的施法成功行不拿走已读到的按键,也不重新起算", () => {
        const auras = [aura(buff, 30)];
        const before = reading({ auras }, 30.25);
        expect(before).toMatchObject({
          state: "on-cooldown-modeled",
          pressMs: start + 30_000,
        });
        for (const castAt of [30.5, 31]) {
          const rows = { auras, casts: [press(castAt)] };
          expect(reading(rows, 30.25), String(castAt)).toEqual(before);
          // after the cast row: still the one press, counted from the aura
          expect(reading(rows, 32), String(castAt)).toMatchObject({
            pressMs: start + 30_000,
            readyMs: before!.readyMs,
          });
        }
      });

      it("开局前挂上、开局后又列出一次的增益不是本轮的按键", () => {
        const rows = { auras: [aura(buff, -0.5), aura(buff, 0.1)] };
        for (const mode of ["live", "review"] as const)
          expect(reading(rows, 5, mode)?.pressMs ?? null, mode).toBeNull();
      });

      it("回合结束后才记下的行不让结束前被谓词否掉的重播变成按键", () => {
        // the round ends at 240 s
        const inRound = [
          aura(buff, 239.8, LogEvent.SPELL_AURA_REMOVED),
          aura(buff, 239.8),
        ];
        const plain = reader({ auras: inRound }, hunter);
        const later = reader(
          { auras: [...inRound, aura(buff, 240.1)] },
          hunter,
        );
        for (const mode of ["live", "review"] as const)
          expect(later.all(239.9, mode), mode).toEqual(plain.all(239.9, mode));
      });
    },
  );

  it("unconscious 行不把被谓词否掉的重播变成按键", () => {
    const auras = [
      aura(TACTICS, 30),
      aura(TACTICS, 31.2, LogEvent.SPELL_AURA_REMOVED),
      aura(TACTICS, 31.2),
      aura(TACTICS, 32.5, LogEvent.SPELL_AURA_REMOVED),
    ];
    const r = reader({ auras, unconscious: [row(31.1)] });
    expect(spent(r, "live")).toEqual([start + 30_000]);
    expect(spent(r, "review")).toEqual([start + 30_000]);
  });

  it("天降火雨:自身增益就是按键", () => {
    const r = reader({ auras: [aura(RAIN, 40)] }, false);
    for (const mode of ["live", "review"] as const) {
      expect(r.at(45, mode, RAIN)).toMatchObject({
        state: "on-cooldown-modeled",
        pressMs: start + 40_000,
      });
    }
    expect(r.at(39, "live", RAIN)?.pressMs ?? null).toBeNull();
  });

  it("会被动触发的增益不接:没有施法行的复仇之怒增益不记消费", () => {
    const paladin = makeUnit(playerId, {
      name: "Owner-Time",
      spec: CombatUnitSpec.Paladin_Retribution,
      class: CombatUnitClass.Paladin,
      auraEvents: [aura("31884", 30)],
    });
    const combat = {
      startTime: start,
      endTime: start + 240_000,
      units: { [paladin.id]: paladin },
      startInfo: {},
      rawLines: [],
    } as unknown as AtomicArenaCombat;
    const wings = makeReplayCooldown(combat, paladin)(
      start + 40_000,
      "live",
    ).find((spell) => spell.id === "31884");
    expect(wings?.pressMs ?? null).toBeNull();
  });
});
