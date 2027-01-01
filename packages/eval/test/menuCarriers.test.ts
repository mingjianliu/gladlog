import { buildFindingsPrompt, ensureAnalysisData } from "@gladlog/analysis";
import {
  kickEatenEvents,
  POST_KICK_CLAUSES,
  postKickFact,
  trimFoldedLocksAfter,
} from "@gladlog/analysis/src/analysis/candidateFindings";
import { missedSyncWindowEvents } from "@gladlog/analysis/src/analysis/candidates/cooldownTiming";
import { MENU_FACT_KEYS } from "@gladlog/analysis/src/context/promptCarrierGrammar";
import { KILL_ATTEMPTS_OWN_CONTROL_LEGEND } from "@gladlog/analysis/src/utils/killAttempts";
import { LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import * as gates from "../src/quality/promptQualityCheck";

// Canonical positive witnesses captured before migration, with the same
// defect under the audit mutation. Context lines keep their original order.
const cases = [
  {
    name: "checkKickWaitedOutConsistency",
    message: "首次施法",
    row: "  - id=kick-eaten:P1:363 type=kick-eaten t=362.8s units=Me/Sham facts={t=362.8, interrupted=Tranquility, kick=Wind Shear, source=Sham, lockout=2.0, postKick=waited out the lockout (first cast 1.3s later)}",
    context: [],
    drift:
      "  - id=kick-eaten:P1:363 type=kick-eaten t=362.8s units=Me/Sham facts={t=362.8, interrupted=Tranquility, kick=Wind Shear, source=Sham, lockout=2.0,  postKick=waited out the lockout (first cast 1.3s later)}",
  },
  {
    name: "checkKickEatenRefusedForAnotherReason",
    message: "clause",
    row: "  - id=kick-eaten:P1:169 type=kick-eaten t=169.3s units=Me/Sham facts={t=169.3, interrupted=Dream Breath, kick=Wind Shear, source=Sham, lockout=3.0, postKick=no successful cast for 5s after the kick; refused for another reason 1x — the lockout (Polymorph +0.4s), yourCancels=2}",
    context: [],
    drift:
      "  - id=kick-eaten:P1:169 type=kick-eaten t=169.3s units=Me/Sham facts={t=169.3, interrupted=Dream Breath, kick=Wind Shear, source=Sham, lockout=3.0,  postKick=no successful cast for 5s after the kick; refused for another reason 1x — the lockout (Polymorph +0.4s), yourCancels=2}",
  },
  {
    name: "checkKickEatenOwnCdInsideLockout",
    message: "after the lock ended",
    row: "  - id=kick-eaten:P1:169 type=kick-eaten t=169.3s units=Me/Sham facts={t=169.3, interrupted=Dream Breath, kick=Wind Shear, source=Sham, lockout=3.0, postKick=first cast 0.4s later; a spell the lock does not stop 1x not ready yet — its own cooldown or the GCD (Heart of the Wild +3.2s), yourCancels=2}",
    context: [],
    drift:
      "  - id=kick-eaten:P1:169 type=kick-eaten t=169.3s units=Me/Sham facts={t=169.3, interrupted=Dream Breath, kick=Wind Shear, source=Sham, lockout=3.0s, postKick=first cast 0.4s later; a spell the lock does not stop 1x not ready yet — its own cooldown or the GCD (Heart of the Wild +3.2s), yourCancels=2}",
  },
  {
    name: "checkKickEatenLowInsideLockout",
    message: "outside the lockout",
    row: "  - id=kick-eaten:P1:15 type=kick-eaten t=15.4s units=Me/Sham facts={t=15.4, lockout=3.0, theirLowUnit=X, theirLowPct=37, theirLowT=19}",
    context: [],
    drift:
      "  - id=kick-eaten:P1:15 type=kick-eaten t=15.4s units=Me/Sham facts={t=15.4,  lockout=3.0, theirLowUnit=X, theirLowPct=37, theirLowT=19}",
  },
  {
    name: "checkKickEatenRangeFacts",
    message: "not a range",
    row: "  - id=kick-eaten:P1:167 type=kick-eaten t=166.5s units=Me/Pal facts={t=166.5, interrupted=Polymorph, kick=Rebuke, source=Pal, lockout=3.0, yourReachYd=30, kickRangeYd=50000, outRangeable=no (the spell does not reach farther than the kick), sourceDistYd=11.0, postKick=no cast for 5s after the kick}",
    context: [],
    drift:
      "  - id=kick-eaten:P1:167 type=kick-eaten t=166.5s units=Me/Pal facts={t=166.5, interrupted=Polymorph, kick=Rebuke, source=Pal, lockout=3.0, yourReachYd=30,  kickRangeYd=50000, outRangeable=no (the spell does not reach farther than the kick), sourceDistYd=11.0, postKick=no cast for 5s after the kick}",
  },
  {
    name: "checkSyncWindowLockLength",
    message: "durationS=5",
    row: "  - id=missed-sync-window:Unit1:853:94 type=missed-sync-window t=94s units=Unit1 facts={t=94, windowEndT=99, healer=Unit1, cc=Hammer of Justice, dr=Full, durationS=5, readyCds=Zenith, refN=48745, refKillEntered=9, refKillUnentered=5, cellKey=Rated Solo Shuffle}",
    context: [
      "  Spec: Windwalker Monk  |  Bracket: Rated Solo Shuffle  |  Result: Loss  |  Duration: 3:07  |  Map: Nagrand Arena",
      '<unit id="1" name="Unit2" spec="Windwalker Monk" role="log owner"/>',
      '<unit id="6" name="Unit1" spec="Holy Paladin" role="enemy"/>',
      "1:34  [CC ON ENEMY]   6(HPaladin) ← Hammer of Justice (by 2(HPaladin)) (4s) [DR: Stun Full]",
      "3:05  [DEATH]  2(HPaladin) (Holy Paladin — friendly) | dampening: 40%",
      "3:07  [MATCH END]   damp: 40%",
    ],
    drift:
      "  - id=missed-sync-window:Unit1:853:94 type=missed-sync-window t=94s units=Unit1 facts={t=94, windowEndT=99,  healer=Unit1, cc=Hammer of Justice, dr=Full, durationS=5, readyCds=Zenith, refN=48745, refKillEntered=9, refKillUnentered=5, cellKey=Rated Solo Shuffle}",
  },
  {
    name: "checkSyncWindowReadyCdHolders",
    message: "没有它",
    row: "  - id=missed-sync-window:Unit4:31661:99 type=missed-sync-window t=99s units=Unit4 facts={t=99, windowEndT=102, healer=Unit4, cc=Dragon's Breath, dr=Full, durationS=3, readyCds=The Hunt (yours), enemyMinHpPct=99, refN=48745, refKillEntered=9, refKillUnentered=5, cellKey=Rated Solo Shuffle}",
    context: [
      '  <unit id="1" name="Unit3" spec="Restoration Shaman" role="log owner">',
      "    <cooldowns>Astral Shift [90s, lasts 12s], Spirit Link Totem [180s, lasts 6s], Ascendance [PASSIVE], Invoke Xuen, the White Tiger [120s], Hex [30s]</cooldowns>",
      "  </unit>",
    ],
    drift: [
      '  <unit  id="1" name="Unit3" spec="Restoration Shaman" role="log owner">',
      "    <cooldowns>Astral Shift [90s, lasts 12s], Spirit Link Totem [180s, lasts 6s], Ascendance [PASSIVE], Invoke Xuen, the White Tiger [120s], Hex [30s]</cooldowns>",
      "  </unit>",
    ],
  },
  {
    name: "checkSyncWindowOwnerPart",
    message: "没有录制者的份",
    row: "  - id=missed-sync-window:Unit2:179057:85 type=missed-sync-window t=85s units=Unit2 facts={t=85, windowEndT=88, healer=Unit2, cc=Chaos Nova, dr=Full, durationS=3, readyCds=The Hunt (Unit1's), enemyMinHpPct=85, refN=48745, refKillEntered=9, refKillUnentered=5, cellKey=Rated Solo Shuffle}",
    context: [
      "  Spec: Restoration Shaman (Healer)  |  Bracket: Rated Solo Shuffle  |  Result: Loss  |  Duration: 4:11  |  Map: Maldraxxus Coliseum",
    ],
    drift: [
      "  Spec: Restoration Shaman (Healer)  |  Bracket:  Rated Solo Shuffle  |  Result: Loss  |  Duration: 4:11  |  Map: Maldraxxus Coliseum",
    ],
  },
] as const;

for (const { name, message, row, context, drift } of cases) {
  describe(name, () => {
    const check = gates[name];
    it("retains the old positive including an inline prefix", () => {
      expect(check([row, ...context])[0]).toContain(message);
      expect(check(["• " + row, ...context])[0]).toContain(name + " 格式错误");
    });
    it("retains the audit mutation", () => {
      const failures = check(
        typeof drift === "string" ? [drift, ...context] : [row, ...drift],
      );
      expect(failures[0]).toMatch(new RegExp(name + " 格式错误|" + message));
    });
    it.each(["TYPE=", "type = ", "type＝", "type:", "type=\u200b"])(
      "rejects a damaged menu marker %s",
      (marker) => {
        expect(check([row.replace("type=", marker), ...context])[0]).toContain(
          name + " 格式错误",
        );
      },
    );
    it("parses the production menu and ignores a different event", () => {
      const kick = row.includes("type=kick-eaten");
      const type = kick ? "kick-eaten" : "missed-sync-window";
      const facts: Record<string, string> = kick
        ? {
            t: "10",
            lockout: "3.0",
            postKick: "waited out the lockout (first cast 3.2s later)",
            ourLowT: "11",
            ourLowPct: "30",
            ourLowUnit: "Unit1",
            kickRangeYd: "5",
          }
        : {
            t: "10",
            windowEndT: "13",
            durationS: "3",
            healer: "Unit2",
            cc: "Hex",
            readyCds: "Avatar (yours)",
            cellKey: "Rated Solo Shuffle",
          };
      const text = buildFindingsPrompt(
        [
          {
            id: type + ":U1:10",
            type,
            t: 10,
            unitNames: [kick ? "Unit1" : "Unit2"],
            facts,
          },
        ],
        "",
        "Arms Warrior",
      );
      const counts: number[] = [];
      expect(
        check(
          [
            ...text.split("\n"),
            "- id=x type=cd-waste t=whole-round facts={spell=Hex}",
          ],
          (c) => counts.push(c.parsed),
        ),
      ).toEqual([]);
      expect(counts).toEqual([1]);
    });
  });
}

it.each(cases)(
  "rejects duplicate and misspelled fields in $name",
  ({ name, row }) => {
    for (const changed of [
      row.replace("facts={", "facts={t=2, "),
      row.replace("facts={t=", "facts={T="),
      row.replace("facts={t=", "facts={t=oops"),
    ])
      expect(gates[name]([changed])[0]).toContain(name + " 格式错误");
  },
);

it.each(cases.slice(0, 3))(
  "rejects a missing postKick in $name",
  ({ name, row }) => {
    expect(gates[name]([row.replace("postKick=", "other=")])[0]).toContain(
      name + " 格式错误",
    );
  },
);
it("preserves partially damaged phrase evidence", () => {
  for (const [i, word] of [
    [0, "waited"],
    [1, "refused"],
    [2, "a spell"],
  ] as const) {
    const { row, name } = cases[i];
    expect(
      gates[name]([row.replace(word, word.toUpperCase())]).length,
    ).toBeGreaterThan(0);
  }
});

// Change the evidence, leaving the type/id intact. Each old violation
// must survive as either the original alarm or an explicit format error.
const mutations = [
  [
    "waited out the lockout",
    [
      "waited out lockout",
      "you waited out the lockout",
      "wait­ed out the lockout",
      "held through the lockout",
    ],
  ],
  [
    "refused for another reason",
    [
      "refused for other reason",
      "refused: another reason",
      "ref­used for another reason",
      "refused for a different reason",
    ],
  ],
  [
    "a spell the lock does not stop",
    [
      "outside locked school",
      "outside the locked school:",
      "outside the lock­ed school",
      "outside the locked schools",
    ],
  ],
  [
    "theirLowPct=37, theirLowT=19",
    [
      "theirLowPercent=37, theirLowAt=19",
      "theirLow=37%@19s",
      "theirLowPct=37 theirLowT=19",
      "enemyLowPct=37, enemyLowT=19",
    ],
  ],
  [
    "kickRangeYd=50000",
    ["kickRange=50000", "kickRangeYds=50000", "kickRangeYd=", "kickRangeYd=-1"],
  ],
  ["(4s)", ["(4 s)", "(4.0s)", "(4 sec)", "(4​s)"]],
  ["<cooldowns>", ["<cooldowns >", "<Cooldowns>", "<cds>", "\n<cooldowns>"]],
  [
    "Bracket: Rated Solo Shuffle",
    [
      "Bracket: rated solo shuffle",
      "Bracket: Rated Solo  Shuffle",
      "Bracket: Rated Solo​ Shuffle",
      "Bracket: Solo Shuffle",
    ],
  ],
] as const;
mutations.forEach(([token, changes], index) => {
  const { name, row, context, message } = cases[index]!;
  for (const change of changes)
    it(name + " retains " + change, () => {
      const before = [row, ...context].join("\n");
      const after = before.replace(token, change);
      expect(after).not.toBe(before);
      expect(gates[name](after.split("\n"))[0]).toMatch(
        new RegExp(name + " 格式错误|" + message),
      );
    });
});

beforeAll(async () => {
  await ensureAnalysisData();
});
const owner = { id: "1", name: "Unit1" };
function kickCandidate(press?: number, rare = false) {
  const k = {
    atSeconds: 50,
    lockoutDurationSeconds: 3,
    kickSpellName: "Counter Shot",
    interruptedSpellName: "Cyclone",
    interruptedSpellId: "33786",
    sourceName: "Unit3",
    sourceLabel: "Unit3",
    postKick: "acted" as const,
    firstActionDelayS: 3.2,
    switchSpellName: null,
    switchDelayS: null,
    switchWasHardCast: null,
    nearestKickerDistYd: 47,
    kickersInRange: 0,
    kickDepthPct: rare ? 50 : null,

    ...(rare
      ? {
          ownerImmobileBy: "Roots",
          ownerImmobileEndedIntoCastS: 0.3,
          kickLandedFromYd: 42,
          sourceKickReadyInS: 0.2,
          nearestKickerName: "Unit4",
          maxKickRangeYd: 40,
          ccInWindowS: 1,
          castStartS: 49.5,
          kickSilenceS: 1,
          kickImmunityEnded: { auraName: "Aura", intoCastS: 0.2 },
        }
      : {}),
    sourceDistYd: rare ? 10 : 47,
    castWindowS: 0.5,
  };
  const events = kickEatenEvents(
    rare
      ? [
          k,
          { ...k, atSeconds: 80, channelS: 1.5, channelPressTarget: "kicker" },
        ]
      : [k],
    owner,
    undefined,
    () => ({ yourReachYd: 46, yourCastRangeYd: 46, kickRangeYd: 40 }),
    (kick) =>
      rare
        ? kick.atSeconds === 80
          ? {
              ours: { burstAgainst: [] },
              theirs: { burstAgainst: [] },
              burstReady: ["Avatar"],
            }
          : {
              ours: {
                low: { unit: owner.name, pct: 30, atSec: 51 },
                death: { unit: owner.name, atSec: 52 },
                burstAgainst: ["Combustion"],
                burstFromS: { Combustion: 49.8 },
              },
              theirs: {
                low: { unit: "Unit3", pct: 35, atSec: 52 },
                death: { unit: "Unit3", atSec: 53 },
                burstAgainst: ["Avatar"],
              },
              burstReady: [],
            }
        : {
            ours: {
              low: { unit: owner.name, pct: 30, atSec: 51 },
              burstAgainst: [],
            },
            theirs: { burstAgainst: [] },
            burstReady: [],
          },
    rare
      ? {
          hardcasts: 2,
          cancels: [
            {
              spellId: "33786",
              spellName: "Cyclone",
              startS: 49,
              cancelS: 49.4,
              progressPct: 40,
            },
          ],
          baitedKicks: [
            {
              atSeconds: 20,
              kickerId: "3",
              kickerName: "Unit3",
              kickSpellName: "Counter Shot",
              baitSpellName: "Cyclone",
            },
          ],
        }
      : undefined,
  );
  if (rare) assertWrittenKeys("kick", events);
  const event = events.find((e) => e.t === 50);
  if (press)
    event!.facts.postKick = postKickFact(k, [
      {
        tSeconds: 50.4,
        unitGuid: owner.id,
        spellId: press,
        spellName: press === 155625 ? "Moonfire" : "Cyclone",
        reason: "尚未恢复",
      },
    ]);
  return event!;
}
function syncCandidate(
  fixedTeam = false,
  windows: Parameters<typeof missedSyncWindowEvents>[0] = [
    {
      fromSeconds: 85,
      toSeconds: 88,
      spellName: "Chaos Nova",
      spellId: "179057",
      healerName: "Unit2",
    },
  ],
) {
  return missedSyncWindowEvents(
    windows,
    [
      {
        spellId: "107574",
        spellName: "Avatar",
        casts: [],
        cooldownSeconds: 60,
        neverUsed: true,
        owner,
      },
    ],
    {
      ownerId: owner.id,
      ownerName: owner.name,
      enemyMinHpPctAt: () => 50,
      enemyDeathS: [],
      ref: {
        cellKey: fixedTeam ? "3v3" : "Rated Solo Shuffle",
        nEntered: 174,
        killEnteredPct: 18,
        nUnentered: 174,
        killUnenteredPct: 8,
      },
    },
  )[0]!;
}
const loadout = [
  '<unit id="1" name="Unit1" spec="Arms Warrior" role="log owner">',
  "<cooldowns>Avatar [90s]</cooldowns>",
  "</unit>",
  '<unit id="6" name="Unit2" spec="Holy Paladin" role="enemy">',
  "</unit>",
  "1:25  [CC ON ENEMY]   6(HPaladin) ← Chaos Nova (by 2(HPaladin)) (3s) [DR: Stun Full]",
];
for (const { name } of cases) {
  it(name + " checks an object from the production candidate", () => {
    const candidate = name.startsWith("checkSync")
      ? syncCandidate(name === "checkSyncWindowReadyCdHolders")
      : kickCandidate(
          name === cases[1].name
            ? 33786
            : name === cases[2].name
              ? 155625
              : undefined,
        );
    expect(candidate).toBeDefined();
    const lines = buildFindingsPrompt([candidate], "", "Arms Warrior").split(
      "\n",
    );
    const counts: number[] = [];
    expect(
      gates[name]([...lines, ...loadout], (c) => counts.push(c.checked ?? 0)),
    ).toEqual([]);
    expect(counts).toEqual([1]);
  });
}
it.each(["Pressed 3x", "press​ed 3x", "pressed 3×", "pressed 3 x"])(
  "rejects unparsed press count %s",
  (head) => {
    const row = cases[1].row.replace(
      /postKick=.*?, yourCancels/,
      `postKick=${head} but rejected (Hex +0.4s) inside the lockout; first successful cast 3.0s later, yourCancels`,
    );
    expect(gates.checkKickEatenRefusedForAnotherReason([row])[0]).toContain(
      "格式错误",
    );
  },
);
it("rejects a second facts block", () => {
  const row = cases[0].row.replace(
    "postKick=",
    "postKick=no cast for 5s after the kick} facts={postKick=",
  );
  expect(gates.checkKickWaitedOutConsistency([row])[0]).toContain("格式错误");
});

it("rejects a second owner suffix and a contradictory bracket", () => {
  const { name, row, context } = cases[7];
  for (const changed of [
    row.replace("(Unit1's)", "(Unit1's) (yours)"),
    row.replace("Rated Solo Shuffle", "3v3"),
  ]) {
    expect(gates[name]([changed, ...context])[0]).toContain("格式错误");
  }
});

it("does not count a parsed row with no target evidence", () => {
  for (const { name } of cases) {
    const candidate = name.startsWith("checkSync")
      ? syncCandidate(true)
      : kickCandidate();
    const lines = buildFindingsPrompt([candidate], "", "Arms Warrior").split(
      "\n",
    );
    const bare = lines.map((l) =>
      l
        .replace(
          /postKick=waited out the lockout \(first cast 3.2s later\)/,
          "postKick=first successful cast 3.2s later",
        )
        .replace(/, ourLowUnit=Unit1, ourLowPct=30, ourLowT=51/, "")
        .replace("outRangeable=yes (", "outRangeable=withhold ("),
    );
    const counters: number[][] = [];
    expect(
      gates[name](bare, (c) => counters.push([c.parsed, c.checked ?? -1])),
      name,
    ).toEqual([]);
    expect(counters, name).toEqual([[1, 0]]);
  }
});

it("excludes only the complete control legend, retaining bad evidence beside it", () => {
  const { name, row, context } = cases[5];
  const ok = row.replace("durationS=5", "durationS=4");
  const lines = [ok, KILL_ATTEMPTS_OWN_CONTROL_LEGEND, ...context];
  expect(gates[name](lines)).toEqual([]);
  expect(
    gates[name]([...lines, context[3].replace(" ← ", " <- ")])[0],
  ).toContain(name + " 格式错误");
});
it("does not lose waited-out evidence behind a second head", () => {
  const { name, row } = cases[0];
  expect(
    gates[name]([
      row.replace("postKick=", "postKick=no cast for 5s after the kick; "),
    ])[0],
  ).toContain("格式错误");
});

function renderedKick() {
  return buildFindingsPrompt([kickCandidate()], "", "Arms Warrior")
    .split("\n")
    .find((l) => l.includes(" type=kick-eaten "))!;
}

it("checks both sides of the waited-out boundary on real producer output", () => {
  const row = renderedKick();
  const check = gates.checkKickWaitedOutConsistency;
  expect(check([row])).toEqual([]);
  expect(check([row.replace("3.2s later", "2.9s later")])[0]).toContain(
    "首次施法",
  );
  expect(
    check([
      row.replace(
        "3.2s later)",
        "3.2s later); outside the locked school 1x not ready yet — its own cooldown or the GCD (Hex +0.4s)",
      ),
    ])[0],
  ).toContain("another postKick clause");
});

it("rejects impossible reach and distance on a produced yes verdict", () => {
  const row = renderedKick();
  const check = gates.checkKickEatenRangeFacts;
  expect(check([row])).toEqual([]);
  for (const [a, b] of [
    ["sourceDistYd=47.0", "sourceDistYd=41.5"],
    ["yourReachYd=46", "yourReachYd=10"],
    ["kickRangeYd=40", "kickRangeYd=46"],
  ]) {
    expect(row).toContain(a);
    expect(check([row.replace(a, b)])[0]).toContain("outRangeable=yes");
  }
});

it("checks per-spell multiplicity independently of the total", () => {
  const row = cases[1].row.replace(
    /postKick=.*?, yourCancels/,
    "postKick=pressed 2x but rejected (Hex×2 +0.4/+0.9s) inside the lockout; first successful cast 3.2s later, yourCancels",
  );
  const check = gates.checkKickEatenRefusedForAnotherReason;
  expect(check([row])).toEqual([]);
  expect(check([row.replace("Hex×2", "Hex×3")])[0]).toContain("invalid");
});
it.each([
  "its own cooldown 1x — still not ready after the lock (Fade +0.9s)",
  "pressed 1x but rejected (Hex +0.9s) inside the lockout",
])("bounds explicit in-lock offsets in %s", (clause) => {
  const row = cases[2].row.replace(
    /postKick=.*?, yourCancels/,
    `postKick=first successful cast 3.2s later; ${clause}, yourCancels`,
  );
  const check = gates.checkKickEatenOwnCdInsideLockout;
  expect(check([row])).toEqual([]);
  expect(check([row.replace("+0.9s", "+3.4s")])[0]).toContain(
    "after the lock ended",
  );
});
it("checks the side of a low and both printed clocks", () => {
  const row = renderedKick();
  const check = gates.checkKickEatenLowInsideLockout;
  expect(check([row, ...loadout])).toEqual([]);
  expect(
    check([row.replace("ourLowUnit=Unit1", "ourLowUnit=Unit2"), ...loadout])[0],
  ).toContain("wrong team");
  expect(check([row.replace(/ t=\S+s /, " t=51.0s ")])[0]).toContain("differs");
});
it("checks healer identity and interval order, accounting for unpaired controls", () => {
  const { name, row, context } = cases[5];
  const ok = row.replace("durationS=5", "durationS=4");
  expect(
    gates[name]([ok.replace("healer=Unit1", "healer=Unit2"), ...context])[0],
  ).toContain("healer disagree");
  expect(
    gates[name]([ok.replace("windowEndT=99", "windowEndT=93"), ...context])[0],
  ).toContain("before t");
  const counts: unknown[] = [];
  expect(
    gates[name]([ok, ...context.map((l) => l.replace("1:34", "1:35"))], (c) =>
      counts.push(c.unjudged),
    ),
  ).toEqual([]);
  expect(counts).toEqual([{ "no same-second control": 1 }]);
});
it("checks passive teammate abilities and the subject of a later setup", () => {
  const row = cases[7].row.replace(
    "refN=",
    "alsoHeldAt=110, alsoHeldSetupBy=110: you, refN=",
  );
  const units = [
    ...loadout,
    '<unit id="2" name="Unit4" spec="Havoc Demon Hunter" role="teammate">',
    "<cooldowns>The Hunt [90s]</cooldowns>",
    "</unit>",
  ];
  const held = row.replace("Unit1's", "Unit4's");
  expect(gates.checkSyncWindowOwnerPart([held])).toEqual([]);
  expect(
    gates.checkSyncWindowOwnerPart([held.replace("110: you", "110: Unit4")])[0],
  ).toContain("alsoHeldSetupBy");
  expect(gates.checkSyncWindowReadyCdHolders([held, ...units])).toEqual([]);
  expect(
    gates.checkSyncWindowReadyCdHolders([
      held,
      ...units.map((l) => l.replace("The Hunt [90s]", "The Hunt [PASSIVE]")),
    ])[0],
  ).toContain("PASSIVE");
});
it("does not exclude a damaged legend or a fact carrying its text", () => {
  const { name, row, context } = cases[5];
  for (const line of [
    KILL_ATTEMPTS_OWN_CONTROL_LEGEND + " ",
    KILL_ATTEMPTS_OWN_CONTROL_LEGEND.replace("target", "victim"),
    context[3].replace("(4s)", "(4 s)") +
      " " +
      KILL_ATTEMPTS_OWN_CONTROL_LEGEND,
  ]) {
    expect(gates[name]([row, line])[0]).toContain("格式错误");
  }
});

it("checks the final facts object after rare spreads and folded-lock trimming", () => {
  const kick = kickCandidate(undefined, true);
  expect(kick.facts).toMatchObject({
    kickSilence: "1s",
    kickImmunityEnded: "Aura 0.2s into the cast",
    outRangeable: expect.stringMatching(/^withhold/),
  });
  const sync = syncCandidate();
  sync.facts.alsoHeldAt = "91、100";
  const trimmed = trimFoldedLocksAfter(sync, (t) => t > 95);
  expect(trimmed.facts.alsoHeldAt).toBe("91");
  for (const row of [kick, trimmed]) {
    expect(buildFindingsPrompt([row], "", "")).toContain("facts={");
    Object.assign(row.facts, { unregistered: "x" });
    expect(() => buildFindingsPrompt([row], "", "")).toThrow(
      /unknown menu fact/,
    );
  }
});

it("reads every post-kick clause from the production formatter", () => {
  const k = {
    atSeconds: 50,
    lockoutDurationSeconds: 3,
    postKick: "acted" as const,
    firstActionDelayS: 3.2,
    switchSpellName: null,
    switchDelayS: null,
    switchWasHardCast: null,
  };
  const p = (spellId: number, tSeconds = 50.5, reason = "尚未恢复") => ({
    spellId,
    tSeconds,
    unitGuid: owner.id,
    spellName: "Spell",
    reason,
  });
  const other = (atSeconds: number) => [
    {
      atSeconds,
      lockoutDurationSeconds: 3,
      interruptedSpellId: "133",
      kickSpellName: "Kick",
    },
  ];
  const nature = { ...k, interruptedSpellId: "33786" };
  const examples = [
    postKickFact(k, []),
    postKickFact({ ...k, postKick: "idle" }, [p(33786), p(33786, 53.4)]),
    postKickFact(
      { ...k, postKick: "switched", switchDelayS: 1, switchSpellName: "Other" },
      [],
    ),
    postKickFact(k, [p(33786, 50.5, "距离太远。")]),
    postKickFact(k, [p(586), p(586, 53.6)], []),
    postKickFact(nature, [p(133)]),
    postKickFact(nature, [p(319454)]),
    postKickFact(nature, [p(133)], [], other(49)),
    postKickFact(nature, [p(133)], [], other(50.2)),
    postKickFact(nature, [p(133, 50.5, "被打断")], [], other(50.5)),
  ];
  const clauses = examples.flatMap((s) => s.split(/; (?!not a hard cast\))/));
  for (const pattern of POST_KICK_CLAUSES)
    expect(
      clauses.some((c) => pattern.test(c)),
      String(pattern) + JSON.stringify(examples),
    ).toBe(true);
  for (const postKick of examples) {
    const row = kickCandidate();
    row.facts.postKick = postKick;
    const lines = buildFindingsPrompt([row], "", "").split("\n");
    expect(
      gates.checkKickEatenRefusedForAnotherReason(lines),
      postKick,
    ).toEqual([]);
  }
});

