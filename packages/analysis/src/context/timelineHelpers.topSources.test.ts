/**
 * `Top sources:` / `Top damage in final Ns:` labels (2026-09-15): a summon
 * that logs with NPC flags instead of Pet/Guardian (a Death Knight's ghoul,
 * 0xa28) bypassed the B24 `[pet]` relabel and printed its client-locale
 * name — the last CJK leak standing after the KILL ATTEMPTS / [ROOT] fixes
 * (9 of 309 prompts). Same rule as `actorLabel`: not a player, not ASCII →
 * `[pet]`; an ASCII summon keeps its name.
 */
import { CombatUnitReaction, LogEvent } from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import {
  damageEventLabel,
  getTopDamageSourcesInWindow,
  TOP_SOURCE_MIXED_SCHOOL_RE,
} from "./timelineHelpers";

const T0 = 1_000_000;
/** hostile NPC, straight from a zh-client log line (`"次级食尸鬼",0xa28`) */
const HOSTILE_NPC = 0xa28;
/** hostile player */
const HOSTILE_PLAYER = 0x548;

const hit = (srcUnitName: string, srcUnitFlags: number, amount: number) => ({
  logLine: { timestamp: T0 + 5_000 },
  effectiveAmount: -amount,
  srcUnitName,
  srcUnitFlags,
  spellId: "",
  spellName: "Death Order",
});

const victim = (damageIn: unknown[]) =>
  ({ reaction: CombatUnitReaction.Friendly, damageIn }) as never;

describe("getTopDamageSourcesInWindow — summon labels", () => {
  it("a localized NPC-flagged summon → [pet]; an ASCII one keeps its short name", () => {
    const out = getTopDamageSourcesInWindow(
      victim([
        hit("次级食尸鬼", HOSTILE_NPC, 107_000),
        hit("Earthgrab Totem-Illidan-US", HOSTILE_NPC, 50_000),
      ]),
      T0 + 10_000,
      10_000,
      3,
      new Map(),
      new Map(),
    );
    expect(out[0]).toBe("[pet] — Death Order (107k)");
    expect(out[1]).toBe("Earthgrab Totem — Death Order (50k)");
    expect(out.join("\n")).not.toMatch(/[一-鿿]/);
  });

  it("a player source resolves to its roster id, never the name", () => {
    const out = getTopDamageSourcesInWindow(
      victim([hit("Deathlord-Illidan-US", HOSTILE_PLAYER, 90_000)]),
      T0 + 10_000,
      10_000,
      3,
      new Map(),
      new Map([["Deathlord-Illidan-US", 4]]),
    );
    expect(out[0]).toBe("4 — Death Order (90k)");
  });
});

