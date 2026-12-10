/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units) */
/**
 * scan5/t318.ts — ticket T318: a teammate's Lead the Charge (Paladin 469780:
 * "Divine Steed reduces the cooldown of nearby allies' major movement
 * ability by 3 sec") on the cooldown model, both directions. The audit found
 * `back` printed 3–6 s after the observed re-press of Shimmer and Divine
 * Steed (c96dcb74 r1 0:19, 90c01e7f r2 3:26).
 *
 * Every player, every "major movement ability" (Time Spiral's per-class
 * list, `TIME_SPIRAL_FREE_PRESSES`, read as a list only — the candidates,
 * wider than the classes the row is established for, so the classes left
 * out stay counted), on the entry the lines read (`unitCooldownEntry`). The
 * two groups are told apart by the producer's own reading of the teammates'
 * triggers (`allyCooldownTriggersOf`): a press with at least one such
 * trigger in the round before it, and a press with none. A change of the
 * row moves presses between the groups: compare the two groups' sum.
 *
 *  - `moveRepressAllyCharge` / `moveRepressNoAllyCharge`: a press after the
 *    first, not a free one, that the model has impossible with the presses
 *    before it (`cdAvailableAt`, then `cdMaybeAvailableAt`). Kind = the
 *    spell. Checked = the presses judged. The detail lists every Divine
 *    Steed of a talent-holding teammate before the press with the distance
 *    the producer reads (`yardsBetweenAt`), `*` on the ones it counted. A
 *    press the ledger dates only at its latest (`timedAtLatest`: a Sprint
 *    first seen as an aura when the rogue left stealth) proves no gap: the
 *    press is judged again on the dated presses alone (pipeline T425, as
 *    scan5 `t136` and `cooldownRecastScan` read it).
 *  - `moveRefusedAllyCharge` / `moveRefusedNoAllyCharge`: the log owner's
 *    own refusals (only the owner's are logged) of such a spell with a
 *    not-ready reason (`NOT_READY_REASONS`), no own cast success in the
 *    `REJECT_GCD_MS` before it — cast rows of on-GCD spells, and the aura-read
 *    presses of an on-GCD button that writes no cast row
 *    (`NO_CAST_LOG_PRESS_IDS`) — (an off-GCD spell, one not in `ON_GCD_SPELL_IDS`, is set aside
 *    only inside `SAME_PRESS_S` of its own cast row: the key held down), no
 *    own success still inside the button's separate DB2 RecoveryTime, at
 *    an instant the model has the spell certainly back (`cdAvailableAt` on
 *    the presses before, both at the refusal and `REFUSED_SLACK_S` before
 *    it), inside the round (`roundEndMs`). Kind = the spell. Checked = the
 *    refusals judged. Not judged (pipeline T425, GH #248 — the game answers
 *    "not ready" for each, whatever the cooldown): a refusal while a kick
 *    lockout of the spell's school or a control stops the press
 *    (`spellPressBlockingAt`; not a control the spell itself ends,
 *    `breakRemovesCc`), one of an on-GCD spell in the `GCD_S` after
 *    an own SPELL_CAST_START (a cast bar starts the global cooldown and has
 *    no success row yet), and one in the `LANDING_ROW_S` before the row of
 *    the press it repeats, for a button whose cast row is written under
 *    another id when it lands (`SPELL_CANONICAL_IDS`: Heroic Leap 52174).
 */
import {
  INTENT_GUARD_GCD_S,
  NOT_READY_REASONS,
} from "@gladlog/analysis/src/analysis/candidates/shared";
import { NO_CAST_LOG_PRESS_IDS } from "@gladlog/analysis/src/data/auraActivation";
import {
  breakRemovesCc,
  CC_BREAK_CAST_IDS,
} from "@gladlog/analysis/src/data/ccBreakAbilities";
import { ON_GCD_SPELL_IDS } from "@gladlog/analysis/src/data/offGcdGenerated";
import { shortSpellRecoveryMs } from "@gladlog/analysis/src/data/spellEffectData";
import {
  ALLY_CAST_COOLDOWN_REDUCTIONS,
  TIME_SPIRAL_FREE_PRESSES,
} from "@gladlog/analysis/src/data/talentScriptedCooldowns";
import {
  enemySourceIds,
  spellPressBlockingAt,
} from "@gladlog/analysis/src/utils/cannotCastIntervals";
import {
  allyCooldownTriggersOf,
  auraOnlyActivationSeconds,
  canonicalSpellId,
  CD_INSTANT_SLACK_S,
  cdAvailableAt,
  cdMaybeAvailableAt,
  cdSecondsUntilReady,
  type IMajorCooldownInfo,
  playerTalentIdSets,
  readyAfterReductions,
  SPELL_CANONICAL_IDS,
  unitCooldownEntry,
  yardsBetweenAt,
} from "@gladlog/analysis/src/utils/cooldowns";
import { hiddenPressEarliestMs } from "@gladlog/analysis/src/utils/hiddenPress";
import { logInstantOf } from "@gladlog/analysis/src/utils/logEra";
import { roundEndMs } from "@gladlog/analysis/src/utils/roundEnd";

