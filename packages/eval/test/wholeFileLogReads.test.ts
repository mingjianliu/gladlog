/**
 * Pipeline T451 (GH #228 reopened): a combat log file is read through the
 * one reader (`@gladlog/parser/src/logFile`, re-exported by
 * `src/corpus/logLines`) — its lines, never the whole file as one string.
 * 112 readers decoded archives whole (`gunzipSync(raw).toString()`) and
 * threw past V8's string limit on a 570 MB wide log; most caught that as
 * "no file". This pins the class: a new whole-file decode of a log turns
 * this red. Deliberate exceptions are listed with their reason.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

const ROOT = join(__dirname, "../../..");

/** gunzipSync outside the reader, each checked by hand */
const GUNZIP_ALLOWED: Record<string, string> = {
  "packages/parser/src/logFile.ts": "the reader itself",
  "packages/eval/scripts/roundState/readCapture.ts":
    "one derived, size-limited JSON snapshot per numbered view, never a combat archive",
  "packages/desktop/src/main/matchFactsFile.ts":
    "the app's own derived JSON (facts.json.gz, under 2 MB a match), never a combat log",
  "packages/corpus-tools/src/feedClient.ts":
    "the retired feed's network download (decodeRawPayload returns text by API)",
  "packages/log-pipeline/src/collectLogs.ts":
    "gunzips a sync segment to a Buffer and appends the bytes; never decoded",
};

/** a whole-file utf8 read of a log fed to a parser, each checked by hand */
const UTF8_ALLOWED: Record<string, string> = {
  "packages/desktop/scripts/make-report-fixture.mjs":
    "plain-node .mjs fixture maker for one small log (cannot import TS)",
};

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
  // slash-separated on every platform: the registers below are (codex
  // 85-tk-L2-T451-1 #9)
  rel: relative(ROOT, p).split(sep).join("/"),
  text: readFileSync(p, "utf8"),
}));

describe("整份日志一律逐行读(T451)", () => {
  it("扫到了仓库源码(防止扫描本身空跑)", () => {
    expect(files.length).toBeGreaterThan(500);
    expect(files.some((f) => f.rel === "packages/parser/src/logFile.ts")).toBe(
      true,
    );
  });

  it("gunzipSync 只出现在登记过的地方", () => {
    const hits = files
      .filter((f) => /\bgunzipSync\(/.test(f.text))
      .map((f) => f.rel)
      .filter((rel) => !(rel in GUNZIP_ALLOWED));
    expect(hits).toEqual([]);
  });

  it("没有把 readFileSync(…, utf8) 的整串直接切行喂给解析器", () => {
    const pat =
      /readFileSync\([^;]*?["']utf-?8["']\)\.split\(["']\\n["']\)\)\s*\{?\s*(?:p|parser)\.push\(/;
    // …or of a path named as a log, split at all (codex 85-tk-L2-T451-1
    // #2: replay-log.mjs kept `readFileSync(source, "utf-8").split("\n")` in
    // `lines` before use)
    const logPath =
      /readFileSync\(\s*(?:[A-Za-z_.]*\.)?\b(?:log\w*|\w*Log\w*|\w*[sS]ource\w*|archive\w*|\w*Archive\w*|raw\w*|\w*Raw\w*)\s*,\s*["']utf-?8["']\s*\)\s*\.split\(\s*(?:["']\\n["']|\/(?:\\r\?)?\\n\/)\s*\)/;
    // the pattern itself: the old replay line, not a non-log read (codex
    // 85-tk-L2-T451-2 #3: `catalogPath` holds "log")
    expect(
      logPath.test('const lines = readFileSync(source, "utf-8").split("\\n");'),
    ).toBe(true);
    // …and its variants (codex 85-tk-L2-T451-3 #2)
    for (const v of [
      'readFileSync(source, "utf-8").split(/\\n/)',
      'readFileSync(source, "utf-8").split(/\\r?\\n/)',
      'readFileSync(sourcePath, "utf8").split("\\n")',
    ])
      expect(logPath.test(v), v).toBe(true);
    expect(
      logPath.test('const f = readFileSync(catalogPath, "utf8").split(",");'),
    ).toBe(false);
    expect(
      logPath.test('const f = readFileSync(catalogPath, "utf8").split("\\n");'),
    ).toBe(false);
    const hits = files
      .filter(
        (f) =>
          pat.test(f.text) ||
          logPath.test(f.text) ||
          /parseLogCombats\(\s*readFileSync\(/.test(f.text),
      )
      .map((f) => f.rel)
      .filter((rel) => !(rel in UTF8_ALLOWED));
    expect(hits).toEqual([]);
  });

  it("登记的例外都还在(过期的条目要删)", () => {
    for (const rel of Object.keys(GUNZIP_ALLOWED))
      expect(files.find((f) => f.rel === rel)?.text ?? "", rel).toMatch(
        /\bgunzipSync\(/,
      );
    for (const rel of Object.keys(UTF8_ALLOWED))
      expect(
        files.find((f) => f.rel === rel),
        rel,
      ).toBeDefined();
  });
});
