// @vitest-environment jsdom
/**
 * "You" on the mistakes page is the player who recorded the log. The page
 * derives the candidates once per friendly, each time with that friendly as
 * the candidate engine's owner, so a teammate's row used to say "your
 * Pummel" of the teammate's (0.4.0 work order "wrong identity", 2026-12-31;
 * 96ada059 round 3: two cards of one cast, each with a different "your").
 */
import { type CandidateEvent, ensureAnalysisData } from "@gladlog/analysis";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { buildReportMarkdown } from "../src/renderer/src/report/derive/exportReport";
import {
  candidateDetail,
  deriveMistakesUncached,
  localizeMistakes,
  MISTAKE_RULES,
} from "../src/renderer/src/report/derive/mistakes";
import * as reportCandidates from "../src/renderer/src/report/derive/reportCandidates";
import type { Language } from "../src/shared/i18n";
import { loadRealMatchFixture } from "./fixtures/loadFixture";
import { FACTS, VARIANTS } from "./support/mistakeDetailMatrix";

const source = loadRealMatchFixture();
const friends = Object.values(source.units).filter(
  (u) => u.info && u.reaction === "Friendly",
);
const OWNER = "Player3-Test";
const MATE = friends.find((u) => u.name !== OWNER)!;
const mate = MATE.name.split("-")[0]!;

const KICK = {
  t: "143.4",
  healer: "Foe",
  castS: "1.0",
  heal: "Benediction",
  target: "Foe2",
  targetHpPct: "50",
  healK: "69",
};
/** One row of each card type whose sentence speaks to "you". */
const ROWS: Record<
  string,
  {
    facts: Record<string, string>;
    /** [the owner's row, the teammate's row] */
    zh: [string, string];
    en: [string, string];
  }
> = {
  "missed-sync-window": {
    facts: {
      t: "90",
      healer: "Foe",
      cc: "Hex",
      durationS: "3",
      readyCds: "Bloodlust (yours)、The Hunt (Third-Realm's)",
    },
    zh: [
      "Foe 被 Hex 控 3s,Bloodlust(你的)、The Hunt(Third-Realm 的) 均 ready，未见成功施放",
      `Foe 被 Hex 控 3s,Bloodlust(${mate} 的)、The Hunt(Third 的) 均 ready，未见成功施放`,
    ],
    en: [
      "Bloodlust (yours), The Hunt (Third-Realm's)",
      `Bloodlust (${mate}'s), The Hunt (Third's)`,
    ],
  },
  "kick-priority-missed": {
    facts: { ...KICK, kick: "Pummel", distanceYd: "4", othersFeasible: "none" },
    zh: [",你的 Pummel 空着、", `,${mate} 的 Pummel 空着、`],
    en: ["; your Pummel was ready", `; ${mate}'s Pummel was ready`],
  },
  "kick-priority-team": {
    facts: { ...KICK, ownerWhy: "no interrupt", teammates: "Third 11 yd" },
    zh: [",你踢不了(", `,${mate} 踢不了(`],
    en: ["; you could not kick it (", `; ${mate} could not kick it (`],
  },
  "backlash-dispel-window": {
    facts: {
      t: "60",
      target: "Third",
      targetHpPct: "55",
      debuff: "Vampiric Touch",
      reason: "immune",
      immuneBuff: "Divine Shield",
    },
    zh: [":你当时有 Divine Shield", `:${mate} 当时有 Divine Shield`],
    en: [": you had Divine Shield", `: ${mate} had Divine Shield`],
  },
  "cd-hoarded": {
    facts: {
      t: "106",
      crisisUnit: "Some-Realm",
      crisisHpPct: "33",
      own: "yes",
      readyCds: "Alter Time",
    },
    zh: ["掉到 33%(自己)", "掉到 33%(自己)"],
    en: ["33% (yourself)", "33% (self)"],
  },
};
const YOU: Record<Language, RegExp> = {
  zh: /你/,
  en: /\b(you|your|yours|yourself)\b/i,
};

