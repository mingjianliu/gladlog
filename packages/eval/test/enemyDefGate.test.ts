import { ensureAnalysisData } from "@gladlog/analysis";
import {
  INVISIBLE_LEGEND,
  selfReductionLegend,
} from "@gladlog/analysis/src/utils/selfDefensiveMechanism";
import { beforeAll, describe, expect, it } from "vitest";

import {
  checkBrokeOutRefConsistency,
  checkEnemyDefEndNotLogged,
  checkEnemyDefRefConsistency,
  checkEnemyDefSaveEffect,
  checkGuardianSpiritSaveClause,
  checkInvisibilityIsNoDefense,
  checkKarmaFedClause,
  checkKillAttemptUpSinceEndLogged,
  checkResReturnAnnounced,
  checkSchoolLimitedImmuneLabel,
} from "../src/quality/promptQualityCheck";

beforeAll(async () => {
  await ensureAnalysisData();
});

/**
 * GH #97: KILL ATTEMPTS `popped X` / `saved by external (X)` ⇒ an
 * `[ENEMY DEF]` line naming X inside the attribution span. Keyed on the
 * legend line so prompts rendered with the flag off are not accused.
 * Triage 2026-09-29 (enemy-def F-E22 / crisis-external F-E22b): the span is
 * the attempt itself, `[from, to]` — a save pressed in the kill-credit slack
 * is no longer a cause — or the second of an `X [up since m:ss]` mark.
 */
const LEGEND =
  "  [ENEMY DEF] = an enemy pressed a defensive at that second: `(N%, Ts)` = official damage reduction and the";
const ATTEMPT = (span: string, tail: string) =>
  `  [${span}] on Osiklm-Archimonde-EU — Avatar burst (no stun) | opportunity: trinket up (no softer target) | team focus 55% (0.98M on target inside it, 1.23M incl. the 5 s after) | FAILED: ${tail}`;

/** the roster lines a rendered unit name is resolved through */
const ROSTER = [
  '  <unit id="4" name="Osiklm-Archimonde-EU" spec="Outlaw Rogue" role="enemy">',
  '  <unit id="5" name="Chrisyo-TwistingNether-EU" spec="Restoration Druid" role="enemy">',
  '  <unit id="6" name="Aesque-DefiasBrotherhood-EU" spec="Holy Priest" role="enemy">',
];

