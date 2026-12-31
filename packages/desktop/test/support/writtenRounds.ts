/**
 * A 3v3 round written line by line, with the shapes the action stack and the
 * readers under it have been wrong about: a button pressed with no cast row,
 * a buff a gift put up, a form logged by its landing, a pet's press for its
 * owner, a control taken off early, a kicked cast, a refused press. The names
 * and GUIDs are made up.
 */
const two = (n: number) => String(n).padStart(2, "0");
const stamp = (day: string, s: number) => {
  const ms = Math.round(s * 1000);
  const at = Math.floor(ms / 1000);
  return `${day} 20:${two(10 + Math.floor(at / 60))}:${two(at % 60)}.${String(ms % 1000).padStart(3, "0")}-4`;
};

const FRIEND = "0x512,0x0";
const ENEMY = "0x548,0x0";
const who = {
  paladin: `Player-1-0000000A,"Paladin-Realm-US",0x511,0x0`,
  shaman: `Player-1-0000000B,"Shaman-Realm-US",${FRIEND}`,
  hunter: `Player-1-0000000C,"Hunter-Realm-US",${FRIEND}`,
  rogue: `Player-1-0000000D,"Rogue-Realm-US",${ENEMY}`,
  priest: `Player-1-0000000E,"Priest-Realm-US",${ENEMY}`,
  guard: `Player-1-0000000F,"Guard-Realm-US",${ENEMY}`,
  pet: `Pet-0-1-1-1-165189-0000000001,"Pet",0x1112,0x0`,
  none: `0000000000000000,nil,0x80000000,0x80000000`,
};
type Who = keyof typeof who;
const guid = (w: Who) => who[w].split(",")[0]!;
const seat: Partial<Record<Who, number>> = {
  paladin: 0, shaman: 1, hunter: 2, rogue: 3, priest: 4, guard: 5, pet: 6,
};
const MAX = 1_000_000;

/** before 12.1.5 a Doom Winds buff was a press; after it, it is the talent's */
export const BEFORE_1215 = "9/20/2026";
export const AFTER_1215 = "12/20/2026";

/** `dies`: whose death ends it, in a stun, with its own saves unpressed;
 * `third`: whom the hunter's seat holds */
