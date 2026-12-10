/**
 * spellRangeGroundTruth.ts — every targeted cast's range model against the
 * game's own verdict (range audit, user 2026-09-26 "做更全面射程审查").
 *
 * Ground truth: a SPELL_CAST_SUCCESS with a player destination means the game
 * accepted the range at that instant. For every such cast the model's range
 * (`spellRangeForCaster`: the DB2 range row plus the caster's range talents)
 * must be at least the caster → target distance, give or take hitbox and
 * sampling error. healReachGroundTruth.ts does this for seven healer heal
 * ranges; this does it for every spell the table knows, per spell and spec.
 *
 * Flags (per spell × spec, n ≥ --min-n):
 *   SHORT        ≥ --short-share of casts land more than --slack yd past the
 *                model — the model is too short (a missing range talent or
 *                spec passive, a wrong range row): a "could not reach" claim
 *                built on it is false.
 *   LONG         the model exceeds the observed p99 by ≥ --long-gap yd with
 *                n ≥ --long-min-n — possibly too long (a "could reach" claim
 *                would be optimistic). Weak evidence: players rarely use full
 *                range, so this lists candidates, it does not convict.
 *   PLACEHOLDER  the model is ≥ 100 yd (DB2's vision-range row / unlimited)
 *                unless the spell has a verified cast range on that row.
 * An ally buff is measured to the unit it lands on, not to the cast row's
 * destination (T298): Prescience 409311's row names the caster's enemy
 * target while its aura 410089 goes to an ally.
 *   - A talent-shared wall (Obsidian Scales 363916's ally copy) is measured
 *     to the ally the product says its copy went to (`allyCopyRecipient`,
 *     the `[YOU] [CD]` / `[TEAM] [CD]` reading), whatever the row names; a
 *     press whose copy went nowhere is no reading.
 *   - A row naming nobody (not the caster) whose ally-aura cast landed on
 *     one ally is measured to that ally when DB2 says the press is put on
 *     one ally (`allyTargetKind` "unit", its own rows' ImplicitTarget:
 *     Prescience, Spatial Paradox, Prayer of Mending — T302); for an area
 *     press (Angelic Feather, a placed feather) or one with no ally target
 *     on its own rows (Divine Hymn 64843, which reaches allies only through
 *     64844) it is counted, not read. Any other row naming nobody or the
 *     caster is no reading, as before.
 *   - For a cast inside its round, the landings it owns are the caster's
 *     BUFF applications of the cast's aura (its own id or
 *     `effectAurasOfCast`, the official cast → aura table) from
 *     `RECIPIENT_LEAD_MS` before to `RECIPIENT_MS` after the cast for which
 *     this cast row is the caster's nearest cast able to produce that aura
 *     with the landing in its own window (a landing of another cast is not
 *     this one's); an ally is a player on the caster's side by the landing
 *     row's own reaction flags.
 *   - A row naming an enemy (the row's own reaction flags: a mind-controlled
 *     player is read as what it was at the cast), when the cast owns a
 *     landing
 *       on the row's destination itself: measured to it, as before;
 *       on one ally other than the caster: measured to that ally; on several:
 *       no reading;
 *       on the caster only: no reading for a spell that reaches allies
 *       (`spellReachesAllies`: DB2's `reachesAlly` on the cast or one of its
 *       effect auras); an enemy-target spell's own self buff (Shadowstep
 *       36554, Heroic Strike 1269383 → 1269394) keeps its reading;
 *     and when it owns none: no reading for a cast that leaves an
 *     ally-reaching aura (`leavesAllyAura`: Prescience → 410089), else the
 *     row's enemy as before (Holy Shock at an enemy).
 *   - Prescience aimed at a known hostile pet or summon is measured to
 *     the unique other friendly player who received its 410089 aura (#227).
 *   - A row naming an ally keeps it (a heal's aura can land under another id
 *     — Rejuvenation 774 → Germination 155777 — while a proc puts the cast's
 *     own id on someone else), except a cast whose own id does not reach
 *     allies but whose effect aura does (Spatial Paradox 406732 → 406789):
 *     read like an enemy row (the self-cast, landings on the caster alone,
 *     is no reading; another ally is measured). Rescue, Lifebloom and Prayer of Mending, which also put an
 *     aura on the caster, reach allies on their cast id and keep theirs.
 *   - A cast outside its round keeps its row (a solo-shuffle preparation
 *     cast is read against the previous round's teams).
 * Distances are between model centres; the game measures to the hitbox edge
 * and the target sample can be up to TARGET_TOL_MS away, so a few yards past
 * the nominal range is expected (default --slack 5).
 *
 * Only a lower bound on the TRUE range is observable: SPELL_CAST_FAILED
 * ("Out of range") carries no destination (see healReachGroundTruth.ts).
 * Area reach (range + radius) is not checked — a placed area has no unit
 * destination.
 *
 * Usage:
 *   npx tsx packages/eval/scripts/spellRangeGroundTruth.ts --manifest <txt>
 *     [--every 20] [--limit 1000] [--min-n 30] [--slack 5]
 *     [--short-share 0.02] [--long-gap 10] [--long-min-n 200]
 *     [--spells 433895,375576] [--out <json>]
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import { effectAurasOfCast } from "@gladlog/analysis/src/data/castEffectAuras";
import { allyTargetKind } from "@gladlog/analysis/src/data/spellAllyTargetKind";
import { getEnglishSpellName } from "@gladlog/analysis/src/data/spellEffectData";
import { reachesAlly } from "@gladlog/analysis/src/data/spellTargeting";
import { getSortedAdvancedActions } from "@gladlog/analysis/src/utils/advancedActions";
import {
  allyCopyRecipient,
  isAllyCopyWallId,
} from "@gladlog/analysis/src/utils/allyCopyWall";
import { buildAuraIntervals } from "@gladlog/analysis/src/utils/auraIntervals";
import { binarySearchClosest } from "@gladlog/analysis/src/utils/binarySearch";
import { specToString } from "@gladlog/analysis/src/utils/cooldowns";
import {
  ccThreatReachYards,
  PLACEHOLDER_RANGE_YD,
  spellRangeForCaster,
} from "@gladlog/analysis/src/utils/spellRange";
import { GladLogParser } from "@gladlog/parser";
import {
  CombatUnitReaction,
  CombatUnitType,
  getUnitReaction,
  getUnitType,
  type ICombatEvent,
  type ICombatUnit,
  LogEvent,
  toLegacyMatch,
  toLegacyShuffle,
} from "@gladlog/parser-compat";
import { writeFileSync } from "fs";

import {
  readLogLines,
  readManifest,
  unreadableLog,
} from "../src/corpus/logLines";

const argv = process.argv.slice(2);
const flag = (f: string): string | undefined => {
  const i = argv.indexOf(f);
  return i >= 0 ? argv[i + 1] : undefined;
};
const num = (f: string, d: number) => Number(flag(f) ?? d);
const TARGET_TOL_MS = 500;
const CASTER_TOL_MS = 50;
const PRESCIENCE = "409311";
const HAMMER_OF_JUSTICE = "853";
const PRESCIENCE_AURA = "410089";
const SPATIAL_PARADOX_SELF_AURA = "406732";
/** how long after the cast its aura's landing on an ally names the target */
export const RECIPIENT_MS = 500;
/** …and before it: the landing can be logged ahead of its cast row (1 ms) */
export const RECIPIENT_LEAD_MS = 100;
const BUFF_LANDING = new Set<string>([
  LogEvent.SPELL_AURA_APPLIED,
  LogEvent.SPELL_AURA_REFRESH,
]);

