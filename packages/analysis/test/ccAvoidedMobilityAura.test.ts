/**
 * T547 (GH #268 C; user 2026-12-08 「只修光环已结束的」): the `[CC AVOIDED?]`
 * mobility path credits a move that put an aura on the player only while
 * that aura was still up when the control hit. 1215 1e2d3b73 r0 1:07 read
 * "Freezing Trap … did not land; Wild Charge (own) active" for a Wild Charge
 * over 0.29 s before the trap sprang; 605 b4473d67 r0 2:52 the same for a
 * Shadowmeld over 0.18 s before a Capacitor Totem's pulse. A press after the
 * hit keeps its `pressed +N.Ns` credit (user ruling 2026-10-27).
 */
import {
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import { getEnglishSpellName } from "../src/data/spellEffectData";
import {
  analyzePlayerCCAndTrinket,
  MOBILITY_AURA_LEAD_MS,
  mobilityAuraJudgeKey,
  mobilityPressAura,
} from "../src/utils/ccTrinketAnalysis";
import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

const MATCH_START = 1_000_000;
const CAST_AT = MATCH_START + 60_000;
const combat = {
  startTime: MATCH_START,
  endTime: MATCH_START + 300_000,
  startInfo: { zoneId: "1672" },
};
const POLYMORPH = "118";
const SHADOWMELD = "58984";
const TRANSFER = "119996"; // Transcendence: Transfer — no aura, dodges a targeted control
const DIVINE_STEED = "190784";
const DIVINE_STEED_AURA = "221883";
const HOVER = "358267";

/** An enemy mage Polymorphs the player at CAST_AT; nothing lands. The player
 *  pressed `move` at CAST_AT + pressAt; `auraUntil` = when the move's aura
 *  (its own id) was REMOVED, undefined = the move left no aura. */
function summary(move: string, pressAt: number, auraUntil: number | undefined) {
  const enemy = makeUnit("enemy-1", {
    name: "Enemy",
    spec: CombatUnitSpec.Mage_Frost,
    reaction: CombatUnitReaction.Hostile,
    spellCastEvents: [
      makeSpellCastEvent(
        POLYMORPH,
        CAST_AT,
        "player-1",
        "PlayerNelf",
        "enemy-1",
        "Enemy",
        0,
        getEnglishSpellName(POLYMORPH),
      ),
    ],
  });
  const player = makeUnit("player-1", {
    name: "PlayerNelf",
    spec: CombatUnitSpec.Druid_Restoration,
    reaction: CombatUnitReaction.Friendly,
    spellCastEvents: [
      makeSpellCastEvent(
        move,
        CAST_AT + pressAt,
        "0000000000000000",
        "nil",
        "player-1",
        "PlayerNelf",
        0,
        getEnglishSpellName(move),
      ),
    ],
    auraEvents:
      auraUntil === undefined
        ? []
        : [
            makeAuraEvent(
              LogEvent.SPELL_AURA_APPLIED,
              move,
              CAST_AT + pressAt,
              "player-1",
              "player-1",
              "BUFF",
            ),
            makeAuraEvent(
              LogEvent.SPELL_AURA_REMOVED,
              move,
              CAST_AT + auraUntil,
              "player-1",
              "player-1",
              "BUFF",
            ),
          ],
  });
  return analyzePlayerCCAndTrinket(player, [enemy], combat as never);
}
const avoided = (move: string, pressAt: number, auraUntil?: number) =>
  summary(move, pressAt, auraUntil).ccAvoidedInstances;

describe("[CC AVOIDED?] mobility path — the move's aura must still be up at the hit (T547)", () => {
  beforeAll(async () => {
    await ensureAnalysisData();
  });

  it("an aura over before the hit is no credit; up at the hit, it is", () => {
    // Shadowmeld pressed 1 s before the Polymorph, gone 0.2 s before it
    expect(avoided(SHADOWMELD, -1_000, -200)).toEqual([]);
    // the same press, still up at the hit
    const up = avoided(SHADOWMELD, -1_000, 300);
    expect(up.map((a) => a.avoidanceSpellName)).toEqual(["Shadowmeld"]);
    // REMOVED in the hit's own millisecond: still up then
    expect(avoided(SHADOWMELD, -1_000, 0)).toHaveLength(1);
  });

  it("an ineligible move does not end the search (codex -1 #4)", () => {
    // Shadowmeld over before the hit, Roll (cannot dodge a Polymorph) next,
    // Transcendence: Transfer 0.2 s after the hit — Transfer is credited
    const s0 = analyzePlayerCCAndTrinket(
      makeUnit("player-1", {
        name: "PlayerNelf",
        spec: CombatUnitSpec.Monk_Mistweaver,
        reaction: CombatUnitReaction.Friendly,
        spellCastEvents: [
          makeSpellCastEvent(
            SHADOWMELD,
            CAST_AT - 1_000,
            "0000000000000000",
            "nil",
            "player-1",
            "PlayerNelf",
          ),
          makeSpellCastEvent(
            "109132",
            CAST_AT - 100,
            "0000000000000000",
            "nil",
            "player-1",
            "PlayerNelf",
          ),
          makeSpellCastEvent(
            TRANSFER,
            CAST_AT + 200,
            "0000000000000000",
            "nil",
            "player-1",
            "PlayerNelf",
          ),
        ],
        auraEvents: [
          makeAuraEvent(
            LogEvent.SPELL_AURA_APPLIED,
            SHADOWMELD,
            CAST_AT - 1_000,
            "player-1",
            "player-1",
            "BUFF",
          ),
          makeAuraEvent(
            LogEvent.SPELL_AURA_REMOVED,
            SHADOWMELD,
            CAST_AT - 200,
            "player-1",
            "player-1",
            "BUFF",
          ),
        ],
      }),
      [
        makeUnit("enemy-1", {
          name: "Enemy",
          spec: CombatUnitSpec.Mage_Frost,
          reaction: CombatUnitReaction.Hostile,
          spellCastEvents: [
            makeSpellCastEvent(
              POLYMORPH,
              CAST_AT,
              "player-1",
              "PlayerNelf",
              "enemy-1",
              "Enemy",
              0,
              getEnglishSpellName(POLYMORPH),
            ),
          ],
        }),
      ],
      combat as never,
    ).ccAvoidedInstances;
    expect(
      s0.map((a) => [a.avoidanceSpellName, a.avoidancePressedAfterS]),
    ).toEqual([["Transcendence: Transfer", 0.2]]);
  });

  it("a move that left no aura keeps its credit", () => {
    expect(
      avoided(TRANSFER, -1_000, undefined).map((a) => a.avoidanceSpellName),
    ).toEqual(["Transcendence: Transfer"]);
  });

  it("the judged instant is on the summary under the line's key — the one scan5/t547 reads", () => {
    // a credited line (Shadowmeld up at the hit); an uncredited one writes
    // none (codex -1b #2)
    const s = summary(SHADOWMELD, -1_000, 300);
    expect(summary(SHADOWMELD, -1_000, -200).mobilityAuraJudgeMs).toEqual({});
    // a Polymorph hits at its cast; the line would be dated 1:00
    expect(
      s.mobilityAuraJudgeMs?.[
        mobilityAuraJudgeKey("player-1", getEnglishSpellName(POLYMORPH), 60)
      ],
    ).toBe(CAST_AT);
  });

  it("an uncredited control in the same second leaves the credited one's instant (codex -1b #2)", () => {
    // two mages Polymorph the player 0.6 s apart; Shadowmeld is up for the
    // first (gone at +0.3 s), over for the second
    const mage = (id: string, at: number) =>
      makeUnit(id, {
        name: id,
        spec: CombatUnitSpec.Mage_Frost,
        reaction: CombatUnitReaction.Hostile,
        spellCastEvents: [
          makeSpellCastEvent(
            POLYMORPH,
            at,
            "player-1",
            "PlayerNelf",
            id,
            id,
            0,
            getEnglishSpellName(POLYMORPH),
          ),
        ],
      });
    const player = makeUnit("player-1", {
      name: "PlayerNelf",
      spec: CombatUnitSpec.Druid_Restoration,
      reaction: CombatUnitReaction.Friendly,
      spellCastEvents: [
        makeSpellCastEvent(
          SHADOWMELD,
          CAST_AT - 1_000,
          "0000000000000000",
          "nil",
          "player-1",
          "PlayerNelf",
          0,
          getEnglishSpellName(SHADOWMELD),
        ),
      ],
      auraEvents: [
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          SHADOWMELD,
          CAST_AT - 1_000,
          "player-1",
          "player-1",
          "BUFF",
        ),
        makeAuraEvent(
          LogEvent.SPELL_AURA_REMOVED,
          SHADOWMELD,
          CAST_AT + 300,
          "player-1",
          "player-1",
          "BUFF",
        ),
      ],
    });
    const s = analyzePlayerCCAndTrinket(
      player,
      [mage("enemy-1", CAST_AT + 200), mage("enemy-2", CAST_AT + 800)],
      combat as never,
    );
    expect(s.ccAvoidedInstances.map((a) => a.sourceName)).toEqual(["enemy-1"]);
    expect(
      s.mobilityAuraJudgeMs?.[
        mobilityAuraJudgeKey("player-1", getEnglishSpellName(POLYMORPH), 60)
      ],
    ).toBe(CAST_AT + 200);
  });

  it("a press after the hit keeps its pressed +N.Ns credit (ruling 2026-10-27)", () => {
    const after = avoided(SHADOWMELD, 400, 600);
    expect(after).toHaveLength(1);
    expect(after[0]!.avoidancePressedAfterS).toBe(0.4);
  });
});

