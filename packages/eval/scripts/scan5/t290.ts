/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (auraEvents, damageOut, spellCastEvents) */
/**
 * scan5/t290.ts — pipeline T290: a damage-over-time aura that keeps ticking
 * past its official length with no row re-stating it. A measurement (step 1
 * of the Game-Behaviour rule's corpus leg): the log's rows are the truth, the
 * official length (`buffFullDurationForCaster`, the duration model's own
 * reader, at the stretch's anchor) is the lookup.
 *
 * Once per round, per (target, aura, source) whose source logged a
 * SPELL_PERIODIC_DAMAGE of the aura on that target: the aura's rows on the
 * target through `dropAuraRebroadcasts`, cut into STRETCHES — from one row
 * that states the aura (APPLIED, REFRESH, APPLIED_DOSE) to the next row of
 * it (or the round's end). A stretch's last tick is the source's last
 * periodic damage row of the aura on the target inside it.
 *
 *  - `dotPastOfficial`: a stretch that opens on an APPLIED with no copy of
 *    the source's open (kind `fresh`) and whose last tick lies more than
 *    `TOL_MS` past anchor + official length. Counted: every such stretch
 *    with a priced length.
 *  - `dotPastPandemic`: a stretch that opens on a REFRESH, an APPLIED_DOSE or
 *    an APPLIED while the source's copy is open (kind `restated`) and whose
 *    last tick lies more than `TOL_MS` past anchor + 1.3 × official length
 *    (the most a refresh can carry over). Counted: every such stretch.
 *
 * Both are counted but out of the total: the mechanism behind them is not
 * identified yet (T290), and a row here is a question, not a product error.
 *
 * `report()` prints the per-aura table: stretches and how many run past, by
 * how many whole seconds, the lengths the model priced, the caster's spec,
 * and two opportunity-normalised splits of the fresh stretches — by talent
 * the caster holds (rank from COMBATANT_INFO, `getPlayerTalentRanks`), and
 * by spell the source cast inside the stretch (past stretches against the
 * stretches that ended on their official length, ± `TOL_MS`).
 */
import { CAST_PARAM_DURATIONS } from "@gladlog/analysis/src/data/castParamDurations";
import { durationHoldsOnPlayersOnly } from "@gladlog/analysis/src/data/spellEffectData";
import { TOOLTIP_PER_HIT_DURATIONS } from "@gladlog/analysis/src/data/talentDurationTooltips";
import { dropAuraRebroadcasts } from "@gladlog/analysis/src/utils/auraRebroadcast";
import {
  buffFullDurationForCaster,
  PANDEMIC_CARRY_SHARE,
} from "@gladlog/analysis/src/utils/buffDuration";
import {
  CAST_PARAM_TRAIL_MS,
  CAST_PARAM_WINDOW_MS,
  castParamAt,
} from "@gladlog/analysis/src/utils/castParam";
import {
  getPlayerTalentRanks,
  talentsOf,
} from "@gladlog/analysis/src/utils/talents";
import { foldsIntoOwner, LogEvent } from "@gladlog/parser-compat";

import { casterUnitOf } from "../lib/auraRuns";
import {
  APPLIED,
  ev,
  fmtS,
  type IRoundCtx,
  nameOf,
  REFRESH,
  REMOVED,
  successesOf,
  tsOf,
} from "./ctx";

export const CHECKS = ["dotPastOfficial", "dotPastPandemic"] as const;
export const OUT_OF_TOTAL: ReadonlySet<string> = new Set([
  "dotPastOfficial|fresh",
  "dotPastPandemic|restated",
]);

/** a hit this close to a dropped pair is read as landing with it */
const PAIR_HIT_MS = 100;
/** a tick this far past the priced end is the aura running on, not the
 * final tick logged beside its REMOVED */
export const TOL_MS = 500;
/** the most a refresh keeps of the copy it replaces */
// the product's pandemic share (T290: one constant for the builder and
// this scan)
const PANDEMIC = 1 + PANDEMIC_CARRY_SHARE;

/** the spell a damage-side row is the hit of: on SPELL_ABSORBED the row's
 * `spellId` is the shield that ate it and the attack is `attackSpellId`
 * (codex 85-tk-L8-T290-1b #3: Soul Leech read as a hit on Flame Shock) */
const hitSpellOf = (h: any): string | undefined =>
  ev(h) === "SPELL_ABSORBED"
    ? h.attackSpellId
      ? String(h.attackSpellId)
      : undefined
    : h.spellId
      ? String(h.spellId)
      : undefined;
const DOSE = LogEvent.SPELL_AURA_APPLIED_DOSE as string;
const PERIODIC = LogEvent.SPELL_PERIODIC_DAMAGE as string;
const PERIODIC_MISSED = "SPELL_PERIODIC_MISSED";
const ENDS = new Set<string>([
  REMOVED,
  LogEvent.SPELL_AURA_BROKEN,
  LogEvent.SPELL_AURA_BROKEN_SPELL,
]);

/** an object, not a tuple: the workers' states merge by adding numbers
 * field by field, and arrays append */