it("checks low identity, landing precision, reach and reason offsets", () => {
  const row = renderedKick();
  expect(
    gates.checkKickEatenLowInsideLockout([
      row.replace("ourLowUnit=Unit1", "ourLowUnit=Absent"),
      ...loadout,
    ])[0],
  ).toContain("missing from roster");
  const range = gates.checkKickEatenRangeFacts;
  const landed = row.replace("postKick=", "kickLandedFromYd=42.0, postKick=");
  expect(range([landed])).toEqual([]);
  expect(range([landed.replace("42.0", "42")])[0]).toContain("one decimal");
  expect(range([row.replace(/yourReachYd=\d+, /, "")])[0]).toContain(
    "without yourReachYd",
  );
  const cause = row.replace(
    /postKick=[^,}]+/,
    "postKick=first cast 0.5s later; refused for another reason 1x — out of range (Hex +3.9s)",
  );
  expect(gates.checkKickEatenRefusedForAnotherReason([cause])[0]).toContain(
    "after the lock ended",
  );
  expect(
    gates.checkKickEatenRefusedForAnotherReason([
      cause.replace(
        "first cast 0.5s later",
        "no successful cast for 5s after the kick",
      ),
    ]),
  ).toEqual([]);
});

const single = cases[5].row
  .replace("durationS=5", "durationS=4")
  .replace("readyCds=Zenith", "readyCds=Zenith (yours)");
