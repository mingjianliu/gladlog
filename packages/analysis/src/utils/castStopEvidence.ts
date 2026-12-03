/**
 * What tells a cast the unit stopped ITSELF from one something else stopped —
 * the evidence both sides of the "was it a fake" question read:
 *  - `castCancels.ts`: the log owner's own stopped hardcasts (rulings A′17,
 *    A35) and kick-eaten's `stoppedJustBefore` fact;
 *  - `kickAudit.ts`: a channel the kick's target stopped just before the kick
 *    (B-tier B21b, user ruling 2026-10-06 — "the mirror of A35, one
 *    predicate").
 * A leaf module: `castCancels.ts` imports `kickAudit.ts`, so the shared
 * pieces cannot live in either.
 */
import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import { AURA_ONLY_ACTIVATION_IDS } from "../data/auraActivation";
import { spellClassMap } from "../data/drCategories";
import { ccSpellIds, officialSilenceIds } from "../data/spellTags";
import { dropAuraRebroadcasts } from "./auraRebroadcast";

/** A control aura this close to the stop means CC broke the cast. */
export const CANCEL_CC_NEAR_S = 0.3;

/** How close before the next thing (the owner's next cast start that was
 * kicked; an enemy's kick) a self-stopped cast counts as "just before"
 * (user ruling A35, 2026-09-30: 0.5 s; B21b reads the same number for a
 * stopped channel). */
export const STOPPED_JUST_BEFORE_S = 0.5;

/**
 * Enemy displacements that break a cast bar by moving the caster: the
 * official knockback DR family (`drCategories.ts`, DB2 DiminishType 8 since
 * pipeline T503: Thunderstorm 51490, Typhoon 132469, Gorefiend's Grasp
 * 108199, Wing Buffet 357214, Rising Dragon Sweep 460280, …). It holds the
 * daze aura Typhoon leaves, 61391 — the only trace on the victim when the
 * knockback row itself is not logged against them (138e632d @116.9,
 * 141470d0 @344.0) — which a hand entry added here until then.
 *
 * Only LANDED evidence counts (codex review of the triage entry, 10-01): the
 * aura applied on the unit, or damage of one of these ids taken by it. A
 * displacement that MISSED (IMMUNE, MISS) did not move the unit, so a stop
 * next to it is still the unit's own. An aura row that re-states an
 * application is the same landing, not a second one
 * (`displacementApplications`; codex 85-tk-L5-T503-1 #1, counts in
 * scan5/t503 `displacementRowNotEnemyHit`): an APPLIED while the aura is
 * still up from that source, or the REMOVED + APPLIED pair the game
 * re-broadcasts it with (`dropAuraRebroadcasts`).
 */
/** @internal exported for data/curatedIdRegistry (corpus rot scan) */
export const DISPLACEMENT_EVIDENCE_IDS: ReadonlySet<string> = new Set(
  spellClassMap.diminishingReturns.knockback.map((k) => k.spellId),
);

/** The unit's displacement aura applications, each landing once: a
 * re-broadcast pair is dropped, and so is an APPLIED of an aura already up
 * from that source. */
function displacementApplications<
  T extends {
    spellId?: string | null;
    srcUnitId?: string;
    destUnitId?: string;
    timestamp: number;
    logLine: { event: string };
  },
>(auras: readonly T[]): T[] {
  const up = new Set<string>();
  const out: T[] = [];
  for (const a of dropAuraRebroadcasts(auras)) {
    if (!a.spellId || !DISPLACEMENT_EVIDENCE_IDS.has(a.spellId)) continue;
    const key = `${a.spellId}|${a.srcUnitId}`;
    if (a.logLine.event === LogEvent.SPELL_AURA_REMOVED) up.delete(key);
    if (a.logLine.event !== LogEvent.SPELL_AURA_APPLIED) continue;
    if (!up.has(key)) out.push(a);
    up.add(key);
  }
  return out;
}

/**
 * A teammate's pull that moves the caster and so breaks its cast bar: Leap
 * of Faith 73325 (648 casts on the 605, all on an ally — spellIdLists.ts).
 * Like Death Grip it leaves its cast row naming the pulled unit as the
 * evidence. T323 (B-report, 7686e97d r5 2:46): a Polymorph bar stopped 18 ms
 * after a teammate's Leap of Faith on the mage read "not kicked; no
 * control, silence or knockback landed on you then" — a self-stop.
 */
/** @internal exported for data/curatedIdRegistry (corpus rot scan) */
export const ALLY_PULL_IDS: ReadonlySet<string> = new Set(["73325"]);

export const DEATH_GRIP_ID = "49576";
/** A SPELL_MISSED row of the grip sits within this of its cast row. */
export const GRIP_MISS_PAIR_MS = 200;

