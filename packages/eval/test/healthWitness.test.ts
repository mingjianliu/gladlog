import { createHash } from "node:crypto";

import { parseLine } from "@gladlog/parser";
import { describe, expect, it } from "vitest";

import { auditHealthCapture } from "../scripts/roundState/healthAudit";
import { healthWitness } from "../scripts/roundState/healthWitness";

const row = (timestamp: number, lineIndex: number, hp = 1, maxHp = 2) => ({
  timestamp, lineIndex, hp, maxHp,
});

describe("raw health witness", () => {
  it("pins freshness, line order, rounding and the zero boundary", () => {
    const read = healthWitness([
      row(2000, 6, 0), row(100, 2, 1, 3), row(100, 1),
      row(2000, 5), row(2500, 7, 1, 100000), row(3000, 8, 3, 2),
    ]);
    expect(read(99).value).toBeNull();
    expect(read(1600).value).toBe("2|100|33.3|3");
    expect(read(1601).value).toBeNull();
    expect(read(2000).value).toBe("6|2000|0|2");
    expect(read(2500).value).toBe("7|2500|0.001|100000");
    expect(read(3000).value).toBeNull();
    expect(read(100).value).toBe("2|100|33.3|3");
  });

  it("keeps life evidence separate from a numeric sample", () => {
    const read = healthWitness([row(100, 1), row(400, 8, 3, 2)], {
      deaths: [row(400, 7), row(100, 2), row(300, 6)],
      resurrected: [row(200, 3), row(300, 5)],
    });
    expect(read(100)).toMatchObject({ value: "1|100|50|2", death: { line: 2, ms: 100 } });
    expect(read(200).death).toBeNull();
    expect(read(300).death).toEqual({ line: 6, ms: 300 });
    expect(read(400)).toMatchObject({ value: null, death: null });
  });

  it("reports the original death line until resurrection without inventing HP", () => {
    const read = healthWitness([], { deaths: [row(90, 3)], resurrected: [row(110, 4)] });
    expect(read(89).value).toBeNull();
    expect(read(109).value).toBe("death|3|90");
    expect(read(110).value).toBeNull();
  });
});

it("isolates legacy cap repair and refuses a fabricated percent", () => {
  const sample = { ...row(50, 4, 125, 100), correctedMax: 250 };
  expect(healthWitness([sample])(50).value).toBeNull();
  expect(healthWitness([sample], undefined, true)(50).value).toBe("4|50|50|250");
  expect(healthWitness([row(50, 2, -1)])(50).cause).toBe("negative-or-invalid-health");
  expect(healthWitness([row(50, 3, 0, 0)])(50).cause).toBe("nonpositive-cap");
  expect(healthWitness([])(99).cause).toBe("no-sample-entire-round");
});

it("re-reads raw rows when expected and actual agree on the wrong death line", () => {
  const raw = '6/30/2026 12:00:01.500  UNIT_DIED,0000000000000000,nil,0x80000000,0x80000000,Player-1-A,"Alice-X",0x511,0x80000000,0';
  const start = parseLine(raw)!.timestamp;
  const check = (line: number) => {
    const both = `death|${line}|${start}`;
    return auditHealthCapture({
      start, end: start + 1000,
      hash: createHash("sha256").update(raw).digest("hex"),
      facts: [["health", "Player-1-A@1000", both, both]],
    }, [raw]);
  };
  expect(check(0)).toMatchObject({ deathObservations: 1, disagreements: 0 });
  expect(check(1)).toMatchObject({ deathObservations: 0, disagreements: 1 });
});
