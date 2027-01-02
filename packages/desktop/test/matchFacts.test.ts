import {
  COMPUTED_COLUMNS,
  ensureAnalysisData,
  LOG_COLUMNS,
  type RoundFacts,
} from "@gladlog/analysis";
import { buildRoundFacts } from "@gladlog/analysis/src/matchFacts/buildRoundFacts";
import { beforeAll, describe, expect, it } from "vitest";

import { toLegacySafe } from "../src/renderer/src/report/derive/legacySource";
import type { StoredMatch } from "../src/renderer/src/report/derive/types";
import { loadRealMatchFixture } from "./fixtures/loadFixture";

beforeAll(() => ensureAnalysisData());

const build = (doc: StoredMatch, me: string | null = doc.playerId) =>
  buildRoundFacts(doc.id, toLegacySafe(doc), undefined, me);
const rows = (f: RoundFacts, table: keyof typeof LOG_COLUMNS) =>
  f.log[table].rows.map((r) =>
    Object.fromEntries(LOG_COLUMNS[table].map((c, i) => [c, r[i]])),
  );

describe("每轮事实(matchFacts)", () => {
  it("每次伤害只记一行:宠物的不随主人再算一遍,护盾吃掉的只在吸收表", () => {
    const doc = structuredClone(loadRealMatchFixture());
    const units = Object.values(doc.units);
    const me = units.find((u) => u.id === doc.playerId)!;
    const foe = units.find(
      (u) => u.kind === "Player" && u.reaction !== me.reaction,
    )!;
    const sample = units.flatMap((u) => u.damageIn)[0]!;
    const pet = {
      ...structuredClone(foe),
      id: "Pet-0-1-2-3-4-0000000001",
      name: "Felhunter",
      kind: "Pet" as const,
      ownerId: foe.id,
      info: null,
    };
    for (const [k, v] of Object.entries(pet))
      if (Array.isArray(v)) (pet as Record<string, unknown>)[k] = [];
    const bite = {
      ...sample,
      timestamp: doc.startTime + 5_000,
      srcId: pet.id,
      srcName: pet.name,
      destId: me.id,
      destName: me.name,
      amount: 777,
      effectiveAmount: 777,
    };
    pet.damageOut = [bite];
    me.damageIn = [bite, ...me.damageIn];
    const heal = { ...bite, eventName: "SPELL_HEAL", amount: 666 };
    pet.healIn = [{ ...heal, destId: pet.id, effectiveAmount: 600 }];
    me.healIn = [{ ...heal, effectiveAmount: 600 }];
    (doc.units as Record<string, unknown>)[pet.id] = pet;
    me.absorbsIn = [
      {
        eventName: "SPELL_ABSORBED",
        timestamp: doc.startTime + 6_000,
        attackerId: foe.id,
        destName: foe.name,
        srcId: me.id,
        srcName: me.name,
        victimId: me.id,
        spellId: 17,
        spellName: "Power Word: Shield",
        absorbedAmount: 888,
        lineIndex: 1,
      } as never,
    ];

    const f = build(doc);
    expect(f.errors).toEqual([]);
    // every unit's own incoming rows, once each
    expect(f.log.damage.rows).toHaveLength(
      Object.values(doc.units).reduce((n, u) => n + u.damageIn.length, 0),
    );
    const bites = rows(f, "damage").filter((r) => r.amount === 777);
    expect(bites).toHaveLength(1);
    const biter = f.units[Number(bites[0]!.srcUnit)]!;
    expect(biter).toMatchObject({ name: "Felhunter", player: false, side: "enemy" });
    expect(f.units[biter.owner!]!.id).toBe(foe.id);
    expect(rows(f, "damage").some((r) => r.amount === 888)).toBe(false);
    // a pet's effective healing is not kept: null, never "all overheal"
    expect(
      rows(f, "heals")
        .filter((r) => r.amount === 666)
        .map((r) => [f.units[Number(r.dstUnit)]!.player, r.effective]),
    ).toEqual(expect.arrayContaining([[true, 600], [false, null]]));
    expect(rows(f, "absorbs").map((r) => r.amount)).toEqual([888]);
  });

  it("同一轮重算结果逐字相同,且每行都对得上列名和单位", () => {
    const a = build(loadRealMatchFixture());
    expect(JSON.stringify(build(loadRealMatchFixture()))).toBe(
      JSON.stringify(a),
    );
    for (const [columns, tables] of [
      [LOG_COLUMNS, a.log],
      [COMPUTED_COLUMNS, a.computed],
    ] as const)
      for (const [name, cols] of Object.entries<readonly string[]>(columns)) {
        const table = (tables as typeof a.log)[name as "damage"];
        expect(table.columns).toEqual(cols);
        for (const row of table.rows) {
          expect(row).toHaveLength(cols.length);
          cols.forEach((c, i) => {
            if (/^unit$|Unit$/.test(c) && row[i] !== null)
              expect(a.units[Number(row[i])]).toBeDefined();
            if (/^spell$|Spell$/.test(c) && row[i] !== null)
              expect(a.spells[String(row[i])]).toBeDefined();
          });
        }
      }
    expect(a.log.damage.rows.length).toBeGreaterThan(100);
    expect(a.computed.cooldownCasts.rows.length).toBeGreaterThan(0);
  });

  it("日志没说是谁录的:没有「我」,也不猜胜负", () => {
    const f = build(loadRealMatchFixture(), null);
    expect(f.me).toBeNull();
    expect(f.won).toBeNull();
    expect(f.units.some((u) => u.side === "me")).toBe(false);
  });
});
