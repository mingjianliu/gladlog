// Offline only. The failure has no reliable target. Keep concurrent facts
// independent: neither a nearby success nor a timer proves the cause.
import {
  dropKeyRepeatRejects,
  INTENT_GUARD_GCD_S,
  NOT_READY_REASONS,
} from "@gladlog/analysis/src/analysis/candidates/shared";
import { schoolLockedBy, spellSchoolMask } from "@gladlog/analysis/src/data/spellSchools";
import { filterRealPresses } from "@gladlog/analysis/src/utils/castPress";
import { controlRestrictsSpell } from "@gladlog/analysis/src/utils/controlLifecycle";
import { spendsSharedChargeOf } from "@gladlog/analysis/src/utils/cooldowns";
import { isAutomaticCastRow } from "@gladlog/analysis/src/utils/pressRow";
import type { CastFailedEvent } from "@gladlog/analysis/src/utils/rawStreams";
import { makeReplayControl } from "@gladlog/analysis/src/utils/replayControl";
import { isSchoolLockableCast } from "@gladlog/analysis/src/utils/spellMechanics";
import { parseLine } from "@gladlog/parser";
import type { AtomicArenaCombat, ICombatUnit } from "@gladlog/parser-compat";

import type { ActionActor } from "./alternatives";
import { feignContext } from "./refusalFeign";
import { refusalPetContext } from "./refusalPet";
import { refusalPoolHistory } from "./refusalPoolHistory";
import { rapidEvidence } from "./refusalRapid";
import { rapidResourceDrops } from "./refusalResources";

type Control = ReturnType<ReturnType<typeof makeReplayControl>>;

export function refusalControl(unit: ICombatUnit, spell: string, before: Control, at: Control) {
  const mask = spellSchoolMask(spell);
  const locks = before.locks.filter(
    (l) =>
      mask !== undefined &&
      isSchoolLockableCast(spell) &&
      schoolLockedBy(mask, l.schoolMask) &&
      at.locks.some(
        (q) =>
          q.id === l.id &&
          q.line === l.line &&
          q.from === l.from &&
          q.schoolMask === l.schoolMask &&
          q.to === l.to,
      ),
  );
  const controls = before.controls
    .filter((c) =>
      at.controls.some(
        (q) => c.id === q.id && c.source === q.source && c.from === q.from && c.fromLine === q.fromLine,
      ),
    )
    .map((c) => ({
      id: c.id,
      line: c.fromLine ?? null,
      from: c.from,
      self: controlRestrictsSpell(c.id, unit, spell, true) ?? null,
      other: controlRestrictsSpell(c.id, unit, spell, false) ?? null,
    }));
  return { locks, controls, cast: before.castEvidence ?? null };
}

// rawLineNumber may be archive-relative. Compare it with segment offsets
// only when the raw row independently matches this actor, spell and time.
function localIndex(combat: AtomicArenaCombat, hit: CastFailedEvent, ms: number) {
  if (!hit.rawLineNumber) return;
  const index = hit.rawLineNumber - 1;
  const text = combat.rawLines?.[index];
  const p = text && parseLine(text);
  if (
    p &&
    p.eventName === "SPELL_CAST_FAILED" &&
    p.timestamp === ms &&
    p.params[0] === hit.unitGuid &&
    String(p.params[8]) === String(hit.spellId)
  )
    return index;
}

// A sibling row is corroborating context, never a debit or a reason
// inferred from the refusal. Restrict it to the current recovery cycle.
export function siblingPress(
  a: Pick<ActionActor, "unit" | "presses">,
  spell: string,
  pre: number,
  previous: number | null,
  seconds: number | undefined,
  index?: number,
) {
  if (previous == null || !seconds || !(seconds > 0 && Number.isFinite(seconds))) return;
  const row = a.presses
    .filter(
      (e) =>
        e.srcUnitId === a.unit.id &&
        e.timestamp === e.logLine.timestamp &&
        e.logLine.lineIndex != null &&
        (index == null || e.logLine.lineIndex < index) &&
        !isAutomaticCastRow(e) &&
        e.timestamp > previous &&
        e.timestamp <= pre &&
        pre - e.timestamp < seconds * 1000 &&
        spendsSharedChargeOf(e, spell, a.unit.spec),
    )
    .at(-1);
  if (row) return { id: row.spellId, ms: row.timestamp, lineIndex: row.logLine.lineIndex };
}