/** a caster's BUFF landing on a player (itself included) */
export interface IBuffLanding {
  ms: number;
  spellId: string;
  destId: string;
  /** the recipient was on the caster's side when it landed (the row's own
   * reaction flags; the roster's teams without them) */
  friendly: boolean;
}

/** caster id → its BUFF landings on players inside [fromMs, toMs], in time
 * order (the units' own aura rows) */
export function buffLandingsByCaster(
  players: readonly Pick<ICombatUnit, "id" | "info" | "auraEvents">[],
  fromMs: number,
  toMs: number,
): Map<string, IBuffLanding[]> {
  const team = new Map(players.map((u) => [u.id, String(u.info?.teamId)]));
  const out = new Map<string, IBuffLanding[]>();
  for (const u of players)
    for (const a of u.auraEvents ?? []) {
      if (a.destUnitId !== u.id || !team.has(a.srcUnitId)) continue;
      if (a.auraType !== "BUFF" || !BUFF_LANDING.has(a.logLine?.event))
        continue;
      const ms = a.logLine.timestamp;
      if (ms < fromMs || ms > toMs) continue;
      const l = out.get(a.srcUnitId) ?? [];
      l.push({
        ms,
        spellId: String(a.spellId),
        destId: u.id,
        friendly: !isEnemyRow(a, team.get(a.srcUnitId) === team.get(u.id)),
      });
      out.set(a.srcUnitId, l);
    }
  for (const l of out.values()) l.sort((x, y) => x.ms - y.ms);
  return out;
}

