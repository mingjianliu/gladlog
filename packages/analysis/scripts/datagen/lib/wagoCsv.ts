import fs from "fs-extra";
import path from "path";

export function parseCsv(text: string): {
  header: string[];
  rows: Record<string, string>[];
} {
  if (!text || !text.trim()) {
    return { header: [], rows: [] };
  }

  const lines: string[][] = [];
  let currentRow: string[] = [];
  let currentField = "";
  let inQuotes = false;

  let i = 0;
  while (i < text.length) {
    const char = text[i];

    if (inQuotes) {
      if (char === '"') {
        if (i + 1 < text.length && text[i + 1] === '"') {
          currentField += '"';
          i += 2;
        } else {
          inQuotes = false;
          i++;
        }
      } else {
        currentField += char;
        i++;
      }
    } else {
      if (char === '"') {
        inQuotes = true;
        i++;
      } else if (char === ",") {
        currentRow.push(currentField);
        currentField = "";
        i++;
      } else if (char === "\r" || char === "\n") {
        currentRow.push(currentField);
        currentField = "";
        lines.push(currentRow);
        currentRow = [];
        if (char === "\r" && i + 1 < text.length && text[i + 1] === "\n") {
          i += 2;
        } else {
          i++;
        }
      } else {
        currentField += char;
        i++;
      }
    }
  }

  if (
    currentRow.length > 0 ||
    currentField !== "" ||
    (text.length > 0 && text[text.length - 1] === ",")
  ) {
    currentRow.push(currentField);
    lines.push(currentRow);
  }

  if (lines.length > 0) {
    const last = lines[lines.length - 1];
    if (
      last.length === 1 &&
      last[0] === "" &&
      text[text.length - 1] !== '"' &&
      text[text.length - 1] !== ","
    ) {
      lines.pop();
    }
  }

  if (lines.length === 0) {
    return { header: [], rows: [] };
  }

  const header = lines[0];
  const rows: Record<string, string>[] = [];

  for (let r = 1; r < lines.length; r++) {
    const rowData = lines[r];
    if (rowData.length === 1 && rowData[0] === "" && header.length > 1) {
      continue;
    }
    const row: Record<string, string> = {};
    for (let c = 0; c < header.length; c++) {
      row[header[c]] = rowData[c] !== undefined ? rowData[c] : "";
    }
    rows.push(row);
  }

  return { header, rows };
}

/** wago.tools' product key of the live retail client. The builds API returns
 * every product it tracks — the public test realm (`wowt`), the PTR
 * (`wowxptr`), beta, Classic — and ignores the `branch` / `product` query
 * parameters, so the highest version over the whole answer is a test-realm
 * build whenever one is up (2026-11-22: 12.1.7.71087 on `wowt` while live was
 * 12.1.5.70961). Maintainer ruling 2026-11-22: a build that is not live is not
 * used. */
export const LIVE_RETAIL_PRODUCT = "wow";

const compareVersions = (a: string, b: string) => {
  const aParts = a.split(".").map((s) => parseInt(s, 10) || 0);
  const bParts = b.split(".").map((s) => parseInt(s, 10) || 0);
  const maxLen = Math.max(aParts.length, bParts.length);
  for (let i = 0; i < maxLen; i++) {
    const aVal = aParts[i] ?? 0;
    const bVal = bParts[i] ?? 0;
    if (aVal !== bVal) {
      return aVal - bVal;
    }
  }
  return 0;
};

/**
 * The highest LIVE retail build in a wago.tools `/api/builds` answer: the
 * entries under the `wow` key of the by-product object, or the entries whose
 * own `product` is `wow` when the answer is a flat list. Entries of any other
 * product never count, and an answer with no live entry is an error — never
 * a fallback to "the highest of whatever came back".
 */
