import { describe, expect, it } from "vitest";

import { checkCoachFacts } from "../src/quality/coachFactConsistency";

const prompt = [
  "MATCH FACTS",
  "0:08  [MINOR DISPELS]   2(DWarlock)'s guardian: Singe Magic ×1 (0:08 Vampiric Touch — backlash horror landed)",
  "0:30  [MINOR DISPELS]   3(DHunter): Consume Magic ×2 (0:30 Renew; 1:02 Renew、Body and Soul)",
  "0:47  [ENEMY DEF]   5(PEvoker): Time Dilation → 6(RPaladin) (8.0s) | during it: 1(FMage) 63k on target · 9 hits immune · attack activity in 6 of 9 s · longest attack gap 3 s",
  "1:12  [PRESS]   6(UDKnight) (Unholy Death Knight): Wraith Walk (lasts 1.1s observed, 60s cd, back 2:12)",
  "1:22  [STATE]   friends 1(FMage):33 2(DWarlock):74",
  "1:22  [YOU] [CD]   Ice Block (self: 28% HP)",
  "2:16  [CC ON ENEMY]   6(RDruid) ← Mortal Coil (by 2(DWarlock)) (1s)",
  "2:17  [CC NOT LANDED]   6(RDruid) ← Mortal Coil (IMMUNE)",
  "Event menu (the ONLY events and facts a finding may cite — every finding must reference these ids):",
  "  - id=kick-eaten:k type=kick-eaten t=78.2s units=Mage/Enemy facts={t=78.2, interrupted=Scorch, kick=Counterspell, source=Rabadøn-Stormrage-US}",
  "  - id=kick-eaten:m type=kick-eaten t=157.8s units=Mage/Enemy facts={t=157.8, interrupted=Polymorph, kick=Rebuke, source=Enemy, lockout=3.0, ourDeathUnit=Mage, ourDeathT=164.7}",
  "  - id=cd-hoarded:c type=cd-hoarded t=82s units=Mage/Mage facts={t=82, crisisUnit=Mage, crisisHpPct=33, own=yes}",
  "  - id=missed-sync-window:s type=missed-sync-window t=71s units=Enemy facts={t=71, enteredNextLock=Summon Demonic Tyrant at 78 in the 86–95 lock (Incapacitating Roar→Fear ×2)}",
  "Event legend:",
].join("\n");

