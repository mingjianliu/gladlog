/**
 * corpusFactScan5.ts — corpus-wide deterministic fact checks, batch 5
 * (fact6 F20, 2026-10-28): one module per recurring fact class of the
 * round-6 double audit (`runs/fact6-2026-10-27`), in `scan5/`. User
 * 2026-10-28 「同意」: each class is counted over the whole capture BEFORE
 * its fix — the log's observed truth against the set the code knows
 * (Curated-List forward check) and every reader's rendered line, not the
 * audited id alone. Runs on `verify/` like the other scans (`--examples N`,
 * distinct-fact counting); each module documents its own checks.
 *
 *   npx tsx packages/eval/scripts/corpusFactScan5.ts <captureDir> [--examples N] [--archive-dir <dir>] [--json <path>] [--only <check,…>]
 */
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

import { ensureAnalysisData } from "@gladlog/analysis";

import type {
  IRoundCtx,
  IScanModule,
  IViolationRef,
  RecordViolation,
} from "./scan5/ctx";
import { DB2_BUILD, db2CacheDir, db2Missing } from "./scan5/db2Cache";
import { writeJsonIndent1 } from "./verify/jsonWrite";
import { type MergeRule, mergeState } from "./verify/merge";
import {
  type IContext,
  type IScan,
  type IScanOpts,
  isMainScan,
  runScanCli,
} from "./verify/scan";
import { timed } from "./verify/timing";

let dir = "";
let EXAMPLES = 5;
let JSON_OUT: string | undefined;
let ONLY: string[] | undefined;
const loadFailures: string[] = [];

/** the class modules, in report order */
const MODULE_FILES = [
  "absorb",
  "trinketLock",
  "ccLanded",
  "pets",
  "immunity",
  "dr",
  "singles1",
  "singles2",
  "unseenPress",
  "unseenSelfAura",
  "overheal",
  "controlCooldown",
  "pressEffect",
  "burstTarget",
  "lockoutHeal",
  "effectEnd",
  "silenceKick",
  "damageBasis",
  "pressFiling",
  "listGap",
  "talentWall",
  "wardLeadReturn",
  "overrideVariant",
  "friendlyOffensiveTag",
  "allyShield",
  "friendlyUtilityPress",
  "castThroughStun",
  "killAttemptFacts",
  "spanFacts",
  "singles14b",
  "replacedKit",
  "fact8",
  "kickImmune",
  "kitAimed",
  "offListPress",
  "fact9",
  "fact9b",
  "fact9c",
  "fact9d",
  "fact9e",
  "fact9f",
  "fact9g",
  "fact9h",
  "fact10",
  "fact10b",
  "fact11",
  "fact12",
  "fact12b",
  "fact12c",
  "t05",
  "reannounce",
  "t11",
  "t08",
  "t12",
  "t02",
  "fact12d",
  "t32",
  "t26petLock",
  "t31",
  "t33",
  "t16",
  "t17",
  "t29",
  "t18",
  "t35",
  "t49",
  "t92",
  "t46",
  "t72",
  "t47",
  "t38",
  "t52",
  "t68",
  "t48",
  "t43",
  "t78",
  "t44",
  "t42",
  "t60",
  "t83",
  "t65",
  "t51",
  "t77",
  "t40",
  "t41",
  "t91",
  "t75",
  "t100",
  "t101",
  "t122",
  "t109",
  "t110",
  "t123",
  "t102",
  "t108",
  "t126",
  "t105",
  "t98",
  "t103",
  "t104",
  "t129",
  "t99",
  "t112",
  "t118",
  "t121",
  "t127",
  "t125",
  "t106",
  "t124",
  "t114",
  "t117",
  "t107",
  "t111",
  "t119",
  "t120",
  "t128",
  "t116",
  "t130",
  "t113",
  "t153",
  "t132",
  "t173",
  "t171",
  "t174",
  "t172",
  "t197",
  "t222",
  "t224",
  "t185",
  "t184",
  "t184b",
  "t238",
  "t143",
  "t492",
  "t519",
  "t212",
  "t183",
  "t180",
  "t181",
  "t226",
  "t182",
  "t138",
  "t137",
  "t139",
  "t142",
  "t133",
  "t134",
  "t170",
  "t136",
  "t150",
  "t146",
  "t156",
  "t196",
  "t155",
  "t147",
  "t148",
  "t216",
  "t217",
  "t218",
  "t215",
  "t219",
  "t177",
  "t159",
  "t223",
  "t223readers",
  "t135",
  "t154",
  "t157",
  "t169",
  "t213",
  "t178",
  "t179",
  "t214",
  "t434",
  "t437",
  "t165",
  "t160",
  "t163",
  "t231",
  "t234",
  "t186",
  "t352",
  "t233",
  "t50",
  "t191",
  "t162",
  "t161",
  "t256",
  "t189",
  "t253",
  "t259",
  "t194a",
  "t194b",
  "t194c",
  "t194d",
  "t235",
  "t258",
  "t257",
  "t190",
  "t278",
  "t281",
  "t166",
  "t248",
  "t260",
  "t265",
  "t239",
  "t269",
  "t284",
  "t287",
  "t322",
  "t347",
  "t328",
  "t308",
  "t289",
  "t316",
  "t318",
  "t293",
  "t255",
  "t283",
  "t301",
  "t335",
  "t350",
  "t252",
  "t297",
  "t282",
  "t288",
  "t279",
  "t373",
  "t290",
  "t280",
  "t305",
  "t311",
  "t356",
  "t312",
  "t370",
  "t380",
  "t276",
  "t375",
  "t460",
  "t431",
  "t439",
  "t440",
  "t441",
  "t444",
  "t448",
  "t465",
  "t467",
  "t481",
  "t486",
  "t489",
  "t493",
  "t501",
  "t503",
  "t504",
  "t509",
  "t547",
  "t552",
  "t553",
  "t555",
  "t554",
  "t551",
  "t550",
  "t556",
  "t559",
  "t560",
  "t562",
  "t558",
  "t561",
  "t557",
  "t563",
  "t549",
  "t490",
  "t507",
  "t516",
  "t587",
  "t675",
  "t672",
  "t674",
  "t676",
  "t680",
  "t681",
  "evasionRanged",
  "giftQueen",
  "cleanseRecovery",
  "t680",
];
await ensureAnalysisData();
const modules: Array<IScanModule & { file: string }> = [];
for (const m of MODULE_FILES) {
  const p = join(import.meta.dirname, "scan5", `${m}.ts`);
  if (!existsSync(p)) continue;
  // a module that fails to load is reported (exit 1) without hiding the rest
  try {
    modules.push({ ...((await import(p)) as IScanModule), file: m });
  } catch (e) {
    loadFailures.push(`module ${m} failed to load: ${(e as Error).message}`);
  }
}
const ALL_CHECKS = new Set(modules.flatMap((m) => [...m.CHECKS]));
const OUT_OF_TOTAL = new Set(
  modules.flatMap((m) => [...(m.OUT_OF_TOTAL ?? [])]),
);
/**
 * Whether the model-gap checks (`MODEL_GAP` of their modules: a gap in the
 * product's model that no rendered line states) count in the total — the
 * one switch (T314). Out: they are reported in their own section, so a
 * shelved model gap (R63's Verdant Embrace) stays visible without reading
 * as a false line (user ruling 2026-11-27: "移出总数").
 */
