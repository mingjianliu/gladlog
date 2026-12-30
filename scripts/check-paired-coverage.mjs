// A coverage check only. The caller supplies an independent inventory of expected views.
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
} from "node:fs";
import process from "node:process";
import { fileURLToPath } from "node:url";

function inventory(file) {
  // Some hosts do not provide O_NOFOLLOW. Reject a link even on those hosts.
  if (!lstatSync(file).isFile()) throw new Error("Expected a regular file");
  const fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = fstatSync(fd, { bigint: true });
    if (!stat.isFile()) throw new Error("Expected a regular file");
    const contents = new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(fd));
    const end = fstatSync(fd, { bigint: true });
    if (stat.size !== end.size || stat.ctimeNs !== end.ctimeNs || stat.mtimeNs !== end.mtimeNs) {
      throw new Error("Input changed while reading");
    }
    return { identity: [stat.dev, stat.ino].join("/"), contents };
  } finally {
    closeSync(fd);
  }
}

function parse(contents, side) {
  const rows = new Map();
  const lines = contents.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  for (const [i, line] of lines.entries()) {
    let key;
    try {
      key = JSON.parse(line);
    } catch {
      throw new Error(side + " invalid JSON at line " + (i + 1));
    }
    if (
      !Array.isArray(key) ||
      key.length !== 3 ||
      !key.every((x) => typeof x === "string" && x.trim().length > 0 && x.trim() === x)
    ) {
      throw new Error(side + " expected three nonempty string IDs at line " + (i + 1));
    }
    const id = JSON.stringify(key);
    if (rows.has(id))
      throw new Error(side + " duplicate at lines " + rows.get(id) + ", " + (i + 1));
    rows.set(id, i + 1);
  }
  return rows;
}

// Keep identifiers out of logs. Missing rows refer to the reference file,
// unexpected rows to the corresponding arm. Line numbers are one-based.
function difference(source, ...others) {
  let count = 0;
  const examples = [];
  for (const [id, line] of source) {
    if (others.some((other) => other.has(id))) continue;
    count++;
    if (examples.length < 5) examples.push(line);
  }
  return { count, examples };
}

export function checkCoverage(expected, before, after) {
  const ref = parse(expected, "expected");
  if (!ref.size) throw new Error("Empty expected inventory");
  const base = parse(before, "before");
  const head = parse(after, "after");
  const gaps = {
    missingBefore: difference(ref, base),
    missingAfter: difference(ref, head),
    missingBoth: difference(ref, base, head),
    extraBefore: difference(base, ref),
    extraAfter: difference(head, ref),
  };
  return {
    expected: ref.size,
    before: base.size,
    after: head.size,
    gaps,
    sameCoverage: Object.values(gaps).every(({ count }) => count === 0),
  };
}

// Node resolves the module path even when argv retains a symlink such as /tmp.
const main =
  import.meta.main ??
  (process.argv[1] &&
    existsSync(process.argv[1]) &&
    realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)));
if (main) {
  try {
    if (process.argv.length !== 5) {
      throw new Error("Usage: node scripts/check-paired-coverage.mjs EXPECTED BEFORE AFTER");
    }
    const files = process.argv.slice(2).map(inventory);
    if (new Set(files.map((f) => f.identity)).size !== 3) throw new Error("Reused input file");
    const result = checkCoverage(...files.map((f) => f.contents));
    console.log(JSON.stringify(result, null, 2));
    if (!result.sameCoverage) process.exitCode = 1;
  } catch (error) {
    console.error(error.code ?? error.message);
    process.exitCode = 2;
  }
}