interface IPair {
  p: number;
  o: number;
}
/**
 * What DB2 and the tooltips nominate as the reason an aura outlives its
 * priced length (Game-Behaviour rule 2: the corpus chooses among these, it
 * does not nominate). `auras` are the periodic auras covered; a holder has
 * `talent` (COMBATANT_INFO) and / or is of `spec`. `totalS` is a length the
 * aura runs instead, `flatS` seconds added to every application, `perEventS`
 * seconds added by each damage row of the source on the aura's target whose
 * spell is named in `events`, while the aura is up. Nothing here is priced by
 * the product: the table says how many past stretches each one would explain.
 * The nominees the corpus confirmed are product rows now (T290: Absolute
 * Corruption on Corruption, Balance's Moonfire, Misery, Painful Punishment,
 * Haunting Shadows) and the counts above fall by themselves; what is left
 * here is what the arithmetic rejected, kept so a re-run shows it again.
 */
interface INominee {
  key: string;
  auras: readonly string[];
  talent?: string;
  spec?: string;
  totalS?: number;
  flatS?: number;
  perEventS?: number;
  events?: readonly string[];
  /** T332: the events are the source's own casts of these names instead of
   * damage rows — later than `minAfterS` into the stretch; with
   * `castOnTarget`, on this target or with no target; with `consumes`, only
   * a cast within 300 ms of a REMOVED / REMOVED_DOSE row of that aura on
   * the caster (the charge it spent) */
  casts?: readonly string[];
  castOnTarget?: boolean;
  consumes?: string;
  minAfterS?: number;
}
export const NOMINEES: readonly INominee[] = [
  {
    // Death Coil / Epidemic tooltip: "Extends the duration of Dread Plague
    // and Virulent Plague by ${$77575s3/1000}.1 sec"; Outbreak 77575 effect 2
    // basePoints 1000
    key: "Death Coil / Epidemic +1 s per hit (Outbreak 77575 s3)",
    auras: ["191587", "1240996", "441277"],
    spec: "252",
    perEventS: 1,
    events: ["Death Coil", "Epidemic"],
  },
  {
    // "Each bolt increases the remaining duration of Wither on all targets
    // hit by ${$s2/1000}.1 sec"; effect 1 (aura 4) basePoints 500
    key: "Raging Demonfire 387166 +0.5 s per bolt",
    auras: ["445474"],
    talent: "387166",
    perEventS: 0.5,
    events: ["Channel Demonfire"],
  },
  // T332's Melt Armor nominee (+12 s per later Deep Breath cast) is gone:
  // T344 prices the user's ruling in the product (TOOLTIP_PER_HIT_DURATIONS
  // 441172: +12 s per further Deep Breath hit on the target, one extension)
  // T332's two Dawnlight nominees (Endless Gleam +0.3 s per strike, +8 s
  // per spent charge) are gone: T345 prices both in the product
  // (TOOLTIP_PER_HIT_DURATIONS 431380, user ruling 2026-11-30)
];
const REMOVED_DOSE = LogEvent.SPELL_AURA_REMOVED_DOSE as string;
interface INomRow {
  /** fresh stretches of holders, and how many run past the priced length /
   * past the length with every nominee the caster holds applied */
  n: number;
  pastBefore: number;
  pastAfter: number;
  /** ended on a REMOVED within TOL_MS of the priced / the nominated length */
  onLengthBefore: number;
  onLengthAfter: number;
  /** the same two with this nominee alone (T332) */
  pastAlone: number;
  onLengthAlone: number;
  /** whole seconds still past the nominated length */
  overAfter: Record<string, number>;
  /** fresh stretches of casters holding none of the aura's nominees */
  others: number;
  othersPast: number;
}
/** a cast-parameter aura (`CAST_PARAM_DURATIONS`: Rupture, Rip) applied with
 * no producing cast read (`castParamAt` null): `aura|nearest cast of the
 * source within CAST_PARAM_WINDOW_MS before the row` (or `aura|none`) */
interface IUnpressedRow {
  n: number;
  past: number;
  /** whole seconds from the row to the stretch's last tick */
  ran: Record<string, number>;
}
let unpressed = new Map<string, IUnpressedRow>();
let noms = new Map<string, INomRow>();
const nomOf = (key: string): INomRow => {
  let r = noms.get(key);
  if (!r) {
    r = {
      n: 0,
      pastBefore: 0,
      pastAfter: 0,
      onLengthBefore: 0,
      onLengthAfter: 0,
      pastAlone: 0,
      onLengthAlone: 0,
      overAfter: {},
      others: 0,
      othersPast: 0,
    };
    noms.set(key, r);
  }
  return r;
};