const MODEL_GAPS_IN_TOTAL = false;
/** whole checks that are measurements (`MEASURED_ONLY` of their modules) */
const MEASURED_ONLY = new Set(
  modules.flatMap((m) => [...(m.MEASURED_ONLY ?? [])]),
);
const MODEL_GAP = new Set(modules.flatMap((m) => [...(m.MODEL_GAP ?? [])]));
// a whole-check name that is not one of its module's checks would keep
// nothing out and say nothing: the run fails on it instead
for (const m of modules)
  for (const c of [...(m.MEASURED_ONLY ?? []), ...(m.MODEL_GAP ?? [])])
    if (!m.CHECKS.includes(c))
      loadFailures.push(
        `module ${m.file}: whole-check exclusion ${c} is not one of its CHECKS`,
      );
/** this process's own failures at import (a module that did not load, a
 * whole-check name its module lacks) — kept apart so each `load` joins them
 * to that snapshot's, never to an earlier snapshot's (codex
 * 85-tk-L6-T314-2 #2) */
const importFailures: readonly string[] = [...loadFailures];
const kindRules = modules.flatMap((m) =>
  m.outOfTotalKind ? [m.outOfTotalKind] : [],
);
/** why a whole check is out of the total, or undefined when it is in */
const wholeCheckOut = (check: string): string | undefined =>
  MEASURED_ONLY.has(check)
    ? "measured only"
    : MODEL_GAP.has(check) && !MODEL_GAPS_IN_TOTAL
      ? "model gap, no rendered line"
      : undefined;
