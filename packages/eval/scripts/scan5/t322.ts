/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (actionIn, spellCastEvents, auraEvents) */
/**
 * scan5/t322.ts — ticket T322: an interrupt's school lock and the spell a
 * buff swaps onto a button. `lockedWentOut` (scan5/t46) has Benediction,
 * Void Shield and Tempest going out deep inside a lock of their own school,
 * and the same three refused "not ready" there many times more. Each is the
 * spell a buff of the player's puts on a button — DB2 `SpellEffect` aura 332
 * (OVERRIDE_ACTIONBAR_SPELLS): the buff's row names the replaced spell
 * (`EffectMiscValue_0`, or a class mask) and the one put there (`EffectBasePointsF`). This
 * module counts, for every such spell of the table (`overrides`, read at the
 * product's build), when that buff went up against the kick.
 *
 * Every enemy SPELL_INTERRUPT on a player opens the lock t46 reads (the same
 * length, `kickLockoutSecondsFor`, the same `EDGE_MS` off both ends, the
 * same in-school test). Inside it, every press of an override spell whose
 * school the lock covers:
 *
 *  - `lockUpgradeOut`: its SPELL_CAST_SUCCESS (a Stasis replay,
 *    `isStasisReplayCast`, and a row another press writes,
 *    `LOCK_IGNORING_CAST_IDS`, are no presses);
 *  - `lockUpgradeRefused`: the log owner's "not ready" refusal
 *    (`NOT_READY_REASONS`) with no own press on the global cooldown (not
 *    `OFF_GCD_SPELL_IDS`, not `isNoPlayerPressRow`) in the `GCD_S` before;
 *    an off-GCD spell's refusal is set aside only inside `SAME_PRESS_S` of
 *    its own cast row.
 *
 * Kind = where the buff's last application on the player at or before the
 * press sits (the product's `lastOverrideBuffAppliedMs`: a REFRESH, a dose
 * or a rebroadcast keeps the older one; of several buffs that put the spell
 * there, the latest): `buff after the kicked cast began` (the
 * product's own reading, `kickedCastStartMs`: that cast's SPELL_CAST_START,
 * the kick for a channel), `buff before the kicked cast`, or `buff unseen`
 * (no row — a passive's override). These are tallies (out of the total):
 * the split is the evidence, not a count of defects. The detail names the
 * spell and says on which side of the kick the buff went up.
 *
 * The one violation — `lockUpgradeOut|late override not in the product's
 * table`: a success behind a late buff of a spell `LOCK_LATE_OVERRIDE_BUFFS`
 * lacks, or lists without that buff (the product's `isLockLateOverrideCast`
 * says no where this table-wide reading says yes) — the forward check of
 * that hand table.
 *
 *  - `lockEndedByLateOverride`: the product's own reading. Every kick
 *    instance of the log owner (`analyzePlayerCCAndTrinket`) whose lock the
 *    product has ended early by a success or a cast bar
 *    (`lockEndedBySuccessS`): a violation when that cast is an override spell with its buff up
 *    after the kicked cast began, by this module's table-wide reading — a
 *    cast that proves nothing about the lock. Kind = the spell. Checked =
 *    the instances with an early end (at least `EDGE_MS` before the
 *    modelled lock's own end).
 */
import {
  INTENT_GUARD_GCD_S,
  NOT_READY_REASONS,
} from "@gladlog/analysis/src/analysis/candidates/shared";
import { OFF_GCD_SPELL_IDS } from "@gladlog/analysis/src/data/offGcdGenerated";
import {
  schoolLockedBy,
  spellSchoolMask,
} from "@gladlog/analysis/src/data/spellSchools";
import {
  analyzePlayerCCAndTrinket,
  LOCK_IGNORING_CAST_IDS,
} from "@gladlog/analysis/src/utils/ccTrinketAnalysis";
import { isStasisReplayCast } from "@gladlog/analysis/src/utils/combatStates";
import { kickLockoutSecondsFor } from "@gladlog/analysis/src/utils/kickLockout";
import {
  isLockLateOverrideCast,
  kickedCastStartMs,
  lastOverrideBuffAppliedMs,
} from "@gladlog/analysis/src/utils/lockLateOverride";
import {
  isOvergrowthBundleRow,
  overgrowthSpentMs,
} from "@gladlog/analysis/src/utils/overgrowthBundle";
import { isNoPlayerPressRow } from "@gladlog/analysis/src/utils/pressRow";

import { ev, fmtS, type IRoundCtx, nameOf, successesOf, tsOf } from "./ctx";
import { db2Lines } from "./db2Cache";
import { EDGE_MS } from "./t46";

export const CHECKS = [
  "lockUpgradeOut",
  "lockUpgradeRefused",
  "lockEndedByLateOverride",
] as const;

export const DB2_TABLES = {
  lockUpgradeOut: ["SpellEffect"],
  lockUpgradeRefused: ["SpellEffect"],
  lockEndedByLateOverride: ["SpellEffect"],
} as const;

