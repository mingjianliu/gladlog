import { ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import {
  AURA_ACTIVATION_PROVES_BUTTON_IDS,
  AURA_ONLY_ACTIVATION_IDS,
} from "../data/auraActivation";
import { PVP_TALENT_POOL_GENERATED } from "../data/pvpTalentPoolGenerated";
import { PVP_TALENT_REPLACES_GENERATED } from "../data/pvpTalentReplacesGenerated";
import { replacedSpellIds } from "../data/talentReplaces";
import { nodeMaps } from "../data/talentStrings";
import { auraActivationProvesButtonAt } from "./auraActivationEra";
import { unitLogInstant } from "./talents";
import {
  choiceSelectionResolved,
  getPlayerTalentedSpellInfo,
  getPlayerTalentGrantedButtonIds,
  getPlayerTalentRanks,
  getSpecFreeOrEntrySpellIds,
  getSpecTalentButtonGrants,
  getSpecTalentTreeSpellInfo,
  isLoadoutFullyResolved,
  talentsOf,
} from "./talents";

/**
 * Three-state verdict of "does THIS player actually have spell X in THIS
 * round". `unknown` must never be treated as `no`: it is reserved for genuine
 * data absence (old archives without COMBATANT_INFO, unparsed talents,
 * tables not loaded yet) — refusing to filter is always safer than a false
 * "you don't have it".
 */
export type TalentOwnership = "yes" | "no" | "unknown";

/**
 * Table-only ownership verdict — `talentOwnershipOf` WITHOUT the cast-evidence
 * override. Exported for the corpus contradiction audit
 * (`packages/desktop/scripts/auditTalentOwnership.ts`): "verdict says `no` but
 * the player cast it this round" is the audit's contradiction criterion, so
 * the audited verdict must not already consume the casts. Production callers
 * use `talentOwnershipOf`.
 *
 * Verdict order (first match wins):
 *  1. selected PvP talent grants it (incl. distinct ActionBar carrier) → yes
 *  2. selected PvP talent REPLACES it → no  (the button no longer exists)
 *  3. non-numeric spec / talent trees not loaded → unknown
 *  4. spell in this spec's talent trees (class/spec/hero, choice nodes count
 *     only the chosen entry) → yes/no by the player's parsed selection, with
 *     two would-be-"no" downgrades to unknown:
 *      - the spell is granted by a `freeNode`/`entryNode` node (auto-granted
 *        nodes are not reported in COMBATANT_INFO: Enhancement's Chain
 *        Lightning entry node was absent from 214/214 casting loadouts);
 *      - the loadout has purchased node ids the current map cannot resolve
 *        (`isLoadoutFullyResolved`): an older-build loadout, or pet-tree
 *        rows the player-tree export does not carry — the very row granting
 *        this spell may be among the unresolved ids (full-library audit
 *        2026-08-11: every Blessing of Spellwarding "didn't talent it but
 *        cast it" contradiction was an old-build round).
 *     Talents missing/unparsed → unknown.
 *  4b. spell the spec's tree grants through an entry of ANOTHER id
 *     (`getSpecTalentButtonGrants`: Fortifying Brew 115203 is entry 388917)
 *     → yes/no by that entry, with step 4's downgrades; a choice node whose
 *     selection cannot be read → unknown. It used to fall to step 6.
 *  5. spell in this spec's official PvP-talent pool (DB2 PvpTalent) but not
 *     selected → no when the pvpTalents array is present; unknown otherwise
 *  6. in neither the trees nor the pool → baseline for this spec → yes
 *     (by official-data elimination, current build)
 *
 * Contract for step 6: the caller must already have established that the
 * spell is class/spec-plausible for this unit (every consumer walks a
 * spec-keyed whitelist first). This predicate judges TALENT gating only — it
 * does not know that e.g. Divine Shield is not a Priest spell.
 */
export function talentOwnershipFromTables(
  unit: Pick<ICombatUnit, "spec" | "info">,
  spellId: string,
): TalentOwnership {
  const pvpTalents = unit.info?.pvpTalents;
  const pvpTalentIds = new Set<string>(pvpTalents ?? []);
  // 1. Selected PvP talent grants the spell.
  if (pvpTalentIds.has(spellId)) return "yes";
  // 2. A selected PvP talent replaces the spell → the baseline button no
  // longer exists (official DB2 PvpTalent.OverridesSpellID).
  for (const [talentId, replaced] of Object.entries(
    PVP_TALENT_REPLACES_GENERATED,
  ))
    if (pvpTalentIds.has(talentId) && replaced.includes(spellId)) return "no";

  const specId = parseInt(unit.spec, 10);
  if (Number.isNaN(specId)) return "unknown";
  const specTree = getSpecTalentTreeSpellInfo(specId);
  // 3. Empty tree = talent data not loaded yet or a spec absent from
  // talentIdMap — either way we cannot judge anything below.
  if (specTree.size === 0) return "unknown";

  // 4. Talent-gated spell: judge by the player's actual selection
  // (choice/subtree nodes count only the chosen entry).
  const talents = talentsOf(unit);
  const selected =
    talents && talents.length > 0
      ? getPlayerTalentedSpellInfo(specId, talents)
      : null;
  // 3b. A selected class / hero talent REPLACES the spell → the button no
  // longer exists, whatever the tree says about the spell's own node
  // (`TALENT_REPLACES`, tooltip-proven pairs; reliability audit C1 2026-09-26:
  // a Farseer Restoration Shaman "owned" Nature's Swiftness through its class
  // node while Ancestral Swiftness had replaced it). Same shape as step 2.
  if (
    selected !== null &&
    replacedSpellIds(new Set(selected.keys()), new Set(), {}).has(spellId)
  )
    return "no";
  if (specTree.has(spellId)) {
    if (!talents || talents.length === 0) return "unknown";
    if (selected === null) return "unknown";
    if (selected.has(spellId)) return "yes";
    // Auto-granted (free/entry) nodes are not reported in COMBATANT_INFO —
    // their absence proves nothing.
    if (getSpecFreeOrEntrySpellIds(specId).has(spellId)) return "unknown";
    // Cross-build guard, scoped to the tree-"no" path ONLY: a loadout with
    // purchased node ids the current map cannot resolve was recorded on a
    // different game build (or carries pet-tree rows the player-tree export
    // does not know — hunters/frost mages on the CURRENT build), so "the
    // node is absent" proves nothing — the very row granting this spell may
    // be one of the unresolved ids. A positive selection above stays a "yes"
    // (the resolved row IS the evidence), and pool/baseline verdicts below
    // don't read node ids at all — pvp SPELL ids are build-stable (measured:
    // 110/111 distinct corpus pvpTalents ids match the current DB2 SpellID
    // column), so they must not be blanked by unresolved node rows.
    if (!isLoadoutFullyResolved(specId, talents)) return "unknown";
    return "no";
  }

  // 4b. Talent-gated all the same: the tree grants the spell through an
  // entry that carries ANOTHER id (`getSpecTalentButtonGrants`, the official
  // VisibleSpellID — Fortifying Brew 115203 is entry 388917), so step 4 never
  // saw it and step 6 called it baseline: "yes" for a Monk who had not taken
  // it. Judged like step 4, by the entry the loadout holds, with the same
  // downgrades and one more: a choice node listed without a readable entry
  // proves neither side. A slotted PvP-pool carrier (step 5) still wins.
  const carrier = PVP_TALENT_POOL_GENERATED[unit.spec]?.[spellId];
  const grantingTalentIds = getSpecTalentButtonGrants(specId).get(spellId);
  if (
    grantingTalentIds &&
    !(carrier !== undefined && pvpTalentIds.has(carrier))
  ) {
    if (!talents || talents.length === 0 || selected === null) return "unknown";
    if (getPlayerTalentGrantedButtonIds(specId, talents)?.has(spellId))
      return "yes";
    const freeOrEntry = getSpecFreeOrEntrySpellIds(specId);
    if (grantingTalentIds.some((t) => freeOrEntry.has(t))) return "unknown";
    if (
      grantingTalentIds.some(
        (t) => !choiceSelectionResolved(specId, talents, t),
      )
    )
      return "unknown";
    if (!isLoadoutFullyResolved(specId, talents)) return "unknown";
    return "no";
  }

  // 5. PvP-talent-gated spell (official per-spec pool, incl. the rare
  // distinct ActionBarSpellID carrier): owned iff its carrier is slotted.
  if (carrier !== undefined) {
    if (pvpTalentIds.has(carrier)) return "yes";
    // pvpTalents present (even with empty slots) = data present → not taken.
    return pvpTalents ? "no" : "unknown";
  }

  // 6. In neither the trees nor the PvP pool → baseline ability of this spec
  // (official-data elimination): every player of the spec has it.
  return "yes";
}

/**
 * Single-source talent-ownership predicate (GitHub issue #8 / BACKLOG #23-1).
 *
 * Every "you had X available / X unused" style claim about a *specific spell
 * on a specific player* must consult this predicate before asserting the
 * player has the spell at all — a class/spec table only says the spec COULD
 * take it (Power Word: Barrier is a Discipline choice-node talent most
 * players skip, yet the spec table lists it unconditionally).
 *
 * Cast evidence this round beats all table data: whatever the tables say, a
 * successful cast proves ownership this round (guards against stale
 * generated data after a patch). Everything else is
 * `talentOwnershipFromTables` — see its verdict order.
 *
 * Granularity contract (Solo Shuffle): talents can change BETWEEN ROUNDS —
 * each round carries its own COMBATANT_INFO and the per-round `unit` object
 * carries that round's `info`. This predicate is a pure function of the unit
 * passed in and performs no caching keyed on player name/id; callers must
 * pass the CURRENT round's unit, never a unit cached from another round.
 */
export function talentOwnershipOf(
  unit: Pick<ICombatUnit, "spec" | "info" | "spellCastEvents"> & {
    id?: string;
    auraEvents?: ICombatUnit["auraEvents"];
  },
  spellId: string,
): TalentOwnership {
  if (
    (unit.spellCastEvents ?? []).some(
      (e) =>
        e.spellId === spellId &&
        e.logLine.event === LogEvent.SPELL_CAST_SUCCESS,
    )
  )
    return "yes";
  // B9 (user 2026-10-24): an activation only the press can make is cast
  // evidence too — the ledger's reading (triage H15, ruling A9-3:
  // `AURA_ACTIVATION_PROVES_BUTTON_IDS`; a Feign Death seen only through
  // Survival Tactics' 202748 was owned in the ledger and `unknown` / `no`
  // on the death path)
  if (
    // the date only for an id the table holds (`unitLogEpochMs` walks the
    // unit's rows)
    AURA_ACTIVATION_PROVES_BUTTON_IDS.has(spellId) &&
    auraActivationProvesButtonAt(spellId, unitLogInstant(unit)) &&
    (unit.auraEvents ?? []).some(
      (a) =>
        a.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
        a.spellId !== undefined &&
        (AURA_ONLY_ACTIVATION_IDS[spellId] ?? []).includes(a.spellId) &&
        a.srcUnitId === unit.id &&
        a.destUnitId === unit.id,
    )
  )
    return "yes";
  return talentOwnershipFromTables(unit, spellId);
}

/**
 * Ownership of a TALENT MODIFIER (a passive that changes another spell), for
 * callers that have no spec-keyed whitelist in front of them — GH #96 M3b.
 *
 * `talentOwnershipFromTables` step 6 reads "in neither this spec's trees nor
 * its PvP pool" as a baseline ability → yes. That is right for a spell the
 * caller already knows belongs to the spec, and wrong for a talent of another
 * spec: measured 2026-09-13, every one of 302 Barkskin casters (Resto and
 * Balance included) "held" the Guardian-only Reinforced Fur, and 236 Divine
 * Protection casters (Holy) "held" the Retribution-only Shield of Vengeance.
 * A talent is never a baseline ability, so here "not in the spec's trees or
 * pool" is `no` once the spec's tree is loaded.
 */
export function talentModifierOwnershipOf(
  unit: Pick<ICombatUnit, "spec" | "info" | "spellCastEvents">,
  talentSpellId: string,
): TalentOwnership {
  const specId = parseInt(unit.spec, 10);
  if (Number.isNaN(specId)) return "unknown";
  const specTree = getSpecTalentTreeSpellInfo(specId);
  if (specTree.size === 0) return "unknown";
  if (
    !specTree.has(talentSpellId) &&
    PVP_TALENT_POOL_GENERATED[unit.spec]?.[talentSpellId] === undefined
  )
    return "no";
  const verdict = talentOwnershipOf(unit, talentSpellId);
  // an unreadable choice selection proves neither yes nor no (GH #96 review);
  // cast evidence this round still wins
  const cast = (unit.spellCastEvents ?? []).some(
    (e) =>
      e.spellId === talentSpellId &&
      e.logLine.event === LogEvent.SPELL_CAST_SUCCESS,
  );
  if (
    !cast &&
    talentsOf(unit)?.length &&
    !choiceSelectionResolved(specId, talentsOf(unit)!, talentSpellId)
  )
    return "unknown";
  return verdict;
}

/**
 * Purchased rank of a talent, for modifiers whose DB2 value is stated PER RANK
 * (`BUFF_DURATION_TALENT_MODIFIERS`). Returns 0 when the talent is not held,
 * and — deliberately — also when it IS held but the loadout carries no
 * readable rank.
 *
 * That second case extends `ccFullDurationForCaster`'s "unknown never
 * lengthens" rule down to ranks: the three `talentOwnershipOf` "yes" paths
 * that are not a parsed tree selection (cast evidence this round, a slotted
 * PvP talent, baseline-by-elimination) carry no rank, so a caster whose
 * loadout we cannot read never has a longer buff attributed to them. A claim
 * that someone's Barkskin lasted 12 s instead of 8 s must rest on evidence
 * they bought the rank.
 */
export function talentRankOf(
  unit: Pick<ICombatUnit, "spec" | "info" | "spellCastEvents">,
  talentSpellId: string,
): number {
  if (talentOwnershipOf(unit, talentSpellId) !== "yes") return 0;

  // PvP talents are slotted, not ranked — a slotted one is rank 1 by
  // construction, and it never appears in the talent-tree arrays. Without this
  // the rank lookup below returns 0 and the caller falls back as if the talent
  // could not be read, which would make every duration modifier carried by a
  // PvP talent permanently inert (Steed of Glory +2 s and Soul-Touched Spurs
  // +3 s on Divine Steed are exactly that shape). Both the direct id and the
  // distinct ActionBar carrier count, mirroring talentOwnershipFromTables.
  const pvpTalents = unit.info?.pvpTalents;
  if (pvpTalents?.includes(talentSpellId)) return 1;
  const carrier = PVP_TALENT_POOL_GENERATED[unit.spec]?.[talentSpellId];
  if (carrier !== undefined && pvpTalents?.includes(carrier)) return 1;

  const specId = parseInt(unit.spec, 10);
  if (Number.isNaN(specId)) return 0;
  const talents = talentsOf(unit);
  if (!talents || talents.length === 0) return 0;
  return getPlayerTalentRanks(specId, talents)?.get(talentSpellId) ?? 0;
}

// A receipt needs a recorded purchase in addition to the shared ownership
// verdict. A normal one-entry node can otherwise resolve by node alone.
export function recordedPassiveRank(
  unit: Pick<ICombatUnit, "spec" | "info">,
  spellId: string,
) {
  const spec = Number(unit.spec);
  const tree = nodeMaps[spec];
  const talents = talentsOf(unit);
  if (
    !tree || !talents || !talents.every((t) => t && Number.isInteger(t.count) && t.count >= 0) ||
    !isLoadoutFullyResolved(spec, talents) || !choiceSelectionResolved(spec, talents, spellId) ||
    talentOwnershipFromTables(unit, spellId) !== "yes" ||
    getPlayerTalentedSpellInfo(spec, talents)?.get(spellId)?.type !== "passive"
  ) return;
  const picks = talents.filter((t) => {
    if (!t || !t.count) return false;
    const node = tree.classNodeMap[t.id1] ?? tree.specNodeMap[t.id1] ??
      tree.heroNodeMap[t.id1] ?? tree.subtreeNodeMap[t.id1];
    return node?.entries.some((e) =>
      e.id === t.id2 && "spellId" in e && String(e.spellId) === spellId &&
      t.count <= e.maxRanks,
    );
  });
  const [pick] = picks;
  if (picks.length !== 1 || !pick || talents.filter((t) => t?.id1 === pick.id1).length !== 1) return;
  return pick;
}
