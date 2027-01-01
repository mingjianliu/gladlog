// GH #229 step 3 (T383): the analysis layer's structured phrases on the
// mistakes cards. In English the dictionary renders the very `facts` string
// the prompt reads (`renderPhraseEn`); in zh each family reads as the user
// approved it (2026-11-29, pipeline/attempts/T355-inventory.md).
import {
  type PhrasePart,
  renderPhraseEn,
} from "@gladlog/analysis/src/analysis/phraseParts";
import { describe, expect, it } from "vitest";

import { candidateDetail } from "../src/renderer/src/report/derive/mistakes";
import { phraseText } from "../src/renderer/src/report/derive/phraseText";

const pet = { owner: "Lock-R", pet: "Felhunter" };

/** One part per variant of every family. */
const PARTS: PhrasePart[] = [
  {
    kind: "extras",
    params: {
      items: [
        { spell: "Feral Frenzy", laterS: 1 },
        {
          spell: "Frozen Orb",
          by: { name: "Frost-R", spec: "Frost Mage" },
          laterS: 5,
        },
        { spell: "Shadowfiend", noPress: true },
        {
          spell: "Kingsbane",
          by: { name: "Rogue-R", spec: "Assassination Rogue" },
        },
      ],
    },
  },
  {
    kind: "sharedCd",
    params: { spells: ["Blessing of Protection", "Blessing of Spellwarding"] },
  },
  { kind: "trend", params: { dir: "rose", beforeK: "1", afterK: "261" } },
  { kind: "trend", params: { dir: "fell", beforeK: "798", afterK: "330" } },
  { kind: "trend", params: { dir: "flat", beforeK: "12", afterK: "12" } },
  { kind: "backlash", params: { effect: "silence", s: 4 } },
  { kind: "backlash", params: { effect: "horror", s: 3 } },
  { kind: "backlash", params: { effect: "unknown" } },
  { kind: "ownerWhy", params: { reason: "noInterrupt" } },
  { kind: "ownerWhy", params: { reason: "onCooldown", s: "25.4" } },
  { kind: "ownerWhy", params: { reason: "locked" } },
  { kind: "ownerWhy", params: { reason: "locked", pet } },
  { kind: "ownerWhy", params: { reason: "outOfRange", yd: "31" } },
  { kind: "ownerWhy", params: { reason: "outOfRange", yd: "31", pet } },
  { kind: "ownerWhy", params: { reason: "rooted", yd: "8" } },
  { kind: "ownerWhy", params: { reason: "rooted", yd: "8", pet } },
  { kind: "ownerWhy", params: { reason: "unknown" } },
  {
    kind: "teammates",
    params: {
      items: [
        { name: "Warrior-R", yd: "12" },
        { name: "Lock-R", pet: "Felhunter", yd: "19" },
      ],
    },
  },
  {
    kind: "refTop",
    params: {
      items: [
        "selfHeal",
        "carriedHeal",
        "attackerMoved",
        "wall",
        "protective",
        "external",
        "control",
        "peel",
        "kite",
        "proc",
        "cheatDeath",
        "healCd",
        "somethingNew",
      ].map((response, i) => ({ response, pct: 40 - i })),
    },
  },
  { kind: "leadCd", params: { spell: "Mindgames", noPress: true } },
  { kind: "leadCd", params: { spell: "Deathmark", noPress: false } },
  {
    kind: "names",
    params: {
      items: ["Divine Shield", "Blessing of Spellwarding", "Divine Protection"],
    },
  },
  { kind: "pet", params: pet },
];

