// Full-pipeline throughput benchmark + soak test: GladLogParser (L1+L2+L3),
// reporting line rate / match count / diagnostics
import { GladLogParser } from "../src/api";
import { forEachLogFileLine } from "../src/logFile";
import { readManifest } from "../src/logManifest";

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
      // the shared reader: gzip by magic, and a file with no combat-log line
      // throws (counted in errors=) instead of benchmarking 0 events (T452)
      forEachLogFileLine(f, (line) => { p.push(line); lines++; });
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