export type BuffRecipient =
  | { kind: "dest" }
  | { kind: "ally"; id: string }
  | { kind: "several" }
  | { kind: "self" }
  | { kind: "none" };

/** the cast row names an enemy of the caster: its own reaction flags (what
 * the units were at the cast — a mind-controlled player reads as the
 * caster's), the roster's teams when the row carries no reaction */
export function isEnemyRow(
  row: { srcUnitFlags?: number; destUnitFlags?: number },
  destOnCasterTeam: boolean,
): boolean {
  const src = getUnitReaction(row.srcUnitFlags ?? 0);
  const dest = getUnitReaction(row.destUnitFlags ?? 0);
  if (src === CombatUnitReaction.Neutral || dest === CombatUnitReaction.Neutral)
    return !destOnCasterTeam;
  return src !== dest;
}

/** DB2 says the spell, or an aura its cast leaves (`effectAurasOfCast`),
 * reaches a friendly unit other than the caster: Prescience 409311 itself,
 * Spatial Paradox 406732 through its ally aura 406789 — not Heroic Strike
 * 1269383, whose effect aura is the warrior's own buff */
export function spellReachesAllies(spellId: string): boolean {
  return reachesAlly(spellId) || leavesAllyAura(spellId);
}

/** the cast leaves an aura other than its own id that DB2 says reaches
 * allies (Prescience 409311 → 410089, Spatial Paradox 406732 → 406789) */
export function leavesAllyAura(spellId: string): boolean {
  return effectAurasOfCast(spellId).some(reachesAlly);
}

/** a cast row naming nobody is measured to the one ally its buff landed on
 * (T302): the cast leaves an ally aura and DB2 says the press is put on one
 * ally — Prescience, Spatial Paradox, Prayer of Mending; not an area press
 * (Angelic Feather) or one reaching allies only through a triggered spell
 * (Divine Hymn) */
export function readsNoDestRow(spellId: string): boolean {
  return leavesAllyAura(spellId) && allyTargetKind(spellId) === "unit";
}

/** the cast row's destination is the log's empty GUID: the row names
 * nobody. A row naming a unit the scan has no player for (a pet, a totem) is
 * not one (review 85-tk-L7-T302-1 #1) */
export function rowNamesNobody(destUnitId: string | null | undefined): boolean {
  return !destUnitId || /^0+$/.test(destUnitId);
}

/** one of a caster's cast rows, for the landing-ownership test */
export interface ICasterCast {
  spellId: string;
  ms: number;
}

/**
 * Where a cast's buff landed (see the header). `cast` is one element of
 * `casts`, the caster's cast rows: a landing belongs to the nearest row able
 * to produce its aura whose window holds it — a tie to the earlier row in
 * `casts` — so one landing has one owner.
 */
export function buffRecipientOf(
  landings: readonly IBuffLanding[] | undefined,
  cast: ICasterCast,
  casts: readonly ICasterCast[],
  casterId: string,
  destId: string | undefined,
): BuffRecipient {
  const inWindow = (ms: number, c: number) =>
    ms >= c - RECIPIENT_LEAD_MS && ms <= c + RECIPIENT_MS;
  const produces = (id: string, aura: string) =>
    id === aura || effectAurasOfCast(id).includes(aura);
  const owns = (l: IBuffLanding): boolean => {
    let best: ICasterCast | undefined;
    for (const c of casts) {
      if (!produces(c.spellId, l.spellId) || !inWindow(l.ms, c.ms)) continue;
      if (!best || Math.abs(c.ms - l.ms) < Math.abs(best.ms - l.ms)) best = c;
    }
    return best === cast;
  };
  const owned = (landings ?? []).filter(
    (l) =>
      produces(cast.spellId, l.spellId) && inWindow(l.ms, cast.ms) && owns(l),
  );
  const to = new Set(owned.map((l) => l.destId));
  if (destId !== undefined && to.has(destId)) return { kind: "dest" };
  const allies = [
    ...new Set(
      owned
        .filter((l) => l.destId !== casterId && l.friendly)
        .map((l) => l.destId),
    ),
  ];
  if (allies.length === 1) return { kind: "ally", id: allies[0]! };
  if (allies.length > 1) return { kind: "several" };
  return to.has(casterId) ? { kind: "self" } : { kind: "none" };
}

