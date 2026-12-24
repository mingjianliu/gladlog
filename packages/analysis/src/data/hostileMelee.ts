import { CombatUnitPowerType as Power, CombatUnitSpec as Spec } from "@gladlog/parser-compat";

// DB2 12.1.7.71319 SpellEffect (default difficulty): one direct damage
// effect, targets 6/0, no chain. Same spell on cast and hit. Require
// positive recorded costs for *each* SpellPower type as corroboration.
// Don't infer other melee casts from range (Shadowstrike can teleport),
// free procs, bonus strikes, or cleave victims.
export const PAID_HOSTILE_MELEE = new Map<string, readonly [Spec, string, readonly Power[]]>([
  ["383328", [Spec.Paladin_Retribution, "1015174", [Power.HolyPower]]],
  ["196819", [Spec.Rogue_Subtlety, "288959", [Power.Energy, Power.ComboPoints]]],
  ["32645", [Spec.Rogue_Assassination, "22420", [Power.Energy, Power.ComboPoints]]],
  ["5221", [Spec.Druid_Feral, "1859", [Power.Energy]]],
  ["85948", [Spec.DeathKnight_Unholy, "87374", [Power.Runes]]],
]);
