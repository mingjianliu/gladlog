/* eslint-disable @typescript-eslint/no-explicit-any -- the legacy round objects are untyped, as in buildCorpus */
/**
 * One round written by two clients, taken through the product's own path: raw
 * lines → parser → the round's own cut of the raw stream → context and
 * candidate menu. The roster line is asserted FIRST and by its literal text:
 * the gate reads a missing attribute as "visible", so an observer's prompt
 * that lost it would pass the gate with the old accusation in it (codex
 * review of a1ff3cca4, finding 2).
 */
import {
  buildFindingsPrompt,
  buildMatchContext,
  ensureAnalysisData,
  extractCandidateFindings,
  parseRawStreams,
} from "@gladlog/analysis";
import { KIT_UNUSED_LEGEND } from "@gladlog/analysis/src/context/kitUnusedNote";
import { REFUSED_PRESSES_LEGEND } from "@gladlog/analysis/src/utils/refusedPressVisibility";
import { GladLogParser, parseTimestamp } from "@gladlog/parser";
import { toLegacyShuffle } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import {
  checkKickClaimNeedsRefusedPresses,
  checkKickOrderNeedsRefusedPresses,
  checkPressClaimNeedsRefusedPresses,
} from "../src/quality/promptQualityCheck";
import { refusedPressesOf } from "./helpers/corpusRounds";

const LOCK = "Player-1-A"; // the kicked player, the one every prompt is for
const KICKER = "Player-2-A";
const TEAM = [
  { id: LOCK, team: 0, spec: 267 },
  { id: "Player-1-B", team: 0, spec: 71 },
  { id: "Player-1-C", team: 0, spec: 257 },
  { id: KICKER, team: 1, spec: 264 },
  { id: "Player-2-B", team: 1, spec: 71 },
  { id: "Player-2-C", team: 1, spec: 64 },
];
const NIL = "0000000000000000,nil,0x80000000,0x80000000";
const unit = (id: string, recorder: string) => {
  const side = (g: string) => TEAM.find((p) => p.id === g)!.team;
  const flags =
    id === recorder ? "0x511" : side(id) === side(recorder) ? "0x512" : "0x548";
  return `${id},"${id.slice(7).replace("-", "")}er-Realm-US",${flags},0x80000000`;
};
const adv = (id: string, hp: number) =>
  `${id},0000000000000000,${hp},100,0,0,0,0,0,0,3,100,100,0,1.0,-1.0,0,1.0,70`;

/** One round: LOCK's Chaos Bolt is kicked at `at`; what follows is `after`. */
function round(
  recorder: string,
  at: number,
  after: "acted" | "idle",
  refusals: boolean,
): [number, string][] {
  const u = (id: string) => unit(id, recorder);
  const cast = (t: number, id: string, spell: number, name: string, hp = 100) =>
    [
      t,
      `SPELL_CAST_SUCCESS,${u(id)},${NIL},${spell},"${name}",0x4,${adv(id, hp)}`,
    ] as [number, string];
  const refused = (t: number, id: string, spell: number, name: string) =>
    [
      t,
      `SPELL_CAST_FAILED,${u(id)},${NIL},${spell},"${name}",0x4,"Not yet recovered"`,
    ] as [number, string];
  const rows: [number, string][] = [
    [0, "ARENA_MATCH_START,1504,40,Rated Solo Shuffle,0"],
    ...TEAM.map(
      (p) =>
        [
          0,
          `COMBATANT_INFO,${p.id},${p.team},1,2,3,4,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,${p.spec},[(1,2,1)],(0,1,2,3),[(100,200,())],[],248,41,2400,13`,
        ] as [number, string],
    ),
    ...TEAM.map((p) => cast(1, p.id, 1, "Opener")),
    [
      at - 1,
      `SPELL_CAST_START,${u(LOCK)},${NIL},116858,"Chaos Bolt",0x4`,
    ],
    [
      at,
      `SPELL_INTERRUPT,${u(KICKER)},${u(LOCK)},57994,"Wind Shear",0x8,116858,"Chaos Bolt",0x4`,
    ],
    // a teammate drops to 20 % inside the lock, so the kick is worth a row
    [
      at + 0.5,
      `SPELL_DAMAGE,${u("Player-2-B")},${u("Player-1-B")},50622,"Bladestorm",0x1,${adv("Player-1-B", 20)},80,80,-1,1,0,0,0,nil,nil,nil`,
    ],
    cast(at + 0.6, "Player-1-B", 1, "Opener", 20),
    ...(after === "acted" ? [cast(at + 3.6, LOCK, 348, "Immolate")] : []),
    ...TEAM.filter((p) => p.id !== LOCK).map((p) =>
      cast(at + 12, p.id, 1, "Opener"),
    ),
    [
      at + 20,
      `UNIT_DIED,${NIL},${u("Player-2-C")},0`,
    ],
  ];
  // each client writes its own player's refusals and nobody else's
  if (refusals)
    rows.push(
      ...(recorder === LOCK
        ? [
            refused(at + 0.4, LOCK, 116858, "Chaos Bolt"),
            refused(at + 1.1, LOCK, 116858, "Chaos Bolt"),
          ]
        : [refused(at + 5, recorder, 8004, "Healing Surge")]),
    );
  return rows.sort((a, b) => a[0] - b[0]);
}

