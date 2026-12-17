import {
  type AtomicArenaCombat,
  CombatUnitReaction,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { responseDecisions } from "../src/analysis/responseDecisions";
import type { CandidateEvent } from "../src/analysis/types";
import { ensureAnalysisData } from "../src/data/ensure";
import {
  makeAuraEvent,
  makeDamageEvent,
  makeHealEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

const T0 = 1_000_000;
const at = (s: number) => T0 + Math.round(s * 1000);
const player = (name: string, overrides: Parameters<typeof makeUnit>[1] = {}) =>
  makeUnit(name, { info: {}, ...overrides });
const combat = (units: ICombatUnit[], end = 150): AtomicArenaCombat =>
  ({
    startTime: T0,
    endTime: at(end),
    units: Object.fromEntries(units.map((u) => [u.id, u])),
  }) as AtomicArenaCombat;
const heal = (s: number, id: string, src: string, dst: string, hp: number) => ({
  ...makeHealEvent(at(s), src, hp),
  destUnitId: dst,
  spellId: id,
});
const event = (
  type: string, t: number, facts: CandidateEvent["facts"],
): CandidateEvent => ({ id: `${type}:${t}`, type, t, unitNames: [], facts });
const fail = (tSeconds: number, spellId: number, reason: string) => ({
  tSeconds,
  unitGuid: "Healer",
  spellId,
  reason,
  spellName: String(spellId),
});

beforeAll(() => ensureAnalysisData());

describe("候选旁的实际回应", () => {
  it("记录实际治疗对象，失败按键的对象保留未知", () => {
    const owner = player("Healer");
    const target = player("Rogue", {
      healIn: [
        heal(48, "25914", "Healer", "Mage", 200_000),
        heal(49.871, "25914", "Healer", "Rogue", 116_024),
        heal(51.332, "156322", "Healer", "Rogue", 128_471),
        heal(51.5, "156322", "Other healer", "Rogue", 77_000),
        heal(52.001, "156322", "Healer", "Rogue", 180_000),
      ],
    });
    const item = event("cd-hoarded", 47, { crisisUnit: "Rogue" });
    const [out] = responseDecisions(combat([owner, target]), owner, [item], {
      available: true,
      castFailed: [
        fail(48.04, 20473, "目标不在视野中"),
        fail(48.351, 20473, "目标不在视野中"),
        fail(49.5, 156322, "目标不在视野中"),
        fail(52.5, 156322, "目标不在视野中"),
      ],
      manaSamples: [],
    });
    expect(out?.eventId).toBe(item.id);
    const attempts = out!.evidence.filter(e => e.kind === "refusal");
    expect(attempts).toHaveLength(3);
    expect(attempts.every(r => r.target === null && !r.later)).toBe(true);
    expect(attempts.some(r => r.reason === "lineOfSight")).toBe(true);
    expect(out?.note).toContain("Holy Shock heal by Healer on Rogue at 49.871s (+116024 HP)");
    expect(out?.note).toContain("Eternal Flame heal by Healer on Rogue at 51.332s (+128471 HP)");
    expect(out?.note.match(/target unknown/g)).toHaveLength(3);
    expect(out?.note).not.toMatch(/Mage|200000|Other healer|77[0]{3}|180000|52\.5s/);
  });

  it("可复盘同一危机的普通治疗和自疗，后来按键不混进危机窗口", () => {
    const owner = player("Healer", {
      spellCastEvents: [makeSpellCastEvent("108280", at(90.564), "", "", "Healer")],
    });
    const target = player("Warrior", {
      healIn: [
        heal(75.486, "77472", "Healer", "Warrior", 191_851),
        heal(76.836, "383104", "Warrior", "Warrior", 7538),
      ],
    });
    const item = event("cd-hoarded", 74, { crisisUnit: "Warrior", readyCds: "治疗之潮图腾" });
    item.factParts = { readyCds: { kind: "names", params: { items: ["Healing Tide Totem"] } } };
    const [out] = responseDecisions(combat([owner, target]), owner, [item], {
      available: true,
      castFailed: [fail(90.079, 108280, "Can't do that while frozen")],
      manaSamples: [],
    });
    expect(out?.note).toContain("Healing Wave heal by Healer on Warrior at 75.486s (+191851 HP)");
    expect(out?.note).toContain("Fueled by Violence heal by Warrior on Warrior");
    expect(out?.note).toContain("later Healing Tide Totem rejected at 90.079s");
    expect(out?.note).toContain("later Healing Tide Totem cast at 90.564s (outside this response window; cast target unknown)");
  });

  it("黑曜鳞片受益者由实际复制光环证明，按键的目的字段不够", () => {
    const owner = player("Healer", {
      spellCastEvents: [makeSpellCastEvent("363916", at(41), "Wrong target", "", "Healer")],
    });
    const item = event("external-unused", 45, { victim: "Hunter" });
    const noCopy = player("Hunter");
    expect(responseDecisions(combat([owner, noCopy]), owner, [item])).toEqual([]);
    const copied = player("Hunter", {
      auraEvents: [
        makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "363916", at(41.008), "Healer", "Hunter", "BUFF"),
      ],
    });
    const [out] = responseDecisions(combat([owner, copied]), owner, [item]);
    expect(out?.note).toContain("Obsidian Scales cast at 41s; ally copy applied to Hunter");
    expect(out?.note).not.toContain("Wrong target");
  });

  it("链接的受益人与损失者分别列出，覆盖区间独立记录", () => {
    const owner = player("Healer");
    const target = player("Warrior", {
      damageIn: [
        {
          ...makeDamageEvent(at(135.015), 119_332, "Warrior"),
          spellId: "98021", srcUnitId: "Totem",
        },
      ],
      auraEvents: [
        makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "325174", at(135.049), "Totem", "Warrior", "BUFF"),
        makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, "325174", at(135.833), "Totem", "Warrior", "BUFF"),
      ],
    });
    const units = [
      owner, target,
      makeUnit("Totem", { ownerId: "Healer" }),
      makeUnit("Unowned"),
      player("Rogue", {
        healIn: [
          heal(135.015, "98021", "Totem", "Rogue", 119_997),
          heal(135.015, "98021", "Unowned", "Rogue", 16_000),
          heal(136.019, "98021", "Totem", "Rogue", 379_302),
        ],
      }),
      player("Enemy", {
        reaction: CombatUnitReaction.Hostile,
        healIn: [heal(135.015, "98021", "Totem", "Enemy", 100)],
      }),
    ];
    const [out] = responseDecisions(combat(units), owner, [
      event("death", 142.6, { unit: "Warrior", side: "friendly" }),
    ]);
    expect(out?.evidence).toContainEqual({
      kind: "redistribution", atS: 135.015,
      transfers: [{unit: "Warrior", hp: -119332}, {unit: "Rogue", hp: 119997}],
      reduction: {recipient: "Warrior", fromS: 135.049, toS: 135.833},
    });
    expect(out?.note).toContain("Spirit Link redistribution at 135.015s (Warrior −119332 HP, Rogue +119997 HP)");
    expect(out?.note).toContain("separate observed damage-reduction aura on Warrior from 135.049s to 135.833s");
    expect(out?.note).not.toMatch(/Enemy|16000|379302/);
  });
});