const chain = single
  .replace("Justice,", "Justice→Hex, setupBy=you (Hex),")
  .replace("windowEndT=99", "windowEndT=102")
  .replace("durationS=4", "durationS=8");
const ctx = cases[5].context;
const first = ctx[3];
const second =
  "1:38  [CC ON ENEMY]   6(HPaladin) ← Hex (by 1(WMonk)) (4s) [DR: Incapacitate Full]";
it("checks every link and both directions of owner credit", () => {
  const check = gates.checkSyncWindowOwnerPart;
  expect(check([single, ...ctx])).toEqual([]);
  expect(
    check([single.replace("dr=", "setupBy=you, dr="), ...ctx])[0],
  ).toContain("caster");
  expect(check([single.replace("dr=", "setupBy=you (Hex), dr=")])[0]).toContain(
    "not part",
  );
  expect(
    check([single, ...ctx.map((l) => l.replace("by 2(", "by 1("))])[0],
  ).toContain("caster");
  expect(check([chain, ...ctx, second])).toEqual([]);
  expect(
    check([chain.replace("you (Hex)", "you (Fear)"), ...ctx, second]),
  ).toContainEqual(expect.stringContaining("not part"));
  expect(check([chain, ...ctx, second.replace("by 1(", "by 2(")])[0]).toContain(
    "caster",
  );
  const length = gates.checkSyncWindowLockLength;
  expect(length([chain, ...ctx, second])).toEqual([]);
  for (const index of [3, ctx.length]) {
    const evidence = [...ctx, second].map((line, i) =>
      i === index ? line.replace("(4s)", "(40s)") : line,
    );
    expect(length([chain, ...evidence])[0]).toContain("extends beyond");
  }
  expect(length([chain, ...ctx, second.replace("(4s)", "(1s)")])[0]).toContain(
    "ends before",
  );
});
it.each([single, chain])(
  "rejects a renamed opener with same-second evidence",
  (row) => {
    const check = gates.checkSyncWindowLockLength;
    const changed = row.replace("Hammer of Justice", "Fear");
    expect(check([changed, ...ctx])[0]).toContain("different spell");
    expect(
      check([changed.replace(/durationS=\d+/, "durationS=80"), ...ctx])[0],
    ).toContain("disagrees with durationS");
  },
);
it.each([
  ["no same-second control", single, ctx.map((l) => l.replace("1:34", "1:35"))],

  ["ambiguous control", single, [...ctx, first]],
  ["missing healer roster", single, []],
  ["incomplete control chain", chain, ctx],
] as const)(
  "checks the endpoints before abstaining for %s",
  (reason, row, context) => {
    const check = gates.checkSyncWindowLockLength;
    const counts: unknown[] = [];
    expect(check([row, ...context], (c) => counts.push(c.unjudged))).toEqual(
      [],
    );
    expect(counts).toEqual([{ [reason]: 1 }]);
    expect(
      check([row.replace(/durationS=\d+/, "durationS=80"), ...context])[0],
    ).toContain("disagrees with durationS");
  },
);

