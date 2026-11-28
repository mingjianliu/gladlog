/**
 * Pipeline T322: a spell a buff puts on a button after the kicked cast began
 * is not held by that kick's lock, so its success does not prove the lock
 * over.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { LogEvent } from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import { CURATED_ID_TABLES } from "../src/data/curatedIdRegistry";
import {
  isLockLateOverrideCast,
  KICKED_CAST_START_LOOKBACK_MS,
  kickedCastStartMs,
  lastOverrideBuffAppliedMs,
  LOCK_LATE_OVERRIDE_BUFFS,
} from "../src/utils/lockLateOverride";
import { makeAuraEvent, makeUnit } from "./ported/testHelpers";

const PID = "player-1";
const T0 = 1_000_000;
const VOID_SHIELD = "1253593";
const MASTER_THE_DARKNESS = "1253591";
const MIND_BLAST = "8092";
const FLASH_HEAL = "2061";
const BENEDICTION = "1262763";
const BENEDICTION_BUFF = "1262766";

const start = (spellId: string, atMs: number): any => ({
  logLine: { event: LogEvent.SPELL_CAST_START, timestamp: T0 + atMs },
  timestamp: T0 + atMs,
  spellId,
  srcUnitId: PID,
});
const buff = (event: LogEvent, spellId: string, atMs: number) =>
  makeAuraEvent(event, spellId, T0 + atMs, PID, PID, "BUFF");
const priest = (auraEvents: any[], castStartEvents: any[] = []) =>
  makeUnit(PID, { auraEvents, castStartEvents });
const kick = (atMs: number, interruptedSpellId: string) => ({
  atMs: T0 + atMs,
  interruptedSpellId,
});

describe("isLockLateOverrideCast — 打断之后才换上按钮的法术", () => {
  it("buff 在打断之后出现:锁内放出的 Void Shield 不受这次锁", () => {
    // corpus shape (605 set): Spell Lock on Mind Blast, Master the Darkness
    // 0.15 s later, Void Shield out 2.02 s into the 5 s lock
    const u = priest(
      [buff(LogEvent.SPELL_AURA_APPLIED, MASTER_THE_DARKNESS, 8_150)],
      [start(MIND_BLAST, 7_000)],
    );
    expect(
      isLockLateOverrideCast(
        u,
        VOID_SHIELD,
        T0 + 10_020,
        kick(8_000, MIND_BLAST),
      ),
    ).toBe(true);
  });

  it("buff 在被断读条开始之前就有:照常受锁", () => {
    const u = priest(
      [buff(LogEvent.SPELL_AURA_APPLIED, MASTER_THE_DARKNESS, 3_810)],
      [start(MIND_BLAST, 7_000)],
    );
    expect(
      isLockLateOverrideCast(
        u,
        VOID_SHIELD,
        T0 + 10_020,
        kick(8_000, MIND_BLAST),
      ),
    ).toBe(false);
  });

  it("buff 在被断的读条期间出现(Flash Heal 读条中得到 Benediction):不受锁", () => {
    // 605 set: Mind Freeze on Flash Heal, cast from −0.89 s, buff −0.37 s
    const u = priest(
      [buff(LogEvent.SPELL_AURA_APPLIED, BENEDICTION_BUFF, 7_630)],
      [start(FLASH_HEAL, 7_110)],
    );
    const k = kick(8_000, FLASH_HEAL);
    expect(kickedCastStartMs(u, FLASH_HEAL, k.atMs)).toBe(T0 + 7_110);
    expect(isLockLateOverrideCast(u, BENEDICTION, T0 + 9_330, k)).toBe(true);
  });

  it("只读施法之前最后一次 APPLIED;刷新不算;放出之后才来的 buff 不算", () => {
    const u = priest([
      buff(LogEvent.SPELL_AURA_APPLIED, MASTER_THE_DARKNESS, 2_000),
      buff(LogEvent.SPELL_AURA_REFRESH, MASTER_THE_DARKNESS, 8_500),
      buff(LogEvent.SPELL_AURA_APPLIED, MASTER_THE_DARKNESS, 11_000),
    ]);
    const k = kick(8_000, MIND_BLAST);
    expect(isLockLateOverrideCast(u, VOID_SHIELD, T0 + 10_000, k)).toBe(false);
    expect(isLockLateOverrideCast(u, VOID_SHIELD, T0 + 11_500, k)).toBe(true);
  });

  it("一直在身上的 buff 被重播(REMOVED 后同源 APPLIED):仍按最早那次算,照常受锁", () => {
    // corpus shape (12.1.5 set): Tempest's buff up before the kicked Hex
    // began, re-sent 0.5 s after the kick, Tempest out 0.5 s later
    // (Tempest is not in the table — its buff never came late; the reading
    // is the same for a spell that is)
    const TEMPEST = VOID_SHIELD;
    const TEMPEST_BUFF = MASTER_THE_DARKNESS;
    const HEX = "51514";
    const u = priest(
      [
        buff(LogEvent.SPELL_AURA_APPLIED, TEMPEST_BUFF, 1_000),
        buff(LogEvent.SPELL_AURA_REMOVED, TEMPEST_BUFF, 8_532),
        buff(LogEvent.SPELL_AURA_APPLIED, TEMPEST_BUFF, 8_532),
      ],
      [start(HEX, 7_089)],
    );
    expect(lastOverrideBuffAppliedMs(u, [TEMPEST_BUFF], T0 + 9_071)).toBe(
      T0 + 1_000,
    );
    expect(
      isLockLateOverrideCast(u, TEMPEST, T0 + 9_071, kick(8_000, HEX)),
    ).toBe(false);
    // a buff that ended and came back later is a new one
    const v = priest(
      [
        buff(LogEvent.SPELL_AURA_APPLIED, TEMPEST_BUFF, 1_000),
        buff(LogEvent.SPELL_AURA_REMOVED, TEMPEST_BUFF, 3_000),
        buff(LogEvent.SPELL_AURA_APPLIED, TEMPEST_BUFF, 8_532),
      ],
      [start(HEX, 7_089)],
    );
    expect(
      isLockLateOverrideCast(v, TEMPEST, T0 + 9_071, kick(8_000, HEX)),
    ).toBe(true);
  });

  it("表外的法术、别人身上的 buff、没有 buff 行:都不是", () => {
    const u = priest([
      buff(LogEvent.SPELL_AURA_APPLIED, MASTER_THE_DARKNESS, 8_150),
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        BENEDICTION_BUFF,
        T0 + 8_150,
        "mate-1",
        "mate-1",
        "BUFF",
      ),
    ]);
    const k = kick(8_000, MIND_BLAST);
    expect(isLockLateOverrideCast(u, MIND_BLAST, T0 + 10_000, k)).toBe(false);
    expect(isLockLateOverrideCast(u, BENEDICTION, T0 + 10_000, k)).toBe(false);
    expect(
      isLockLateOverrideCast(priest([]), VOID_SHIELD, T0 + 10_000, k),
    ).toBe(false);
  });

  it("被断读条的起点:最近一次同法术 START,回看有上限;引导没有 START 时就是打断本身", () => {
    const u = priest([], [start(MIND_BLAST, 1_000), start(MIND_BLAST, 7_000)]);
    expect(kickedCastStartMs(u, MIND_BLAST, T0 + 8_000)).toBe(T0 + 7_000);
    expect(kickedCastStartMs(u, FLASH_HEAL, T0 + 8_000)).toBe(T0 + 8_000);
    expect(
      kickedCastStartMs(
        u,
        MIND_BLAST,
        T0 + 7_000 + KICKED_CAST_START_LOOKBACK_MS + 1,
      ),
    ).toBe(T0 + 7_000 + KICKED_CAST_START_LOOKBACK_MS + 1);
  });

  it("引导法术被断:起点是它的那次按键(SUCCESS),同一毫秒得到的 buff 算之后", () => {
    // corpus shape (605 set): Ray of Frost pressed, `Comet Storm!` in the
    // same millisecond, the channel kicked 1.7 s later
    const RAY_OF_FROST = "205021";
    const COMET_STORM = "153595";
    const COMET_STORM_BUFF = "1247778";
    const success = (spellId: string, atMs: number): any => ({
      logLine: { event: LogEvent.SPELL_CAST_SUCCESS, timestamp: T0 + atMs },
      timestamp: T0 + atMs,
      spellId,
      srcUnitId: PID,
    });
    const u = makeUnit(PID, {
      auraEvents: [buff(LogEvent.SPELL_AURA_APPLIED, COMET_STORM_BUFF, 6_317)],
      spellCastEvents: [success(RAY_OF_FROST, 6_317)],
    });
    expect(kickedCastStartMs(u, RAY_OF_FROST, T0 + 8_000)).toBe(T0 + 6_317);
    expect(
      isLockLateOverrideCast(
        u,
        COMET_STORM,
        T0 + 9_996,
        kick(8_000, RAY_OF_FROST),
      ),
    ).toBe(true);
    // a spell that is not a channel has no such start: an earlier success
    // of it is a finished cast
    const v = makeUnit(PID, { spellCastEvents: [success(MIND_BLAST, 6_317)] });
    expect(kickedCastStartMs(v, MIND_BLAST, T0 + 8_000)).toBe(T0 + 8_000);
  });

  it("表登记在 curatedIdRegistry,法术和 buff 都在", () => {
    const table = CURATED_ID_TABLES.find(
      (t) => t.name === "LOCK_LATE_OVERRIDE_BUFFS",
    );
    expect(table).toBeDefined();
    const ids = table!.ids().map(String);
    for (const [spell, buffs] of Object.entries(LOCK_LATE_OVERRIDE_BUFFS)) {
      expect(ids).toContain(spell);
      for (const b of buffs) expect(ids).toContain(b);
    }
  });
});
