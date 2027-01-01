import { allTimelineLegendLines } from "@gladlog/analysis/src/context/timelineSections/formatTimeline";
import { HEALER_EXPOSURE_DANGER_LEGEND } from "@gladlog/analysis/src/utils/healerExposureAnalysis";
import { formatHealerOffenseForContext } from "@gladlog/analysis/src/utils/healerOffenseAnalysis";
import { ROOT_SAMPLED_SECONDS_LEGEND } from "@gladlog/analysis/src/utils/rootReachability";
import { describe, expect, it } from "vitest";

import {
  type CarrierObserver,
  read,
  readNumber,
  scanCarriers,
  tagged,
  unknownTimelineTags,
} from "../src/quality/promptCarriers";
import * as gates from "../src/quality/promptQualityCheck";

type Gate = (lines: string[], observe?: CarrierObserver) => string[];
function observed(check: Gate, lines: string[]) {
  const counts: Parameters<CarrierObserver>[0][] = [];
  const failures = check(lines, (c) => counts.push(c));
  expect(counts.length).toBeGreaterThan(0);
  for (const c of counts)
    expect(c.recognized).toBe(c.ignored + c.parsed + c.rejected);
  return { counts, failures };
}
function valid(check: Gate, lines: string[]) {
  const { counts, failures } = observed(check, lines);
  expect(failures).toEqual([]);
  for (const c of counts) {
    expect(c.recognized).toBeGreaterThanOrEqual(1);
    expect(c.parsed).toBe(1);
    expect(c.rejected).toBe(0);
  }
}

// Frozen positive witnesses from c3f090c5e. This suite checks inclusion
// on these rows, not a proof over all possible prompts.
function retains(check: Gate, bad: string[], variants: string[][]) {
  it("new discovery includes legacy positives", () => {
    for (const lines of [bad, ...variants]) {
      const { counts, failures } = observed(check, lines);
      for (const c of counts) expect(c.parsed + c.rejected).toBeGreaterThan(0);
      expect(failures.length).toBeGreaterThan(0);
    }
  });
}
describe("checkVulnerableOwnerDamage", () => {
  const check = gates.checkVulnerableOwnerDamage;
  it("parses a healer window emitted by the production formatter", () => {
    valid(
      check,
      formatHealerOffenseForContext({
        advancedLoggingAvailable: true,
        slackSegments: [],
        windowCreationFacts: [],
        contestedTradeFacts: [],
        windowContributions: [
          {
            fromSeconds: 121,
            toSeconds: 134,
            vulnFromSeconds: 121,
            vulnToSeconds: 134,
            unpunished: true,
            teamDamageInVulnSpan: 1000,
            teamAbsorbedInVulnSpan: 0,
            targetName: "Unit1",
            targetSpec: "Shadow Priest",
            enemyHealerName: null,
            enemyHealerSpec: null,
            ownerCCReady: [],
            ownerCastCCInWindow: false,
            ownerDamageOnTarget: 1000,
            ownerAbsorbedOnTarget: 0,
            ownerFreeSeconds: 13,
            teamMinHpPct: 71,
            gateFacts: {
              readyOffCds: ["Avatar"],
              reachable: true,
              healerLocked: false,
              accountable: true,
            },
          },
        ],
      }),
    );
  });
  it.each(["you cast no CC", "free 13s of 13s", "free <1s of 13s"])(
    "retains healer evidence: %s",
    (cue) => {
      const r = observed(check, [
        `  [VULNERABLE] 2:01–2:14 on Unit1: team damage 0k total; ${cue}; you dealt 208k to it.`,
      ]);
      expect(r.failures[0]).toContain("checkVulnerableOwnerDamage 格式错误");
    },
  );
  const bad = [
    "  [VULNERABLE] 2:01–2:14 (13s) on Shadow Priest (Unit1): no major defensives, never punished (team damage 0k total); ready offensive CDs: Avatar; you cast no CC; your damage on it 208k; free 13s of 13s, team min HP 71%.",
  ];
  const drift = [
    "  [VULNERABLE] 2:01–2:14 (13s) on Shadow Priest (Unit1): no major defensives, never punished (team  damage 0k total); ready offensive CDs: Avatar; you cast no CC; your damage on it 208k; free 13s of 13s, team min HP 71%.",
  ];
  it.each([
    ["your damage on it", "your dam\u200bage on it"],
    ["your damage on it", "your dmg on it"],
    ["your damage on it", "damage by you"],
    ["your damage on it", "your damage onto it"],
    ["your damage on it 208k; ", ""],
  ] as const)("does not ignore damaged evidence %s", (from, to) => {
    const r = observed(check, [bad[0].replace(from, to)]);
    expect(r.counts[0]).toMatchObject({
      recognized: 1,
      ignored: 0,
      rejected: 1,
    });
    expect(r.failures[0]).toContain("checkVulnerableOwnerDamage 格式错误");
  });
  retains(
    check,
    bad,
    ["two words ", "3(HPriest) ", "[STATE] "].map((p) =>
      bad.map((l, i) => (i === 0 ? l.replace("[", p + "[") : l)),
    ),
  );
  it("accepts and decodes the consistent rendering", () =>
    valid(check, [bad[0].replace("208k", "0k")]));
  it("detects the original violation", () => {
    expect(check(bad)).toContainEqual(
      expect.stringContaining("your damage on it 208k"),
    );
  });
  it("keeps the violation visible through format drift", () => {
    expect(check(drift)).toContainEqual(
      expect.stringContaining(
        "line 1: checkVulnerableOwnerDamage 格式错误 — VULNERABLE span or damage fields",
      ),
    );
  });
});

