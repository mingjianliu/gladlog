import { describe, expect, it } from "vitest";

import { decisionConflict } from "./decisionClaims";
import type { CandidateEvent } from "./types";

const sync: CandidateEvent = {
  id: "missed-sync-window:Geon:6789:131",
  type: "missed-sync-window",
  t: 131,
  unitNames: ["Geon"],
  facts: { cc: "Mortal Coil→Fear→Hammer of Justice", setupBy: "you (Hammer of Justice)" },
  decisionEvidence: [{kind: "opener", opener: "Mortal Coil", overlap: "Hammer of Justice"}],
  decisionNotes: [
    "Control opener: Mortal Coil (teammate). Your contribution: Hammer of Justice (overlap).",
  ],
};

const death: CandidateEvent = {
  id: "death-setup:Chimagun:126:healer-locked",
  type: "death-setup",
  t: 121.2,
  unitNames: ["Bingbump", "Chimagun"],
  facts: {
    chain: "Hammer of Justice 111.7-116.7; Paralysis 116.2-119.2; Song of Chi-Ji 118.8-119.5; Leg Sweep 120-122; Intimidating Shout 121.2-124.8",
  },
  decisionEvidence: [{kind: "release", spellId: "198909", fromMs: 118800, spell: "Song of Chi-Ji", atMs: 119458, cause: "trinket"}],
  decisionNotes: [
    "control chain segment 118.8–119.5s; release: Song of Chi-Ji at 119.458s by PvP trinket (cut short; had not expired)",
  ],
};

describe("decisionConflict", () => {
  it("checks the original healer-lock opener even when the player's stun participated", () => {
    const historical = "At 131s, Mortal Coil, Fear and your Hammer of Justice chained the Discipline Priest for about 4s, and your Hammer of Justice set that lock up.";
    expect(decisionConflict(historical, [sync])).toContain("Mortal Coil");
    expect(decisionConflict("你的制裁之锤开启了这段控制链。", [sync])).toContain("overlapped");
    expect(decisionConflict("你用制裁之锤开启了这段控制链。", [sync])).toContain("overlapped");
  });

  it.each([
    "Mortal Coil opened the control chain, and your Hammer of Justice overlapped it.",
    "Your Hammer of Justice participated in that lock.",
    "Your Hammer of Justice did not start the control chain.",
    "If your Hammer of Justice started the control chain, call the next go.",
    "Did your Hammer of Justice start that control chain?",
    "Your Hammer of Justice started that lock?",
    "At 120s, your Hammer of Justice started that lock.",
    "The claim that your Hammer of Justice started that lock is false.",
    "It’s a mistake to say 'your Hammer of Justice started that lock'.",
    "队友的死亡缠绕先手，你的制裁之锤与它重叠。",
    "如果你的制裁之锤开启了这段控制链，下次提前报点。",
    "你的制裁之锤并未开启这段控制链。",
  ])("leaves participation, negation, and conditional language alone (%s)", (text) => {
    expect(decisionConflict(text, [sync])).toBeUndefined();
  });

  it("keeps timing uncertainty distinct from an explicit natural expiry contradiction", () => {
    const historical = "Your trinket went on Song of Chi-Ji, which was already about to end, so you had nothing left for the Leg Sweep and fear that followed.";
    expect(decisionConflict(historical, [death])).toContain("unverified");
    expect(decisionConflict("赤精之歌马上就要自然结束了。", [death])).toContain("unverified");
    expect(decisionConflict("Song of Chi-Ji expired naturally.", [death])).toContain("PvP trinket before expiry");
    expect(decisionConflict("赤精之歌已自然结束。", [death])).toContain("PvP trinket before expiry");
  });

  it.each([
    "Your trinket cut Song of Chi-Ji short.",
    "Song of Chi-Ji had not naturally expired when you used the trinket.",
    "Song of Chi-Ji ended. You used your trinket.",
    "It is unclear whether Song of Chi-Ji was about to end.",
    "Wait until Song of Chi-Ji expires naturally, if you have time.",
    "If Song of Chi-Ji expired naturally, save your trinket.",
    "Leg Sweep expired naturally.",
    "At 100s, Song of Chi-Ji expired naturally.",
    "赤精之歌被勋章提前解除，剩余时长无法确认。",
    "无法确认赤精之歌快要自然结束。",
    "赤精之歌快结束了吗？",
  ])("leaves different controls, uncertainty, and correct release language alone (%s)", (text) => {
    expect(decisionConflict(text, [death])).toBeUndefined();
  });

  it("uses evidence from the cited event only and abstains on multiple matching events", () => {
    const text = "Your Hammer of Justice started that lock.";
    expect(decisionConflict(text, [])).toBeUndefined();
    expect(decisionConflict(text, [{ ...sync, decisionEvidence: undefined }])).toBeUndefined();
    expect(decisionConflict(text, [sync, { ...sync, id: "other-lock" }])).toBeUndefined();
    expect(decisionConflict("Song of Chi-Ji expired naturally.", [death, { ...death, id: "other-death" }])).toBeUndefined();
    expect(decisionConflict("Song of Chi-Ji expired naturally.", [sync])).toBeUndefined();
  });

  it("abstains without a confirmed release and when the chain repeats the same spell", () => {
    const text = "Song of Chi-Ji expired naturally.";
    expect(decisionConflict(text, [{
      ...death,
      decisionEvidence: [{kind: "release", spellId: "198909", fromMs: 118800, spell: "Song of Chi-Ji", atMs: 119458, cause: "unknown"}],
      decisionNotes: ["release: Song of Chi-Ji at 119.458s by PvP trinket (cause not established)"],
    }])).toBeUndefined();
    expect(decisionConflict(text, [{
      ...death,
      repeatedControls: ["Song of Chi-Ji"],
      facts: { chain: "Song of Chi-Ji 108.2-111; Song of Chi-Ji 118.8-119.5" },
    }])).toBeUndefined();
  });
});

