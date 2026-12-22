import { LogEvent } from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import {
  evaluateSyncWindow,
  syncReadyTimingFacts,
  type SyncWindowCd,
} from "../src/analysis/candidates/cooldownTiming";
import { costNormPhrase, CURATED_ABILITY_FACTS } from "../src/data/curatedAbilityFacts";
import { ENEMY_HEAL_CD_IDS } from "../src/data/enemyHealCds";
import { ensureAnalysisData } from "../src/data/ensure";
import { HEALER_SAVE_CD_IDS, healerSaveCdRoster } from "../src/data/healerSaveCd";
import rosters from "../src/data/healerSaveCdGenerated.json";
import { effectiveCooldownSeconds } from "../src/data/spellEffectData";
import { controlLetsPress } from "../src/utils/cannotCastIntervals";
import * as cd from "../src/utils/cooldowns";

beforeAll(async () => { await ensureAnalysisData(); });

// Exercise consumers, not a mirror of the registry or localized claims.
it.each(CURATED_ABILITY_FACTS)("$kind/$id reaches its runtime predicate", (fact) => {
  const { kind, id } = fact;
  switch (kind) {
    case "save_role": {
      expect(HEALER_SAVE_CD_IDS.has(id)).toBe(true);
      const rows = Object.keys(rosters.specs).flatMap((spec) => healerSaveCdRoster(spec)?.get(id) ?? []);
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) expect(!!row.responseOnly).toBe(!!fact.responseOnly);
      if (fact.responseOnly) expect(cd.canHelpAnotherUnit(id, "Defensive")).toBe(false);
      break;
    }
    case "not_save_role":
      expect(HEALER_SAVE_CD_IDS.has(id) || ENEMY_HEAL_CD_IDS.has(id)).toBe(false);
      break;
    case "throughput_role":
      expect(cd.THROUGHPUT_EMPOWER_DEFENSIVE_IDS.has(id)).toBe(true);
      expect(cd.canHelpAnotherUnit(id, "Defensive")).toBe(true);
      break;
    case "cost_norm":
      expect(costNormPhrase(id)).toBeTruthy();
      break;
    case "talent_effect": {
      const effect = fact.cooldownEffect;
      if (!effect) throw new Error("Missing numerical cooldown assertion");
      const base = effectiveCooldownSeconds(effect.spellId);
      expect(base).toBeGreaterThan(0);
      const read = (ids: string[]) => cd.applyCdTalentModifiers(
        effect.spellId, base!, 1, new Set(ids), new Set(), { specId: effect.specId },
      ).cooldownSeconds;
      expect(read([]) - read([id])).toBe(effect.reductionSeconds);
      break;
    }
    case "mechanic":
      // The only signed unrestricted prohibition is Vampiric Blood.
      expect(id).toBe("55233");
      for (const spellId of ["853", "118", "6770", "5782"]) {
        expect(controlLetsPress({ spellId, lockout: false }, id,
          { onSelf: true, lifeSavingCounts: true })).toBe(false);
      }
      break;
    case "usable_while_cc_conditional":
      expect(cd.usableWhileStunned(id, new Set())).toBe(false);
      expect(cd.usableWhileStunned(id, new Set([fact.requiresTalent!]))).toBe(true);
      break;
    case "usable_while_cc_gap":
      expect(cd.usableWhileStunned(id)).toBe(true);
      break;
    case "usable_while_feared_gap":
      expect(cd.USABLE_WHILE_FEARED_SPELL_IDS.has(id)).toBe(true);
      break;
    default:
      throw new Error("Unverified fact kind: " + (kind satisfies never));
  }
});

it.each(["115078", "6358", "118699"])("sync eligibility and holder facts agree under %s", (spellId) => {
  const aura = (event: LogEvent, timestamp: number) => ({
    spellId, srcUnitId: "Enemy-1", destUnitId: "Player-1", timestamp,
    logLine: { event, timestamp, parameters: [] },
  });
  const owner = {
    id: "Player-1", actionIn: [], spellCastEvents: [],
    auraEvents: [aura(LogEvent.SPELL_AURA_APPLIED, 10000), aura(LogEvent.SPELL_AURA_REMOVED, 15000)],
  };
  const window = { fromSeconds: 10, toSeconds: 14 };
  for (const [button, allowed] of [["19574", true], ["31884", false]] as const) {
    const entry: SyncWindowCd = {
      spellId: button, spellName: button, casts: [], neverUsed: true,
      cooldownSeconds: 90, charges: 1, owner, ownerEnemyIds: new Set(["Enemy-1"]), matchStartMs: 0,
    };
    expect(evaluateSyncWindow(window, [entry]).ready.length).toBe(Number(allowed));
    expect(!!syncReadyTimingFacts(window, [entry]).holderCc).toBe(!allowed);
  }
});