export function latestLiveBuild(data: unknown): string {
  let entries: { version?: unknown; product?: unknown }[] = [];
  if (Array.isArray(data)) {
    entries = data.filter(
      (e) => e && typeof e === "object" && e.product === LIVE_RETAIL_PRODUCT,
    );
  } else if (data && typeof data === "object") {
    const live = (data as Record<string, unknown>)[LIVE_RETAIL_PRODUCT];
    if (Array.isArray(live)) {
      entries = live.filter(
        (e) =>
          e &&
          typeof e === "object" &&
          (e.product === undefined || e.product === LIVE_RETAIL_PRODUCT),
      );
    }
  }

  // Shape check on the build number: this value is interpolated into cache file
  // names and URLs, so validating it guards against path poisoning if the API is
  // hijacked (final review F6)
  const versions = entries.map((e) => e.version);
  for (const v of versions) {
    if (typeof v !== "string" || !/^\d+\.\d+\.\d+\.\d+$/.test(v)) {
      throw new Error(`Unexpected build version format: ${String(v)}`);
    }
  }
  if (versions.length === 0) {
    throw new Error(
      `No live retail build (product "${LIVE_RETAIL_PRODUCT}") in the build list`,
    );
  }
  return (versions as string[]).reduce((hi, v) =>
    compareVersions(v, hi) > 0 ? v : hi,
  );
}

/** wago's latest LIVE retail build. Not exported: the only way to it is
 * `DATAGEN_BUILD=latest-live` through `resolveBuild` (pipeline T453). */
async function fetchLatestBuild(): Promise<string> {
  const url = "https://wago.tools/api/builds";
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to fetch build list: ${res.statusText}`);
  }
  return latestLiveBuild(await res.json());
}

/** A build number as wago keys its tables: `12.1.5.70391`. */
const BUILD_RE = /^\d+\.\d+\.\d+\.\d+$/;

/**
 * `build` itself when it is a build number, else a throw naming where it came
 * from (pipeline T453): every wago request and every cache key goes through
 * it, so an empty or missing checked-in build (`?build=`,
 * `?build=undefined`), a flag taken for a build or a literal `latest-live`
 * never reaches wago, where an empty build is answered with the latest one.
 */
export function assertBuild(build: unknown, from: string): string {
  if (typeof build === "string" && BUILD_RE.test(build)) return build;
  throw new Error(
    `Not a build number (${from}): ${JSON.stringify(build)} — expected a.b.c.d, e.g. DATAGEN_BUILD=12.1.5.70391, or DATAGEN_BUILD=${LATEST_LIVE}`,
  );
}

/** `DATAGEN_BUILD`'s opt-in value: take wago's latest live retail build,
 * printed, instead of a pinned number. */
export const LATEST_LIVE = "latest-live";

/**
 * The build a run was told to use, or undefined when it was told none:
 * explicit CLI argument > DATAGEN_BUILD (the batch pin). `DATAGEN_BUILD=
 * latest-live` resolves to wago's latest LIVE retail build (`latestLiveBuild`)
 * and prints which one. `||`: an empty argument or variable is absent.
 * For the scripts whose fallback below the pin is a checked-in build
 * (genSpellIcons / genSpecIcons: the manifest's; genConditionalCooldowns:
 * the inventory's).
 */
export async function pinnedBuild(
  explicit?: string,
): Promise<string | undefined> {
  if (explicit) return explicit;
  const env = process.env.DATAGEN_BUILD;
  if (!env) return undefined;
  if (env !== LATEST_LIVE) return env;
  const build = await fetchLatestBuild();
  console.error(
    `DATAGEN_BUILD=${LATEST_LIVE}: wago's latest live build is ${build}`,
  );
  return build;
}

/**
 * The build of a script whose fallback below the pin is the checked-in
 * `datagen-manifest.json` (genSpellIcons / genSpecIcons): the pin
 * (`pinnedBuild`), else the manifest's build, else refused (`resolveBuild`).
 * A manifest that is there but holds no build number is refused, not read as
 * "no manifest" (T453: `{"build": ""}` sent `?build=`, `{}` `?build=undefined`).
 */