describe("phraseText", () => {
  it("in English is the analysis layer's own string, every family and variant", () => {
    for (const part of PARTS)
      expect(phraseText(part, "en"), JSON.stringify(part)).toBe(
        renderPhraseEn(part),
      );
  });

  it("in zh reads as the approved renders", () => {
    const zh = (part: PhrasePart) => phraseText(part, "zh");
    expect(zh(PARTS[0]!)).toBe(
      "1 秒后 Feral Frenzy;5 秒后 Frost-R(冰霜法师)的 Frozen Orb;Shadowfiend(未见按键);Rogue-R(奇袭潜行者)的 Kingsbane",
    );
    expect(zh(PARTS[1]!)).toBe(
      "Blessing of Protection / Blessing of Spellwarding(共用冷却)",
    );
    expect(zh(PARTS[2]!)).toBe("1k → 261k(上升)");
    expect(zh(PARTS[3]!)).toBe("798k → 330k(下降)");
    expect(zh(PARTS[5]!)).toBe("4 秒沉默");
    expect(zh(PARTS[9]!)).toBe("打断还在 CD,剩 25.4s");
    expect(zh(PARTS[17]!)).toBe("Warrior-R 12 码、Lock-R 的 Felhunter 19 码");
    expect(zh(PARTS[19]!)).toBe("Mindgames(未见按键)");
    expect(zh(PARTS[21]!)).toBe(
      "Divine Shield、Blessing of Spellwarding、Divine Protection",
    );
    expect(zh(PARTS[22]!)).toBe("Lock-R 的 Felhunter");
    // a response key the dictionary does not know prints as it is
    expect(zh(PARTS[18]!)).toMatch(/、somethingNew 28%$/);
    expect(zh(PARTS[18]!).startsWith("自疗 40%、带出治疗 39%")).toBe(true);
  });
});

describe("candidateDetail with parts", () => {
  it("zh card sentences read as the approved examples", () => {
    const backlash = candidateDetail(
      {
        type: "backlash-dispel",
        facts: {
          t: "71",
          targetHpPct: "64",
          target: "Mate-R",
          debuff: "Unstable Affliction",
          stacks: "1",
          backlash: "silence 4s",
          selfDmgTrend: "rose 1k -> 261k",
          healTrend: "fell 798k -> 330k",
        },
        parts: {
          backlash: PARTS[5]!,
          selfDmgTrend: PARTS[2]!,
          healTrend: PARTS[3]!,
        },
      },
      "zh",
    );
    expect(backlash).toContain(
      "自己吃 4 秒沉默,4 秒内承伤 1k → 261k(上升)、治疗 798k → 330k(下降)",
    );
    expect(
      candidateDetail(
        {
          type: "cd-waste",
          facts: {
            spell:
              "Blessing of Protection / Blessing of Spellwarding (one shared cooldown)",
          },
          parts: { spell: PARTS[1]! },
        },
        "zh",
      ),
    ).toBe(
      "Blessing of Protection / Blessing of Spellwarding(共用冷却)整场未见成功施放",
    );
    const slow = candidateDetail(
      {
        type: "slow-defensive-response",
        facts: {
          leadCd: "Mindgames (no press)",
          pressured: "Mate-R",
          pressuredHpPct: "31",
          refTop: "carriedHeal 34%; wall 30%; selfHeal 26%",
        },
        parts: {
          leadCd: PARTS[19]!,
          refTop: {
            kind: "refTop",
            params: {
              items: [
                { response: "carriedHeal", pct: 34 },
                { response: "wall", pct: 30 },
                { response: "selfHeal", pct: 26 },
              ],
            },
          },
        },
      },
      "zh",
    );
    expect(slow.startsWith("Mindgames(未见按键)开启后")).toBe(true);
    const crisis = candidateDetail(
      {
        type: "crisis-no-response",
        facts: {
          hpPct: "28",
          refOutcomeKey: "ownDeath10s",
          refDeathNoResp: "40",
          refDeathResp: "20",
          refTop: "carriedHeal 34%; wall 30%; selfHeal 26%",
        },
        parts: {
          refTop: {
            kind: "refTop",
            params: {
              items: [
                { response: "carriedHeal", pct: 34 },
                { response: "wall", pct: 30 },
                { response: "selfHeal", pct: 26 },
              ],
            },
          },
        },
      },
      "zh",
    );
    expect(crisis).toContain(
      "出手者常见应对:带出治疗 34%、减伤墙 30%、自疗 26%",
    );
    const team = candidateDetail(
      {
        type: "kick-priority-team",
        facts: {
          ownerWhy: "on cooldown (25.4s)",
          teammates: "Warrior-R 12 yd; Shaman-R 12 yd",
        },
        parts: {
          ownerWhy: PARTS[9]!,
          teammates: {
            kind: "teammates",
            params: {
              items: [
                { name: "Warrior-R", yd: "12" },
                { name: "Shaman-R", yd: "12" },
              ],
            },
          },
        },
      },
      "zh",
    );
    expect(team).toContain(
      "你踢不了(打断还在 CD,剩 25.4s),Warrior-R 12 码、Shaman-R 12 码 能踢",
    );
    const hoarded = candidateDetail(
      {
        type: "cd-hoarded",
        facts: {
          crisisUnit: "Mate-R",
          t: "80",
          crisisHpPct: "22",
          readyCds:
            "Divine Shield; Blessing of Spellwarding; Divine Protection",
        },
        parts: { readyCds: PARTS[21]! },
      },
      "zh",
    );
    expect(hoarded).toContain(
      "Divine Shield、Blessing of Spellwarding、Divine Protection 已就绪",
    );
  });

  it("English cards are unchanged by the parts", () => {
    const facts = {
      ownerWhy: "out of range (31 yd, Lock-R's Felhunter)",
      teammates: "Warrior-R 12 yd; Lock-R's Felhunter 19 yd",
    };
    expect(
      candidateDetail(
        {
          type: "kick-priority-team",
          facts,
          parts: { ownerWhy: PARTS[13]!, teammates: PARTS[17]! },
        },
        "en",
      ),
    ).toBe(candidateDetail({ type: "kick-priority-team", facts }, "en"));
  });

  it("a round cached before the parts keeps its English facts", () => {
    expect(
      candidateDetail(
        { type: "kick-priority-team", facts: { ownerWhy: "locked" } },
        "zh",
      ),
    ).toContain("你踢不了(locked)");
  });
});