describe("mobilityPressAura (T547)", () => {
  beforeAll(async () => {
    await ensureAnalysisData();
  });
  const own = (src: string | undefined) => src === "player-1";
  const press = (id: string, at: number) => ({
    spellId: id,
    logLine: { timestamp: at },
  });

  it("finds the aura by the press's id, or by the move's name on another id", () => {
    const steed = makeUnit("player-1", {
      spec: CombatUnitSpec.Paladin_Holy,
      auraEvents: [
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          DIVINE_STEED_AURA,
          CAST_AT + 10,
          "player-1",
          "player-1",
          "BUFF",
        ),
        makeAuraEvent(
          LogEvent.SPELL_AURA_REMOVED,
          DIVINE_STEED_AURA,
          CAST_AT + 3_010,
          "player-1",
          "player-1",
          "BUFF",
        ),
      ],
    });
    expect(getEnglishSpellName(DIVINE_STEED_AURA)).toMatch(/^Divine Steed/);
    expect(mobilityPressAura(steed, press(DIVINE_STEED, CAST_AT), own)).toEqual(
      { fromMs: CAST_AT + 10, untilMs: CAST_AT + 3_010 },
    );
  });

  it("reads a DB2 effect aura, not a name (codex -1 #2: Angelic Feather 121557)", () => {
    const u = makeUnit("player-1", {
      auraEvents: [
        // a same-prefix aura of another spell first: no reading of it
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          "371704",
          CAST_AT + 1,
          "player-1",
          "player-1",
          "BUFF",
        ),
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          "121557",
          CAST_AT + 2,
          "player-1",
          "player-1",
          "BUFF",
        ),
        makeAuraEvent(
          LogEvent.SPELL_AURA_REMOVED,
          "121557",
          CAST_AT + 4_002,
          "player-1",
          "player-1",
          "BUFF",
        ),
      ],
    });
    expect(mobilityPressAura(u, press("121536", CAST_AT), own)).toEqual({
      fromMs: CAST_AT + 2,
      untilMs: CAST_AT + 4_002,
    });
    expect(mobilityPressAura(u, press(HOVER, CAST_AT), own)).toBeUndefined();
  });

  it("ends at its own copy's REMOVED, after the application (codex -1 #1)", () => {
    const u = makeUnit("player-1", {
      auraEvents: [
        // an older run's REMOVED in the same ms, before the application
        makeAuraEvent(
          LogEvent.SPELL_AURA_REMOVED,
          SHADOWMELD,
          CAST_AT,
          "player-1",
          "player-1",
          "BUFF",
        ),
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          SHADOWMELD,
          CAST_AT,
          "player-1",
          "player-1",
          "BUFF",
        ),
        // another source's copy removed: not this one
        makeAuraEvent(
          LogEvent.SPELL_AURA_REMOVED,
          SHADOWMELD,
          CAST_AT + 300,
          "ally-2",
          "player-1",
          "BUFF",
        ),
        makeAuraEvent(
          LogEvent.SPELL_AURA_REMOVED,
          SHADOWMELD,
          CAST_AT + 8_000,
          "player-1",
          "player-1",
          "BUFF",
        ),
      ],
    });
    expect(mobilityPressAura(u, press(SHADOWMELD, CAST_AT), own)?.untilMs).toBe(
      CAST_AT + 8_000,
    );
  });

  it("with no REMOVED, its length runs from the last REFRESH (codex -1 #3)", () => {
    const u = makeUnit("player-1", {
      spec: CombatUnitSpec.Paladin_Holy,
      auraEvents: [
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          DIVINE_STEED_AURA,
          CAST_AT,
          "player-1",
          "player-1",
          "BUFF",
        ),
        makeAuraEvent(
          LogEvent.SPELL_AURA_REFRESH,
          DIVINE_STEED_AURA,
          CAST_AT + 2_000,
          "player-1",
          "player-1",
          "BUFF",
        ),
      ],
    });
    const r = mobilityPressAura(u, press(DIVINE_STEED, CAST_AT), own)!;
    expect(r.untilMs - (CAST_AT + 2_000)).toBeGreaterThan(0);
    expect(r.untilMs).toBeGreaterThan(CAST_AT + 2_000);
  });

  it("an application past the copy's end is a fresh copy (codex -1b #1)", () => {
    const steed = (second: boolean) =>
      makeUnit("player-1", {
        spec: CombatUnitSpec.Paladin_Holy,
        auraEvents: [
          makeAuraEvent(
            LogEvent.SPELL_AURA_APPLIED,
            DIVINE_STEED_AURA,
            CAST_AT,
            "player-1",
            "player-1",
            "BUFF",
          ),
          ...(second
            ? [
                makeAuraEvent(
                  LogEvent.SPELL_AURA_APPLIED,
                  DIVINE_STEED_AURA,
                  CAST_AT + 50_000,
                  "player-1",
                  "player-1",
                  "BUFF",
                ),
              ]
            : []),
        ],
      });
    const one = mobilityPressAura(
      steed(false),
      press(DIVINE_STEED, CAST_AT),
      own,
    )!;
    expect(one.untilMs).toBeLessThan(CAST_AT + 50_000);
    // a second press 50 s later does not move the first copy's end
    expect(
      mobilityPressAura(steed(true), press(DIVINE_STEED, CAST_AT), own),
    ).toEqual(one);
  });

  it("ignores an aura from someone else, or logged past the lead window", () => {
    const rows = (src: string, at: number) =>
      makeUnit("player-1", {
        auraEvents: [
          makeAuraEvent(
            LogEvent.SPELL_AURA_APPLIED,
            SHADOWMELD,
            at,
            src,
            "player-1",
            "BUFF",
          ),
        ],
      });
    expect(
      mobilityPressAura(
        rows("ally-2", CAST_AT),
        press(SHADOWMELD, CAST_AT),
        own,
      ),
    ).toBeUndefined();
    expect(
      mobilityPressAura(
        rows("player-1", CAST_AT + MOBILITY_AURA_LEAD_MS + 1),
        press(SHADOWMELD, CAST_AT),
        own,
      ),
    ).toBeUndefined();
  });
});
