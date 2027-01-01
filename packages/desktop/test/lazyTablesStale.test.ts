/**
 * A unit read before the lazily loaded tables are in must read, once they
 * are, as a unit nobody touched (next-round-1230, TICKET-STALE-TALENT-READINGS).
 *
 * The app opens the newest match by itself at launch, so the report's first
 * derives race the background load of `talentIdMap.json` / `spellNames.json`.
 * The per-unit caches used to keep what they read then: a Holy Paladin with
 * Unbreakable Spirit kept `Divine Shield [300s]` for as long as the match was
 * open.
 *
 * The real import is held back — not the cache functions called by hand — and
 * the path is the page's: derive → `ensureAnalysisData()` →
 * `buildAnalysisInput`, compared byte for byte with a fresh copy of the match
 * in a session whose tables were in from the start.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { ReportSource } from "../src/renderer/src/report/derive/types";
import { loadRealMatchFixture } from "./fixtures/loadFixture";

const TALENTS = "../../analysis/src/data/talentIdMap.json";
const NAMES = "../../analysis/src/data/spellNames.json";
type Table = typeof TALENTS | typeof NAMES;

/** A module graph of its own, with the named tables' imports held back until
 * `release()`. */
async function session(held: readonly Table[]) {
  vi.resetModules();
  let open!: () => void;
  const gate = new Promise<void>((r) => (open = r));
  const hold = async (load: () => Promise<unknown>) => {
    await gate;
    return (await load()) as Record<string, unknown>;
  };
  vi.doUnmock(TALENTS);
  vi.doUnmock(NAMES);
  if (held.includes(TALENTS)) vi.doMock(TALENTS, hold);
  if (held.includes(NAMES)) vi.doMock(NAMES, hold);
  const analysis = await import("@gladlog/analysis");
  const { analysisDataEpoch } =
    await import("@gladlog/analysis/src/data/ensure");
  const { deriveMatchArc } =
    await import("../src/renderer/src/report/derive/matchArc");
  const { derivePressureLanes } =
    await import("../src/renderer/src/report/derive/pressureLanes");
  const { deriveDeathRecaps } =
    await import("../src/renderer/src/report/derive/deathRecap");
  const { deriveKickDash } =
    await import("../src/renderer/src/report/derive/kickDash");
  const { deriveVulnBands } =
    await import("../src/renderer/src/report/derive/vulnWindows");
  const { buildAnalysisInput } =
    await import("../src/renderer/src/report/derive/analysisInput");
  const { toLegacySafe } =
    await import("../src/renderer/src/report/derive/legacySource");
  const { extractMajorCooldowns, playerTalentIdSets, talentReplacementsOf } =
    await import("@gladlog/analysis/src/utils/cooldowns");
  const { spellRangeForCaster } =
    await import("@gladlog/analysis/src/utils/spellRange");
  const { unusedKitRows } =
    await import("@gladlog/analysis/src/utils/unusedKitRows");
  const { unpressedWallsOwned } =
    await import("@gladlog/analysis/src/utils/killWindowTargetSelection");
  return {
    epoch: analysisDataEpoch,
    page: (s: ReportSource) => ({
      arc: deriveMatchArc(s),
      lanes: derivePressureLanes(s, "zh"),
      recaps: deriveDeathRecaps(s, "zh"),
      kicks: deriveKickDash(s),
      bands: deriveVulnBands(s),
    }),
    prompt: (s: ReportSource) => buildAnalysisInput(s, s.id),
    /** Each layer's own reading of every player. The caches sit on top of one
     * another, so each is asked for itself: one that stayed behind is named
     * here even where no line of this match's prompt shows it. */
    layers: (s: ReportSource) => {
      const combat = toLegacySafe(s);
      const players = Object.values(combat.units).filter((u) => u.info);
      const of = (read: (u: (typeof players)[number]) => unknown) =>
        JSON.stringify(players.map(read), (_k, v: unknown) =>
          v instanceof Set || v instanceof Map ? [...v] : v,
        );
      return {
        talentSets: of((u) => playerTalentIdSets(u)),
        replacements: of((u) => talentReplacementsOf(u)),
        ledger: of((u) => extractMajorCooldowns(u, combat)),
        kit: of((u) => unusedKitRows(u, combat)),
        walls: of((u) => unpressedWallsOwned(u, combat)),
        reach: of((u) =>
          RANGED_IDS.map((id) => spellRangeForCaster(u, id)),
        ),
      };
    },
    release: async () => {
      open();
      await analysis.ensureAnalysisData();
      // sourceMemo's own gate opens in a `.then` of the same promise
      await new Promise((r) => setTimeout(r, 0));
    },
  };
}
type Session = Awaited<ReturnType<typeof session>>;