export function writtenRound(
  day = AFTER_1215,
  dies: "shaman" | "paladin" = "shaman",
  third: "hunter" | "havoc" = "hunter",
): string {
  const havoc = third === "havoc";
  const rows: Array<readonly [s: number, line: string]> = [];
  const add = (s: number, line: string) => rows.push([s, `${stamp(day, s)}  ${line}`]);
  // a unit's own reading: how hurt it is at that second, and where it stands
  const state = (w: Who, s: number) => {
    const hp = Math.round(MAX * (0.55 + 0.4 * Math.cos(s / 7 + seat[w]!)));
    const owner = w === "pet" ? guid("hunter") : "0000000000000000";
    const x = 10 + 8 * Math.sin(s / 11 + seat[w]!);
    const y = 10 + 8 * Math.cos(s / 13 + 2 * seat[w]!);
    return `${guid(w)},${owner},${hp},${MAX},400,400,400,400,0,0,0,200000,250000,2500,${x.toFixed(2)},${y.toFixed(2)},572,1.0000,340`;
  };
  const cast = (s: number, by: Who, id: number, name: string, at: Who = "none") =>
    add(s, `SPELL_CAST_SUCCESS,${who[by]},${who[at]},${id},"${name}",0x1,${state(by, s)}`);
  const begin = (s: number, by: Who, id: number, name: string) =>
    add(s, `SPELL_CAST_START,${who[by]},${who.none},${id},"${name}",0x2`);
  const refused = (s: number, by: Who, id: number, name: string, why: string) =>
    add(s, `SPELL_CAST_FAILED,${who[by]},${who.none},${id},"${name}",0x1,"${why}"`);
  const aura = (
    [on, off]: readonly [number, number?],
    by: Who, at: Who, id: number, name: string, kind = "BUFF",
  ) => {
    add(on, `SPELL_AURA_APPLIED,${who[by]},${who[at]},${id},"${name}",0x1,${kind}`);
    if (off !== undefined)
      add(off, `SPELL_AURA_REMOVED,${who[by]},${who[at]},${id},"${name}",0x1,${kind}`);
  };
  const hit = (s: number, by: Who, at: Who, id: number, name: string, amount: number) =>
    add(s, `SPELL_DAMAGE,${who[by]},${who[at]},${id},"${name}",0x1,${state(at, s)},${amount},${amount},-1,1,0,0,0,nil,nil,nil,ST`);

  // everyone acts all along, so there is damage, healing and a place to read
  for (let s = 1; s < 235; s += 1.5) {
    hit(s, "rogue", "paladin", 1752, "Sinister Strike", 90_000 + 700 * (s % 30));
    hit(s + 0.2, "guard", "shaman", 53600, "Shield of the Righteous", 60_000);
    hit(s + 0.4, "shaman", "priest", 17364, "Stormstrike", 80_000);
    if (havoc) hit(s + 0.6, "hunter", "rogue", 162794, "Chaos Strike", 85_000);
    else hit(s + 0.6, "hunter", "rogue", 259387, "Mongoose Bite", 85_000);
    add(s + 0.8, `SPELL_HEAL,${who.paladin},${who.paladin},19750,"Flash of Light",0x2,${state("paladin", s)},120000,120000,20000,0,nil`);
    add(s + 0.9, `SPELL_HEAL,${who.priest},${who.priest},2061,"Flash Heal",0x2,${state("priest", s)},110000,110000,10000,0,nil`);
    cast(s + 1, "guard", 31935, "Avenger's Shield", "shaman");
  }

  // Blessing of Sacrifice: with its row, without one while it cools down, and
  // without one where nothing was pressed before
  cast(12, "paladin", 6940, "Blessing of Sacrifice", "shaman");
  aura([12.01, 24], "paladin", "paladin", 6940, "Blessing of Sacrifice");
  aura([12.02, 24], "paladin", "shaman", 6940, "Blessing of Sacrifice");
  aura([130, 142], "paladin", "paladin", 6940, "Blessing of Sacrifice");
  aura([130.01, 142], "paladin", "shaman", 6940, "Blessing of Sacrifice");
  aura([102, 114], "guard", "guard", 6940, "Blessing of Sacrifice");
  aura([102.01, 114], "guard", "priest", 6940, "Blessing of Sacrifice");
  // Feign Death: the talent's aura, and the bare row of one without it
  if (!havoc) {
    cast(5, "hunter", 259387, "Mongoose Bite", "rogue");
    aura([40, 41.2], "hunter", "hunter", 202748, "Survival Tactics");
    add(170, `UNIT_DIED,${who.none},${who.hunter},1`);
  } else {
    // Metamorphosis: the form goes up, the leap lands (its only cast row)
    // 0.96 s later; and a form whose landing never comes
    aura([40, 60], "hunter", "hunter", 162264, "Metamorphosis");
    cast(40.96, "hunter", 200166, "Metamorphosis");
    aura([200, 220], "hunter", "hunter", 162264, "Metamorphosis");
    cast(66, "hunter", 198589, "Blur");
    aura([66, 76], "hunter", "hunter", 212800, "Blur");
  }
  // Doom Winds: its buff alone; the gift Ascendance brings; a press whose
  // buff comes late
  aura([30, 38], "shaman", "shaman", 466772, "Doom Winds");
  cast(100, "shaman", 114051, "Ascendance");
  aura([100, 115], "shaman", "shaman", 114051, "Ascendance");
  aura([100.001, 108], "shaman", "shaman", 466772, "Doom Winds");
  cast(180, "shaman", 384352, "Doom Winds");
  aura([181.4, 189], "shaman", "shaman", 466772, "Doom Winds");
  // the queen: a press, then the gift below 30 %
  cast(20, "guard", 228049, "Guardian of the Forgotten Queen", "priest");
  aura([20.01, 30], "guard", "guard", 228049, "Guardian of the Forgotten Queen");
  aura([150, 154], "guard", "guard", 228049, "Guardian of the Forgotten Queen");
  aura([150.01, 154], "guard", "guard", 393879, "Gift of the Golden Val'kyr");
  // a pet's press for its hunter
  if (!havoc) {
    cast(60, "pet", 53271, "Master's Call", "paladin");
    aura([60.02, 64], "pet", "paladin", 62305, "Master's Call");
  }
  // controls: one that runs out, one taken off, one a wall answers
  cast(50, "rogue", 408, "Kidney Shot", "paladin");
  aura([50.01, 56.01], "rogue", "paladin", 408, "Kidney Shot", "DEBUFF");
  cast(75, "priest", 8122, "Psychic Scream", "shaman");
  aura([75, 77.5], "priest", "shaman", 8122, "Psychic Scream", "DEBUFF");
  add(77.5, `SPELL_DISPEL,${who.paladin},${who.shaman},4987,"Cleanse",0x2,8122,"Psychic Scream",32,DEBUFF`);
  cast(90, "rogue", 207777, "Dismantle", "shaman");
  aura([90, 95], "rogue", "shaman", 207777, "Dismantle", "DEBUFF");
  // a kicked cast, and the press the lock refuses
  begin(110, "paladin", 82326, "Holy Light");
  cast(111, "rogue", 1766, "Kick", "paladin");
  add(111, `SPELL_INTERRUPT,${who.rogue},${who.paladin},1766,"Kick",0x1,82326,"Holy Light",2`);
  refused(112, "paladin", 82326, "Holy Light", "Can't do that while silenced");
  refused(131, "paladin", 6940, "Blessing of Sacrifice", "Not yet recovered");
  // cooldowns either side presses, and what the priest leaves on
  cast(48, "rogue", 13750, "Adrenaline Rush");
  aura([48, 68], "rogue", "rogue", 13750, "Adrenaline Rush");
  cast(52, "shaman", 108271, "Astral Shift");
  aura([52, 64], "shaman", "shaman", 108271, "Astral Shift");
  cast(140, "priest", 33206, "Pain Suppression", "rogue");
  aura([140, 148], "priest", "rogue", 33206, "Pain Suppression");
  cast(195, "priest", 10060, "Power Infusion");
  aura([195, 215], "priest", "rogue", 10060, "Power Infusion");
  if (dies === "shaman") {
    cast(210, "paladin", 642, "Divine Shield");
    aura([210, 218], "paladin", "paladin", 642, "Divine Shield");
  }
  // the death, the paladin stunned through it
  cast(226, "guard", 853, "Hammer of Justice", "paladin");
  aura([226, 232], "guard", "paladin", 853, "Hammer of Justice", "DEBUFF");
  for (let s = 226; s < 231; s += 0.5)
    hit(s + 0.1, "rogue", dies, 2098, "Dispatch", 200_000);
  add(231, `UNIT_DIED,${who.none},${who[dies]},0`);

  const listed = (w: Who, team: number, spec: number, talents: string, pvp: string) =>
    `${stamp(day, 0.001)}  COMBATANT_INFO,${guid(w)},${team},${"0,".repeat(22)}${spec},[${talents}],(${pvp}),[],[],0,0`;
  return [
    `${stamp(day, 0)}  ARENA_MATCH_START,572,42,3v3,0`,
    listed("paladin", 0, 65, "(81614,102602,1)", "0,0,0,0"),
    listed("shaman", 0, 263, "(80957,101802,1)", "0,0,0,0"),
    havoc
      ? listed("hunter", 0, 577, "(90915,112820,1)", "0,0,0,0")
      : listed("hunter", 0, 255, "(102341,126345,1)", "0,202746,0,0"),
    listed("rogue", 1, 259, "(90740,112630,1)", "0,207777,0,0"),
    listed("priest", 1, 256, "(82588,103713,1)", "0,0,0,0"),
    listed("guard", 1, 66, "(81614,102602,1)", "0,228049,0,0"),
    ...rows.sort((a, b) => a[0] - b[0]).map(([, line]) => line),
    `${stamp(day, 236)}  ARENA_MATCH_END,1,236,1500,1500`,
  ].join("\n");
}