describe("checkEnemyDefRefConsistency", () => {
  it("一行合并的 Chi Cocoon 覆盖它的整段(T622):段内任何一秒的原因都对得上,段外的对不上", () => {
    const lines = (span: string) => [
      LEGEND,
      ...ROSTER,
      "1:12  [ENEMY DEF]   6(HPriest) (Holy Priest): Chi Cocoon ×3 → 4(ORogue) (absorb 148k total, 1:12–1:40) [no press logged] (target at 88% HP)",
      ATTEMPT(span, "saved by external (Chi Cocoon)"),
    ];
    // the cause's shield is the chain's third, long after the line's second
    expect(checkEnemyDefRefConsistency(lines("1:31–1:38"))).toEqual([]);
    // HAS TEETH: an attempt after the folded span finds no line
    expect(checkEnemyDefRefConsistency(lines("1:55–2:05"))).toHaveLength(1);
    // …and a lone shield's line still covers only its own second
    const lone = lines("1:31–1:38").map((l) =>
      l.replace(
        "Chi Cocoon ×3 → 4(ORogue) (absorb 148k total, 1:12–1:40)",
        "Chi Cocoon → 4(ORogue) (absorb 48k, 10.0s)",
      ),
    );
    expect(checkEnemyDefRefConsistency(lone)).toHaveLength(1);
  });

  it("reads `A [up since m:ss] + B together` (GH #146 item 2): A as an external, B through its own popped clause", () => {
    const lines = (ironbarkAt: string) => [
      LEGEND,
      ...ROSTER,
      "1:25  [ENEMY DEF]   4(ORogue) (Outlaw Rogue): Die by the Sword (30%, 8.0s)",
      `${ironbarkAt}  [ENEMY DEF]   5(RDruid) (Restoration Druid): Ironbark → 4(ORogue) (20%, 12.0s)`,
      ATTEMPT(
        "1:31–1:45",
        "popped Die by the Sword [up since 1:25]; saved by external (Ironbark [up since 1:29] + Die by the Sword together)",
      ),
    ];
    expect(checkEnemyDefRefConsistency(lines("1:29"))).toEqual([]);
    // HAS TEETH: the external's own line is still looked for at its mark
    expect(checkEnemyDefRefConsistency(lines("1:20"))).toHaveLength(1);
  });

  it("reads the external named after a trinket or a break (pipeline T235, rulings R98 + R115)", () => {
    const lines = (lead: string, ironbark: boolean) => [
      LEGEND,
      ...ROSTER,
      ...(ironbark
        ? [
            "1:33  [ENEMY DEF]   5(RDruid) (Restoration Druid): Ironbark → 4(ORogue) (20%, 12.0s)",
          ]
        : []),
      ATTEMPT("1:31–1:45", `${lead}; saved by external (Ironbark)`),
    ];
    for (const lead of [
      "target trinketed out",
      "broke out (Will of the Forsaken)",
      "target trinketed out; forced a full immunity (a win — re-open after it drops)",
      // pipeline T325: the immunity's place, user-approved wording 2026-11-28
      "target trinketed out; Vanish (1:32) ended by the target's own action 1.3 s in",
      // …and on its own, the causes below it listed after it (option 2)
      "Vanish (1:32) ended by the target's own action 1.3 s in",
    ]) {
      expect(checkEnemyDefRefConsistency(lines(lead, true)), lead).toEqual([]);
      // HAS TEETH: the external needs its own [ENEMY DEF] line
      expect(
        checkEnemyDefRefConsistency(lines(lead, false)),
        lead,
      ).toHaveLength(1);
    }
  });

  it("a wall an Aura Mastery switch opened: `[up since]` the switch resolves through the press line inside the button's lifetime (pipeline T213, 80-PIPE-170b-B156 note 3)", () => {
    // the product prints no line at the switch (`isAuraMasterySwitchWallEvent`):
    // the press at 0:20 is the line, the wall is up since 0:24
    const lines = (pressAt: string, kit: boolean) => [
      LEGEND,
      ...ROSTER,
      '  <unit id="7" name="Pala-Archimonde-EU" spec="Holy Paladin" role="enemy">',
      ...(kit
        ? [
            "    <cooldowns>Divine Shield [210s, lasts 8s], Aura Mastery [150s, lasts 8s]</cooldowns>",
          ]
        : []),
      `${pressAt}  [ENEMY DEF]   7(HPaladin) (Holy Paladin): Aura Mastery (silence / interrupt immunity, 4.0s — removed early)`,
      ATTEMPT("0:25–0:27", "popped Aura Mastery [up since 0:24]"),
    ];
    expect(checkEnemyDefRefConsistency(lines("0:20", true))).toEqual([]);
    // HAS TEETH: a press whose lifetime ended before the mark is no line of it
    expect(checkEnemyDefRefConsistency(lines("0:10", true))).toHaveLength(1);
    expect(checkEnemyDefRefConsistency(lines("0:20", false))).toHaveLength(1);
  });

  it("Ultimate Penitence's shield line is its [ENEMY CD] line (GH #173)", () => {
    const lines = (line: string) => [
      LEGEND,
      ...ROSTER,
      line,
      ATTEMPT("0:35–0:44", "popped Ultimate Penitence"),
    ];
    const at = "0:37  [ENEMY CD]   4(DPriest) (Discipline Priest):";
    expect(
      checkEnemyDefRefConsistency(
        lines(`${at} Ultimate Penitence (absorb, 6.5s) (at 90% HP)`),
      ),
    ).toEqual([]);
    // HAS TEETH: a press that printed no shield is no line of the save
    expect(
      checkEnemyDefRefConsistency(lines(`${at} Ultimate Penitence`)),
    ).toHaveLength(1);
  });

  it("a wrong label on that line still fails the effect gate (GH #173)", () => {
    const at = "0:37  [ENEMY CD]   4(DPriest) (Discipline Priest):";
    const check = (text: string) =>
      checkEnemyDefSaveEffect([LEGEND, `${at} Ultimate Penitence ${text}`]);
    expect(check("(absorb, 6.5s) (at 90% HP)")).toEqual([]);
    expect(check("(immune, 6.5s) (at 90% HP)")).toHaveLength(1);
    // the plain press line of a repeated cast carries no shield to read
    expect(check("(cast 2 of 2)")).toEqual([]);
  });

  it("an area save reaches its target inside its lifetime after the press — the caster's kit `lasts N` (user ruling 2026-10-27, A)", () => {
    // fact5 wide 200-5: Rallying Cry pressed at 1:46, first on the cycloned
    // feral at 1:51; the warrior's kit reads `lasts 13s`
    const kit = (lasts: string) => [
      ...ROSTER,
      '  <unit id="5" name="Chrisyo-TwistingNether-EU" spec="Arms Warrior" role="enemy">',
      `    <cooldowns>Die by the Sword [108s, lasts 8s], Rallying Cry [180s, lasts ${lasts}], Avatar [63–90s]`,
      "  </unit>",
    ];
    const lines = (lasts: string, attempt: string) => [
      LEGEND,
      ...kit(lasts),
      "1:46  [ENEMY DEF]   5(AWarrior) (Arms Warrior): Rallying Cry (area)",
      ATTEMPT("1:57–2:00", attempt),
    ];
    expect(
      checkEnemyDefRefConsistency(
        lines("13s", "saved by external (Rallying Cry [up since 1:51])"),
      ),
    ).toEqual([]);
    // a range prints its top: `lasts 10–13s`
    expect(
      checkEnemyDefRefConsistency(
        lines("10–13s", "saved by external (Rallying Cry [up since 1:51])"),
      ),
    ).toEqual([]);
    // a floor prints `Ns+` and reads as N, the length the producer used
    // (Timewalker, user ruling 2026-11-05)
    expect(
      checkEnemyDefRefConsistency(
        lines("13s+", "saved by external (Rallying Cry [up since 1:51])"),
      ),
    ).toEqual([]);
    expect(
      checkEnemyDefRefConsistency(
        lines("2s+", "saved by external (Rallying Cry [up since 1:51])"),
      ),
    ).toHaveLength(1);
    // HAS TEETH: past the lifetime (+ the pairing slack) it is not that save
    expect(
      checkEnemyDefRefConsistency(
        lines("2s", "saved by external (Rallying Cry [up since 1:51])"),
      ),
    ).toHaveLength(1);
    // … nor before its press
    expect(
      checkEnemyDefRefConsistency([
        LEGEND,
        ...kit("13s"),
        "1:56  [ENEMY DEF]   5(AWarrior) (Arms Warrior): Rallying Cry (area)",
        ATTEMPT(
          "1:57–2:00",
          "saved by external (Rallying Cry [up since 1:51])",
        ),
      ]),
    ).toHaveLength(1);
    // … and a unit's own wall gets no such reach
    expect(
      checkEnemyDefRefConsistency([
        LEGEND,
        ...kit("13s"),
        "1:46  [ENEMY DEF]   4(ORogue) (Outlaw Rogue): Die by the Sword (30%, 8.0s)",
        ATTEMPT("1:57–2:00", "popped Die by the Sword [up since 1:51]"),
      ]),
    ).toHaveLength(1);
  });

  it("fact11 D17: Aura Mastery reaches the paladin's Devotion Aura holders — read like an area save of its caster", () => {
    // 32-3 (cover set) 0:55: Sineex "saved by external (Blessing of
    // Sacrifice/Aura Mastery)", the line on the paladin at 0:58
    const kit = [
      ...ROSTER,
      '  <unit id="6" name="Aesque-DefiasBrotherhood-EU" spec="Holy Paladin" role="enemy">',
      "    <cooldowns>Divine Shield [210s, lasts 8s], Aura Mastery [120s, lasts 8s]</cooldowns>",
      "  </unit>",
    ];
    const lines = (at: string) => [
      LEGEND,
      ...kit,
      `${at}  [ENEMY DEF]   6(HPaladin) (Holy Paladin): Aura Mastery (24%, 8.0s) (at 90% HP)`,
      ATTEMPT("0:55–1:19", "saved by external (Aura Mastery)"),
    ];
    expect(checkEnemyDefRefConsistency(lines("0:58"))).toEqual([]);
    // HAS TEETH: no line in the span, and another wall gets no such reach
    expect(checkEnemyDefRefConsistency(lines("1:30"))).toHaveLength(1);
    expect(
      checkEnemyDefRefConsistency([
        LEGEND,
        ...kit,
        "0:58  [ENEMY DEF]   6(HPaladin) (Holy Paladin): Divine Shield (immune, 8.0s)",
        ATTEMPT("0:55–1:19", "saved by external (Divine Shield)"),
      ]),
    ).toHaveLength(1);
  });

  it("B4a (2026-09-25): the target's own non-wall press (`popped X` since 2026-10-11) needs an [ENEMY DEF] line for X in the span", () => {
    const ok = [
      LEGEND,
      "2:16  [ENEMY DEF]   4(HPriest) (Holy Priest): Guardian Spirit (+60% healing received) (at 50% HP)",
      "2:20  [ENEMY DEF]   4(HPriest) (Holy Priest): Desperate Prayer (heal) (at 75% HP)",
      ATTEMPT("2:14–2:24", "popped Guardian Spirit/Desperate Prayer"),
    ];
    expect(checkEnemyDefRefConsistency(ok)).toEqual([]);
    const missing = [LEGEND, ATTEMPT("2:14–2:24", "popped Guardian Spirit")];
    expect(checkEnemyDefRefConsistency(missing)).toHaveLength(1);
    // a press and a proc of one attempt: two clauses, each read
    const both = [
      LEGEND,
      "2:16  [ENEMY DEF]   4(SRogue) (Subtlety Rogue): Evasion (dodge) (at 50% HP)",
      "2:20  [ENEMY DEF]   4(SRogue) (Subtlety Rogue): Cheat Death (cheat-death proc) (at 4% HP)",
      ATTEMPT("2:14–2:24", "popped Evasion; self-saved (Cheat Death)"),
    ];
    expect(checkEnemyDefRefConsistency(both)).toEqual([]);
    expect(
      checkEnemyDefRefConsistency([both[0]!, both[1]!, both[3]!]),
    ).toHaveLength(1);
  });

  it("ruling D8 (2026-10-10): Feign Death (`popped`, a press) / a proc (`self-saved`) is found on its effect-form [ENEMY DEF] line — in the span, or at its `[up since]` second", () => {
    const ok = [
      LEGEND,
      ...ROSTER,
      "0:09  [ENEMY DEF]   4(ORogue) (Outlaw Rogue): Feign Death (absorb 64k, 2.0s) (at 67% HP)",
      "0:52  [ENEMY DEF]   4(ORogue) (Outlaw Rogue): Cheat Death (cheat-death proc) (at 7% HP)",
      "1:13  [ENEMY DEF]   4(ORogue) (Outlaw Rogue): Nature's Guardian (heal proc) (at 31% HP)",
      ATTEMPT("0:10–0:15", "popped Feign Death [up since 0:09]"),
      ATTEMPT("0:50–0:55", "self-saved (Cheat Death)"),
      ATTEMPT(
        "1:10–1:15",
        "popped Barkskin; saved by external (Ironbark); self-saved (Nature's Guardian)",
      ),
      "1:11  [ENEMY DEF]   4(ORogue) (Outlaw Rogue): Barkskin (20%, 12.0s)",
      "1:12  [ENEMY DEF]   5(RDruid) (Restoration Druid): Ironbark → 4(ORogue) (6.6s)",
    ];
    expect(checkEnemyDefRefConsistency(ok)).toEqual([]);
    // the effect line sits 5 s after the span: the old immunity window, not a self-save's
    const late = [
      LEGEND,
      ...ROSTER,
      "0:20  [ENEMY DEF]   4(ORogue) (Outlaw Rogue): Feign Death (absorb, 2.0s)",
      ATTEMPT("0:10–0:15", "popped Feign Death"),
    ];
    expect(checkEnemyDefRefConsistency(late)).toHaveLength(1);
    // …and on another unit it is not this target's save
    const other = [
      LEGEND,
      ...ROSTER,
      "0:12  [ENEMY DEF]   6(HPriest) (Holy Priest): Feign Death (absorb, 2.0s)",
      ATTEMPT("0:10–0:15", "popped Feign Death"),
    ];
    expect(checkEnemyDefRefConsistency(other)).toHaveLength(1);
  });

  it("passes when the named wall / external has a line inside the span (± the cast/aura pairing slack)", () => {
    const lines = [
      LEGEND,
      "0:25  [ENEMY DEF]   4(ORogue) (Outlaw Rogue): Cloak of Shadows (immune, 5.0s)",
      "1:03  [ENEMY DEF]   5(RDruid) (Restoration Druid): Ironbark → 4(ORogue) (6.6s)",
      "1:44  [ENEMY DEF]   5(RDruid) (Restoration Druid): Barkskin (20%, 12.0s)",
      "2:37  [ENEMY DEF]   4(ORogue) (Outlaw Rogue): Cloak of Shadows (immune, 2.4s — removed early)",
      ATTEMPT("0:42–1:02", "popped Ironbark"), // 1:03 = to + 1, inside the 2 s pairing slack
      ATTEMPT("1:41–1:44", "popped Barkskin"),
      ATTEMPT("2:30–2:36", "saved by external (Ironbark/Cloak of Shadows)"), // 2:37 = to + 1; Ironbark at 2:35
      "1:03  [ENEMY DEF]   5(RDruid) (Restoration Druid): Ironbark → 4(ORogue) (6.6s)",
      "2:35  [ENEMY DEF]   5(RDruid) (Restoration Druid): Ironbark → 4(ORogue)",
    ];
    expect(checkEnemyDefRefConsistency(lines)).toEqual([]);
  });

  it("B16b: a cause of several clauses (`popped X; saved by external (Y)`) is read clause by clause", () => {
    const DEFS = [
      "5:17  [ENEMY DEF]   3(FWarrior) (Fury Warrior): Enraged Regeneration (30%, 11.0s) (at 22% HP)",
      "5:19  [ENEMY DEF]   4(HPaladin) (Holy Paladin): Lay on Hands → 3(FWarrior) (target at 12% HP)",
    ];
    const both = ATTEMPT(
      "5:07–5:22",
      "popped Enraged Regeneration; saved by external (Lay on Hands)",
    );
    expect(checkEnemyDefRefConsistency([LEGEND, ...DEFS, both])).toEqual([]);
    // the external has no line: the second clause is checked, not skipped
    const noExternal = checkEnemyDefRefConsistency([LEGEND, DEFS[0]!, both]);
    expect(noExternal).toHaveLength(1);
    expect(noExternal[0]).toContain('"Lay on Hands"');
    // three clauses, one name already up before the span
    const three = ATTEMPT(
      "5:07–5:22",
      "popped Barkskin [up since 5:00]; saved by external (Lay on Hands); popped Renewal/Frenzied Regeneration",
    );
    const res = checkEnemyDefRefConsistency([
      LEGEND,
      "5:00  [ENEMY DEF]   3(FDruid) (Feral Druid): Barkskin (20%, 12.0s)",
      DEFS[1]!,
      "5:12  [ENEMY DEF]   3(FDruid) (Feral Druid): Renewal (heal) (at 30% HP)",
      three,
    ]);
    expect(res).toHaveLength(1);
    expect(res[0]).toContain('"Frenzied Regeneration"');
  });

  it("B16b: a clause the gate cannot read is a failure, never a silent pass", () => {
    const res = checkEnemyDefRefConsistency([
      LEGEND,
      "5:17  [ENEMY DEF]   3(FWarrior) (Fury Warrior): Enraged Regeneration (30%, 11.0s)",
      ATTEMPT("5:07–5:22", "popped Enraged Regeneration; and then something"),
    ]);
    expect(res).toHaveLength(1);
    expect(res[0]).toContain("cannot read");
  });

  it("`forced a full immunity [up since m:ss]` needs an [ENEMY DEF] line at that second", () => {
    const tail =
      "forced a full immunity [up since 0:04] (a win — re-open after it drops)";
    const ok = [
      LEGEND,
      "0:05  [ENEMY DEF]   5(HPaladin) (Holy Paladin): Blessing of Protection → 4(ORogue) (10.0s)",
      ATTEMPT("0:10–0:15", tail),
      ATTEMPT("0:10–0:15", `target trinketed out; ${tail}`),
    ];
    expect(checkEnemyDefRefConsistency(ok)).toEqual([]);
    const missing = [
      LEGEND,
      "0:12  [ENEMY DEF]   5(HPaladin) (Holy Paladin): Blessing of Protection → 4(ORogue) (10.0s)",
      ATTEMPT("0:10–0:15", tail),
    ];
    expect(checkEnemyDefRefConsistency(missing)).toHaveLength(1);
    // without the mark the immunity cause names nothing and is not checked
    expect(
      checkEnemyDefRefConsistency([
        LEGEND,
        ATTEMPT(
          "0:10–0:15",
          "forced a full immunity (a win — re-open after it drops)",
        ),
      ]),
    ).toEqual([]);
  });

  it("fails when the wall named by KILL ATTEMPTS has no [ENEMY DEF] line in the span", () => {
    const lines = [
      LEGEND,
      "1:44  [ENEMY DEF]   5(RDruid) (Restoration Druid): Barkskin (20%, 12.0s)",
      ATTEMPT("0:42–1:02", "popped Ironbark"),
      ATTEMPT("0:10–0:20", "popped Barkskin"), // Barkskin exists, but at 1:44
    ];
    const f = checkEnemyDefRefConsistency(lines);
    expect(f).toHaveLength(2);
    expect(f[0]).toContain('"Ironbark"');
    expect(f[1]).toContain('"Barkskin"');
    expect(f[1]).toContain("[0:10–0:20]"); // the attempt's own span
  });

  it("a save whose only line sits in the kill-credit slack after the span is not a valid cause (F-E22 rule 3′)", () => {
    const lines = [
      LEGEND,
      // fa5e6c66: the attempt ran 1:39–1:59, Divine Protection went up at 2:02
      "2:02  [ENEMY DEF]   5(HPaladin) (Holy Paladin): Divine Protection (20%, 8.0s)",
      ATTEMPT("1:39–1:59", "popped Divine Protection"),
    ];
    const f = checkEnemyDefRefConsistency(lines);
    expect(f).toHaveLength(1);
    expect(f[0]).toContain('"Divine Protection"');
  });

  it("`X [up since m:ss]` needs the [ENEMY DEF] line at that second, not inside the span (F-E22 rule 2)", () => {
    const ok = [
      LEGEND,
      "0:18  [ENEMY DEF]   6(FDruid) (Feral Druid): Barkskin (30%, 12.0s)",
      ATTEMPT("0:25–0:29", "popped Barkskin [up since 0:18]"),
      "3:31  [ENEMY DEF]   4(HPriest) (Holy Priest): Guardian Spirit (+60% healing received)",
      ATTEMPT(
        "3:39–3:58",
        "popped Guardian Spirit [up since 3:31]/Desperate Prayer",
      ),
      "3:45  [ENEMY DEF]   4(HPriest) (Holy Priest): Desperate Prayer (heal)",
    ];
    expect(checkEnemyDefRefConsistency(ok)).toEqual([]);
    const wrongSecond = [
      LEGEND,
      "0:26  [ENEMY DEF]   6(FDruid) (Feral Druid): Barkskin (30%, 12.0s)",
      ATTEMPT("0:25–0:29", "popped Barkskin [up since 0:18]"),
    ];
    const f = checkEnemyDefRefConsistency(wrongSecond);
    expect(f).toHaveLength(1);
    expect(f[0]).toContain("[0:18–0:18]");
  });

  it("stamp-mode names (`X@m:ss`) are compared without the stamp; other FAILED reasons are ignored", () => {
    const lines = [
      LEGEND,
      "1:44  [ENEMY DEF]   5(RDruid) (Restoration Druid): Barkskin (20%, 12.0s)",
      ATTEMPT("1:41–1:44", "popped Barkskin@1:44"),
      ATTEMPT("1:55–2:10", "healed through"),
      ATTEMPT(
        "2:24–2:44",
        "forced a full immunity (a win — re-open after it drops)",
      ),
      ATTEMPT("2:41–2:42", "target trinketed out"),
    ];
    expect(checkEnemyDefRefConsistency(lines)).toEqual([]);
  });

  it("is silent without the legend (the [ENEMY DEF] line is off)", () => {
    expect(
      checkEnemyDefRefConsistency([ATTEMPT("0:42–1:02", "popped Ironbark")]),
    ).toEqual([]);
  });
  it("compares the unit when the roster resolves the target: the same spell on ANOTHER enemy is no cause", () => {
    const wall = (pid: string) =>
      `1:44  [ENEMY DEF]   ${pid} (Restoration Druid): Barkskin (20%, 12.0s)`;
    const external = (to: string) =>
      `1:42  [ENEMY DEF]   5(RDruid) (Restoration Druid): Ironbark → ${to} (6.6s)`;
    const run = (...defs: string[]) =>
      checkEnemyDefRefConsistency([
        LEGEND,
        ...ROSTER,
        ...defs,
        ATTEMPT("1:41–1:44", "popped Barkskin/Ironbark"),
      ]);
    // the target (Osiklm = unit 4) pressed the wall and received the external
    expect(run(wall("4(ORogue)"), external("4(ORogue)"))).toEqual([]);
    // the druid's own Barkskin, and an Ironbark thrown on unit 6
    const f = run(wall("5(RDruid)"), external("6(HPriest)"));
    expect(f).toHaveLength(2);
    expect(f[0]).toContain('"Barkskin"');
    expect(f[1]).toContain('"Ironbark"');
    // an area save is on nobody in particular: not compared
    expect(
      checkEnemyDefRefConsistency([
        LEGEND,
        ...ROSTER,
        "1:42  [ENEMY DEF]   5(RDruid) (Restoration Druid): Rallying Cry (area)",
        ATTEMPT("1:41–1:44", "popped Rallying Cry"),
      ]),
    ).toEqual([]);
    // no roster → the name cannot be resolved → spell and time only
    expect(
      checkEnemyDefRefConsistency([
        LEGEND,
        wall("5(RDruid)"),
        ATTEMPT("1:41–1:44", "popped Barkskin"),
      ]),
    ).toEqual([]);
  });
});