describe("getTopDamageSourcesInWindow — absorbed parts of hits (round 3 N13, b12b)", () => {
  it("a shield-eaten part joins its hit's line and is stated; a friendly attacker's absorb is not counted", () => {
    const dmg = {
      logLine: { timestamp: T0 + 5_000 },
      effectiveAmount: -43_000,
      srcUnitId: "Player-B",
      srcUnitName: "Boomy-Illidan-US",
      srcUnitFlags: HOSTILE_PLAYER,
      spellId: "78674",
      spellName: "Starsurge",
    };
    const absorb = (amt: number, flags: number) => ({
      timestamp: T0 + 5_000,
      absorbedAmount: amt,
      attackerId: "Player-B",
      attackSpellId: "78674",
      attackSpellName: "Starsurge",
      srcUnitFlags: flags,
      logLine: {
        timestamp: T0 + 5_000,
        parameters: ["Player-B", "Boomy-Illidan-US"],
      },
    });
    const unit = {
      id: "Player-V",
      reaction: CombatUnitReaction.Friendly,
      damageIn: [dmg],
      absorbsIn: [absorb(108_000, HOSTILE_PLAYER), absorb(50_000, 0x511)],
    } as never;
    const out = getTopDamageSourcesInWindow(
      unit,
      T0 + 10_000,
      10_000,
      3,
      new Map(),
      new Map([["Boomy-Illidan-US", 5]]),
    );
    expect(out).toEqual(["5 — Starsurge (151k; 108k of it absorbed)"]);
  });

  it("fact7 D54: the unit's own Tempered in Battle is moved health, not a source (7e7b1e51 0:28)", () => {
    const row = (
      spellId: string,
      spellName: string,
      amount: number,
      src: string,
      flags: number,
    ) => ({
      logLine: { timestamp: T0 + 5_000 },
      effectiveAmount: -amount,
      srcUnitId: src,
      srcUnitName: src,
      srcUnitFlags: flags,
      spellId,
      spellName,
    });
    const unit = {
      id: "Player-V",
      reaction: CombatUnitReaction.Friendly,
      damageIn: [
        row("469704", "Tempered in Battle", 79_000, "Player-V", 0x511),
        row("78674", "Starsurge", 43_000, "Boomy-Illidan-US", HOSTILE_PLAYER),
      ],
      absorbsIn: [],
    } as never;
    const out = getTopDamageSourcesInWindow(
      unit,
      T0 + 10_000,
      10_000,
      3,
      new Map(),
      new Map([["Boomy-Illidan-US", 5]]),
    );
    expect(out).toEqual(["5 — Starsurge (43k)"]);
  });

  it('FT-T02b: what Time Dilation only delayed is not "absorbed" — it is the deferred row when it lands', () => {
    const hit = {
      logLine: { timestamp: T0 + 5_000 },
      effectiveAmount: -60_000,
      srcUnitId: "Player-B",
      srcUnitName: "Boomy-Illidan-US",
      srcUnitFlags: HOSTILE_PLAYER,
      spellId: "78674",
      spellName: "Starsurge",
    };
    const delayed = {
      timestamp: T0 + 5_000,
      absorbedAmount: 60_000,
      spellId: "357170",
      spellName: "Time Dilation",
      attackerId: "Player-B",
      attackSpellId: "78674",
      attackSpellName: "Starsurge",
      srcUnitFlags: HOSTILE_PLAYER,
      logLine: {
        timestamp: T0 + 5_000,
        parameters: ["Player-B", "Boomy-Illidan-US"],
      },
    };
    const tick = {
      logLine: { timestamp: T0 + 7_000 },
      effectiveAmount: -20_000,
      srcUnitId: "Player-V",
      srcUnitName: "Victim-Illidan-US",
      srcUnitFlags: 0x511,
      spellId: "361029",
      spellName: "Time Dilation",
    };
    const unit = {
      id: "Player-V",
      reaction: CombatUnitReaction.Friendly,
      damageIn: [hit, tick],
      absorbsIn: [delayed],
    } as never;
    const out = getTopDamageSourcesInWindow(
      unit,
      T0 + 10_000,
      10_000,
      3,
      new Map(),
      new Map([["Boomy-Illidan-US", 5]]),
    );
    expect(out).toEqual([
      "5 — Starsurge (60k)",
      "deferred Time Dilation (own) (20k)",
    ]);
  });
});