describe("defensive evidence in the report", () => {
  it("keeps the real opportunity, failed press and other responses separate", () => {
    const c = {
      type: "cd-hoarded",
      facts: {
        crisisUnit: "Mate",
        t: "80",
        crisisHpPct: "30",
        readyCds: "Guardian Spirit",
        windowS: "2.9",
        attempted: "pressed but rejected",
        attemptedAt: "+1.0s",
        freeAfterAttemptS: "1.2",
        crisisUnitSaved: "Evasion +0.6s",
        teamAnswered: "Life Cocoon +1.2s",
      },
    };
    const zh = candidateDetail(c, "zh");
    expect(zh).toContain("2.9 秒");
    expect(zh).toContain("尝试被拒");
    expect(zh).toContain("1.2 秒");
    expect(zh).toContain("目标自保 Evasion");
    expect(zh).toContain("队友支援 Life Cocoon");
    expect(zh).not.toContain("未按");
    const en = candidateDetail(c, "en");
    expect(en).toContain("within 2.9 s");
    expect(en).toContain("rejected +1.0s");
    expect(en).not.toContain("none pressed");
  });

  it("labels sampled reach and actual transfers in each locale", () => {
    const reach: PhrasePart = {
      kind: "saveReach",
      params: {
        items: [
          {
            spell: "Guardian Spirit",
            reading: {
              kind: "samples",
              total: 11,
              outOfReach: 2,
              blocked: 3,
              missing: 1,
            },
          },
          { reading: { kind: "area" } },
          { reading: { kind: "copy" } },
          { reading: { kind: "redirect" } },
        ],
      },
    };
    expect(phraseText(reach, "en")).toBe(renderPhraseEn(reach));
    const zh = candidateDetail(
      {
        type: "external-unused",
        facts: {
          external: "Guardian Spirit",
          victim: "Mate",
          freeGapS: "2.1",
          rangeEvidence: renderPhraseEn(reach),
        },
        parts: { rangeEvidence: reach },
      },
      "zh",
    );
    expect(zh).toContain("此前最长可尝试窗口为 2.1 秒");
    expect(zh).toContain("3/11 个采样点视线受阻");
    expect(zh).toContain("区域覆盖");
    const sacrifice = {
      type: "questionable-external",
      facts: { redirectedHits: "14" },
    };
    expect(candidateDetail(sacrifice, "zh")).toContain("14 次伤害转移");
    expect(candidateDetail(sacrifice, "en")).toContain(
      "14 logged damage transfers",
    );
  });
});