/** Prescience can auto-select a friendly player when the enemy target is
 * a pet or summon. With no roster team for that unit, require the cast
 * row's explicit reactions and use the ordinary aura ownership window. */
export function enemyNonPlayerPrescienceRecipient(
  row: { srcUnitFlags?: number; destUnitFlags?: number },
  knownNonPlayerId: string | undefined,
  landings: readonly IBuffLanding[] | undefined,
  cast: ICasterCast,
  casts: readonly ICasterCast[],
  casterId: string,
): string | undefined {
  const source = getUnitReaction(row.srcUnitFlags ?? 0);
  const target = getUnitReaction(row.destUnitFlags ?? 0);
  const kind = getUnitType(row.destUnitFlags ?? 0);
  if (
    cast.spellId !== PRESCIENCE ||
    rowNamesNobody(knownNonPlayerId) ||
    (kind !== CombatUnitType.Pet &&
      kind !== CombatUnitType.Guardian &&
      kind !== CombatUnitType.NPC) ||
    source === CombatUnitReaction.Neutral ||
    target === CombatUnitReaction.Neutral ||
    !isEnemyRow(row, false)
  )
    return undefined;
  const recipient = buffRecipientOf(
    landings?.filter((landing) => landing.spellId === PRESCIENCE_AURA),
    cast,
    casts,
    casterId,
    undefined,
  );
  return recipient.kind === "ally" ? recipient.id : undefined;
}

function sampleAt(u: any, ms: number, tol: number) {
  const s: any = binarySearchClosest(
    getSortedAdvancedActions(u),
    ms,
    (a: any) => a.logLine.timestamp,
  );
  if (!s || s.advancedActorId !== u.id) return null;
  if (Math.abs(s.logLine.timestamp - ms) > tol) return null;
  return { x: s.advancedActorPositionX, y: s.advancedActorPositionY };
}

/** GH #227: DB2 effect 1081267 doubles the 25 yd Prescience cast range
 * through label 16. Apply it only to the audited 25 yd model. The
 * combination with Arcane Reach has no landed-cast verification. */
export function scanRangeAtCast(
  caster: ICombatUnit,
  cast: Pick<ICombatEvent, "spellId" | "logLine">,
  combat: Parameters<typeof buildAuraIntervals>[1],
): number | null {
  const spellId = String(cast.spellId);
  const base = spellRangeForCaster(caster, spellId);
  const { timestamp, lineIndex } = cast.logLine;
  // GH #237: Hammer of Justice's Spatial Paradox reach is the CC predicate's
  // own, read at the cast row (codex 85-tk-L2-T546-1 #1: 54bc8129 r2 8.329 s,
  // 24.6 yd, read here at 10 yd while the predicate gave 20)
  if (
    spellId === HAMMER_OF_JUSTICE &&
    base !== null &&
    timestamp >= combat.startTime &&
    timestamp <= combat.endTime
  ) {
    const plain = ccThreatReachYards(caster, spellId);
    const atCast = ccThreatReachYards(caster, spellId, {
      combat,
      timestamp,
      lineIndex,
    });
    return plain && atCast && atCast > plain ? (base * atCast) / plain : base;
  }
  if (
    spellId !== PRESCIENCE ||
    base !== 25 ||
    timestamp < combat.startTime ||
    timestamp > combat.endTime
  )
    return base;

  // The interval builder prices a lost removal and honors logged ends.
  // Require a seen application or refresh and use row order at the cast.
  const latest = caster.auraEvents
    ?.filter((a) => {
      const row = a.logLine;
      return (
        a.spellId === SPATIAL_PARADOX_SELF_AURA &&
        a.srcUnitId === caster.id &&
        a.destUnitId === caster.id &&
        a.auraType === "BUFF" &&
        row.timestamp >= combat.startTime &&
        (row.timestamp < timestamp ||
          (row.timestamp === timestamp &&
            row.lineIndex !== undefined &&
            lineIndex !== undefined &&
            row.lineIndex < lineIndex))
      );
    })
    .sort(
      (a, b) =>
        a.logLine.timestamp - b.logLine.timestamp ||
        (a.logLine.lineIndex ?? -1) - (b.logLine.lineIndex ?? -1),
    )
    .at(-1);
  if (!latest || !BUFF_LANDING.has(latest.logLine.event)) return base;

  const at = (timestamp - combat.startTime) / 1000;
  const seenAt = (latest.logLine.timestamp - combat.startTime) / 1000;
  const active = buildAuraIntervals(caster, combat).some(
    (interval) =>
      interval.spellId === SPATIAL_PARADOX_SELF_AURA &&
      interval.srcUnitId === caster.id &&
      (interval.seenFromS ?? interval.fromS) <= seenAt &&
      (at < interval.toS ||
        (at === interval.toS &&
          interval.toRow?.ms === timestamp &&
          lineIndex !== undefined &&
          lineIndex < interval.toRow.lineIndex)),
  );
  return active ? base * 2 : base;
}