// FT F22 (b): one ability is logged under several spell ids, and they do not
// all carry the same school tag — the list named one source + ability twice
// (312 of 20,847 lists on the 605-file capture).
describe("getTopDamageSourcesInWindow — one entry per ability of a source (FT F22)", () => {
  const dmg = (
    spellId: string,
    spellName: string,
    school: string,
    amount: number,
    src = "Player-R",
  ) => ({
    logLine: { timestamp: T0 + 5_000 },
    effectiveAmount: -amount,
    srcUnitId: src,
    srcUnitName: src === "Player-R" ? "Rogue-Illidan-US" : "Other-Illidan-US",
    srcUnitFlags: HOSTILE_PLAYER,
    spellId,
    spellName,
    spellSchoolId: school,
  });
  const ids = new Map([
    ["Rogue-Illidan-US", 4],
    ["Other-Illidan-US", 5],
  ]);
  // the callers' GUID → name map: an absorb row names its attacker by GUID only
  const names = new Map([["Player-R", "Rogue-Illidan-US"]]);
  const top = (unit: unknown) =>
    getTopDamageSourcesInWindow(
      unit as never,
      T0 + 10_000,
      10_000,
      3,
      new Map(),
      ids,
      undefined,
      names,
    );

  it("1b930c17: Eviscerate 196819 (Physical) + its Shadow half 328082 are one entry, both schools named, largest first", () => {
    const out = top({
      id: "Player-V",
      reaction: CombatUnitReaction.Friendly,
      damageIn: [
        dmg("196819", "Eviscerate", "0x1", 85_000),
        dmg("328082", "Eviscerate", "0x20", 69_000),
        dmg("999001", "Tempest", "0x8", 70_000, "Player-S"),
      ],
    });
    expect(out).toEqual([
      "4 — Eviscerate [Physical + Shadow] (154k)",
      "5 — Tempest [Nature] (70k)",
    ]);
    expect(
      TOP_SOURCE_MIXED_SCHOOL_RE.test(`Top sources: ${out.join(", ")}`),
    ).toBe(true);
    // the same ability from ANOTHER source stays its own entry
    const two = top({
      id: "Player-V",
      reaction: CombatUnitReaction.Friendly,
      damageIn: [
        dmg("196819", "Eviscerate", "0x1", 85_000),
        dmg("196819", "Eviscerate", "0x1", 60_000, "Player-S"),
      ],
    });
    expect(two).toEqual([
      "4 — Eviscerate [Physical] (85k)",
      "5 — Eviscerate [Physical] (60k)",
    ]);
    expect(
      TOP_SOURCE_MIXED_SCHOOL_RE.test(`Top sources: ${two.join(", ")}`),
    ).toBe(false);
  });

  it("f94a7604: The Hunt's impact absorbed whole (no damage row, no school) joins its DoT's entry", () => {
    const out = top({
      id: "Player-V",
      reaction: CombatUnitReaction.Friendly,
      damageIn: [dmg("370969", "The Hunt", "0x7c", 108_000)],
      absorbsIn: [
        {
          timestamp: T0 + 4_000,
          absorbedAmount: 116_000,
          attackerId: "Player-R",
          attackSpellId: "370966",
          attackSpellName: "The Hunt",
          srcUnitFlags: HOSTILE_PLAYER,
          logLine: { timestamp: T0 + 4_000, parameters: [] },
        },
      ],
    });
    expect(out).toEqual(["4 — The Hunt [Chaos] (224k; 116k of it absorbed)"]);
  });

  it("an ability under a different name is not folded in (Eviscerate (Coup de Grace))", () => {
    const out = top({
      id: "Player-V",
      reaction: CombatUnitReaction.Friendly,
      damageIn: [
        dmg("196819", "Eviscerate", "0x1", 85_000),
        dmg("999002", "Eviscerate (Coup de Grace)", "0x1", 75_000),
      ],
    });
    expect(out).toEqual([
      "4 — Eviscerate [Physical] (85k)",
      "4 — Eviscerate (Coup de Grace) [Physical] (75k)",
    ]);
  });
});

