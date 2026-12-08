// scripts/replay-log.mjs
import { constants, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

const arg = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? dflt : process.argv[i + 1];
};
const source = arg("source", null);
const dest = arg("dest", null);
const chunk = Number(arg("chunk", "500"));
const intervalArg = arg("interval", "300");
const interval = intervalArg?.trim() ? Number(intervalArg) : NaN;
if (!source || !dest) {
  console.error(
    "usage: node replay-log.mjs --source <log> --dest <dest> [--chunk N] [--interval ms]",
  );
  process.exit(1);
}
if (!Number.isSafeInteger(chunk) || chunk < 1) {
  console.error("--chunk must be a positive safe integer");
  process.exit(1);
}
if (!Number.isInteger(interval) || interval < 0 || interval > 2_147_483_647) {
  console.error("--interval must be a non-negative integer within the timer range");
  process.exit(1);
}

async function replay(input, output, size) {
  const buffer = Buffer.allocUnsafe(64 * 1024);
  let remaining = size;
  let lines = 0;
  let batchLines = 0;
  await delay(interval);
  while (remaining > 0) {
    const { bytesRead } = await input.read(buffer, 0, Math.min(remaining, buffer.length));
    if (!bytesRead) throw new Error("source log was truncated during replay");
    remaining -= bytesRead;
    const bytes = buffer.subarray(0, bytesRead);
    let start = 0;
    for (let nl = bytes.indexOf(10); nl !== -1; nl = bytes.indexOf(10, nl + 1)) {
      lines++;
      if (++batchLines === chunk) {
        writeFileSync(output.fd, bytes.subarray(start, nl + 1));
        start = nl + 1;
        process.stdout.write(`\r${lines} lines`);
        await delay(interval);
        batchLines = 0;
      }
    }
    writeFileSync(output.fd, bytes.subarray(start));
  }
  // The original split("\n") replay terminates its final (possibly empty) line.
  writeFileSync(output.fd, "\n");
  console.log(`\ndone: ${lines + 1} lines`);
}

const input = await open(source, "r");
try {
  const src = await input.stat({ bigint: true });
  if (!src.isFile()) throw new Error("source must be a regular file");
  const output = await open(dest, constants.O_WRONLY | constants.O_CREAT);
  try {
    const dst = await output.stat({ bigint: true });
    if (src.dev === dst.dev && src.ino === dst.ino)
      throw new Error("source and destination are the same file");
    await output.truncate(0);
    await replay(input, output, Number(src.size));
  } finally {
    await output.close();
  }
} finally {
  await input.close();
}
