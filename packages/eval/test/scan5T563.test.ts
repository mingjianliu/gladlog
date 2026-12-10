/* eslint-disable @typescript-eslint/no-explicit-any -- fake round context, the check reads it untyped */
/**
 * scan5/t563 (T563, codex 85-tk-L11-T563-1): an in-flight pre-opener
 * control answer must be credited — the line that credits another answer
 * after it (#4), an opener that is an aura-only proc (#5), the latency
 * tolerance on both sides (#7).
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import { LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { run } from "../scripts/scan5/t563";

const START = 1_000_000;
const at = (s: number) => START + s * 1000;
const COIL = "6789";

const cast = (spellId: string, spellName: string, s: number, dest = "") => ({
  spellId,
  spellName,
  destUnitId: dest,
  timestamp: at(s),
  logLine: { event: LogEvent.SPELL_CAST_SUCCESS, timestamp: at(s) },
});
const aura = (
  spellId: string,
  spellName: string,
  s: number,
  src: string,
  dest: string,
) => ({
  spellId,
  spellName,
  srcUnitId: src,
  destUnitId: dest,
  timestamp: at(s),
  logLine: { event: LogEvent.SPELL_AURA_APPLIED, timestamp: at(s) },
});

function scan(line: string, openerPressed = true, coilAt = 54.9) {
  const out: string[] = [];
  const pally: any = {
    id: "ret",
    name: "4(RPaladin)",
    reaction: 2,
    spellCastEvents: openerPressed ? [cast("31884", "Avenging Wrath", 55)] : [],
    auraEvents: [
      ...(openerPressed
        ? []
        : [aura("31884", "Avenging Wrath", 55, "ret", "ret")]),
      aura(COIL, "Mortal Coil", 55.15, "lock", "ret"),
    ],
    damageOut: [{ destUnitId: "mage", timestamp: at(56) }],
  };
  const lock: any = {
    id: "lock",
    name: "1(AWarlock)",
    reaction: 1,
    spellCastEvents: [cast(COIL, "Mortal Coil", coilAt, "ret")],
  };
  const hpal: any = { id: "hpal", name: "3(HPaladin)", reaction: 1 };
  const mage: any = { id: "mage", name: "2(AMage)", reaction: 1 };
  const units = [pally, lock, hpal, mage];
  const pid: Record<string, any> = {
    "1": lock,
    "2": mage,
    "3": hpal,
    "4": pally,
  };
  run({
    lines: [line],
    units,
    players: units,
    start: START,
    unitOfPid: (p: string) => pid[p],
    bump: () => {},
    violate: (c: string, kind: string) => out.push(`${c}/${kind}`),
  } as any);
  return out;
}

const LOH =
  "0:55  [BURST ANSWERED]   enemy opened Avenging Wrath (4(RPaladin)): 3(HPaladin) answered with Lay on Hands in 4.4s; 2(AMage) bottomed at 3% at 0:59";
const COIL_LINE =
  "0:55  [BURST ANSWERED]   enemy opened Avenging Wrath (4(RPaladin)): 1(AWarlock) answered with Mortal Coil on 4(RPaladin) (3s) 0.1s before it opened; 2(AMage) bottomed at 3% at 0:59";

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("scan5 t563", () => {
  it("a later answer credited over an in-flight control is flagged (codex -1 #4)", () => {
    expect(scan(LOH)).toEqual([
      "burstAnsweredInFlightMissed/earlier in-flight answer",
    ]);
  });
  it("the in-flight control credited: clean", () => {
    expect(scan(COIL_LINE)).toEqual([]);
  });
  it("an aura-only opener is read (codex -1 #5)", () => {
    expect(scan(LOH, false)).toEqual([
      "burstAnsweredInFlightMissed/earlier in-flight answer",
    ]);
  });
  it("a press far closer to the opener than the printed latency is not that answer (codex -1 #7)", () => {
    // printed 0.1s before; a coil 1.0 s before is another press
    const kinds = scan(COIL_LINE, true, 54.0);
    expect(kinds).not.toContain(
      "burstAnsweredInFlightTarget/in flight, not named",
    );
  });
});
