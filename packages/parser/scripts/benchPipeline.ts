// Full-pipeline throughput benchmark + soak test: GladLogParser (L1+L2+L3),
// reporting line rate / match count / diagnostics
import { closeSync, createReadStream, openSync, readSync } from "node:fs";
import { createInterface } from "node:readline";
import { createGunzip } from "node:zlib";

import { GladLogParser } from "../src/api";
import { isUsableLogLine, noUsableLogLines } from "../src/logFile";
import { readManifest } from "../src/logManifest";

/** A streamed soak test keeps a streamed reader (T452 review 2: the shared
 * whole-file reader raised the 570 MB log's peak RSS from 1.58 to 2.40 GB):
 * gunzipped when the path ends in `.gz` or starts with gzip's magic, as the
 * shared reader decides, and a file with no combat-log line throws its error
 * (`noUsableLogLines`, counted in errors=) instead of benchmarking 0 events. */
async function streamLogLines(path: string, onLine: (line: string) => void): Promise<void> {
  const head = Buffer.alloc(2);
  const fd = openSync(path, "r");
  const n = readSync(fd, head, 0, 2, 0);
  closeSync(fd);
  const gz = path.endsWith(".gz") || (n === 2 && head[0] === 0x1f && head[1] === 0x8b);
  const raw = createReadStream(path);
  const rl = createInterface({ input: gz ? raw.pipe(createGunzip()) : raw, crlfDelay: Infinity });
  let usable = false;
  let count = 0;
  for await (const line of rl) {
    count++;
    if (!usable) usable = isUsableLogLine(line);
    onLine(line);
  }
  if (!usable) throw noUsableLogLines(path, count);
}

async function main() {
  let files = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  const mi = process.argv.indexOf("--manifest");
  if (mi > -1) files = readManifest(process.argv[mi + 1]!);
  let lines = 0, matches = 0, shuffles = 0, diags = 0, dropped = 0, errors = 0;
  const t0 = Date.now();
  for (const [idx, f] of files.entries()) {
    try {
      const p = new GladLogParser();
      p.on("match", () => matches++);
      p.on("shuffle", () => shuffles++);
      p.on("diagnostic", () => diags++);
      await streamLogLines(f, (line) => { p.push(line); lines++; });
      p.end();
      dropped += p.stats().linesDropped;
    } catch (e) { errors++; console.error(`ERROR ${f}: ${(e as Error).message}`); }
    if ((idx + 1) % 100 === 0) console.error(`${idx + 1}/${files.length}`);
  }
  const secs = (Date.now() - t0) / 1000;
  console.log(`PIPELINE files=${files.length} lines=${lines} secs=${secs.toFixed(1)} rate=${Math.round(lines / secs).toLocaleString()}/s matches=${matches} shuffles=${shuffles} diags=${diags} dropped=${dropped} errors=${errors}`);
  if (errors > 0) process.exitCode = 1;
}
main();
