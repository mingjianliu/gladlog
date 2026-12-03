/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units) */
/**
 * scan5/t503.ts — ticket T503: the knockback DR category was a hand list of
 * three ids (Thunderstorm 51490, Typhoon 132469, Gorefiend's Grasp 108199)
 * while DB2 SpellCategories.DiminishType 8 (the client's
 * Enum.SpellDiminishCategory AoEKnockback) names 138 at 12.1.5 — Typhoon's
 * 61391, Wing Buffet 357214, Rising Dragon Sweep 460280 among them.
 *
 * DB2 is read from the datagen cache at the product's build
 * (`db2Lines("SpellCategories")`).
 *
 *  - `knockbackAuraNoDr`: an application on a player of an aura whose
 *    DiminishType is 8 that the product does not file under Knockback
 *    (`getDRCategory`). Kinds by spell. Counted: every application of a
 *    DiminishType 8 aura on a player.
 *  - `knockbackFiledNotDb2`: an application on a player of an aura the
 *    product files under Knockback whose DiminishType is not 8 (the reverse
 *    direction: nothing hand-kept is left). Counted: every application of
 *    an aura filed under Knockback.
 *  - `dimBitUnfiled` (measured, an inventory): applications on a player of
 *    an aura whose DiminishType the generator files under no category — bit
 *    2 (taunt, unfiled on purpose, T478), 256, and the values with two bits
 *    set (T478: record-only). Kinds by value and spell.
 *  - `displacementRowNotEnemyHit` (codex 85-tk-L5-T503-1 #1, #2): the rows
 *    the cast-stop reader takes for "an enemy knockback or pull landed on
 *    you" — a DiminishType 8 aura applied on a player, or damage of such an
 *    id taken by it — that are not an enemy's displacement landing: the
 *    source is the player or on the player's side (`same side`), the damage
 *    row is a periodic tick (`periodic tick`), or the aura row re-states an
 *    application: already up from that source, no REMOVED between (`re-sent
 *    aura`), or the APPLIED of a REMOVED + APPLIED pair inside the
 *    re-broadcast gap (`re-broadcast pair`, `auraRebroadcastGapMs`) — and
 *    that the reader does take (its instant is in
 *    `forcedStopInstantsMs().displaced` more times than rows that are an
 *    enemy's landing account for). Kinds by reason and spell. Counted:
 *    every such evidence row.
 *
 * The two filing checks are model gaps (`MODEL_GAP`): they compare DB2 with
 * `getDRCategory` and read no rendered line (codex -1 #3).
 */
import { auraRebroadcastGapMs } from "@gladlog/analysis/src/utils/auraRebroadcast";
import { forcedStopInstantsMs } from "@gladlog/analysis/src/utils/castStopEvidence";
import { getDRCategory } from "@gladlog/analysis/src/utils/drAnalysis";
import { getUnitReaction, LogEvent } from "@gladlog/parser-compat";

import { APPLIED, ev, type IRoundCtx, nameOf, REMOVED, tsOf } from "./ctx";
import { db2Lines } from "./db2Cache";

export const CHECKS = [
  "knockbackAuraNoDr",
  "knockbackFiledNotDb2",
  "dimBitUnfiled",
  "displacementRowNotEnemyHit",
] as const;
export const MEASURED_ONLY: ReadonlySet<string> = new Set(["dimBitUnfiled"]);
export const MODEL_GAP: ReadonlySet<string> = new Set([
  "knockbackAuraNoDr",
  "knockbackFiledNotDb2",
]);
export const DB2_TABLES = {
  displacementRowNotEnemyHit: ["SpellCategories"],
  knockbackAuraNoDr: ["SpellCategories"],
  knockbackFiledNotDb2: ["SpellCategories"],
  dimBitUnfiled: ["SpellCategories"],
} as const;

const KNOCKBACK_BIT = 8;
/** the values `genDrCategories.ts` files */
const FILED = new Set([1, 4, 8, 16, 32, 64, 128]);

let dim: Map<string, number> | undefined;
/** spell id → DiminishType (DifficultyID 0, first row, non-zero) */
function dimTypes(): Map<string, number> {
  if (dim) return dim;
  dim = new Map();
  const lines = db2Lines("SpellCategories");
  if (!lines) return dim;
  const head = lines[0]!.split(",");
  const [iSpell, iDiff, iDim] = ["SpellID", "DifficultyID", "DiminishType"].map(
    (c) => head.indexOf(c),
  );
  const seen = new Set<string>();
  for (const l of lines.slice(1)) {
    const f = l.split(",");
    const id = f[iSpell!];
    if (!id || f[iDiff!] !== "0" || seen.has(id)) continue;
    seen.add(id);
    const v = Number(f[iDim!]);
    if (v > 0) dim.set(id, v);
  }
  return dim;
}

