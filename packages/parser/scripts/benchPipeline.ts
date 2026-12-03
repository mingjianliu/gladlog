// Full-pipeline throughput benchmark + soak test: GladLogParser (L1+L2+L3),
// reporting line rate / match count / diagnostics
import { GladLogParser } from "../src/api";
import { readManifest } from "../src/logManifest";
import { streamLogLines } from "./streamLogLines";

async function main() {
  let files = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  const mi = process.argv.indexOf("--manifest");
  if (mi > -1) files = readManifest(process.argv[mi + 1]!);
  let lines = 0,
    matches = 0,
    shuffles = 0,
    diags = 0,
    dropped = 0,
    errors = 0;
  const t0 = Date.now();
  for (const [idx, f] of files.entries()) {
    // a file's counts join the totals only when it read to the end (T477,
    // codex 85-tk-L9-T452-1c #4: a gzip whose trailer failed still added its
    // lines and matches beside errors=1)
    const one = { lines: 0, matches: 0, shuffles: 0, diags: 0, dropped: 0 };
    try {
      const p = new GladLogParser();
      p.on("match", () => one.matches++);
      p.on("shuffle", () => one.shuffles++);
      p.on("diagnostic", () => one.diags++);
      await streamLogLines(f, (line) => {
        p.push(line);
        one.lines++;
      });
      p.end();
      one.dropped = p.stats().linesDropped;
      lines += one.lines;
      matches += one.matches;
      shuffles += one.shuffles;
      diags += one.diags;
      dropped += one.dropped;
    } catch (e) {
      errors++;
      console.error(`ERROR ${f}: ${(e as Error).message}`);
    }
    if ((idx + 1) % 100 === 0) console.error(`${idx + 1}/${files.length}`);
  }
  const secs = (Date.now() - t0) / 1000;
  console.log(
    `PIPELINE files=${files.length} lines=${lines} secs=${secs.toFixed(1)} rate=${Math.round(lines / secs).toLocaleString()}/s matches=${matches} shuffles=${shuffles} diags=${diags} dropped=${dropped} errors=${errors}`,
  );
  if (errors > 0) process.exitCode = 1;
}
main();