interface IRow {
  /** T345: fresh stretches with one of the caster's Avenging Wrath auras up
   * at some point inside them (pressed or a Radiant Glory proc), and those
   * whose caster holds Sun's Avatar 431425 — past / not past */
  aw: { p: number; o: number };
  sunsAvatar: { p: number; o: number };
  /** T345: the targetless spends (Divine Storm) the product counts on a
   * stretch, by where the charge can have gone — `elsewhere`: the caster
   * applied a Dawnlight on another unit within 300 ms; `shared`: another
   * unit carried the caster's copy then; `sole`: this copy was the only
   * one. And the fresh stretches with at least one shared / elsewhere
   * spend, past / not past */
  spends: { sole: number; shared: number; elsewhere: number };
  spendStretch: { p: number; o: number };
  fresh: number;
  freshPast: number;
  /** fresh stretches that ended on a REMOVED within TOL_MS of their length */
  freshOnLength: number;
  restated: number;
  restatedPast: number;
  /** restated stretches past anchor + 2 × the priced length */
  restatedPast2: number;
  /** fresh stretches with a cast of the aura's own name by the source on
   * the target later than 1 s into the stretch: past / ended on length */
  repress: IPair;
  /** T332: fresh stretches with a REMOVED → APPLIED pair of the source's
   * copy that `dropAuraRebroadcasts` dropped, later than 1 s into the
   * stretch: past / ended on length */
  pair: IPair;
  /** … of them, the last such pair has a same-name cast of the source on
   * the target in the 0.5 s before it */
  pairBacked: IPair;
  /** past stretches whose last tick is within 1.3 × the priced length of
   * the last dropped pair (re-anchoring there would cover it) */
  pairCovers: number;
  /** the spell the source cast last in the 0.5 s before the last dropped
   * pair (any target), or `none` → [past, on length] */
  pairCast: Record<string, IPair>;
  /** T343: the source's damage rows on the target within `PAIR_HIT_MS` of
   * that pair, by spell (the aura's own id left out; a pair counts once per
   * distinct spell, `none` when there is no such row) */
  pairHit: Record<string, IPair>;
  unpriced: number;
  /** whole seconds past the priced end → fresh stretches */
  over: Record<string, number>;
  overRestated: Record<string, number>;
  /** priced length (s) → fresh stretches, and the past ones among them */
  lengths: Record<string, number>;
  lengthsPast: Record<string, number>;
  /** caster spec → [past, not past] fresh stretches */
  specs: Record<string, IPair>;
  /** talent the caster holds, `id` or `id×rank` → [past, not past] */
  talents: Record<string, IPair>;
  /** spell the source cast inside the stretch → [past, on length] */
  casts: Record<string, IPair>;
  /** rounds with a past fresh stretch */
  rounds: number;
}
const DAWNLIGHT = "431380";
const SUNS_AVATAR = "431425";
/** Avenging Wrath, its Radiant Glory form, Crusade */
const AVENGING_WRATH_AURAS = new Set(["31884", "454351", "454373"]);
/** was one of the unit's own Avenging Wrath auras up at some point in
 * (from, to]? */
function awUpInside(unit: any, from: number, to: number): boolean {
  let upSince: number | undefined;
  const rows = ((unit?.auraEvents ?? []) as any[])
    .filter(
      (a) =>
        AVENGING_WRATH_AURAS.has(String(a.spellId)) && a.destUnitId === unit.id,
    )
    .sort((x, y) => tsOf(x) - tsOf(y));
  for (const a of rows) {
    const t = tsOf(a);
    if (ev(a) === REMOVED) {
      if (upSince !== undefined && t > from && upSince <= to) return true;
      upSince = undefined;
    } else if (upSince === undefined) upSince = t;
  }
  return upSince !== undefined && upSince <= to;
}

/** T345: the spenders the product's Dawnlight charge rule reads */
const DAWNLIGHT_SPENDERS = new Set([
  "383328",
  "85256",
  "53385",
  "85673",
  "53600",
]);
const dawnlightCache = new Map<
  string,
  {
    open: Map<string, Array<[number, number]>>;
    applies: Array<{ t: number; dest: string }>;
  }
>();
/** where `src`'s Dawnlights are open (APPLIED → REMOVED per unit), and
 * its APPLIED / REFRESH rows of them */
function dawnlightIndex(byId: Record<string, any>, src: string) {
  let x = dawnlightCache.get(src);
  if (x) return x;
  x = { open: new Map(), applies: [] };
  for (const u of Object.values(byId)) {
    let since: number | undefined;
    const spans: Array<[number, number]> = [];
    const mine = ((u?.auraEvents ?? []) as any[])
      .filter(
        (a) =>
          String(a.spellId) === DAWNLIGHT &&
          a.srcUnitId === src &&
          a.destUnitId === u.id,
      )
      .sort((p, q) => tsOf(p) - tsOf(q));
    for (const a of mine) {
      const t = tsOf(a);
      if (ev(a) === REMOVED) {
        if (since !== undefined) spans.push([since, t]);
        since = undefined;
      } else {
        x.applies.push({ t, dest: u.id });
        if (since === undefined) since = t;
      }
    }
    if (since !== undefined) spans.push([since, Infinity]);
    if (spans.length) x.open.set(u.id, spans);
  }
  dawnlightCache.set(src, x);
  return x;
}

let rows = new Map<string, IRow>();
const rowOf = (id: string): IRow => {
  let r = rows.get(id);
  if (!r) {
    r = {
      aw: { p: 0, o: 0 },
      sunsAvatar: { p: 0, o: 0 },
      spends: { sole: 0, shared: 0, elsewhere: 0 },
      spendStretch: { p: 0, o: 0 },
      fresh: 0,
      freshPast: 0,
      freshOnLength: 0,
      restated: 0,
      restatedPast: 0,
      restatedPast2: 0,
      repress: { p: 0, o: 0 },
      pair: { p: 0, o: 0 },
      pairBacked: { p: 0, o: 0 },
      pairCovers: 0,
      pairCast: {},
      pairHit: {},
      unpriced: 0,
      over: {},
      overRestated: {},
      lengths: {},
      lengthsPast: {},
      specs: {},
      talents: {},
      casts: {},
      rounds: 0,
    };
    rows.set(id, r);
  }
  return r;
};
const add = (m: Record<string, IPair>, k: string, past: boolean): void => {
  const x = (m[k] ??= { p: 0, o: 0 });
  if (past) x.p += 1;
  else x.o += 1;
};