import { REJECT_GCD_MS, REJECT_QUEUED_MS } from "../lib/chargeRecast";
import { type IRoundCtx, nameOf, successesOf, tsOf } from "./ctx";

export const CHECKS = [
  "moveRepressAllyCharge",
  "moveRepressNoAllyCharge",
  "moveRefusedAllyCharge",
  "moveRefusedNoAllyCharge",
] as const;

const LEAD_THE_CHARGE = "469780";
const ROW = ALLY_CAST_COOLDOWN_REDUCTIONS[LEAD_THE_CHARGE]!;
/** a refusal this soon after an own cast is the global cooldown's */
const GCD_S = INTENT_GUARD_GCD_S;
/** the model's return must be at least this far behind the refusal */
const REFUSED_SLACK_S = 1;
/**
 * A refusal of an off-GCD spell this soon after its own cast row is the same
 * key press repeated. Measured on the 605 | 1215 sets: 364 | 515 of the
 * off-GCD refusals the model had "back" sat within 0.5 s of the spell's own
 * row, 10 | 20 between 0.5 and 1.5 s. This heuristic is independent of DB2
 * RecoveryTime, which on charge spells can also explain later refusals.
 */
const SAME_PRESS_S = 0.5;
/**
 * The global cooldown refuses a press only of a spell DB2 puts on it: a
 * SpellCooldowns row with StartRecoveryTime > 0 (`ON_GCD_SPELL_IDS`). A
 * button with no row at all is on none — Chi Torpedo 115008, Roll's
 * replacement on the same charge category 1365, with no StartRecoveryCategory
 * either (GH #248, pipeline T537: 281 of 1,005 Chi Torpedo successes sat
 * inside 0.5 s of an own on-GCD success). Of the scan's targets it is the
 * only one in neither generated set.
 */
const offGcd = (id: string) => !ON_GCD_SPELL_IDS.has(id);
/**
 * How long before its landing row a press of a button logged at the landing
 * can be refused as "not ready": the key repeated in the air. Heroic Leap,
 * 605 | 1215: the 6 | 28 such refusals the model had "back" sat 0.43–0.82 s
 * before the 52174 row.
 */
const LANDING_ROW_S = 1;

/**
 * The earliest an undated press (`timedAtLatest`: its aura first seen in a
 * re-stating batch) can have gone out, seconds into the round: the aura's
 * own REMOVED less the longest the aura runs (`hiddenAuraLifeMs`, the hidden
 * press reader's own length). Undefined when the log has no REMOVED of that
 * application or the aura no length. Codex 85-tk-L1-T425-1 #2 (1215 ba812ef4
 * r1: Sprint seen 11.97 s, off 13.60 s, pressed again 53.80 s — a 60 s
 * cooldown short whenever the first press went out).
 */
function undatedEarliestS(
  u: any,
  auraId: string,
  cast: { timeSeconds: number },
  startMs: number,
): number | undefined {
  const atMs = startMs + cast.timeSeconds * 1000;
  const earliestMs = hiddenPressEarliestMs(u, auraId, atMs);
  return earliestMs === undefined
    ? undefined
    : Math.min(cast.timeSeconds, (earliestMs - startMs) / 1000);
}

/** a single-charge press as it stood before `t`: its override (the final
 * return, every trigger of its cooldown counted) read again with the
 * triggers before `t` only — `cdSecondsUntilReady`'s arithmetic
 * (`readyAfterReductions`). Codex 85-tk-L1-T537-1 #2, 57d013ea r6: Teleport
 * pressed 25.19 s and 48.10 s, a Steed at 48.21 s; the override had the
 * first press back at 48.21 s, inside `cdAvailableAt`'s look-ahead of the
 * second, 3.1 s short without that Steed. */