describe("checkRootSampledSeconds", () => {
  const check = gates.checkRootSampledSeconds;
  const bad = [
    "6:16  [ROOT]   Mass Entanglement (from 5(BDruid)) rooted friendly 2(RDruid) (healer) for 2.2s — 1(DWarlock) (taking damage) out of range/LoS in 3 sampled seconds — position-based reach estimate",
  ];
  const drift = [
    "  6:16  [ROOT]   Mass Entanglement (from 5(BDruid)) rooted friendly 2(RDruid) (healer) for 2.2s — 1(DWarlock) (taking damage) out of range/LoS in 3 sampled seconds — position-based reach estimate",
  ];
  retains(check, bad, [bad.map((l) => l + "\r")]);
  it("accepts and decodes the consistent rendering", () =>
    valid(check, [ROOT_SAMPLED_SECONDS_LEGEND, ...bad]));
  it("detects the original violation", () => {
    expect(check(bad)).toContainEqual(
      expect.stringContaining("没有印 in N sampled seconds"),
    );
  });
  it("keeps the violation visible through format drift", () => {
    expect(check(drift)).toContainEqual(
      expect.stringContaining(
        "line 1: checkRootSampledSeconds 格式错误 — [ROOT] expected m:ss",
      ),
    );
  });
});

describe("checkDeathSetupGaps", () => {
  const check = gates.checkDeathSetupGaps;
  const bad = [
    "  - id=death-setup:P2:181:healer-locked type=death-setup t=176.3s units=P1/P2 facts={t=176.3, kind=healer-locked, deathT=180.8, victim=P2, healer=P1, cc=Sin and Punishment, duration=3.0, chain=Sin and Punishment 176.3-179.3; Silence 179.7-180.7, chainFrom=176.3, lockedS=4.1, lastRunS=4.5, freeBeforeDeathS=0, landedWhileLocked=false}",
  ];
  const drift = [
    "  - id=death-setup:P2:181:healer-locked type=death-setup t=176.3s units=P1/P2 facts={t=176.3, kind=healer-locked, deathT=180.8, victim=P2, healer=P1, cc=Sin and Punishment, duration=3.0, chain=Sin and Punishment 176.3-179.3; Silence 179.7-180.7, chainFrom=176.3, lockedS=4.1,  lastRunS=4.5, freeBeforeDeathS=0, landedWhileLocked=false}",
  ];
  retains(
    check,
    bad,
    ["- ", "• ", "> ", "\u200b", "other line "].map((p) => [p + bad[0]]),
  );
  it("accepts and decodes the consistent rendering", () =>
    valid(check, [bad[0].replace("lastRunS=4.5", "lastRunS=1.0")]));
  it("detects the original violation", () => {
    expect(check(bad)).toContainEqual(
      expect.stringContaining("lastRunS=4.5 is not inside"),
    );
  });
  it("keeps the violation visible through format drift", () => {
    expect(check(drift)).toContainEqual(
      expect.stringContaining(
        "line 1: checkDeathSetupGaps 格式错误 — death-setup invalid or duplicate fact",
      ),
    );
  });
});

