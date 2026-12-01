/**
 * Pipeline T405 (GH #177.1): the 2026-08-18 Retribution hotfix reached EU
 * after its US instant. An EU log stated before 08-19 09:49 UTC reads the
 * hotfix's `before` side for every rule of it — Unbreakable Spirit 114154
 * and Sacrifice of the Just 384820 together (user ruling 2026-12-01).
 * 5c48e842 (EU, 08-18 18:54 UTC): Divine Protection recasts 63.3–69.1 s,
 * the pre-hotfix 30 % (90 × 0.7 = 63), where the post-hotfix 72 s was read.
 */
import { describe, expect, it } from "vitest";

import {
  HOTFIX_2026_08_18_EPOCH_MS,
  HOTFIX_2026_08_18_REGION_BANDS,
  logDatedNumberAt,
  logInstantOf,
  PATCH_1215_GOLIVE_EPOCH_MS,
} from "../src/utils/logEra";
import {
  DATED_COOLDOWN_VALUES,
  HOTFIX_2026_08_18_EPOCH_MS as REEXPORTED,
} from "../src/utils/talentModifiers";
import { unitLogInstant } from "../src/utils/talents";

const EU_BAND_END = Date.UTC(2026, 7, 19, 9, 49, 0);
const AT_5C48E842 = Date.UTC(2026, 7, 18, 18, 54, 0);
const unbreakable = DATED_COOLDOWN_VALUES["114154"]!.bySpec!["70"]!;
const sacrifice = DATED_COOLDOWN_VALUES["384820"]!.bySpec!["70"]!;
const stated = (ms: number, region?: string) =>
  logInstantOf({ logClockOffsetMs: 0, logRegion: region }, ms);

describe("08-18 热修欧服晚上线:欧服 08-19 09:49 UTC 前读热修前", () => {
  it("一个时刻、一张带;talentModifiers 的常量就是 logEra 的", () => {
    expect(REEXPORTED).toBe(HOTFIX_2026_08_18_EPOCH_MS);
    expect(HOTFIX_2026_08_18_REGION_BANDS).toEqual({ EU: EU_BAND_END });
    expect(unbreakable.cutoverEpochMs).toBe(HOTFIX_2026_08_18_EPOCH_MS);
    expect(sacrifice.cutoverEpochMs).toBe(HOTFIX_2026_08_18_EPOCH_MS);
  });

  it("5c48e842 那一刻:欧服两条规则都读热修前,美服读热修后,无地区照旧", () => {
    expect(logDatedNumberAt(unbreakable, stated(AT_5C48E842, "EU"))).toBe(30);
    expect(logDatedNumberAt(sacrifice, stated(AT_5C48E842, "EU"))).toBe(60);
    expect(logDatedNumberAt(unbreakable, stated(AT_5C48E842, "US"))).toBe(20);
    expect(logDatedNumberAt(sacrifice, stated(AT_5C48E842, "US"))).toBe(30);
    expect(logDatedNumberAt(unbreakable, stated(AT_5C48E842))).toBe(20);
  });

  it("欧服带终点:前一毫秒热修前,终点起热修后;按开局时刻判断", () => {
    expect(logDatedNumberAt(unbreakable, stated(EU_BAND_END - 1, "EU"))).toBe(
      30,
    );
    expect(logDatedNumberAt(unbreakable, stated(EU_BAND_END, "EU"))).toBe(20);
    expect(
      logDatedNumberAt(unbreakable, {
        statedMs: EU_BAND_END + 60_000,
        region: "EU",
        lobbyMs: EU_BAND_END - 60_000,
      }),
    ).toBe(30);
  });

  it("别的切换点不读这张带:12.1.5 的欧服带照旧取规则自己的带侧", () => {
    const other = {
      cutoverEpochMs: PATCH_1215_GOLIVE_EPOCH_MS,
      before: 1,
      since: 0,
    };
    // 12.1.5 band, no zoneBandTakes: the rule's uncertain side (since)
    expect(
      logDatedNumberAt(
        other,
        stated(PATCH_1215_GOLIVE_EPOCH_MS + 3_600_000, "EU"),
      ),
    ).toBe(0);
  });

  it("没有任何行的玩家:用本局自己的开局时刻定日期,地区带按大厅时刻", () => {
    // codex 85-tk-L10-T405-1 #4: 5c48e842's Retribution player with its
    // cast and aura rows emptied read 72 / 90 s
    const silent = {
      logClockOffsetMs: 0,
      logRegion: "EU",
      logLobbyStatedMs: AT_5C48E842,
      logStatedStartMs: AT_5C48E842 + 300_000,
      spellCastEvents: [],
      auraEvents: [],
    };
    expect(unitLogInstant(silent)).toEqual({
      statedMs: AT_5C48E842 + 300_000,
      region: "EU",
      lobbyMs: AT_5C48E842,
    });
    expect(logDatedNumberAt(unbreakable, unitLogInstant(silent))).toBe(30);
    expect(logDatedNumberAt(sacrifice, unitLogInstant(silent))).toBe(60);
    // a round opened past the band's end, its lobby before it: the lobby
    // decides the band (one side per lobby)
    expect(
      logDatedNumberAt(
        unbreakable,
        unitLogInstant({
          ...silent,
          logLobbyStatedMs: EU_BAND_END - 60_000,
          logStatedStartMs: EU_BAND_END + 120_000,
        }),
      ),
    ).toBe(30);
    // the match states no opening: still no date (the rule's uncertain side)
    const { logStatedStartMs: _o, ...noOpening } = silent;
    expect(unitLogInstant(noOpening)).toBeNaN();
    // a unit with rows keeps its own first row
    const row = { logLine: { timestamp: EU_BAND_END + 60_000 } };
    expect(
      logDatedNumberAt(
        unbreakable,
        unitLogInstant({ ...noOpening, logRegion: undefined, spellCastEvents: [row] }),
      ),
    ).toBe(20);
  });

  it("没有任何行的玩家、非地区规则:按本局开局时刻,不按大厅时刻(codex 85-tk-L2-T438-1 #3)", () => {
    // a US lobby opened 45+ min before 12.1.5's cutover, its round two after
    // the stated-zone band: the round's own date reads 12.1.5
    const lobby = PATCH_1215_GOLIVE_EPOCH_MS - 60_000;
    const round2 = PATCH_1215_GOLIVE_EPOCH_MS + 2 * 3_600_000;
    const rule = { cutoverEpochMs: PATCH_1215_GOLIVE_EPOCH_MS, before: 1, since: 0 };
    const u = {
      logClockOffsetMs: 0,
      logRegion: "US",
      logLobbyStatedMs: lobby,
      logStatedStartMs: round2,
      spellCastEvents: [],
      auraEvents: [],
    };
    expect(logDatedNumberAt(rule, unitLogInstant(u))).toBe(0);
  });
});
