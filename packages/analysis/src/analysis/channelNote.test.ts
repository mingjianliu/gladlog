import {
  CombatUnitClass,
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "../../test/ported/testHelpers";
import {
  CHANNEL_NOTE_NO_OPENING,
  channelInterruptFacts,
  channelNote,
  type ChannelNoteFacts,
  channelNoteNamesInterrupt,
} from "./channelNote";
import { decisionReview } from "./decisionNotes";
import type { CandidateEvent } from "./types";

// Advice repair N2 (2026-12-28): a death's channel note states what the log
// shows about interrupting the channel instead of leaving all of it to
// "separate evidence".
const base: ChannelNoteFacts = {
  caster: "Enemy",
  spell: "Mind Flay",
  recipient: "Mate",
  atS: 148.507,
  beforeDeathS: 0.14300000000000068,
  interrupt: { name: "Wind Shear", confirmed: true },
  ownerBlocked: [],
  ownerBlockedWhole: false,
  openS: 0.143,
};
const TAIL =
  "Beyond what this note states, interruptibility, readiness, form, range, sight and freedom to act need separate evidence.";

describe("channelNote(死亡前的敌方引导备注)", () => {
  it("写出引导起手离死亡多久;有确认的打断且打得到时才提条件检查", () => {
    expect(channelNote(base)).toBe(
      `Enemy cast Mind Flay (channel) on Mate at 148.507s, 0.143s before the death. Check Wind Shear conditionally. ${TAIL}`,
    );
    expect(channelNoteNamesInterrupt(base)).toBe(true);
  });

  it("本人没有打断:明说没有,不提条件检查,也不留「另需证据」那句", () => {
    const f = { ...base, interrupt: "none" as const };
    expect(channelNote(f)).toBe(
      "Enemy cast Mind Flay (channel) on Mate at 148.507s, 0.143s before the death. You have no interrupt.",
    );
    expect(channelNoteNamesInterrupt(f)).toBe(false);
  });

  it("打断在宠物身上、本轮没见到:不说没有打断,留「另需证据」", () => {
    const note = channelNote({ ...base, interrupt: "unknown" });
    expect(note).not.toContain("no interrupt");
    expect(note).not.toContain("conditionally");
    expect(note.endsWith(TAIL)).toBe(true);
  });

  it("施法者从起手到死亡一直免打断:写出原因,不提条件检查", () => {
    const f = {
      ...base,
      casterImmune: {
        reason: "Obsidian Mettle + Obsidian Scales",
        leftS: 0.143,
        whole: true,
      },
      openS: 0,
    };
    const note = channelNote(f);
    expect(note).toContain(
      "Enemy was interrupt-immune from that cast until the death (Obsidian Mettle + Obsidian Scales). No moment of the channel was open to Wind Shear.",
    );
    expect(note).not.toContain("conditionally");
    expect(note.endsWith(TAIL)).toBe(true);
    expect(channelNoteNamesInterrupt(f)).toBe(false);
  });

  it("免打断只盖住开头:写出还剩多久,后面那段照常提条件检查", () => {
    const f = {
      ...base,
      beforeDeathS: 2,
      casterImmune: { reason: "Unending Resolve", leftS: 0.1, whole: false },
      openS: 1.9,
    };
    const note = channelNote(f);
    expect(note).toContain(
      "Enemy was interrupt-immune at that cast and for 0.1s after it (Unending Resolve).",
    );
    expect(note).toContain("Check Wind Shear conditionally.");
    expect(channelNoteNamesInterrupt(f)).toBe(true);
  });

  it("打断被挡住的时段按时间顺序逐段写出,带原因;没盖满就仍提条件检查", () => {
    const f = {
      ...base,
      ownerBlocked: [
        { fromS: 148.507, toS: 148.55, spell: "Psychic Scream" },
        { fromS: 148.6, toS: 148.65, spell: "Hammer of Justice" },
      ],
    };
    const note = channelNote(f);
    expect(note).toContain(
      "You could not use Wind Shear from 148.507s to 148.55s (Psychic Scream), from 148.6s to 148.65s (Hammer of Justice).",
    );
    expect(note).toContain("Check Wind Shear conditionally.");
  });

  it("打断从起手到死亡一直被挡住:一句说完,不提条件检查", () => {
    const f = {
      ...base,
      ownerBlocked: [
        { fromS: 148.507, toS: 148.6, spell: "Psychic Scream" },
        { fromS: 148.59, toS: 148.65, spell: "Hammer of Justice" },
      ],
      ownerBlockedWhole: true,
      openS: 0,
    };
    const note = channelNote(f);
    expect(note).toContain(
      "You could not use Wind Shear from that cast until the death (Psychic Scream, Hammer of Justice). No moment of the channel was open to Wind Shear.",
    );
    expect(note).not.toContain("conditionally");
    expect(channelNoteNamesInterrupt(f)).toBe(false);
  });

  it("引导在死亡前就结束:写出结束时刻,「一直」说到引导结束", () => {
    const note = channelNote({
      ...base,
      beforeDeathS: 4,
      endedAtS: 150,
      ownerBlocked: [{ fromS: 148.507, toS: 150, spell: "Psychic Scream" }],
      ownerBlockedWhole: true,
      openS: 0,
    });
    expect(note).toContain("4s before the death; the channel ended at 150s.");
    expect(note).toContain(
      "You could not use Wind Shear from that cast until the channel ended (Psychic Scream).",
    );
  });

  it("免打断和被控各盖一段、合起来盖满:写明没有空档,不提条件检查(复核第 2 轮)", () => {
    const f = {
      ...base,
      beforeDeathS: 2,
      casterImmune: { reason: "Unending Resolve", leftS: 1, whole: false },
      ownerBlocked: [
        { fromS: 149.407, toS: 150.507, spell: "Hammer of Justice" },
      ],
      openS: 0,
    };
    const note = channelNote(f);
    expect(note).toContain("No moment of the channel was open to Wind Shear.");
    expect(note).not.toContain("conditionally");
    expect(channelNoteNamesInterrupt(f)).toBe(false);
  });

  it("解除时刻是按官方时长推的:写明没有移除行", () => {
    const note = channelNote({
      ...base,
      beforeDeathS: 2,
      ownerBlocked: [
        {
          fromS: 148.507,
          toS: 149.507,
          spell: "Hammer of Justice",
          assumedEnd: true,
        },
      ],
      openS: 1,
    });
    expect(note).toContain(
      "from 148.507s to 149.507s (Hammer of Justice — no removal logged, its official length assumed).",
    );
  });

  it("解除时刻是行动栈推出来的:不说成官方时长,也不说成量到的", () => {
    const note = channelNote({
      ...base,
      beforeDeathS: 2,
      ownerBlocked: [
        { fromS: 148.507, toS: 149.507, spell: "Hammer of Justice", workedOutEnd: true },
      ],
      openS: 1,
    });
    expect(note).toContain(
      "from 148.507s to 149.507s (Hammer of Justice — that end is worked out, no removal logged at it).",
    );
  });

  it("引导在起手那一毫秒就结束:没有机会,不提条件检查", () => {
    const f = { ...base, beforeDeathS: 2, endedAtS: 148.507, openS: 0 };
    const note = channelNote(f);
    expect(note).toContain("; the channel ended in the millisecond it began.");
    expect(note).toContain("No moment of the channel was open to Wind Shear.");
    expect(channelNoteNamesInterrupt(f)).toBe(false);
  });

  it("天赋树上有、日志没确认的打断:不点名检查,仍留「另需证据」", () => {
    const f = { ...base, interrupt: { name: "Rebuke", confirmed: false } };
    const note = channelNote(f);
    expect(note).not.toContain("Check Rebuke");
    expect(note).not.toContain("no interrupt");
    expect(note.endsWith(TAIL)).toBe(true);
  });

  it("最终检查那条:备注是死亡的证据,不是要求讨论打断", () => {
    const event = {
      id: "death:x:1",
      type: "death",
      t: 1,
      unitNames: ["Mate"],
      facts: { unit: "Mate" },
      decisionNotes: [channelNote(base)],
      decisionEvidence: [
        {
          kind: "channel",
          caster: "Enemy",
          recipient: "Mate",
          spellId: "15407",
          atS: 148.507,
        },
      ],
    } as unknown as CandidateEvent;
    const text = decisionReview([event]).join("\n");
    expect(text).toContain("not a request to discuss an interrupt");
    expect(text).toContain("you have no interrupt");
    expect(text).toContain("until the channel ended or the death");
    // the final check reads the note's own sentence
    expect(text).toContain(CHANNEL_NOTE_NO_OPENING.toLowerCase());
    expect(text).not.toContain("Discuss the named channel");
  });
});

// Independent review of N2, round 1 (2026-12-28): the facts, on synthetic
// rounds. Times are ms from the round's start (0).
describe("channelInterruptFacts(引导备注里的事实)", () => {
  const CAST = 10_000,
    DEATH = 12_000;
  const enemy = (auras: unknown[] = []) =>
    makeUnit("enemy-1", {
      reaction: CombatUnitReaction.Hostile,
      class: CombatUnitClass.Priest,
      spec: CombatUnitSpec.Priest_Shadow,
      info: {},
      auraEvents: auras as never[],
    });
  const applied = (id: string, t: number, dest = "player-1", src = "enemy-1") =>
    makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, id, t, src, dest);
  const removed = (id: string, t: number, dest = "player-1", src = "enemy-1") =>
    makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, id, t, src, dest);
  const rogue = (auras: unknown[]) =>
    makeUnit("player-1", {
      class: CombatUnitClass.Rogue,
      spec: CombatUnitSpec.Rogue_Assassination,
      info: {},
      auraEvents: auras as never[],
    });
  const mage = (auras: unknown[] = []) =>
    makeUnit("player-1", {
      class: CombatUnitClass.Mage,
      spec: CombatUnitSpec.Mage_Frost,
      info: {},
      auraEvents: auras as never[],
    });
  const run = (
    owner: ReturnType<typeof makeUnit>,
    foe = enemy(),
    extra: ReturnType<typeof makeUnit>[] = [],
    channelEnd = DEATH,
    endTime = 12_500,
  ) =>
    channelInterruptFacts(
      {
        startTime: 0,
        endTime,
        units: Object.fromEntries([owner, foe, ...extra].map((u) => [u.id, u])),
      },
      owner,
      foe,
      CAST,
      channelEnd,
      DEATH,
    );

  it("控制没有移除行:时段只写到死亡,不印 Infinity,也不印推算的结束", () => {
    const f = run(rogue([applied("203123", 9_500)]));
    expect(f.ownerBlocked).toEqual([{ fromS: 10, toS: 12, spell: "Maim" }]);
    expect(f.ownerBlockedWhole).toBe(true);
    expect(JSON.stringify(f)).not.toContain("null");
  });

  it("沉默挡不住物理打断(脚踢),挡得住法术打断(法术反制)", () => {
    const silence = [applied("47476", 9_500), removed("47476", 12_200)];
    const kick = run(rogue(silence));
    expect(kick.interrupt).toEqual({ name: "Kick", confirmed: true });
    expect(kick.ownerBlocked).toEqual([]);
    expect(channelNoteNamesInterrupt(kick)).toBe(true);
    const cs = run(mage(silence));
    expect(cs.ownerBlocked).toEqual([
      { fromS: 10, toS: 12, spell: "Strangulate" },
    ]);
    expect(channelNoteNamesInterrupt(cs)).toBe(false);
  });

  it("两段硬控首尾相接盖满引导:不再点名检查打断", () => {
    const f = run(
      rogue([
        applied("8122", 9_800),
        removed("8122", 11_100),
        applied("853", 11_000),
        removed("853", 12_200),
      ]),
    );
    expect(f.ownerBlocked.map((b) => b.spell)).toEqual([
      "Psychic Scream",
      "Hammer of Justice",
    ]);
    expect(f.ownerBlockedWhole).toBe(true);
    expect(channelNoteNamesInterrupt(f)).toBe(false);
  });

  it("控制只盖住一段:留下的空档仍可提条件检查;引导早结束就只读到结束", () => {
    const part = run(rogue([applied("8122", 9_800), removed("8122", 11_100)]));
    expect(part.ownerBlocked).toEqual([
      { fromS: 10, toS: 11.1, spell: "Psychic Scream" },
    ]);
    expect(part.ownerBlockedWhole).toBe(false);
    expect(channelNoteNamesInterrupt(part)).toBe(true);
    const ended = run(
      rogue([applied("8122", 9_800), removed("8122", 11_100)]),
      enemy(),
      [],
      11_000,
    );
    expect(ended.endedAtS).toBe(11);
    expect(ended.ownerBlocked).toEqual([
      { fromS: 10, toS: 11, spell: "Psychic Scream" },
    ]);
    expect(ended.ownerBlockedWhole).toBe(true);
  });

  it("起手时免打断、0.1 秒后结束:记下还剩多久,后面那段仍可提条件检查", () => {
    const foe = enemy([
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        "104773",
        9_000,
        "enemy-1",
        "enemy-1",
        "BUFF",
      ),
      makeAuraEvent(
        LogEvent.SPELL_AURA_REMOVED,
        "104773",
        10_100,
        "enemy-1",
        "enemy-1",
        "BUFF",
      ),
    ]);
    const f = run(mage(), foe);
    expect(f.casterImmune).toMatchObject({ leftS: 0.1, whole: false });
    expect(channelNoteNamesInterrupt(f)).toBe(true);
  });

  it("术士:自己按过法术封锁就是确认的打断;只有宠物、本轮没用过就是不知道,不说没有", () => {
    const lock = (casts: unknown[] = []) =>
      makeUnit("player-1", {
        class: CombatUnitClass.Warlock,
        spec: CombatUnitSpec.Warlock_Affliction,
        info: {},
        spellCastEvents: casts as never[],
      });
    const pressed = run(lock([makeSpellCastEvent("132409", 1_000, "enemy-1")]));
    expect(pressed.interrupt).toMatchObject({ confirmed: true });
    const quiet = run(lock());
    expect(quiet.interrupt).toBe("unknown");
  });

  it("免打断 11.0 秒结束、制裁 10.9 秒起到死亡:合起来没有空档(复核第 2 轮)", () => {
    const buff = (e: LogEvent, id: string, t: number) =>
      makeAuraEvent(e, id, t, "enemy-1", "enemy-1", "BUFF");
    const f = run(
      rogue([applied("853", 10_900), removed("853", 13_000)]),
      enemy([
        buff(LogEvent.SPELL_AURA_APPLIED, "104773", 9_000),
        buff(LogEvent.SPELL_AURA_REMOVED, "104773", 11_000),
      ]),
    );
    expect(f.casterImmune).toMatchObject({ leftS: 1, whole: false });
    expect(f.ownerBlockedWhole).toBe(false);
    expect(f.openS).toBe(0);
    expect(channelNoteNamesInterrupt(f)).toBe(false);
  });

  it("制裁 6 秒上身、没有移除行:11 秒那个结束是推的,标出来;有移除行的不标", () => {
    const assumed = run(rogue([applied("853", 6_000)]));
    expect(assumed.ownerBlocked).toEqual([
      { fromS: 10, toS: 11, spell: "Hammer of Justice", assumedEnd: true },
    ]);
    expect(assumed.openS).toBe(1);
    const logged = run(rogue([applied("853", 6_000), removed("853", 11_000)]));
    expect(logged.ownerBlocked).toEqual([
      { fromS: 10, toS: 11, spell: "Hammer of Justice" },
    ]);
  });

  it("引导在起手那一毫秒结束:机会是空的,后面的控制不算进来", () => {
    const f = run(
      rogue([applied("853", 10_500), removed("853", 12_200)]),
      enemy(),
      [],
      CAST,
    );
    expect(f.endedAtS).toBe(10);
    expect(f.ownerBlocked).toEqual([]);
    expect(f.openS).toBe(0);
    expect(channelNoteNamesInterrupt(f)).toBe(false);
  });

  it("两段免打断首尾相接:原因两段都写,时长是连起来的", () => {
    const buff = (e: LogEvent, id: string, t: number) =>
      makeAuraEvent(e, id, t, "enemy-1", "enemy-1", "BUFF");
    const f = run(
      mage(),
      enemy([
        buff(LogEvent.SPELL_AURA_APPLIED, "104773", 9_000),
        buff(LogEvent.SPELL_AURA_REMOVED, "104773", 11_000),
        buff(LogEvent.SPELL_AURA_APPLIED, "377362", 10_800),
        buff(LogEvent.SPELL_AURA_REMOVED, "377362", 14_000),
      ]),
    );
    expect(f.casterImmune?.whole).toBe(true);
    expect(f.casterImmune?.reason).toMatch(/^Unending Resolve, then /);
    expect(f.openS).toBe(0);
  });

  it("起手后才生效的免打断也算进空档:制裁 9–11 秒、不灭决心 10.8 秒起,没有空档(复核第 3 轮)", () => {
    const buff = (e: LogEvent, id: string, t: number) =>
      makeAuraEvent(e, id, t, "enemy-1", "enemy-1", "BUFF");
    const f = run(
      rogue([applied("853", 9_000), removed("853", 11_000)]),
      enemy([
        buff(LogEvent.SPELL_AURA_APPLIED, "104773", 10_800),
        buff(LogEvent.SPELL_AURA_REMOVED, "104773", 14_000),
      ]),
    );
    expect(f.casterImmune).toBeUndefined();
    expect(f.casterImmuneLater).toEqual([
      { fromS: 10.8, toS: 12, reason: "Unending Resolve" },
    ]);
    expect(f.openS).toBe(0);
    expect(channelNoteNamesInterrupt(f)).toBe(false);
    const note = channelNote({
      caster: "Enemy",
      spell: "Drain Life",
      recipient: "Mate",
      atS: 10,
      beforeDeathS: 2,
      ...f,
    });
    expect(note).toContain(
      "Enemy was interrupt-immune from 10.8s to 12s (Unending Resolve).",
    );
    expect(note).toContain("No moment of the channel was open to Kick.");
  });

  it("引导结束之后才上的免打断不算原因,也不算时长", () => {
    const buff = (e: LogEvent, id: string, t: number) =>
      makeAuraEvent(e, id, t, "enemy-1", "enemy-1", "BUFF");
    const f = run(
      mage(),
      enemy([
        buff(LogEvent.SPELL_AURA_APPLIED, "104773", 9_000),
        buff(LogEvent.SPELL_AURA_REMOVED, "104773", 11_000),
        buff(LogEvent.SPELL_AURA_APPLIED, "377362", 10_800),
        buff(LogEvent.SPELL_AURA_REMOVED, "377362", 14_000),
      ]),
      [],
      10_500,
    );
    expect(f.casterImmune).toEqual({
      reason: "Unending Resolve",
      leftS: 0.5,
      whole: true,
    });
    expect(f.casterImmuneLater).toBeUndefined();
  });

  it("另一个施法者的移除行不能替没有移除行的那次作证;同一毫秒上下的控制不成段", () => {
    const twoPaladins = run(
      rogue([
        applied("853", 6_000, "player-1", "enemy-2"),
        applied("853", 9_900, "player-1", "enemy-1"),
        removed("853", 10_999, "player-1", "enemy-1"),
      ]),
      enemy(),
      [
        makeUnit("enemy-2", {
          reaction: CombatUnitReaction.Hostile,
          class: CombatUnitClass.Paladin,
          info: {},
        }),
      ],
    );
    expect(twoPaladins.ownerBlocked.find((b) => b.toS === 11)?.assumedEnd).toBe(
      true,
    );
    expect(
      twoPaladins.ownerBlocked.find((b) => b.toS === 10.999)?.assumedEnd,
    ).toBeUndefined();
    const sameMs = run(rogue([applied("853", 11_000), removed("853", 11_000)]));
    expect(sameMs.ownerBlocked).toEqual([]);
    expect(sameMs.openS).toBe(2);
  });

  it("免打断没有移除行、按官方时长在引导中途结束:标出是推的;有移除行的不标(复核第 4 轮)", () => {
    const buff = (e: LogEvent, id: string, t: number) =>
      makeAuraEvent(e, id, t, "enemy-1", "enemy-1", "BUFF");
    const run15 = (auras: unknown[]) =>
      channelInterruptFacts(
        {
          startTime: 0,
          endTime: 20_000,
          units: { "player-1": mage(), "enemy-1": enemy(auras) },
        },
        mage(),
        enemy(auras),
        CAST,
        15_000,
        15_000,
      );
    const assumed = run15([
      buff(LogEvent.SPELL_AURA_APPLIED, "377362", 10_300),
    ]);
    expect(assumed.casterImmuneLater).toHaveLength(1);
    expect(assumed.casterImmuneLater![0]!.assumedEndOf).toBe(
      assumed.casterImmuneLater![0]!.reason,
    );
    const endS = assumed.casterImmuneLater![0]!.toS;
    expect(endS).toBeLessThan(15);
    const logged = run15([
      buff(LogEvent.SPELL_AURA_APPLIED, "377362", 10_300),
      buff(LogEvent.SPELL_AURA_REMOVED, "377362", endS * 1000),
    ]);
    expect(logged.casterImmuneLater).toEqual([
      { fromS: 10.3, toS: endS, reason: assumed.casterImmuneLater![0]!.reason },
    ]);
    const note = channelNote({
      caster: "Enemy",
      spell: "Drain Life",
      recipient: "Mate",
      atS: 10,
      beforeDeathS: 5,
      ...assumed,
    });
    expect(note).toContain(
      "— no removal logged, its official length assumed).",
    );
  });

  it("两个免打断连成一段、结束时刻是先列的那个推出来的:注明缺移除行的是哪个(复核第 5 轮)", () => {
    const buff = (e: LogEvent, id: string, t: number) =>
      makeAuraEvent(e, id, t, "enemy-1", "enemy-1", "BUFF");
    // Unending Resolve 5.1 s → 13.1 s with no removal row (8 s official);
    // Precognition 8.8 s → 12.8 s, removal logged. Channel 10 s → 14 s.
    const auras = [
      buff(LogEvent.SPELL_AURA_APPLIED, "104773", 5_100),
      buff(LogEvent.SPELL_AURA_APPLIED, "377362", 8_800),
      buff(LogEvent.SPELL_AURA_REMOVED, "377362", 12_800),
    ];
    const facts = channelInterruptFacts(
      {
        startTime: 0,
        endTime: 20_000,
        units: { "player-1": mage(), "enemy-1": enemy(auras) },
      },
      mage(),
      enemy(auras),
      CAST,
      14_000,
      14_000,
    );
    expect(facts.casterImmune).toEqual({
      reason: "Unending Resolve, then Precognition",
      leftS: 3.1,
      whole: false,
      assumedEndOf: "Unending Resolve",
    });
    const note = channelNote({
      caster: "Enemy",
      spell: "Drain Life",
      recipient: "Mate",
      atS: 10,
      beforeDeathS: 4,
      ...facts,
    });
    expect(note).toContain(
      "(Unending Resolve, then Precognition — no removal of Unending Resolve logged, its official length assumed).",
    );
    // the later-stretch path prints the same qualification
    expect(
      channelNote({
        caster: "Enemy",
        spell: "Drain Life",
        recipient: "Mate",
        atS: 10,
        beforeDeathS: 4,
        interrupt: { name: "Counterspell", confirmed: true },
        casterImmuneLater: [
          {
            fromS: 11,
            toS: 13.1,
            reason: "Unending Resolve, then Precognition",
            assumedEndOf: "Unending Resolve",
          },
        ],
        ownerBlocked: [],
        ownerBlockedWhole: false,
        openS: 1.9,
      }),
    ).toContain(
      "from 11s to 13.1s (Unending Resolve, then Precognition — no removal of Unending Resolve logged, its official length assumed)",
    );
  });

  it("没有打断的专精(神圣牧师):明确是没有", () => {
    const f = run(
      makeUnit("player-1", {
        class: CombatUnitClass.Priest,
        spec: CombatUnitSpec.Priest_Holy,
        info: {},
      }),
    );
    expect(f.interrupt).toBe("none");
    expect(f.ownerBlocked).toEqual([]);
  });
});