/** Triage 2026-09-29, enemy-def F-E21: `broke out (X)` ⇒ an `[ENEMY TRINKET]`
 * line showing X breaking a control inside the attempt's credit window. */
describe("checkBrokeOutRefConsistency", () => {
  it("passes when the break line sits in [from, to + slack], names the ability and says what it broke", () => {
    const lines = [
      "3:12  [ENEMY TRINKET]   4(HPaladin) used Will to Survive out of Leg Sweep (by 1(MMonk)) (target at 80% HP)",
      ATTEMPT("3:11–3:12", "broke out (Will to Survive)"),
      "2:21  [ENEMY TRINKET]   3(FWarrior) used Berserker Shout out of Paralysis (by 1(MMonk)) [friendly offensive CD active] (target at 62% HP)",
      ATTEMPT(
        "2:15–2:19",
        "broke out (Berserker Shout); forced a full immunity (a win — re-open after it drops)",
      ),
    ];
    expect(checkBrokeOutRefConsistency(lines)).toEqual([]);
  });

  it("fails when the only line is a trinket, is outside the window, or broke nothing", () => {
    const lines = [
      "3:12  [ENEMY TRINKET]   4(HPaladin) used PvP trinket out of Leg Sweep (by 1(MMonk))",
      "4:40  [ENEMY TRINKET]   4(HPaladin) used Will to Survive out of Maim (by 2(FDruid))",
      "3:13  [ENEMY TRINKET]   5(DPriest) used Will of the Forsaken (target at 80% HP)",
      ATTEMPT("3:11–3:12", "broke out (Will to Survive)"),
      ATTEMPT("3:11–3:12", "broke out (Will of the Forsaken)"),
    ];
    const f = checkBrokeOutRefConsistency(lines);
    expect(f).toHaveLength(2);
    expect(f[0]).toContain('"Will to Survive"');
    expect(f[1]).toContain('"Will of the Forsaken"');
  });

  it("compares the unit when the roster resolves the target: another enemy's break is not this target's", () => {
    const line = (pid: string) =>
      `3:12  [ENEMY TRINKET]   ${pid} used Blink out of Leg Sweep (by 1(MMonk)) (target at 80% HP)`;
    const attempt = ATTEMPT("3:11–3:12", "broke out (Blink)");
    expect(
      checkBrokeOutRefConsistency([...ROSTER, line("4(ORogue)"), attempt]),
    ).toEqual([]);
    const f = checkBrokeOutRefConsistency([
      ...ROSTER,
      line("6(HPriest)"),
      attempt,
    ]);
    expect(f).toHaveLength(1);
    expect(f[0]).toContain("that unit");
    // no roster → not compared
    expect(checkBrokeOutRefConsistency([line("6(HPriest)"), attempt])).toEqual(
      [],
    );
  });

  it("ignores every other FAILED cause", () => {
    expect(
      checkBrokeOutRefConsistency([
        ATTEMPT("0:42–1:02", "target trinketed out"),
        ATTEMPT("1:41–1:44", "popped Barkskin"),
      ]),
    ).toEqual([]);
  });
});

