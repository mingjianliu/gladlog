// GH #229 step 3 (T383): the zh report puts no English phrase inside a
// Chinese sentence — a Latin run there is a unit or spell name, a term the zh
// dictionary writes itself, or a number with its unit (`zhLatinRuns`). Every
// report derive the UI calls, on the two fixture rounds only — the phrase
// families those rounds lack are held by the card cases below, and the corpus
// form is scripts/zhLatinScan.ts (manual).
import { ensureAnalysisData } from "@gladlog/analysis";
import type { FactParts } from "@gladlog/analysis/src/analysis/phraseParts";
import { beforeAll, describe, expect, it } from "vitest";

import { deriveCcBreakDash } from "../src/renderer/src/report/derive/ccBreakDash";
import { deriveDeathRecaps } from "../src/renderer/src/report/derive/deathRecap";
import { deriveDispelDash } from "../src/renderer/src/report/derive/dispelDash";
import { burstDangerLabel } from "../src/renderer/src/report/derive/enumLabels";
import { deriveEventRows } from "../src/renderer/src/report/derive/eventsView";
import {
  deriveKeyMoments,
  enemyBurstDetail,
  healGapDetail,
} from "../src/renderer/src/report/derive/keyMoments";
import {
  candidateDetail,
  deriveMistakes,
} from "../src/renderer/src/report/derive/mistakes";
import { spellNoPressText } from "../src/renderer/src/report/derive/phraseText";
import { derivePressureLanes } from "../src/renderer/src/report/derive/pressureLanes";
import { deriveStatsTable } from "../src/renderer/src/report/derive/statsTable";
import type { ReportSource } from "../src/renderer/src/report/derive/types";
import { deriveVideoMoments } from "../src/renderer/src/report/derive/videoMoments";
import { type MessageKey, translate } from "../src/shared/i18n";
import {
  ZH_REPORT_LATIN_TERMS,
  zhLatinRuns,
  zhReportDictionaryLatinWords,
} from "../src/shared/i18n/zhLatinRuns";
import { loadMatchFixture, loadRealMatchFixture } from "./fixtures/loadFixture";
import {
  zhReportStrings,
  zhRunNames,
  zhScanFile,
} from "./support/zhReportStrings";

const DERIVES = {
  deriveMistakes,
  deriveDeathRecaps,
  deriveEventRows,
  deriveKeyMoments,
  deriveStatsTable,
  deriveVideoMoments,
  deriveCcBreakDash,
  deriveDispelDash,
  derivePressureLanes,
};

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("zh report: no English phrase inside a Chinese sentence", () => {
  for (const [label, load] of [
    ["report-match", loadMatchFixture],
    ["real-match-sample", loadRealMatchFixture],
  ] as const)
    it(label, () => {
      const src = load() as unknown as ReportSource;
      const names = zhRunNames(src, DERIVES);
      const { strings, failed } = zhReportStrings(src, DERIVES);
      // every section rendered: a derive that threw was never read
      expect(failed).toEqual([]);
      expect(strings.length).toBeGreaterThan(0);
      const bad = strings.flatMap(([where, s]) =>
        zhLatinRuns(s, names).map((run) => `${where}: ${run} ⟵ ${s}`),
      );
      expect(bad).toEqual([]);
    });

  it("the predicate catches the phrases T383 worded, and passes names and numbers", () => {
    const names = new Set(["Divine Shield", "Divine Protection", "Warrior-R"]);
    expect(zhLatinRuns("你踢不了(on cooldown (25.4s))", names)).toEqual([
      "on cooldown (25.4s",
    ]);
    expect(
      zhLatinRuns("Divine Shield; Divine Protection 均可用", names),
    ).toEqual(["; "]);
    expect(
      zhLatinRuns("Divine Shield、Divine Protection 均可用", names),
    ).toEqual([]);
    expect(zhLatinRuns("Warrior-R 12 码、打断还在 CD,剩 25.4s", names)).toEqual(
      [],
    );
    expect(zhLatinRuns("no Chinese here at all", names)).toEqual([]);
  });
});

