import { describe, expect, it } from "vitest";

import {
  createMechanismReview,
  type ReviewLead,
} from "../scripts/roundState/mechanismReview";
import {
  mechanismFold,
  type MechanismRow,
} from "../scripts/roundState/mechanisms";

const actors = Array.from({ length: 30 }, (_, i) => "fixture-" + i).filter(
  (id) => mechanismFold(id) === "holdout",
);
const lead: ReviewLead = {
  cell: "254|257044|1|12.1.7",
  name: "Rapid Fire",
  spell: "257044",
  spec: "254",
  build: "12.1.7",
  replicated: true,
  feature: "cast:260243",
};
const proxy = { ...lead, feature: "aura:257622", replicated: false };

function sample(
  id: string,
  actor: string,
  state: MechanismRow["state"],
  features: string[],
  options: { build?: string | null; staticMs?: number } = {},
): MechanismRow {
  return {
    ref: id,
    archive: "match",
    round: "match#1",
    actor,
    spec: "254",
    build: options.build === undefined ? "12.1.7" : options.build,
    spell: "257044",
    name: "Rapid Fire",
    capacity: 1,
    fromMs: 1000,
    toMs: 9000,
    fromLine: 30,
    toLine: 40,
    staticMs: options.staticMs ?? 16000,
    modeledRemainingMs: 200,
    state,
    reason: "fixture",
    features,
  };
}

describe("independent discovery audit", () => {
  it("按观测交集复算同施法的两个信号，不重复计算视角", () => {
    const checker = createMechanismReview([lead, proxy]);
    const exposed = sample("1", actors[0]!, "unexplained", [
      "cast:260243@2000ms:L31",
      "aura:257622@2000ms:L32",
    ]);
    checker.add(exposed);
    checker.add(exposed);
    checker.add({ ...exposed, ref: "again" });
    checker.add(sample("2", actors[0]!, "control", []));
    checker.add(sample("known", actors[0]!, "explained", ["cast:260243"]));

    const result = checker.results()[0]!;
    expect(result.exposed.n).toBe(2);
    expect(result.unexposed.n).toBe(1);
    expect(result.alternative[0]).toMatchObject({
      both: 2,
      jaccard: 1,
    });
    expect(result.paired).toMatchObject({ matchedActors: 1, difference: 1 });
    expect(result.witness.holdout?.token).toBe("cast:260243@2000ms:L31");
  });

  it("保持同一角色、版本及静态冷却，且只使用两边均有观测的分层", () => {
    const checker = createMechanismReview([lead, proxy]);
    for (const actor of actors.slice(0, 2)) {
      const on = ["cast:260243"];
      const both = ["cast:260243", "aura:257622"];
      checker.add(sample(actor + "1", actor, "unexplained", both));
      checker.add(sample(actor + "2", actor, "unexplained", both));
      checker.add(sample(actor + "3", actor, "control", on));
      checker.add(sample(actor + "4", actor, "control", []));
      checker.add(
        sample(actor + "5", actor, "control", [], { staticMs: 18000 }),
      );
      checker.add(sample(actor + "6", actor, "control", [], { build: null }));
    }
    const result = checker.results()[0]!;
    expect(result.paired).toMatchObject({ matchedActors: 2, on: 6, off: 2 });
    expect(result.alternative[0]).toMatchObject({
      both: 4,
      onlyMain: 2,
      conditional: { matchedActors: 2, difference: 0 },
    });
    expect(result.versions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          build: null,
          actorsAlsoObservedOnOtherBuild: 2,
        }),
        expect.objectContaining({
          build: "12.1.7",
          actorsAlsoObservedOnOtherBuild: 2,
        }),
      ]),
    );
  });
});