/** the talents a caster holds, as `id` (rank 1) or `id×rank` */
function heldTalents(caster: any): string[] {
  const specId = parseInt(caster?.spec ?? "", 10);
  const talents = caster ? talentsOf(caster) : undefined;
  if (Number.isNaN(specId) || !talents?.length) return [];
  const ranks = getPlayerTalentRanks(specId, talents);
  if (!ranks) return [];
  const out: string[] = [];
  for (const [id, rank] of ranks)
    if (rank > 0) out.push(rank > 1 ? `${id}×${rank}` : id);
  for (const id of (caster.info?.pvpTalents ?? []) as string[])
    out.push(`pvp:${id}`);
  return out;
}

export function run(ctx: IRoundCtx): void {
  if (!ctx.firstOwnerOfRound) return;
  const units = ctx.units as any[];
  const byId: Record<string, any> = {};
  for (const u of units) byId[u.id] = u;
  // source → target → aura → tick times (ms, ascending)
  const ticks = new Map<string, number[]>();
  for (const u of units)
    for (const d of (u.damageOut ?? []) as any[]) {
      if (ev(d) !== PERIODIC || !d.spellId) continue;
      const k = `${u.id}|${d.destUnitId}|${d.spellId}`;
      const list = ticks.get(k);
      if (list) list.push(tsOf(d));
      else ticks.set(k, [tsOf(d)]);
    }
  // …and a tick a shield ate whole: the aura was still ticking (codex
  // 85-tk-L8-T290-1 #5)
  for (const u of units)
    for (const m of (u.missesOut ?? []) as any[]) {
      if (ev(m) !== PERIODIC_MISSED || m.missType !== "ABSORB" || !m.spellId)
        continue;
      const k = `${u.id}|${m.destUnitId}|${m.spellId}`;
      const list = ticks.get(k);
      if (list) list.push(tsOf(m));
      else ticks.set(k, [tsOf(m)]);
    }
  if (ticks.size === 0) return;
  for (const list of ticks.values()) list.sort((a, b) => a - b);
  const heldCache = new Map<string, string[]>();
  // GUIDs recur across rounds: the index is this round's
  dawnlightCache.clear();
  const playerIds = new Set((ctx.players as any[]).map((p) => p.id));
  const pastRound = new Set<string>();

  for (const dest of units) {
    const bySpell = new Map<string, any[]>();
    for (const a of (dest.auraEvents ?? []) as any[]) {
      if (!a.spellId || a.destUnitId !== dest.id) continue;
      const list = bySpell.get(a.spellId);
      if (list) list.push(a);
      else bySpell.set(a.spellId, [a]);
    }
    for (const [spellId, all] of bySpell) {
      // insertion order = oldest open copy first
      const open = new Map<string, { anchor: number; fresh: boolean }>();
      // T332: the APPLIED rows the re-broadcast filter drops, by source
      const keptRows = new Set(dropAuraRebroadcasts(all));
      const droppedAt = new Map<string, number[]>();
      for (const a of all) {
        if (keptRows.has(a) || ev(a) !== APPLIED) continue;
        const k = String(a.srcUnitId ?? "");
        const l = droppedAt.get(k);
        if (l) l.push(tsOf(a));
        else droppedAt.set(k, [tsOf(a)]);
      }
      const close = (src: string, endMs: number, ended: boolean): void => {
        const o = open.get(src);
        if (!o) return;
        const tl = ticks.get(`${src}|${dest.id}|${spellId}`);
        if (!tl) return;
        const row = rowOf(spellId);
        const caster = casterUnitOf(byId, src);
        // a holder's copy on a unit that is no player is permanent
        // (`playerTargetsOnly`): no length to check (codex
        // 85-tk-L8-T290-1 #4)
        const playersOnly = durationHoldsOnPlayersOnly(spellId);
        if (playersOnly !== undefined && !playerIds.has(dest.id)) {
          let holds = heldCache.get(src);
          if (!holds) heldCache.set(src, (holds = heldTalents(caster)));
          if (
            holds.some(
              (t) => t === playersOnly || t.startsWith(`${playersOnly}×`),
            )
          ) {
            row.unpriced += 1;
            return;
          }
        }
        // a re-stated copy carries up to 30 % of the length over: a per-hit
        // talent's walk runs on the base plus that share (codex
        // 85-tk-L8-T290-1 #3)
        const plain = o.fresh
          ? undefined
          : buffFullDurationForCaster(spellId, caster, o.anchor);
        const carried = plain === undefined ? 0 : plain * (PANDEMIC - 1);
        const d = buffFullDurationForCaster(spellId, caster, o.anchor, {
          onUnitId: dest.id,
          onUnitAuras: dest.auraEvents,
          carriedSeconds: carried,
          // as the interval builder passes them (T345: Dawnlight)
          allUnits: units,
        });
        if (d === undefined) {
          row.unpriced += 1;
          return;
        }
        let last = -1;
        for (const t of tl) {
          if (t > endMs) break;
          if (t > o.anchor) last = t;
        }
        // the carried share is the base's, not the extensions' earned after
        const allowedMs = (d + carried) * 1000;
        const overMs = last < 0 ? -1 : last - (o.anchor + allowedMs);
        const past = overMs > TOL_MS;
        const check = o.fresh ? "dotPastOfficial" : "dotPastPandemic";
        ctx.bump(check);
        if (!o.fresh) {
          row.restated += 1;
          if (!past) return;
          row.restatedPast += 1;
          if (last - (o.anchor + 2000 * d) > TOL_MS) row.restatedPast2 += 1;
          const b = String(Math.floor(overMs / 1000));
          row.overRestated[b] = (row.overRestated[b] ?? 0) + 1;
        } else {
          row.fresh += 1;
          const dk = String(Math.round(d * 100) / 100);
          row.lengths[dk] = (row.lengths[dk] ?? 0) + 1;
          add(row.specs, String(caster?.spec ?? "?"), past);
          let held = heldCache.get(src);
          if (!held) heldCache.set(src, (held = heldTalents(caster)));
          for (const t of held) add(row.talents, t, past);
          const onLength =
            !past && ended && Math.abs(endMs - (o.anchor + d * 1000)) <= TOL_MS;
          if (onLength) row.freshOnLength += 1;
          if (spellId === DAWNLIGHT) {
            if (held.includes(SUNS_AVATAR))
              add({ x: row.sunsAvatar }, "x", past);
            const until = past ? last : ended ? endMs : last;
            if (awUpInside(byId[src], o.anchor, until))
              add({ x: row.aw }, "x", past);
            const dl = dawnlightIndex(byId, src);
            const spent = ((byId[src]?.auraEvents ?? []) as any[])
              .filter(
                (a) =>
                  String(a.spellId) === "431522" &&
                  (ev(a) === REMOVED || ev(a) === REMOVED_DOSE),
              )
              .map((a) => tsOf(a));
            let doubtful = false;
            for (const c of successesOf(byId[src] ?? {})) {
              const t = tsOf(c);
              if (
                !DAWNLIGHT_SPENDERS.has(String(c.spellId)) ||
                t <= o.anchor + 500 ||
                t > until ||
                (c.destUnitId && !/^0+$/.test(String(c.destUnitId))) ||
                !spent.some((x) => Math.abs(x - t) <= 300)
              )
                continue;
              if (
                dl.applies.some(
                  (x) => x.dest !== dest.id && Math.abs(x.t - t) <= 300,
                )
              ) {
                row.spends.elsewhere += 1;
                doubtful = true;
              } else if (
                [...dl.open].some(
                  ([u, spans]) =>
                    u !== dest.id && spans.some(([a, b]) => a <= t && t <= b),
                )
              ) {
                row.spends.shared += 1;
                doubtful = true;
              } else row.spends.sole += 1;
            }
            if (doubtful) add({ x: row.spendStretch }, "x", past);
          }
          if (past || onLength) {
            const until = past ? last : endMs;
            const seen = new Set<string>();
            let repressed = false;
            for (const c of successesOf(byId[src] ?? {})) {
              const t = tsOf(c);
              if (t <= o.anchor || t > until || !c.spellId) continue;
              seen.add(String(c.spellId));
              if (
                t > o.anchor + 1000 &&
                c.destUnitId === dest.id &&
                nameOf(c.spellId) === nameOf(spellId)
              )
                repressed = true;
            }
            for (const id of seen) add(row.casts, id, past);
            const inside = (droppedAt.get(src) ?? []).filter(
              (t) => t > o.anchor + 1000 && t <= until,
            );
            const lastPair = inside[inside.length - 1];
            if (lastPair !== undefined) {
              add({ x: row.pair }, "x", past);
              const backed = successesOf(byId[src] ?? {}).some(
                (c: any) =>
                  c.destUnitId === dest.id &&
                  !!c.spellId &&
                  nameOf(c.spellId) === nameOf(spellId) &&
                  tsOf(c) <= lastPair &&
                  lastPair - tsOf(c) <= 500,
              );
              if (backed) add({ x: row.pairBacked }, "x", past);
              let before: string | undefined;
              for (const c of successesOf(byId[src] ?? {})) {
                const dt = lastPair - tsOf(c);
                if (dt >= 0 && dt <= 500 && c.spellId)
                  before = String(c.spellId);
              }
              add(row.pairCast, before ?? "none", past);
              const hits = new Set<string>();
              for (const h of ((byId[src] ?? {}).damageOut ?? []) as any[]) {
                const hit = hitSpellOf(h);
                if (h.destUnitId !== dest.id || !hit) continue;
                if (hit === spellId) continue;
                if (Math.abs(tsOf(h) - lastPair) <= PAIR_HIT_MS) hits.add(hit);
              }
              if (hits.size === 0) add(row.pairHit, "none", past);
              for (const id of hits) add(row.pairHit, id, past);
              if (past && last - (lastPair + d * PANDEMIC * 1000) <= TOL_MS)
                row.pairCovers += 1;
            }
            if (repressed) {
              if (past) row.repress.p += 1;
              else row.repress.o += 1;
            }
          }
          if (past) row.lengthsPast[dk] = (row.lengthsPast[dk] ?? 0) + 1;
          if (
            CAST_PARAM_DURATIONS[spellId] &&
            castParamAt(caster, spellId, o.anchor) === null
          ) {
            let near: string | undefined;
            for (const c of successesOf(byId[src] ?? {})) {
              const dt = o.anchor - tsOf(c);
              if (dt >= -CAST_PARAM_TRAIL_MS && dt <= CAST_PARAM_WINDOW_MS)
                near = String(c.spellId);
            }
            const k = `${spellId}|${near ?? "none"}`;
            let u = unpressed.get(k);
            if (!u) unpressed.set(k, (u = { n: 0, past: 0, ran: {} }));
            u.n += 1;
            if (past) u.past += 1;
            if (last > 0) {
              const b = String(Math.floor((last - o.anchor) / 1000));
              u.ran[b] = (u.ran[b] ?? 0) + 1;
            }
          }
          // the nominees: what each would leave past
          const forAura = NOMINEES.filter((n) => n.auras.includes(spellId));
          if (forAura.length > 0) {
            const mine = forAura.filter(
              (n) =>
                (n.spec === undefined || String(caster?.spec) === n.spec) &&
                (n.talent === undefined ||
                  held!.some(
                    (t) => t === n.talent || t.startsWith(`${n.talent}×`),
                  )),
            );
            if (mine.length === 0) {
              for (const n of forAura) {
                const x = nomOf(n.key);
                x.others += 1;
                if (past) x.othersPast += 1;
              }
            } else {
              const judge = (set: readonly INominee[]) => {
                let modelEnd = o.anchor + d * 1000;
                for (const n of set) {
                  if (n.totalS !== undefined)
                    modelEnd = Math.max(modelEnd, o.anchor + n.totalS * 1000);
                  if (n.flatS !== undefined) modelEnd += n.flatS * 1000;
                }
                const events: Array<{ t: number; addMs: number }> = [];
                for (const n of set) {
                  if (n.casts && n.perEventS !== undefined) {
                    const spent = n.consumes
                      ? ((byId[src]?.auraEvents ?? []) as any[])
                          .filter(
                            (a) =>
                              String(a.spellId) === n.consumes &&
                              (ev(a) === REMOVED || ev(a) === REMOVED_DOSE),
                          )
                          .map((a) => tsOf(a))
                      : undefined;
                    for (const c of successesOf(byId[src] ?? {})) {
                      const t = tsOf(c);
                      if (!c.spellId || !n.casts.includes(nameOf(c.spellId)))
                        continue;
                      if (t <= o.anchor + (n.minAfterS ?? 0) * 1000) continue;
                      if (
                        n.castOnTarget &&
                        c.destUnitId &&
                        c.destUnitId !== dest.id &&
                        !/^0+$/.test(String(c.destUnitId))
                      )
                        continue;
                      if (spent && !spent.some((x) => Math.abs(x - t) <= 300))
                        continue;
                      events.push({ t, addMs: n.perEventS * 1000 });
                    }
                    continue;
                  }
                  if (!n.events || n.perEventS === undefined) continue;
                  // one event per landed attack: the attack's own outcome
                  // rows, each damage row and each SPELL_MISSED / ABSORB (a
                  // fully absorbed hit) — never the shield's SPELL_ABSORBED
                  // rows, which a partly absorbed hit logs beside its damage
                  // row, one per shield, sometimes a millisecond apart (codex
                  // 85-tk-L8-T290-1c #2 0284fcd9 r0 39.459 s; 1e #1 77.040 /
                  // 77.041 s); two hits in one millisecond stay two (1d #1:
                  // 1215 08d8c005 r5 80.449 s, two Epidemic rows).
                  const evs = n.events;
                  const outcomes = [
                    ...((byId[src]?.damageOut ?? []) as any[]).filter(
                      (h) => ev(h) !== "SPELL_ABSORBED",
                    ),
                    // the misses of its summons too: parser-compat folds a
                    // summon's damage into its owner's damageOut but not its
                    // misses (codex 85-tk-L8-T290-1f: e6206e4e r0, High
                    // Inquisitor Whitemane's fully absorbed Death Coil at
                    // 141.501 s)
                    ...[
                      byId[src],
                      ...units.filter(
                        (u) => byId[src] && foldsIntoOwner(u, byId[src]),
                      ),
                    ].flatMap((u) =>
                      ((u?.missesOut ?? []) as any[]).filter(
                        (m) => m.missType === "ABSORB",
                      ),
                    ),
                  ];
                  for (const h of outcomes)
                    if (
                      h.destUnitId === dest.id &&
                      h.spellId &&
                      evs.includes(nameOf(h.spellId))
                    )
                      events.push({ t: tsOf(h), addMs: n.perEventS * 1000 });
                }
                events.sort((a, b) => a.t - b.t);
                for (const e of events)
                  if (e.t > o.anchor && e.t <= modelEnd + TOL_MS)
                    modelEnd += e.addMs;
                const overAfterMs = last < 0 ? -1 : last - modelEnd;
                const pastAfter = overAfterMs > TOL_MS;
                const onAfter =
                  !pastAfter && ended && Math.abs(endMs - modelEnd) <= TOL_MS;
                return { overAfterMs, pastAfter, onAfter };
              };
              const { overAfterMs, pastAfter, onAfter } = judge(mine);
              for (const n of mine) {
                const x = nomOf(n.key);
                const alone =
                  mine.length === 1 ? { pastAfter, onAfter } : judge([n]);
                if (alone.pastAfter) x.pastAlone += 1;
                if (alone.onAfter) x.onLengthAlone += 1;
                x.n += 1;
                if (past) x.pastBefore += 1;
                if (onLength) x.onLengthBefore += 1;
                if (onAfter) x.onLengthAfter += 1;
                if (pastAfter) {
                  x.pastAfter += 1;
                  const b = String(Math.floor(overAfterMs / 1000));
                  x.overAfter[b] = (x.overAfter[b] ?? 0) + 1;
                }
              }
            }
          }
          if (!past) return;
          row.freshPast += 1;
          const b = String(Math.floor(overMs / 1000));
          row.over[b] = (row.over[b] ?? 0) + 1;
          if (!pastRound.has(spellId)) {
            pastRound.add(spellId);
            row.rounds += 1;
          }
        }
        ctx.violate(
          check,
          o.fresh ? "fresh" : "restated",
          o.anchor,
          `${dest.id}#${src}#${spellId}#${Math.floor((o.anchor - ctx.start) / 1000)}`,
          `${nameOf(spellId)} (${spellId}) from ${caster?.spec ?? "?"} stated ${fmtS((o.anchor - ctx.start) / 1000)}, priced ${d}s${o.fresh ? "" : ` + ${carried.toFixed(1)}s carried`}, last tick ${fmtS((last - ctx.start) / 1000)} = ${(overMs / 1000).toFixed(1)}s past; next row ${ended ? "REMOVED" : endMs >= ctx.end ? "round end" : "re-stated"} at ${fmtS((endMs - ctx.start) / 1000)}`,
        );
      };
      for (const a of dropAuraRebroadcasts(all)) {
        const src = String(a.srcUnitId ?? "");
        const e = ev(a);
        const t = tsOf(a);
        if (e === APPLIED || e === REFRESH || e === DOSE) {
          const had = open.has(src);
          // a copy first seen at a REFRESH (its APPLIED before the log's
          // window) is a re-stated one (codex 85-tk-L8-T290-1 #9)
          if (had) close(src, t, false);
          open.delete(src);
          open.set(src, { anchor: t, fresh: !had && e === APPLIED });
        } else if (ENDS.has(e)) {
          // the row's own source first, else the oldest open copy
          const key = open.has(src) ? src : open.keys().next().value;
          if (key === undefined) continue;
          close(key, t, true);
          open.delete(key);
        }
      }
      for (const src of [...open.keys()]) close(src, ctx.end, false);
    }
  }
}

