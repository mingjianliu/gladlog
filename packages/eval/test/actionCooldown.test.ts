import { parseRawTimestamp } from "@gladlog/analysis/src/utils/rawStreams";
import { makeReplayCooldown } from "@gladlog/analysis/src/utils/replayCooldown";
import { HEALER_TRINKET_CD_S } from "@gladlog/analysis/src/utils/trinketCooldown";
import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitSpec,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import items from "../../analysis/src/data/trinketItemIds.json";
import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "../../analysis/test/ported/testHelpers";
import {
  additionalTimerEvidence,
  buildActionCooldown,
  historyClock,
  openingEvidence,
} from "../scripts/roundState/actionCooldown";

const prefix = "11/30/2026 20:10:";
const stamp = (t: string) => prefix + t + "-8";
const start = parseRawTimestamp(stamp("00.000"))!;
function fixture(casts: string[] = [], aura = false) {
  const id = "Player-1";
  const u = makeUnit(id, {
    spec: CombatUnitSpec.Priest_Discipline,
    class: CombatUnitClass.Priest,
    info: {
      equipment: Array.from({ length: 14 }, (_, i) => ({
        id: i === 12 ? items.gladiatorItemIds[0] : 0,
      })),
    },
    spellCastEvents: casts.map((spell, i) =>
      makeSpellCastEvent(spell, start + 3000 + i * 8000, id, "player", id),
    ),
    auraEvents: aura
      ? [
          makeAuraEvent(
            LogEvent.SPELL_AURA_APPLIED,
            "336126",
            start + 60000,
            id,
            id,
          ),
        ]
      : [],
  }) as ICombatUnit;
  const combat = {
    startTime: start,
    endTime: start + 200000,
    units: { [id]: u },
    startInfo: { bracket: "3v3" },
  } as unknown as AtomicArenaCombat;
  return { combat, u };
}
describe("alternative cooldown evidence", () => {
  it("separates an excluded button from no evidence of a spend", () => {
    expect(openingEvidence("no", undefined, null).state).toBe("restricted");
    expect(openingEvidence("unknown", 500, 5000).state).toBe("unknown");
    for (const timer of [undefined, 0, Infinity, NaN])
      expect(openingEvidence("yes", timer, 60000).state).toBe("unknown");
    expect(openingEvidence("yes", 60000, 59999).state).toBe("unknown");
    expect(openingEvidence("yes", 60000, 60000).code).toBe("elapsed");
  });
  it("cannot borrow later timestamps to bridge a gap or extend a timer", () => {
    const lines = ["00.000", "04.001", "10.001", "11.001"].map(
      (s) => stamp(s) + "  SPELL_CAST_SUCCESS",
    );
    const full = historyClock(start, lines);
    expect(full(start + 5000)).toBe(
      historyClock(start, lines.slice(0, 2))(start + 5000),
    );
    expect(full(start + 10001)).toBe(start + 10001);
    expect(full(start + 17001)).toBeNull();
    expect(historyClock(start, [])(start + 71000)).toBeNull();
  });
  it("requires an elapsed role timer, and vetoes an unpaired trinket aura only from its own timestamp", () => {
    const t = start + HEALER_TRINKET_CD_S * 1000;
    const read = (aura: boolean, when: number) => {
      const { combat, u } = fixture([], aura);
      const cd = makeReplayCooldown(combat, u)(when, "live").find(
        (x) => x.id === "336126",
      );
      return buildActionCooldown(combat, u, () => start)(
        "336126",
        when,
        cd,
        undefined,
      );
    };
    expect(read(false, t - 1).state).toBe("unknown");
    expect(read(false, t).state).toBe("supported");
    expect(read(true, start + 50000)).toEqual(read(false, start + 50000));
    expect(read(true, t).code).toBe("possible-hidden-use");
  });
  it("uses the shared timer only on opt-in without looking forward to later casts", () => {
    const { combat, u } = fixture(["1044", "1044"]);
    const query = (ms: number, extra: boolean) =>
      makeReplayCooldown(
        combat,
        u,
        extra ? (id) => id === "1044" : undefined,
      )(start + ms, "live").find((x) => x.id === "1044");
    expect(query(3001, false)).toBeUndefined();
    expect(query(2999, true)).toBeUndefined();
    expect(query(3001, true)?.pressMs).toBe(start + 3000);
    const one = fixture(["1044"]);
    expect(query(7000, true)).toEqual(
      makeReplayCooldown(
        one.combat,
        one.u,
        () => true,
      )(start + 7000, "live").find((x) => x.id === "1044"),
    );
  });
  it("keeps unknown dynamic recharge and ignores upcoming off-spec actions", () => {
    const { combat, u } = fixture(["1044"]);
    const read = buildActionCooldown(combat, u, () => start);
    expect(read("1044", start + 1000, undefined, undefined).code).toBe(
      "unseen",
    );
    expect(
      read(
        "1044",
        start + 4000,
        {
          id: "1044",
          name: "test",
          kind: "other",
          state: "unknown",
          pressMs: start + 3000,
          readyMs: null,
          basis: "recovery can vary; exact time unobserved",
        },
        u.spellCastEvents[0],
      ).code,
    ).toBe("variable");
  });
});

it("does not turn a predicted early lockout into an additional barrier", () => {
  expect(additionalTimerEvidence(false, "waiting")).toMatchObject({
    state: "unknown",
    code: "early-return-unverified",
  });
  expect(additionalTimerEvidence(true, "observed reset")).toMatchObject({
    state: "supported",
    reason: "observed reset",
  });
});

it("retains charge duration instead of the spacing between presses", () => {
  const { combat, u } = fixture(["190784"]);
  const cd = makeReplayCooldown(
    combat,
    u,
    (id) => id === "190784",
  )(start + 4500, "live").find((r) => r.id === "190784");
  expect(cd?.pressMs).toBe(start + 3000);
  // If a charge is available it must be because of an actual extra charge,
  // never because the input spacing of 750ms elapsed.
  if (cd?.readyMs != null) expect(cd.readyMs).toBe(start + 48000);
  expect(cd?.state).not.toBe("ready-modeled");
});

it("preserves a timer only where the default read is already authoritative", () => {
  const { combat, u } = fixture(["1044"]);
  const query = buildActionCooldown(combat, u, () => start);
  const base = {
    id: "1044",
    name: "Freedom",
    kind: "other" as const,
    state: "on-cooldown-modeled",
    pressMs: start + 3000,
    readyMs: start + 28000,
    basis: "modeled",
  };
  expect(query("1044", start + 4500, base, u.spellCastEvents[0]).state).toBe(
    "restricted",
  );
  expect(
    query("1044", start + 4500, undefined, u.spellCastEvents[0]).state,
  ).toBe("unknown");
});
