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
 *   PLACEHOLDER  the model is ≥ 100 yd (DB2's vision-range row / unlimited):
 *                the row is not a cast range; the observed p99 is printed
 *                instead.
 * An ally buff is measured to the unit it lands on, not to the cast row's
 * destination (T298): Prescience 409311's row names the caster's enemy
 * target while its aura 410089 goes to an ally.
 *   - A talent-shared wall (Obsidian Scales 363916's ally copy) is measured
 *     to the ally the product says its copy went to (`allyCopyRecipient`,
 *     the `[YOU] [CD]` / `[TEAM] [CD]` reading), whatever the row names; a
 *     press whose copy went nowhere is no reading.
 *   - Any other row naming nobody or the caster is no reading, as before
 *     (a party-wide buff — Bloodlust, Wild Growth — lands on an ally too).
 *   - Otherwise, for a cast inside its round whose row names an enemy (the
 *     row's own reaction flags: a mind-controlled player is read as what it
 *     was at the cast), the landings it owns are the caster's BUFF
 *     applications of the cast's aura (its own id or `effectAurasOfCast`, the
 *     official cast → aura table) from `RECIPIENT_LEAD_MS` before to
 *     `RECIPIENT_MS` after the cast for which this cast is the caster's
 *     nearest cast able to produce that aura with the landing in its own
 *     window (a landing of another cast is not this one's); an ally is a
 *     player on the caster's side by the landing row's reaction flags:
 *       on the row's destination itself: measured to it, as before;
 *       on one friendly player other than the caster: measured to that
 *       player; on several: no reading;
 *       on the caster only: no reading for a spell that reaches allies
 *       (`spellReachesAllies`: DB2 says the spell or its effect aura does —
 *       Prescience; Spatial Paradox 406732 → 406789 on the evoker itself);
 *       an enemy-target spell's own self buff (Shadowstep 36554, Heroic
 *       Strike 1269383 → 1269394) keeps its reading;
 *       none, for a spell that reaches allies and landed on an ally on
 *       another cast of the run: no reading (the recipient is not logged).
 * A row that names an ally keeps it (a heal's aura can land under another id
 * — Rejuvenation 774 → Germination 155777 — while a proc puts the cast's own
 * id on someone else; Rescue, Lifebloom and Prayer of Mending put an aura on
 * the caster as well), and so does a cast outside its round (a solo-shuffle
 * preparation cast is read against the previous round's teams).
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
import { getEnglishSpellName } from "@gladlog/analysis/src/data/spellEffectData";
import { reachesAlly } from "@gladlog/analysis/src/data/spellTargeting";
import { getSortedAdvancedActions } from "@gladlog/analysis/src/utils/advancedActions";
import {
  allyCopyRecipient,
  isAllyCopyWallId,
} from "@gladlog/analysis/src/utils/allyCopyWall";
import { binarySearchClosest } from "@gladlog/analysis/src/utils/binarySearch";
import { specToString } from "@gladlog/analysis/src/utils/cooldowns";
import { spellRangeForCaster } from "@gladlog/analysis/src/utils/spellRange";
import { GladLogParser } from "@gladlog/parser";
import {
  CombatUnitReaction,
  getUnitReaction,
  type ICombatUnit,
  LogEvent,
  toLegacyMatch,
  toLegacyShuffle,
} from "@gladlog/parser-compat";
import { readFileSync, writeFileSync } from "fs";
import { gunzipSync } from "zlib";

const argv = process.argv.slice(2);
const flag = (f: string): string | undefined => {
  const i = argv.indexOf(f);
  return i >= 0 ? argv[i + 1] : undefined;
};
const num = (f: string, d: number) => Number(flag(f) ?? d);
const TARGET_TOL_MS = 500;
const CASTER_TOL_MS = 50;
const PLACEHOLDER_YD = 100;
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
  return reachesAlly(spellId) || effectAurasOfCast(spellId).some(reachesAlly);
}

/** a caster's cast, for the landing-ownership test */
export interface ICasterCast {
  spellId: string;
  ms: number;
}

/**
 * Where an enemy-row cast's buff landed (see the header). `casts` are the
 * caster's casts (any order): a landing belongs to the nearest of those able
 * to produce its aura, a tie to the earlier one.
 */
export function buffRecipientOf(
  landings: readonly IBuffLanding[] | undefined,
  spellId: string,
  castMs: number,
  casts: readonly ICasterCast[],
  casterId: string,
  destId: string | undefined,
): BuffRecipient {
  const inWindow = (ms: number, c: number) =>
    ms >= c - RECIPIENT_LEAD_MS && ms <= c + RECIPIENT_MS;
  const produces = (cast: string, aura: string) =>
    cast === aura || effectAurasOfCast(cast).includes(aura);
  // the landing's owner: the nearest of the caster's casts able to produce
  // it whose window holds it; a tie to the earlier cast, then the lower id
  const owns = (l: IBuffLanding): boolean => {
    let best: ICasterCast | undefined;
    for (const c of [...casts, { spellId, ms: castMs }]) {
      if (!produces(c.spellId, l.spellId) || !inWindow(l.ms, c.ms)) continue;
      const d = Math.abs(c.ms - l.ms);
      const bd = best ? Math.abs(best.ms - l.ms) : Infinity;
      if (
        d < bd ||
        (d === bd &&
          (c.ms < best!.ms || (c.ms === best!.ms && c.spellId < best!.spellId)))
      )
        best = c;
    }
    return best?.ms === castMs && best.spellId === spellId;
  };
  const owned = (landings ?? []).filter(
    (l) => produces(spellId, l.spellId) && inWindow(l.ms, castMs) && owns(l),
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

const q = (sorted: number[], p: number) =>
  sorted.length === 0
    ? NaN
    : sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]!;
const r1 = (x: number) => Math.round(x * 10) / 10;

async function main(): Promise<void> {
  await ensureAnalysisData();
  const every = num("--every", 20);
  const minN = num("--min-n", 30);
  const slack = num("--slack", 5);
  const shortShare = num("--short-share", 0.02);
  const longGap = num("--long-gap", 10);
  const longMinN = num("--long-min-n", 200);
  const focus = new Set((flag("--spells") ?? "").split(",").filter(Boolean));
  const files = readFileSync(flag("--manifest")!, "utf8")
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean)
    .filter((_, i) => i % every === 0)
    .slice(0, num("--limit", 1000));

  type Agg = { dist: number[]; model: number[]; beyond: number };
  const agg = new Map<string, Agg>();
  /** enemy-row casts with no recipient shown, held until the run says
   * whether their spell is an ally buff */
  const unresolved = new Map<string, { dist: number; model: number }[]>();
  /** spells whose aura landed on an ally (T298) */
  const allyBuffSpells = new Set<string>();
  /** per spell: casts measured to the recipient instead of the row's enemy,
   * casts with several recipients and ally-reaching casts that landed on the
   * caster (no reading) */
  const redirected = new Map<string, number>();
  const ambiguous = new Map<string, number>();
  const selfLanded = new Map<string, number>();
  /** talent-shared wall presses whose copy went to no ally */
  const copyStayed = new Map<string, number>();
  const bump = (m: Map<string, number>, k: string) =>
    m.set(k, (m.get(k) ?? 0) + 1);
  const names = new Map<string, string>();
  let casts = 0;
  let scanned = 0;

  for (const path of files) {
    let text: string;
    try {
      const raw = readFileSync(path);
      text = (path.endsWith(".gz") ? gunzipSync(raw) : raw).toString("utf8");
    } catch {
      continue;
    }
    const combats: any[] = [];
    try {
      const parser = new GladLogParser();
      parser.on("match", (m: any) => combats.push(toLegacyMatch(m)));
      parser.on("shuffle", (sh: any) => {
        for (const r of toLegacyShuffle(sh).rounds ?? []) combats.push(r);
      });
      for (const line of text.split(/\r?\n/)) parser.push(line);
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
        const allCasts: {
          spellId: string;
          logLine?: { event: string; timestamp: number };
        }[] = caster.spellCastEvents ?? [];
        const casterCasts: ICasterCast[] = allCasts
          .filter((c) => c.logLine?.event === LogEvent.SPELL_CAST_SUCCESS)
          .map((c) => ({
            spellId: String(c.spellId),
            ms: c.logLine!.timestamp,
          }));
        for (const c of (caster.spellCastEvents ?? []) as any[]) {
          if (c.logLine?.event !== LogEvent.SPELL_CAST_SUCCESS) continue;
          const named = byId.get(c.destUnitId);
          const dest = named && named.id !== caster.id ? named : undefined;
          const spellId = String(c.spellId);
          const model = spellRangeForCaster(caster, spellId);
          if (model === null) continue;
          // an ally buff is measured to the ally it landed on (T298)
          const ts = c.logLine.timestamp;
          const inRound = ts >= combat.startTime && ts <= combat.endTime;
          const allyReaching = spellReachesAllies(spellId);
          const resolve = () =>
            buffRecipientOf(
              landings.get(caster.id),
              spellId,
              ts,
              casterCasts,
              caster.id,
              dest?.id,
            );
          let r: BuffRecipient = { kind: "dest" };
          if (isAllyCopyWallId(spellId)) {
            // the product's own reading of where the copy went, whatever the
            // row names (the caster, nobody, an ally)
            const copy = allyCopyRecipient(caster.id, c, players);
            if (!copy) {
              bump(copyStayed, spellId);
              continue;
            }
            if (copy.id !== dest?.id) r = { kind: "ally", id: copy.id };
          } else if (!dest) continue;
          // a row naming nobody or the caster is no reading, as before: a
          // party-wide buff (Bloodlust, Wild Growth) lands on an ally too
          else if (inRound && isEnemyRow(c, isFriendly(dest.id))) r = resolve();
          if (r.kind === "several") {
            allyBuffSpells.add(spellId);
            bump(ambiguous, spellId);
            continue;
          }
          if (r.kind === "self" && allyReaching) {
            bump(selfLanded, spellId);
            continue;
          }
          if (r.kind === "ally") allyBuffSpells.add(spellId);
          const target = r.kind === "ally" ? byId.get(r.id)! : dest!;
          const a = sampleAt(caster, c.logLine.timestamp, CASTER_TOL_MS);
          const b = sampleAt(target, c.logLine.timestamp, TARGET_TOL_MS);
          if (!a || !b) continue;
          const dist = Math.hypot(a.x - b.x, a.y - b.y);
          const key = `${spellId}\u0000${spec}`;
          if (!names.has(spellId))
            names.set(spellId, getEnglishSpellName(spellId, c.spellName));
          if (r.kind === "ally") bump(redirected, spellId);
          if (r.kind === "none" && allyReaching) {
            unresolved.set(key, [
              ...(unresolved.get(key) ?? []),
              { dist, model },
            ]);
            continue;
          }
          const g = agg.get(key) ?? { dist: [], model: [], beyond: 0 };
          g.dist.push(dist);
          g.model.push(model);
          if (model < PLACEHOLDER_YD && dist > model + slack) g.beyond++;
          agg.set(key, g);
          casts++;
        }
      }
    }
    if (scanned % 100 === 0)
      console.error(`… ${scanned} files, ${casts} casts, ${agg.size} keys`);
  }

  // an enemy-row cast counts unless its spell is an ally buff (T298)
  const droppedUnresolved = new Map<string, number>();
  for (const [key, list] of unresolved) {
    const spellId = key.split("\u0000")[0]!;
    if (allyBuffSpells.has(spellId)) {
      droppedUnresolved.set(
        spellId,
        (droppedUnresolved.get(spellId) ?? 0) + list.length,
      );
      continue;
    }
    const g = agg.get(key) ?? { dist: [], model: [], beyond: 0 };
    for (const { dist, model } of list) {
      g.dist.push(dist);
      g.model.push(model);
      if (model < PLACEHOLDER_YD && dist > model + slack) g.beyond++;
      casts++;
    }
    agg.set(key, g);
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
    if (model >= PLACEHOLDER_YD) flags.push("PLACEHOLDER");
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
    ...new Set([...allyBuffSpells, ...selfLanded.keys(), ...copyStayed.keys()]),
  ]
    .map((id) => ({
      id,
      redirected: redirected.get(id) ?? 0,
      ambiguous: ambiguous.get(id) ?? 0,
      self: selfLanded.get(id) ?? 0,
      stayed: copyStayed.get(id) ?? 0,
      dropped: droppedUnresolved.get(id) ?? 0,
    }))
    .filter(
      (r) => r.redirected || r.ambiguous || r.self || r.stayed || r.dropped,
    )
    .sort((x, y) => y.redirected + y.dropped - (x.redirected + x.dropped));
  console.log(
    `\n== ALLY BUFF (measured to the recipient; T298): ${allyRows.length} spells with a moved or dropped cast`,
  );
  for (const r of allyRows)
    console.log(
      `${r.id.padEnd(8)} ${(names.get(r.id) ?? r.id).slice(0, 26).padEnd(26)} measured to the recipient instead of the row ${r.redirected}, several recipients ${r.ambiguous}, landed on the caster ${r.self}, ally copy on no ally ${r.stayed}, enemy row without recipient dropped ${r.dropped}`,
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
