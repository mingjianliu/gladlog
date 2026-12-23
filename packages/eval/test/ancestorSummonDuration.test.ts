import { ensureAnalysisData } from "@gladlog/analysis";
import { parseRawTimestamp } from "@gladlog/analysis/src/utils/rawStreams";
import { type AtomicArenaCombat,CombatUnitSpec } from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import { makeUnit } from "../../analysis/test/ported/testHelpers";
import { ancestorSummonDurations } from "../scripts/lib/ancestorSummonDuration";

beforeAll(async () => { await ensureAnalysisData(); });

const owner = "Player-1-00ABCDEF";
const other = "Player-1-00AAAAAA";
const first = "Creature-0-1-2509-1-221177-0000000001";
const second = "Creature-0-1-2509-1-221177-0000000002";
const start = parseRawTimestamp("11/30/2026 22:41:35.000-5")!;
type Event = [number, string];
const base = (src: string, dest: string) => `${src},"Source",0x1,0x0,${dest},"Target",0x2,0x0`;
const spell = (ms: number, event: string, src: string, dest: string, id: number, suffix = ""): Event =>
  [ms, `${event},${base(src, dest)},${id},"Spell",0x8${suffix}`];
const summon = (ms: number, pet = first, actor = owner) => spell(ms, "SPELL_SUMMON", actor, pet, 445624);
const success = (ms: number, id: number, actor = owner) => spell(ms, "SPELL_CAST_SUCCESS", actor, other, id);
const aura = (ms: number, kind: string, id = 447244) => spell(ms, "SPELL_AURA_" + kind, owner, owner, id, ",BUFF");
const death = (ms: number, guid: string): Event => [ms, "UNIT_DIED," + base("0000000000000000", guid) + ",0"];
const row = ([ms, event]: Event) =>
  `11/30/2026 22:41:${(35 + ms / 1000).toFixed(3)}-5  ${event}`;
const restoration = CombatUnitSpec.Shaman_Restoration;
const elemental = CombatUnitSpec.Shaman_Elemental;
function roster(spec: string, picks: string): Event {
  return [0, `COMBATANT_INFO,${owner},0,${Array(23).fill(0).join(",")},${spec},[${picks}],(),[],[],0,0`];
}
function read(events: Event[], options: {
  picks?: string;
  spec?: typeof restoration | typeof elemental;
  noRoster?: boolean;
  untilMs?: number;
  untilLine?: number;
} = {}) {
  const spec = options.spec ?? restoration;
  const rawLines = ([
    [0, "ARENA_MATCH_START,2509,1,3v3,0"],
    ...(options.noRoster ? [] : [roster(spec, options.picks ?? "(94888,117485,1)")]),
    ...events,
    [24000, "ARENA_MATCH_END,0,0,0,0"],
  ] as Event[]).map(row);
  const unit = { ...makeUnit(owner), spec, info: { teamId: "0" } };
  const round = { startTime: start, endTime: start + 24000, rawLines, units: { [owner]: unit } } as unknown as AtomicArenaCombat;
  return ancestorSummonDurations(round, start + (options.untilMs ?? 24000), options.untilLine);
}

it("selects both proven duration branches and ranks from the opening roster", () => {
  const events = [summon(300), success(302, 443454), success(850, 73685), summon(851, second)];
  expect(read(events).map(r => [r.source, r.nominalMs])).toEqual([
    ["ordinary", 8000], ["unleash-life", 12000],
  ]);
  expect(read(events, { picks: "(94888,117485,1),(94884,117481,1)" }).map(r => r.nominalMs)).toEqual([12000, 16000]);
  expect(read([success(299, 191634), summon(300)], { spec: elemental })[0]?.nominalMs).toBe(8000);
  expect(read([success(299, 191634), summon(300)], {
    spec: elemental, picks: "(94888,117485,1),(94884,117481,1)",
  })[0]?.nominalMs).toBeNull();
});