describe("a derive that throws fails the gate (M8 review #10)", () => {
  it("deriveMistakes throwing is recorded, the other sections still read", () => {
    const src = loadMatchFixture() as unknown as ReportSource;
    const { strings, failed } = zhReportStrings(src, {
      ...DERIVES,
      deriveMistakes: () => {
        throw new Error("boom");
      },
    });
    expect(failed).toEqual([{ derive: "mistakes", error: "boom" }]);
    expect(strings.some(([where]) => where.startsWith("mistakes"))).toBe(false);
    expect(strings.length).toBeGreaterThan(0);
  });

  it("the diagnostic names the file and the round's own index in it (80-PIPE-267-M8-2)", () => {
    const src = loadMatchFixture() as unknown as ReportSource;
    // the manifest's 5th round, the second file's 2nd, is the one whose
    // mistakes derive throws
    const bad = { ...src } as ReportSource;
    const d = {
      ...DERIVES,
      deriveMistakes: (...a: Parameters<typeof deriveMistakes>) => {
        if (a[0] === bad) throw new Error("boom");
        return deriveMistakes(...a);
      },
    };
    const first = zhScanFile("a.txt", [src, src, src], d);
    const second = zhScanFile("b.txt", [src, bad], d);
    expect(first.threw).toEqual([]);
    expect(second.threw).toEqual(["b.txt round 2 mistakes: boom"]);
  });
});

describe("zh cards of every phrase family pass the gate; their English facts do not", () => {
  const names = new Set([
    "Mate-R",
    "Warrior-R",
    "Shaman-R",
    "Lock-R",
    "Felhunter",
    "Frost-R",
    "Mindgames",
    "Feral Frenzy",
    "Frozen Orb",
    "Unstable Affliction",
    "Blessing of Protection",
    "Blessing of Spellwarding",
    "Divine Shield",
    "Divine Protection",
    "Flash Heal",
    "Kick",
    "Spell Lock",
    "Priest",
    "Mage",
  ]);
  const CARDS: Array<{
    type: string;
    facts: Record<string, string>;
    parts: FactParts;
  }> = [
    {
      type: "slow-defensive-response",
      facts: {
        leadCd: "Mindgames (no press)",
        extras:
          "Feral Frenzy 1s later; Frozen Orb by Frost-R (Frost Mage) 5s later",
        pressured: "Mate-R",
        pressuredHpPct: "31",
      },
      parts: {
        leadCd: {
          kind: "leadCd",
          params: { spell: "Mindgames", noPress: true },
        },
        extras: {
          kind: "extras",
          params: {
            items: [
              { spell: "Feral Frenzy", laterS: 1 },
              {
                spell: "Frozen Orb",
                by: { name: "Frost-R", spec: "Frost Mage" },
                laterS: 5,
              },
            ],
          },
        },
      },
    },
    {
      type: "crisis-no-response",
      facts: {
        hpPct: "28",
        refTop: "carriedHeal 34%; wall 30%; protective 26%",
      },
      parts: {
        refTop: {
          kind: "refTop",
          params: {
            items: [
              { response: "carriedHeal", pct: 34 },
              { response: "wall", pct: 30 },
              { response: "protective", pct: 26 },
            ],
          },
        },
      },
    },
    {
      type: "backlash-dispel",
      facts: {
        t: "71",
        targetHpPct: "64",
        target: "Mate-R",
        debuff: "Unstable Affliction",
        backlash: "horror 3s",
        selfDmgTrend: "flat at 12k",
        healTrend: "fell 798k -> 330k",
      },
      parts: {
        backlash: { kind: "backlash", params: { effect: "horror", s: 3 } },
        selfDmgTrend: {
          kind: "trend",
          params: { dir: "flat", beforeK: "12", afterK: "12" },
        },
        healTrend: {
          kind: "trend",
          params: { dir: "fell", beforeK: "798", afterK: "330" },
        },
      },
    },
    {
      type: "kick-priority-team",
      facts: {
        t: "100",
        healer: "Priest",
        castS: "1.6",
        heal: "Flash Heal",
        targetHpPct: "32",
        target: "Mage",
        healK: "900",
        ownerWhy: "out of range (31 yd, Lock-R's Felhunter)",
        teammates: "Warrior-R 12 yd; Lock-R's Felhunter 19 yd",
      },
      parts: {
        ownerWhy: {
          kind: "ownerWhy",
          params: {
            reason: "outOfRange",
            yd: "31",
            pet: { owner: "Lock-R", pet: "Felhunter" },
          },
        },
        teammates: {
          kind: "teammates",
          params: {
            items: [
              { name: "Warrior-R", yd: "12" },
              { name: "Lock-R", pet: "Felhunter", yd: "19" },
            ],
          },
        },
      },
    },
    {
      type: "kick-priority-missed",
      facts: {
        t: "100",
        healer: "Priest",
        castS: "1.6",
        heal: "Flash Heal",
        targetHpPct: "32",
        target: "Mage",
        healK: "900",
        kick: "Kick",
        distanceYd: "4",
        othersFeasible: "Warrior-R; Shaman-R",
      },
      parts: {
        othersFeasible: {
          kind: "names",
          params: { items: ["Warrior-R", "Shaman-R"] },
        },
      },
    },
    {
      type: "kick-priority-missed",
      facts: {
        t: "100",
        healer: "Priest",
        castS: "1.6",
        heal: "Flash Heal",
        targetHpPct: "32",
        target: "Mage",
        healK: "900",
        kick: "Spell Lock",
        kicker: "Lock-R's Felhunter",
        kickerYd: "19",
        othersFeasible: "none",
      },
      parts: {
        kicker: { kind: "pet", params: { owner: "Lock-R", pet: "Felhunter" } },
      },
    },
    {
      type: "cd-waste",
      facts: {
        spell:
          "Blessing of Protection / Blessing of Spellwarding (one shared cooldown)",
      },
      parts: {
        spell: {
          kind: "sharedCd",
          params: {
            spells: ["Blessing of Protection", "Blessing of Spellwarding"],
          },
        },
      },
    },
    {
      type: "cd-hoarded",
      facts: {
        crisisUnit: "Mate-R",
        t: "80",
        crisisHpPct: "22",
        readyCds: "Divine Shield; Divine Protection",
      },
      parts: {
        readyCds: {
          kind: "names",
          params: { items: ["Divine Shield", "Divine Protection"] },
        },
      },
    },
  ];
  for (const c of CARDS)
    it(c.type, () => {
      const zh = candidateDetail(
        { type: c.type, facts: c.facts, parts: c.parts },
        "zh",
      );
      expect(zhLatinRuns(zh, names), zh).toEqual([]);
      const old = candidateDetail({ type: c.type, facts: c.facts }, "zh");
      expect(zhLatinRuns(old, names).length, old).toBeGreaterThan(0);
    });
});