describe("getTopDamageSourcesInWindow — GH #225 B10 / B11 (pipeline T375)", () => {
  const T = 1_000_000;
  it("B10 (38f35d92 r0): an absorbed part takes its own row's charm state, not the last hit's label", () => {
    const rake = (ms: number, flags: number, amount: number) => ({
      logLine: { timestamp: T + ms },
      effectiveAmount: -amount,
      amount: -amount,
      srcUnitId: "Player-D",
      srcUnitName: "Kitty-Illidan-US",
      srcUnitFlags: flags,
      spellId: "155722",
      spellName: "Rake",
    });
    const absorb = (ms: number, amt: number) => ({
      timestamp: T + ms,
      absorbedAmount: amt,
      attackerId: "Player-D",
      attackSpellId: "155722",
      attackSpellName: "Rake",
      srcUnitFlags: HOSTILE_PLAYER,
      logLine: { timestamp: T + ms, parameters: [] },
    });
    const unit = {
      id: "Player-V",
      reaction: CombatUnitReaction.Friendly,
      // one tick under the charm (pet-typed player flags), the last hit
      damageIn: [
        rake(4_000, HOSTILE_PLAYER, 3_000),
        rake(6_000, 0x1112, 5_000),
      ],
      absorbsIn: [absorb(3_000, 31_000), absorb(8_000, 31_000)],
    } as never;
    expect(
      getTopDamageSourcesInWindow(
        unit,
        T + 10_000,
        10_000,
        3,
        new Map(),
        new Map([["Kitty-Illidan-US", 5]]),
      ),
    ).toEqual([
      "5 — Rake (65k; 62k of it absorbed)",
      "5 (mind-controlled) — Rake (5k)",
    ]);
  });

  it("B11 (95d4affb 6:16): a Blessing of Sacrifice split is the attacker's hit on the protected ally", () => {
    const priest = {
      id: "Player-S",
      damageIn: [
        {
          logLine: { timestamp: T + 5_000, event: LogEvent.SPELL_DAMAGE },
          effectiveAmount: -80_000,
          amount: -80_000,
          srcUnitId: "Player-B",
          srcUnitName: "Boomy-Illidan-US",
          srcUnitFlags: HOSTILE_PLAYER,
          spellId: "78674",
          spellName: "Starsurge",
        },
      ],
    };
    const paladin = {
      id: "Player-P",
      reaction: CombatUnitReaction.Friendly,
      absorbsIn: [],
      damageIn: [
        {
          logLine: { timestamp: T + 5_000, event: LogEvent.DAMAGE_SPLIT },
          effectiveAmount: -40_000,
          amount: -40_000,
          srcUnitId: "Player-S",
          srcUnitName: "Pri-Illidan-US",
          srcUnitFlags: 0x511,
          destUnitFlags: 0x512,
          spellId: "6940",
          spellName: "Blessing of Sacrifice",
        },
      ],
    } as never;
    const top = (unitById?: (id: string) => never) =>
      getTopDamageSourcesInWindow(
        paladin,
        T + 10_000,
        10_000,
        3,
        new Map(),
        new Map([["Boomy-Illidan-US", 5]]),
        undefined,
        undefined,
        undefined,
        unitById,
      );
    expect(
      top((id) =>
        id === "Player-S" ? (priest as never) : (undefined as never),
      ),
    ).toEqual(["5 — Starsurge (40k)"]);
    // no holder to read: the split stays out, as before
    expect(top()).toEqual([]);
  });

  // codex 85-tk-L7-T375-1 #2 (95d4affb lines 59311 / 59313 → 59317 / 59318):
  // two hits on the holder in one ms, two splits in the same order
  it("B11:同一毫秒两次命中各配自己的分摊行", () => {
    const hit = (spellId: string, spellName: string, amount: number) => ({
      logLine: { timestamp: T + 5_000, event: LogEvent.SPELL_DAMAGE },
      effectiveAmount: -amount,
      amount: -amount,
      srcUnitId: "Player-R",
      srcUnitName: "Ret-Illidan-US",
      srcUnitFlags: HOSTILE_PLAYER,
      spellId,
      spellName,
    });
    const split = (amount: number) => ({
      logLine: { timestamp: T + 5_000, event: LogEvent.DAMAGE_SPLIT },
      effectiveAmount: -amount,
      amount: -amount,
      srcUnitId: "Player-S",
      srcUnitName: "Pri-Illidan-US",
      srcUnitFlags: 0x511,
      destUnitFlags: 0x512,
      spellId: "6940",
      spellName: "Blessing of Sacrifice",
    });
    const priest = {
      id: "Player-S",
      damageIn: [
        hit("403695", "Truth's Wake", 1_306),
        hit("431380", "Dawnlight", 11_235),
      ],
    };
    const paladin = {
      id: "Player-P",
      reaction: CombatUnitReaction.Friendly,
      absorbsIn: [],
      damageIn: [split(559), split(4_814)],
    } as never;
    expect(
      getTopDamageSourcesInWindow(
        paladin,
        T + 10_000,
        10_000,
        3,
        new Map(),
        new Map([["Ret-Illidan-US", 4]]),
        undefined,
        undefined,
        undefined,
        (id) => (id === "Player-S" ? (priest as never) : undefined),
      ),
    ).toEqual(["4 — Dawnlight (5k)", "4 — Truth's Wake (1k)"]);
  });

  // codex 85-tk-L7-T375-2 #1 (90c01e7f r2 0:32): the split is counted in its
  // hit's own `absorbed` field — Windstrike Off-Hand 8,245 absorbed 2,061,
  // its split 2,061; the Flametongue Attack before it absorbed 93 (its own
  // split, logged earlier) and cannot have moved 2,061
  it("B11:分摊行配给 absorbed 字段装得下它的那次命中", () => {
    const hit = (
      ms: number,
      spellId: string,
      spellName: string,
      amount: number,
      absorbed: number,
    ) => ({
      logLine: { timestamp: T + ms, event: LogEvent.SPELL_DAMAGE },
      effectiveAmount: -amount,
      amount: -amount,
      absorbed,
      srcUnitId: "Player-R",
      srcUnitName: "Enh-Illidan-US",
      srcUnitFlags: HOSTILE_PLAYER,
      spellId,
      spellName,
    });
    const priest = {
      id: "Player-S",
      damageIn: [
        hit(4_917, "10444", "Flametongue Attack", 374, 93),
        hit(4_939, "115360", "Windstrike Off-Hand", 8_245, 2_061),
      ],
    };
    const paladin = {
      id: "Player-P",
      reaction: CombatUnitReaction.Friendly,
      absorbsIn: [],
      damageIn: [
        {
          logLine: { timestamp: T + 4_956, event: LogEvent.DAMAGE_SPLIT },
          effectiveAmount: -2_061,
          amount: -2_061,
          srcUnitId: "Player-S",
          srcUnitName: "Pri-Illidan-US",
          srcUnitFlags: 0x511,
          destUnitFlags: 0x512,
          spellId: "6940",
          spellName: "Blessing of Sacrifice",
        },
      ],
    } as never;
    expect(
      getTopDamageSourcesInWindow(
        paladin,
        T + 10_000,
        10_000,
        3,
        new Map(),
        new Map([["Enh-Illidan-US", 4]]),
        undefined,
        undefined,
        undefined,
        (id) => (id === "Player-S" ? (priest as never) : undefined),
      ),
    ).toEqual(["4 — Windstrike Off-Hand (2k)"]);
  });

  // codex 85-tk-L7-T375-3 #1 (2c832cac r6 line 87982): a hit's `absorbed` is
  // no bound — Psychic Link absorbed 11 (net of a −1,053 Fel Armor row) yet
  // moved 602; Void Volley after it absorbed 1,702 and moved 1,524. Neither
  // matches exactly, so the splits pair in order, as before
  // and #3 (lines 88216 / 88239): a split a shield ate whole still takes its
  // hit, so a later split does not
  it("B11:absorbed 字段不是上界;整段被吸收的分摊行也占掉它的命中", () => {
    const hit = (
      ms: number,
      spellId: string,
      spellName: string,
      amount: number,
      absorbed: number,
    ) => ({
      logLine: { timestamp: T + ms, event: LogEvent.SPELL_DAMAGE },
      effectiveAmount: -amount,
      amount: -amount,
      absorbed,
      srcUnitId: "Player-R",
      srcUnitName: "Sha-Illidan-US",
      srcUnitFlags: HOSTILE_PLAYER,
      spellId,
      spellName,
    });
    const split = (ms: number, amount: number, absorbed?: number) => ({
      logLine: { timestamp: T + ms, event: LogEvent.DAMAGE_SPLIT },
      effectiveAmount: -amount,
      amount: -amount,
      ...(absorbed ? { absorbed } : {}),
      srcUnitId: "Player-S",
      srcUnitName: "Lock-Illidan-US",
      srcUnitFlags: 0x511,
      destUnitFlags: 0x512,
      spellId: "6940",
      spellName: "Blessing of Sacrifice",
    });
    const top = (holderHits: unknown[], splits: unknown[]) =>
      getTopDamageSourcesInWindow(
        {
          id: "Player-P",
          reaction: CombatUnitReaction.Friendly,
          absorbsIn: [],
          damageIn: splits,
        } as never,
        T + 10_000,
        10_000,
        3,
        new Map(),
        new Map([["Sha-Illidan-US", 4]]),
        undefined,
        undefined,
        undefined,
        (id) =>
          id === "Player-S"
            ? ({ id: "Player-S", damageIn: holderHits } as never)
            : undefined,
      );
    expect(
      top(
        [
          hit(5_000, "999990001", "Psychic Link", 1_336, 11),
          hit(5_010, "999990002", "Void Volley", 3_379, 1_702),
        ],
        [split(5_020, 602), split(5_030, 1_524)],
      ),
    ).toEqual(["4 — Void Volley (2k)", "4 — Psychic Link (1k)"]);
    expect(
      top(
        [
          hit(5_000, "999990003", "Sunfire", 6_000, 1_954),
          hit(5_010, "999990004", "Starsurge", 4_000, 900),
        ],
        [split(5_020, 0, 1_954), split(5_030, 2_400)],
      ),
    ).toEqual(["4 — Starsurge (2k)"]);
  });

  // bundle C review 80-WSL-BWC-1 #3 / #4 (2c832cac r6 07:31:47.514 –
  // .549): a split's part a shield ate is its paired hit's, not an attack
  // named after the transfer; the pairing does not depend on where the
  // window opens
  it("B11:分摊行被吸收的部分归到配对的命中;配对与窗口起点无关", () => {
    const hit = (
      ms: number,
      spellId: string,
      spellName: string,
      amount: number,
      absorbed: number,
      lineIndex?: number,
    ) => ({
      logLine: { timestamp: T + ms, event: LogEvent.SPELL_DAMAGE, lineIndex },
      effectiveAmount: -amount,
      amount: -amount,
      absorbed,
      srcUnitId: "Player-R",
      srcUnitName: "Boomy-Illidan-US",
      srcUnitFlags: HOSTILE_PLAYER,
      spellId,
      spellName,
    });
    const split = (
      ms: number,
      amount: number,
      absorbed = 0,
      lineIndex?: number,
    ) => ({
      logLine: { timestamp: T + ms, event: LogEvent.DAMAGE_SPLIT, lineIndex },
      effectiveAmount: -amount,
      amount: -amount,
      ...(absorbed ? { absorbed } : {}),
      srcUnitId: "Player-S",
      srcUnitName: "Lock-Illidan-US",
      srcUnitFlags: 0x511,
      destUnitFlags: 0x512,
      spellId: "6940",
      spellName: "Blessing of Sacrifice",
    });
    const transferAbsorb = (ms: number, amt: number) => ({
      timestamp: T + ms,
      absorbedAmount: amt,
      attackerId: "Player-R",
      attackSpellId: "6940",
      attackSpellName: "Blessing of Sacrifice",
      srcUnitFlags: HOSTILE_PLAYER,
      logLine: { timestamp: T + ms, parameters: [] },
    });
    const top = (
      fromMs: number,
      holderHits: unknown[],
      splits: unknown[],
      absorbs: unknown[] = [],
    ) =>
      getTopDamageSourcesInWindow(
        {
          id: "Player-P",
          reaction: CombatUnitReaction.Friendly,
          absorbsIn: absorbs,
          damageIn: splits,
        } as never,
        T + 10_000,
        10_000 - fromMs,
        3,
        new Map(),
        new Map([["Boomy-Illidan-US", 5]]),
        undefined,
        undefined,
        undefined,
        (id) =>
          id === "Player-S"
            ? ({ id: "Player-S", damageIn: holderHits } as never)
            : undefined,
      );
    const hits = [
      hit(5_000, "999990003", "Sunfire", 6_000, 1_954),
      hit(5_021, "999990005", "Lunar Bolt", 8_942, 4_504),
    ];
    const splits = [split(5_014, 0, 1_954), split(5_049, 1_072, 2_961)];
    // #3: the 2,961 the paladin's shield ate is Lunar Bolt's
    expect(top(0, hits, splits, [transferAbsorb(5_049, 2_961)])).toEqual([
      "5 — Lunar Bolt (4k; 3k of it absorbed)",
    ]);
    // #4: a window opening between the two splits pairs the same way
    expect(top(5_024, hits, splits, [transferAbsorb(5_049, 2_961)])).toEqual([
      "5 — Lunar Bolt (4k; 3k of it absorbed)",
    ]);
    // review 85-tk-L7-T375-bwc-1 #1: one row per shield (2c832cac r6 line
    // 88199: 370 + 230 + 1,251), a tick before the split (1c534191 r1 .552 /
    // .553), one naming the unit itself as the attacker — all the split's
    const own = { ...transferAbsorb(5_049, 961), attackerId: "Player-P" };
    expect(
      top(0, hits, splits, [
        transferAbsorb(5_048, 1_000),
        transferAbsorb(5_048, 1_000),
        own,
      ]),
    ).toEqual(["5 — Lunar Bolt (4k; 3k of it absorbed)"]);
    // review 85-tk-L7-T375-bwc-2 #1: a claimed row a deferral aura took is
    // no shielding here (its damage is the "deferred …" row when it lands)
    expect(
      top(0, hits, splits, [
        { ...transferAbsorb(5_049, 2_961), spellId: "357170" },
      ]),
    ).toEqual(["5 — Lunar Bolt (1k)"]);
    // #2: a split just past the window still claims its in-window row
    expect(
      top(
        0,
        [hit(9_999, "999990005", "Lunar Bolt", 15_229, 15_229)],
        [split(10_001, 0, 15_229)],
        [transferAbsorb(10_000, 15_229)],
      ),
    ).toEqual(["5 — Lunar Bolt (15k; 15k of it absorbed)"]);
    // #3: same-ms rows in log order, whatever order the stream holds them
    const line = (a: ReturnType<typeof transferAbsorb>, lineIndex: number) => ({
      ...a,
      logLine: { ...a.logLine, lineIndex },
    });
    expect(
      top(
        0,
        [hit(5_000, "999990005", "Lunar Bolt", 15_229, 15_229, 3790)],
        [split(5_001, 0, 15_229, 3792)],
        [
          line(transferAbsorb(5_000, 15_229), 3791),
          line(transferAbsorb(5_000, 5_000), 3787),
        ],
      ),
    ).toEqual(["5 — Lunar Bolt (15k; 15k of it absorbed)"]);
    // a row under the transfer's id no split claims is no attack of its name
    expect(
      top(0, hits, splits, [
        transferAbsorb(5_049, 2_961),
        transferAbsorb(7_000, 50_000),
      ]),
    ).toEqual(["5 — Lunar Bolt (4k; 3k of it absorbed)"]);
  });

  // codex 85-tk-L7-T375-1 #10: a split with no attacker hit found is moved
  // damage — never formatted as a hit by its (charmed) holder
  it("B11:找不到攻击者的分摊行不当成持有者的命中", () => {
    const paladin = {
      id: "Player-P",
      reaction: CombatUnitReaction.Friendly,
      absorbsIn: [],
      damageIn: [
        {
          logLine: { timestamp: T + 5_000, event: LogEvent.DAMAGE_SPLIT },
          effectiveAmount: -3_000,
          amount: -3_000,
          srcUnitId: "Player-S",
          srcUnitName: "Pri-Illidan-US",
          srcUnitFlags: 0x1112,
          destUnitFlags: 0x512,
          spellId: "6940",
          spellName: "Blessing of Sacrifice",
        },
      ],
    } as never;
    expect(
      getTopDamageSourcesInWindow(
        paladin,
        T + 10_000,
        10_000,
        3,
        new Map([["Pri-Illidan-US", 2]]),
        new Map(),
        undefined,
        undefined,
        undefined,
        () => ({ id: "Player-S", damageIn: [] }) as never,
      ),
    ).toEqual([]);
  });
});