/** Every round's prompt, for LOCK, from the log `recorder` wrote. */
function prompts(recorder: string): string[][] {
  const lines: string[] = [];
  let base = 0;
  const push = (rows: [number, string][]) => {
    for (const [t, row] of rows) {
      const ms = Math.round((base + t) * 1000);
      const two = (n: number) => String(n).padStart(2, "0");
      lines.push(
        `6/30/2026 12:${two(Math.floor(ms / 60_000))}:${two(Math.floor(ms / 1000) % 60)}.${String(ms % 1000).padStart(3, "0")}-4  ${row}`,
      );
    }
    base += 60;
  };
  // the middle round holds no refusal row of anyone: the rows of the round
  // before it and of the round after it are in the same raw text, and neither
  // may count for it
  push(round(recorder, 20, "acted", true));
  push(round(recorder, 20, "acted", false));
  push(round(recorder, 20, "idle", true));
  push([[0, "ARENA_MATCH_END,0,155,1729,1730"]]);

  const out: string[][] = [];
  const parser = new GladLogParser();
  parser.on("shuffle", (s: any) => {
    for (const combat of toLegacyShuffle(s).rounds as any[]) {
      const raw = parseRawStreams(
        lines.join("\n"),
        combat.startTime,
        (combat.endTime - combat.startTime) / 1000,
      );
      const players = Object.values(combat.units).filter((p: any) => p.info);
      const owner: any = combat.units[LOCK];
      const context = buildMatchContext(
        combat,
        players.filter((p: any) => p.reaction === owner.reaction) as any,
        players.filter((p: any) => p.reaction !== owner.reaction) as any,
        { owner, rawStreams: raw },
      );
      out.push(
        buildFindingsPrompt(
          extractCandidateFindings(combat, LOCK, raw),
          context,
          "Destruction Warlock",
        ).split("\n"),
      );
    }
  });
  for (const l of lines) parser.push(l);
  parser.end();
  return out;
}

const rosterLine = (p: string[]) =>
  p.filter((l) => l.includes('role="log owner"'));
const postKick = (p: string[]) =>
  p
    .filter((l) => l.includes("type=kick-eaten "))
    .map((l) => /postKick=(.*?)(?:, \w+=|\}\s*$)/.exec(l)![1]);