describe("ZH_REPORT_LATIN_TERMS is a decision, not a pass", () => {
  it("every Latin word a zh report.* string writes is on the hand list", () => {
    const missing = [...zhReportDictionaryLatinWords()].filter(
      (w) => !ZH_REPORT_LATIN_TERMS.has(w),
    );
    expect(missing).toEqual([]);
  });
  it("a word off the list is caught even when a dictionary string could carry it", () => {
    expect(zhLatinRuns("治疗暴露(Exposed)", new Set())).toEqual(["Exposed"]);
  });
});

describe("names with accented letters are one run", () => {
  it("a realm name after an accented letter is not cut into a fragment", () => {
    const names = new Set(["Ñandútest-Tichondrius-US", "Purify"]);
    // a CN realm: the name stops at the CJK realm, its trailing dash dropped
    expect(
      zhLatinRuns("Testpriest-主宰之剑-CN 驱散了", new Set(["Testpriest"])),
    ).toEqual([]);
    expect(
      zhLatinRuns("Ñandútest-Tichondrius-US 驱散了 Purify", names),
    ).toEqual([]);
  });
});

describe("names with their own numbers, marks and parentheses", () => {
  const names = new Set([
    "Psychic Scream",
    "Hot Streak!",
    "Fatebound Coin (Tails)",
    "Testmage-Illidan-US",
    "Testdh",
  ]);
  it("pass", () => {
    expect(zhLatinRuns("Psychic Scream 6.0s(电能图腾)", names)).toEqual([]);
    expect(
      zhLatinRuns(
        "Chaos Nova 4.5s(Testdh-国王之谷-CN)",
        new Set([...names, "Chaos Nova"]),
      ),
    ).toEqual([]);
    expect(zhLatinRuns("驱散 Hot Streak!(Testmage-Illidan-US)", names)).toEqual(
      [],
    );
    expect(
      zhLatinRuns("敌方的 Fatebound Coin (Tails) 提前打破了", names),
    ).toEqual([]);
  });
  it("an English word after a name still fails", () => {
    expect(zhLatinRuns("Psychic Scream 6.0s later 被控", names)).toEqual([
      "Psychic Scream 6.0s later",
    ]);
  });
});

