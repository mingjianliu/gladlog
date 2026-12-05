/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units, auraEvents) */
/**
 * scan5/t460.ts — ticket T460 (GH #255 M1–M3): what the desktop death recap
 * says about a death, read through the renderer's own functions
 * (`deathRecapsOfLegacy` → `deathReasons`, `headlineRecapOfLegacy`) once per
 * round, both sides' deaths. No prompt line is read: the report's headline,
 * the GCD lane notes and the death card are not in the capture.
 *
 *  - `deathNoteExternalGiven` (M1): a "could have given" entry
 *    (`deathReasons(recap).missed`) whose caster's log rows say the external
 *    was given: a SPELL_CAST_SUCCESS of that spell on the victim inside the
 *    last `EXTERNAL_FREE_WINDOW_S` (`cast on the victim`), else the spell's
 *    aura from that caster open on the victim at the death — its last
 *    APPLIED / REFRESH / REMOVED row there is no REMOVED before the death
 *    and is at most `OPEN_AURA_MAX_MS` old (`aura on the victim`). Counted: every such entry.
 *    A third kind, `aura stripped at the death`: that last row is a REMOVED
 *    inside the death's teardown (`teardownOfRemoval`) — the aura was on
 *    through the killing blow. And `effect aura on the victim`: the cast's
 *    effect under another id (`effectAurasOfCast`), from the caster or its
 *    summon, open at the death.
 *  - `deathNoteExternalGate` (M2): a "could have given" entry analysis's
 *    feasibility gate refuses — `givableExternalsAtDeath` over
 *    `externalUnusedInputOf` for that caster, the ledger built here
 *    (`extractMajorCooldowns`) and the round's raw streams, does not hold
 *    the spell (`gate refuses`).
 *    The gate is the reference, not re-derived. Counted: every entry.
 *  - `headlineDeathPlayable` (M3): the headline's death
 *    (`headlineRecapOfLegacy`, no fallback) is after the round's last
 *    playable instant, the capture's own `roundEndAt` (`after the playable
 *    end`). Counted: every round with a headline.
 *  - `finishDeathPlayable`: the header's "finish" death (MatchReport's
 *    `lastDeath`, `finishDeathOfLegacy` over the recaps' deaths) is after
 *    `roundEndAt` (`after the playable end`), or is not the round's deciding
 *    death (`not the deciding death`, user ruling R161, pipeline T521:
 *    analysis's `decidingDeath` — its unit, its instant within 0.1 s).
 *    Counted: every round with a death.
 *  - `finishReplayJump` (measured; branch review 85-tk-L3-T521-1 #1): the
 *    replay's former jump to the death — `finishDeathPick` over its tracks
 *    (as `deriveReplay` builds them: the round as logged, its players with a
 *    sample of finite position, each carrying its first death only) — names another death than the header's finish: the finish's unit
 *    has no track, the finish is not its unit's first death, or another
 *    death. Counted: every round with a finish.
 *  - `headlineDeathOnTrack` (measured): the headline's death is not its
 *    unit's first death, or the unit has no position samples — what the
 *    replay's tracks (first death only, positioned units only) cannot show.
 *  - `deathCounterfactualNotGivable`: a decisive `missed-external`
 *    counterfactual printed on the death card whose external `couldGive`
 *    refuses (`priced, not givable`). Counted: every such counterfactual
 *    the card prints.
 */
import {
  analyzePlayerCCAndTrinket,
  decidingDeath,
  externalUnusedInputOf,
  extractMajorCooldowns,
  finishDeathPick,
  givableExternalsAtDeath,
} from "@gladlog/analysis";
import { EXTERNAL_FREE_WINDOW_S } from "@gladlog/analysis/src/analysis/candidates/death";
import { effectAurasOfCast } from "@gladlog/analysis/src/data/castEffectAuras";
import {
  deathTeardownWindowsMs,
  teardownOfRemoval,
} from "@gladlog/analysis/src/utils/unitDeath";
import { CombatUnitReaction, CombatUnitType } from "@gladlog/parser-compat";

import {
  deathReasons,
  finishDeathOfLegacy,
  headlineRecapOfLegacy,
} from "../../../desktop/src/renderer/src/report/derive/deathReasons";
import { deathRecapsOfLegacy } from "../../../desktop/src/renderer/src/report/derive/deathRecap";
import {
  APPLIED,
  ev,
  fmtS,
  type IRoundCtx,
  REFRESH,
  REMOVED,
  successesOf,
  tsOf,
} from "./ctx";