const UNLISTED = "late override not in the product's table";
export const KINDS = [
  "buff after the kicked cast began",
  "buff before the kicked cast",
  "buff unseen",
] as const;
export const OUT_OF_TOTAL: ReadonlySet<string> = new Set(
  (["lockUpgradeOut", "lockUpgradeRefused"] as const).flatMap((c) =>
    KINDS.map((k) => `${c}|${k}`),
  ),
);

/** the spell an aura puts on a button → the auras that put it there (DB2
 * `SpellEffect` aura 332); undefined without the table (a unit test) */
let table: Map<string, string[]> | null | undefined;
function overrides(): Map<string, string[]> | null {
  if (table !== undefined) return table;
  const lines = db2Lines("SpellEffect");
  if (!lines) return (table = null);
  const cols = lines[0]!.trim().split(",");
  const at = (name: string) => cols.indexOf(name);
  const [aura, misc, points, spell] = [
    at("EffectAura"),
    at("EffectMiscValue_0"),
    at("EffectBasePointsF"),
    at("SpellID"),
  ];
  const t = new Map<string, string[]>();
  for (const line of lines.slice(1)) {
    const v = line.trim().split(",");
    if (v[aura] !== "332") continue;
    const put = String(Math.round(Number(v[points])));
    // the replaced spell is `EffectMiscValue_0` or, with none, the row's
    // class mask (Stormstream Totem's buff 1267089 — codex 85-tk-L9-T322-1
    // #1): either way the row's buff puts `put` on a button
    if (put === "0" || put === v[misc]) continue;
    t.set(put, [...(t.get(put) ?? []), v[spell]!]);
  }
  return (table = t);
}

/** a refusal this soon after an own cast is the global cooldown's */
const GCD_S = INTENT_GUARD_GCD_S;
/** a refusal of an off-GCD spell this soon after its own cast row is the
 * same key press repeated (scan5 t318's reading) */
const SAME_PRESS_S = 0.5;

function endedByLateOverride(ctx: IRoundCtx): void {
  const owner = ctx.owner as any;
  const table = overrides();
  if (!owner || !table) return;
  const enemies = (ctx.players as any[]).filter(
    (u) => u.reaction !== owner.reaction,
  );
  const enemyIds = new Set(enemies.map((e) => e.id));
  const rs = ctx.rawStreams();
  const summary = analyzePlayerCCAndTrinket(
    owner,
    enemies,
    ctx.legacy as never,
    (ctx.units as any[]).filter((u) => u.ownerId && enemyIds.has(u.ownerId)),
    rs.available ? rs.castFailed : undefined,
  );
  const casts = successesOf(owner);
  const starts = (owner.castStartEvents ?? []) as any[];
  for (const inst of summary.interruptInstances) {
    // ended EARLY: a cast inside `EDGE_MS` of the modelled lock's own end
    // cuts nothing (bdd3f01c r4: a bar begun 2 ms before a 3 s lock's end)
    if (
      inst.lockEndedBySuccessS == null ||
      inst.lockEndedBySuccessS * 1000 >
        inst.lockoutDurationSeconds * 1000 - EDGE_MS
    )
      continue;
    ctx.bump("lockEndedByLateOverride");
    const kickMs = Math.round(ctx.start + inst.atSeconds * 1000);
    const atMs = kickMs + inst.lockEndedBySuccessS * 1000;
    const castFrom = kickedCastStartMs(owner, inst.interruptedSpellId, kickMs);
    // the cut is a SUCCESS or a cast bar's start (codex 85-tk-L9-T322-1 #4)
    for (const c of [...casts, ...starts]) {
      if (Math.abs(tsOf(c) - atMs) > 1) continue;
      const id = String(c.spellId);
      const buffs = table.get(id);
      if (!buffs) continue;
      const buffMs = lastOverrideBuffAppliedMs(owner, buffs, tsOf(c));
      if (buffMs === undefined || buffMs < castFrom) continue;
      ctx.violate(
        "lockEndedByLateOverride",
        nameOf(id, id),
        tsOf(c),
        `${ctx.roundKey}|${owner.id}|${id}|${Math.floor(tsOf(c) / 100)}`,
        `${nameOf(id, id)} [${id}] at ${fmtS((tsOf(c) - ctx.start) / 1000)} ends the ${inst.lockoutDurationSeconds.toFixed(1)}s lock of ${inst.kickSpellName} on ${inst.interruptedSpellName} at +${inst.lockEndedBySuccessS.toFixed(2)}s; its buff went up ${((buffMs - kickMs) / 1000).toFixed(2)}s from the kick`,
      );
    }
  }
}

