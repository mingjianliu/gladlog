import type { CastFailedEvent } from "@gladlog/analysis/src/utils/rawStreams";
import {
  type AtomicArenaCombat,
  CombatUnitPowerType,
  type ICombatUnit,
  type ISpellEvent,
  LogEvent,
} from "@gladlog/parser-compat";
import { expect, it } from "vitest";

import { buildActionGcd } from "../scripts/roundState/actionGcd";

const start = 1796097478343;
const press = start + 30000;
const actor = "Player-one";
const cast = (
  spellId: string,
  timestamp = press,
  lineIndex: number | undefined = 1,
) =>
  ({
    srcUnitId: actor,
    destUnitId: "other",
    spellId,
    timestamp,
    logLine: { timestamp, lineIndex, event: LogEvent.SPELL_CAST_SUCCESS },
  }) as ISpellEvent;

it("applies a single external Power Infusion only to an independently priced press", () => {
  const source = "Player-two";
  const stamp = "11/30/2026 19:57:58.343-8";
  const at = press + Math.ceil(1500 / (1.2 * 1.2)) + 101;
  const aura = (timestamp = press - 800, srcUnitId = source, event = LogEvent.SPELL_AURA_APPLIED, lineIndex = 3) =>
    ({ srcUnitId, destUnitId: actor, spellId: "10060", auraType: "BUFF", timestamp,
      logLine: { timestamp, event, lineIndex } }) as unknown as ISpellEvent;
  const read = (auras = [aura()], teamId = "0", paid = 1500, failed: CastFailedEvent[] | null = [],
    spec = "70", id = "20271", type = CombatUnitPowerType.Mana) => {
    const stats = Array<number>(22).fill(0);
    stats[15] = 880;
    const unit = {
      id: actor, spec, logClockOffsetMs: 0, info: { statValues: stats, talents: [], teamId: "0" },
      spellCastEvents: [{ ...cast(id, press, 6), powerCosts: [{ type, cost: paid }] }],
      castStartEvents: [], actionIn: [], auraEvents: auras, healOut: [],
      advancedActions: [{ advancedActorId: actor, logLine: { lineIndex: 7, timestamp: press } }],
    } as unknown as ICombatUnit;
    const combat = {
      startTime: start, units: { [actor]: unit, [source]: { id: source, info: { teamId } } },
      rawLines: [
        stamp + "  ARENA_MATCH_START,572,42,3v3,0",
        stamp + "  COMBATANT_INFO," + actor + ",0,0",
        stamp + "  COMBATANT_INFO," + source + "," + teamId + ",0",
      ],
    } as unknown as AtomicArenaCombat;
    return buildActionGcd(unit, start, start + 60000, failed, combat);
  };
  const failedAt = (timestamp: number, unitGuid = actor) => [{
    tSeconds: (timestamp - start) / 1000, unitGuid, spellId: 774, reason: "Not yet recovered",
  }] as CastFailedEvent[];
  const priced = (spec: string, id: string, type: CombatUnitPowerType, cost: number) =>
    read(undefined, "0", cost, [], spec, id, type)("774", at, start);
  for (const [spec, id, kind, paid, control] of [
    ["70", "20271", CombatUnitPowerType.Mana, 1500, "20271"],
    ["70", "383328", CombatUnitPowerType.HolyPower, 3, "383328"],
    ["252", "1242174", CombatUnitPowerType.RunicPower, 300, "47541"],
    ["71", "202168", CombatUnitPowerType.Rage, 100, "202168"],
  ] as const) {
    const positive = priced(spec, id, kind, paid);
    expect(positive.state, spec + "/" + id).toBe("supported");
    expect(positive.refs).toContain("attack-haste-control:" + control);
    expect(priced(spec, id, kind, paid + 1).state).toBe("unknown");
    const wrong = kind === CombatUnitPowerType.Mana ? CombatUnitPowerType.Rage : CombatUnitPowerType.Mana;
    expect(priced(spec, id, wrong, paid).state).toBe("unknown");
  }
  expect(priced("72", "202168", CombatUnitPowerType.Rage, 100).state).toBe("unknown");
  expect(priced("251", "1242174", CombatUnitPowerType.RunicPower, 300).state).toBe("unknown");
  expect(priced("70", "24275", CombatUnitPowerType.Mana, 1500).state).toBe("unknown");
  const slowed = { ...aura(press - 300, "Player-three", LogEvent.SPELL_AURA_APPLIED, 4),
    spellId: "1714", auraType: "DEBUFF" } as ISpellEvent;
  expect(read([aura(), slowed])("774", at, start).state).toBe("unknown");
  expect(read(undefined, "0", 1500, failedAt(at))("774", at, start, 7).state).toBe("unknown");
  const normal = read();
  expect(normal("774", at - 1, start).state).toBe("unknown");
  const allowed = normal("774", at, start);
  expect(allowed.state).toBe("supported");
  expect(allowed.refs).toEqual(expect.arrayContaining(["L3", "L6", "infusion-relative-line:3:" + source]));
  expect(normal.passiveChecksMs(press + 1)).toContain(at);
  expect(normal("774", at, start + 1).state).toBe("unknown");
  expect(read([aura(press - 101)])("774", at, start).state).toBe("supported");
  expect(read([aura(at - 14899)])("774", at, start).state).toBe("supported");
  expect(read(undefined, "0", 1500, failedAt(press + 1, source))("774", at, start)).toEqual(allowed);
  expect(read(undefined, "0", 1500, failedAt(at + 1))("774", at, start)).toEqual(allowed);
  expect(normal("774", at, start, 2).state).toBe("unknown");
  expect(normal("774", at, start, 6).state).toBe("unknown");
  expect(normal("774", at, start, 7)).toEqual(allowed);
  for (const query of [
    read([aura(at - 14900)]), read([aura(at - 15000)]),
    read([aura(press - 250, source, LogEvent.SPELL_AURA_REFRESH)]),
    read([aura(press - 250, source, LogEvent.SPELL_AURA_APPLIED, 6)]),
    read([aura(press - 250, source, LogEvent.SPELL_AURA_APPLIED, 9)]),
    read(undefined, "0", 1500, failedAt(press)), read(undefined, "0", 1500, failedAt(at - 1)),
    read([aura(), aura(press, source, LogEvent.SPELL_AURA_REMOVED, 5)]),
    read([aura(), aura(press - 1, source, LogEvent.SPELL_AURA_REFRESH, 5)]),
    read([]), read(undefined, "1"), read(undefined, "0", 0), read(undefined, "0", 1500, null),
    read([aura(press - 100)]), read([aura(press)]), read([aura(press - 800, actor)]),
    read([aura(), aura(press - 200, "Player-three")]),
    read([aura(), aura(press + 400, source, LogEvent.SPELL_AURA_REMOVED, 8)]),
    read([aura(), aura(press + 100, "Player-three", LogEvent.SPELL_AURA_APPLIED, 8),
      aura(press + 150, "Player-three", LogEvent.SPELL_AURA_REMOVED, 9)]),
  ]) expect(query("774", at, start).state).toBe("unknown");
  const future = read([aura(), aura(at + 1, source, LogEvent.SPELL_AURA_REMOVED, 8)]);
  expect(future("774", at, start)).toEqual(allowed);
});