/** the report's total and the coverage rows read this one predicate */
const inTotal = (check: string, kind: string): boolean =>
  wholeCheckOut(check) === undefined &&
  !OUT_OF_TOTAL.has(`${check}|${kind}`) &&
  !kindRules.some((r) => r(check, kind));

/**
 * The DB2 tables the selected checks read (`DB2_TABLES` of their modules)
 * must be in this machine's cache at the product data's build, or the run
 * stops before it reads a context (T249): without its table a check checked
 * nothing — or judged on half its rule — and the run exited 0 (28 stack
 * reports of one wave said "no DB2 cache" and read as clean passes). Asked
 * of the selection, not of what a round happens to reach (codex
 * 85-tk-L5-T249-1 #1 / #2).
 */
function assertDb2Tables(): void {
  const lacking = modules.flatMap((m) =>
    Object.entries(m.DB2_TABLES ?? {})
      .filter(([check]) => !ONLY || ONLY.includes(check))
      .flatMap(([check, tables]) =>
        db2Missing(tables).map((file) => `${file} (${check})`),
      ),
  );
  if (lacking.length === 0) return;
  const message = `corpusFactScan5: the DB2 cache ${db2CacheDir()} (DATAGEN_CACHE) lacks, at the product data's build ${DB2_BUILD}: ${lacking.join(", ")}`;
  console.error(message);
  throw new Error(message);
}

interface IViolation {
  check: string;
  kind: string;
  where: string;
  archive: string;
  round: number;
  offMs: number;
  /** owner-independent identity of the fact (distinct counting) */
  fact: string;
  detail: string;
  line?: string;
}
let checked = new Map<string, number>();
let violations: IViolation[] = [];
let contexts = 0;
const roundsSeen = new Set<string>();

const record: RecordViolation = (
  ref,
  check,
  kind,
  atMs,
  factId,
  detail,
  line,
) => {
  if (ONLY && !ONLY.includes(check)) return;
  violations.push({
    check,
    kind,
    where: ref.where,
    archive: ref.archive,
    round: ref.round,
    offMs: atMs - ref.start,
    fact: `${ref.roundKey}#${check}#${kind}#${factId}`,
    detail,
    ...(line ? { line: line.trim().slice(0, 240) } : {}),
  });
};

function runRound(base: IContext): void {
  contexts++;
  if (!base.owner) return;
  const { where, archive, round, roundKey, start } = base;
  const firstOwnerOfRound = !roundsSeen.has(roundKey);
  roundsSeen.add(roundKey);
  const ref: IViolationRef = { where, archive, round, roundKey, start };
  const ctx: IRoundCtx = {
    ...base,
    ref,
    violate: (check, kind, atMs, factId, detail, line) =>
      record(ref, check, kind, atMs, factId, detail, line),
    // `--only`: a module runs whole, and a sibling check that was not asked
    // for counts nothing — its violations are dropped (`record`), and its
    // DB2 tables were not asked of the cache (codex 85-tk-L5-T249-1b #2)
    bump: (c, n = 1) => {
      if (ONLY && ALL_CHECKS.has(c) && !ONLY.includes(c)) return;
      checked.set(c, (checked.get(c) ?? 0) + n);
    },
    firstOwnerOfRound,
  };
  // `--only`: a module none of whose checks was asked for is not run at all
  for (const m of modules)
    if (!ONLY || m.CHECKS.some((c) => ONLY!.includes(c)))
      timed(`scan5/${m.file}`, () => m.run(ctx));
}

/**
 * The total and what is kept out of it, by reason (T314); the model gaps
 * get their own section with their counts, in the total or not.
 */
function reportTotals(checks: string[], say: (s: string) => void): void {
  const rows = (c: string) => violations.filter((v) => v.check === c);
  const facts = (vs: IViolation[]) => new Set(vs.map((v) => v.fact)).size;
  let inTot = 0;
  let measured = 0;
  let gaps = 0;
  let kinds = 0;
  const kindOut = (c: string, k: string) =>
    OUT_OF_TOTAL.has(`${c}|${k}`) || kindRules.some((r) => r(c, k));
  // a kind already out of its check's total (a denominator kind) is filed
  // there, not under its whole check's reason
  for (const c of checks)
    for (const v of rows(c)) {
      if (inTotal(c, v.kind)) inTot++;
      else if (kindOut(c, v.kind)) kinds++;
      else if (MEASURED_ONLY.has(c)) measured++;
      else gaps++;
    }
  say(
    `corpusFactScan5 total: ${inTot} in-total violations; not in the total: measured-only checks ${measured}, model gaps ${gaps}, kinds out of their check's total ${kinds}`,
  );
  const gapChecks = checks.filter((c) => MODEL_GAP.has(c));
  if (gapChecks.length === 0) return;
  say(
    `model gaps, no rendered line (${MODEL_GAPS_IN_TOTAL ? "in" : "not in"} the total):`,
  );
  for (const c of gapChecks) {
    const vs = rows(c).filter((v) => !kindOut(c, v.kind));
    say(`  ${c}: ${vs.length} (distinct facts ${facts(vs)})`);
  }
}