export const CHECKS = [
  "deathNoteExternalGiven",
  "deathNoteExternalGate",
  "headlineDeathPlayable",
  "deathCounterfactualNotGivable",
  "finishDeathPlayable",
  "headlineDeathOnTrack",
  "finishReplayJump",
] as const;
export const MEASURED_ONLY: ReadonlySet<string> = new Set([
  "headlineDeathOnTrack",
  "finishReplayJump",
]);

/** An open aura row older than this is a lost REMOVED, not an external
 * still up: the longest of these auras lasts 12 s (1215 s1/81 r5: a Pain
 * Suppression "on" for 33 s). */
const OPEN_AURA_MAX_MS = 20_000;

export function run(ctx: IRoundCtx): void {
  if (!ctx.firstOwnerOfRound) return;
  // the round's raw streams, as the report hands them once loaded
  const rawStreams = ctx.rawStreams();
  const recaps = deathRecapsOfLegacy(ctx.legacy, "en", rawStreams);
  if (recaps.length === 0) return;
  const units = ctx.units;
  const players = ctx.players;
  for (const r of recaps) {
    const victim = ctx.legacy.units[r.unitId];
    if (!victim) continue;
    const deathMs = ctx.start + r.deathS * 1000;
    const team = players.filter((p: any) => p.reaction === victim.reaction);
    const enemies = players.filter((p: any) => p.reaction !== victim.reaction);
    for (const h of r.counterfactuals) {
      if (h.source !== "missed-external") continue;
      ctx.bump("deathCounterfactualNotGivable");
      const m = r.missedExternals.find(
        (x) => x.casterName === h.casterName && x.spellId === h.spellId,
      );
      if (!m?.couldGive)
        ctx.violate(
          "deathCounterfactualNotGivable",
          "priced, not givable",
          Math.round(deathMs),
          `${r.unitId}|${Math.round(deathMs)}|${h.casterName}|${h.spellId}`,
          `${h.casterName}'s ${h.spellName} at ${victim.name}'s death ${fmtS(r.deathS)}: priced as decisive (${h.savedPctMaxHp}% of max HP), the gate refuses it`,
        );
    }
    for (const m of deathReasons(r).missed) {
      const caster = team.find((p: any) => p.name === m.casterName);
      if (!caster) continue;
      const factId = `${r.unitId}|${Math.round(deathMs)}|${caster.id}|${m.spellId}`;
      const what = `${m.casterName}'s ${m.spellName} at ${victim.name}'s death ${fmtS(r.deathS)}`;

      ctx.bump("deathNoteExternalGiven");
      const cast = successesOf(caster).find(
        (c: any) =>
          c.spellId === m.spellId &&
          c.destUnitId === victim.id &&
          tsOf(c) >= deathMs - EXTERNAL_FREE_WINDOW_S * 1000 &&
          tsOf(c) <= deathMs,
      );
      let last: any;
      for (const a of (victim.auraEvents ?? []) as any[]) {
        if (a.spellId !== m.spellId || a.srcUnitId !== caster.id) continue;
        if (tsOf(a) >= deathMs) break;
        const e = ev(a);
        if (e === APPLIED || e === REFRESH || e === REMOVED) last = a;
      }
      // the cast's effect under another id, from the caster or its summon
      // (Rallying Cry 97462 → 97463, Spirit Link Totem 98008 → 325174)
      const effects = new Set(effectAurasOfCast(m.spellId));
      let lastEffect: any;
      if (effects.size > 0)
        for (const a of (victim.auraEvents ?? []) as any[]) {
          if (!effects.has(a.spellId)) continue;
          if (
            a.srcUnitId !== caster.id &&
            ctx.legacy.units[a.srcUnitId]?.ownerId !== caster.id
          )
            continue;
          if (tsOf(a) >= deathMs) break;
          const e = ev(a);
          if (e === APPLIED || e === REFRESH || e === REMOVED) lastEffect = a;
        }
      if (
        lastEffect &&
        ev(lastEffect) !== REMOVED &&
        deathMs - tsOf(lastEffect) <= OPEN_AURA_MAX_MS
      )
        ctx.violate(
          "deathNoteExternalGiven",
          "effect aura on the victim",
          Math.round(deathMs),
          `${factId}|effect`,
          `${what}: its effect aura ${lastEffect.spellId} on the victim since ${fmtS((tsOf(lastEffect) - ctx.start) / 1000)}`,
        );
      if (cast)
        ctx.violate(
          "deathNoteExternalGiven",
          "cast on the victim",
          Math.round(deathMs),
          factId,
          `${what}: cast on the victim ${((deathMs - tsOf(cast)) / 1000).toFixed(1)} s before the death`,
        );
      else if (
        last &&
        ev(last) === REMOVED &&
        teardownOfRemoval(
          deathTeardownWindowsMs(victim).filter((w) => w.deathMs === deathMs),
          tsOf(last),
        ) !== undefined
      )
        ctx.violate(
          "deathNoteExternalGiven",
          "aura stripped at the death",
          Math.round(deathMs),
          factId,
          `${what}: its aura from the caster came off the victim ${Math.round(deathMs - tsOf(last))} ms before the UNIT_DIED, inside the death's teardown`,
        );
      else if (
        last &&
        ev(last) !== REMOVED &&
        deathMs - tsOf(last) <= OPEN_AURA_MAX_MS
      )
        ctx.violate(
          "deathNoteExternalGiven",
          "aura on the victim",
          Math.round(deathMs),
          factId,
          `${what}: its aura from the caster on the victim since ${fmtS((tsOf(last) - ctx.start) / 1000)}`,
        );

      ctx.bump("deathNoteExternalGate");
      let givable: boolean;
      try {
        givable = givableExternalsAtDeath(
          externalUnusedInputOf({
            combat: ctx.legacy,
            units,
            start: ctx.start,
            enemies,
            owner: caster,
            victim,
            deathT: r.deathS,
            ownerCds: extractMajorCooldowns(caster, ctx.legacy),
            rawStreams,
            ownerCcInstances: () =>
              analyzePlayerCCAndTrinket(
                caster,
                enemies,
                ctx.legacy,
                units.filter((u: any) =>
                  enemies.some((e: any) => e.id === u.ownerId),
                ),
              ).ccInstances,
          }),
        ).some((g) => g.cd.spellId === m.spellId);
      } catch {
        givable = false;
      }
      if (!givable)
        ctx.violate(
          "deathNoteExternalGate",
          "gate refuses",
          Math.round(deathMs),
          factId,
          `${what}: not ready and free for long enough in the last ${EXTERNAL_FREE_WINDOW_S} s`,
        );
    }
  }
  // the header's "finish" (MatchReport's `lastDeath`, `finishDeathOfLegacy`)
  const finish = finishDeathOfLegacy(
    recaps.map((r) => ({
      t: ctx.start + r.deathS * 1000,
      unitId: r.unitId,
      deathS: r.deathS,
      unitName: r.unitName,
    })),
    ctx.legacy,
  );
  if (finish) {
    ctx.bump("finishDeathPlayable");
    const ms = ctx.start + finish.deathS * 1000;
    // R161 (T521): the finish is the round's deciding death — its unit, at
    // its instant to the printed tenth (analysis's `decidingDeath`)
    const deciding = decidingDeath(ctx.legacy, ctx.players);
    if (ms > ctx.roundEndAt)
      ctx.violate(
        "finishDeathPlayable",
        "after the playable end",
        Math.round(ms),
        `${finish.unitId}|${Math.round(ms)}`,
        `finish ${finish.unitName} ${fmtS(finish.deathS)}, the round was decided at ${fmtS((ctx.roundEndAt - ctx.start) / 1000)}`,
      );
    else if (
      deciding &&
      (finish.unitId !== deciding.unitId || Math.abs(ms - deciding.ms) >= 100)
    ) {
      const du = ctx.legacy.units?.[deciding.unitId];
      ctx.violate(
        "finishDeathPlayable",
        "not the deciding death",
        Math.round(ms),
        `${finish.unitId}|${Math.round(ms)}`,
        `finish ${finish.unitName} ${fmtS(finish.deathS)} (${ctx.legacy.units?.[finish.unitId]?.reaction === du?.reaction ? "same side" : "other side"}), the deciding death ${du?.name ?? deciding.unitId} ${fmtS((deciding.ms - ctx.start) / 1000)}`,
      );
    }
  }
  if (finish) {
    // branch review 85-tk-L3-T521-1 #1: the replay's jump picked over its
    // tracks (`finishDeathPick` over the positioned players, each with its
    // first death) — what it named against the header's finish
    ctx.bump("finishReplayJump");
    // the tracks as `deriveReplay` builds them: the round as logged, its
    // players (kind Player) with at least one sample of finite position, each
    // with its first death (branch review 85-tk-L3-T521-2: the cut round's
    // units, any sample, read both a correct jump as wrong and the reverse)
    const loggedUnits = Object.values(
      (ctx.logged ?? ctx.legacy).units ?? {},
    ) as any[];
    const tracks = loggedUnits
      .filter(
        (u) =>
          u.type === CombatUnitType.Player &&
          ((u.advancedActions ?? []) as any[]).some(
            (a) =>
              Number.isFinite(a.advancedActorPositionX) &&
              Number.isFinite(a.advancedActorPositionY),
          ),
      )
      .map((u) => ({
        unitId: u.id as string,
        deathT: Math.min(
          ...((u.deathRecords ?? []) as any[]).map((d) => d.timestamp),
        ),
      }))
      .filter((tr) => Number.isFinite(tr.deathT));
    const finishMs = ctx.start + finish.deathS * 1000;
    const jump = finishDeathPick(
      tracks,
      (tr) => tr.deathT,
      (tr) => tr.unitId,
      (tr) =>
        ctx.legacy.units[tr.unitId]?.reaction === CombatUnitReaction.Friendly,
      decidingDeath(ctx.legacy, ctx.players),
      ctx.roundEndAt,
    );
    if (
      !jump ||
      jump.unitId !== finish.unitId ||
      Math.abs(jump.deathT - finishMs) >= 100
    ) {
      const ft = tracks.find((tr) => tr.unitId === finish.unitId);
      ctx.violate(
        "finishReplayJump",
        !ft
          ? "no track for the finish's unit"
          : Math.abs(ft.deathT - finishMs) >= 100
            ? "the finish is not its unit's first death"
            : "another death",
        Math.round(finishMs),
        `${finish.unitId}|jump`,
        `finish ${finish.unitName} ${fmtS(finish.deathS)}; the replay's pick over its tracks: ${jump ? `${ctx.legacy.units[jump.unitId]?.name ?? jump.unitId} ${fmtS((jump.deathT - ctx.start) / 1000)}` : "none"}`,
      );
    }
  }
  const head = headlineRecapOfLegacy(recaps, ctx.legacy, false);
  if (head) {
    // what the replay's tracks can show of it: a track carries its unit's
    // first death only, and exists only for a unit with position samples
    ctx.bump("headlineDeathOnTrack");
    const hu = ctx.legacy.units[head.unitId];
    const first = Math.min(
      ...((hu?.deathRecords ?? []) as any[]).map((d) => d.timestamp),
    );
    if (first < ctx.start + head.deathS * 1000 - 1)
      ctx.violate(
        "headlineDeathOnTrack",
        "not the unit's first death",
        Math.round(ctx.start + head.deathS * 1000),
        `${head.unitId}|track`,
        `headline death ${head.unitName} ${fmtS(head.deathS)}, its first death ${fmtS((first - ctx.start) / 1000)}`,
      );
    else if (!(hu?.advancedActions ?? []).length)
      ctx.violate(
        "headlineDeathOnTrack",
        "no position samples",
        Math.round(ctx.start + head.deathS * 1000),
        `${head.unitId}|track`,
        `headline death ${head.unitName} ${fmtS(head.deathS)}: no advanced samples`,
      );
    ctx.bump("headlineDeathPlayable");
    const headMs = ctx.start + head.deathS * 1000;
    if (headMs > ctx.roundEndAt)
      ctx.violate(
        "headlineDeathPlayable",
        "after the playable end",
        Math.round(headMs),
        `${head.unitId}|${Math.round(headMs)}`,
        `headline death ${head.unitName} ${fmtS(head.deathS)}, the round was decided at ${fmtS((ctx.roundEndAt - ctx.start) / 1000)}`,
      );
  }
}
