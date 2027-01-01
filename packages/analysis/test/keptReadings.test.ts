/**
 * Everything the action stack and what it is built on keep between two
 * questions: what the kept thing was worked out from, and what it is kept by.
 * An input that is not in the key — or does not make the thing go — is an
 * answer to another question one day (review of 0d066fbe7: a digest two rounds
 * shared, evidence its owner changed, data tables that came in later, talents
 * taken off in place). A cache without a row here is red; so is a row whose
 * cache is gone.
 *
 * Rules: nothing is shared between two round objects; content is compared as
 * it is, never by a hash alone; what is global (the switches, the provider,
 * which data tables are in) is in the key or throws the kept away.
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

const KEPT: Record<string, { reads: string; by: string }> = {
  "actionWindows/stackProvider.ts#frames": {
    reads: "the round's rows and evidence; the place; the question (condition, unit, spell, target, on self, foe opening); the data tables",
    by: "the StackRound object; in it `placeKey` and the question's text, every dimension a part; the whole frame by `analysisDataEpoch`",
  },
  "actionWindows/roundPrefix.ts#indexes": {
    reads: "the round's rows, its evidence's lines and facts; no data table",
    by: "the StackRound object (another evidence, or rows put in, is another)",
  },
  "actionWindows/actionUnitPrefix.ts#rowLists": {
    reads: "the unit's own lists",
    by: "the unit object of a cut, which nobody writes to",
  },
  "actionWindows/actionUnitPrefix.ts#snapshots": {
    reads: "the combat's units and the instant",
    by: "the combat object of a cut, and the instant",
  },
  "utils/stackReadiness.ts#roundOf": {
    reads: "the last evidence the object was entered with",
    by: "the combat or unit object; set again at every entry",
  },
  "utils/stackReadiness.ts#roundsOf": {
    reads: "the combat and the evidence",
    by: "both objects; on a hit the evidence's content (`shapeOf`) and the number of rows are compared. Rows replaced one for one in place are not seen, as by `roundFingerprint`: a round is not written to once it has entered (held by `desktop/test/roundsFrozen.test.ts`; with GLADLOG_ROUND_FREEZE=1 the three suites had no writer but tests, 2027-01-01)",
  },
  "utils/stackReadiness.ts#heldCopies": {
    reads: "the entry, its unit and combat",
    by: "the entry object, which is of one unit in one combat",
  },
  "utils/combatMemo.ts#cache": {
    reads: "the caller's reading: units, rows, options, switches, provider, binding, data tables",
    by: "the combat object and the caller's key; on a hit `roundFingerprint` (lengths, unit identities, bindings) and `inputsEpoch` (switches, data tables)",
  },
  "utils/combatMemo.ts#values": { reads: "as `cache`", by: "as `cache`" },
  "utils/combatMemo.ts#unitCache": {
    reads: "one unit's rows, no data table, no switch (its contract)",
    by: "the unit object; on a hit the lengths, its id and its binding",
  },
  "utils/combatMemo.ts#tokens": { reads: "nothing", by: "the object: a number for it" },
  "utils/replayCooldown.ts#clockCache": {
    reads: "the samples' stamps and lines up to the combat's end",
    by: "the combat object of a cut or a whole round",
  },
  "utils/replayCooldown.ts#openMenus": {
    reads: "COMBATANT_INFO, the unit's and the round's own plain fields, the data tables",
    by: "the info object; all of those as text, and `analysisDataEpoch`. The round's end is left out with its reason at `menuAtOpen`",
  },
  "utils/talents.ts#talentsOfCache": {
    reads: "the unit's talents and the log's date",
    by: "the unit object",
  },
  "utils/openingHistory.ts#byLine": {
    reads: "the round's lines",
    by: "the line source object",
  },
  "utils/openingHistory.ts#histories": {
    reads: "the round's lines and start",
    by: "the combat object",
  },
  "utils/petPresses.ts#rounds": {
    reads: "the combat's pets and owners",
    by: "the combat object",
  },
  "utils/roundLines.ts#sources": {
    reads: "nothing: the lines given for the combat",
    by: "the combat object",
  },
};

describe("留着的读数:每一处都写明读了什么、按什么认", () => {
  it("缓存和登记一一对上", () => {
    const found = FILES.flatMap((f) =>
      [
        ...readFileSync(join(SRC, f), "utf8").matchAll(
          /^(?:export )?const (\w+)(?:: [^=\n]+)? = new WeakMap\b/gm,
        ),
      ].map((m) => `${f}#${m[1]}`),
    );
    expect(found.sort()).toEqual(Object.keys(KEPT).sort());
  });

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
