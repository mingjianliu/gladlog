/**
 * castEffectAuras.ts — the ONE cast → effect-aura table (triage 2026-09-29,
 * CROSS-THEME G3; ruling A10 = both, 2026-09-30: "DB2 datagen nominates, the
 * corpus verifies").
 *
 * A logged cast id is often not the id of the aura the cast leaves: Storm Bolt
 * 107570 stuns with 132169 (and its IMMUNE miss is logged under 132169),
 * Freezing Trap 187650 traps with 3355 — or 203337 under Diamond Ice — Solar
 * Beam 78675 silences with 81261, Maim 22570 stuns with 203123. Readers keyed
 * on the cast id saw "no effect", "landed", "Full DR" or "no CC" where the log
 * says otherwise.
 *
 * Source: `castEffectAuraGenerated.json`, written by
 * `packages/eval/scripts/castEffectAuraScan.ts --emit` from the DB2
 * nominations of `scripts/datagen/genCastEffectNominations.ts` (same
 * SpellName or EffectTriggerSpell chain → an aura-bearing spell). A pair is in
 * the table only when the corpus shows the cast's caster (or its summon)
 * applying that aura after the cast — the rule and counts are in the file's
 * `meta` and per row. Multi-valued on purpose (Freezing Trap → 3355 and
 * 203337; Binding Shot → its stun and its tether).
 *
 * This replaced the hand list `CC_CAST_EFFECT_AURA` (drAnalysis.ts, 14 rows,
 * single-valued); every one of those rows is in the generated table
 * (`test/castEffectAuras.test.ts` pins them), and the single-valued readers go
 * through `drEffectAuraOfCast` (utils/drAnalysis.ts: the most-applied effect
 * aura with an official DR category). Registered in `curatedIdRegistry.ts`; re-run
 * both stages at a season refresh (docs/commands/update-wow-data.md).
 */
import { LogEvent } from "@gladlog/parser-compat";

import generated from "./castEffectAuraGenerated.json";
import nominations from "./castEffectNominationsGenerated.json";
import { CONTROL_RULED_OUT_AURA_IDS } from "./controlRuledOut";

/** A cast row and the REFRESH it makes share a millisecond or so. */
export const PRESS_REFRESH_PAIR_MS = 20;

interface Row {
  aura: string;
  casts: number;
  hits: number;
  via?: string;
}

/** The generated rows a reader sees: a control aura a user ruling left out
 * of the controls (`CONTROL_RULED_OUT_AURA_IDS`: Earthquake 77505 R48,
 * Intimidation 1258508 R76) is no effect of its cast for any reader. The
 * 12.1.7 re-emit (pipeline T586) verified 19577 → 1258508 and 61882 / 462620
 * → 77505; read as the press's effect, Intimidation's 1258508 IMMUNE on a
 * bystander became the press's refusal while its stun 24394 landed (codex
 * 85-tk-L13-T586-1, 792e9cd7 r6 0:42.493). The table file keeps the rows. */
const generatedCasts: Record<string, Row[]> = Object.fromEntries(
  Object.entries(
    (generated as unknown as { casts: Record<string, Row[]> }).casts,
  ).map(([cast, rows]) => [
    cast,
    rows.filter((r) => !CONTROL_RULED_OUT_AURA_IDS.has(r.aura)),
  ]),
);

const byCast = new Map<string, readonly string[]>();
const byAura = new Map<string, string[]>();
for (const [cast, rows] of Object.entries(generatedCasts)) {
  if (rows.length === 0) continue;
  // most-applied first: the single-valued readers take the head
  const auras = [...rows].sort((a, b) => b.hits - a.hits).map((r) => r.aura);
  byCast.set(cast, auras);
  for (const a of auras) {
    if (!byAura.has(a)) byAura.set(a, []);
    byAura.get(a)!.push(cast);
  }
}

const NONE: readonly string[] = [];

/** WO3 Part 2 (r1008-151): the effect auras of a cast that DB2 chains to it
 * through `EffectTriggerSpell` (`via` holds "trigger") and the corpus shows on
 * ≥ 90 % of its casts — the aura the cast's effect actually lives on
 * (Summon Infernal 1122 → 111685, 560 / 562). */
