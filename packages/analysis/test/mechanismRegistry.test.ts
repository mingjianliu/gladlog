import {
  type AtomicArenaCombat,
  CombatResult,
  CombatUnitClass,
  CombatUnitSpec,
  type ISpellEvent,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import conditional from "../src/data/conditionalCooldownsGenerated.json";
import { ensureAnalysisData } from "../src/data/ensure";
import { MITIGATION_TABLE } from "../src/data/mitigationData";
import {
  cooldownWaivers,
  grants,
  recoveryRules,
  setRules,
} from "../src/data/replayRechargeRules";
import { SHARED_CHARGE_CATEGORY } from "../src/data/sharedChargeGenerated";
import {
  CONSUMED_BUFF_PRESS_COOLDOWNS,
  EVENT_COOLDOWN_REDUCTIONS,
  FREE_RECAST_WINDOWS,
  freeRecastWindowFor,
} from "../src/data/talentScriptedCooldowns";
import { allyCopyEvidence } from "../src/utils/allyCopyWall";
import { castCompletionTimes } from "../src/utils/castBarOutcomes";
import {
  COMPANION_CAST_ROWS,
  companionRowOf,
  companionTriggerOf,
  COPY_CAST_IDS,
  isAutoEffectRow,
  isNoPressRow,
} from "../src/utils/castPress";
import {
  canonicalSpellId,
  conditionalCooldownsOf,
  spendsSharedChargeOf,
} from "../src/utils/cooldowns";
import { demonHunterReceiptRecoveries } from "../src/utils/demonHunterReceiptRecharge";
import { demonHunterCastRecoveries } from "../src/utils/demonHunterRecharge";
import {
  CAST_BORNE_AURA_IDS,
  isCastBorneAuraAt,
  SUMMON_BORNE_AURA_IDS,
} from "../src/utils/hiddenPress";
import {
  isLockLateOverrideCast,
  LOCK_LATE_OVERRIDE_BUFFS,
} from "../src/utils/lockLateOverride";
import {
  directResetTargets,
  mechanismRules,
  mechanismRulesFor,
} from "../src/utils/mechanismRegistry";
import { makeReplayCooldown } from "../src/utils/replayCooldown";
import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

const inventory = mechanismRules();
beforeAll(ensureAnalysisData);

it("估算返层可按对应天赋、实证与目标反查，但不注册为直接重置", () => {
  for (const [spellId, spec, key, effect, witness] of [
    ["51505", "262", "114050", "refund", "1219480"],
    ["23881", "72", "437121", "reset", "437118"],
    ["23922", "73", "224324", "reset", "236282"],
  ] as const) {
    const paths = mechanismRulesFor(witness).filter(
      r => r.kind === "recovery-estimate" && r.spellId === spellId && r.key === key,
    );
    expect(paths).toHaveLength(1);
    expect(paths[0]).toMatchObject({ spec, effect, ledger: false });
    expect(mechanismRulesFor(spellId)).toContain(paths[0]);
    expect(directResetTargets(key)).toEqual([]);
  }
});

it("enumerates every source, including new entries, without exposing writable source arrays", () => {
  const counts = new Map<string, number>();
  for (const rule of inventory) {
    counts.set(rule.kind, (counts.get(rule.kind) ?? 0) + 1);
    expect(Object.isFrozen(rule)).toBe(true);
    expect(Object.isFrozen(rule.relatedIds)).toBe(true);
    expect(mechanismRulesFor(rule.spellId)).toContain(rule);
    for (const id of rule.relatedIds)
      expect(mechanismRulesFor(id)).toContain(rule);
  }
  expect(Object.isFrozen(inventory)).toBe(true);
  expect(Object.fromEntries(counts)).toEqual({
    companion: COMPANION_CAST_ROWS.size,
    "shared-charge": Object.keys(SHARED_CHARGE_CATEGORY).length,
    conditional: Object.values(conditional.byTarget).flat().length,
    "recovery-estimate":
      3 + // Ascendance, Burst of Power and the Shield Slam marker
      6 + // automatic Mortal Strike, Devour, Ashen Catalyst, Haunt, Sentinel and Pyrocosm
      demonHunterCastRecoveries.flatMap((path) => path.rule.targets).length +
      demonHunterReceiptRecoveries.flatMap((path) => path.targets).length +
      [...recoveryRules, ...setRules].flatMap((r) => r.targets).length +
      7 + // three Brewmaster rules, three Elemental Tempo targets and Glaciate
      cooldownWaivers.length +
      Object.values(grants).flatMap((r) => r.buttons).length +
      Object.values(CONSUMED_BUFF_PRESS_COOLDOWNS).flatMap(
        (r) => r.ownedBySpecIds,
      ).length,
    refund: Object.values(EVENT_COOLDOWN_REDUCTIONS).flatMap((r) => r.targets)
      .length,
    "free-recast": Object.keys(FREE_RECAST_WINDOWS).length,
    "borne-aura": [
      ...CAST_BORNE_AURA_IDS.values(),
      ...SUMMON_BORNE_AURA_IDS.values(),
    ].flat().length,
    "copied-aura": Object.values(MITIGATION_TABLE).filter(
      (r) => r.pctOnOthers !== undefined,
    ).length,
    "effect-receipt": 1,
    temporary: Object.keys(LOCK_LATE_OVERRIDE_BUFFS).length,
    queue: 1,
  });
  expect(mechanismRulesFor("unknown")).toEqual([]);
});

const cast = (id: string, ms: number) =>
  makeSpellCastEvent(id, ms, "target", "Target", "owner") as ISpellEvent;
const buff = (id: string, ms: number, unit = "owner") =>
  makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, id, ms, "owner", unit, "BUFF");