export async function pinnedOrManifestBuild(
  manifestPath: string,
): Promise<string> {
  const pinned = await pinnedBuild();
  if (pinned) return pinned;
  if (!fs.existsSync(manifestPath)) return resolveBuild();
  return assertBuild(
    (fs.readJsonSync(manifestPath) as { build?: unknown }).build,
    manifestPath,
  );
}

/**
 * Build-number resolution for every datagen script (single source):
 * explicit CLI argument > DATAGEN_BUILD (the batch pin, or `latest-live`).
 * With neither it throws: a run never picks a build by itself (pipeline
 * T453, retro #9 — an unpinned run took wago's newest build, once a test
 * realm's, and a batch with no pin could straddle a new build). Scripts must
 * not look up a build of their own: per-script resolution is how
 * genSpellIcons ran a whole batch on a stale manifest build while every
 * other artifact was on the new one (2026-08-11).
 */
export async function resolveBuild(explicit?: string): Promise<string> {
  const build = await pinnedBuild(explicit);
  if (build) return build;
  throw new Error(
    `No build pinned: set DATAGEN_BUILD=<build> (the live retail build, docs/commands/update-wow-data.md step 2), or DATAGEN_BUILD=${LATEST_LIVE} to take wago's latest live build`,
  );
}

export async function fetchTable(
  table: string,
  build: string,
  cacheDir?: string,
  locale?: string,
): Promise<string> {
  assertBuild(build, `fetchTable ${table}`);
  let cacheFile: string | undefined;
  const cacheKey = locale
    ? `${table}-${locale}-${build}.csv`
    : `${table}-${build}.csv`;
  if (cacheDir) {
    cacheFile = path.join(cacheDir, cacheKey);
    if (fs.existsSync(cacheFile)) {
      return fs.readFileSync(cacheFile, "utf8");
    }
  }

  const url =
    `https://wago.tools/db2/${table}/csv?build=${encodeURIComponent(build)}` +
    (locale ? `&locale=${encodeURIComponent(locale)}` : "");
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(
      `Failed to fetch table ${table} for build ${build}: status ${res.status}`,
    );
  }

  const text = await res.text();

  if (cacheDir && cacheFile) {
    fs.ensureDirSync(cacheDir);
    fs.writeFileSync(cacheFile, text, "utf8");
  }

  return text;
}

export function assertColumns(
  header: string[],
  required: string[],
  table: string,
): void {
  const missing = required.filter((col) => !header.includes(col));
  if (missing.length > 0) {
    throw new Error(`Table ${table} is missing columns: ${missing.join(", ")}`);
  }
}

export function assertMinRows(
  rows: unknown[],
  min: number,
  what: string,
): void {
  if (rows.length < min) {
    throw new Error(
      `Expected at least ${min} rows for ${what}, but got ${rows.length}`,
    );
  }
}

/**
 * A client GameTable (tab-separated, one row per level) by its FileDataID, at
 * `build`, through wago's CASC endpoint. An unknown build is a 400 there, so a
 * mistyped pin fails here rather than returning another build's table (the
 * endpoint without a version serves a different product's file).
 */
export async function fetchGameTable(
  fileDataId: number,
  name: string,
  build: string,
  cacheDir?: string,
): Promise<string> {
  assertBuild(build, `game table ${name}`);
  const cacheFile = cacheDir
    ? path.join(cacheDir, `gt-${name}-${build}.txt`)
    : undefined;
  if (cacheFile && fs.existsSync(cacheFile)) {
    return fs.readFileSync(cacheFile, "utf8");
  }
  const url = `https://wago.tools/api/casc/${fileDataId}?version=${encodeURIComponent(build)}`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(
      `Failed to fetch game table ${name} (${fileDataId}) for build ${build}: status ${res.status}`,
    );
  }
  const text = await res.text();
  if (cacheDir && cacheFile) {
    fs.ensureDirSync(cacheDir);
    fs.writeFileSync(cacheFile, text, "utf8");
  }
  return text;
}