describe("checkGuardianSpiritSaveClause (B18)", () => {
  const ok = [
    "2:12  [TEAM] [CD]   3(HPriest) (Holy Priest): Guardian Spirit → 1(AWarrior) | save triggered 0.5s later (2:12): a killing blow was prevented, healed 353k",
    "0:21  [TEAM] [CD]   3(HPriest) (Holy Priest): Guardian Spirit → 2(SHunter) | save triggered 5.4s later (0:26): a killing blow was prevented, healed 348k",
    "2:44  [ENEMY DEF]   4(HPriest) (Holy Priest): Guardian Spirit → 5(FDKnight) (8.3s — removed early) [friendly offensive CD active] (target at 29% HP) | save triggered 5.8s later (2:49): a killing blow was prevented, healed 172k | during it: 1(AWarrior) 0k on target · no damage on any enemy player · 0 of 8 s",
    "0:33  [YOU] [CD]   Guardian Spirit → 2(SHunter) (41% HP) | save triggered 2.0s later (0:35): a killing blow was prevented | dampening: 20%",
    // the legend quotes the shape and is not a clause
    "  `| save triggered Ns later (m:ss)` on a Guardian Spirit line = at m:ss the buff absorbed a hit that would have",
    // a Guardian Spirit line with no clause is not checked
    "1:08  [ENEMY DEF]   4(HPriest) (Holy Priest): Guardian Spirit → 5(FDKnight) (12.0s) (target at 58% HP)",
  ];
  it("passes the rendered forms", () => {
    expect(checkGuardianSpiritSaveClause(ok)).toEqual([]);
  });
  it.each([
    [
      "a stamp that is not the line's second plus the delay",
      "0:21  [TEAM] [CD]   3(HPriest) (Holy Priest): Guardian Spirit → 2(SHunter) | save triggered 5.4s later (0:36): a killing blow was prevented, healed 348k",
    ],
    [
      "a delay past the predicate's window",
      "0:21  [TEAM] [CD]   3(HPriest) (Holy Priest): Guardian Spirit → 2(SHunter) | save triggered 16.0s later (0:37): a killing blow was prevented, healed 348k",
    ],
    [
      "the clause on another spell's line",
      "0:21  [TEAM] [CD]   3(HPriest) (Holy Priest): Pain Suppression → 2(SHunter) | save triggered 5.4s later (0:26): a killing blow was prevented, healed 348k",
    ],
    [
      "a heal of 0k",
      "0:21  [TEAM] [CD]   3(HPriest) (Holy Priest): Guardian Spirit → 2(SHunter) | save triggered 5.4s later (0:26): a killing blow was prevented, healed 0k",
    ],
    [
      "a clause the gate cannot read",
      "0:21  [TEAM] [CD]   3(HPriest) (Holy Priest): Guardian Spirit → 2(SHunter) | save triggered later (0:26): a killing blow was prevented",
    ],
  ])("fails %s", (_why, line) => {
    expect(checkGuardianSpiritSaveClause([line])).toHaveLength(1);
  });
});

/**
 * FT-T07, user ruling D8 (2026-10-10): an `[ENEMY DEF]` line names Feign
 * Death, Nature's Guardian, Cheat Death and Cauterize by their effect, never
 * as `(immune …)`; no other ability carries an effect note.
 */
