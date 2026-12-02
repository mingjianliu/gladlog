/**
 * scan5Rows.ts — the rows of named checks from saved corpusFactScan5 JSON
 * reports, with each kind's in-total flag read by the scan's own `inTotal`
 * (no corpus walk). For a lane that needs the rows of a few checks from a
 * report kept on another machine.
 *
 *   npx tsx packages/eval/scripts/scan5Rows.ts --checks a,b \
 *     --in <corpusFactScan5.json> [--in <…>] --out <file> [--all]
 *
 * Per input: per check, `checked`, the in-total rows and distinct facts, and
 * the count per kind (`[not in the total]` marked); then every in-total row
 * (every row with `--all`), one JSON object per line.
 */
import { readFileSync, writeFileSync } from "node:fs";

import { scan } from "./corpusFactScan5";

interface IRow {
  check: string;
  kind: string;
  fact: string;
  [k: string]: unknown;
}

const argv = process.argv.slice(2);
const many = (flag: string): string[] =>
  argv.flatMap((a, i) => (a === flag && argv[i + 1] ? [argv[i + 1]!] : []));
const one = (flag: string): string | undefined => many(flag)[0];

const checks = (one("--checks") ?? "").split(",").filter(Boolean);
const inputs = many("--in");
const outFile = one("--out");
const all = argv.includes("--all");
if (checks.length === 0 || inputs.length === 0) {
  console.error("usage: scan5Rows.ts --checks a,b --in <json> [--in …] --out <file> [--all]");
  process.exit(2);
}

const trim = (v: unknown): unknown =>
  typeof v === "string" && v.length > 400 ? `${v.slice(0, 400)}…` : v;

const out: string[] = [];
for (const file of inputs) {
  const d = JSON.parse(readFileSync(file, "utf8")) as {
    contexts?: number;
    checked?: Record<string, number>;
    violations: IRow[] | Record<string, IRow[]>;
  };
  const rows = Array.isArray(d.violations)
    ? d.violations
    : Object.values(d.violations).flat();
  out.push(`# ${file}: ${d.contexts ?? "?"} contexts`);
  const picked = rows.filter((r) => checks.includes(r.check));
  for (const c of checks) {
    const mine = picked.filter((r) => r.check === c);
    const inTot = mine.filter((r) => scan.inTotal!(c, r.kind));
    out.push(
      `${c}: checked ${d.checked?.[c] ?? "?"} / in-total ${inTot.length} (distinct facts ${new Set(inTot.map((r) => r.fact)).size}) / rows ${mine.length}`,
    );
    const byKind = new Map<string, number>();
    for (const r of mine) byKind.set(r.kind, (byKind.get(r.kind) ?? 0) + 1);
    for (const [k, n] of [...byKind].sort((a, b) => b[1] - a[1]))
      out.push(`  ${k}: ${n}${scan.inTotal!(c, k) ? "" : "  [not in the total]"}`);
  }
  for (const r of picked)
    if (all || scan.inTotal!(r.check, r.kind))
      out.push(
        JSON.stringify(
          Object.fromEntries(Object.entries(r).map(([k, v]) => [k, trim(v)])),
        ),
      );
}
if (outFile) writeFileSync(outFile, `${out.join("\n")}\n`);
console.log(out.filter((l) => !l.startsWith("{")).join("\n"));