const pct = (a: number, b: number): string =>
  b === 0 ? "-" : `${((100 * a) / b).toFixed(0)}%`;
/** every bin in order; whole seconds from 30 on fold into `30+` */
const hist = (h: Record<string, number>, fold = true): string => {
  const bins = new Map<string, number>();
  for (const [s, n] of Object.entries(h).sort(
    (a, b) => Number(a[0]) - Number(b[0]),
  )) {
    const k = fold && Number(s) >= 30 ? "30+" : s;
    bins.set(k, (bins.get(k) ?? 0) + n);
  }
  return [...bins].map(([s, n]) => `${s}:${n}`).join(" ");
};

/** the keys whose past share differs most from the rest, with a floor */
function splits(
  m: Record<string, IPair>,
  pastAll: number,
  otherAll: number,
  label: (k: string) => string,
  top: number,
): string[] {
  const out: Array<{ gap: number; s: string }> = [];
  for (const [k, { p, o }] of Object.entries(m)) {
    if (p + o < 10) continue;
    // share of the past stretches with the key − share of the others with it
    const gap = p / Math.max(1, pastAll) - o / Math.max(1, otherAll);
    out.push({
      gap,
      s: `${label(k)} ${p}/${pastAll} vs ${o}/${otherAll}`,
    });
  }
  return out
    .sort((a, b) => Math.abs(b.gap) - Math.abs(a.gap))
    .slice(0, top)
    .map((x) => `${x.gap >= 0 ? "+" : ""}${(100 * x.gap).toFixed(0)}pp ${x.s}`);
}