it("keeps separate GUIDs across overlap, repeated summon and aggregate aura changes", () => {
  const events = [
    success(300, 73685), summon(300), aura(300, "APPLIED"),
    summon(4000, second), success(4000, 443454), aura(4000, "APPLIED_DOSE"),
    summon(5000), aura(5000, "REFRESH"), death(6600, second),
    spell(6610, "SPELL_HEAL", second, other, 447415),
    aura(6800, "REMOVED_DOSE"), spell(7400, "SPELL_HEAL", first, other, 447415),
    aura(12300, "REMOVED"),
  ];
  const pets = read(events);
  expect(pets).toHaveLength(2);
  expect(pets[0]).toMatchObject({ guid: first, birthMs: start + 300, nominalMs: 12000, death: null });
  expect(pets[0]?.lastDirectEffect?.ms).toBe(start + 7400);
  expect(pets[1]).toMatchObject({ guid: second, nominalMs: 8000, death: { ms: start + 6600 }, lastDirectEffect: null });
});

it("keeps source unknown for a renewal, ambiguous batch, or missing roster", () => {
  const picks = "(94888,117485,1),(94862,123632,1)";
  const firstSpawn = [success(300, 443454), summon(300)];
  const renewed = [success(8300, 443454), summon(8300, second)];
  expect(read([...firstSpawn, ...renewed], { picks }).map(r => r.nominalMs)).toEqual([8000, null]);
  expect(read([...firstSpawn, death(5100, first), ...renewed], { picks }).map(r => r.nominalMs))
    .toEqual([8000, 8000]);
  expect(read([success(300, 73685, other), summon(300)])[0]?.source).toBe("unknown");
  expect(read([success(300, 73685), summon(300), summon(301, second)]).map(r => r.nominalMs)).toEqual([null, null]);
  expect(read([success(300, 73685), summon(300), success(301, 443454)])[0]?.source).toBe("unknown");
  expect(read([summon(300), success(300, 443454)], { noRoster: true })[0]?.nominalMs).toBeNull();
});

it("does not use future rows or an incomplete batch beyond the explicit evidence cut", () => {
  const events = [
    summon(300), success(300, 443454),
    ...Array.from({ length: 6 }, (_, n) => aura(301 + n % 2, "APPLIED", 1000 + n)),
    death(330, first),
  ];
  expect(read(events)[0]?.nominalMs).toBeNull();
  expect(read(events, { untilMs: 300 })[0]).toMatchObject({ nominalMs: null, death: null });
  expect(read(events, { untilLine: 3 })[0]).toMatchObject({ nominalMs: null, death: null });
  const ended: Event[] = [summon(300), success(300, 443454), [400, "ARENA_MATCH_END,0,0,0,0"], death(400, first)];
  expect(read(ended)[0]).toMatchObject({ nominalMs: 8000, death: null });
  const reversed: Event[] = [
    summon(300), [401, "SPELL_CAST_FAILED"], success(300, 443454), death(350, first),
  ];
  expect(read(reversed, { untilMs: 400 })[0]).toMatchObject({ nominalMs: null, death: null });
});

it("requires a concrete Ancestor summon and never inherits another owner's GUID evidence", () => {
  const neighbor = first.replace("-221177-", "-229999-");
  expect(read([success(300, 443454), aura(300, "APPLIED"), summon(300, neighbor)])).toEqual([]);
  expect(read([success(300, 443454), summon(300), summon(301, first, other)])[0])
    .toMatchObject({ owner, guid: first, birthMs: start + 300, nominalMs: null, trigger: null });
});

it("retains a later terminal damage receipt on its own GUID", () => {
  const events = [
    success(300, 443454), summon(300), aura(8300, "REMOVED"),
    spell(9200, "SPELL_DAMAGE", first, other, 465717),
  ];
  expect(read(events)[0]).toMatchObject({
    nominalUntilMs: start + 8300, death: null,
    lastDirectEffect: { ms: start + 9200, spell: 465717 },
  });
});
