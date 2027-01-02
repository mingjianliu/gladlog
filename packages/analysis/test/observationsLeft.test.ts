/**
 * What is left of a card's observations once an open claim is taken off it
 * (`observationsLeft`), written out by hand: the eval's menu check imports the
 * function, so it cannot catch a mistake in it.
 */
import { afterEach, describe, expect, it } from "vitest";

import { setActionStack } from "../src/actionWindows/enable";
import { applyUnknownPolicy } from "../src/analysis/accusedButtons";
import type {
  AccusedButton,
  CandidateEvent,
  ObservedNote,
} from "../src/analysis/types";

let restore = () => {};
afterEach(() => restore());

const button = (name: string, proven: boolean): AccusedButton => ({
  name,
  spellId: name,
  holderId: "h",
  atS: 20,
  proven,
});
const observed = (list: string): ObservedNote => ({
  note: `Cooldown list: ${list}.`,
  evidence: { kind: "crisis", readyIds: list.split(", ") } as never,
});
const OTHER = observed("Z");
/** a death whose note lists A and B, beside a note of something else */
const death = (proven: boolean, left?: ObservedNote): CandidateEvent => {
  const said = observed("A, B");
  return {
    id: "d",
    type: "death",
    t: 20,
    unitNames: ["h"],
    facts: { t: "20" },
    decisionNotes: [OTHER.note, said.note],
    decisionEvidence: [OTHER.evidence, said.evidence],
    handClaims: [
      {
        facts: ["decisionNotes"],
        buttons: [button("A", true), button("B", proven)],
        note: { said, ...(left && { left }) },
      },
    ],
  };
};
const dropped = (card: CandidateEvent) => {
  restore = setActionStack("A", { unknown: "drop" });
  const [left] = applyUnknownPolicy([card]);
  return [left!.decisionNotes, left!.decisionEvidence];
};

describe("未证的说法撤掉后,卡片还留下哪些说明", () => {
  it("都有证据:一条不动", () =>
    expect(dropped(death(true))).toEqual([
      ["Cooldown list: Z.", "Cooldown list: A, B."],
      [OTHER.evidence, observed("A, B").evidence],
    ]));
  it("有一个不明:只撤这一条,别的留着", () =>
    expect(dropped(death(false))).toEqual([
      ["Cooldown list: Z."],
      [OTHER.evidence],
    ]));
  it("还有能证的:换成只列它的那一条", () =>
    expect(dropped(death(false, observed("A")))).toEqual([
      ["Cooldown list: Z.", "Cooldown list: A."],
      [OTHER.evidence, observed("A").evidence],
    ]));
  it("凭据是拷贝出来的:说明和凭据一起撤", () =>
    expect(dropped(structuredClone(death(false)))).toEqual([
      ["Cooldown list: Z."],
      [OTHER.evidence],
    ]));
  it("卡上的凭据另拷了一份:照样一起撤", () => {
    const card = death(false);
    card.decisionEvidence = structuredClone(card.decisionEvidence);
    expect(dropped(card)).toEqual([["Cooldown list: Z."], [OTHER.evidence]]);
  });
});