function report(): void {
  for (const m of modules) m.finalize?.(record);
  const CHECKS = modules
    .flatMap((m) => [...m.CHECKS])
    .filter((c) => !ONLY || ONLY.includes(c));
  const say = (s: string) => console.log(s);
  say(`corpusFactScan5 ${resolve(dir)}: ${contexts} contexts`);
  for (const c of CHECKS) {
    const all = violations.filter((v) => v.check === c);
    const vs = all.filter((v) => inTotal(c, v.kind));
    const distinct = new Set(vs.map((v) => v.fact));
    const out = wholeCheckOut(c);
    say(
      `${c}: checked ${checked.get(c) ?? 0} / violations ${vs.length} (distinct facts ${distinct.size})${out ? `  [${out}: ${all.length} rows not in the total]` : ""}`,
    );
    const kinds = new Map<string, IViolation[]>();
    for (const v of all) {
      const ks = kinds.get(v.kind);
      if (ks) ks.push(v);
      else kinds.set(v.kind, [v]);
    }
    for (const [k, ks] of [...kinds].sort(
      (a, b) => b[1].length - a[1].length,
    )) {
      const kd = new Set(ks.map((v) => v.fact)).size;
      say(
        `  ${k}: ${ks.length} (distinct ${kd})${inTotal(c, k) ? "" : "  [not in the total]"}`,
      );
      for (const v of ks.slice(0, EXAMPLES))
        say(`    ${v.where} r${v.round} +${v.offMs}ms ${v.detail}`);
    }
  }
  for (const m of modules) for (const l of m.report?.() ?? []) say(l);
  reportTotals(CHECKS, say);
  if (JSON_OUT) {
    writeJsonIndent1(JSON_OUT, {
      capture: resolve(dir),
      contexts,
      checked: Object.fromEntries(checked),
      violations,
    });
    say(`wrote ${JSON_OUT}`);
  }
  for (const u of loadFailures) say(u);
  if (loadFailures.length > 0) process.exitCode = 1;
  // A scan over nothing must not read as a clean pass (2026-11-20: a wide pass whose file filter kept 0 files
  // exited 0 and was nearly reported as a measurement).
  if (contexts === 0) {
    say(`corpusFactScan5: no contexts read under ${resolve(dir)}`);
    process.exitCode = 1;
  }
}

const stateful = modules.filter((m) => m.state);
const state = () => ({
  contexts,
  checked,
  violations,
  // a module one process could not load is a hole in the merged report
  loadFailures,
  modules: Object.fromEntries(stateful.map((m) => [m.file, m.state!()])),
});
const mergeRules: Record<
  string,
  Record<string, MergeRule>
> = Object.fromEntries(
  stateful.filter((m) => m.merge).map((m) => [m.file, m.merge!]),
);
export const scan: IScan<ReturnType<typeof state>> = {
  name: "corpusFactScan5",
  inTotal,
  configure(o: IScanOpts) {
    dir = o.dir;
    EXAMPLES = o.examples;
    JSON_OUT = o.json;
    ONLY = o.only;
    assertDb2Tables();
  },
  run: runRound,
  report,
  state,
  load(s) {
    ({ contexts, checked, violations } = s);
    // the saved walk's failures and this process's own at import (a
    // whole-check name its module lacks: a join under edited scan code must
    // not drop it — codex 85-tk-L6-T314-1 #3)
    loadFailures.splice(
      0,
      loadFailures.length,
      ...new Set([...importFailures, ...s.loadFailures]),
    );
    for (const m of stateful) m.load!(s.modules[m.file] as never);
  },
  merge: {
    modules: (a: Record<string, object>, b: Record<string, object>) => {
      for (const k of Object.keys(b))
        a[k] = mergeState(
          a[k] as Record<string, unknown>,
          b[k] as Record<string, unknown>,
          mergeRules[k],
        );
      return a;
    },
  },
};

if (isMainScan(import.meta.url)) await runScanCli(scan);
