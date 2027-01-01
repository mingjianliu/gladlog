import { SHIELD_ON_ENEMY_LEGEND } from "@gladlog/analysis/src/context/timelineSections/shieldOnEnemy";
import { ensureAnalysisData } from "@gladlog/analysis/src/data/ensure";
import { beforeAll, describe, expect, it } from "vitest";

import { checkShieldOnEnemyLines } from "../src/quality/promptQualityCheck";

beforeAll(async () => {
  await ensureAnalysisData();
});

// the lines of four logged rounds (user ruling 2026-12-31), then the forms a
// group shield with a target and Temporal Anomaly take
const REAL = [
  "2:39  [SHIELD ON ENEMY]   5(AWarrior) ← Power Word: Shield (by 1(SPriest)) | pressed while 1(SPriest)'s Mind Control was on them | absorbed 50k of your team's damage, used up after 0.9s",
  "1:07  [SHIELD ON ENEMY]   4(HPriest) ← Void Shield (by 1(DPriest)) | group shield, no target chosen: it also landed on 2 teammates; 1(DPriest)'s Mind Control was on them when the shield was pressed | absorbed 128k of your team's damage, lasted 20s",
  "1:01  [SHIELD ON ENEMY]   5(DDHunter) ← Void Shield (Unfolding Vision) (by 1(DPriest)) | no press of its own: it came when an earlier Void Shield of 1(DPriest) ended; 1(DPriest)'s Mind Control was on them | absorbed 195k of your team's damage, lasted 20s",
  "2:25  [SHIELD ON ENEMY]   5(DPriest) ← Void Shield (Unfolding Vision) (by 2(DPriest)) | no press of its own in the log; 2(DPriest)'s Mind Control was on them | absorbed none of your team's damage, no end in the log",
];
const FORMS = [
  "0:12  [SHIELD ON ENEMY]   4(HPriest) ← Temporal Barrier (by 2(PEvoker)) | group shield, pressed on 1(DPriest): it also landed on its caster and 1 teammate; 1(DPriest)'s Mind Control was on them when the shield was pressed | absorbed under 1k of your team's damage, dispelled after 3.0s",
  "0:12  [SHIELD ON ENEMY]   4(HPriest) ← Temporal Barrier (by 2(PEvoker)) | group shield, pressed on them; 1(DPriest)'s Mind Control was on them when the shield was pressed | absorbed 9k of your team's damage, lasted 3.0s",
  "0:12  [SHIELD ON ENEMY]   4(HPriest) ← Temporal Barrier (by 2(PEvoker)) | group shield, pressed on another unit: it also landed on its caster; 1(DPriest)'s Mind Control was on them when it landed | absorbed 9k of your team's damage, lasted 3.0s",
  "0:12  [SHIELD ON ENEMY]   4(HPriest) ← Temporal Anomaly (by 2(PEvoker)) | no target chosen; 1(DPriest)'s Mind Control was on them when the shield was pressed | absorbed 9k of your team's damage, lasted 3.0s",
];
/** The wording the user's ruling approved, written out: a word added to the
 * shared constant must fail here (codex t4r3 P1-1). */
const APPROVED = [
  "  [SHIELD ON ENEMY] = an absorb shield of your team went onto an enemy your team held in Mind Control (a mind-controlled",
  "    enemy takes your team's helpful spells). `group shield` = one press can shield several units near its caster or its",
  "    target; `no target chosen` = the press named nobody. `absorbed Nk of your team's damage` = what the shield ate of your",
  "    team's hits on that enemy. It is what the log shows, not who the player meant to shield.",
];
const LEGEND = [...SHIELD_ON_ENEMY_LEGEND];
const END = ["", "[PERSPECTIVE: Log Owner - Discipline Priest]"];
const OTHER = "  [GRIP] = an enemy Death Knight's Death Grip on that player";
const with_ = (...facts: string[]) =>
  checkShieldOnEnemyLines([OTHER, ...LEGEND, ...END, ...facts]);