/** Spells whose reach a talent of one of the fixture's specs moves (Phantom
 * Reach 459559 on the priests' heals and shields). */
const RANGED_IDS = ["17", "139", "2061", "33206"];

/** The real 3v3 fixture, a zh client's log: its Retribution Paladin took
 * Unbreakable Spirit (node 81615, entry 102603: -30 % on Divine Shield). */
const match = () => loadRealMatchFixture() as unknown as ReportSource;

const divineShield = (prompt: string): string[] => [
  ...new Set(prompt.match(/Divine Shield \[[^\]]*\]/g) ?? []),
];

describe("数据表到齐之前读过的对局,到齐之后与新拷贝逐字节相同", () => {
  let fresh: { page: string; prompt: string };
  beforeAll(async () => {
    const s = await session([]);
    await s.release();
    expect(s.epoch()).toBe(7);
    fresh = {
      page: JSON.stringify(s.page(match())),
      prompt: JSON.stringify(s.prompt(match())),
    };
    expect(divineShield(fresh.prompt)).toEqual([
      "Divine Shield [210s, lasts 8s]",
    ]);
  }, 60_000);
  afterAll(() => {
    vi.doUnmock(TALENTS);
    vi.doUnmock(NAMES);
    vi.resetModules();
  });

  const cases: Array<[string, Table[], number]> = [
    ["天赋表后到", [TALENTS], 1],
    ["法术名表后到", [NAMES], 6],
    ["两张都后到", [TALENTS, NAMES], 0],
  ];
  it.each(cases)(
    "%s",
    async (_name, held, epochBefore) => {
      const s: Session = await session(held);
      await vi.waitFor(() => expect(s.epoch()).toBe(epochBefore));
      const opened = match();
      const early = JSON.stringify(s.page(opened));
      await s.release();
      expect(s.epoch()).toBe(7);

      const prompt = JSON.stringify(s.prompt(opened));
      expect(divineShield(prompt)).toEqual(divineShield(fresh.prompt));
      expect(prompt).toBe(fresh.prompt);
      // the page's own derives, run again on the same match
      expect(JSON.stringify(s.page(opened))).toBe(fresh.page);
      // ...and a match opened later in the same session: an index kept for
      // the whole session must not have been built from the missing table
      expect(JSON.stringify(s.page(match()))).toBe(fresh.page);
      // the premise: the early read did fall back when talents were missing
      if (held.includes(TALENTS)) expect(early).not.toBe(fresh.page);
    },
    60_000,
  );

  it("叠着的每一层缓存各自作废", async () => {
    const whole = await session([]);
    await whole.release();
    const want = whole.layers(match());

    const s = await session([TALENTS]);
    await vi.waitFor(() => expect(s.epoch()).toBe(1));
    const opened = match();
    const early = s.layers(opened);
    await s.release();
    const after = s.layers(opened);
    for (const layer of Object.keys(want) as Array<keyof typeof want>) {
      // the premise: without the talents this layer does read differently
      expect(early[layer], `${layer} before`).not.toBe(want[layer]);
      expect(after[layer], `${layer} after`).toBe(want[layer]);
    }
  }, 60_000);
});