export function triggeredEffectAurasOfCast(
  castSpellId: string,
): readonly string[] {
  const rows = generatedCasts[castSpellId];
  return (rows ?? [])
    .filter((r) => r.via?.includes("trigger") && r.hits >= 0.9 * r.casts)
    .map((r) => r.aura);
}

/** The aura ids the log shows this cast applying, most-applied first; empty
 * for a cast whose aura carries its own id (or no aura). */
export function effectAurasOfCast(castSpellId: string): readonly string[] {
  return byCast.get(castSpellId) ?? NONE;
}

/** The casts whose effect this aura is (the inverse view). */
export function castsOfEffectAura(auraSpellId: string): readonly string[] {
  return byAura.get(auraSpellId) ?? NONE;
}

/** fact2 C10 (2026-10-20): an effect aura is the cast's OWN effect under
 * another id — the buff the cooldown runs as, not a side effect — when DB2
 * nominates it by the cast's own name (`via` holds "name") and the corpus
 * shows it after at least this share of the cast's casts. 1,814 files: Blur
 * 1,663 / 1,665, Fortifying Brew 562 / 563, Rallying Cry 969 / 969, Spirit
 * Link Totem 476 / 478, Alter Time 2,337 / 2,337, Colossus Smash 4,223 /
 * 4,254, Kingsbane 2,156 / 2,224. It leaves out what is not the cooldown
 * itself: Aura Mastery's immunity variant 317929 (63 / 1,164 — the
 * concentration-aura branch, no mitigation), Unending Resolve's Aura of
 * Enfeeblement 449587 (by trigger, 154 / 795), Infernal Awakening's stun
 * 22703 (by trigger), a Force of Nature treant buff 205644 (69 / 1,185). */
export const OWN_EFFECT_MIN_HIT_SHARE = 0.9;

const ownByAura = new Map<string, string[]>();
for (const [cast, rows] of Object.entries(generatedCasts)) {
  for (const r of rows) {
    if (!r.via?.includes("name")) continue;
    if (r.casts <= 0 || r.hits < OWN_EFFECT_MIN_HIT_SHARE * r.casts) continue;
    if (!ownByAura.has(r.aura)) ownByAura.set(r.aura, []);
    ownByAura.get(r.aura)!.push(cast);
  }
}

/** The auras that are this cast's OWN effect under another id
 * (`OWN_EFFECT_MIN_HIT_SHARE`), most-applied first — the forward view of
 * `castsOwningEffectAura`. */
export function ownEffectAurasOfCast(castSpellId: string): readonly string[] {
  return effectAurasOfCast(castSpellId).filter((a) =>
    castsOwningEffectAura(a).includes(castSpellId),
  );
}

/** The casts whose OWN effect this aura is (`OWN_EFFECT_MIN_HIT_SHARE`). */
export function castsOwningEffectAura(auraSpellId: string): readonly string[] {
  return ownByAura.get(auraSpellId) ?? NONE;
}

/** fact2 C10: the key a CAST-keyed table knows this AURA by — the aura's own
 * id when the table has it, else the cast whose own effect it is
 * (`castsOwningEffectAura`) when the table has that. The one resolution for
 * every reader that holds an aura id and asks a table keyed by casts
 * (`MITIGATION_TABLE`, the defensive lists, the offensive-cooldown table):
 * Alter Time is pressed as 342245 and runs as 342246, Rallying Cry 97462 as
 * 97463, Colossus Smash 167105 as 208086. Undefined = the table knows
 * neither. */
export function castKeyOfAura(
  auraSpellId: string,
  isKey: (id: string) => boolean,
): string | undefined {
  if (isKey(auraSpellId)) return auraSpellId;
  return castsOwningEffectAura(auraSpellId).find(isKey);
}

/** Every [own-effect aura, cast] pair whose cast `isKey` admits and whose aura
 * it does not — the derived form of the hand map a cast-keyed table used to
 * carry beside it (`SELF_WALL_AURA_TO_CAST_ID`). */
