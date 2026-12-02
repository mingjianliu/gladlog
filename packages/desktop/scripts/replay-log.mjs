// scripts/replay-log.mjs
import { appendFileSync, readFileSync, writeFileSync } from "fs";

const arg = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? dflt : process.argv[i + 1];
};
const source = arg("source", null);
const dest = arg("dest", null);
const chunk = Number(arg("chunk", "500"));
const interval = Number(arg("interval", "300"));
if (!source || !dest) {
  console.error(
    "usage: node replay-log.mjs --source <log> --dest <dest> [--chunk N] [--interval ms]",
  );
  process.exit(1);
}
// Its lines split off the bytes, never one whole-file string: a log can
// decode past V8's string limit (GH #228 / T451; codex 85-tk-L2-T451-1 #2:
// a 569,766,147-byte log threw ERR_STRING_TOO_LONG here). The same lines as
// `text.split("\n")` — 0x0A never occurs inside a UTF-8 sequence.
const bytes = readFileSync(source);
const lines = [];
for (let start = 0; ;) {
  const rest = bytes.subarray(start);
  const nl = rest.indexOf(0x0a);
  if (nl === -1) {
    lines.push(rest.toString("utf8"));
    break;
  }
  lines.push(rest.subarray(0, nl).toString("utf8"));
  start += nl + 1;
}
writeFileSync(dest, "");
let i = 0;
const timer = setInterval(() => {
  if (i >= lines.length) {
    clearInterval(timer);
    console.log(`done: ${lines.length} lines`);
    return;
  }
  appendFileSync(dest, lines.slice(i, i + chunk).join("\n") + "\n");
  i += chunk;
  process.stdout.write(`\r${i}/${lines.length}`);
}, interval);
