import type { ICombatUnit } from "@gladlog/parser-compat";
import { describe, expect,it } from "vitest";

import { dispelActor } from "../scripts/roundState/auditRound";
import {
  bound,
  combineEvidence,
  evidence,
  observedAt,
} from "../scripts/roundState/confidence";
describe("claim evidence", () => {
  it("does not turn a later witness into an earlier observation", () => {
    const records = [{ atMs: 1001, value: "yes", ref: "line 12" }];
    expect(observedAt("ready", 1000, records, "live").evidence.level).toBe(
      "unknown",
    );
    expect(observedAt("ready", 1001, records, "live").value).toBe("yes");
    expect(observedAt("ready", 1000, records, "review").value).toBe("yes");
    expect(() => observedAt("ready", NaN, records, "live")).toThrow();
  });
  it("rejects invented precision and conflicting bounds", () => {
    const a = bound("recast", "press", ["12"], { upper: 32.04 });
    expect(a.value).toBeUndefined();
    expect(a.upper).toBe(32.04);
    expect(
      bound("cd", "gap", ["23"], { lower: 33, upper: 32 }).evidence.level,
    ).toBe("unknown");
    expect(() => bound("cd", "gap", ["23"], {})).toThrow();
    expect(() => bound("cd", "gap", ["23"], { lower: NaN })).toThrow();
  });
  it("keeps the weakest dependency and the inference ceiling", () => {
    const a = evidence("observed", "cast", "line", ["12", "12"]);
    const b = evidence("hypothesis", "reset", "mechanism", ["14"]);
    expect(combineEvidence("rule", "computed", [a, a])).toMatchObject({
      level: "derived",
      refs: ["12"],
    });
    expect(combineEvidence("rule", "computed", [b, a], "bounded").level).toBe(
      "hypothesis",
    );
    expect(combineEvidence("rule", "computed", []).level).toBe("unknown");
    expect(() => evidence("observed", "cast", "line", [])).toThrow();
  });
  it("requires the exact dispel recipient, time, spell and unambiguous actor", () => {
    const actor = (id: string) =>
      ({
        id,
        actionOut: [
          {
            srcUnitId: id,
            destUnitId: "T",
            extraSpellId: 88,
            timestamp: 123,
            logLine: { event: "SPELL_DISPEL", lineIndex: 7 },
          },
        ],
      }) as unknown as ICombatUnit;
    const u = actor("A");
    expect(dispelActor([u], 123, "T", "88").value).toBe("A");
    expect(dispelActor([u], 122, "T", "88").value).toBeUndefined();
    expect(dispelActor([u], 123, "A", "88").value).toBeUndefined();
    expect(dispelActor([u], 123, "T", "89").value).toBeUndefined();
    expect(dispelActor([u, actor("B")], 123, "T", "88").evidence.level).toBe(
      "unknown",
    );
  });
});