describe("response claims bound to the cited event", () => {
  const crisis: CandidateEvent = {
    id: "crisis", t: 47, type: "cd-hoarded", unitNames: ["Ally"], facts: { crisisUnit: "Nova-Realm-US" },
    decisionEvidence: [{kind: "refusal", spell: "Holy Shock", spellId: "20473", atS: 47.837,
      reason: "lineOfSight", rawReason: "目标不在视野中", later: false, target: null}],
    decisionNotes: ["Observed responses — Holy Shock heal by You on Ally at 49.668s (+116024 HP); Holy Shock rejected at 47.837s (target not in line of sight; target unknown)"],
  };
  const saved: CandidateEvent = { ...death,
    decisionEvidence: [{kind: "save", spellId: "33206", spell: "Pain Suppression", recipient: "Ally", atMs: 125417, deathMs: 126072}],
    decisionNotes: ["Control decision evidence; logged press: Pain Suppression on Ally at 125.417s (655 ms before death)"] };
  it("does not infer the target of refused casts from the next heal", () => {
    const text = "Your first Holy Shock and Eternal Flame presses were refused because the rogue was out of line of sight.";
    expect(decisionConflict(text, [crisis])).toContain("no verified target");
    expect(decisionConflict("给盗贼的神圣震击因卡视野失败。", [crisis])).toBeTruthy();
    expect(decisionConflict("Holy Shock on Nova was rejected.", [crisis])).toBeTruthy();
    for (const s of ["Holy Shock was refused because the target was out of line of sight.", "Holy Shock was rejected because your target was out of LOS.", "Holy Shock on the target was rejected.", "对目标的神圣震击失败。", "给队友的神圣震击失败。", "Holy Shock on Ally was rejected.", "Holy Shock landed on Ally.", "Holy Shock was refused. The target is unknown.", "At 12s Holy Shock on Ally was rejected.", "Was Holy Shock on Ally rejected?", "Your Holy Shock on Ally might have failed."]) {
      expect(decisionConflict(s, [crisis])).toBeUndefined();
    }
    expect(decisionConflict(text, [crisis, saved])).toBeUndefined();
    expect(decisionConflict(text, [{ ...crisis, decisionEvidence: [] }])).toBeUndefined();
  });
  it("checks typed observations after translating or removing every display line", () => {
    for (const decisionNotes of [undefined, ["翻译后的证据"]]) {
      for (const [event, text] of [
        [sync, "Your Hammer of Justice started that lock."],
        [death, "Song of Chi-Ji expired naturally."],
        [crisis, "Holy Shock on Nova was rejected."],
        [saved, "Pain Suppression went unused."],
      ] as const) {
        expect(decisionConflict(text, [{...event, decisionNotes}])).toBeTruthy();
        expect(decisionConflict(text, [{...event, decisionEvidence: undefined}])).toBeUndefined();
      }
    }
  });
  it("checks non-use without making a readiness claim", () => {
    expect(decisionConflict("You never used Pain Suppression this round.", [saved])).toContain("recorded before death");
    expect(decisionConflict("这局你没交痛苦压制。", [saved])).toBeTruthy();
    expect(decisionConflict("Pain Suppression went unused", [saved])).toBeTruthy();
    for (const s of ["You never used Pain Suppression on the mage.", "You never used Pain Suppression during the stun.", "You never used Pain Suppression this round?", "Pain Suppression was never usable.", "If you never used Pain Suppression this round."]) {
      expect(decisionConflict(s, [saved])).toBeUndefined();
    }
  });
});
