import { ensureAnalysisData } from "@gladlog/analysis";
import { parseRawTimestamp } from "@gladlog/analysis/src/utils/rawStreams";
import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitSpec,
  type ISpellEvent,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "../../analysis/test/ported/testHelpers";
import { buildVariableProbe } from "../scripts/roundState/actionVariable";

const actor = "Player-1",
  enemy = "Player-2";
const stamp = "11/30/2026 20:10:00.000-8";
const start = parseRawTimestamp(stamp)!;
const cast = (id: string, ms: number) =>
  makeSpellCastEvent(id, start + ms, actor, "player", actor);
function reading(id: string, ms: number) {
  return {
    id,
    name: id,
    kind: "other",
    state: "unknown",
    basis: "recovery can vary; exact time unobserved",
    pressMs: start + ms,
    readyMs: null,
    returnWithinSlack: false,
    nextPressMs: null,
  } as const;
}
beforeAll(async () => {
  await ensureAnalysisData();
});
function cleanse(dispelMs?: number, since = 0, ms = 4000) {
  const id = "374251";
  const button = cast(id, 2000) as ISpellEvent;
  const u = makeUnit(actor, {
    spec: CombatUnitSpec.Evoker_Devastation,
    class: CombatUnitClass.Evoker,
    info: { talents: [{ id1: 93294, id2: 115602, count: 1 }], pvpTalents: [] },
    spellCastEvents: [button],
    actionOut:
      dispelMs === undefined
        ? []
        : [
            makeAuraEvent(
              LogEvent.SPELL_DISPEL,
              id,
              start + dispelMs,
              actor,
              actor,
            ),
          ],
  });
  const combat = {
    startTime: start,
    endTime: start + 60000,
    units: { [actor]: u },
    startInfo: { bracket: "3v3" },
  } as unknown as AtomicArenaCombat;
  return buildVariableProbe(combat, u)(
    id,
    start + ms,
    button,
    reading(id, 2000),
    start + since,
  );
}
function steed(
  team = "1",
  roster = true,
  granted = false,
  choice?: number,
  spiralAt?: number,
) {
  const id = "190784";
  const button = cast(id, 6000) as ISpellEvent;
  const u = makeUnit(actor, {
    spec: CombatUnitSpec.Paladin_Retribution,
    class: CombatUnitClass.Paladin,
    info: {
      teamId: "0",
      talents: [
        { id1: 81632, id2: 102625, count: 1 },
        { id1: 81605, id2: 102592, count: 1 },
      ],
      pvpTalents: [],
    },
    spellCastEvents: [cast(id, 2000), button],
    auraEvents: granted
      ? [
          makeAuraEvent(
            LogEvent.SPELL_AURA_APPLIED,
            "375253",
            start + 39000,
            enemy,
            actor,
            "BUFF",
          ),
        ]
      : [],
  });
  const other = makeUnit(enemy, {
    spec: CombatUnitSpec.Evoker_Devastation,
    class: CombatUnitClass.Evoker,
    info: {
      teamId: team,
      talents: choice === undefined ? [] : [{ id1: 93351, id2: choice, count: 1 }],
      pvpTalents: [],
    },
    spellCastEvents: spiralAt === undefined
      ? []
      : [makeSpellCastEvent("374968", start + spiralAt, enemy, "other", enemy)],
  });
  const rawLines = [
    stamp + "  ARENA_MATCH_START,572,42,3v3,0",
    stamp + "  COMBATANT_INFO," + actor + ",0,0",
    ...(roster
      ? [stamp + "  COMBATANT_INFO," + enemy + "," + team + ",0"]
      : []),
  ];
  const combat = {
    startTime: start,
    endTime: start + 60000,
    units: { [actor]: u, [enemy]: other },
    rawLines,
    startInfo: { bracket: "3v3" },
  } as unknown as AtomicArenaCombat;
  return buildVariableProbe(combat, u)(
    id,
    start + 40000,
    button,
    reading(id, 6000),
    start,
  );
}
describe("variable cooldown prefix proofs", () => {
  it("an unreleased cleanse leaves the charge available after the event batch", () => {
    const free = cleanse();
    expect(free).toMatchObject({ state: "supported" });
    expect(cleanse(4001)?.code).toBe(free?.code);
    expect(cleanse(2049)?.state).not.toBe("supported");
    expect(cleanse(undefined, 0, 2025)).toBeUndefined();
    expect(cleanse(undefined, 1000)).toBeUndefined();
  });
  it("only eliminates an allied source with a witnessed mutually exclusive talent", () => {
    const choice = 125610;
    expect(steed("0", true, false, choice)).toMatchObject({
      state: "restricted",
      code: "variable-prefix-estimate",
      refs: expect.arrayContaining([
        "roster-relative-line:2",
        "spatial-paradox-relative-line:3:Player-2/406732",
      ]),
    });
    expect(steed("0", true, false, choice, 40001)?.state).toBe("restricted");
    expect(steed("0", true, false, choice, 39000)).toBeUndefined();
    expect(steed("0", true, true, choice)).toBeUndefined();
    expect(steed("0", false, false, choice)).toBeUndefined();
    expect(steed("0", true, false, 115666)).toBeUndefined();
    expect(steed("0", true, false, 0)).toBeUndefined();
    expect(steed("?", true, false, choice)).toBeUndefined();
  });
  it("requires witnessed opposing teams without a known alternate choice", () => {
    expect(steed()).toMatchObject({
      state: "restricted",
      code: "variable-prefix-estimate",
      refs: expect.arrayContaining([
        "roster-relative-line:2",
        "opponent-relative-line:3:Player-2",
      ]),
    });
    expect(steed("0")).toBeUndefined();
    expect(steed("1", false)).toBeUndefined();
    expect(steed("1", true, true)).toBeUndefined();
    expect(steed("?")).toBeUndefined();
  });
});