it("bounds readyFrom and rejects repeated ready entries", () => {
  const check = gates.checkSyncWindowReadyCdHolders;
  const row = single.replace("refN=", "readyFrom=Zenith +1.0s, refN=");
  expect(check([row])).toEqual([]);
  for (const value of ["+9.0s", "-3.0s"])
    expect(check([row.replace("+1.0s", value)])[0]).toContain("readyFrom");
  expect(
    check([row.replace("(yours)", "(yours)、Zenith (yours)")])[0],
  ).toContain("duplicate ready cooldown");
});

it("keeps a later same-second Polymorph out of the completed chain", () => {
  const windows = [
    [94, 96.3],
    [96.3, 100.1],
    [100.9, 104.9],
  ] as const;
  const event = syncCandidate(
    true,
    windows.map(([fromSeconds, toSeconds]) => ({
      fromSeconds,
      toSeconds,
      spellName: "Polymorph",
      spellId: "118",
      healerName: "Unit2",
      casterName: "Unit3",
    })),
  );
  expect(event.facts).toMatchObject({
    cc: "Polymorph ×2",
    windowEndT: "100",
    durationS: "6",
  });
  const lines = [
    ...buildFindingsPrompt([event], "", "").split("\n"),
    ...loadout.slice(0, -1),
    ...["1:34", "1:36", "1:40"].map(
      (time, i) =>
        `${time}  [CC ON ENEMY]   6(HPaladin) ← Polymorph (by 2(FMage)) (${i ? 4 : 2}s) [DR: Incapacitate Full]`,
    ),
  ];
  const check = gates.checkSyncWindowLockLength;
  const counts: number[] = [];
  expect(check(lines, (c) => counts.push(c.checked ?? 0))).toEqual([]);
  expect(counts).toEqual([1]);
  expect(check(lines.map((l) => l.replace("(2s)", "(40s)")))[0]).toContain(
    "extends beyond",
  );
});

