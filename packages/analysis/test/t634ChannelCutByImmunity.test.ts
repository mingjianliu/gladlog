/**
 * Pipeline T634 (GH #226.2, user ruling R188: `channel cut by X at m:ss`,
 * fact only; scope: both sides, DB2 channels and multi-hit flurries). The
 * case (T216): a Feral Frenzy pressed at 239.77 — two swipes hit, Divine
 * Shield up at 240.30, the last three swipes IMMUNE.
 */
import { LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { CHANNELED_SPELL_IDS } from "../src/data/channeledGenerated";
import { ensureAnalysisData } from "../src/data/ensure";
import {
  channelCutByImmunityTag,
  pressCutByImmunity,
} from "../src/utils/pressCutByImmunity";

const FF = "274837"; // Feral Frenzy
const DS = "642"; // Divine Shield
const T = 239_770;

const dmg = (ms: number, event = LogEvent.SPELL_DAMAGE, id = FF) => ({
  spellId: id,
  destUnitId: "V",
  timestamp: ms,
  logLine: { event, timestamp: ms },
});
const immune = (ms: number, event = LogEvent.SPELL_MISSED, id = FF) => ({
  ...dmg(ms, event, id),
  missType: "IMMUNE",
});
const auras = (appliedMs: number) => () => [
  {
    spellId: DS,
    logLine: { event: LogEvent.SPELL_AURA_APPLIED, timestamp: appliedMs },
  },
];

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("T634: a press an immunity cut mid-way", () => {
  it("Feral Frenzy: two swipes hit, Divine Shield went up, the rest IMMUNE", () => {
    const cut = pressCutByImmunity(
      FF,
      T,
      [T],
      [immune(240_380), immune(240_580), immune(240_780)],
      [dmg(239_980), dmg(240_180)],
      auras(240_300),
    );
    expect(cut).toEqual({
      destUnitId: "V",
      auraId: DS,
      atMs: 240_300,
      kind: "flurry",
    });
    expect(channelCutByImmunityTag("Divine Shield", 240.3)).toBe(
      " [channel cut by Divine Shield at 4:00]",
    );
  });

  it.each([
    ["198013", "198030"],
    ["452497", "198030"],
    ["113656", "117418"],
  ])("a channel cast %s is cut when a landed hit and a refusal use damage id %s", (castId, damageId) => {
    expect(pressCutByImmunity(
      castId, T, [T],
      [immune(T + 900, LogEvent.SPELL_MISSED, damageId)],
      [dmg(T + 400, LogEvent.SPELL_DAMAGE, damageId)],
      auras(T + 750),
    )).toMatchObject({ kind: "channel", auraId: DS, atMs: T + 750 });
  });

  it("Living Flame hits a unit once: a later refused bolt is Twin Flame's, no cut (codex 85-tk-L2-T634-1 #3, 67059a3e 2:48)", () => {
    const LF = "361469";
    const BOLT = "361500";
    expect(
      pressCutByImmunity(
        LF,
        168_869,
        [168_869],
        [immune(170_020, LogEvent.SPELL_MISSED, BOLT)],
        [dmg(168_981, LogEvent.SPELL_DAMAGE, BOLT)],
        () => [
          {
            spellId: "31224", // Cloak of Shadows
            logLine: { event: LogEvent.SPELL_AURA_APPLIED, timestamp: 169_885 },
          },
        ],
      ),
    ).toBeUndefined();
  });

  it("refused from the first hit: no cut (the refused tag says it)", () => {
    expect(
      pressCutByImmunity(
        FF,
        T,
        [T],
        [immune(239_980), immune(240_180)],
        [],
        auras(239_000),
      ),
    ).toBeUndefined();
  });

  it("the immunity was already up before the press: no cut", () => {
    expect(
      pressCutByImmunity(
        FF,
        T,
        [T],
        [immune(240_380)],
        [dmg(239_980)],
        auras(239_000),
      ),
    ).toBeUndefined();
  });

  it("a flurry's later periodic tick into the immunity is no cut", () => {
    expect(
      pressCutByImmunity(
        FF,
        T,
        [T],
        [immune(240_380, LogEvent.SPELL_PERIODIC_MISSED)],
        [dmg(239_980)],
        auras(240_300),
      ),
    ).toBeUndefined();
  });

  it("a DB2 channel: its periodic ticks count, over the channel window", () => {
    const ch = [...CHANNELED_SPELL_IDS][0]!;
    const cut = pressCutByImmunity(
      ch,
      T,
      [T],
      [immune(T + 3_500, LogEvent.SPELL_PERIODIC_MISSED, ch)],
      [dmg(T + 500, LogEvent.SPELL_PERIODIC_DAMAGE, ch)],
      auras(T + 3_000),
    );
    // a channel whose id an immunity of every school stops
    expect(cut?.kind).toBe("channel");
  });
});
