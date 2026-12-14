import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

// scan.ts writes a single derived JSON object per perspective. This reader
// deliberately has no log-path parameter. Archives go through forEachContext.
export function readCapture(root: string, view: string | number): string {
  return readRoundArtifact(join(root, "out"), view);
}

/** One numbered JSON document (view, fact capture, or single round).
 * Never pass an archive path. Bound the compressed and expanded sizes. */
export function readRoundArtifact(dir: string, view: string | number): string {
  if (!/^[1-9][0-9]*$/.test(String(view))) throw Error("invalid view id");
  const path = join(dir, view + ".gz");
  const limit = 64 * 1024 * 1024;
  if (statSync(path).size > limit) throw Error("oversized round capture");
  return gunzipSync(readFileSync(path), { maxOutputLength: limit }).toString(
    "utf8",
  );
}