export function ownEffectAurasKeyedBy(
  isKey: (id: string) => boolean,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [aura, casts] of ownByAura) {
    if (isKey(aura)) continue;
    const cast = casts.find(isKey);
    if (cast !== undefined) out[aura] = cast;
  }
  return out;
}

/** The cast's own id and every effect aura it applies — "is this aura / miss
 * this cast's?" in one set. */
export function castAndEffectIds(castSpellId: string): ReadonlySet<string> {
  return new Set([castSpellId, ...effectAurasOfCast(castSpellId)]);
}

/**
 * Failed rows of one instant with no cast in the log, by their distinct spell
 * ids: which of them are one cast's (`castAndEffectIds`)? Every group returned
 * is carried WHOLE by some one cast, and the split does not depend on the
 * order of the ids. Each cast is asked which of these ids it carries; only
 * the largest answers count (one inside another says nothing more). An id in
 * exactly one of them goes with the others that are in that one alone. An id
 * in two — Intimidation's stun 24394 beside both 19577 and 474421, which
 * know nothing of each other — could be either cast's, and stands alone.
 */
export function idsByOneCast(ids: readonly string[]): string[][] {
  const answers = [
    ...new Set(ids.flatMap((id) => [id, ...castsOfEffectAura(id)])),
  ]
    .map((cast) => castAndEffectIds(cast))
    .map((carried) => ids.filter((id) => carried.has(id)));
  const largest = new Map(
    answers
      .filter(
        (a) =>
          !answers.some(
            (b) => b.length > a.length && a.every((id) => b.includes(id)),
          ),
      )
      .map((a) => [a.join("|"), a] as const),
  );
  const groups = new Map<string, string[]>();
  for (const id of ids) {
    const homes = [...largest].filter(([, a]) => a.includes(id));
    const key = homes.length === 1 ? homes[0]![0] : `alone|${id}`;
    groups.set(key, [...(groups.get(key) ?? []), id]);
  }
  return [...groups.values()];
}

/**
 * GH #184 part B (user ruling 2026-11-05, option A): a cooldown whose effect
 * runs on a TALENT's aura of another name, which no DB2 name / trigger chain
 * links to the cast — the generated table cannot nominate it. Divine Toll
 * 375576 → Divine Resonance 1266308 (Retribution: "Your next $w1 Judgments
 * casts again at $w2% effectiveness", 30 s, ends as the Judgments consume
 * it). 150 files of the 605 set: 248 Retribution presses, 173 applications,
 * every one on a Retribution paladin, median 13.5 s. Read only for the
 * effect span of a press (`effectSpanIdsOfCast` → the offensive window's
 * observed end); a press with no such aura logged has no span — DB2 gives
 * the cast no length. Registered in `curatedIdRegistry.ts`.
 */
export const TALENT_EFFECT_AURAS_OF_CAST: Readonly<
  Record<string, readonly string[]>
> = {
  "375576": ["1266308"],
};

/** The casts whose effect runs on this TALENT aura
 * (`TALENT_EFFECT_AURAS_OF_CAST`, reversed): Divine Resonance 1266308 →
 * Divine Toll. The aura readers' half of the table (pipeline T155). */
export function castsOfTalentEffectAura(
  auraSpellId: string,
): readonly string[] {
  return TALENT_CASTS_BY_AURA.get(auraSpellId) ?? NONE;
}
const TALENT_CASTS_BY_AURA: ReadonlyMap<string, readonly string[]> = (() => {
  const m = new Map<string, string[]>();
  for (const [cast, auras] of Object.entries(TALENT_EFFECT_AURAS_OF_CAST))
    for (const a of auras) m.set(a, [...(m.get(a) ?? []), cast]);
  return m;
})();

/** `castAndEffectIds` plus the talent aura a press's effect may run on
 * (`TALENT_EFFECT_AURAS_OF_CAST`) — the ids an offensive press's observed
 * span reads, and nothing else (misses, control and dispel readers keep
 * `castAndEffectIds`). */
export function effectSpanIdsOfCast(castSpellId: string): ReadonlySet<string> {
  return new Set([
    ...castAndEffectIds(castSpellId),
    ...(TALENT_EFFECT_AURAS_OF_CAST[castSpellId] ?? []),
  ]);
}