/** Every friendly in `forNames` gets the row; `sharedId`: under one id. */
const rowsFor = (type: string, forNames: string[], sharedId = false) =>
  vi
    .spyOn(reportCandidates, "reportCandidates")
    .mockImplementation((_s, ownerId) => {
      const u = friends.find((f) => f.id === ownerId)!;
      return forNames.includes(u.name)
        ? ([
            {
              id: sharedId ? `${type}:Foe:1` : `${type}:${ownerId}:1`,
              type,
              t: 60,
              unitNames: ["Foe"],
              // under a shared id each version speaks from its own player
              facts:
                sharedId && forNames.length > 1 && u.name !== OWNER
                  ? { ...ROWS[type]!.facts, readyCds: "Volley (yours)" }
                  : ROWS[type]!.facts,
            },
          ] as unknown as CandidateEvent[])
        : [];
    });
const cards = (type: string, lang: Language) =>
  deriveMistakesUncached(source, null, lang, null)
    .filter((m) => m.type === type)
    .map((m) => m.detail);

beforeAll(() => ensureAnalysisData());
afterEach(() => vi.restoreAllMocks());

describe("失误页的「你」只指录制者", () => {
  it.each(Object.keys(ROWS))("%s:本人那份说「你」,队友那份写名字", (type) => {
    for (const lang of ["zh", "en"] as const) {
      const [mine, theirs] = ROWS[type]![lang];
      rowsFor(type, [OWNER]);
      expect(cards(type, lang)).toEqual([expect.stringContaining(mine)]);
      vi.restoreAllMocks();
      rowsFor(type, [MATE.name]);
      const got = cards(type, lang);
      expect(got).toEqual([expect.stringContaining(theirs)]);
      expect(got[0]).not.toMatch(YOU[lang]);
    }
  });

  it("每种失误卡 × 每个分支:队友那份没有一处第二人称", () => {
    const said = new Set<string>();
    const cases = MISTAKE_RULES.filter((r) => r.source === "candidate").flatMap(
      ({ type }) =>
        VARIANTS.flatMap((v) => {
          const facts = { ...FACTS, ...v };
          // the "(yours)" entries are the sync row's own format
          if (type !== "missed-sync-window") delete facts.readyCds;
          return [
            { type, facts },
            { type, facts, provenNotPressed: true as const },
          ];
        }),
    );
    for (const c of cases)
      for (const lang of ["zh", "en"] as const) {
        if (YOU[lang].test(candidateDetail(c, lang))) said.add(c.type);
        expect(
          candidateDetail({ ...c, derivedFor: MATE.name }, lang),
        ).not.toMatch(YOU[lang]);
      }
    // the types that speak to the owner are the ones ROWS has a row of
    expect([...said].sort()).toEqual(Object.keys(ROWS).sort());
  });

  it("撞号:有本人那份就用本人的;只有队友有,就写队友的名字;一张不多", () => {
    const type = "missed-sync-window";
    rowsFor(
      type,
      friends.map((u) => u.name),
      true,
    );
    expect(cards(type, "zh")).toEqual([ROWS[type]!.zh[0]]);
    vi.restoreAllMocks();
    rowsFor(type, [MATE.name], true);
    expect(cards(type, "zh")).toEqual([ROWS[type]!.zh[1]]);
  });

  it("换语言重写时名字还在;缓存里没有这个字段的卡照旧", () => {
    const type = "kick-priority-team";
    rowsFor(type, [MATE.name]);
    const zh = deriveMistakesUncached(source, null, "zh", null);
    const en = localizeMistakes(zh, "en").find((m) => m.type === type)!;
    expect(en.detail).toContain(ROWS[type]!.en[1]);
    expect(candidateDetail({ type, facts: ROWS[type]!.facts }, "en")).toContain(
      ROWS[type]!.en[0],
    );
  });

  it("导出的文字和页面一样", () => {
    rowsFor("kick-priority-missed", [MATE.name]);
    for (const lang of ["zh", "en"] as const) {
      const md = buildReportMarkdown(source, undefined, lang);
      expect(md).toContain(ROWS["kick-priority-missed"]![lang][1]);
      expect(md).not.toContain(ROWS["kick-priority-missed"]![lang][0]);
    }
  });
});
