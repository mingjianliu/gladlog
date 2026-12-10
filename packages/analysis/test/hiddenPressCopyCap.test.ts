/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * T550 (GH #268 E4, 04941e19 D3): a press made while its holder was unseen
 * is dated at the batch that re-stated the holder's own aura — unless the
 * same caster's copy of that aura on an ally, earlier inside the aura's
 * life, shows the press sooner (`sameCasterCopyCapMs`).
 */
import { LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import {
  hiddenPressMs,
  hiddenPressReadings,
  sameCasterCopyCapMs,
} from "../src/utils/hiddenPress";

const T0 = 1_000_000;
const EVASION = "5277";
const BATCH_MS = T0 + 70_516;

const row = (
  event: LogEvent,
  id: string,
  ms: number,
  src: string,
  dest: string,
): any => ({
  spellId: id,
  spellName: id,
  srcUnitId: src,
  destUnitId: dest,
  timestamp: ms,
  logLine: { event, timestamp: ms },
});
/** the re-stating batch: 30 APPLIED rows on the rogue in one ms */
const batch = (): any[] => [
  ...Array.from({ length: 29 }, (_, i) =>
    row(
      LogEvent.SPELL_AURA_APPLIED,
      String(900_000 + i),
      BATCH_MS,
      "x",
      "rogue",
    ),
  ),
  row(LogEvent.SPELL_AURA_APPLIED, EVASION, BATCH_MS, "rogue", "rogue"),
];
const rogue = (
  extra: { auraEvents?: any[]; actionOut?: any[]; casts?: any[] } = {},
): any => ({
  id: "rogue",
  name: "rogue",
  auraEvents: [...(extra.auraEvents ?? []), ...batch()],
  actionOut: extra.actionOut ?? [],
  spellCastEvents: extra.casts ?? [],
});
const copyOnAlly = (ms: number, src = "rogue") =>
  row(LogEvent.SPELL_AURA_APPLIED, EVASION, ms, src, "ally");

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("hidden press capped by the caster's own copy on an ally (T550)", () => {
  it("dates the press at the copy, the batch stays the batch", () => {
    const u = rogue({ actionOut: [copyOnAlly(BATCH_MS - 3_350)] });
    expect(hiddenPressReadings(u, EVASION, T0)).toEqual([
      { batchMs: BATCH_MS, pressMs: BATCH_MS - 3_350 },
    ]);
    expect(hiddenPressMs(u, EVASION, T0)).toEqual([BATCH_MS - 3_350]);
  });

  it("no copy: the batch, as before", () => {
    expect(hiddenPressReadings(rogue(), EVASION, T0)).toEqual([
      { batchMs: BATCH_MS, pressMs: BATCH_MS },
    ]);
  });

  it("a copy from someone else, or older than the aura's life, does not move it", () => {
    for (const actionOut of [
      [copyOnAlly(BATCH_MS - 3_000, "other")],
      [copyOnAlly(BATCH_MS - 60_000)],
    ])
      expect(hiddenPressMs(rogue({ actionOut }), EVASION, T0)).toEqual([
        BATCH_MS,
      ]);
  });

  it("a copy before the holder's own previous run ended is that run's", () => {
    const u = rogue({
      auraEvents: [
        row(
          LogEvent.SPELL_AURA_APPLIED,
          EVASION,
          BATCH_MS - 9_000,
          "rogue",
          "rogue",
        ),
        row(
          LogEvent.SPELL_AURA_REMOVED,
          EVASION,
          BATCH_MS - 4_000,
          "rogue",
          "rogue",
        ),
      ],
      actionOut: [copyOnAlly(BATCH_MS - 5_000)],
    });
    expect(hiddenPressMs(u, EVASION, T0)).toEqual([BATCH_MS]);
  });

  it("the earliest qualifying copy; a logged press beside a copy keeps that copy out", () => {
    const actionOut = [
      copyOnAlly(BATCH_MS - 3_000),
      copyOnAlly(BATCH_MS - 1_000),
    ];
    expect(
      sameCasterCopyCapMs(
        { id: "rogue", actionOut } as any,
        EVASION,
        BATCH_MS,
        {
          lifeMs: 10_000,
          pressMs: [],
        },
      ),
    ).toBe(BATCH_MS - 3_000);
    expect(
      sameCasterCopyCapMs(
        { id: "rogue", actionOut } as any,
        EVASION,
        BATCH_MS,
        {
          lifeMs: 10_000,
          pressMs: [BATCH_MS - 3_000],
        },
      ),
    ).toBe(BATCH_MS);
  });

  it("a re-listing of a copy still up on the ally is that copy's (codex -1 #1)", () => {
    // 1215 dac75479 r6: the logged press's copy, then the ally's own batch
    // re-listing it — no press behind the re-listing
    const cap = (actionOut: any[]) =>
      sameCasterCopyCapMs(
        { id: "rogue", actionOut } as any,
        EVASION,
        BATCH_MS,
        {
          lifeMs: 10_000,
          pressMs: [BATCH_MS - 3_000],
        },
      );
    // on another ally, the later copy starts its own run
    expect(
      cap([
        copyOnAlly(BATCH_MS - 3_000),
        row(
          LogEvent.SPELL_AURA_APPLIED,
          EVASION,
          BATCH_MS - 1_000,
          "rogue",
          "ally-2",
        ),
      ]),
    ).toBe(BATCH_MS - 1_000);
    // removed from the ally first, the later APPLIED is a new run
    expect(
      cap([
        copyOnAlly(BATCH_MS - 3_000),
        row(
          LogEvent.SPELL_AURA_REMOVED,
          EVASION,
          BATCH_MS - 2_000,
          "rogue",
          "ally",
        ),
        copyOnAlly(BATCH_MS - 1_000),
      ]),
    ).toBe(BATCH_MS - 1_000);
  });

  it("a copy hopping off another unit is no press (codex -1b #2)", () => {
    // 605 787ddef6 r1: Prayer of Mending off one ally, on the next 258 ms on
    const cap = (actionOut: any[]) =>
      sameCasterCopyCapMs(
        { id: "rogue", actionOut } as any,
        EVASION,
        BATCH_MS,
        {
          lifeMs: 10_000,
          pressMs: [],
        },
      );
    const off = row(
      LogEvent.SPELL_AURA_REMOVED,
      EVASION,
      BATCH_MS - 2_000,
      "rogue",
      "ally-2",
    );
    expect(cap([off, copyOnAlly(BATCH_MS - 1_742)])).toBe(BATCH_MS);
    // more than a hop after it: a press of its own
    expect(cap([off, copyOnAlly(BATCH_MS - 500)])).toBe(BATCH_MS - 500);
  });

  it("a copy lost its REMOVED: it re-lists for no longer than the aura's life (codex -1b #4)", () => {
    const cap = (firstMs: number) =>
      sameCasterCopyCapMs(
        {
          id: "rogue",
          actionOut: [copyOnAlly(firstMs), copyOnAlly(BATCH_MS - 5_000)],
        } as any,
        EVASION,
        BATCH_MS,
        { lifeMs: 10_000, pressMs: [] },
      );
    expect(cap(BATCH_MS - 14_000)).toBe(BATCH_MS);
    expect(cap(BATCH_MS - 16_000)).toBe(BATCH_MS - 5_000);
  });

  it("past a hop no later copy dates the press either (codex -1c #1 / #2)", () => {
    // 605 ec96f167 r4: past a rejected bounce the next landing was taken
    const off = row(
      LogEvent.SPELL_AURA_REMOVED,
      EVASION,
      BATCH_MS - 2_000,
      "rogue",
      "ally-2",
    );
    const later = row(
      LogEvent.SPELL_AURA_APPLIED,
      EVASION,
      BATCH_MS - 500,
      "rogue",
      "ally-3",
    );
    expect(
      sameCasterCopyCapMs(
        {
          id: "rogue",
          actionOut: [off, copyOnAlly(BATCH_MS - 1_742), later],
        } as any,
        EVASION,
        BATCH_MS,
        { lifeMs: 10_000, pressMs: [] },
      ),
    ).toBe(BATCH_MS);
  });

  it("a refresh keeps the copy up for the re-listing (codex -1c #4)", () => {
    const refresh = row(
      LogEvent.SPELL_AURA_REFRESH,
      EVASION,
      BATCH_MS - 9_000,
      "rogue",
      "ally",
    );
    expect(
      sameCasterCopyCapMs(
        {
          id: "rogue",
          actionOut: [
            copyOnAlly(BATCH_MS - 16_000),
            refresh,
            copyOnAlly(BATCH_MS - 5_000),
          ],
        } as any,
        EVASION,
        BATCH_MS,
        { lifeMs: 10_000, pressMs: [] },
      ),
    ).toBe(BATCH_MS);
  });
});
