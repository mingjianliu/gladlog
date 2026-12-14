import { readFileSync } from "node:fs";

import { readManifest } from "../../src/corpus/logLines";

// An empty selection means all rounds in this file.
export function readRoundManifest(list: string) {
  const files = new Map<string, Set<number>>();
  if (list.endsWith(".json")) {
    for (const row of JSON.parse(readFileSync(list, "utf8"))) {
      if (typeof row?.[2] !== "string" || !row[2] || !Number.isSafeInteger(row[5]))
        throw Error("Invalid round manifest");
      if (!files.has(row[2])) files.set(row[2], new Set());
      if (files.get(row[2])!.has(row[5]))
        throw Error("Duplicate manifest round");
      files.get(row[2])!.add(row[5]);
    }
  } else
    for (const file of readManifest(list)) {
      if (!file || files.has(file))
        throw Error("Missing or duplicate log path");
      files.set(file, new Set());
    }
  if (!files.size) throw Error("Empty round manifest");
  return files;
}