export function refusalSuccesses(
  combat: Pick<AtomicArenaCombat, "startTime" | "units" | "rawLines">,
  a: Pick<ActionActor, "unit" | "presses" | "recorded">,
) {
  const unit = a.unit,
    start = combat.startTime;
  const raw = unit.spellCastEvents.filter(
    (e) => e.srcUnitId === unit.id && e.logLine.event === "SPELL_CAST_SUCCESS" && e.timestamp > start,
  );
  const manual = raw.filter((e) => !isAutomaticCastRow(e));
  const filtered = new Set(filterRealPresses(manual));
  const recorded = new Set(a.recorded);
  const pressed = new Set(a.presses);
  return (hit: CastFailedEvent, ms: number, index: number | undefined) => {
    const spell = String(hit.spellId);
    const near = raw.filter(
      (e) =>
        ms - e.timestamp < INTENT_GUARD_GCD_S * 1000 &&
        (e.timestamp < ms ||
          (e.timestamp === ms &&
            index != null &&
            e.logLine.lineIndex != null &&
            e.logLine.lineIndex < index)) &&
        (index == null || e.logLine.lineIndex == null || e.logLine.lineIndex < index),
    );
    const rapid = new Map(
      near.flatMap((e) => {
        if (filtered.has(e) || pressed.has(e) || isAutomaticCastRow(e)) return [];
        const proof = rapidEvidence(combat, unit, manual, e, ms, index);
        return proof ? [[e, proof] as const] : [];
      }),
    );
    const prior = near.filter((e) => filtered.has(e) || (rapid.has(e) && e.spellId === spell));
    const repeat = !dropKeyRepeatRejects(
      [hit],
      prior.map((e) => ({ spellId: e.spellId, tSeconds: (e.timestamp - start) / 1000 })),
    ).length;
    const nearby = near.map((e) => {
      const resourceDrops = e.spellId === spell && !filtered.has(e) && !pressed.has(e) &&
        !isAutomaticCastRow(e) && !rapid.has(e) && hit.unitGuid === unit.id
        ? rapidResourceDrops(combat, unit, manual, e, ms, index)
        : undefined;
      return {
        ...(resourceDrops && { resourceDrops }),
        id: e.spellId,
        lineIndex: e.logLine.lineIndex ?? null,
        gapMs: ms - e.timestamp,
        ...(rapid.has(e) && { rapid: rapid.get(e) }),
        kind: rapid.has(e)
          ? "rapid-success"
          : isAutomaticCastRow(e)
            ? "automatic"
            : !filtered.has(e)
              ? "copy-or-duplicate"
              : recorded.has(e) && !pressed.has(e)
                ? "invocation"
                : pressed.has(e)
                  ? "press"
                  : "unclassified",
      };
    });
    return { nearby, repeat };
  };
}

function reader(
  combat: AtomicArenaCombat,
  a: ActionActor,
  enemies: ICombatUnit[],
  failures: CastFailedEvent[],
) {
  const unit = a.unit;
  const control = makeReplayControl(combat, unit, enemies, failures);
  const successes = refusalSuccesses(combat, a);
  return (hit: CastFailedEvent, ms: number) => {
    const spell = String(hit.spellId),
      index = localIndex(combat, hit, ms);
    const { nearby, repeat } = successes(hit, ms, index);
    const pre = ms - 1;
    const cd = a.cooldown.ledgerAt(spell, pre, index);
    const activation = feignContext(combat, unit, spell, ms, index);
    const sibling = siblingPress(a, cd.id, pre, cd.lastPressMs, cd.trace?.recoverySeconds, index);
    const poolHistory = repeat ? undefined : refusalPoolHistory(combat, unit, spell, ms, index);
    const petHistory = repeat ? undefined : refusalPetContext(combat, unit, spell, ms, index);
    const gcd = a.gcd(spell, pre, a.clock(pre));
    return {
      nearby,
      repeat,
      gcd: { state: gcd.state, required: gcd.required, code: gcd.code, refs: gcd.refs },
      cooldown: {
        pool: cd.id,
        ...(sibling && { sibling }),
        ...(activation && { activation }),
        ...(poolHistory && { poolHistory }),
        ...(cd.trace?.rateStock && { rateStock: cd.trace.rateStock }),
        ...(cd.trace?.grantContext && { grantContext: cd.trace.grantContext }),
        ...(petHistory && { petHistory }),
        state: cd.state,
        previous: cd.lastPressMs,
        readyMs: cd.readyMs,
        resolved: cd.resolved,
        restored: cd.trace?.restored ?? null,
        ...(cd.packRecovery && { packRecovery: cd.packRecovery }),
      },
      ...refusalControl(unit, spell, control(pre, "live"), control(ms, "live")),
    };
  };
}

export function refusalChecks(
  combat: AtomicArenaCombat,
  actors: Map<string, ActionActor>,
  failures: CastFailedEvent[] | null,
  friends: ICombatUnit[],
  enemies: ICombatUnit[],
  end: number,
) {
  const readers = new Map<string, ReturnType<typeof reader>>();
  const rows = (failures ?? [])
    .map((hit, index) => {
      if (!NOT_READY_REASONS.has(hit.reason)) return null;
      const ms = combat.startTime + Math.round(hit.tSeconds * 1000);
      const actor = hit.unitGuid,
        a = actors.get(actor);
      const identity = {
        index,
        actor,
        spell: String(hit.spellId),
        ms,
        line: hit.rawLineNumber ?? null,
        reason: hit.reason,
      };
      if (!a || ms <= combat.startTime || ms > end)
        return { ...identity, unavailable: !a ? "actor" : "time" };
      let read = readers.get(actor);
      if (!read) {
        read = reader(combat, a, friends.includes(a.unit) ? enemies : friends, failures!);
        readers.set(actor, read);
      }
      return { ...identity, ...read(hit, ms), unavailable: null };
    })
    .filter((row) => row !== null);
  return {
    available: failures !== null,
    total: (failures ?? []).filter((h) => NOT_READY_REASONS.has(h.reason)).length,
    rows,
  };
}
