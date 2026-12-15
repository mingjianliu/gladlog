/* eslint-disable @typescript-eslint/no-explicit-any -- fake round context, the check reads it untyped */
/**
 * scan5/t563 (T563, codex 85-tk-L11-T563-1): an in-flight pre-opener
 * control answer must be credited — the line that credits another answer
 * after it (#4), an opener that is an aura-only proc (#5), the latency
 * tolerance on both sides (#7); codex 85-tk-L11-T563-1b: `Lay on Hands`
 * read whole (#4), no landing after the round's end (#3), the two-sided
 * tolerance with a second, unnamed burst caster (#5).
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

interface Opts {
  openerPressed?: boolean;
  /** [cast s, landing s, target id] of each Mortal Coil */
  coils?: Array<[number, number, string]>;
  endS?: number;
}

function scan(line: string, o: Opts = {}) {
  const out: string[] = [];
  const details: string[] = [];
  const openerPressed = o.openerPressed ?? true;
  const coils = o.coils ?? [[54.9, 55.15, "ret"]];
  const landingsOn = (id: string) =>
    coils
      .filter(([, , d]) => d === id)
      .map(([, l]) => aura(COIL, "Mortal Coil", l, "lock", id));
  const pally: any = {
    id: "ret",
    name: "4(RPaladin)",
    reaction: 2,
    spellCastEvents: openerPressed ? [cast("31884", "Avenging Wrath", 55)] : [],
    auraEvents: [
      ...(openerPressed
        ? []
        : [aura("31884", "Avenging Wrath", 55, "ret", "ret")]),
      ...landingsOn("ret"),
    ],
    damageOut: [{ destUnitId: "mage", timestamp: at(56) }],
  };
  const fmage: any = {
    id: "fmage",
    name: "6(FMage)",
    reaction: 2,
    spellCastEvents: [cast("190319", "Combustion", 55)],
    auraEvents: landingsOn("fmage"),
    damageOut: [{ destUnitId: "mage", timestamp: at(56.5) }],
  };
  const lock: any = {
    id: "lock",
    name: "1(AWarlock)",
    reaction: 1,
    spellCastEvents: coils.map(([c, , d]) => cast(COIL, "Mortal Coil", c, d)),
  };
  const hpal: any = { id: "hpal", name: "3(HPaladin)", reaction: 1 };
  const mage: any = { id: "mage", name: "2(AMage)", reaction: 1 };
  const units = [pally, fmage, lock, hpal, mage];
  const pid: Record<string, any> = {
    "1": lock,
    "2": mage,
    "3": hpal,
    "4": pally,
    "6": fmage,
  };
  run({
    lines: [line],
    units,
    players: units,
    start: START,
    end: at(o.endS ?? 120),
    legacy: { units, endTime: at(o.endS ?? 120) },
    unitOfPid: (p: string) => pid[p],
    bump: () => {},
    violate: (c: string, kind: string, _t: number, _k: string, d: string) => {
      out.push(`${c}/${kind}`);
      details.push(d);
    },
  } as any);
  return Object.assign(out, { details });
}

const LOH =
  "0:55  [BURST ANSWERED]   enemy opened Avenging Wrath (4(RPaladin)): 3(HPaladin) answered with Lay on Hands in 4.4s; 2(AMage) bottomed at 3% at 0:59";
const COIL_LINE =
  "0:55  [BURST ANSWERED]   enemy opened Avenging Wrath (4(RPaladin)): 1(AWarlock) answered with Mortal Coil on 4(RPaladin) (3s) 0.1s before it opened; 2(AMage) bottomed at 3% at 0:59";
const TWO_CASTERS_1_3 =
  "0:55  [BURST ANSWERED]   enemy opened Avenging Wrath (+Combustion by 6(FMage) 0s later) (4(RPaladin)): 1(AWarlock) answered with Mortal Coil on 4(RPaladin) (3s) 1.3s before it opened; 2(AMage) bottomed at 3% at 0:59";

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("scan5 t563", () => {
  // batch review 85-WSL-B297-1 #1: `0.0s before it opened` is a pre-opener
  // answer — the target check runs (its latency reads -0)
  it("a 0.0 s pre-opener credit is target-checked (B297-1 #1)", () => {
    const zero = (target: string) =>
      `0:55  [BURST ANSWERED]   enemy opened Avenging Wrath (4(RPaladin)): 1(AWarlock) answered with Mortal Coil on ${target} (3s) 0.0s before it opened; 2(AMage) bottomed at 3% at 0:59`;
    const coils: Array<[number, number, string]> = [[54.998, 55.001, "ret"]];
    expect([...scan(zero("4(RPaladin)"), { coils })]).toEqual([]);
    expect([...scan(zero("6(FMage)"), { coils })]).toEqual([
      "burstAnsweredInFlightTarget/in flight, not named",
    ]);
  });

  it("a later answer credited over an in-flight control is flagged, the credit read whole (codex -1 #4, -1b #4)", () => {
    const r = scan(LOH);
    expect([...r]).toEqual([
      "burstAnsweredInFlightMissed/earlier in-flight answer",
    ]);
    expect(r.details[0]).toContain("the line credits Lay on Hands");
  });
  it("the in-flight control credited: clean", () => {
    expect([...scan(COIL_LINE)]).toEqual([]);
  });
  it("an aura-only opener is read (codex -1 #5)", () => {
    expect([...scan(LOH, { openerPressed: false })]).toEqual([
      "burstAnsweredInFlightMissed/earlier in-flight answer",
    ]);
  });
  it("two-sided latency: a press 0.1 s before at an unnamed burst caster is not the printed 1.3 s one (codex -1b #5)", () => {
    // the named coil at the paladin 1.3 s before, in flight at the opener
    const named: [number, number, string] = [53.7, 55.05, "ret"];
    expect([
      ...scan(TWO_CASTERS_1_3, { coils: [named, [54.9, 55.2, "fmage"]] }),
    ]).toEqual([]);
    // at the printed 1.3 s, the unnamed caster is a missing target
    expect([
      ...scan(TWO_CASTERS_1_3, { coils: [named, [53.72, 55.1, "fmage"]] }),
    ]).toEqual(["burstAnsweredInFlightTarget/in flight, not named"]);
  });
  it("no landing after the round's end (codex -1b #3)", () => {
    // the coil lands 55.15; the round ended at 55.1
    expect([...scan(LOH, { endS: 55.1 })]).toEqual([]);
  });
});
