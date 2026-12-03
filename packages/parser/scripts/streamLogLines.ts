// benchPipeline's streamed log reader (pipeline T452 review 2, T477): one
// log, line by line, without holding the whole file — the shared whole-file
// reader raised the 570 MB log's peak RSS from 1.58 to 2.40 GB.
import { createReadStream } from "node:fs";
import { PassThrough, Readable, type Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { StringDecoder } from "node:string_decoder";
import { createGunzip } from "node:zlib";

import { isUsableLogLine, noUsableLogLines } from "../src/logFile";

const isGzipHead = (b: Buffer): boolean =>
  b.length >= 2 && b[0] === 0x1f && b[1] === 0x8b;

/**
 * Calls `onLine` for each line of the log at `path` (split on "\n", a
 * trailing "\r" dropped), gunzipped when the path ends in `.gz` or its first
 * bytes are gzip's magic — as the shared reader decides — and throws
 * `noUsableLogLines` for a file with no combat-log line.
 *
 * T477 (codex 85-tk-L9-T452-1c):
 *  - #2: gzip is told from the stream's own first chunk, never a positional
 *    read, so a pipe (`/dev/stdin`, a FIFO) reads as T451 read it (a
 *    positional read at offset 0 is ESPIPE on a pipe);
 *  - #1: the stages are joined by `stream.pipeline`, so an error on the
 *    source of a gzip rejects this promise instead of killing the process;
 *  - #3: the source is destroyed on every exit, so a file that fails early
 *    (a bad gzip, a directory) leaves no descriptor open.
 * Lines already delivered stay delivered: a caller that must not count a
 * file that fails part-way keeps its own per-file tally (#4).
 */
export async function streamLogLines(
  path: string,
  onLine: (line: string) => void,
): Promise<void> {
  const src = createReadStream(path);
  try {
    const it = src[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
    const first = await it.next();
    const head: Buffer = first.done ? Buffer.alloc(0) : first.value;
    const gz = path.endsWith(".gz") || isGzipHead(head);
    const body = Readable.from(
      (async function* () {
        if (head.length > 0) yield head;
        for (;;) {
          const r = await it.next();
          if (r.done) return;
          yield r.value;
        }
      })(),
    );
    const decode: Transform = gz ? createGunzip() : new PassThrough();
    const text = new StringDecoder("utf8");
    let rest = "";
    let count = 0;
    let usable = false;
    const take = (line: string): void => {
      const l = line.endsWith("\r") ? line.slice(0, -1) : line;
      count++;
      if (!usable) usable = isUsableLogLine(l);
      onLine(l);
    };
    await pipeline(body, decode, async (chunks: AsyncIterable<Buffer>) => {
      for await (const chunk of chunks) {
        const parts = (rest + text.write(chunk)).split("\n");
        rest = parts.pop()!;
        for (const p of parts) take(p);
      }
    });
    rest += text.end();
    if (rest !== "") take(rest);
    if (!usable) throw noUsableLogLines(path, count);
  } finally {
    src.destroy();
  }
}
