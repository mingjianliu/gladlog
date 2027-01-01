/**
 * Two rules for what the action stack keeps between two questions: content is
 * compared as it is, never by a hash alone; and what was read before a data
 * table came in goes when it does. Which places keep something, and what each
 * is kept by: `support/keptStores.tsv`, held and tried by
 * `packages/desktop/test/keptStores.test.ts`.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

const SRC = resolve(import.meta.dirname, "../src");
const FILES = [
  ...readdirSync(join(SRC, "actionWindows"))
    .filter((f) => f.endsWith(".ts"))
    .map((f) => `actionWindows/${f}`),
  ..."combatMemo openingHistory petPresses replayCooldown roundLines stackReadiness talents"
    .split(" ")
    .map((f) => `utils/${f}.ts`),
];

describe("留着的读数", () => {
  it("按内容认的地方不许只凭哈希", () => {
    const hashed = FILES.filter((f) =>
      /roundsByContent|WeakRef|roundDigest/.test(readFileSync(join(SRC, f), "utf8")),
    );
    expect(hashed).toEqual([]);
  });
});

describe("数据表后到(复审 3)", () => {
  afterEach(() => {
    vi.doUnmock("../src/data/ensure");
    vi.resetModules();
  });
  it("表没齐时算过的答案,表齐了要重算;表没变就接着用", async () => {
    let epoch = 0;
    vi.resetModules();
    vi.doMock("../src/data/ensure", async (original) => ({
      ...(await original<object>()),
      analysisDataEpoch: () => epoch,
    }));
    const { setActionStack } = await import("../src/actionWindows/enable");
    const { stackProvider, stackRoundOf } = await import(
      "../src/utils/stackReadiness"
    );
    const { HERO, rogue, round, START, VIAL } = await import(
      "./support/stackRounds"
    );
    const back = setActionStack("D", { unknown: "drop" });
    try {
      const at = stackRoundOf(round(rogue));
      const ask = () => [
        stackProvider().cooldown(at, HERO, VIAL, START + 9000, HERO),
        stackProvider().controlPlaces(at, HERO),
      ];
      const [first, places] = ask();
      expect(ask()[0]).toBe(first);
      expect(ask()[1]).toBe(places);
      epoch = 7;
      const [again, placesAgain] = ask();
      expect(again).not.toBe(first);
      expect(placesAgain).not.toBe(places);
    } finally {
      back();
    }
  }, 60_000);
});