// Found by the T383 cover scan outside the T355 inventory, worded in T390
// (user ruling 2026-11-30: 危急 / 高危 / 中等 / 低危; `(no press)` → the
// approved 未见按键; spec names through SPEC_NAMES_ZH). The fixture rounds
// above carry none of them: these cases hold them; en keeps its bytes.
describe("T390: key / video moment residue worded", () => {
  const names = new Set([
    "Hunter-R",
    "Testhunt",
    "Soul Immolation",
    "Power Infusion",
  ]);
  it("the burst danger level", () => {
    const zh = (label: string) =>
      `4.4→5.5yd 贴 Hunter-R${translate("zh", "report.keyMoment.danger", { label: burstDangerLabel("zh", label) })} · HP 100%→28%`;
    expect(zh("Critical")).toBe(
      "4.4→5.5yd 贴 Hunter-R · 危急爆发 · HP 100%→28%",
    );
    for (const level of ["Critical", "High", "Moderate", "Low"]) {
      expect(zhLatinRuns(zh(level), names), level).toEqual([]);
      expect(burstDangerLabel("en", level)).toBe(level);
    }
    // a label the table does not know prints as it is (and the gate sees it)
    expect(burstDangerLabel("zh", "Extreme")).toBe("Extreme");
    // own keys only (codex T390-1 #3)
    expect(burstDangerLabel("en", "constructor")).toBe("constructor");
  });
  it("a heal gap's spec name", () => {
    const g = {
      mostDamagedSpec: "Survival Hunter",
      mostDamagedName: "Testhunt-Illidan-US",
      mostDamagedAmount: 164_000,
    };
    expect(healGapDetail(g, "zh")).toBe("生存猎人(Testhunt)承受 164k");
    expect(zhLatinRuns(healGapDetail(g, "zh"), names)).toEqual([]);
    expect(healGapDetail(g, "en")).toBe(
      translate("en", "report.keyMoment.healGapDetail", {
        spec: "Survival Hunter",
        name: "Testhunt",
        k: 164,
      }),
    );
  });
  it("a heal gap whose spec the log never named leaves the spec out (user 2026-11-30)", () => {
    for (const spec of ["Unknown", ""]) {
      const g = {
        mostDamagedSpec: spec,
        mostDamagedName: "Testhunt-Illidan-US",
        mostDamagedAmount: 164_000,
      };
      expect(healGapDetail(g, "zh")).toBe("Testhunt承受 164k");
      expect(healGapDetail(g, "en")).toBe("Testhunt took 164k");
    }
  });
  it("the replay burst ring's spell (spellNoPressText)", () => {
    const zh = (key: MessageKey, params: Record<string, string>) =>
      translate("zh", key, params);
    const en = (key: MessageKey, params: Record<string, string>) =>
      translate("en", key, params);
    expect(spellNoPressText("Soul Immolation (no press)", zh)).toBe(
      "Soul Immolation(未见按键)",
    );
    expect(spellNoPressText("Soul Immolation (no press)", en)).toBe(
      "Soul Immolation (no press)",
    );
    expect(spellNoPressText("Fatebound Coin (Tails)", zh)).toBe(
      "Fatebound Coin (Tails)",
    );
  });
  it("an enemy burst band's aura-only cooldown", () => {
    const cds = [
      { spellName: "Soul Immolation" },
      { spellName: "Power Infusion" },
      { spellName: "Soul Immolation (no press)" },
    ];
    const zh = `敌方爆发 · ${enemyBurstDetail(cds, "zh")}`;
    expect(zh).toBe(
      "敌方爆发 · Soul Immolation + Power Infusion + Soul Immolation(未见按键)",
    );
    expect(zhLatinRuns(zh, names)).toEqual([]);
    expect(enemyBurstDetail(cds, "en")).toBe(
      "Soul Immolation + Power Infusion + Soul Immolation (no press)",
    );
  });
});