describe("checkCcEndCauseNotLogged", () => {
  const check = gates.checkCcEndCauseNotLogged;
  const bad = [
    "1:20  [SILENCE]   3(RShaman) ← Silence (by 4(SPriest)) | <1s | ended early — cause not logged",
  ];
  const drift = [
    "1:20  [SILENCE]   3(RShaman) ← Silence (by 4(SPriest)) | <1s | Ended early — cause not logged",
  ];
  retains(check, bad, [bad.map((l) => l + "\r")]);
  it("accepts and decodes the consistent rendering", () =>
    valid(check, [bad[0].replace("[SILENCE]", "[CC ON TEAM]")]));
  it("detects the original violation", () => {
    expect(check(bad)).toContainEqual(
      expect.stringContaining("不在 [CC ON TEAM]"),
    );
  });
  it("keeps the violation visible through format drift", () => {
    expect(check(drift)).toContainEqual(
      expect.stringContaining(
        "line 1: checkCcEndCauseNotLogged 格式错误 — expected stamped control end note",
      ),
    );
  });
});

describe("checkHealingShortTail", () => {
  const check = gates.checkHealingShortTail;
  const bad = [
    "      [HEALING]    0–5s: 48.6k HPS | 5–5.003s: 0.0k HPS (round over) | Overheal: 3%",
  ];
  const drift = [
    "      [HEALING]    0-5s: 48.6k HPS | 5-5.003s: 0.0k HPS (round over) | Overheal: 3%",
  ];
  retains(
    check,
    bad,
    ["two words ", "3(HPriest) ", "[STATE] "].map((p) =>
      bad.map((l, i) => (i === 0 ? l.replace("[", p + "[") : l)),
    ),
  );
  it("accepts and decodes the consistent rendering", () =>
    valid(check, [bad[0].replace("5.003s", "6s")]));
  it("detects the original violation", () => {
    expect(check(bad)).toContainEqual(expect.stringContaining("不足 1 秒"));
  });
  it("keeps the violation visible through format drift", () => {
    expect(check(drift)).toContainEqual(
      expect.stringContaining(
        "line 1: checkHealingShortTail 格式错误 — HEALING bucket span / HPS",
      ),
    );
  });
});

describe("checkCcAvoidedMissType", () => {
  const check = gates.checkCcAvoidedMissType;
  const bad = [
    "2:23  [CC AVOIDED?]   2(HDHunter): Cyclone (by 5(BDruid)) logged IMMUNE. Possible explanations include Glimpse (own) and brief immunity at the start of Metamorphosis",
  ];
  const drift = [
    "2:23  [CC  AVOIDED?]   2(HDHunter): Cyclone (by 5(BDruid)) logged IMMUNE. Possible explanations include Glimpse (own) and brief immunity at the start of Metamorphosis",
  ];
  retains(check, bad, [bad.map((l) => l.replace("2:23", "2:24"))]);
  it("accepts and decodes the consistent rendering", () =>
    valid(check, [bad[0].split(". Possible")[0]]));
  it("detects the original violation", () => {
    expect(check(bad)).toContainEqual(expect.stringContaining("前半句既不是"));
  });
  it("keeps the violation visible through format drift", () => {
    expect(check(drift)).toContainEqual(
      expect.stringContaining(
        "line 1: checkCcAvoidedMissType 格式错误 — expected [CC AVOIDED?]",
      ),
    );
  });
});