/** The Death Grips among `rows` that another unit cast at `victim`: a
 * SPELL_CAST_SUCCESS of the grip naming the victim — the grip leaves nothing
 * else on it (no aura, no damage), so the cast row is the evidence — with
 * `missType` when a SPELL_MISSED row of the grip from the same caster sits
 * within `GRIP_MISS_PAIR_MS` (it moved nobody). The one predicate of "a grip
 * landed on the unit": the `[GRIP]` line hands it the opponents' cast rows
 * (`deathGripsOn`), the cast-stop evidence below the victim's own incoming
 * rows (`actionIn`, where the parser mirrors the same rows) — fact9 D11. */
export interface GripOn {
  castMs: number;
  srcUnitId: string;
  missType?: string;
}
export function gripsOn(
  victim: Pick<ICombatUnit, "id" | "missesIn">,
  rows: Iterable<ICombatUnit["spellCastEvents"][number]>,
): GripOn[] {
  const out: GripOn[] = [];
  for (const c of rows) {
    if (c.logLine.event !== LogEvent.SPELL_CAST_SUCCESS) continue;
    if (c.spellId !== DEATH_GRIP_ID || c.destUnitId !== victim.id) continue;
    if (c.srcUnitId === victim.id) continue;
    const castMs = c.logLine.timestamp;
    const miss = (victim.missesIn ?? []).find(
      (m) =>
        m.spellId === DEATH_GRIP_ID &&
        m.srcUnitId === c.srcUnitId &&
        Math.abs(m.timestamp - castMs) <= GRIP_MISS_PAIR_MS,
    );
    out.push({
      castMs,
      srcUnitId: c.srcUnitId,
      ...(miss ? { missType: miss.missType } : {}),
    });
  }
  return out.sort((a, b) => a.castMs - b.castMs);
}

/** The instants (epoch ms) at which something other than the unit could
 * have stopped its cast: a control or silence aura applied on it (`cc`; a
 * silence breaks a cast bar too — codex review 2026-09-26), a landed
 * enemy displacement (`displaced`: aura applied, or damage of the
 * displacement taken — F-K10b), and a landed Death Grip (`gripped`,
 * `gripsOn`: fact9 D11, 1d6eee5f 1:26.609 — a Pyroblast stopped 1 ms before
 * the grip's cast row was counted as the player's own cancel). `gripped` is
 * kept apart from `displaced` because the forced-move readers list a grip
 * under its own name (`forcedMovesInRenderedSpan`). And a teammate's pull
 * (`allyPulled`, `ALLY_PULL_IDS`: its cast row naming the unit, cast by
 * another unit — T323), kept apart because it is no enemy's doing. */
export function forcedStopInstantsMs(
  unit: Pick<ICombatUnit, "auraEvents" | "damageIn"> &
    Partial<Pick<ICombatUnit, "id" | "actionIn" | "missesIn">>,
): {
  cc: number[];
  displaced: number[];
  gripped: number[];
  allyPulled: number[];
} {
  const auras = unit.auraEvents ?? [];
  return {
    allyPulled:
      unit.id === undefined
        ? []
        : (unit.actionIn ?? [])
            .filter(
              (c) =>
                c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
                !!c.spellId &&
                ALLY_PULL_IDS.has(c.spellId) &&
                c.destUnitId === unit.id &&
                c.srcUnitId !== unit.id &&
                // a pull the player was immune to moved nobody: the same
                // pairing as a grip's (`gripsOn`, codex 85-tk-L6-T323-1 #5)
                !(unit.missesIn ?? []).some(
                  (m) =>
                    m.spellId === c.spellId &&
                    m.srcUnitId === c.srcUnitId &&
                    Math.abs(m.timestamp - c.logLine.timestamp) <=
                      GRIP_MISS_PAIR_MS,
                ),
            )
            .map((c) => c.logLine.timestamp),
    gripped:
      unit.id === undefined
        ? []
        : gripsOn({ id: unit.id, missesIn: unit.missesIn }, unit.actionIn ?? [])
            .filter((g) => g.missType === undefined)
            .map((g) => g.castMs),
    cc: auras
      .filter(
        (a) =>
          a.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
          (ccSpellIds.has(a.spellId) || officialSilenceIds.has(a.spellId)),
      )
      .map((a) => a.timestamp),
    displaced: [
      ...displacementApplications(auras),
      ...(unit.damageIn ?? []).filter(
        (d) => !!d.spellId && DISPLACEMENT_EVIDENCE_IDS.has(d.spellId),
      ),
    ].map((e) => e.timestamp),
  };
}

/** Every instant of `forcedStopInstantsMs` — whatever stopped the cast, it
 * was not the unit: the one list the juke tests and the scans that ask
 * "did something else stop it" read, so a new kind of evidence (T323's
 * teammate pull) reaches all of them. */
