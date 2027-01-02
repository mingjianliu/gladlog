/**
 * With the action stack's switches off the product is the product it was:
 * every entry the desktop calls into the analysis through, on rounds that hold
 * the shapes the stack's work touched, field by field against a surface
 * recorded before that work.
 *
 * The recording (`fixtures/stack-off-surface.json.gz`) is of dev 8d53c3cbd plus
 * the 0.3.3 fixes dev does not have yet (1c5059b7f..8c46306c7, less the three of
 * Reverse Magic) and the user's `(pet)` wording (4abd55e32, 992a44f44), with no
 * action stack in the readers. To record again,
 * check that tree out, copy this file, `support/productSurface.ts` and
 * `support/writtenRounds.ts` into it, and run it there with
 * GLADLOG_SURFACE_RECORD=<path of the .json.gz>. Never record from the tree
 * under test: a change that is meant goes in `MEANT`, with its reason.
 */
import { readdirSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { gunzipSync, gzipSync } from "zlib";

import { loadMatchFixture, loadRealMatchFixture } from "./fixtures/loadFixture";
import {
  productSurface,
  storedRounds,
  type Surface,
  type SurfaceDifference,
  surfaceDifferences,
} from "./support/productSurface";
import { AFTER_1215, BEFORE_1215, writtenRound } from "./support/writtenRounds";

/** the analysis' functions the surface has called, by the name imported */
const called = vi.hoisted(() => new Set<string>());
vi.mock("@gladlog/analysis", async (original) => {
  const real = await original<Record<string, unknown>>();
  return Object.fromEntries(
    Object.entries(real).map(([name, value]) => [
      name,
      typeof value === "function"
        ? new Proxy(value, {
            apply(f, self, args) {
              called.add(name);
              return Reflect.apply(f as never, self, args);
            },
          })
        : value,
    ]),
  );
});

const RECORDED = new URL("fixtures/stack-off-surface.json.gz", import.meta.url)
  .pathname;
const RECORD_TO = process.env.GLADLOG_SURFACE_RECORD;

/** Changes to what the product computes that are meant, each by its path. */
const MEANT: ReadonlyArray<{ path: RegExp; why: string }> = [
  { path: /^coach\.chat\./, why: "the single-match chat moved into the coach (71d7aa78d)" },
  { path: /^facts\b/, why: "stored match facts are newer than the recording (91ca39f4f)" },
];

const ROUNDS: Record<string, () => Promise<Surface>> = {
  "written, before 12.1.5": () => written(BEFORE_1215),
  "written, after 12.1.5": () => written(AFTER_1215),
  "written, the paladin dies": () => written(AFTER_1215, "paladin"),
  "written, a Havoc's form and landing": () =>
    written(AFTER_1215, "shaman", "havoc"),
  "a real 3v3, no raw lines": () => productSurface(loadRealMatchFixture(), { bytes: true }),
  "a real 2v2, no raw lines": () => productSurface(loadMatchFixture(), { bytes: true }),
};
async function written(...as: Parameters<typeof writtenRound>) {
  const rawText = writtenRound(...as);
  const [round] = storedRounds(rawText);
  return productSurface(round!.source, { item: round!.item, rawText, bytes: true });
}

const surfaces: Record<string, Surface> = {};
beforeAll(async () => {
  for (const [name, read] of Object.entries(ROUNDS))
    surfaces[name] = await read();
}, 120_000);

it.runIf(!!RECORD_TO)("录一份", () => {
  writeFileSync(RECORD_TO!, gzipSync(JSON.stringify(surfaces), { level: 9 }));
});

describe.skipIf(!!RECORD_TO)("关着行动栈时,产品算出来的东西和接栈之前一样", () => {
  it.each(Object.keys(ROUNDS))("%s", (name) => {
    const recorded = JSON.parse(
      gunzipSync(readFileSync(RECORDED)).toString("utf8"),
    ) as Record<string, Surface>;
    // (as JSON, as the recording is)
    const now = JSON.parse(JSON.stringify(surfaces[name])) as Surface;
    const found = surfaceDifferences(recorded[name], now).filter(
      (d: SurfaceDifference) => !MEANT.some((m) => m.path.test(d.path)),
    );
    expect(
      found.slice(0, 20).map((d) => `${d.path}: ${JSON.stringify(d.was)} → ${JSON.stringify(d.now)}`),
      `${found.length} 处不同`,
    ).toEqual([]);
  });

  it("没有一个入口是抛错混过去的", () => {
    for (const [name, surface] of Object.entries(surfaces))
      expect(
        Object.entries(surface).filter(([, v]) => String(v).startsWith("[threw]")),
        name,
      ).toEqual([]);
  });
});

/** What the desktop imports and the spy above does not see called, with why
 * nothing the stack touches can show through it unseen. */
const UNCALLED: Readonly<Record<string, readonly string[]>> = {
  "imported by its module's path, past the spy, and in the surface": [
    "inspectActions",
    "buildRoundFacts",
    "buildMatchArcStructured",
    "roomFor",
  ],
  "a constant or a type, imported by its module's path": [
    "CLASS_NAMES_ZH",
    "ICounterfactualHit",
    "IDispelEvent",
    "IMajorCooldownInfo",
    "IMitigationAuditRow",
    "PATTERN_MIN_HITS",
    "PATTERN_WINDOW_MATCHES",
    "SELF_REVIEW_PROMPT_VERSION",
    "SPEC_ID_BY_EN",
    "SPEC_NAMES_ZH",
    "TREND_BUCKET_MATCHES",
  ],
  "only with the stack on: where a page hears of its errors": ["onStackError"],
  "counts a recovery from an error": ["ProductionDiagnostics", "recordProductionFailure"],
  "loads or looks up a data table": [
    "analysisDataEpoch",
    "englishNameIndex",
    "ensureHeroTalents",
    "ensureSpellNames",
    "ensureTalentData",
    "spellNamesReady",
  ],
  "reads the model's reply, or facts already stored": [
    "applySelfReview",
    "auditDistilledRules",
    "auditWithRepairs",
    "buildDistillPrompt",
    "buildSelfReviewPrompt",
    "distillFacts",
    "habitBadgeText",
    "measureGroup",
    "nextRuleStatus",
    "normalizeFindingCategory",
    "parseModelJsonArray",
    "parseModelJsonObject",
    "ruleAppliesToFinding",
    "scanPatterns",
  ],
  "takes the metrics the surface holds (compare.*) to a cohort's": [
    "assignBuildGroup",
    "buildExemplarLedPrompt",
    "buildRetryPrompt",
    "claimChecker",
    "corpusHasBuildGroup",
    "countedAsNow",
    "fmtCohortValue",
    "incomparableMetrics",
    "interpolate",
    "lookupCell",
    "metricLabel",
    "metricRevisionKey",
    "metricScore",
    "verdictLabel",
    "verifiedComparison",
  ],
  "words a field the surface holds": [
    "backlashSharesDebuffName",
    "burstSaysNoDamage",
    "immunitySchoolWords",
    "isNamedDrCategory",
    "parseSyncReadyCdEntry",
    "refusedInLockPresses",
    "splitNoPress",
  ],
  "reads rows of the log only, on a shape no round here has (real logs: scripts/productSurface.ts)": [
    "allyCopyRecipient",
    "cancelPlacedAtS",
    "interveningCastPress",
    "sampleBoundary",
  ],
};
const EXCUSED = new Set(Object.values(UNCALLED).flat());

describe.skipIf(!!RECORD_TO)("桌面用到的每个读者都在这份对比里", () => {
  const src = new URL("../src", import.meta.url).pathname;
  const files = readdirSync(src, { recursive: true, encoding: "utf8" }).filter(
    (f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f),
  );
  /** value imports, `import type` and `type X` left out */
  const imported = new Map<string, Set<string>>();
  for (const f of files) {
    const text = readFileSync(join(src, f), "utf8");
    for (const [, names] of text.matchAll(
      /(?:import|export)\s*\{([^}]*)\}\s*from\s*["']@gladlog\/analysis[^"']*["']/g,
    ))
      for (const n of names!.split(",").map((x) => x.trim())) {
        if (!n || n.startsWith("type ")) continue;
        const name = n.split(/\s+as\s+/)[0]!;
        imported.set(name, (imported.get(name) ?? new Set()).add(f));
      }
  }

  it("每个函数要么被这份对比调到,要么写明为什么不用", async () => {
    const index = (await import("@gladlog/analysis")) as Record<string, unknown>;
    const exported = new Set(Object.keys(index));
    expect(imported.size).toBeGreaterThan(100);
    const missing = [...imported.keys()].filter(
      (n) =>
        // (one imported by its module's path is not in the index: name it)
        (!exported.has(n) || typeof index[n] === "function") &&
        !called.has(n) &&
        !EXCUSED.has(n),
    );
    expect(missing.sort().map((n) => `${n} ← ${[...imported.get(n)!][0]}`)).toEqual([]);
  });
  it("豁免的那些真的没被调到,也真的还在用", () => {
    expect(
      [...EXCUSED].filter((n) => called.has(n) || !imported.has(n)),
    ).toEqual([]);
  });
});