describe("checkKarmaFedClause", () => {
  const check = gates.checkKarmaFedClause;
  const bad = [
    "4:24  [ENEMY DEF]   5(WMonk) (Windwalker Monk): Touch of Karma (absorb) (at 58% HP) | fed by (pressed 1 s or more after it went up): 2(ARogue) 122k · DoTs already ticking: 66k · absorbed 551k in all by 4:31 · sent back: 0",
  ];
  const drift = [
    "4:24  [ENEMY DEF]   5(WMonk) (Windwalker Monk): Touch of Karma (absorb) (at 58% HP) | Fed by (pressed 1 s or more after it went up): 2(ARogue) 122k · DoTs already ticking: 66k · absorbed 551k in all by 4:31 · sent back: 0",
  ];
  it.each([
    ["fed by", "f\u200bed by"],
    ["fed by", "fed from"],
    [/fed by.*/, "fed: nobody pressed into it 1 s or more after it went up"],
    [/fed by.*/, "pressed before that: 5k"],
    [/fed by.*/, "procs / auto-attacks / pets: 5k"],
    [/\[ENEMY DEF\].*?Touch of Karma/, "[TEAM] Touch  of Karma"],
    ["fed by", "fed-by"],
    ["[ENEMY DEF]", "[TEAM]"],
    [/fed by.*? · absorbed/, "absorbed"],
    [/fed by.*/, "sent back: 0"],
    [/fed by.*/, "DoTs already ticking: 1k"],
    [/fed by.*/, "absorbed 551k in all by 4:31"],
  ] as const)("does not ignore damaged evidence %s", (from, to) => {
    const r = observed(check, [bad[0].replace(from, to)]);
    expect(r.counts[0]).toMatchObject({
      recognized: 1,
      ignored: 0,
      rejected: 1,
    });
    expect(r.failures[0]).toContain("checkKarmaFedClause 格式错误");
  });
  retains(
    check,
    bad,
    ["two words ", "3(HPriest) ", "[STATE] "].map((p) =>
      bad.map((l, i) => (i === 0 ? l.replace("[", p + "[") : l)),
    ),
  );
  it("accepts and decodes the consistent rendering", () =>
    valid(check, [bad[0].replace("551k", "188k")]));
  it("detects the original violation", () => {
    expect(check(bad)).toContainEqual(
      expect.stringContaining("parts sum to 188k"),
    );
  });
  it("keeps the violation visible through format drift", () => {
    expect(check(drift)).toContainEqual(
      expect.stringContaining(
        "line 1: checkKarmaFedClause 格式错误 — ENEMY DEF fed by clause",
      ),
    );
  });
});

describe("checkHealerExposureLegendCarrier", () => {
  const check = gates.checkHealerExposureLegendCarrier;
  const bad = [
    "0:10  [HEALER EXPOSURE]   Critical burst — healer trinket ready — exposure: Full DR, trinket ready",
  ];
  const drift = [
    "  0:10  [HEALER EXPOSURE]   Critical burst — healer trinket ready — exposure: Full DR, trinket ready",
  ];
  retains(check, bad, [bad.map((l) => l + "\r")]);
  it("accepts and decodes the consistent rendering", () =>
    valid(check, [...HEALER_EXPOSURE_DANGER_LEGEND, ...bad]));
  it("detects the original violation", () => {
    expect(check(bad)).toContainEqual(
      expect.stringContaining("without its legend"),
    );
  });
  it("keeps the violation visible through format drift", () => {
    expect(check(drift)).toContainEqual(
      expect.stringContaining(
        "line 1: checkHealerExposureLegendCarrier 格式错误 — [HEALER EXPOSURE] expected m:ss",
      ),
    );
  });
});

describe("checkOffensiveWindowSpikeMarker", () => {
  const check = gates.checkOffensiveWindowSpikeMarker;
  const bad = [
    "1:15  [OFFENSIVE WINDOW]   1:15–1:35 | peak spike 1.03M on 3(EShaman) (Enhancement Shaman) over 1:37–1:47 | CDs: Avatar@1:15",
  ];
  const drift = [
    "1:15  [OFFENSIVE WINDOW]   1:15–1:35 | Peak spike 1.03M on 3(EShaman) (Enhancement Shaman) over 1:37–1:47 | CDs: Avatar@1:15",
  ];
  retains(
    check,
    bad,
    ["two words ", "3(HPriest) ", "[STATE] "]
      .map((p) => bad.map((l, i) => (i === 0 ? l.replace("[", p + "[") : l)))
      .concat([[bad[0] + " (no listed [DMG SPIKE] credited to it)"]]),
  );
  it("accepts and decodes the consistent rendering", () =>
    valid(check, [bad[0].replace("1:47 |", "1:47 (lands after window) |")]));
  it("detects the original violation", () => {
    expect(check(bad)).toContainEqual(expect.stringContaining("缺少标注"));
  });
  it("keeps the violation visible through format drift", () => {
    expect(check(drift)).toContainEqual(
      expect.stringContaining(
        "line 1: checkOffensiveWindowSpikeMarker 格式错误 — [OFFENSIVE WINDOW] 无法解析 window / peak spike 区间",
      ),
    );
  });
});

