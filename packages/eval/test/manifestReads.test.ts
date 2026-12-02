/**
 * Pipeline T452 (retro #1): a manifest is read through the one reader
 * (`@gladlog/parser/src/logManifest`, re-exported by `src/corpus/logLines`),
 * which refuses a gzipped manifest, an empty one and a log handed over as one.
 * 89 files spelled it `readFileSync(manifest, "utf8").split("\n")…` (106 call
 * `readManifest` now, counting the variants this pattern misses) and
 * turned any of those into a list — a scan over it printed 0 and passed. This
 * pins the class: a new hand-split read of a manifest turns this red.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

const ROOT = join(__dirname, "../../..");

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (
      name === "node_modules" ||
      name === "dist" ||
      name === "out" ||
      name.startsWith(".")
    )
      continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) sources(p, out);
    else if (/\.(ts|mts|mjs|js)$/.test(name) && !/\.test\.ts$/.test(name))
      out.push(p);
  }
  return out;
}

const files = sources(join(ROOT, "packages")).map((p) => ({
  rel: relative(ROOT, p).split(sep).join("/"),
  text: readFileSync(p, "utf8"),
}));

/** a whole-file read of a path named as a manifest / list, split into lines */
const HAND_SPLIT =
  /(?:readFileSync|readFile)\(\s*(?:[\w.]*\.)?(?:\w*[mM]anifest\w*|listPath|flag\(\s*["']--manifest["']\s*\))!?\s*,\s*["']utf-?8["']\s*\)\)?\s*(?:\.trim\(\)\s*)?\.split\(/;

describe("清单一律走 readManifest(T452)", () => {
  it("扫到了仓库源码,且读法本身在", () => {
    expect(files.length).toBeGreaterThan(500);
    expect(
      files.find((f) => f.rel === "packages/parser/src/logManifest.ts")?.text,
    ).toMatch(/export function readManifest\(/);
  });

  it("模式本身:旧写法命中,非清单的读不命中", () => {
    for (const v of [
      'readFileSync(manifest, "utf8").split("\\n")',
      'readFileSync(args.manifest, "utf8")\n  .split("\\n")',
      '(await fs.readFile(manifestPath, "utf-8"))\n    .split("\\n")',
      'readFileSync(flag("--manifest")!, "utf8").split("\\n")',
      'readFileSync(listPath!, "utf8")\n    .trim()\n    .split("\\n")',
    ])
      expect(HAND_SPLIT.test(v), v).toBe(true);
    for (const v of [
      'JSON.parse(readFileSync(manifestPath, "utf8"))',
      'readFileSync(idsPath, "utf8").split("\\n")',
      "readManifest(manifest)",
    ])
      expect(HAND_SPLIT.test(v), v).toBe(false);
  });

  it("没有手切的清单读取", () => {
    expect(
      files.filter((f) => HAND_SPLIT.test(f.text)).map((f) => f.rel),
    ).toEqual([]);
  });
});