describe("R126 (GH #258 A9): Unstable Affliction's dispel backlash", () => {
  const ua = (spellId: string, amount: number) => ({
    logLine: { timestamp: T0 + 5_000 },
    effectiveAmount: -amount,
    srcUnitId: "Player-W",
    srcUnitName: "Warlock-Illidan-US",
    srcUnitFlags: HOSTILE_PLAYER,
    spellId,
    spellName: "Unstable Affliction",
  });
  it("196364 的伤害自成一项、仍算进总量;击杀标签也写成驱散反噬", () => {
    const ids = new Map([["Warlock-Illidan-US", 5]]);
    const out = getTopDamageSourcesInWindow(
      victim([ua("1259790", 183_000), ua("196364", 327_000)]),
      T0 + 10_000,
      10_000,
      3,
      new Map(),
      ids,
    );
    expect(out).toEqual([
      "5 — Unstable Affliction (dispel backlash) (327k)",
      "5 — Unstable Affliction (183k)",
    ]);
    expect(damageEventLabel(ua("196364", 1) as never, new Map(), ids)).toBe(
      "5 — Unstable Affliction (dispel backlash)",
    );
    expect(damageEventLabel(ua("1259790", 1) as never, new Map(), ids)).toBe(
      "5 — Unstable Affliction",
    );
  });

  it("自己驱散自己身上的 UA:反噬在 (own) 项里也单列(落地的、被自己盾吃掉的都算)", () => {
    // codex 85-tk-L2-T491-1 #1, ec7bd3f5 r0 0:55.590: the warlock's own
    // reflected UA dispelled, 61k DoT + 128k backlash read as one `(own)`
    const own = (spellId: string, amount: number) => ({
      ...ua(spellId, amount),
      srcUnitId: "Player-W",
      srcUnitFlags: 0x511,
    });
    const eaten = {
      timestamp: T0 + 6_000,
      absorbedAmount: 34_000,
      attackerId: "Player-W",
      attackSpellId: "196364",
      attackSpellName: "Unstable Affliction",
      srcUnitFlags: 0x511,
      logLine: { timestamp: T0 + 6_000, parameters: [] },
    };
    const unit = {
      id: "Player-W",
      reaction: CombatUnitReaction.Friendly,
      damageIn: [own("1259790", 61_000), own("196364", 94_000)],
      absorbsIn: [eaten],
    } as never;
    const out = getTopDamageSourcesInWindow(
      unit,
      T0 + 10_000,
      10_000,
      3,
      new Map(),
      new Map(),
    );
    expect(out).toEqual([
      "Unstable Affliction (dispel backlash) (own) (128k; 34k of it absorbed)",
      "Unstable Affliction (own) (61k)",
    ]);
  });
});