export function run(ctx: IRoundCtx): void {
  endedByLateOverride(ctx);
  if (!ctx.firstOwnerOfRound) return;
  const failedAll = ctx.rawStreams().castFailed;
  for (const p of ctx.players as any[]) {
    const enemy = new Set(
      (ctx.units as any[])
        .filter((u) => u.reaction !== p.reaction)
        .map((u) => u.id as string),
    );
    const kicks = ((p.actionIn ?? []) as any[]).filter(
      (k) => ev(k) === "SPELL_INTERRUPT" && enemy.has(k.srcUnitId),
    );
    if (kicks.length === 0) continue;
    const allSuccesses = successesOf(p);
    const ogSpent = overgrowthSpentMs(p);
    // the Rejuvenation row an Overgrowth bundle writes is no press (T649)
    const casts = allSuccesses.filter(
      (c) => !isOvergrowthBundleRow(c, allSuccesses, ogSpent),
    );
    const failed = failedAll.filter(
      (f) => f.unitGuid === p.id && NOT_READY_REASONS.has(f.reason),
    );
    for (const k of kicks) {
      const lockedMask = spellSchoolMask(String(k.extraSpellId));
      if (lockedMask === undefined) continue;
      const lockMs =
        kickLockoutSecondsFor(
          String(k.spellId),
          p,
          String(k.extraSpellId),
          tsOf(k),
          (ctx.units as any[]).find((u) => u.id === k.srcUnitId),
        ) * 1000;
      const from = tsOf(k) + EDGE_MS;
      const end = tsOf(k) + lockMs - EDGE_MS;
      if (end <= from) continue;
      const kick = {
        atMs: tsOf(k),
        interruptedSpellId: String(k.extraSpellId),
      };
      const castFrom = kickedCastStartMs(p, kick.interruptedSpellId, kick.atMs);
      const judge = (check: string, id: string, atMs: number, what: string) => {
        const buffs = overrides()?.get(id);
        if (!buffs || atMs <= from || atMs >= end) return;
        const m = spellSchoolMask(id);
        if (m === undefined || !schoolLockedBy(m, lockedMask)) return;
        const buffMs = lastOverrideBuffAppliedMs(p, buffs, atMs);
        const late = buffMs !== undefined && buffMs >= castFrom;
        const kind =
          buffMs === undefined
            ? "buff unseen"
            : !late
              ? "buff before the kicked cast"
              : check === "lockUpgradeOut" &&
                  !isLockLateOverrideCast(p, id, atMs, kick)
                ? UNLISTED
                : "buff after the kicked cast began";
        ctx.bump(check);
        ctx.violate(
          check,
          kind,
          atMs,
          `${ctx.roundKey}|${p.id}|${id}|${Math.round(atMs)}`,
          `${nameOf(id, id)} [${id}] ${what} at ${fmtS((atMs - ctx.start) / 1000)}, +${((atMs - tsOf(k)) / 1000).toFixed(2)}s into a ${(lockMs / 1000).toFixed(1)}s lock of school ${lockedMask} (${nameOf(k.spellId)} on ${nameOf(k.extraSpellId)}, cast from ${((castFrom - tsOf(k)) / 1000).toFixed(2)}s); buff ${buffMs === undefined ? "unseen" : `${((buffMs - tsOf(k)) / 1000).toFixed(2)}s from the kick`}`,
        );
      };
      for (const c of casts) {
        // a Stasis replay of a stored cast is no press (t46's reading too)
        if (isStasisReplayCast(p, String(c.spellId), tsOf(c))) continue;
        // a row another press writes, by the product's own list (Reaper's
        // Toll — codex 85-tk-L9-T322-1d #2), as t46 leaves it out
        if (LOCK_IGNORING_CAST_IDS.has(String(c.spellId))) continue;
        judge("lockUpgradeOut", String(c.spellId), tsOf(c), "went out");
      }
      // only the player's own press on the global cooldown can be what
      // refused the press: not an off-GCD cast, not an automatic row
      // (Crusading Strikes — codex 85-tk-L9-T322-1c #1)
      const own = casts
        .filter(
          (c) =>
            !OFF_GCD_SPELL_IDS.has(String(c.spellId)) &&
            !isNoPlayerPressRow(c, casts),
        )
        .map(tsOf);
      for (const f of failed) {
        const at = ctx.start + f.tSeconds * 1000;
        const id = String(f.spellId);
        // an off-GCD spell's "not ready" is not the global cooldown's
        // (codex 85-tk-L9-T322-1d #1: Heart of the Wild after a Cat Form
        // press); only the key held down on its own cast row is set aside
        if (
          OFF_GCD_SPELL_IDS.has(id)
            ? casts.some(
                (c) =>
                  String(c.spellId) === id &&
                  tsOf(c) <= at &&
                  at - tsOf(c) < SAME_PRESS_S * 1000,
              )
            : own.some((s) => s <= at && at - s < GCD_S * 1000)
        )
          continue;
        judge("lockUpgradeRefused", id, at, "refused");
      }
    }
  }
}