describe("registered mechanisms against their readers", () => {
  for (const [index, r] of inventory.entries()) {
    it(`${index} ${r.kind} ${r.spellId} via ${r.source}`, () => {
      switch (r.kind) {
        case "companion":
          expect(r.relatedIds).not.toBe(COMPANION_CAST_ROWS.get(r.spellId));
          for (const id of r.relatedIds) {
            const free = cast(r.spellId, 1000);
            const press = cast(id, 1000 + r.leadMs);
            const rows = [free, press];
            expect(companionTriggerOf(free, rows)).toBe(press);
            expect(companionRowOf(press, rows)).toBe(free);
            expect(
              companionTriggerOf(free, [free, cast(id, 1001 + r.leadMs)]),
            ).toBeUndefined();
          }
          break;
        case "shared-charge":
          expect(r.pool).toBe(SHARED_CHARGE_CATEGORY[r.spellId]);
          for (const id of r.relatedIds) {
            expect(SHARED_CHARGE_CATEGORY[id]).toBe(r.pool);
            const row = {
              spellId: id,
              logLine: { event: LogEvent.SPELL_CAST_SUCCESS },
            };
            expect(spendsSharedChargeOf(row, r.spellId)).toBe(
              canonicalSpellId(id) !== canonicalSpellId(r.spellId),
            );
            row.logLine.event = LogEvent.SPELL_CAST_FAILED;
            expect(spendsSharedChargeOf(row, r.spellId)).toBe(false);
          }
          break;
        case "conditional": {
          const fromLedger = conditionalCooldownsOf(r.spellId);
          expect(fromLedger).toEqual(
            conditional.byTarget[
              r.spellId as keyof typeof conditional.byTarget
            ],
          );
          expect(
            fromLedger.some(
              (m) => m.kind === r.modifier && m.carrier === r.relatedIds[0],
            ),
          ).toBe(true);
          break;
        }
        case "refund": {
          const rule = EVENT_COOLDOWN_REDUCTIONS[r.key]!;
          expect(rule.targets).toContain(r.spellId);
          // Frozen pre-registry replay eligibility. A new rule needs a
          // causal-prefix test before being added to this list.
          const direct = ["235219", "1277933"].includes(r.key);
          const prefix = [
            "152278",
            "444780",
            "373035",
            "63733",
            "390994",
            "200183",
          ].includes(r.key);
          const estimate = [
            "173841",
            "1277302",
            "261917",
            "1238488",
            "1249625",
            "1250566",
            "402912",
            "85043",
            "385840",
            "452415",
            "452409:havoc",
            "452409",
            "452409:hunt-refund-1215",
            "1270901",
            "1272422",
            "388112",
            "375777",
            "375777:pyre",
            "63733:2050",
            "390994:2050",
            "79096",
            "455428",
            "444986",
            "432919",
            "441257",
            "1247798",
          ].includes(r.key);
          expect(r.replay).toBe(
            direct
              ? "direct-reset"
              : prefix
                ? "prefix"
                : estimate
                  ? "estimate-only"
                  : "ledger-only",
          );
          expect(directResetTargets(r.key)).toEqual(direct ? rule.targets : []);
          break;
        }
        case "recovery-estimate":
          expect(r.ledger).toBe(
            [
              "173841",
              "1277302",
              "261917",
              "1238488",
              "1249625",
              "1250566",
              "402912",
            "85043",
              "452415",
              "452409",
              "1270901",
              "1272422",
              "388112",
              "116680",
              "1296687",
              "432919",
              "441257",
              "1247798",
            ].includes(r.key) || (r.key === "444986" && r.spec === "64"),
          );
          expect(r.relatedIds).toContain(r.key);
          expect(r.spec).toMatch(/^\d+$/);
          expect(directResetTargets(r.key)).toEqual([]);
          break;
        case "free-recast":
          expect(
            freeRecastWindowFor(r.spellId, (id) => id === r.relatedIds[0])
              ?.windowS,
          ).toBe(r.windowS);
          expect(freeRecastWindowFor(r.spellId, () => false)).toBeUndefined();
          break;
        case "borne-aura": {
          const unit = makeUnit("owner", {
            spellCastEvents: [cast(r.relatedIds[0], 1000)],
          });
          expect(isCastBorneAuraAt(unit, r.spellId, 1000)).toBe(
            r.source === "CAST_BORNE_AURA_IDS",
          );
          expect(isCastBorneAuraAt(unit, r.spellId, 5000)).toBe(false);
          break;
        }
        case "copied-aura": {
          const owner = makeUnit("owner");
          const press = cast(r.spellId, 1000);
          const copy = (gap: number) =>
            allyCopyEvidence(owner.id, press, [
              owner,
              makeUnit("ally", {
                auraEvents: [buff(r.spellId, 1000 + gap, "ally")],
              }),
            ]);
          expect(copy(r.toleranceMs)?.unit.id).toBe("ally");
          expect(copy(r.toleranceMs + 1)).toBeUndefined();
          expect(r.allyPct).toBe(MITIGATION_TABLE[r.spellId]!.pctOnOthers);
          break;
        }
        case "queue": {
          const starts = [
            { spellId: "19434", timestamp: 0 },
            { spellId: "392060", timestamp: 1000 },
          ];
          const read = (gap: number) =>
            castCompletionTimes(
              starts,
              [{ spellId: "19434", timestamp: 1000 + gap }],
              5000,
            );
          expect(read(r.toleranceMs)).toEqual([
            1000 + r.toleranceMs,
            undefined,
          ]);
          expect(read(r.toleranceMs + 1)).toEqual([undefined, undefined]);
          break;
        }
        case "temporary":
          expect(r.relatedIds).not.toBe(LOCK_LATE_OVERRIDE_BUFFS[r.spellId]);
          for (const carrier of r.relatedIds) {
            const read = (ms: number) =>
              isLockLateOverrideCast(
                makeUnit("owner", { auraEvents: [buff(carrier, ms)] }),
                r.spellId,
                3000,
                { atMs: 2000, interruptedSpellId: "2061" },
              );
            expect(read(2500)).toBe(true);
            expect(read(1000)).toBe(false);
            expect(read(3001)).toBe(false);
          }
          break;
      }
    });
  }
});