describe("checkEnemyDefSaveEffect (FT-T07, ruling D8)", () => {
  const D = (who: string, rest: string) =>
    `0:21  [ENEMY DEF]   ${who}: ${rest}`;
  const HUNTER = "6(BMHunter) (Beast Mastery Hunter)";

  it("队友身上的骑乘盾也要写吸收(T622, codex 85-tk-L13-T622-1 #8);别的外部减伤照旧不查效果", () => {
    const MONK = "6(MMonk) (Mistweaver Monk)";
    expect(
      checkEnemyDefSaveEffect([
        D(
          MONK,
          "Chi Cocoon → 4(AWarrior) (absorb 48k, 10.0s) [no press logged] (target at 88% HP)",
        ),
        D(
          MONK,
          "Chi Cocoon ×3 → 4(AWarrior) (absorb 148k total, 1:12–1:40) [no press logged] (target at 88% HP)",
        ),
        D(
          MONK,
          "Chi Cocoon ×2 (absorb <1k total, 0:21–0:33) [no press logged]",
        ),
        D(MONK, "Life Cocoon → 4(AWarrior) (12.0s) (target at 30% HP)"),
      ]),
    ).toEqual([]);
    // HAS TEETH
    const f = checkEnemyDefSaveEffect([
      D(
        MONK,
        "Chi Cocoon → 4(AWarrior) (heal proc) [no press logged] (target at 88% HP)",
      ),
    ]);
    expect(f).toHaveLength(1);
    expect(f[0]).toContain("Chi Cocoon");
  });

  it("passes the four effect forms, with every tail the line can carry", () => {
    expect(
      checkEnemyDefSaveEffect([
        D(
          HUNTER,
          "Feign Death (absorb 64k, 2.0s) [friendly offensive CD active] (at 67% HP)",
        ),
        D(HUNTER, "Feign Death (absorb, 2.0s) (at 67% HP)"),
        // T324: a Feign Death without Survival Tactics (user wording (A))
        D(
          HUNTER,
          "Feign Death (drops targets; no absorb without Survival Tactics) [friendly offensive CD active] (at 97% HP)",
        ),
        D(HUNTER, "Feign Death (absorb <1k, 0.4s — removed early)"),
        D(HUNTER, "Feign Death (absorb 594k, 1.2s — used up) (at 12% HP)"),
        D(
          HUNTER,
          "Feign Death (absorb 20k, 0.9s — dispelled by 1(HPriest)'s Mass Dispel)",
        ),
        D(
          "5(RShaman) (Restoration Shaman)",
          "Nature's Guardian (heal proc) (at 31% HP)",
        ),
        D(
          "4(SRogue) (Subtlety Rogue)",
          "Cheat Death (cheat-death proc) (at 7% HP)",
        ),
        D(
          "4(FMage) (Fire Mage)",
          "Cauterize (cheat-death proc) [friendly offensive CD active] (at 35% HP)",
        ),
        // every other kind is none of this gate's business
        D("4(FMage) (Fire Mage)", "Ice Block (immune, 10.0s) (at 20% HP)"),
        D("5(RDruid) (Restoration Druid)", "Barkskin (20%, 12.0s)"),
        D(
          "5(RDruid) (Restoration Druid)",
          "Ironbark → 4(FMage) (6.6s) (target at 40% HP)",
        ),
        D("5(HPriest) (Holy Priest)", "Desperate Prayer (heal) (at 75% HP)"),
        D("5(HPriest) (Holy Priest)", "Power Word: Barrier (area)"),
        "0:21  [STATE]   friends 1(HPriest):99 / enemies 6(BMHunter):67",
      ]),
    ).toEqual([]);
  });

  it.each([
    ["the wording ruling D8 retired", "Feign Death (immune, 2.0s) (at 67% HP)"],
    [
      "Nature's Guardian as an immunity",
      "Nature's Guardian (immune) (at 31% HP)",
    ],
    ["Cauterize with the burn's duration", "Cauterize (immune, 6.0s)"],
    ["Cheat Death as a pressed heal", "Cheat Death (heal) (at 7% HP)"],
    ["the wrong effect for the ability", "Feign Death (cheat-death proc)"],
    [
      "T324's effect on another save",
      "Cauterize (drops targets; no absorb without Survival Tactics)",
    ],
    ["a cut-down T324 note", "Feign Death (drops targets) (at 97% HP)"],
    ["a proc called an absorb", "Cauterize (absorb 12k, 6.0s)"],
  ])("fails %s", (_why, rest) => {
    const f = checkEnemyDefSaveEffect([D(HUNTER, rest)]);
    expect(f).toHaveLength(1);
    expect(f[0]).toContain("something other than its effect");
  });

  it("fact10 D25: Angelic Bulwark's passive shield reads as an absorb, and only as one", () => {
    const PRIEST = "5(DPriest) (Discipline Priest)";
    expect(
      checkEnemyDefSaveEffect([
        D(
          PRIEST,
          "Angelic Bulwark (absorb 500k, 7.9s — used up) [no press logged] [friendly offensive CD active]",
        ),
      ]),
    ).toEqual([]);
    const f = checkEnemyDefSaveEffect([
      D(PRIEST, "Angelic Bulwark (cheat-death proc) [no press logged]"),
    ]);
    expect(f).toHaveLength(1);
    expect(f[0]).toContain("something other than its effect");
  });

  it("fact4 D6: a deflection reads the producer's deflect words, and nothing else does", () => {
    expect(
      checkEnemyDefSaveEffect([
        D(
          HUNTER,
          "Aspect of the Turtle (deflects direct attacks; periodic damage still lands, 7.5s) [friendly offensive CD active] (at 29% HP)",
        ),
      ]),
    ).toEqual([]);
    const f = checkEnemyDefSaveEffect([
      D(HUNTER, "Aspect of the Turtle (immune, 7.5s) (at 29% HP)"),
      D(
        "4(FMage) (Fire Mage)",
        "Ice Block (deflects direct attacks; periodic damage still lands, 10.0s)",
      ),
    ]);
    expect(f).toHaveLength(2);
    expect(f[0]).toContain("without its deflect label");
    expect(f[1]).toContain("which it is not");
  });

  it("Time Dilation (user 2026-10-30) reads what it held back, and nothing else does", () => {
    const EVOKER = "5(PEvoker) (Preservation Evoker)";
    expect(
      checkEnemyDefSaveEffect([
        D(EVOKER, "Time Dilation (defers 120k, 8.0s) (at 41% HP)"),
        D(EVOKER, "Time Dilation (defers <1k, 8.0s)"),
      ]),
    ).toEqual([]);
    const f = checkEnemyDefSaveEffect([
      D(EVOKER, "Time Dilation (50%, 8.0s) (at 41% HP)"),
      D("5(RDruid) (Restoration Druid)", "Barkskin (defers 12k, 12.0s)"),
    ]);
    expect(f).toHaveLength(2);
    expect(f[0]).toContain("without what it held back");
    expect(f[1]).toContain("as a deferral, which it is not");
  });

  it("fails an effect note on an ability that has none", () => {
    const f = checkEnemyDefSaveEffect([
      D("4(FMage) (Fire Mage)", "Ice Block (absorb 12k, 10.0s)"),
      D("5(RDruid) (Restoration Druid)", "Barkskin (heal proc)"),
    ]);
    expect(f).toHaveLength(2);
    expect(f[0]).toContain("no claim to");
    expect(f[1]).toContain("no claim to");
  });

  it("2026-10-11: a pressed shield (Ultimate Penitence) reads as its shield — `(self-save)` on it fails", () => {
    const PRIEST = "5(DPriest) (Discipline Priest)";
    expect(
      checkEnemyDefSaveEffect([
        D(PRIEST, "Ultimate Penitence (absorb 16k, 6.5s) (at 100% HP)"),
        D(
          PRIEST,
          "Ultimate Penitence (absorb, 2.1s — removed early) [friendly offensive CD active] (at 98% HP)",
        ),
        D(PRIEST, "Ultimate Penitence (absorb) (at 82% HP)"),
      ]),
    ).toEqual([]);
    // f4eb8c87 2:01 as PV373 printed it
    const f = checkEnemyDefSaveEffect([
      D(PRIEST, "Ultimate Penitence (self-save) (at 100% HP)"),
    ]);
    expect(f).toHaveLength(1);
    expect(f[0]).toContain("prints `(self-save)`");
    // KILL ATTEMPTS words it `popped X`; the line it points at is the same
    const kill = [
      LEGEND,
      "2:16  [ENEMY DEF]   4(DPriest) (Discipline Priest): Ultimate Penitence (absorb 16k, 6.5s) (at 100% HP)",
      ATTEMPT("2:14–2:24", "popped Ultimate Penitence"),
    ];
    expect(checkEnemyDefRefConsistency(kill)).toEqual([]);
    expect(checkEnemyDefRefConsistency([kill[0]!, kill[2]!])).toHaveLength(1);
  });

  // User ruling 2026-10-11: every pressed self defensive prints what it does
  // — the shared function's label for that spell — and nothing prints
  // `(self-save)`.
  const FAMILY: Array<[string, string]> = [
    ["4(AWarlock) (Affliction Warlock)", "Dark Pact (absorb 120k, 20.0s)"],
    ["4(AWarlock) (Affliction Warlock)", "Dark Pact (absorb) (at 81% HP)"],
    [
      "4(FMage) (Frost Mage)",
      "Ice Barrier (absorb, 11.5s — removed early) (at 70% HP)",
    ],
    [
      "4(UDKnight) (Unholy Death Knight)",
      "Anti-Magic Shell (absorb 88k, 5.0s — used up)",
    ],
    [
      "4(WMonk) (Windwalker Monk)",
      "Touch of Karma (absorb) (at 58% HP) | fed by: nothing absorbed traced to a cast 1 s or more after it went up · sent back: 0",
    ],
    ["4(MMonk) (Mistweaver Monk)", "Life Cocoon (absorb 300k, 12.0s)"],
    ["4(ARogue) (Assassination Rogue)", "Crimson Vial (heal) (at 69% HP)"],
    ["4(BMHunter) (Beast Mastery Hunter)", "Exhilaration (heal) (at 45% HP)"],
    ["4(AWarlock) (Affliction Warlock)", "Demonic Healthstone (heal)"],
    ["4(AWarlock) (Affliction Warlock)", "Healthstone (heal) (at 56% HP)"],
    ["4(FDruid) (Feral Druid)", "Frenzied Regeneration (heal) (at 54% HP)"],
    ["4(HPaladin) (Holy Paladin)", "Lay on Hands (heal) (at 28% HP)"],
    ["4(HPriest) (Holy Priest)", "Gift of the Naaru (heal) (at 51% HP)"],
    [
      "4(UDKnight) (Unholy Death Knight)",
      "Death Pact (heal + heal absorb) (at 46% HP)",
    ],
    [
      "4(HPriest) (Holy Priest)",
      "Guardian Spirit (+60% healing received) (at 48% HP) | save triggered 2.4s later (0:23): a killing blow was prevented",
    ],
    [
      "4(UDKnight) (Unholy Death Knight)",
      "Lichborne (charm / fear / sleep immunity) (at 82% HP)",
    ],
    [
      "4(EShaman) (Enhancement Shaman)",
      // a 100 ms cleanse is no standing immunity (fact5 cxa e38f41c9)
      "Spirit Walk (+60% movement speed) (at 97% HP)",
    ],
    [
      "4(BMHunter) (Beast Mastery Hunter)",
      "Master's Call (removes roots / snares) [friendly offensive CD active] (at 89% HP)",
    ],
    [
      "4(BMHunter) (Beast Mastery Hunter)",
      "Roar of Sacrifice (25%, 10.0s) (at 66% HP)",
    ],
    ["4(BMHunter) (Beast Mastery Hunter)", "Roar of Sacrifice (25%)"],
    ["4(ARogue) (Assassination Rogue)", "Evasion (dodge) (at 60% HP)"],
    [
      "4(AWarlock) (Affliction Warlock)",
      "Nether Ward (spell reflect) (at 86% HP)",
    ],
    ["4(FMage) (Frost Mage)", "Alter Time (rewind) (at 85% HP)"],
    ["4(FWarrior) (Fury Warrior)", "Rallying Cry (area)"],
  ];

  it("2026-10-11: passes every pressed self defensive under the label of what it does", () => {
    expect(
      checkEnemyDefSaveEffect(FAMILY.map(([who, rest]) => D(who, rest))),
    ).toEqual([]);
    // the same abilities thrown on an ally carry no label of their own
    expect(
      checkEnemyDefSaveEffect([
        D(
          "4(HPaladin) (Holy Paladin)",
          "Lay on Hands → 5(FMage) (target at 12% HP)",
        ),
        D("4(BMHunter) (Beast Mastery Hunter)", "Roar of Sacrifice → 5(FMage)"),
        D(
          "4(UDKnight) (Unholy Death Knight)",
          "Anti-Magic Shell → 5(FMage) (5.0s)",
        ),
      ]),
    ).toEqual([]);
  });

  it("2026-10-11 mutation: `(self-save)` fails on every line that carries it", () => {
    for (const [who, rest] of FAMILY) {
      const name = rest.slice(0, rest.indexOf(" ("));
      const f = checkEnemyDefSaveEffect([
        D(who, `${name} (self-save) (at 70% HP)`),
      ]);
      expect(f, name).toHaveLength(1);
      expect(f[0], name).toContain("prints `(self-save)`");
    }
    // … whatever the ability: a wall, an effect save, an external's tail
    for (const rest of [
      "Barkskin (self-save)",
      "Cheat Death (self-save) (at 7% HP)",
      "Ironbark → 4(FMage) (6.6s) (self-save)",
    ]) {
      const f = checkEnemyDefSaveEffect([D(HUNTER, rest)]);
      expect(f, rest).toHaveLength(1);
      expect(f[0], rest).toContain("prints `(self-save)`");
    }
  });

  it.each([
    ["an absorb called a heal", "Dark Pact (heal) (at 81% HP)"],
    ["a heal called an absorb", "Crimson Vial (absorb 12k, 4.0s)"],
    ["a heal with a duration it has no claim to", "Crimson Vial (heal, 4.0s)"],
    ["a dodge called a reduction", "Evasion (30%, 10.0s)"],
    ["a reflect called an immunity", "Nether Ward (immune, 3.0s)"],
    ["a rewind called a heal", "Alter Time (heal)"],
    ["the wrong control list", "Lichborne (root / snare immunity)"],
    ["a freedom called a speed buff", "Master's Call (+60% movement speed)"],
    [
      "an immunity the corpus does not bear out (user ruling 2026-10-27)",
      "Master's Call (root / snare immunity)",
    ],
    ["a speed buff called a freedom", "Spirit Walk (root / snare immunity)"],
    ["another percentage than the official one", "Roar of Sacrifice (30%)"],
    ["a heal absorb left out", "Death Pact (heal)"],
    ["a heal absorb on a plain heal", "Exhilaration (heal + heal absorb)"],
    [
      "the wrong healing-received percent",
      "Guardian Spirit (+50% healing received)",
    ],
    ["no label at all", "Dark Pact (at 81% HP)"],
    ["no label and no tail", "Evasion"],
    ["a proc's note on a press", "Desperate Prayer (heal proc)"],
  ])("2026-10-11 mutation: fails %s", (_why, rest) => {
    const f = checkEnemyDefSaveEffect([D(HUNTER, rest)]);
    expect(f).toHaveLength(1);
    expect(f[0]).toContain("with a label other than what it does");
  });

  it("2026-10-11: a pressed self defensive printed with a percentage needs its legend entry — a wall's form, and no wall", () => {
    const roar = D(
      "4(BMHunter) (Beast Mastery Hunter)",
      "Roar of Sacrifice (25%, 10.0s) (at 66% HP)",
    );
    const entry = `    ${selfReductionLegend("Roar of Sacrifice")}`;
    expect(checkEnemyDefSaveEffect([LEGEND, entry, roar, roar])).toEqual([]);
    // mutation: the legend without the entry — one failure a name
    const f = checkEnemyDefSaveEffect([LEGEND, roar, roar]);
    expect(f).toHaveLength(1);
    expect(f[0]).toContain("does not say it is no wall");
    // mutation: an entry that says something else
    expect(
      checkEnemyDefSaveEffect([
        LEGEND,
        entry.replace("NOT one of the walls", "a wall"),
        roar,
      ]),
    ).toHaveLength(1);
    // a prompt without the [ENEMY DEF] legend is not asked for it, and
    // neither a wall's percentage nor the external form ever is
    expect(checkEnemyDefSaveEffect([roar])).toEqual([]);
    expect(
      checkEnemyDefSaveEffect([
        LEGEND,
        D(HUNTER, "Survival of the Fittest (30%, 6.0s) (at 40% HP)"),
        D(HUNTER, "Roar of Sacrifice → 5(FMage)"),
      ]),
    ).toEqual([]);
  });

  it("2026-10-11 mutation: an ability outside both families cannot print without a wall's, an immunity's or an area save's label", () => {
    for (const rest of [
      "Renewing Blaze (at 40% HP)",
      "Renewing Blaze",
      "Barkskin (heal)",
      "Ice Block (dodge)",
      "Some New Defensive [friendly offensive CD active] (at 40% HP)",
    ]) {
      const f = checkEnemyDefSaveEffect([D(HUNTER, rest)]);
      expect(f, rest).toHaveLength(1);
      expect(f[0], rest).toContain("no label the producer writes for it");
    }
  });

  it("ruling D6: Feign Death's shield with no logged end still reads as its effect", () => {
    expect(
      checkEnemyDefSaveEffect([
        D(HUNTER, "Feign Death (absorb, end not logged) (at 67% HP)"),
        D(HUNTER, "Feign Death (absorb 64k, end not logged)"),
        D("4(FMage) (Fire Mage)", "Mass Invisibility (immune, end not logged)"),
      ]),
    ).toEqual([]);
    expect(
      checkEnemyDefSaveEffect([
        D(HUNTER, "Feign Death (immune, end not logged)"),
      ]),
    ).toHaveLength(1);
  });
});

