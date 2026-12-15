import { ensureAnalysisData } from "@gladlog/analysis";
import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitSpec,
  type ISpellEvent,
} from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import {
  makeSpellCastEvent,
  makeUnit,
} from "../../analysis/test/ported/testHelpers";
import { buildIdentityProbe } from "../scripts/roundState/actionIdentity";
const start = Date.UTC(2026, 11, 10),
  actor = "Player-1";
function read({
  elapsed = 2000,
  press = 3000,
  id = "17",
  variant = "17",
  since = 0,
  model = 3000,
  ready = 9400,
  known = true,
  future = false,
  spec = CombatUnitSpec.Priest_Shadow,
} = {}) {
  const row = makeSpellCastEvent(
    variant,
    start + press,
    actor,
    "player",
    actor,
  ) as ISpellEvent;
  const u = makeUnit(actor, {
    spec,
    class: CombatUnitClass.Priest,
    info: { talents: known ? [{ id1: 82556, id2: 103834, count: 1 }] : [] },
    spellCastEvents: [
      row,
      ...(future
        ? [
            makeSpellCastEvent(
              "17",
              start + press + elapsed + 1,
              actor,
              "player",
              actor,
            ),
          ]
        : []),
    ],
  });
  const combat = {
    units: { [actor]: u },
    startTime: start,
    endTime: start + 60000,
  } as unknown as AtomicArenaCombat;
  return buildIdentityProbe(combat, u)(
    id,
    start + press + elapsed,
    row,
    "early-return-unverified",
    start + since,
    {
      state: "on-cooldown-modeled",
      pressMs: start + model,
      readyMs: start + ready,
    },
  );
}
beforeAll(async () => {
  await ensureAnalysisData();
});
it("uses the same short shield clock for Shadow only after a matching observed base spend", () => {
  expect(read()).toMatchObject({
    state: "restricted",
    code: "shared-shield-recovery",
  });
  expect(read({ elapsed: 3249 })?.state).toBe("restricted");
  expect(read({ elapsed: 3250 })).toBeUndefined();
  expect(read({ elapsed: 150 })).toBeUndefined();
  expect(read({ future: true })?.code).toBe(read()?.code);
});
it("does not borrow a form, a different spec's bank or a stale recharge", () => {
  for (const options of [
    { known: false },
    { since: 3100 },
    { press: 1000, model: 1000 },
    { model: 2999 },
    { ready: 7100 },
    { id: "1253593" },
    { variant: "1253593" },
    { spec: CombatUnitSpec.Priest_Holy },
  ])
    expect(read(options)?.code).not.toBe("shared-shield-recovery");
});