describe("codex T383-1 review cases", () => {
  it("#3 names come from the parts the renderer prints and from interrupted spells", () => {
    const src = {
      units: {
        a: {
          name: "Lock-R",
          spellCastEvents: [{ extraSpellName: "Verwandlung" }],
        },
      },
    } as unknown as ReportSource;
    const names = zhRunNames(src, {
      deriveMistakes: () => ({
        items: [
          {
            parts: {
              kicker: {
                kind: "pet",
                params: { owner: "Lock-R", pet: "Zhaadom" },
              },
            },
          },
        ],
      }),
    });
    expect(names.has("Zhaadom")).toBe(true);
    expect(names.has("Verwandlung")).toBe(true);
    expect(
      zhLatinRuns(
        "Lock-R 的 Zhaadom 距离 31 码,够不着;打断 Verwandlung",
        names,
      ),
    ).toEqual([]);
  });
  it("#4 an English list separator between accented names is caught", () => {
    expect(
      zhLatinRuns("Éclair; Álvaro 也能踢", new Set(["Éclair", "Álvaro"])),
    ).toEqual(["; "]);
  });
  it("#5 a name closing on a period matches exactly", () => {
    expect(zhLatinRuns("驱散了 B.F.F.", new Set(["B.F.F."]))).toEqual([]);
  });
  it("#6 a name's own parentheses keep the frame's space", () => {
    const zh = candidateDetail(
      {
        type: "slow-defensive-response",
        facts: {
          leadCd: "Fatebound Coin (Tails)",
          pressured: "Mate-R",
          pressuredHpPct: "31",
        },
        parts: {
          leadCd: {
            kind: "leadCd",
            params: { spell: "Fatebound Coin (Tails)", noPress: false },
          },
        },
      },
      "zh",
    );
    expect(zh.startsWith("Fatebound Coin (Tails) 开启后")).toBe(true);
  });
});

describe("T419: the names the renderer prints are read where it reads them", () => {
  // a round with one mage whose events carry the names and ids, nested as
  // the parser's round nests them (`units.<id>.actionsOut[]`, the shape the
  // corpus's Felhunter kicker names sit in: `srcName` / `destName`); the
  // ids are the ones the renderer names through getEnglishSpellName
  const src = (events: unknown[]) =>
    ({
      units: {
        m1: { name: "Testmage-Realm-US", actionsOut: events },
      },
    }) as unknown as ReportSource;
  const names = (events: unknown[]) => zhRunNames(src(events));

  it("a pet's or summon's name from the event that carries it (kicksTaken)", () => {
    const label = "Spell Lock 打断 Arcane Missiles(Felpup)";
    const kick = { destName: "Felpup", spellId: "19647" };
    expect(zhLatinRuns(label, names([kick]))).toEqual([]);
    expect(zhLatinRuns(label, names([]))).toEqual(["Arcane Missiles(Felpup"]);
  });

  it("a spell name carrying a comma is one name (dispelDash)", () => {
    const label = "Devour Magic 驱散 First In, Last Out(Testmage-Realm-US)";
    expect(zhLatinRuns(label, names([]))).toEqual([]);
  });

  it("a comma name inside a `+` chain (videoMoments)", () => {
    const label =
      "敌方爆发 · The Hunt + Invoke Xuen, the White Tiger + Metamorphosis";
    expect(zhLatinRuns(label, names([]))).toEqual([]);
  });

  it("a name carrying Chinese is one name (a zh client's PvP饰品, eventRows)", () => {
    const row = { spellName: "PvP饰品", spellId: "999999901" };
    expect(zhLatinRuns("PvP饰品", names([row]))).toEqual([]);
    expect(zhLatinRuns("PvP饰品", names([]))).toEqual(["PvP"]);
  });

  it("an id the log left unnamed reads as the renderer names it (getEnglishSpellName)", () => {
    const label = "Devour Magic 驱散 Soul Fang Alacrity(Testmage-Realm-US)";
    const dispel = { extraSpellId: "1305360" };
    expect(zhLatinRuns(label, names([dispel]))).toEqual([]);
    expect(zhLatinRuns(label, names([]))).toEqual([
      "Soul Fang Alacrity(Testmage-Realm-US",
    ]);
  });

  it("an English phrase still fails beside a compound name, a pet and a chain", () => {
    const kick = { srcName: "Felpup" };
    const n = names([kick]);
    expect(
      zhLatinRuns(
        "Devour Magic 驱散 First In, Last Out(Testmage-Realm-US) too late",
        n,
      ),
    ).toEqual(["First In, Last Out(Testmage-Realm-US) too late"]);
    expect(
      zhLatinRuns("Spell Lock 打断 Arcane Missiles(Felpup) was kicked", n),
    ).toEqual(["Arcane Missiles(Felpup) was kicked"]);
    expect(
      zhLatinRuns("敌方爆发 · Invoke Xuen, the White Tiger + burst window", n),
    ).toEqual(["Invoke Xuen, the White Tiger + burst window"]);
    // a compound name's words alone are no name
    expect(zhLatinRuns("驱散 Last Out", n)).toEqual(["Last Out"]);
  });
});

