/**
 * No reader of the product writes to a round once it has entered the analysis:
 * every cache of the analysis and the action stack stands on that
 * (`asEntered`; `packages/analysis/test/support/keptStores.tsv`). Here a round, its units, their rows
 * and its evidence are frozen on the way in and every entry is read: one that
 * writes throws, and one whose `catch` hides it says something else.
 */
import { setActionStack } from "@gladlog/analysis/src/actionWindows/enable";
import { setRoundsFrozenForTest } from "@gladlog/analysis/src/utils/combatMemo";
import {
  attachStackRound,
  stackCounts,
} from "@gladlog/analysis/src/utils/stackReadiness";

import { startBatch } from "../src/renderer/src/batch/batchAnalysis";
import {
  buildAnalysisInput,
  buildDeepenPacks,
} from "../src/renderer/src/report/derive/analysisInput";
import { toLegacySafe } from "../src/renderer/src/report/derive/legacySource";
import { deriveMistakes } from "../src/renderer/src/report/derive/mistakes";
import { createDeriveWorkerCore } from "../src/renderer/src/report/derive/offThread/deriveWorkerCore";
import { getRawStreamsSync } from "../src/renderer/src/report/derive/rawStreamsCache";
import type { ReportSource } from "../src/renderer/src/report/derive/types";
import { openPage, productSurface, storedRounds } from "./support/productSurface";
import { AFTER_1215, writtenRound } from "./support/writtenRounds";

const rawText = writtenRound(AFTER_1215);
const { source } = storedRounds(rawText)[0]!;
let n = 0;
const read = async (stack: "off" | "drop") => {
  const back = setActionStack(
    stack === "off" ? "off" : "D",
    stack === "off" ? {} : { unknown: stack },
  );
  try {
    return await productSurface(
      { ...structuredClone(source), id: `${source.id}~${n++}` },
      { rawText, menus: true, bytes: true, stepS: 30 },
    );
  } finally {
    back();
  }
};

describe("进了分析的回合没有人改写", () => {
  afterEach(() => setRoundsFrozenForTest(false));

  it.each(["off", "drop"] as const)(
    "冻住再读一遍,每个入口逐字节一样:%s",
    async (stack) => {
      const plain = await read(stack);
      setRoundsFrozenForTest(true);
      const frozen = await read(stack);
      expect(
        Object.keys(plain).filter(
          (k) => JSON.stringify(plain[k]) !== JSON.stringify(frozen[k]),
        ),
      ).toEqual([]);
      expect(
        Object.entries(frozen).filter(([, v]) => String(v).startsWith("[threw]")),
      ).toEqual([]);
      expect([...stackCounts.errors]).toEqual([]);
    },
    60_000,
  );

  // the conversion cache keeps two rounds: whatever else is opened while one
  // waits puts its copy out, and the next reader has a new one
  const others = () =>
    [1, 2].map((k) => ({ ...structuredClone(source), id: `other~${k}~${n++}` }));
  const findingsOf = (input: { candidates: Array<{ id: string; type: string }> }) =>
    input.candidates.map((c) => ({
      eventIds: [c.id],
      severity: "high",
      category: "survival",
      title: c.type,
      explanation: "",
    })) as never;
  const withStack = async <T>(
    work: () => Promise<T>,
    // (the written round's one external has a press the log lost: unknown, and
    // with it dropped no pack is left to read)
    unknown: "drop" | "accuse" = "accuse",
  ): Promise<T> => {
    const back = setActionStack("D", { unknown });
    setRoundsFrozenForTest(true);
    stackCounts.errors.clear();
    try {
      return await work();
    } finally {
      back();
    }
  };

  it("深挖之前别的回合挤掉了这一回合的转换:照样有绑定,深挖包不变", () =>
    withStack(async () => {
      const mine = await openPage(source, source.playerId, rawText);
      const input = buildAnalysisInput(mine, "m")!;
      const deepen = () =>
        buildDeepenPacks(mine, findingsOf(input), input.candidates, input.ownerName);
      const before = deepen();
      expect(before.length).toBeGreaterThan(0);
      const copy = toLegacySafe(mine);
      for (const o of others()) toLegacySafe(o as ReportSource);
      const after = deepen();
      expect(toLegacySafe(mine)).not.toBe(copy);
      expect(JSON.stringify(after)).toBe(JSON.stringify(before));
      expect([...stackCounts.errors]).toEqual([]);
    }), 60_000);

  it("批量分析:等模型回话时打开了别的回合,深挖照样有绑定", () =>
    withStack(async () => {
      const mine = await openPage(source, source.playerId, rawText);
      const packs: unknown[] = [];
      let input: NonNullable<ReturnType<typeof buildAnalysisInput>> | undefined;
      const fixture = (globalThis as unknown as { window: Record<string, never> })
        .window["__gladlogFixture"] as { matches: object };
      Object.assign(fixture, {
        matches: {
          ...fixture.matches,
          get: async () => ({ kind: "match", data: mine }),
        },
        analysis: {
          getState: async () => ({ cached: null, running: false }),
          run: async (given: typeof input) => {
            input = given;
            for (const o of others()) toLegacySafe(o as ReportSource);
          },
          getCached: async () =>
            input ? { findings: findingsOf(input), hadNarration: true } : null,
          deepen: async (given: { packs: unknown[] }) => {
            packs.push(...given.packs);
          },
          cancel: async () => {},
        },
      });
      await startBatch([{ id: mine.id, label: "m" }]);
      expect(packs.length).toBeGreaterThan(0);
      expect([...stackCounts.errors]).toEqual([]);
    }), 60_000);

  it("后台线程:和页面自己算的一样,照样有绑定", () =>
    withStack(async () => {
      const mine = await openPage(source, source.playerId, rawText);
      const raw = getRawStreamsSync(mine)!;
      const page = JSON.stringify([
        deriveMistakes(mine, null, "zh"),
        buildAnalysisInput(mine, "m"),
      ]);
      const core = createDeriveWorkerCore();
      const doc = new TextEncoder().encode(JSON.stringify(mine));
      await core.handle({ op: "load", token: 1, kind: "round", bytes: doc });
      const ask = { id: 1, token: 1, path: [], rawStreams: structuredClone(raw) };
      const replies = [
        await core.handle({ op: "mistakes", ...ask }),
        await core.handle({ op: "input", matchId: "m", ...ask }),
      ];
      expect(
        JSON.stringify(replies.map((r) => (r?.ok ? r.value : r))),
      ).toBe(page);
      expect([...stackCounts.errors]).toEqual([]);
    }), 60_000);

  it("冻得住:改单位、改行、添行都抛错", () => {
    setRoundsFrozenForTest(true);
    const combat = {
      units: { a: { name: "A", spellCastEvents: [{ spellId: "1" }] } },
    };
    attachStackRound(combat, undefined);
    const { a } = combat.units;
    expect(() => (a.name = "B")).toThrow(TypeError);
    expect(() => (a.spellCastEvents[0]!.spellId = "2")).toThrow(TypeError);
    expect(() => a.spellCastEvents.push({ spellId: "3" })).toThrow(TypeError);
  });
});