const q = (sorted: number[], p: number) =>
  sorted.length === 0
    ? NaN
    : sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]!;
const r1 = (x: number) => Math.round(x * 10) / 10;

/** The same RangeIndex 6 can be a placeholder on an effect and a nominal
 * cast range. Tricks of the Trade's targeted cast advertises 100 yd (#227).
 * The scan still uses the original threshold for every other row. */
export function isRangeScanPlaceholder(spellId: string, model: number): boolean {
  return (
    model >= PLACEHOLDER_RANGE_YD &&
    !(spellId === "57934" && model === PLACEHOLDER_RANGE_YD)
  );
}

async function main(): Promise<void> {
  await ensureAnalysisData();
  const every = num("--every", 20);
  const minN = num("--min-n", 30);
  const slack = num("--slack", 5);
  const shortShare = num("--short-share", 0.02);
  const longGap = num("--long-gap", 10);
  const longMinN = num("--long-min-n", 200);
  const focus = new Set((flag("--spells") ?? "").split(",").filter(Boolean));
  const files = readManifest(flag("--manifest")!)
    .filter((_, i) => i % every === 0)
    .slice(0, num("--limit", 1000));

  type Agg = { dist: number[]; model: number[]; beyond: number };
  const agg = new Map<string, Agg>();
  /** per spell (T298): casts measured to the recipient instead of the
   * row's enemy, and the casts that are no reading — several recipients, an
   * ally-reaching cast that landed on the caster, an enemy row of an
   * ally-aura cast with no recipient logged, a talent-shared wall's copy on
   * no ally — and the ally-aura casts on a row naming nobody (not read) */
  const redirected = new Map<string, number>();
  const ambiguous = new Map<string, number>();
  const selfLanded = new Map<string, number>();
  const noRecipient = new Map<string, number>();
  const copyStayed = new Map<string, number>();
  const noDestLanded = new Map<string, number>();
  /** rows naming nobody read to the one ally a "unit" press landed on (T302) */
  const noDestRead = new Map<string, number>();
  const bump = (m: Map<string, number>, k: string) =>
    m.set(k, (m.get(k) ?? 0) + 1);
  const names = new Map<string, string>();
  let casts = 0;
  let scanned = 0;

  for (const path of files) {
    let textLines: string[];
    try {
      textLines = readLogLines(path, { crlf: true });
    } catch (e) {
      unreadableLog(path, e);
      continue;
    }
    const combats: any[] = [];
    try {
      const parser = new GladLogParser();
      parser.on("match", (m: any) => combats.push(toLegacyMatch(m)));
      parser.on("shuffle", (sh: any) => {
        for (const r of toLegacyShuffle(sh).rounds ?? []) combats.push(r);
      });
      for (const line of textLines) parser.push(line);
      parser.end();
    } catch {
      continue;
    }
    scanned++;
    for (const combat of combats) {
      const players: any[] = Object.values(combat.units ?? {}).filter(
        (u: any) => u.info,
      );
      const byId = new Map(players.map((u) => [u.id, u]));
      const landings = buffLandingsByCaster(
        players,
        combat.startTime,
        combat.endTime,
      );
      for (const caster of players) {
        const spec = specToString(caster.spec);
        const casterTeam = String(caster.info?.teamId);
        const isFriendly = (id: string) =>
          String(byId.get(id)?.info?.teamId) === casterTeam;
        const rows = ((caster.spellCastEvents ?? []) as any[]).filter(
          (c) => c.logLine?.event === LogEvent.SPELL_CAST_SUCCESS,
        );
        // one identity per cast row, in log order (ownership ties go to the
        // earlier row)
        const casterCasts: ICasterCast[] = rows.map((c) => ({
          spellId: String(c.spellId),
          ms: c.logLine.timestamp,
        }));
        for (const [i, c] of rows.entries()) {
          const named = byId.get(c.destUnitId);
          const dest = named && named.id !== caster.id ? named : undefined;
          const spellId = String(c.spellId);
          const model = scanRangeAtCast(caster, c, combat);
          if (model === null) continue;
          if (!names.has(spellId))
            names.set(spellId, getEnglishSpellName(spellId, c.spellName));
          // an ally buff is measured to the ally it landed on (T298)
          const ts = c.logLine.timestamp;
          const inRound = ts >= combat.startTime && ts <= combat.endTime;
          const resolve = () =>
            buffRecipientOf(
              landings.get(caster.id),
              casterCasts[i]!,
              casterCasts,
              caster.id,
              dest?.id,
            );
          let target = dest;
          let moved = false;
          let noDestPending: string | null = null;
          if (isAllyCopyWallId(spellId)) {
            // the product's own reading of where the copy went, whatever the
            // row names (the caster, nobody, an ally)
            const copy = allyCopyRecipient(caster.id, c, players);
            if (!copy) {
              bump(copyStayed, spellId);
              continue;
            }
            moved = copy.id !== dest?.id;
            target = copy;
          } else if (
            spellId === PRESCIENCE &&
            inRound &&
            !named &&
            !rowNamesNobody(c.destUnitId) &&
            combat.units?.[c.destUnitId]
          ) {
            const recipient = enemyNonPlayerPrescienceRecipient(
              c,
              c.destUnitId,
              landings.get(caster.id),
              casterCasts[i]!,
              casterCasts,
              caster.id,
            );
            if (recipient === undefined) continue;
            moved = true;
            target = byId.get(recipient)!;
          } else if (!dest) {
            // a row naming nobody (not the caster) whose buff landed on one
            // ally: read for a press DB2 puts on one ally (T302), counted
            // and not read for an area press (Angelic Feather, Divine Hymn)
            if (
              named ||
              !rowNamesNobody(c.destUnitId) ||
              !inRound ||
              !leavesAllyAura(spellId)
            )
              continue;
            const r = resolve();
            if (r.kind !== "ally") continue;
            if (!readsNoDestRow(spellId)) {
              bump(noDestLanded, spellId);
              continue;
            }
            // counted at the reading (a cast whose recipient has no sample
            // is no reading, as for every other row)
            noDestPending = spellId;
            target = byId.get(r.id)!;
          } else if (inRound && isEnemyRow(c, isFriendly(dest.id))) {
            const r = resolve();
            if (r.kind === "several") {
              bump(ambiguous, spellId);
              continue;
            }
            if (r.kind === "self" && spellReachesAllies(spellId)) {
              bump(selfLanded, spellId);
              continue;
            }
            if (r.kind === "none" && leavesAllyAura(spellId)) {
              bump(noRecipient, spellId);
              continue;
            }
            if (r.kind === "ally") {
              moved = true;
              target = byId.get(r.id)!;
            }
          } else if (
            inRound &&
            !reachesAlly(spellId) &&
            leavesAllyAura(spellId)
          ) {
            // a cast reaching allies only through its effect aura (Spatial
            // Paradox 406732 → 406789), aimed at an ally: where the aura went
            const r = resolve();
            if (r.kind === "self" || r.kind === "several") {
              bump(r.kind === "self" ? selfLanded : ambiguous, spellId);
              continue;
            }
            if (r.kind === "ally") {
              moved = true;
              target = byId.get(r.id)!;
            }
          }
          if (!target) continue;
          const a = sampleAt(caster, c.logLine.timestamp, CASTER_TOL_MS);
          const b = sampleAt(target, c.logLine.timestamp, TARGET_TOL_MS);
          if (!a || !b) continue;
          const dist = Math.hypot(a.x - b.x, a.y - b.y);
          const key = `${spellId}\u0000${spec}`;
          if (moved) bump(redirected, spellId);
          if (noDestPending) bump(noDestRead, noDestPending);
          const g = agg.get(key) ?? { dist: [], model: [], beyond: 0 };
          g.dist.push(dist);
          g.model.push(model);
          if (!isRangeScanPlaceholder(spellId, model) && dist > model + slack)
            g.beyond++;
          agg.set(key, g);
          casts++;
        }
      }
    }
    if (scanned % 100 === 0)
      console.error(`… ${scanned} files, ${casts} casts, ${agg.size} keys`);
  }

  type Row = {
    spellId: string;
    name: string;
    spec: string;
    n: number;
    model: number;
    p50: number;
    p99: number;
    max: number;
    beyondShare: number;
    flags: string[];
  };
  const rows: Row[] = [];
  for (const [key, g] of agg) {
    const [spellId, spec] = key.split("\u0000") as [string, string];
    if (g.dist.length < minN && !focus.has(spellId)) continue;
    const d = [...g.dist].sort((x, y) => x - y);
    const m = [...g.model].sort((x, y) => x - y);
    const model = q(m, 0.5);
    const p99 = q(d, 0.99);
    const beyondShare = g.beyond / g.dist.length;
    const flags: string[] = [];
    if (isRangeScanPlaceholder(spellId, model)) flags.push("PLACEHOLDER");
    else {
      if (beyondShare >= shortShare) flags.push("SHORT");
      if (g.dist.length >= longMinN && model - p99 >= longGap)
        flags.push("LONG");
    }
    rows.push({
      spellId,
      name: names.get(spellId) ?? spellId,
      spec,
      n: g.dist.length,
      model: r1(model),
      p50: r1(q(d, 0.5)),
      p99: r1(p99),
      max: r1(d[d.length - 1]!),
      beyondShare: Math.round(beyondShare * 1000) / 1000,
      flags,
    });
  }
  rows.sort((x, y) => y.n - x.n);
  const print = (r: Row) =>
    console.log(
      `${r.spellId.padEnd(8)} ${r.name.slice(0, 26).padEnd(26)} ${r.spec.slice(0, 22).padEnd(22)} n=${String(r.n).padStart(6)} model=${String(r.model).padStart(6)} p50=${String(r.p50).padStart(5)} p99=${String(r.p99).padStart(5)} max=${String(r.max).padStart(6)} beyond+${slack}=${(r.beyondShare * 100).toFixed(1)}% ${r.flags.join(",")}`,
    );
  console.log(
    `files ${scanned}/${files.length}, targeted casts measured ${casts}, spell×spec keys ${agg.size}, reported (n ≥ ${minN}) ${rows.length}`,
  );
  const allyRows = [
    ...new Set(
      [
        redirected,
        ambiguous,
        selfLanded,
        noRecipient,
        copyStayed,
        noDestLanded,
        noDestRead,
      ].flatMap((m) => [...m.keys()]),
    ),
  ]
    .map((id) => ({
      id,
      redirected: redirected.get(id) ?? 0,
      ambiguous: ambiguous.get(id) ?? 0,
      self: selfLanded.get(id) ?? 0,
      none: noRecipient.get(id) ?? 0,
      stayed: copyStayed.get(id) ?? 0,
      noDest: noDestLanded.get(id) ?? 0,
      noDestRead: noDestRead.get(id) ?? 0,
    }))
    .sort((x, y) => y.redirected - x.redirected || x.id.localeCompare(y.id));
  console.log(
    `\n== ALLY BUFF (T298): ${allyRows.length} spells with a cast measured to its recipient or left out`,
  );
  for (const r of allyRows)
    console.log(
      `${r.id.padEnd(8)} ${(names.get(r.id) ?? r.id).slice(0, 26).padEnd(26)} to the recipient instead of the row ${r.redirected} | no reading: several recipients ${r.ambiguous}, landed on the caster ${r.self}, enemy row without recipient ${r.none}, ally copy on no ally ${r.stayed} | row naming nobody with one ally landing: read (one-ally press) ${r.noDestRead}, not read (area press) ${r.noDest}`,
    );
  for (const f of ["SHORT", "PLACEHOLDER", "LONG"]) {
    const hit = rows.filter((r) => r.flags.includes(f));
    console.log(`\n== ${f}: ${hit.length}`);
    hit.forEach(print);
  }
  if (focus.size) {
    console.log(`\n== focus`);
    rows.filter((r) => focus.has(r.spellId)).forEach(print);
  }
  const out = flag("--out");
  if (out) writeFileSync(out, JSON.stringify({ slack, rows }, null, 1));
}

if (process.argv[1]?.endsWith("spellRangeGroundTruth.ts"))
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