/**
 * FT-T07 / T15 ③, user ruling D6 (2026-10-10): an `[ENEMY DEF]` aura whose
 * end the log never showed prints `end not logged` in the duration's slot —
 * alone there, with no `during it` window, and defined by the legend.
 */
describe("checkEnemyDefEndNotLogged (FT-T07 / T15, ruling D6)", () => {
  const D = (who: string, rest: string) =>
    `0:04  [ENEMY DEF]   ${who}: ${rest}`;
  const MAGE = "4(AMage) (Arcane Mage)";
  const DRUID = "5(RDruid) (Restoration Druid)";
  const END_LEGEND =
    "    `end not logged` in place of Ts = the log never shows that aura end (an enemy who goes invisible takes the";

  it("passes every rendered form, and a prompt that never prints the phrase", () => {
    expect(
      checkEnemyDefEndNotLogged([
        LEGEND,
        END_LEGEND,
        D(MAGE, "Mass Invisibility (immune, end not logged) (at 100% HP)"),
        D(
          MAGE,
          "Greater Invisibility (60%, end not logged) [friendly offensive CD active] (at 41% HP)",
        ),
        D("4(SRogue) (Subtlety Rogue)", "Vanish (immune, end not logged)"),
        D(DRUID, "Ironbark → 4(AMage) (end not logged) (target at 40% HP)"),
        D(
          "6(BMHunter) (Beast Mastery Hunter)",
          "Feign Death (absorb 64k, end not logged) (at 67% HP)",
        ),
        // lines with a logged end are none of this gate's business
        D(MAGE, "Mass Invisibility (immune, 0.7s — removed early)"),
        D(
          DRUID,
          "Ironbark → 4(AMage) (12.0s) | during it: 1 40k on target · 100% of their enemy-player damage · direct 40k / periodic 0k · attack activity in 2 of 12 s · longest attack gap 9 s",
        ),
      ]),
    ).toEqual([]);
    expect(
      checkEnemyDefEndNotLogged([
        LEGEND,
        D(MAGE, "Ice Block (immune, 10.0s) (at 20% HP)"),
      ]),
    ).toEqual([]);
  });

  it.each([
    [
      "the official length left beside it",
      "Mass Invisibility (immune, 12.0s, end not logged)",
    ],
    [
      "an end note on an end the log never showed",
      "Greater Invisibility (60%, end not logged — removed early)",
    ],
    [
      "the phrase outside the duration's slot",
      "Vanish (immune, 1.5s) — end not logged",
    ],
  ])("fails %s", (_why, rest) => {
    const f = checkEnemyDefEndNotLogged([LEGEND, END_LEGEND, D(MAGE, rest)]);
    expect(f).toHaveLength(1);
    expect(f[0]).toContain("not alone in the duration's slot");
  });

  it("fails a `during it` window on an external whose end is not logged", () => {
    const f = checkEnemyDefEndNotLogged([
      LEGEND,
      END_LEGEND,
      D(
        DRUID,
        "Ironbark → 4(AMage) (end not logged) | during it: 1 40k on target · 100% of their enemy-player damage · direct 40k / periodic 0k · attack activity in 2 of 12 s · longest attack gap 9 s",
      ),
    ]);
    expect(f).toHaveLength(1);
    expect(f[0]).toContain("during it");
  });

  it("fails a prompt that prints the phrase without a legend line for it", () => {
    const f = checkEnemyDefEndNotLogged([
      LEGEND,
      D(MAGE, "Mass Invisibility (immune, end not logged) (at 100% HP)"),
    ]);
    expect(f).toHaveLength(1);
    expect(f[0]).toContain("no legend line defines it");
  });
});

/**
 * Rulings P-FU-b8 (2026-10-06) and D6 (2026-10-10): KILL ATTEMPTS never calls
 * a cause "already up" on an unseen carrier's aura whose end the log did not
 * show — Burrow, Vanish, Mass Invisibility, Greater Invisibility.
 */
