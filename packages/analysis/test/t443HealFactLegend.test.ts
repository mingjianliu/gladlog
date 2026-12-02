/**
 * Pipeline T443 (user ruling 2026-12-02, from T437): the `[ENEMY DEF]`
 * legend explains `(heal Nk)` — Impending Victory's own heal, a fact only
 * that KILL ATTEMPTS never names — only when a line carries it.
 */
import { describe, expect, it } from "vitest";

import {
  HEAL_FACT_LEGEND,
  labelLegendsWithoutCarrier,
  selfDefensiveLabelLegends,
} from "../src/utils/selfDefensiveMechanism";

const IV =
  "1:22  [ENEMY DEF]   5(AWarrior) (Arms Warrior): Impending Victory (heal 214k) (at 81% HP)";

describe("T443 — the heal fact legend note", () => {
  it("prints beside a `(heal Nk)` line, in the ruling's words", () => {
    expect(selfDefensiveLabelLegends([IV])).toContain(HEAL_FACT_LEGEND);
    expect(HEAL_FACT_LEGEND).toBe(
      "`(heal Nk)` = Impending Victory's own heal (overheal left out) — a fact only: KILL ATTEMPTS never names it;",
    );
    expect(selfDefensiveLabelLegends([IV.replace("214k", "<1k")])).toContain(
      HEAL_FACT_LEGEND,
    );
  });
  it("not without one — and not for the plain `(heal)` label", () => {
    const plain =
      "0:13  [ENEMY DEF]   5(BMHunter) (Beast Mastery Hunter): Exhilaration (heal) (at 54% HP)";
    expect(selfDefensiveLabelLegends([plain])).not.toContain(HEAL_FACT_LEGEND);
    // the gate's carrier rule: the sentence with no line under it fails
    expect(
      labelLegendsWithoutCarrier([`    ${HEAL_FACT_LEGEND}`, plain]),
    ).toEqual([HEAL_FACT_LEGEND]);
    expect(labelLegendsWithoutCarrier([`    ${HEAL_FACT_LEGEND}`, IV])).toEqual(
      [],
    );
  });
});
