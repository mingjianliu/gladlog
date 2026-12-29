import type { AtomicArenaCombat, ICombatUnit } from "@gladlog/parser-compat";

import { reflectedLines } from "../context/spellOutcomeLines";
import { getEnglishSpellName } from "../data/spellEffectData";
import { absorbContributionsInWindow } from "../utils/absorbShields";
import { buildAuraIntervals, exhaustedShieldMs } from "../utils/auraIntervals";
import { extractMajorCooldowns } from "../utils/cooldowns";
import { DEFERRAL_SHIELD_DAMAGE_IDS } from "../utils/incomingPressure";
import { roundEndMs } from "../utils/roundEnd";
import {
  burstResponseSpanMs,
  type BurstWindowDecisionPoint,
} from "./burstWindowDecisionPoints";
import type { DecisionEvidence, DecisionObservation } from "./decisionEvidence";
import { LINK_TRANSFER } from "./responseDecisions";
import type { CandidateEvent } from "./types";

export const OBSERVED_PROTECTION = "Observed in the answer window";
/** Shields named in one note, largest absorbed amount first. */
export const PROTECTION_ABSORB_ROWS = 3;
/** Ledger rows of the pressured unit that are neither a damage button nor a
 * control: what `pressed …` lists when the engine did not count the press. */
const OWN_PRESS_TAGS: ReadonlySet<string> = new Set(["Defensive", "Utility"]);

const seconds = (s: number) => s.toFixed(3).replace(/\.?0+$/, "") + "s";

/**
 * What the log shows protecting the pressured unit inside the answer window
 * of a `slow-defensive-response` event, beside the engine's verdict.
 *
 * The verdict (`responded`) counts presses of five kinds, and the corpus
 * reference is built on the same count, so it stays as it is. It says nothing
 * of a shield carried in from before the window, a reflect, a press the
 * ledger files under another tag, or ordinary healing. This lists those as
 * observations. It counts none of them as an answer, removes no candidate and
 * uses the same exact opener and round-end cutoff as the verdict.
 */