describe("checkKillAttemptUpSinceEndLogged (rulings P-FU-b8 / D6)", () => {
  const MAGE = "4(FMage) (Fire Mage)";
  const D = (at: string, who: string, rest: string) =>
    `${at}  [ENEMY DEF]   ${who}: ${rest}`;

  it("Greater Invisibility is no cause at all (rulings R58 / R61): `popped Greater Invisibility` is `checkInvisibilityIsNoDefense`'s failure, with or without `[up since]`", () => {
    const lines = [
      LEGEND,
      ...ROSTER,
      D("5:49", MAGE, "Greater Invisibility (invisible, end not logged)"),
      ATTEMPT("6:04–6:18", "popped Greater Invisibility [up since 5:49]"),
      ATTEMPT("7:08–7:14", "popped Greater Invisibility"),
    ];
    const f = checkInvisibilityIsNoDefense([
      ...lines,
      `    ${INVISIBLE_LEGEND}`,
    ]);
    expect(f).toHaveLength(2);
    expect(f[0]).toContain("counts an invisibility as a defense");
  });

  it("passes for a wall whose carrier stays in sight, and for one clause of several", () => {
    expect(
      checkKillAttemptUpSinceEndLogged([
        LEGEND,
        ...ROSTER,
        // Barkskin keeps the cap (P-FU-b8 names the unseen carriers only)
        D("8:00", MAGE, "Barkskin (20%, end not logged)"),
        ATTEMPT("8:05–8:09", "popped Barkskin [up since 8:00]"),
        D("9:00", MAGE, "Barkskin (20%, 12.0s)"),
        ATTEMPT(
          "9:03–9:08",
          "popped Barkskin [up since 9:00]; saved by external (Ironbark)",
        ),
      ]),
    ).toEqual([]);
  });

  describe("checkInvisibilityIsNoDefense (rulings R58 / R61)", () => {
    const LINE = D(
      "5:49",
      MAGE,
      "Greater Invisibility (invisible, end not logged) (at 17% HP)",
    );
    const LEG = `    ${INVISIBLE_LEGEND}`;
    it("passes the fact line with its legend, and a prompt with neither", () => {
      expect(
        checkInvisibilityIsNoDefense([LEGEND, ...ROSTER, LINE, LEG]),
      ).toEqual([]);
      expect(checkInvisibilityIsNoDefense([LEGEND, ...ROSTER])).toEqual([]);
      // our own mage's button is a press, not a defense that was up
      expect(
        checkInvisibilityIsNoDefense([
          "2:41  [YOU] [CD]   Greater Invisibility (self: 40% HP, -9%/s, 80k DPS)",
          "  [BUFF FADED]   Greater Invisibility (broken by 4(AWarrior)'s Rend)",
          "2:50  [DEATH]  1(FMage) (Frost Mage — friendly) (Unused: Greater Invisibility, Alter Time)",
          "2:41  [YOU] [CD]   Ice Block (self: 20% HP) | cheaper available: Greater Invisibility",
        ]),
      ).toEqual([]);
    });
    it("the legend is printed exactly when a line carries the label", () => {
      expect(
        checkInvisibilityIsNoDefense([LEGEND, ...ROSTER, LINE]),
      ).toHaveLength(1);
      expect(
        checkInvisibilityIsNoDefense([LEGEND, ...ROSTER, LEG]),
      ).toHaveLength(1);
    });
    it("fails every reader that counted it as a defense up or in hand", () => {
      for (const bad of [
        "    Target had a major defensive up: Greater Invisibility active ON THE TARGET 4.0s of this burst (pressed 11.0s after the burst opened)",
        "  [2:20–2:26] on Mage — Storm Bolt opener (Full DR), 1 stun | opportunity: gated (Greater Invisibility in hand; no softer target)",
        "  [KILL WINDOW] 2:20–2:26 on Fire Mage (Mage): FAILED: popped Greater Invisibility",
        "             Mitigation audit: Greater Invisibility blocked ~40k (≈5% max HP) over 3.0s active in the final 10s",
        "2:04  [STACKED DEFENSIVES]   1(FMage) had Guardian Spirit (from you) and Greater Invisibility (from 1(FMage)) up together",
        "  - id=burst-into-mitigation:x:162 type=burst-into-mitigation facts={spell=Avatar, mitSpell=Greater Invisibility, mitPct=60}",
      ])
        expect(checkInvisibilityIsNoDefense([bad]), bad).toHaveLength(1);
    });
    it("the line itself: a percentage or an immunity label is `checkEnemyDefSaveEffect`'s failure", () => {
      for (const label of [
        "Greater Invisibility (60%, end not logged)",
        "Greater Invisibility (immune, end not logged)",
        // nothing may follow the word but R61's two forms
        "Greater Invisibility (invisible, immune, 60%)",
        "Greater Invisibility (invisible, 60%, end not logged)",
        "Greater Invisibility (invisible, 3.0s — removed early)",
        // R64: a zero length is `ended at once`
        "Greater Invisibility (invisible, 0.0s)",
        "Greater Invisibility (invisible, 0.0s) (at 66% HP)",
      ])
        expect(
          checkEnemyDefSaveEffect([
            LEGEND,
            ...ROSTER,
            D("5:49", MAGE, label),
          ]).join("\n"),
          label,
        ).toContain("it is no wall and no immunity");
      expect(checkEnemyDefSaveEffect([LEGEND, ...ROSTER, LINE, LEG])).toEqual(
        [],
      );
      // the three forms of R61 / R64
      for (const label of [
        "Greater Invisibility (invisible, end not logged)",
        "Greater Invisibility (invisible, ended at once) (at 66% HP)",
        "Greater Invisibility (invisible, 0.7s)",
        "Greater Invisibility (invisible, 10.0s) [friendly offensive CD active]",
      ])
        expect(
          checkEnemyDefSaveEffect([
            LEGEND,
            ...ROSTER,
            D("5:49", MAGE, label),
            LEG,
          ]),
          label,
        ).toEqual([]);
    });
  });

  it("`forced a full immunity [up since m:ss]`: fails when the only immunity there on that unit is an unseen carrier's with no logged end", () => {
    const ROGUE = "4(ORogue) (Outlaw Rogue)";
    const bad = checkKillAttemptUpSinceEndLogged([
      LEGEND,
      ...ROSTER,
      D("0:09", ROGUE, "Vanish (immune, end not logged) (at 60% HP)"),
      ATTEMPT(
        "0:10–0:15",
        "forced a full immunity [up since 0:09] (a win — re-open after it drops)",
      ),
    ]);
    expect(bad).toHaveLength(1);
    expect(bad[0]).toContain("an immunity as up since 0:09");
    // a table immunity beside it keeps the cap and is a cause: no failure
    expect(
      checkKillAttemptUpSinceEndLogged([
        LEGEND,
        ...ROSTER,
        D("0:09", ROGUE, "Vanish (immune, end not logged)"),
        D("0:09", ROGUE, "Cloak of Shadows (immune, end not logged)"),
        ATTEMPT(
          "0:10–0:15",
          "forced a full immunity [up since 0:09] (a win — re-open after it drops)",
        ),
      ]),
    ).toEqual([]);
    // the log saw the Vanish end: a cause
    expect(
      checkKillAttemptUpSinceEndLogged([
        LEGEND,
        ...ROSTER,
        D("0:09", ROGUE, "Vanish (immune, 1.4s)"),
        ATTEMPT(
          "0:10–0:15",
          "target trinketed out; forced a full immunity [up since 0:09] (a win — re-open after it drops)",
        ),
      ]),
    ).toEqual([]);
  });

  it("makes no claim when a teammate's line sits at that second (a Mass Invisibility on the target is printed on the mage), without the roster, or without the legend", () => {
    const immunity = ATTEMPT(
      "0:10–0:15",
      "forced a full immunity [up since 0:09] (a win — re-open after it drops)",
    );
    expect(
      checkKillAttemptUpSinceEndLogged([
        LEGEND,
        ...ROSTER,
        D(
          "0:09",
          "4(ORogue) (Outlaw Rogue)",
          "Vanish (immune, end not logged)",
        ),
        D(
          "0:09",
          "6(AMage) (Arcane Mage)",
          "Mass Invisibility (immune, end not logged)",
        ),
        immunity,
      ]),
    ).toEqual([]);
    const lone = D(
      "0:09",
      "4(ORogue) (Outlaw Rogue)",
      "Vanish (immune, end not logged)",
    );
    expect(checkKillAttemptUpSinceEndLogged([LEGEND, lone, immunity])).toEqual(
      [],
    );
    expect(
      checkKillAttemptUpSinceEndLogged([...ROSTER, lone, immunity]),
    ).toEqual([]);
  });
});

