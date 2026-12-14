import {
  type AtomicArenaCombat,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { expect, it } from "vitest";

import { buildRescueState } from "../src/utils/rescueState";
import { roundEvidence } from "../src/utils/roundEvidence";
import { roundState } from "../src/utils/roundState";
import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

const cast = (id: string, ms = 2000, actor = "healer") =>
  makeSpellCastEvent(id, ms, "dest", "dest", actor);
function setup(
  rows: ReturnType<typeof cast>[],
  auras: ReturnType<typeof makeAuraEvent>[] = [],
) {
  const healer = makeUnit("healer", {
    spec: CombatUnitSpec.Priest_Discipline,
    spellCastEvents: rows,
  });
  const dest = makeUnit("dest"),
    other = makeUnit("other", { auraEvents: auras }),
    enemy = makeUnit("enemy");
  const combat = {
    units: { healer, dest, other, enemy },
    startTime: 1000,
    endTime: 5000,
    playerId: "healer",
    durationInSeconds: 4,
    startInfo: { bracket: "2v2", zoneId: "unknown" },
  } as unknown as AtomicArenaCombat;
  const replay = roundState(combat, [healer, dest, other], [enemy]);
  return { combat, replay, api: buildRescueState(combat, replay) };
}
it("separates the logged target from the aura recipient and preserves both anchors", () => {
  const press = cast("363916");
  const applied = makeAuraEvent(
    LogEvent.SPELL_AURA_APPLIED,
    "363916",
    2001,
    "healer",
    "other",
    "BUFF",
  );
  const { combat, replay, api } = setup([press], [applied]);
  expect(roundEvidence(combat, replay)).toMatchObject([
    {
      line: press.logLine.lineIndex,
      kind: "cast",
      target: "dest",
      effectTargetId: "other",
      effectLine: applied.logLine.lineIndex,
    },
  ]);
  expect(
    api.inspect(1, "live", "healer", "363916", "dest").effectTargetId,
  ).toBeNull();
  expect(
    api.inspect(1, "review", "healer", "363916", "dest").effectTargetId,
  ).toBe("other");
});
it("only pairs the same caster in the copy window", () => {
  const { combat, replay } = setup(
    [cast("363916")],
    [
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        "363916",
        2000,
        "enemy",
        "other",
        "BUFF",
      ),
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        "363916",
        2501,
        "healer",
        "other",
        "BUFF",
      ),
    ],
  );
  expect(roundEvidence(combat, replay)[0]).toMatchObject({
    effectTargetId: null,
    effectLine: null,
  });
});
it("links the later trigger only in review and keeps the explicit log line", () => {
  const effect = cast("194509"),
    trigger = cast("472433", 2001);
  const { combat, replay, api } = setup([effect, trigger]);
  expect(api.inspect(1, "live", "healer", "194509", "dest").status).toBe(
    "observed",
  );
  expect(roundEvidence(combat, replay)[0]).toMatchObject({
    kind: "companion",
    triggerLine: trigger.logLine.lineIndex,
    observed: false,
    missing: false,
  });
});
it.each([true, false])(
  "uses a stated zero cost to disambiguate simultaneous Radiances, paid first = %s",
  (paidFirst) => {
    const paid = cast("194509"),
      copy = cast("194509"),
      trigger = cast("472433");
    paid.powerCosts = [{ type: 0, cost: 13500 }];
    copy.powerCosts = [{ type: 0, cost: 0 }];
    const { combat, replay, api } = setup(
      paidFirst ? [paid, copy, trigger] : [copy, paid, trigger],
    );
    const rows = roundEvidence(combat, replay, api);
    expect(rows.find((x) => x.line === paid.logLine.lineIndex)).toMatchObject({
      kind: "cast",
      observed: true,
    });
    expect(rows.find((x) => x.line === copy.logLine.lineIndex)).toMatchObject({
      kind: "companion",
      observed: false,
      triggerLine: trigger.logLine.lineIndex,
    });
    expect(
      api.inspect(1, "review", "healer", "194509", "dest").castLines,
    ).toEqual([paid.logLine.lineIndex]);
  },
);
it("does not discard an otherwise unsupported success or pair across actors", () => {
  const { combat, replay } = setup([
    cast("194509"),
    cast("472433", 2001, "enemy"),
    cast("9999999"),
  ]);
  expect(roundEvidence(combat, replay).map((x) => x.kind)).toEqual([
    "cast",
    "uncertain",
  ]);
});

it("distinguishes known automatic effects from unsupported buttons without promoting an aura", () => {
  const aura = makeAuraEvent(
    LogEvent.SPELL_AURA_APPLIED,
    "289655",
    2013,
    "healer",
    "other",
    "BUFF",
  );
  const effect = makeSpellCastEvent("289655", 2000, "other", "other", "healer");
  const { combat, replay } = setup(
    [cast("1265991"), cast("361195"), cast("361509"), effect],
    [aura],
  );
  const rows = roundEvidence(combat, replay);
  expect(rows.filter((r) => r.kind === "automatic")).toHaveLength(4);
  expect(rows.every((r) => !r.observed)).toBe(true);
  expect(rows.find((r) => r.id === "289655")).toMatchObject({
    kind: "automatic",
    auraLine: aura.logLine.lineIndex,
  });
});
it("does not attach the same aura to two identical successes", () => {
  const duo = () =>
    makeSpellCastEvent("289655", 2000, "other", "other", "healer");
  const aura = makeAuraEvent(
    LogEvent.SPELL_AURA_APPLIED,
    "289655",
    2013,
    "healer",
    "other",
    "BUFF",
  );
  const { combat, replay } = setup([duo(), duo()], [aura]);
  expect(roundEvidence(combat, replay).map((r) => r.auraLine)).toEqual([
    null,
    null,
  ]);
});
