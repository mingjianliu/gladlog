import { ensureAnalysisData } from "@gladlog/analysis";
import { type AtomicArenaCombat, type CombatUnitSpec, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import { makeSpellCastEvent, makeUnit } from "../../analysis/test/ported/testHelpers";
import { actionReplacement } from "../scripts/roundState/actionReplacement";

beforeAll(() => ensureAnalysisData(), 60000);

const who = "Player-1";
const start = Date.UTC(2026, 11, 10);
const node = "(101120,124904,1)";
const stamp = "12/09/2026 16:00:00.000-8";
function read({ spec = "270", rowSpec = spec, talents = node, duplicate = false,
  later = false, action = "", actor = who, spell = "116670", wrongSide = false, old = false, ended = false }: {
    spec?: string; rowSpec?: string; talents?: string; duplicate?: boolean; later?: boolean;
    action?: string; actor?: string; spell?: string; wrongSide?: boolean; old?: boolean; ended?: boolean;
  } = {}) {
  const event = makeSpellCastEvent(spell, start + 100, "Player-2", "target", actor);
  const unit = makeUnit(who, {
    spec: spec as CombatUnitSpec, info: { teamId: wrongSide ? "1" : "0", talents: [] },
    spellCastEvents: action === "success" ? [event] : action === "failed" ? [
      { ...event, logLine: { ...event.logLine, event: LogEvent.SPELL_CAST_FAILED } },
    ] : [],
    castStartEvents: action === "start" ? [
      { ...event, logLine: { ...event.logLine, event: LogEvent.SPELL_CAST_START } },
    ] : [],
  });
  const row = stamp + "  COMBATANT_INFO," + who + ",0," + Array(22).fill(0).join(",") +
    "," + rowSpec + ",[" + talents + "],(),[],[],0,0";
  const rawLines = [stamp + "  ARENA_MATCH_START,572,42,3v3,0", row];
  if (duplicate) rawLines.push(row);
  if (later) rawLines.push(row.replace(".000", ".100").replace(node, "(101120,124904,0)"));
  if (action.startsWith("SPELL_CAST_"))
    rawLines.push(stamp.replace(".000", ".100") + "  " + action + "," + actor +
      ',"Monk",0x511,0x0,Player-2,"Target",0x512,0x0,' + spell + ',"Vivify",0x8,"Not yet recovered"');
  if (ended) rawLines.push(stamp.replace(".000", ".100") + "  ARENA_MATCH_END,0,0,0,0");
  const epoch = old ? Date.UTC(2026, 5, 10) : start;
  if (old) for (const [i, raw] of rawLines.entries())
    rawLines[i] = raw.replace("12/09/2026", "06/09/2026");
  const combat = { startTime: epoch, endTime: epoch + 20000,
    units: { [who]: unit }, rawLines } as unknown as AtomicArenaCombat;
  const check = actionReplacement(combat, unit);
  return (ms = 300, id = "116670") => check?.(id, epoch + ms);
}

it("rules out only the replaced button after a unique confirmed selection", () => {
  const probe = read();
  expect(probe(2)).toBeUndefined();
  expect(probe(3)).toMatchObject({ state: "restricted", code: "opening-button-replaced",
    refs: expect.arrayContaining(["roster-relative-line:2", "DB2:TraitDefinition/129742"]) });
  expect(probe(300, "399491")).toBeUndefined();
  expect(probe(20001)).toBeUndefined();
  for (const args of [{ old: true }, { spec: "269" }, { rowSpec: "269" }, { duplicate: true }, { wrongSide: true },
    { talents: "" }, { talents: node + "," + node }, { talents: "(101120,124904,0)" },
    { talents: "(101120,124903,1)" }, { talents: "(101121,124904,1)" },
  ]) expect(read(args)()).toBeUndefined();
});

it("vetoes the replacement from a contradictory start, success or roster, never from a refusal alone", () => {
  for (const args of [{ ended: true }, { later: true }, ...["start", "success", "SPELL_CAST_START", "SPELL_CAST_SUCCESS"].map(action => ({ action }))]) {
    const probe = read(args);
    expect(probe(99)?.state).toBe("restricted");
    expect(probe(100)).toBeUndefined();
  }
  for (const args of [{ action: "failed" }, { action: "SPELL_CAST_FAILED" }, { action: "success", spell: "399491" },
    { action: "SPELL_CAST_SUCCESS", actor: "Player-2" }])
    expect(read(args)()?.state).toBe("restricted");
});