describe("T419 review (codex T419-1): masking keeps what the checks need", () => {
  const src = (events: unknown[]) =>
    ({
      units: { m1: { name: "Testmage-Realm-US", actionsOut: events } },
    }) as unknown as ReportSource;
  const set = (...n: string[]) => new Set(n);

  it("#1 an event's name is no name for its part before a hyphen", () => {
    const n = zhRunNames(src([{ srcName: "Exposed-Claw" }]));
    expect(zhLatinRuns("治疗暴露(Exposed)", n)).toEqual(["Exposed"]);
  });

  it("#2 an English word before a compound name, and `;` after one, still fail", () => {
    const n = set("Vela (Echo)", "Oris");
    expect(zhLatinRuns("被打断 by Vela (Echo)", n)).toEqual(["by Vela (Echo)"]);
    expect(zhLatinRuns("Vela (Echo); Oris 可用", n)).toEqual(["; "]);
  });

  it("#3 a name matches whole words only, the longest at its position", () => {
    expect(zhLatinRuns("施放 Vela, Echoes", set("Vela, Echo"))).toEqual([
      "Vela, Echoes",
    ]);
    expect(
      zhLatinRuns(
        "Sun, Moon、Night Sun, Moon 可用",
        set("Sun, Moon", "Night Sun, Moon"),
      ),
    ).toEqual([]);
  });

  it("#4 a name that starts with Chinese is read whole", () => {
    const n = zhRunNames(src([{ spellName: "强化Vela" }]));
    expect(zhLatinRuns("驱散了强化Vela", n)).toEqual([]);
  });

  it("T419-2 #1 a name ending in Chinese ends its own word", () => {
    expect(zhLatinRuns("Vela饰品CD 可用", set("Vela饰品"))).toEqual([]);
    // a Latin word after it is still read, reported with the name
    expect(zhLatinRuns("Vela饰品CDx 可用", set("Vela饰品"))).toEqual([
      "Vela饰品CDx",
    ]);
    expect(zhLatinRuns("CDx强化Vela 可用", set("强化Vela"))).toEqual([
      "CDx强化Vela",
    ]);
    expect(zhLatinRuns("CD强化Vela 可用", set("强化Vela"))).toEqual([]);
  });

  it("T419-3 a reported run carries the text's own spaces, not the mask's", () => {
    const n = set("强化Vela饰品");
    expect(zhLatinRuns("2强化Vela饰品CDx 可用", n)).toEqual([
      "强化Vela饰品CDx",
    ]);
    expect(zhLatinRuns("2强化Vela饰品 CDx 可用", n)).toEqual([
      "强化Vela饰品 CDx",
    ]);
    // many masks in one label: each run restored in one pass
    const many = `可用 ${"Vela, Echo late、".repeat(256)}`;
    const runs = zhLatinRuns(many, set("Vela, Echo"));
    expect(runs).toHaveLength(256);
    expect(new Set(runs)).toEqual(new Set(["Vela, Echo late"]));
  });

  it("T419-2 #2 only a mask the pass made is a name, not the text spelled like one", () => {
    expect(zhLatinRuns("剩余 Qxname0q", set())).toEqual(["Qxname0q"]);
    expect(zhLatinRuns("剩余 Qxname0q Vela, Echo", set("Vela, Echo"))).toEqual([
      "Qxname0q Vela, Echo",
    ]);
  });

  it("#5 a repeated first word is tried once per position, not against the whole text", () => {
    const text = `可用 ${"Aster ".repeat(256)}Aster, Echo`;
    expect(zhLatinRuns(text, set("Aster, Echo", "Aster"))).toEqual([]);
  });
});