describe("the same rounds from the player's own log and from an opponent's", () => {
  let own: string[][];
  let seen: string[][];
  beforeAll(async () => {
    await ensureAnalysisData();
    own = prompts(LOCK);
    seen = prompts(KICKER);
  });
  const LINE = '  <unit id="1" name="1Aer-Realm-US" spec="Destruction Warlock" role="log owner"';

  it("the roster line says which log shows the player's refused presses, round by round", () => {
    expect(own.map(rosterLine)).toEqual([
      [`${LINE}>`],
      [`${LINE} refused_presses="unknown">`],
      [`${LINE}>`],
    ]);
    expect(seen.map(rosterLine)).toEqual([
      [`${LINE} refused_presses="not in this log">`],
      [`${LINE} refused_presses="unknown">`],
      [`${LINE} refused_presses="not in this log">`],
    ]);
  });

  it("the legend is printed once where the attribute is, and nowhere else", () => {
    const count = (p: string[]) =>
      p.filter((l) => l === REFUSED_PRESSES_LEGEND).length;
    expect(own.map(count)).toEqual([0, 1, 0]);
    expect(seen.map(count)).toEqual([1, 1, 1]);
  });

  it("the kick rows: refused presses where they are logged, successful casts only where they are not", () => {
    expect(own.map(postKick)).toEqual([
      [
        "pressed 2x but rejected (Chaos Bolt×2 +0.4/+1.1s) inside the lockout; first successful cast 3.6s later",
      ],
      ["first successful cast 3.6s later"],
      [
        "no successful cast for 5s after the kick; pressed 2x but rejected (Chaos Bolt×2 +0.4/+1.1s) inside the lockout",
      ],
    ]);
    expect(seen.map(postKick)).toEqual([
      ["first successful cast 3.6s later"],
      ["first successful cast 3.6s later"],
      ["no successful cast for 5s after the kick"],
    ]);
  });

  // the only tracked cooldown of these kits is the player's own
  it("the [UNUSED] legend is printed where that player's refused presses cannot be read", () => {
    const count = (p: string[]) =>
      p.filter((l) => l === KIT_UNUSED_LEGEND).length;
    for (const p of [...own, ...seen])
      expect(p.filter((l) => l.includes("[UNUSED]</cooldowns>"))).toHaveLength(1);
    expect(own.map(count)).toEqual([0, 1, 0]);
    expect(seen.map(count)).toEqual([1, 1, 1]);
  });

  it("the gates pass all six", () => {
    for (const p of [...own, ...seen]) {
      expect(checkKickClaimNeedsRefusedPresses(p)).toEqual([]);
      expect(checkKickOrderNeedsRefusedPresses(p)).toEqual([]);
      expect(checkPressClaimNeedsRefusedPresses(p)).toEqual([]);
    }
  });
});

describe("what realLogGates expects of the roster line, off the raw rows", () => {
  const at = (s: number) => `6/30/2026 12:00:${String(s).padStart(2, "0")}.000-4`;
  const row = (s: number, id: string) =>
    `${at(s)}  SPELL_CAST_FAILED,${unit(id, id)},${NIL},348,"Immolate",0x4,"Not yet recovered"`;
  const whole = row(10, KICKER);
  const expected = (...rawLines: string[]) =>
    refusedPressesOf(
      {
        rawLines,
        startTime: parseTimestamp(at(1))!,
        endTime: parseTimestamp(at(30))!,
      },
      { id: LOCK },
    );

  it("own row, someone else's, none, outside the round", () => {
    expect(expected(whole, row(11, LOCK))).toBe("");
    expect(expected(whole)).toBe(' refused_presses="not in this log"');
    expect(expected()).toBe(' refused_presses="unknown"');
    expect(expected(row(40, KICKER))).toBe(' refused_presses="unknown"');
  });

  it("a row cut short anywhere before its reason is no refusal", () => {
    const fields = whole.split(",");
    for (let n = 1; n < fields.length; n++)
      expect(expected(fields.slice(0, n).join(","))).toBe(
        ' refused_presses="unknown"',
      );
    expect(expected(whole.replace(",348,", ",nil,"))).toBe(
      ' refused_presses="unknown"',
    );
  });

  it("a damaged spell id that still starts with digits is a refusal, as the product reads it", () => {
    const damaged = whole.replace(",348,", ",348x,");
    const raw = parseRawStreams(damaged, parseTimestamp(at(1))!, 29);
    expect(raw.castFailed.map((c) => [c.unitGuid, c.spellId])).toEqual([
      [KICKER, 348],
    ]);
    expect(expected(damaged)).toBe(' refused_presses="not in this log"');
  });
});