export function run(ctx: IRoundCtx): void {
  if (!ctx.firstOwnerOfRound) return;
  const types = dimTypes();
  for (const u of ctx.players) {
    for (const a of (u.auraEvents ?? []) as any[]) {
      if (ev(a) !== APPLIED || a.destUnitId !== u.id) continue;
      const id = String(a.spellId);
      const v = types.get(id);
      const filed = getDRCategory(id);
      const at = Math.round(tsOf(a));
      const fact = `${u.id}|${a.srcUnitId}|${id}|${at}`;
      const detail = `${nameOf(id)} ${id} (DiminishType ${v ?? 0}, filed ${filed}) on ${u.name} at ${((tsOf(a) - ctx.start) / 1000).toFixed(3)} s from ${a.srcUnitName ?? a.srcUnitId}`;
      if (v === KNOCKBACK_BIT) {
        ctx.bump("knockbackAuraNoDr");
        if (filed !== "Knockback")
          ctx.violate(
            "knockbackAuraNoDr",
            `${nameOf(id)} ${id}`,
            at,
            fact,
            detail,
          );
      }
      if (filed === "Knockback") {
        ctx.bump("knockbackFiledNotDb2");
        if (v !== KNOCKBACK_BIT)
          ctx.violate(
            "knockbackFiledNotDb2",
            `${nameOf(id)} ${id}`,
            at,
            fact,
            detail,
          );
      }
      if (v !== undefined && !FILED.has(v)) {
        ctx.bump("dimBitUnfiled");
        ctx.violate(
          "dimBitUnfiled",
          `DiminishType ${v}: ${nameOf(id)} ${id}`,
          at,
          fact,
          detail,
        );
      }
    }
    // the rows the cast-stop reader takes as a landed enemy displacement
    const sameSide = (e: any): boolean =>
      e.srcUnitId === u.id ||
      getUnitReaction(e.srcUnitFlags) === getUnitReaction(e.destUnitFlags);
    const up = new Set<string>();
    /** key → the REMOVED rows not yet paired with an APPLIED */
    const removedAt = new Map<string, number[]>();
    const rows: Array<{ e: any; why: string | undefined }> = [];
    for (const a of (u.auraEvents ?? []) as any[]) {
      const id = String(a.spellId);
      if (types.get(id) !== KNOCKBACK_BIT || a.destUnitId !== u.id) continue;
      const key = `${id}|${a.srcUnitId}`;
      if (ev(a) === REMOVED) {
        removedAt.set(key, [...(removedAt.get(key) ?? []), a.timestamp]);
        continue;
      }
      if (ev(a) !== APPLIED) continue;
      // a REMOVED no older than the gap is this APPLIED's other half: the
      // aura never ended; any other REMOVED before it did end it
      const pending = removedAt.get(key) ?? [];
      const pair = pending.findIndex(
        (t) =>
          a.timestamp >= t && a.timestamp - t <= auraRebroadcastGapMs(id),
      );
      const wasUp = up.has(key);
      if (pair >= 0) pending.splice(pair, 1);
      const ended = pending.length > 0;
      removedAt.set(key, []);
      rows.push({
        e: a,
        why: sameSide(a)
          ? "same side"
          : wasUp && pair >= 0
            ? "re-broadcast pair"
            : wasUp && !ended
              ? "re-sent aura"
              : undefined,
      });
      up.add(key);
    }
    for (const d of (u.damageIn ?? []) as any[]) {
      if (types.get(String(d.spellId)) !== KNOCKBACK_BIT) continue;
      rows.push({
        e: d,
        why: sameSide(d)
          ? "same side"
          : ev(d) === (LogEvent.SPELL_PERIODIC_DAMAGE as string)
            ? "periodic tick"
            : undefined,
      });
    }
    // what the reader takes, by instant, less the true landings
    const taken = new Map<number, number>();
    for (const t of forcedStopInstantsMs(u).displaced)
      taken.set(t, (taken.get(t) ?? 0) + 1);
    for (const { e, why } of rows)
      if (!why) taken.set(e.timestamp, (taken.get(e.timestamp) ?? 0) - 1);
    for (const { e, why } of rows) {
      ctx.bump("displacementRowNotEnemyHit");
      if (!why || (taken.get(e.timestamp) ?? 0) <= 0) continue;
      taken.set(e.timestamp, taken.get(e.timestamp)! - 1);
      const id = String(e.spellId);
      const at = Math.round(tsOf(e));
      ctx.violate(
        "displacementRowNotEnemyHit",
        `${why}: ${nameOf(id)} ${id}`,
        at,
        `${u.id}|${e.srcUnitId}|${id}|${ev(e)}|${at}`,
        `${nameOf(id)} ${id} ${ev(e)} on ${u.name} at ${((tsOf(e) - ctx.start) / 1000).toFixed(3)} s from ${e.srcUnitName ?? e.srcUnitId}`,
      );
    }
  }
}