export function report(): string[] {
  const list = [...rows].sort(
    (a, b) =>
      b[1].freshPast + b[1].restatedPast - (a[1].freshPast + a[1].restatedPast),
  );
  const lines = [
    "t290 — periodic auras past their official length (fresh = opens on an APPLIED; restated = opens on a REFRESH / DOSE / APPLIED over an open copy, allowed ×1.3)",
  ];
  const talentLabel = (k: string): string => {
    const id = k.replace(/^pvp:/, "").replace(/×\d+$/, "");
    return `${nameOf(id, id)} (${k})`;
  };
  for (const [id, r] of list) {
    // a per-hit priced aura prints even when little is past: its row is
    // the before / after of the extension (T344: Melt Armor 0 past)
    if (r.freshPast + r.restatedPast < 20 && !TOOLTIP_PER_HIT_DURATIONS[id])
      continue;
    lines.push(
      `  ${nameOf(id, id)} (${id}): fresh ${r.freshPast}/${r.fresh} past (${pct(r.freshPast, r.fresh)}), ${r.freshOnLength} ended on length, ${r.rounds} rounds; restated ${r.restatedPast}/${r.restated} past ×1.3 (${pct(r.restatedPast, r.restated)}), ${r.restatedPast2} past ×2; unpriced ${r.unpriced}`,
    );
    lines.push(
      `      own-name cast on the target inside the stretch: ${r.repress.p}/${r.freshPast} of the past, ${r.repress.o}/${r.freshOnLength} of those ended on length | past by priced s ${Object.entries(
        r.lengthsPast,
      )
        .sort((a, b) => Number(a[0]) - Number(b[0]))
        .map(([k, n]) => `${k}:${n}/${r.lengths[k] ?? 0}`)
        .join(" ")}`,
    );
    lines.push(
      `      a dropped REMOVED → APPLIED pair of the copy inside the stretch (T332): ${r.pair.p}/${r.freshPast} of the past (cast-backed ${r.pairBacked.p}; last tick within 1.3 × length of the last pair ${r.pairCovers}), ${r.pair.o}/${r.freshOnLength} of those ended on length (cast-backed ${r.pairBacked.o})`,
    );
    if (r.pair.p + r.pair.o > 0)
      lines.push(
        `      the source's damage rows on the target within ${PAIR_HIT_MS} ms of that pair (T343), past/on length: ${Object.entries(
          r.pairHit,
        )
          .sort((a, b) => b[1].p + b[1].o - (a[1].p + a[1].o))
          .slice(0, 8)
          .map(
            ([k, v]) =>
              `${k === "none" ? "none" : `${nameOf(k, k)} ${k}`} ${v.p}/${v.o}`,
          )
          .join("; ")}`,
      );
    if (r.pair.p + r.pair.o > 0)
      lines.push(
        `      the source's last cast in the 0.5 s before that pair, past/on length: ${Object.entries(
          r.pairCast,
        )
          .sort((a, b) => b[1].p + b[1].o - (a[1].p + a[1].o))
          .slice(0, 8)
          .map(
            ([k, v]) =>
              `${k === "none" ? "none" : `${nameOf(k, k)} ${k}`} ${v.p}/${v.o}`,
          )
          .join("; ")}`,
      );
    if (id === DAWNLIGHT)
      lines.push(
        `      T345 fresh stretches past/not past: an Avenging Wrath aura of the caster up inside (31884 / 454351 / 454373) ${r.aw.p}/${r.aw.o}; caster holds Sun's Avatar 431425 ${r.sunsAvatar.p}/${r.sunsAvatar.o}`,
      );
    if (id === DAWNLIGHT)
      lines.push(
        `      T345 targetless charge spends (Divine Storm) inside the stretch: the caster's sole copy (extends) ${r.spends.sole}, another copy of the caster open (cannot be placed, extends none) ${r.spends.shared}, the caster applied one elsewhere within 300 ms (went there) ${r.spends.elsewhere}; stretches with a shared / elsewhere spend past/not past ${r.spendStretch.p}/${r.spendStretch.o}`,
      );
    lines.push(
      `      priced s:n ${hist(r.lengths, false)} | fresh over s:n ${hist(r.over)} | restated over s:n ${hist(r.overRestated)}`,
    );
    lines.push(
      `      spec past/all ${Object.entries(r.specs)
        .sort((a, b) => b[1].p + b[1].o - (a[1].p + a[1].o))
        .slice(0, 6)
        .map(([s, { p, o }]) => `${s}:${p}/${p + o}`)
        .join(" ")}`,
    );
    if (r.freshPast < 10) continue;
    const notPast = r.fresh - r.freshPast;
    for (const s of splits(r.talents, r.freshPast, notPast, talentLabel, 8))
      lines.push(`      talent ${s}`);
    for (const s of splits(
      r.casts,
      r.freshPast,
      r.freshOnLength,
      (k) => `${nameOf(k, k)} (${k})`,
      8,
    ))
      lines.push(`      cast   ${s}`);
  }
  lines.push(
    "  cast-parameter auras applied with no producing cast read (aura | nearest cast of the source ≤ 400 ms before): applications, past, seconds run s:n",
  );
  for (const [k, u] of [...unpressed].sort((x, y) => y[1].n - x[1].n)) {
    const [aura, near] = k.split("|");
    lines.push(
      `    ${nameOf(aura, aura)} (${aura}) | ${near === "none" ? "none" : `${nameOf(near, near)} (${near})`}: ${u.n}, past ${u.past}; ran ${hist(u.ran)}`,
    );
  }
  lines.push(
    "  nominees (DB2 / tooltip; holders' fresh stretches, every nominee the caster holds applied together):",
  );
  for (const n of NOMINEES) {
    const x = noms.get(n.key);
    if (!x) {
      lines.push(`    ${n.key}: no stretch`);
      continue;
    }
    lines.push(
      `    ${n.key} → ${n.auras.map((a) => nameOf(a, a)).join(" / ")}: holders ${x.n}, past ${x.pastBefore} → ${x.pastAfter}, ended on length ${x.onLengthBefore} → ${x.onLengthAfter}; this nominee alone: past ${x.pastAlone}, on length ${x.onLengthAlone}; still over s:n ${hist(x.overAfter)}; casters with no nominee ${x.othersPast}/${x.others} past`,
    );
  }
  const quiet = list.filter(
    ([, r]) => r.freshPast + r.restatedPast === 0 && r.fresh >= 50,
  );
  lines.push(
    `  never past, ≥ 50 fresh stretches (${quiet.length}): ${quiet
      .slice(0, 60)
      .map(([id, r]) => `${nameOf(id, id)} ${r.fresh}`)
      .join(", ")}`,
  );
  return lines;
}

export const state = () => ({ rows, noms, unpressed });
export const load = (s: ReturnType<typeof state>): void => {
  ({ rows, noms, unpressed } = s);
};