function withoutReductionsFrom<C extends IMajorCooldownInfo["casts"][number]>(
  cd: IMajorCooldownInfo,
  c: C,
  t: number,
): C {
  if (
    !c.reductions?.some((r) => r.atSeconds >= t) ||
    c.freeRecastOf !== undefined
  )
    return c;
  const earlier = c.reductions.filter((r) => r.atSeconds < t);
  const ready = readyAfterReductions(
    c.timeSeconds +
      (c.baseCooldownSeconds ?? cd.cooldownSeconds) -
      (c.idleCreditSeconds ?? 0),
    earlier,
  );
  return {
    ...c,
    cooldownSecondsOverride: ready - c.timeSeconds,
    reductions: earlier.length ? earlier : undefined,
  };
}

/** the entry as it stood before `t`: its later presses out, and the charge
 * simulation's give-backs from `t` on with them (a Steed 0.25 s after a
 * press is inside `cdAvailableAt`'s look-ahead and must not explain it) */
function before(cd: IMajorCooldownInfo, t: number): IMajorCooldownInfo {
  const keep = (c: { timeSeconds: number }) => c.timeSeconds < t;
  const fx = cd.chargeEffects;
  return {
    ...cd,
    casts: cd.casts.filter(keep).map((c) => withoutReductionsFrom(cd, c, t)),
    ...(cd.sharedCasts ? { sharedCasts: cd.sharedCasts.filter(keep) } : {}),
    ...(fx?.reductions
      ? {
          chargeEffects: {
            ...fx,
            reductions: fx.reductions.filter((r) => r.atSeconds < t),
          },
        }
      : {}),
  };
}

/** every Divine Steed of a teammate holding the talent before `toS`, with
 * the distance the producer reads (`yardsBetweenAt`) — in range or not; the
 * ones the producer counted are marked `*` */
function triggerList(ctx: IRoundCtx, u: any, id: string, toS: number): string {
  const counted = new Set(
    allyCooldownTriggersOf(u, ctx.legacy, id).map((g) => g.atMs),
  );
  return (ctx.players as any[])
    .filter((m) => m.id !== u.id && m.reaction === u.reaction)
    .flatMap((m) =>
      successesOf(m)
        .filter(
          (c) =>
            ROW.triggerCastIds.includes(String(c.spellId)) &&
            (tsOf(c) - ctx.start) / 1000 < toS &&
            playerTalentIdSets(m).talentedSpellIds?.has(LEAD_THE_CHARGE),
        )
        .map((c) => {
          const d = yardsBetweenAt(m, u, tsOf(c));
          return {
            atMs: tsOf(c),
            text: `${((tsOf(c) - ctx.start) / 1000).toFixed(1)}s/${d === undefined ? "?" : d.toFixed(0)}yd${counted.has(tsOf(c)) ? "*" : ""}`,
          };
        }),
    )
    .sort((a, b) => a.atMs - b.atMs)
    .map((x) => x.text)
    .join(" ");
}

