/**
 * cd-hoarded, user ruling R230 (2026-12-11, pipeline T640): a pressed Lay on
 * Hands answers a crisis even where R215 (c) books Retribution's button
 * without Empyreal Ward on its own 633 Utility row. Seeds from check T640-4
 * (1215): 0cfef4d1 r6 — the paladin's Lay on Hands on himself at 1:28 (9 %
 * HP) read as "Divine Shield held" at the 1:27 crossing; d09621a1 r5 — his
 * Lay on Hands on the crisis unit +2.4 s read as "Blessing of Sacrifice
 * held". The ready set keeps R215's row: Lay on Hands is never named in
 * `readyCds`.
 */
import { beforeAll, describe, expect, it } from "vitest";

import {
  cdHoardedEvents,
  type ICdHoardedCrisisSource,
  isCrisisAnswerCd,
  isSpendableDefensiveCd,
} from "../src/analysis/candidates/cooldownTiming";
import { ensureAnalysisData } from "../src/data/ensure";

const OWNER = { id: "r", name: "Ret-R" };
const MATE = { id: "m", name: "Mate-R" };

const point = (tSec: number): ICdHoardedCrisisSource["points"][number] => ({
  tSec,
  hpPct: 33,
  dmg2s: 0.49,
  attackers2s: 1,
  enemyBurst: false,
  inCC: false,
  dangerous: true,
});
const ready = (
  spellId: string,
  spellName: string,
  cooldownSeconds: number,
) => ({
  spellId,
  spellName,
  tag: "Defensive",
  cooldownSeconds,
  casts: [] as { timeSeconds: number; targetName?: string }[],
  neverUsed: true,
});
/** R215 (c): Retribution without Empyreal Ward, its own 633 row */
const layOnHands633 = (
  casts: { timeSeconds: number; targetName?: string }[],
) => ({
  spellId: "633",
  spellName: "Lay on Hands",
  tag: "Utility",
  cooldownSeconds: 420,
  casts,
  neverUsed: casts.length === 0,
});

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("R230: a pressed Lay on Hands (633 Utility row) answers the crisis", () => {
  it("the predicates: an answer, never a ready defensive to accuse", () => {
    const loh = layOnHands633([{ timeSeconds: 88 }]);
    expect(isCrisisAnswerCd(loh)).toBe(true);
    expect(isSpendableDefensiveCd(loh)).toBe(false);
    // another Utility row is still no answer
    expect(
      isCrisisAnswerCd({
        ...loh,
        spellId: "1044",
        spellName: "Blessing of Freedom",
      }),
    ).toBe(false);
  });

  it("own crisis: Lay on Hands on himself +1 s → no row (0cfef4d1 r6 1:27)", () => {
    const evts = cdHoardedEvents(
      [{ crisisUnit: OWNER, own: true, points: [point(87)] }],
      [
        ready("642", "Divine Shield", 300),
        layOnHands633([{ timeSeconds: 88.2 }]),
      ],
      OWNER,
    );
    expect(evts).toEqual([]);
  });

  it("a teammate's crisis: Lay on Hands on the crisis unit +2.4 s → no row (d09621a1 r5 2:23)", () => {
    const evts = cdHoardedEvents(
      [{ crisisUnit: MATE, own: false, points: [point(143)] }],
      [
        ready("6940", "Blessing of Sacrifice", 120),
        layOnHands633([{ timeSeconds: 145.4, targetName: MATE.name }]),
      ],
      OWNER,
    );
    expect(evts).toEqual([]);
  });

  it("a Lay on Hands outside the response window answers nothing; readyCds never names it", () => {
    const evts = cdHoardedEvents(
      [{ crisisUnit: OWNER, own: true, points: [point(87)] }],
      [
        ready("642", "Divine Shield", 300),
        layOnHands633([{ timeSeconds: 96.8 }]),
      ],
      OWNER,
    );
    expect(evts).toHaveLength(1);
    expect(evts[0]!.facts["readyCds"]).toBe("Divine Shield");
  });

  it("teamAnswered states another teammate's Lay on Hands on the crisis unit", () => {
    const evts = cdHoardedEvents(
      [{ crisisUnit: MATE, own: false, points: [point(143)] }],
      [ready("6940", "Blessing of Sacrifice", 120)],
      OWNER,
      undefined,
      undefined,
      [],
      undefined,
      undefined,
      undefined,
      [
        { unit: OWNER, cds: [ready("6940", "Blessing of Sacrifice", 120)] },
        {
          unit: { id: "p", name: "Paladin-R" },
          cds: [layOnHands633([{ timeSeconds: 145.4, targetName: MATE.name }])],
        },
      ],
    );
    expect(evts).toHaveLength(1);
    expect(evts[0]!.facts["teamAnswered"]).toBe(
      "Lay on Hands (Paladin-R) +2.4s",
    );
  });
});
