/**
 * `parseBurstAnsweredLine`: the printed answer of a `[BURST ANSWERED]`
 * line, with the real line shapes the Mac job T184-2 tripped on — a spell
 * whose own name holds " on " (Lay on Hands), beside a true control target
 * clause, a two-target control and the before-it-opened form.
 */
import { parseBurstAnsweredLine } from "@gladlog/analysis/src/context/burstAnswered";
import { describe, expect, it } from "vitest";

const line = (answer: string) =>
  `1:40  [BURST ANSWERED]   enemy opened Avatar (+Colossus Smash 1s later) (5(AWarrior)): ${answer}; 3(FMage) bottomed at 23% at 1:44`;

describe("parseBurstAnsweredLine", () => {
  it("a spell name holding ' on ' is one name, not a spell and a target", () => {
    expect(
      parseBurstAnsweredLine(line("2(HPaladin) answered with Lay on Hands in 3.2s")),
    ).toMatchObject({
      answerer: "2(HPaladin)",
      spellName: "Lay on Hands",
      controlOn: [],
      latencySec: 3.2,
    });
  });
  it("a control's target clause stays a target clause, with its span", () => {
    expect(
      parseBurstAnsweredLine(
        line("1(RShaman) answered with Earthgrab on 5(AWarrior) (2s) in 1.1s"),
      ),
    ).toMatchObject({
      spellName: "Earthgrab",
      controlOn: [{ target: "5(AWarrior)", span: "2s" }],
      latencySec: 1.1,
    });
  });
  it("two targets, and a time before the opener", () => {
    expect(
      parseBurstAnsweredLine(
        line(
          "1(RShaman) answered with Earthgrab on 5(AWarrior) (2s) and 6(HPriest) 14.0s before it opened",
        ),
      ),
    ).toMatchObject({
      spellName: "Earthgrab",
      controlOn: [
        { target: "5(AWarrior)", span: "2s" },
        { target: "6(HPriest)" },
      ],
      latencySec: -14,
    });
  });
  it("a line that is not a credit line reads as null", () => {
    expect(parseBurstAnsweredLine("1:40  [STATE]   friends 1(FMage):23")).toBeNull();
  });
});