it("removing the redundant auto-effect filter preserves copy and deliberate second-stage exclusions", () => {
  const real = cast("47788", 1000);
  const rows = [
    real,
    ...Array.from(COPY_CAST_IDS.keys(), (id) => cast(id, 2000)),
  ];
  const legacy = rows.filter(
    (row) => !isNoPressRow(row, rows) && !isAutoEffectRow(row, rows),
  );
  expect(legacy).toEqual([real]);
  expect(rows.filter((row) => !isNoPressRow(row, rows))).toEqual(legacy);
});

for (const r of inventory) {
  if (r.kind !== "refund" || r.replay !== "direct-reset") continue;
  it(`replay observes reset ${r.key} for ${r.spellId} only at its success`, () => {
    const mage = r.key === "235219";
    const owner = makeUnit("owner", {
      class: mage ? CombatUnitClass.Mage : CombatUnitClass.Rogue,
      spec: mage ? CombatUnitSpec.Mage_Frost : CombatUnitSpec.Rogue_Outlaw,
      spellCastEvents: [cast(r.spellId, 3000), cast(r.key, 6000)],
    });
    const combat: AtomicArenaCombat = {
      dataType: "ArenaMatch",
      startTime: 0,
      endTime: 100000,
      durationInSeconds: 100,
      units: { owner },
      playerId: owner.id,
      playerTeamId: null,
      result: CombatResult.Unknown,
      winningTeamId: null,
      startInfo: { bracket: "3v3", isRanked: true, zoneId: "0" },
      rawLines: [],
      hasAdvancedLogging: false,
      timezone: "UTC",
      wowVersion: "retail",
    };
    const read = makeReplayCooldown(combat, owner, (id) => id === r.spellId);
    const at = (ms: number) => read(ms, "live").find((x) => x.id === r.spellId);
    expect(at(5999)?.basis).not.toContain("observed reset");
    expect(at(6000)).toMatchObject({
      state: "ready-modeled",
      basis: "observed reset at 6000 ms",
    });
  });
}

it("registers Death Strike as an observed receipt without a recovery rule", () => {
  expect(mechanismRulesFor("77535")).toContainEqual({
    kind: "effect-receipt",
    source: "deathStrikeShield",
    spellId: "49998",
    relatedIds: ["45470", "77535"],
    spec: "250",
    leadMs: 1,
  });
});