describe("checkShieldOnEnemyLines", () => {
  it("the legend is the approved wording", () => {
    expect(LEGEND).toEqual(APPROVED);
  });

  it("passes the renderer's forms with its legend, and a prompt with neither", () => {
    expect(with_(...REAL, ...FORMS)).toEqual([]);
    expect(checkShieldOnEnemyLines([OTHER, "1:07  [GRIP]   x"])).toEqual([]);
  });

  it.each([
    "a mistake",
    "it should have gone to you",
    "wasted",
    "avoid this",
    "Unnecessary",
  ])("fails a line that judges: %s", (words) => {
    const f = with_(`${REAL[0]}, ${words}`);
    expect(f.some((x) => x.includes("judges"))).toBe(true);
  });

  // codex t4r1 #2: each of these passed
  it.each([
    ["no timestamp", REAL[0]!.slice(6)],
    ["no timestamp, judging", `${REAL[0]!.slice(6)}, wasted`],
    [
      "a fraction in the second",
      `${REAL[1]!.replace("1:07", "1:07.1")} should`,
    ],
    [
      "words in the spell's name",
      REAL[1]!.replace("Void Shield", "Void Shield | needless blunder"),
    ],
    [
      "words beside the spell's name",
      REAL[1]!.replace("Void Shield", "needless Void Shield"),
    ],
    ["a spell that is no shield", REAL[1]!.replace("Void Shield", "Renew")],
    [
      "a source that never jumps",
      REAL[2]!.replace("earlier Void Shield", "earlier Ice Barrier"),
    ],
    [
      "words in the charm's name",
      REAL[0]!.replace("Mind Control was", "needless Mind Control was"),
    ],
    ["words after it", `${REAL[1]} — the shield saved them`],
    ["another press", REAL[1]!.replace("no target chosen", "aimed at them")],
    ["an amount in words", REAL[0]!.replace("50k", "a lot")],
    ["landed on nobody", REAL[1]!.replace("2 teammates", "")],
    ["the tag in the middle of a line", `1:07  [CC]   ${REAL[0]}`],
    // codex t4r2 P1-3
    [
      "words in a unit's tag",
      REAL[1]!.replace("4(HPriest)", "4(HPriest | needless blunder)"),
    ],
    [
      "words in the target's tag",
      FORMS[0]!.replace("1(DPriest):", "1(DPriest | needless blunder):"),
    ],
    ["a tag that is no spec", REAL[1]!.replace("4(HPriest)", "4(blunder)")],
    [
      "the old tense",
      REAL[1]!.replace("on them when the shield was pressed", "still on them"),
    ],
    ["a legend of its own", "  [SHIELD ON ENEMY] = a shield"],
  ])("fails %s", (_n, line) => {
    expect(with_(REAL[0]!, line)).toContainEqual(
      expect.stringContaining("none of the forms"),
    );
  });

  it("the legend goes with the lines, once", () => {
    const whole = [...LEGEND, ...END];
    for (const lines of [whole, [REAL[0]!], [...whole, ...whole, REAL[0]!]])
      expect(checkShieldOnEnemyLines(lines)).toEqual([
        expect.stringContaining("the legend goes with the lines"),
      ]);
  });

  it("fails a line added to the legend", () => {
    for (const more of [
      "    That shield was wasted.",
      "  That shield was wasted.",
      "    `x` = wasted.",
      // codex t4r3 P1-1
      "\tThat shield was wasted.",
      "  `x` = a needless blunder.",
      "  [GRIP] = wasted.",
      "That shield was wasted.",
      OTHER,
    ])
      for (const lines of [
        [...LEGEND, more, ...END],
        [...LEGEND, more, ...END.slice(1)],
        [...LEGEND, "", more, ...END.slice(1)],
      ])
        expect(checkShieldOnEnemyLines([...lines, REAL[0]!])).toEqual([
          expect.stringContaining("more of the [SHIELD ON ENEMY] legend"),
        ]);
    expect(checkShieldOnEnemyLines([...LEGEND])).toHaveLength(2);
  });

  it.each([
    "  `group shield` was wasted.",
    "  `group shield` = a needless blunder.",
    "  `No target chosen` = careless.",
    "  `absorbed Nk of your team's damage` = your loss.",
  ])("fails the lines' own words anywhere else: %s", (line) => {
    for (const lines of [
      [line, ...LEGEND, ...END],
      [...LEGEND, ...END, line],
    ])
      expect(checkShieldOnEnemyLines([...lines, REAL[0]!])).toEqual([
        expect.stringContaining("outside them"),
      ]);
    expect(
      checkShieldOnEnemyLines([...LEGEND, line, ...END, REAL[0]!]),
    ).toHaveLength(2);
  });

  // codex t4r4 P1-2: the renderer's own wording, quoted and judged
  it.each([
    "SHIELD ON ENEMY",
    "ate of your team's hits",
    "it came when an earlier Void Shield",
    "group shield",
    "no target chosen",
    "no press of its own in the log",
    "no press of its own: it came when an earlier Void Shield of 1(DPriest) ended",
    "pressed on them",
    "pressed on another unit",
    "it also landed on 2 teammates",
    "pressed while 1(SPriest)'s Mind Control was on them",
    "1(SPriest)'s Mind Control was on them",
    "was on them when it landed",
    "when the shield was pressed",
    "absorbed 50k of your team's damage",
    "absorbed under 1k of your team's damage",
    "absorbed none of your team's damage",
    "used up after 0.9s",
    "no end in the log",
    "dispelled after 3.0s",
    "stolen after 3.0s",
  ])("fails a line that judges `%s`, wherever it stands", (words) => {
    const line = `  \`${words}\` = a needless blunder.`;
    const [blank, perspective] = END as [string, string];
    const fact = REAL[0]!;
    for (const lines of [
      [line, ...LEGEND, blank, perspective, fact],
      [...LEGEND.slice(0, 2), line, ...LEGEND.slice(2), ...END, fact],
      [...LEGEND, line, blank, perspective, fact],
      [...LEGEND, blank, perspective, line, fact],
      [...LEGEND, blank, perspective, fact, line],
    ])
      expect(checkShieldOnEnemyLines(lines)).toContainEqual(
        expect.stringContaining("outside them"),
      );
  });

  it("fails a legend changed on any of its lines", () => {
    LEGEND.forEach((l, i) => {
      const changed = [...LEGEND];
      changed[i] = `${l} The shield was wasted.`;
      expect(
        checkShieldOnEnemyLines([...changed, ...END, REAL[0]!]),
      ).not.toEqual([]);
    });
    expect(
      checkShieldOnEnemyLines([...LEGEND.slice(0, -1), ...END, REAL[0]!]),
    ).not.toEqual([]);
  });
});
