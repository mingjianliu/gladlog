import { type AtomicArenaCombat, type CombatUnitSpec, LogEvent } from "@gladlog/parser-compat";

import { makeAuraEvent, makeUnit } from "../../analysis/test/ported/testHelpers";
import { buildActionTiming } from "../scripts/roundState/actionTiming";

const start = Date.UTC(2026, 11, 10);
const who = "Player-1";
const ms = (offset: number) => start + offset;

export const shamanSwift = nextUseFixture;

export function nextUseFixture(
  rows: [number, string, string?][],
  { spec = "262", talents = "[(94894,117491,1),(103620,127899,1)]",
    actor = who, auraId = "443454", clock = () => start as number | null } = {},
) {
  const rawPrefix = "12/9/2026 19:00:";
  const roster = `COMBATANT_INFO,${who},0,${"0,".repeat(26)}${spec},${talents},(),[],[],2500,0`;
  const stamp = (off: number) =>
    rawPrefix + String(Math.floor(off / 1000)).padStart(2, "0") + "." + String(off % 1000).padStart(3, "0") + "-5  ";
  const rawLines = [
    stamp(0) + "ARENA_MATCH_START,572,42,3v3,0",
    stamp(0) + roster,
    ...rows.map(([time, kind, id = auraId]) => {
      if (kind === "ARENA_MATCH_END" || kind === "PLAYER_REGEN_ENABLED") return stamp(time) + kind;
      const main = kind === "SPELL_DISPEL" ? "Player-4" : kind === "SPELL_CAST_SUCCESS_OTHER" ? "Player-3" : actor;
      const event = kind === "SPELL_CAST_SUCCESS_OTHER" ? "SPELL_CAST_SUCCESS" : kind;
      const unitFields = `${main},nil,0x511,0x0,${actor},nil,0x511,0x0`;
      const fields = kind === "SPELL_DISPEL" ? `370,Purge,8,${auraId},Swiftness,8,BUFF` : id + ",Spell,8,BUFF";
      return stamp(time) + event + "," + unitFields + "," + fields;
    }),
  ];
  const auraEvents = rows.flatMap(([time, kind, id = auraId], index) => {
    if (kind !== "SPELL_AURA_APPLIED" || id !== auraId) return [];
    const aura = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, id, ms(time), actor, actor, "BUFF");
    aura.logLine.lineIndex = index + 2;
    return [aura];
  });
  const unit = makeUnit(who, { spec: spec as CombatUnitSpec, info: { teamId: "0" }, auraEvents });
  const combat = { startTime: start, endTime: ms(59000), rawLines, units: { [who]: unit } } as unknown as AtomicArenaCombat;
  return buildActionTiming(combat, unit, clock);
}