export function run(ctx: IRoundCtx): void {
  // movement abilities only: a `notMovement` row (the Mistweaver set's
  // kicks, pipeline T360 codex -1 #4) is not one Lead the Charge reads
  const targets = Object.values(TIME_SPIRAL_FREE_PRESSES)
    .filter((r) => !r.notMovement)
    .flatMap((r) => r.spellIds);
  const groupOf = (u: any, id: string, t: number) =>
    allyCooldownTriggersOf(u, ctx.legacy, id).some(
      (g) => (g.atMs - ctx.start) / 1000 < t,
    )
      ? "AllyCharge"
      : "NoAllyCharge";
  if (ctx.firstOwnerOfRound)
    for (const u of ctx.players as any[]) {
      const seen = new Set<string>();
      for (const id of targets) {
        const cd = unitCooldownEntry(u, ctx.legacy, id);
        if (!cd || seen.has(String(cd.spellId))) continue;
        seen.add(String(cd.spellId));
        for (const [i, c] of cd.casts.entries()) {
          // a press dated only at its latest (an aura first seen in a
          // re-stating batch) has no instant to judge (scan5 t136's reading;
          // codex 85-tk-L1-T425-1 #5: 1215 dac75479 r6, Blink "at 157.50 s")
          if (i === 0 || c.freeRecast || c.timedAtLatest) continue;
          const t = c.timeSeconds;
          const check = `moveRepress${groupOf(u, id, t)}`;
          ctx.bump(check);
          const prior = before(cd, t);
          if (cdAvailableAt(prior, t) || cdMaybeAvailableAt(prior, t)) continue;
          // an undated press went out at or before its entry: the gap from
          // it reads short. Judged with it at the earliest the log allows
          // (`undatedEarliestS`), or without it when the log bounds nothing
          if (prior.casts.some((x) => x.timedAtLatest)) {
            const dated = (x: { timedAtLatest?: true }) => !x.timedAtLatest;
            const casts = prior.casts
              .flatMap((x) => {
                if (!x.timedAtLatest) return [x];
                const s = undatedEarliestS(u, x.pressedId ?? id, x, ctx.start);
                return s === undefined
                  ? []
                  : [{ ...x, timeSeconds: s, timedAtLatest: undefined }];
              })
              .sort((a, b) => a.timeSeconds - b.timeSeconds);
            const view = {
              ...prior,
              casts,
              ...(prior.sharedCasts
                ? { sharedCasts: prior.sharedCasts.filter(dated) }
                : {}),
            };
            if (
              view.casts.length === 0 ||
              cdAvailableAt(view, t) ||
              cdMaybeAvailableAt(view, t)
            )
              continue;
          }
          const last = prior.casts[prior.casts.length - 1]!.timeSeconds;
          ctx.violate(
            check,
            nameOf(id),
            ctx.start + t * 1000,
            `${ctx.roundKey}|${u.id}|${id}|${Math.floor(t)}`,
            `${u.spec} ${nameOf(id)} at ${t.toFixed(2)}s: ${(t - last).toFixed(1)}s after the press before, model ${cd.cooldownSeconds}s x${cd.charges ?? 1}, ${cdSecondsUntilReady(prior, t).toFixed(1)}s short; ally triggers before: ${triggerList(ctx, u, id, t) || "none"}`,
          );
        }
      }
    }
  const owner = ctx.owner as any;
  if (!owner) return;
  const ownRows = successesOf(owner).map((c) => ({
    id: String(c.spellId),
    atMs: tsOf(c),
    s: (tsOf(c) - ctx.start) / 1000,
  }));
  // its casts that start the global cooldown: DB2's on-GCD ones only
  // (`ON_GCD_SPELL_IDS`, cooldownRecastScan's reading) — an off-GCD one
  // starts none (GH #252.B4: Teleport refused twice after Soulburn,
  // 41243fd2 r6), nor a row in neither set
  const roundEnd = roundEndMs(ctx.legacy);
  const own = [
    ...ownRows.filter((r) => ON_GCD_SPELL_IDS.has(r.id)).map((r) => r.s),
    // an on-GCD button whose press writes no cast row, only its aura
    // (`NO_CAST_LOG_PRESS_IDS`, the ledger's own dating of it — codex
    // 85-tk-L1-T590-1 #1: 928f085e r1, Fel Rush refused 366 ms and 511 ms
    // into Rain from Above's global cooldown)
    ...[...NO_CAST_LOG_PRESS_IDS]
      .filter((id) => ON_GCD_SPELL_IDS.has(id))
      .flatMap((id) =>
        auraOnlyActivationSeconds(owner, id, ctx.start, roundEnd),
      ),
  ];
  const ownStarts = ((owner.castStartEvents ?? []) as any[]).map(
    (e) => (tsOf(e) - ctx.start) / 1000,
  );
  const blockingAt = spellPressBlockingAt(
    owner,
    enemySourceIds(
      (ctx.players as any[]).filter((m) => m.reaction !== owner.reaction),
      ctx.units,
    ),
    ctx.units,
    true,
  );
  for (const f of ctx.rawStreams().castFailed) {
    if (f.unitGuid !== owner.id || !NOT_READY_REASONS.has(f.reason)) continue;
    const id = String(f.spellId);
    if (!targets.includes(id)) continue;
    const t = f.tSeconds;
    // a refusal after the round's end (`roundEndMs`, where the ledger stops)
    // is not judged (codex 85-tk-L9-T318-1c #3)
    if (ctx.start + t * 1000 >= roundEnd) continue;
    // Death Charge, Divine Steed and Leap of Faith have a short
    // SpellCooldowns.RecoveryTime even with a spare charge or free recast.
    // Use the failed button's own value and actual success rows. Log spacing
    // does not invalidate a success (e0e45175 r2: two Steeds 743 ms apart).
    const recoveryMs = shortSpellRecoveryMs(id);
    if (recoveryMs !== undefined) {
      const failedAtMs = ctx.start + Math.round(t * 1000);
      const button = canonicalSpellId(id, logInstantOf(owner, failedAtMs));
      if (
        ownRows.some((r) => {
          const elapsedMs = failedAtMs - r.atMs;
          return (
            elapsedMs >= 0 &&
            elapsedMs < recoveryMs &&
            (r.id === id ||
              // A landing/effect alias has no short RecoveryTime of its own.
              (shortSpellRecoveryMs(r.id) !== undefined &&
                canonicalSpellId(r.id, logInstantOf(owner, r.atMs)) === button))
          );
        })
      )
        continue;
    }
    // an off-GCD spell (Shimmer) is not refused by the global cooldown
    if (
      offGcd(id)
        ? ownRows.some((r) => r.id === id && r.s <= t && t - r.s < SAME_PRESS_S)
        : // the recast scan's cutoff (`REJECT_GCD_MS`), not the intent
          // guard's 1.5 s: the refusal row trails the GCD's end
          own.some((s) => s <= t && (t - s) * 1000 < REJECT_GCD_MS)
    )
      continue;
    // the press went out a moment later: the refusal is that press, queued
    // (`REJECT_QUEUED_MS`, cooldownRecastScan's reading — GH #252.B4:
    // 6cc00636 r1, Teleport refused 16 ms and 1 ms before its success,
    // 0.15 s after an off-GCD Medallion)
    if (
      ownRows.some(
        (r) =>
          r.id === id &&
          r.s >= t &&
          r.atMs - (ctx.start + t * 1000) <= REJECT_QUEUED_MS,
      )
    )
      continue;
    // a cast bar starts the global cooldown with no success row yet
    if (!offGcd(id) && ownStarts.some((s) => s <= t && t - s < GCD_S)) continue;
    // the key repeated while the press it repeats is in the air
    if (
      ownRows.some(
        (r) =>
          r.id !== id &&
          SPELL_CANONICAL_IDS[r.id] === id &&
          r.s > t &&
          r.s - t < LANDING_ROW_S,
      )
    )
      continue;
    // a lockout of its school or a control: the press could not go out —
    // but for a control the spell itself ends (`breakRemovesCc`: Blink
    // leaves a stun), which refuses nothing (codex 85-tk-L1-T425-1 #1:
    // cf6c4474 r1, Blink refused 78.76 s under Storm Bolt)
    if (
      blockingAt(id, ctx.start + t * 1000).some(
        (iv) =>
          iv.lockout ||
          iv.disarm ||
          iv.self ||
          !(CC_BREAK_CAST_IDS.has(id) && breakRemovesCc(id, iv.spellId)),
      )
    )
      continue;
    const cd = unitCooldownEntry(owner, ctx.legacy, id);
    if (!cd) continue;
    const prior = before(cd, t);
    if (prior.casts.length === 0) continue;
    const check = `moveRefused${groupOf(owner, id, t)}`;
    ctx.bump(check);
    // `cdAvailableAt` reads `CD_INSTANT_SLACK_S` ahead: take it off too.
    // Back at the margin AND at the refusal: a charge spent inside the
    // margin leaves the spell back a second ago and gone now (codex
    // 85-tk-L9-T318-1c #1: Roll spent 15.00 s, refused 15.63 s)
    if (
      !cdAvailableAt(prior, t - REFUSED_SLACK_S - CD_INSTANT_SLACK_S) ||
      !cdAvailableAt(prior, t - CD_INSTANT_SLACK_S)
    )
      continue;
    const last = prior.casts[prior.casts.length - 1]!.timeSeconds;
    ctx.violate(
      check,
      nameOf(id),
      ctx.start + t * 1000,
      `${ctx.roundKey}|${owner.id}|${id}|${Math.floor(t)}`,
      `${owner.spec} ${nameOf(id)} refused at ${t.toFixed(2)}s (${f.reason}), ${(t - last).toFixed(1)}s after the press before; the model has it back; ally triggers before: ${triggerList(ctx, owner, id, t) || "none"}`,
    );
  }
}