describe("checkCoachFacts", () => {
  it.each([undefined, "", "  "])("distinguishes missing answers (%s)", (answer) => {
    const result = checkCoachFacts(prompt, answer);
    expect(result.issues).toEqual([]);
    expect(result.checked.answerMissing).toBe(1);
    expect(result.checked.answerPresent).toBe(0);
    expect(result.checked.answerClaimsRecognized).toBe(0);
  });

  it("finds injected contradictions in the prompt without needing an answer", () => {
    const bad = prompt
      .replace("attack activity in 6", "damage in 6")
      .replace("Mortal Coil (by 2(DWarlock)) (1s)", "Mortal Coil (by 2(DWarlock)) (1s) [DR: Incapacitate Immune]");
    expect(checkCoachFacts(bad).issues.map((issue) => issue.rule)).toEqual([
      "promptAttackActivityLabel",
      "promptLandedControlDr",
    ]);
  });

  it("matches hard contradictions only at explicit compatible anchors", () => {
    const answer = [
      "在0:08，2号的守护者用Singe Magic驱散了Vampiric Touch，宠物没有受到反噬。",
      "在0:30，3(DHunter)在本回合的折叠驱散记录中用Consume Magic驱散了3次。",
      "在1:12，6号的Wraith Walk实际持续4秒。",
      "在0:47，1号在这段防御期间的攻击活动为2/9秒。",
      "在86秒，下一段连续控制链结束于92秒。",
      "在1:22，1号在该秒开始时的血量是28%。",
      "在2:16，6号因递减免疫了Mortal Coil。",
      "在157.8秒，你在这次锁定期间死亡。",
      "At 78.2s Rabadøn-Stormrage-US interrupted your Polymorph with Kick, locking Fire for 6.0s.",
      "At 82s you dropped to 23% after taking 54% of your max HP in two seconds.",
    ].join("\n");
    expect(checkCoachFacts(prompt, answer).issues.map((issue) => issue.rule)).toEqual([
      "answerDispelBacklash",
      "answerFoldedDispelCount",
      "answerObservedPressDuration",
      "answerAttackActivity",
      "answerContinuousControlEnd",
      "answerGridHp",
      "answerLandedControlImmune",
      "answerDeathInsideLockout",
      "answerInterruptedSkill",
      "answerInterruptSkill",
      "answerCrisisHp",
    ]);
  });

  it("accepts matching claims, ordinary negation and conditional suggestions", () => {
    const answer = [
      "在0:08，2号的守护者用Singe Magic驱散了Vampiric Touch，宠物受到反噬。",
      "在1:12，6号的Wraith Walk实际持续1.1秒。",
      "在1:12，6号的Wraith Walk标称持续4秒。",
      "在2:16，6号并没有免疫Mortal Coil。",
      "如果6号免疫Mortal Coil，请改目标。",
      "At 78.2s Rabadøn-Stormrage-US interrupted your Scorch with Counterspell, locking Fire for 6.0s.",
      "At 82s you dropped to 33% after taking 54% of your max HP in two seconds.",
      "At 78.2s Rabadøn-Stormrage-US did not interrupt your Polymorph with Kick.",
      "在78.2秒，你的Polymorph没有被打断。",
      "At 78.2s, Rabadøn-Stormrage-US kicked your Scorch with Counterspell about 63% of the way through the cast.",
      "在0:47，1号在这段防御期间的攻击活动为6/9秒。",
      "在86秒，下一段连续控制链结束于95秒。",
    ].join("\n");
    const result = checkCoachFacts(prompt, answer);
    expect(result.issues).toEqual([]);
    expect(result.checked.answerPresent).toBe(1);
    expect(result.checked.answerClaimsRecognized).toBe(9);
    expect(result.checked.answerEvidenceInsufficient).toBe(0);
  });

  it("reads a numbered rendered English reply and separates kick depth from the spell", () => {
    const source = prompt.replace("Event legend:", [
      "  - id=kick-eaten:hex type=kick-eaten t=56.9s units=Player/Enemy facts={interrupted=Hex, kick=Wind Shear, source=Tréway-Nathrezim-US}",
      "Event legend:",
    ].join("\n"));
    const answer = [
      "MATCHID: archive-sample",
      "",
      "1. [med] Hex interrupted",
      "   At 56.9s, Tréway-Nathrezim-US kicked your Hex with Wind Shear about 63% of the way through the cast, locking Nature for 2.0s.",
      "   [Cited event times — 56.9s]",
    ].join("\n");
    const result = checkCoachFacts(source, answer);
    expect(result.issues).toEqual([]);
    expect(result.checked.answerInterruptedSkill).toBe(1);
    expect(result.checked.answerInterruptSkill).toBe(1);
  });

  it("requires an actual landing span for the immunity check", () => {
    const noLanding = prompt.replace("(by 2(DWarlock)) (1s)", "(by 2(DWarlock)) [DR: Incapacitate Immune]");
    const result = checkCoachFacts(noLanding, "在2:16，6号免疫了Mortal Coil。");
    expect(result.issues).toEqual([]);
    expect(result.checked.answerEvidenceInsufficient).toBe(1);
  });

  it("abstains on missing seconds, uncertain actors and distinct candidate values", () => {
    const ambiguous = prompt.replace("Event legend:", [
      "  - id=kick-eaten:k2 type=kick-eaten t=78.2s units=Mage/Enemy facts={interrupted=Frostbolt, kick=Counterspell, source=Rabadøn-Stormrage-US}",
      "Event legend:",
    ].join("\n"));
    const answer = [
      "在1:21，1号在该秒开始时血量为28%。",
      "在2:16，5号免疫Mortal Coil。",
      "在1:12，5号的Wraith Walk实际持续4秒。",
      "At 78.2s Rabadøn-Stormrage-US interrupted your Polymorph with Counterspell.",
    ].join("\n");
    const result = checkCoachFacts(ambiguous, answer);
    expect(result.issues).toEqual([]);
    expect(result.checked.answerInterruptSkill).toBe(1);
    expect(result.checked.answerEvidenceInsufficient).toBe(4);
  });
});

it("separates the spell from articles, cast descriptions and uncertainty", () => {
  const prefix = "At 78.2s Rabadøn-Stormrage-US interrupted your Scorch cast with ";
  for (const tail of ["a Counterspell", "their Counterspell and locked Fire", "Counterspell (63% through)", "Counterspell while moving", "Counterspell for 6s"]) {
    const check = checkCoachFacts(prompt, prefix + tail);
    expect(check.issues).toEqual([]);
    expect(check.checked.answerInterruptSkill).toBe(1);
  }
  for (const hedge of ["差点", "险些", "几乎", "会", "应该", "可能"]) {
    expect(checkCoachFacts(prompt, "在78.2秒，你的Polymorph" + hedge + "被打断。").checked.answerClaimsRecognized).toBe(0);
  }
  expect(checkCoachFacts(prompt, prefix + "some unclear wording").issues).toEqual([]);
});

it("a simultaneous immune receipt makes a landed-only inference unsafe", () => {
  const ambiguous = prompt.replace("2:17  [CC NOT LANDED]", "2:16  [CC NOT LANDED]")
    .replace("Mortal Coil (IMMUNE)", "Mortal Coil (by 3(DWarlock)) — logged IMMUNE");
  const check = checkCoachFacts(ambiguous, "在2:16，6号因递减免疫了Mortal Coil。");
  expect(check.issues).toEqual([]);
  expect(check.checked.answerEvidenceInsufficient).toBe(1);
});

it("requires a supported non-immune control, not just the absence of an alert", () => {
  const check = checkCoachFacts(prompt, "在2:16，6号没有免疫Mortal Coil。");
  expect(check.checked.answerLandedControlImmune).toBe(1);
  expect(check.issues).toEqual([]);
});