/** Does `auraOrMissSpellId` belong to a cast of `castSpellId` — the same id,
 * or one of its effect auras. */
export function isCastOrEffect(
  castSpellId: string,
  auraOrMissSpellId: string,
): boolean {
  return (
    auraOrMissSpellId === castSpellId ||
    effectAurasOfCast(castSpellId).includes(auraOrMissSpellId)
  );
}

/** How close to a re-sent APPLIED its source's cast of the aura is logged
 * for the APPLIED to be a new press (the 1 s radius `buildAuraIntervals`
 * reads a re-APPLIED with no REMOVED between by). */
export const REAPPLY_PRESS_PAIR_MS = 1000;

/**
 * Did the source log a cast of `auraId` (the id or a cast whose effect aura
 * it is — Fear 5782 applies 118699) within `REAPPLY_PRESS_PAIR_MS` of
 * `atMs`? An APPLIED of an aura still up, with no REMOVED between, is a new
 * press when it did (the earlier copy's REMOVED was lost) and the same aura
 * re-sent when it did not. The one reading of that split:
 * `buildAuraIntervals`, the set-bonus walk's run (`ownAuraRuns`) and the
 * per-app lifetimes (codex 85-tk-A-T18-2b #1).
 */
export function sourcePressedAuraNear(
  casts: ReadonlyArray<{
    spellId?: string | null;
    logLine: { timestamp: number };
  }>,
  auraId: string,
  atMs: number,
): boolean {
  return casts.some(
    (c) =>
      !!c.spellId &&
      isCastOrEffect(c.spellId, auraId) &&
      Math.abs(c.logLine.timestamp - atMs) <= REAPPLY_PRESS_PAIR_MS,
  );
}

/** How far around a press an aura of its name still belongs to that press:
 * from `PRESS_EFFECT_AURA_LEAD_MS` before it to `PRESS_EFFECT_AURA_LAG_MS`
 * after it (fact7 class 3, enemyCDs `pressEffectEndSeconds`; T193's carry cut
 * below reads the same window). */
export const PRESS_EFFECT_AURA_LEAD_MS = 1000;
export const PRESS_EFFECT_AURA_LAG_MS = 2000;

/**
 * pipeline T193 (B269, codex 80-WSL-BW57-12 #1): the press an APPLIED at
 * `atMs` stands for — the source's latest SUCCESS of `auraId` (the id or a
 * cast whose effect aura it is) on the holder `holderId`, after an open run's
 * anchor `afterMs` (its last APPLIED / REFRESH / DOSE), at or before `atMs`
 * and at most `PRESS_EFFECT_AURA_LAG_MS` before it, the window the press
 * facts pair a press with its aura in; undefined with none. Past the run's
 * official length, its ticks carry it only up to that press: what ticks
 * after it is the new copy. The Hunt is cast at 100 s, its new copy ticks at
 * 101.599 s and is APPLIED at 101.600 s — 1.6 s after the cast, beyond
 * `REAPPLY_PRESS_PAIR_MS` — and that tick read as the old run (applied at
 * 10.4 s, REMOVED lost) still going. A press the APPLIED does not pair with
 * cuts nothing: Outbreak re-presses Virulent Plague with no REFRESH row and
 * its ticks run on (54c07981 r6: Outbreaks at 34.1, 47.8 and 92.9 s, the
 * re-stated APPLIED at 107.5 s), and one on another unit is not this run's.
 */
export function sourcePressOfApplied(
  casts: ReadonlyArray<{
    spellId?: string | null;
    destUnitId?: string;
    logLine: { timestamp: number; event?: string };
  }>,
  auraId: string,
  holderId: string | undefined,
  afterMs: number,
  atMs: number,
): number | undefined {
  let latest: number | undefined;
  for (const c of casts) {
    const ms = c.logLine.timestamp;
    if (
      c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
      !!holderId &&
      c.destUnitId === holderId &&
      !!c.spellId &&
      isCastOrEffect(c.spellId, auraId) &&
      // the run's own press may be its anchor (a re-stated APPLIED opens at
      // its press, `restatedPressS`), read back from round seconds
      ms - afterMs > 1e-3 &&
      ms <= atMs &&
      atMs - ms <= PRESS_EFFECT_AURA_LAG_MS &&
      (latest === undefined || ms > latest)
    )
      latest = ms;
  }
  return latest;
}