export function burstProtectionDecisions(
  combat: AtomicArenaCombat,
  owner: ICombatUnit,
  events: readonly CandidateEvent[],
  points: readonly BurstWindowDecisionPoint[],
  reviewEndAtMs: number,
): DecisionObservation[] {
  const start = combat.startTime;
  const units = Object.values(combat.units ?? {});
  const rel = (ms: number) => seconds(Math.round(ms - start) / 1000);
  const label = (id: string): string => {
    const unit = units.find((u) => u.id === id);
    if (unit?.info) return unit.name;
    const holder = unit?.ownerId ? units.find((u) => u.id === unit.ownerId) : undefined;
    return holder?.info ? `${holder.name}'s pet` : "another unit";
  };
  const notes: DecisionObservation[] = [];
  for (const event of events) {
    if (event.type !== "slow-defensive-response") continue;
    const point = points.find(
      (p) => p.tSec === event.t && p.pressured?.name === event.facts.pressured,
    );
    const target = units.find((u) => u.id === point?.pressured?.unitId);
    if (!point || !target || target.reaction !== owner.reaction) continue;
    // In 3v3 the damage stream can run until a survivor leaves, after first death.
    const cutoff = Math.min(reviewEndAtMs, point.roundDamageEndAtMs ?? Infinity);
    const { w0, w1 } = burstResponseSpanMs(point.tMs, point.leadMs, cutoff);
    if (w1 < w0) continue;
    const within = (ms: number) => ms >= w0 && ms <= w1;
    const parts: string[] = [];
    const evidence: DecisionEvidence[] = [];

    const auras = (target.auraEvents ?? []).length ? buildAuraIntervals(target, combat) : [];
    // A deferral (Time Dilation, Fel Armor …) holds damage back to land
    // later as the unit's own: its absorb rows are signed corrections, not a
    // shield's absorbed amount, and are not listed.
    const shields = absorbContributionsInWindow(target, w0, w1)
      .filter((s) => !(s.spellId in DEFERRAL_SHIELD_DAMAGE_IDS))
      .slice(0, PROTECTION_ABSORB_ROWS);
    for (const shield of shields) {
      const name = getEnglishSpellName(shield.spellId, shield.spellName);
      // Who applied it and when is stated only where one application alone
      // reaches into the window: with two the amount cannot be split between
      // them, and a recurring passive shield has no one application to name.
      const runs = auras.filter((a) =>
        a.spellId === shield.spellId &&
        start + a.fromS * 1000 <= w1 && start + a.toS * 1000 >= w0,
      );
      // …and every absorb row of it in the window falls inside that
      // application's own life: a row outside it came from another one the
      // log does not show. A row that itself names another unit's shield is
      // not this application's either (codex review of c4a4cf824: 40,000
      // from `Other` was summed under the healer's Life Cocoon). Where the
      // builder ended a copied shield at the debit that emptied it
      // (`exhaustedShieldMs`, no REMOVED row), that debit is the life's last
      // row; an end that is only the official-length cap proves nothing
      // about a row at it.
      // The builder's own proof that the debits emptied the shield, asked as
      // the builder asks it — from the application its cap is counted from
      // (`capFromS`; a life joined from two applications keeps the later
      // one's) — and only where the interval really ends at that debit: the
      // builder never lets exhaustion carry an end past the official cap
      // (review of f84326906).
      const exhaustedAt = (r: (typeof runs)[number]) => {
        if (!r.inferredEnd || r.toRow || r.inferredStart || !r.srcUnitId) return undefined;
        const at = exhaustedShieldMs(
          target, target.auraEvents ?? [], shield.spellId, r.srcUnitId,
          Math.round(start + (r.capFromS ?? r.fromS) * 1000), combat.endTime,
        );
        return at === Math.round(start + r.toS * 1000) ? at : undefined;
      };
      const namesAnother = (src: string | undefined, r: (typeof runs)[number]) =>
        !!src && src !== "0000000000000000" && !!r.srcUnitId && src !== r.srcUnitId;
      const rowsOwned = (r: (typeof runs)[number]) =>
        (target.absorbsIn ?? []).every((ev) => {
          const ts = ev.logLine?.timestamp;
          return (
            ev.spellId !== shield.spellId || typeof ts !== "number" || ts < w0 || ts > w1 ||
            (!namesAnother((ev as { srcUnitId?: string }).srcUnitId, r) &&
              ts >= start + r.fromS * 1000 &&
              (ts < start + r.toS * 1000 ||
                (ts === exhaustedAt(r)) ||
                // in the removal's own millisecond: only a row logged before it
                (ts === r.toRow?.ms &&
                  (ev.logLine.lineIndex === undefined || ev.logLine.lineIndex <= r.toRow.lineIndex))))
          );
        });
      const run =
        runs.length === 1 && !runs[0]!.inferredStart && rowsOwned(runs[0]!) ? runs[0] : undefined;
      const fromMs = run ? start + Math.round(run.fromS * 1000) : undefined;
      const toMs = run && !run.inferredEnd ? start + Math.round(run.toS * 1000) : undefined;
      const source = run?.srcUnitId ? label(run.srcUnitId) : undefined;
      const carried = fromMs !== undefined && fromMs < w0;
      const ended = carried && toMs !== undefined && toMs <= w1 ? toMs : undefined;
      evidence.push({
        kind: "absorb", spellId: shield.spellId, recipient: target.name, hp: shield.absorbedAmount,
        ...(source ? { source } : {}),
        ...(carried ? { fromS: (fromMs - start) / 1000 } : {}),
        ...(ended !== undefined ? { toS: (ended - start) / 1000 } : {}),
      });
      const origin = [
        source && `from ${source}`,
        carried && `applied at ${rel(fromMs)}, before this window`,
        ended !== undefined && `gone at ${rel(ended)}`,
      ].filter(Boolean).join(", ");
      parts.push(`${name}${origin ? ` (${origin})` : ""} absorbed ${shield.absorbedAmount} on ${target.name}`);
    }

    // The presses the engine counted, each by its caster, spell and whole
    // second: a teammate's press of the same spell hides nothing here.
    const counted = new Set(
      point.responseCasts
        .filter((c) => c.casterId === target.id)
        .map((c) => `${c.spellId}@${c.tSec}`),
    );
    const aimedAtEnemy = (spellId: string, ms: number) =>
      (target.spellCastEvents ?? []).some((c) =>
        c.srcUnitId === target.id && c.spellId === spellId &&
        Math.round(c.logLine.timestamp) === ms &&
        units.some((u) => u.id === c.destUnitId && u.reaction !== target.reaction),
      );
    const presses = extractMajorCooldowns(target, combat)
      .filter((cd) => OWN_PRESS_TAGS.has(cd.tag))
      .flatMap((cd) => cd.casts
        // A press with no cast row is timed at the latest it can have been:
        // it has no instant to set against the window's bounds. A press on
        // an enemy is no protection of the unit.
        .filter((c) => !c.timedAtLatest)
        .map((c) => ({
          spellId: cd.spellId, name: cd.spellName, ms: start + Math.round(c.timeSeconds * 1000),
          // the second the engine files the press under: floored, unrounded
          sec: Math.floor(c.timeSeconds),
        })))
      .filter((c) => within(c.ms) && !aimedAtEnemy(c.spellId, c.ms))
      .filter((c) => !counted.has(`${c.spellId}@${c.sec}`))
      .sort((a, b) => a.ms - b.ms);
    for (const press of presses) {
      evidence.push({
        kind: "ownPress", spellId: press.spellId, unit: target.name, atS: (press.ms - start) / 1000,
      });
      parts.push(`${target.name} pressed ${press.name} at ${rel(press.ms)}`);
    }

    const endS = (roundEndMs(combat) - start) / 1000;
    for (const line of reflectedLines(units, start, endS)) {
      if (line.reflectorId !== target.id) continue;
      // Only the rows inside the window, each under its own row's spell: a
      // line can join one press's companion spells, and a row outside the
      // window takes neither the others nor its own name with it.
      const kept = line.rowsMs
        .map((ms, i) => ({ ms, name: line.rowSpellNames[i] ?? line.spellName }))
        .filter((r) => within(r.ms))
        .sort((a, b) => a.ms - b.ms);
      if (!kept.length) continue;
      // by name, as the line itself is grouped: one name can stand for
      // several ids, and the rows carry no id of their own
      const names = [...new Set(kept.map((r) => r.name))];
      const caster = label(line.casterId);
      evidence.push({
        kind: "reflect", spellNames: names, caster, reflector: target.name,
        timesS: kept.map((r) => Math.round(r.ms - start) / 1000),
      });
      parts.push(
        `${names.join(" / ")} from ${caster} reflected by ${target.name}` +
        ` at ${[...new Set(kept.map((r) => rel(r.ms)))].join(", ")}` +
        (kept.length > 1 ? ` (${kept.length} reflected rows)` : ""),
      );
    }

    const heals = (target.healIn ?? []).filter((r) =>
      r.destUnitId === target.id && r.spellId !== LINK_TRANSFER &&
      r.effectiveAmount > 0 && within(r.logLine.timestamp),
    );
    if (heals.length) {
      const bySource = new Map<string, { source: string; count: number; hp: number }>();
      for (const r of heals) {
        const source = label(r.srcUnitId);
        const row = bySource.get(source) ?? { source, count: 0, hp: 0 };
        row.count += 1;
        row.hp += r.effectiveAmount;
        bySource.set(source, row);
      }
      const sources = [...bySource.values()].sort((a, b) => b.hp - a.hp || a.source.localeCompare(b.source));
      const hp = sources.reduce((sum, s) => sum + s.hp, 0);
      evidence.push({ kind: "healsLanded", recipient: target.name, count: heals.length, hp, sources });
      parts.push(
        `${heals.length} heal${heals.length === 1 ? "" : "s"} landed on ${target.name} for +${hp} HP ` +
        `(${sources.map((s) => `${s.source} ${s.count} for +${s.hp}`).join(", ")})`,
      );
    }

    if (parts.length)
      notes.push({
        eventId: event.id, evidence,
        note: `${OBSERVED_PROTECTION} (${rel(w0)} to ${rel(w1)}) on ${target.name}, none of it a counted answer — ${parts.join("; ")}`,
      });
  }
  return notes;
}
