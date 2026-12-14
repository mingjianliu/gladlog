import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

import { expect, it } from "vitest";

import { readRoundArtifact } from "../scripts/roundState/readCapture";
import { readRoundManifest } from "../scripts/roundState/roundManifest";

it("accepts numbered round documents only and validates the text manifest", () => {
  const dir = mkdtempSync(join(tmpdir(), "round-artifact-"));
  try {
    const body = JSON.stringify({ start: 123, lines: ["治疗波"] });
    writeFileSync(join(dir, "1.gz"), gzipSync(body));
    expect(readRoundArtifact(dir, 1)).toBe(body);
    expect(() => readRoundArtifact(dir, "../1")).toThrow("invalid view id");
    const list = join(dir, "list.txt");
    writeFileSync(list, "  one.txt\r\n\r\ntwo.txt\n");
    expect([...readRoundManifest(list).keys()]).toEqual(["one.txt", "two.txt"]);
    writeFileSync(list, "one.txt\n one.txt\n");
    expect(() => readRoundManifest(list)).toThrow(/duplicate/i);
    writeFileSync(list, "");
    expect(() => readRoundManifest(list)).toThrow();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