describe("checkBurstLedgerSpellSpans", () => {
  const check = gates.checkBurstLedgerSpellSpans;
  const bad = [
    "  Burst #7 — 2:35–2:42 | Metamorphosis (Demonic) 2:35–2:42 + Metamorphosis 2:44–2:42",
  ];
  const drift = [
    "  Burst #7 — 2:35-2:42 | Metamorphosis (Demonic) 2:35-2:42 + Metamorphosis 2:44-2:42",
  ];
  retains(check, bad, [bad.map((l) => l + "\r")]);
  it("accepts and decodes the consistent rendering", () =>
    valid(check, [bad[0].replace("2:44", "2:41")]));
  it("detects the original violation", () => {
    expect(check(bad)).toContainEqual(expect.stringContaining("结束早于开始"));
  });
  it("keeps the violation visible through format drift", () => {
    expect(check(drift)).toContainEqual(
      expect.stringContaining(
        "line 1: checkBurstLedgerSpellSpans 格式错误 — Burst # header span",
      ),
    );
  });
});

describe("checkSyncWindowRefConsistency", () => {
  const check = gates.checkSyncWindowRefConsistency;
  const bad = [
    "- id=msw:1 type=missed-sync-window t=85s facts={cellKey=Rated Solo Shuffle, refN=78071, refKillEntered=10, refKillUnentered=5, healer=3(HPriest)}",
  ];
  const drift = [
    "- id = msw:1 type = missed-sync-window t = 85s facts = {cellKey = Rated Solo Shuffle, refN = 78071, refKillEntered = 10, refKillUnentered = 5, healer = 3(HPriest)}",
  ];
  retains(
    check,
    bad,
    ["- ", "• ", "> ", "\u200b", "other line "].map((p) => [p + bad[0]]),
  );
  it("accepts and decodes the consistent rendering", () =>
    valid(check, [bad[0].replace("78071", "78070")]));
  it("detects the original violation", () => {
    expect(check(bad)).toContainEqual(expect.stringContaining("refN=78071"));
  });
  it("keeps the violation visible through format drift", () => {
    expect(check(drift)).toContainEqual(
      expect.stringContaining(
        "line 1: checkSyncWindowRefConsistency 格式错误 — missed-sync-window 行无 facts 或菜单字段格式错误",
      ),
    );
  });
});

describe("checkMenuTRenderGrid", () => {
  const check = gates.checkMenuTRenderGrid;
  const bad = [
    "  - id=kick-eaten:P1:10 type=kick-eaten t=10.0s units=Me/Rogue facts={t=10.0, interrupted=Heal, kick=Kick, source=Rogue, lockout=3.0}",
    "0:09  [KICK]   1(Rogue) interrupted 2(Priest)'s Heal (Kick)",
  ];
  const drift = [
    "  -  id=kick-eaten:P1:10 type=kick-eaten t=10.0s units=Me/Rogue facts={t=10.0, interrupted=Heal, kick=Kick, source=Rogue, lockout=3.0}",
    "0:09  [KICK]   1(Rogue) interrupted 2(Priest)'s Heal (Kick)",
  ];
  retains(
    check,
    bad,
    ["two words ", "3(HPriest) ", "[STATE] "].map((p) =>
      bad.map((l, i) => (i === 1 ? l.replace("[", p + "[") : l)),
    ),
  );
  it("accepts and decodes the consistent rendering", () =>
    valid(check, [bad[0], bad[1].replace("0:09", "0:10")]));
  it("detects the original violation", () => {
    expect(check(bad)).toContainEqual(
      expect.stringContaining("floors to 0:10"),
    );
  });
  it("keeps the violation visible through format drift", () => {
    expect(check(drift)).toContainEqual(
      expect.stringContaining(
        "line 1: checkMenuTRenderGrid 格式错误 — kick-eaten 行无 facts 或菜单字段格式错误",
      ),
    );
  });
});