describe("checkKarmaFedClause (B20a)", () => {
  const P =
    "4:24  [ENEMY DEF]   5(WMonk) (Windwalker Monk): Touch of Karma (absorb) (at 58% HP)";
  const ok = [
    `${P} | fed by (pressed 1 s or more after it went up): 2(ARogue) 122k · 3(FMage) 5k · DoTs already ticking: 66k · pressed before that: 207k · procs / auto-attacks / pets: 152k · absorbed 551k in all by 4:31 · sent back: 229k onto 3(FMage)`,
    `${P} | fed by: nothing absorbed traced to a cast 1 s or more after it went up · DoTs already ticking: 61k · pressed before that: 103k · procs / auto-attacks / pets: 21k · absorbed 185k in all by 2:40 · sent back: 0`,
    `${P} | fed by (pressed 1 s or more after it went up): 2(ARogue) 40k · absorbed 40k in all by 4:26 · sent back: 0`,
    // nothing absorbed, damage still sent back
    `${P} | fed by: nothing absorbed traced to a cast 1 s or more after it went up · sent back: 12k onto 1(RDruid)`,
    // a late press did feed it, each player's share under 0.5k
    `${P} | fed by (pressed 1 s or more after it went up): under 1k each · procs / auto-attacks / pets: 2k · absorbed 2k in all by 4:26 · sent back: 0`,
    `${P}`,
  ];
  it("passes the rendered forms", () => {
    expect(checkKarmaFedClause(ok)).toEqual([]);
  });
  it.each([
    [
      "parts that do not add up to the total",
      `${P} | fed by (pressed 1 s or more after it went up): 2(ARogue) 122k · DoTs already ticking: 66k · absorbed 551k in all by 4:31 · sent back: 0`,
    ],
    [
      "a player listed twice",
      `${P} | fed by (pressed 1 s or more after it went up): 2(ARogue) 100k · 2(ARogue) 22k · absorbed 122k in all by 4:31 · sent back: 0`,
    ],
    [
      "the clause on another spell's line",
      `4:24  [ENEMY DEF]   5(WMonk) (Windwalker Monk): Fortifying Brew (20%, 15.0s) | fed by: nothing absorbed traced to a cast 1 s or more after it went up · sent back: 0`,
    ],
    [
      "a clause with no `sent back`",
      `${P} | fed by (pressed 1 s or more after it went up): 2(ARogue) 40k · absorbed 40k in all by 4:26`,
    ],
    [
      "no player's share beside a player's figure",
      `${P} | fed by: nothing absorbed traced to a cast 1 s or more after it went up · 2(ARogue) 100k · absorbed 100k in all by 4:26 · sent back: 0`,
    ],
    [
      "`under 1k each` beside a player's figure",
      `${P} | fed by (pressed 1 s or more after it went up): under 1k each · 2(ARogue) 100k · absorbed 100k in all by 4:26 · sent back: 0`,
    ],
    [
      "a part the gate cannot read",
      `${P} | fed by (pressed 1 s or more after it went up): 2(ARogue) 40k · something else 3k · absorbed 43k in all by 4:26 · sent back: 0`,
    ],
  ])("fails %s", (_why, line) => {
    expect(checkKarmaFedClause([line])).toHaveLength(1);
  });

  it("parts under 0.5k are not printed: a small total with no printed part still adds up (review 37-BD-39)", () => {
    expect(
      checkKarmaFedClause([
        `${P} | fed by: nothing absorbed traced to a cast 1 s or more after it went up · absorbed 1k in all by 4:26 · sent back: 0`,
      ]),
    ).toEqual([]);
    // … but the allowance is three unprinted parts, not a free pass
    expect(
      checkKarmaFedClause([
        `${P} | fed by: nothing absorbed traced to a cast 1 s or more after it went up · absorbed 5k in all by 4:26 · sent back: 0`,
      ]),
    ).toHaveLength(1);
  });
});

describe("checkResReturnAnnounced (the [RES] delta chain, b19)", () => {
  const FULL =
    "      [RES] rdy:Barkskin,2:Ice Block  cd:Ironbark(3s),2:Alter Time(40s)  focus:2";
  const chain = (...rows: string[]) => [
    "0:10  [YOU] [CD]   Ironbark → 2(FMage)",
    FULL,
    ...rows,
  ];

  it("counts a return tagged with a proven shortfall but no balance", () => {
    expect(checkResReturnAnnounced([
      "0:10  [YOU] [CD]   Barkskin",
      "      [RES] rdy:Barkskin  cd:Tranquility(20s)",
      "0:35  [YOU] [CD]   Ironbark",
      "      [RES] rdy:Δ +Tranquility(no mana)  cd:Ironbark(60s)",
    ])).toEqual([]);
  });

  it("a cooldown back at 0:13 that the next row (0:20) does not hold as ready is a failure", () => {
    const f = checkResReturnAnnounced(
      chain(
        "0:20  [YOU] [CD]   Barkskin",
        "      [RES] rdy:Δ -Barkskin  cd:Barkskin(34s)",
      ),
    );
    expect(f).toHaveLength(1);
    expect(f[0]).toContain("never shows Ironbark coming back");
    expect(f[0]).toContain("back at 0:13");
  });

  it("`+X` on that row, or on an earlier one, satisfies it", () => {
    expect(
      checkResReturnAnnounced(
        chain(
          "0:20  [YOU] [CD]   Barkskin",
          "      [RES] rdy:Δ +Ironbark -Barkskin  cd:Barkskin(34s)",
        ),
      ),
    ).toEqual([]);
  });

  it("a row inside the cooldown, or in the second it returns, is too early to judge; the judgement falls on the next row", () => {
    const early = chain(
      "0:13  [YOU] [CD]   Barkskin",
      "      [RES] rdy:Δ -Barkskin  cd:Barkskin(34s)",
    );
    expect(checkResReturnAnnounced(early)).toEqual([]);
    expect(
      checkResReturnAnnounced([
        ...early,
        "0:30  [TEAM] [CD]   2(FMage): Ice Block",
        "      [RES] rdy:Δ -2:Ice Block  cd:2:Ice Block(240s)",
      ]),
    ).toHaveLength(1);
  });

  it("pressed again by that row (listed under cd: again) is not a missing return", () => {
    expect(
      checkResReturnAnnounced(
        chain(
          "0:20  [YOU] [CD]   Ironbark → 2(FMage)",
          "      [RES] rdy:Δ  cd:Ironbark(90s)",
        ),
      ),
    ).toEqual([]);
  });

  it("a full row restates both lists and restarts the chain: nothing earlier is judged at it or after it", () => {
    expect(
      checkResReturnAnnounced(
        chain(
          "1:10  [YOU] [CD]   Barkskin",
          "      [RES] rdy:Ironbark,2:Ice Block,2:Alter Time  cd:Barkskin(34s)",
          "1:20  [TEAM] [CD]   2(FMage): Ice Block",
          "      [RES] rdy:Δ -2:Ice Block  cd:2:Ice Block(240s)",
        ),
      ),
    ).toEqual([]);
  });

  it("only exact `(Ns)` entries are followed: a range, `≤`, a charge suffix are not; a name with a comma is one name", () => {
    expect(
      checkResReturnAnnounced([
        "0:10  [YOU] [CD]   Avatar",
        "      [RES] rdy:Pummel  cd:Avatar(3–20s),Bladestorm(≤4s),2:Blur(2s)[0/2],Invoke Chi-Ji, the Red Crane(3s)",
        "0:30  [YOU] [CD]   Pummel",
        "      [RES] rdy:Δ +Invoke Chi-Ji, the Red Crane -Pummel  cd:Pummel(15s)",
      ]),
    ).toEqual([]);
  });

  it("stops at the first friendly death: a dead holder's entries leave without a `-X`", () => {
    expect(
      checkResReturnAnnounced(
        chain(
          "0:15  [DEATH]  2(FMage) (Frost Mage — friendly) | dampening: 10%",
          "      [RES] rdy:Barkskin  cd:—",
          "0:20  [YOU] [CD]   Barkskin",
          "      [RES] rdy:Δ -Barkskin  cd:Barkskin(34s)",
        ),
      ),
    ).toEqual([]);
  });
});

describe("checkSchoolLimitedImmuneLabel (F15 / fact1215 C2)", () => {
  it("a school-limited immunity with a bare `immune` → red; with its schools, or a full immunity → green", () => {
    expect(
      checkSchoolLimitedImmuneLabel([
        "5:00  [ENEMY DEF]   5(SRogue) (Subtlety Rogue): Cloak of Shadows (immune, 5.0s) (at 24% HP)",
      ]),
    ).toHaveLength(1);
    expect(
      checkSchoolLimitedImmuneLabel([
        "5:00  [ENEMY DEF]   5(HPaladin) (Holy Paladin): Blessing of Spellwarding (immune to magic, 6.0s) (at 24% HP)",
        "1:10  [ENEMY DEF]   4(HPaladin) (Holy Paladin): Divine Shield (immune, 8.0s) (at 30% HP)",
      ]),
    ).toEqual([]);
  });
});

/**
 * GH #225 A7 (pipeline T437, codex 85-tk-L2-T437-1 #1 / #4): an enemy
 * Impending Victory prints `(heal Nk)` — the effect gate reads it, and no
 * KILL ATTEMPTS cause stands on it (a fact only).
 */
describe("Impending Victory's heal fact line (T437)", () => {
  const at = "0:43  [ENEMY DEF]   4(AWarrior) (Arms Warrior):";
  it("the effect gate takes `(heal Nk)` and nothing else (6cecabfa r1 0:43 / 1:11 failed it)", () => {
    const check = (text: string) =>
      checkEnemyDefSaveEffect([LEGEND, `${at} Impending Victory ${text}`]);
    expect(check("(heal 240k) (at 54% HP)")).toEqual([]);
    expect(check("(heal <1k) (at 54% HP)")).toEqual([]);
    expect(check("(heal 0k)")).toEqual([]);
    expect(check("(20%, 6.0s) (at 54% HP)")).toHaveLength(1);
    expect(check("(heal) (at 54% HP)")).toHaveLength(1);
  });
  it("a KILL ATTEMPTS `popped Impending Victory` finds no line to stand on", () => {
    const lines = [
      LEGEND,
      ...ROSTER,
      "0:43  [ENEMY DEF]   4(AWarrior) (Arms Warrior): Impending Victory (heal 240k) (at 54% HP)",
      ATTEMPT("0:40–0:48", "popped Impending Victory"),
    ];
    expect(checkEnemyDefRefConsistency(lines)).toHaveLength(1);
  });
});