/** Every [cast, effect aura] pair of the table — for the readers that build
 * a set of cast ids from a set of effect auras. */
export function castEffectPairs(): ReadonlyArray<readonly [string, string]> {
  const out: Array<readonly [string, string]> = [];
  for (const [cast, auras] of byCast)
    for (const a of auras) out.push([cast, a]);
  return out;
}

/** Is this CAST in an aura-keyed id set — by its own id or one of its effect
 * auras? For a set built from aura ids (`ccSpellIds` lists Song of Chi-Ji by
 * its disorient 198909, Lightning Lasso by its stun 305485) read with a cast
 * id (res-readiness F-C23). */
export function castInAuraSet(
  castSpellId: string,
  auraIds: ReadonlySet<string>,
): boolean {
  return (
    auraIds.has(castSpellId) ||
    effectAurasOfCast(castSpellId).some((a) => auraIds.has(a))
  );
}

/** The share of this cast's logged casts after which its caster applied the
 * aura (the generated row's `hits / casts`); undefined when the pair is not in
 * the table. */
export function effectAuraHitShare(
  castSpellId: string,
  auraSpellId: string,
): number | undefined {
  const row = generatedCasts[castSpellId]?.find((r) => r.aura === auraSpellId);
  return row && row.casts > 0 ? row.hits / row.casts : undefined;
}

/** Did DB2 nominate this pair by the cast's own name (`via` holds "name")
 * — the aura is that spell's own effect, not a triggered spell of another
 * name. False when the pair is not in the table. */
export function effectAuraViaName(
  castSpellId: string,
  auraSpellId: string,
): boolean {
  return !!generatedCasts[castSpellId]
    ?.find((r) => r.aura === auraSpellId)
    ?.via?.includes("name");
}

/** The aura ids DB2 nominates as a cast's effect (same SpellName or an
 * EffectTriggerSpell chain — `genCastEffectNominations.ts`), whether or not
 * the corpus ever logged them: the official reading for an effect the log
 * writes no aura for (Solar Beam 78675 → its silence 81261, never logged).
 * `classOwned` keeps only effects DB2 gives a class (`SpellClassOptions`): a
 * reader with no logged aura to confirm the effect drops the legacy and
 * creature namesakes (Arcane Torrent 28730 → the TBC silence 33390 — codex
 * 20-F15-36). A nomination only by "talent" (every cast of a class one of
 * whose talents triggers a control — a candidate for the corpus scan, F20)
 * is no reading of what this cast does and is left out. */
export function nominatedEffectAurasOfCast(
  castSpellId: string,
  opts: { classOwned?: boolean } = {},
): readonly string[] {
  return (NOMINATIONS[castSpellId] ?? [])
    .filter((r) => r.via !== "talent")
    .filter((r) => !opts.classOwned || r.cls !== undefined)
    .map((r) => r.aura);
}
const NOMINATIONS = (
  nominations as unknown as {
    nominations: Record<string, { aura: string; via: string; cls?: number }[]>;
  }
).nominations;

/** The class casts DB2 says leave this class aura under their own NAME
 * (`via` holds "name"), corpus or no corpus: the scan keeps a pair only from
 * its 10th hit on, and a rarely played spell never gets there (Temporal
 * Anomaly 373861 → its shield 373862: 3 applications in 687 logs). A
 * nomination and no more — the reader needs the round's own cast row beside
 * the aura before it says the one came from the other. */
export function castsNominatingAuraByName(
  auraSpellId: string,
): readonly string[] {
  if (!nominatorsByName) {
    nominatorsByName = new Map();
    for (const [cast, rows] of Object.entries(NOMINATIONS))
      for (const r of rows)
        if (r.cls !== undefined && r.via.includes("name"))
          nominatorsByName.set(r.aura, [
            ...(nominatorsByName.get(r.aura) ?? []),
            cast,
          ]);
  }
  return nominatorsByName.get(auraSpellId) ?? NONE;
}
let nominatorsByName: Map<string, string[]> | undefined;