function assertWrittenKeys(
  kind: keyof typeof MENU_FACT_KEYS,
  rows: Parameters<typeof buildFindingsPrompt>[0],
) {
  const keys = new Set<string>();
  for (const row of rows) {
    const prompt = buildFindingsPrompt([row], "", "");
    for (const key of Object.keys(row.facts)) {
      expect(prompt).toContain(key + "=");
      keys.add(key);
    }
  }
  expect(keys).toEqual(MENU_FACT_KEYS[kind]);
}

it("exercises every sync menu key through final serialization", () => {
  const window = (fromSeconds: number, toSeconds: number) => ({
    fromSeconds,
    toSeconds,
    spellId: "118",
    spellName: "Polymorph",
    healerName: "Unit2",
    casterName: owner.name,
  });
  const cd = {
    owner,
    spellId: "107574",
    spellName: "Avatar",
    cooldownSeconds: 60,
    neverUsed: true,
    casts: [],
    refusedAt: new Map([[81000, { marker: "(refused)", officialEndS: 88 }]]),
  };
  const probes = {
    ownerId: owner.id,
    ownerName: owner.name,
    enemyMinHpPctAt: () => 40,
    enemyMinHpUnitAt: () => "Unit2",
    enemyDeathS: [],
    ownerRefusedAt: () => [
      { spellName: "Avatar", tS: 86, why: "not ready yet" },
    ],
    ref: {
      cellKey: "3v3",
      nEntered: 174,
      killEnteredPct: 18,
      nUnentered: 174,
      killUnenteredPct: 8,
    },
  };
  const aura = (event: LogEvent, timestamp: number) => ({
    spellId: "115078",
    srcUnitId: "2",
    destUnitId: owner.id,
    timestamp,
    logLine: { event, timestamp, parameters: [] },
  });
  const limited = {
    ...cd,
    ownerEnemyIds: new Set(["2"]),
    matchStartMs: 0,
    owner: {
      ...owner,
      actionIn: [],
      spellCastEvents: [],
      auraEvents: [
        aura(LogEvent.SPELL_AURA_APPLIED, 85100),
        aura(LogEvent.SPELL_AURA_REMOVED, 85600),
      ],
    },
  };
  const windows = [window(85, 89), window(89.6, 92)];
  const timed = {
    ...cd,
    neverUsed: false,
    casts: [{ timeSeconds: 25.3 }, { timeSeconds: 90 }],
  } as Parameters<typeof missedSyncWindowEvents>[1][number];
  assertWrittenKeys("sync", [
    ...missedSyncWindowEvents(windows, [limited], probes),
    ...missedSyncWindowEvents(windows, [timed], probes),
    ...missedSyncWindowEvents(windows, [cd], { ...probes, roundEndS: 88 }),
  ]);
});

it("checks the complete positive reason and the same kick's source, including pets", () => {
  const row = renderedKick();
  const check = gates.checkKickEatenRangeFacts;
  const roster = [
    ...loadout,
    '<unit id="3" name="Unit3" spec="Marksmanship Hunter" role="enemy">',
    "</unit>",
  ];
  const kick =
    "0:50  [KICK]   3(MHunter) interrupted 1(AWarrior)'s Cyclone (Counter Shot; back 1:14)";
  expect(check([...roster, kick, row])).toEqual([]);
  expect(
    check([
      ...roster,
      kick.replace("3(MHunter)", "3(MHunter)'s pet"),
      row.replaceAll("Unit3", "Unit3's pet"),
    ]),
  ).toEqual([]);
  for (const bad of [
    row.replace("source=Unit3", "source=Unit2"),
    row.replace("Counter Shot", "Wind Shear"),
    row.replace("Cyclone", "Hex"),
  ])
    expect(check([...roster, kick, bad])[0]).toContain("differs from [KICK]");
  expect(
    check([row.replace(/yes \([^)]+\)/, "yes (Charge ready)")])[0],
  ).toContain("reason differs");
});