export function anyForcedStopMs(
  forced: ReturnType<typeof forcedStopInstantsMs>,
): number[] {
  return [
    ...forced.cc,
    ...forced.displaced,
    ...forced.gripped,
    ...forced.allyPulled,
  ];
}

/** Feign Death's cast id, which the log never writes as a SUCCESS. */
const FEIGN_DEATH_CAST_ID = "5384";

/**
 * The instants (epoch ms) `unit` went into Feign Death, off the two rows the
 * log writes for it: `UNIT_DIED … unconscious=1` for every feign, and the
 * Survival Tactics aura (`AURA_ONLY_ACTIVATION_IDS`, the table
 * `FEIGN_DEATH_ABSORB_AURA_IDS` reads) for a hunter with the talent. No
 * reader of cast rows can see one. 91 fact7 files: 456 such UNIT_DIED rows,
 * all on 39 hunters, 28 of them with no aura beside them (fact7 D31).
 */
/** The `UNIT_DIED … unconscious=1` rows of `unit` (epoch ms): every Feign
 * Death writes one, with or without Survival Tactics. */
export function feignDeathUnconsciousMs(
  unit: Pick<ICombatUnit, "unconsciousRecords">,
): number[] {
  return (unit.unconsciousRecords ?? []).map((r) => r.timestamp);
}

/** How far a Feign Death's Survival Tactics APPLIED may sit from its
 * `UNIT_DIED … unconscious=1` row and still be that feign's shield. */
export const FEIGN_TACTICS_PAIR_MS = 1000;

/**
 * The Feign Deaths of `unit` (epoch ms, its `unconscious=1` rows) that put
 * up no Survival Tactics shield — no aura `AURA_ONLY_ACTIVATION_IDS` lists
 * for 5384 APPLIED within `FEIGN_TACTICS_PAIR_MS`: a hunter without the PvP
 * talent (pipeline T324; ruling R40, user 2026-11-14: Feign Death is a
 * defensive). One predicate for the `[ENEMY DEF]` line and its audit
 * (scan5/t65 `feignNoTactics`). 605 (scan5 at 3bf27b642): 81 rows, 27
 * facts, none with a line.
 */
export function feignsWithoutTacticsMs(
  unit: Pick<ICombatUnit, "auraEvents" | "unconsciousRecords">,
): number[] {
  const auras = AURA_ONLY_ACTIVATION_IDS[FEIGN_DEATH_CAST_ID] ?? [];
  const shields = (unit.auraEvents ?? [])
    .filter(
      (a) =>
        a.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
        !!a.spellId &&
        auras.includes(a.spellId),
    )
    .map((a) => a.timestamp);
  return feignDeathUnconsciousMs(unit).filter(
    (ms) => !shields.some((t) => Math.abs(t - ms) <= FEIGN_TACTICS_PAIR_MS),
  );
}

export function feignDeathInstantsMs(
  unit: Pick<ICombatUnit, "auraEvents" | "unconsciousRecords">,
): number[] {
  const auras = AURA_ONLY_ACTIVATION_IDS[FEIGN_DEATH_CAST_ID] ?? [];
  return [
    ...feignDeathUnconsciousMs(unit),
    ...(unit.auraEvents ?? [])
      .filter(
        (a) =>
          a.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
          !!a.spellId &&
          auras.includes(a.spellId),
      )
      .map((a) => a.timestamp),
  ];
}

/**
 * The instants (epoch ms) at which one of `units` pressed something that
 * drops it as a target: a SUCCESS of `dropSpellIds` — the callers pass
 * `TARGETED_CC_DODGE_SPELLS` (Shadowmeld, Transcendence: Transfer;
 * ccTrinketAnalysis.ts, which this module cannot import: a cycle) — and
 * its Feign Deaths (`feignDeathInstantsMs`, no cast row). One list for the
 * two readers of "the cast bar lost its
 * target": `castBarOutcomesOf`'s `dodgeMs` (castCancels.ts) and the kick
 * audit's juke test (kickAudit.ts `openCastOf`, pipeline T194).
 */
export function targetDropInstantsMs(
  units: ReadonlyArray<
    Pick<ICombatUnit, "spellCastEvents" | "unconsciousRecords" | "auraEvents">
  >,
  dropSpellIds: ReadonlySet<string>,
): number[] {
  return units.flatMap((e) => [
    ...(e.spellCastEvents ?? [])
      .filter(
        (c) =>
          c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
          dropSpellIds.has(c.spellId ?? ""),
      )
      .map((c) => c.logLine.timestamp),
    ...feignDeathInstantsMs(e as never),
  ]);
}