describe("carrier accounting", () => {
  it("retains every malformed row with its index and rejects it by default", () => {
    const lines = [
      "A reference to [KICK] in prose",
      "0:01  [KICK]  ok",
      "  [kick] missing",
      "0 : 01 [KICK] split",
      "0:62 [KICK] seconds",
      "0:02 [EXTRA] [KICK] second",
      "0:03 [KICK]",
    ];
    const rows = scanCarriers(lines, "probe", tagged("kick", "timeline", read));
    expect(rows.recognized).toBe(7);
    expect(rows.parsed.map((x) => x.index)).toEqual([1]);
    expect(rows.rejected.map((x) => x.index)).toEqual([0, 2, 3, 4, 5, 6]);
    expect(rows.failures).toHaveLength(6);
    expect(rows.failures[0]).toContain("line 1: probe 格式错误");
  });
  it("requires the whole token and returns the value in the specified unit", () => {
    expect(readNumber("1,234.5k", "k")).toBe(1234.5);
    for (const n of [
      "1,2k",
      "-1k",
      "1M",
      "1234",
      "NaNk",
      "1.2.3k",
      "9007199254740992k",
    ])
      expect(readNumber(n, "k")).toBeUndefined();
  });
  it("checks grouped numeric facts against the parsed timeline", () => {
    expect(
      gates.checkMenuTRenderGrid([
        "- id=kick-eaten:1 type=kick-eaten t=1,234s facts={t=1,234}",
        "20:33  [KICK]  A interrupted B",
      ])[0],
    ).toContain("floors to 20:34");
  });
  it.each(["lastRunS=", "lockedS=oops", "lockedS=1, lockedS=2"])(
    "rejects malformed death fields %s",
    (field) => {
      expect(
        gates.checkDeathSetupGaps([
          `- id=death-setup:1 type=death-setup t=1s facts={${field}}`,
        ])[0],
      ).toContain("checkDeathSetupGaps 格式错误");
    },
  );
  it("does not drop a damaged component of a compound span", () => {
    expect(
      gates.checkBurstLedgerSpellSpans([
        "  Burst #1 — 0:01–0:30 | A 0:01–0:20 + B 0:20–0:99",
      ])[0],
    ).toContain("spell span");
  });
});

it("excludes registered whole legend lines only", () => {
  const lines = [...allTimelineLegendLines()];
  for (const reader of [
    tagged("kick", "timeline", read),
    tagged("root", "timeline", read),
    tagged("offensive", "timeline", read),
  ]) {
    const r = scanCarriers(lines, "legend", reader);
    expect(r.recognized).toBeGreaterThan(0);
    expect(r.ignored).toHaveLength(r.recognized);
  }
});
it.each(["［ROOT］", "[RO\u200bOT]", "[ROOT ×2]", "[ROOTS]", "[ROOT:]"])(
  "finds %s before strict parsing",
  (tag) => {
    expect(
      gates.checkRootSampledSeconds(["0:05  " + tag + " bad"])[0],
    ).toContain("格式错误");
  },
);
it("rejects unknown primary tags without treating outcomes as tags", () => {
  expect(
    unknownTimelineTags(["0:05 [NEW SPELL] x", "0:05 [YOU] x [IMMUNE]"]),
  ).toEqual(["line 1: unknown timeline tag"]);
});
it("uses the same kick grid for diagnostics and the gate", () => {
  const lines = [
    "- id=kick-eaten:1 type=kick-eaten t=1,234s facts={t=1,234}",
    "20:33  [KICK]  A interrupted B",
  ];
  expect(gates.scanMenuTRenderGrid(lines)[0]?.status).toBe("off-by-one");
  expect(gates.checkMenuTRenderGrid(lines)[0]).toContain("floors to 20:34");
});

it("excludes only the resource modifier even on a joined line", () => {
  const res = "      [RES] cc:3/Wind Shear-1s[kick]";
  expect(gates.checkMenuTRenderGrid([res])).toEqual([]);
  expect(gates.checkMenuTRenderGrid([res + " [KICK] x"])[0]).toContain(
    "expected m:ss",
  );
});

it("knows parameterized timeline and position labels", () => {
  expect(
    unknownTimelineTags([
      "0:00 [DAMPENING ALERT: 30%]",
      "  0:01 [Low burst] opened",
    ]),
  ).toEqual([]);
});
