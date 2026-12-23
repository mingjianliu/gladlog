/** One instance per round. Read-only retrospective evidence.
 * A carrier and the shields that it periodically puts up are different
 * lifetimes. A visibility snapshot is neither a button nor a renewal. */
import {
  type AtomicArenaCombat,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";

import { abilityProfile } from "../data/abilityProfile";
import { triggeredEffectAurasOfCast } from "../data/castEffectAuras";
import type { IAuraInterval } from "./auraIntervals";
import {
  type BloodShieldReceipt,
  bloodShieldReceipts,
  deathStrikeShield,
} from "./bloodShieldReceipt";
import { buffFullDurationForCaster } from "./buffDuration";
import {
  absorbedDuring,
  ALLY_SHIELD_CARRIER_END_SLACK_MS,
  ALLY_SHIELD_CARRIER_LAND_MAX_MS,
  allyShieldCarrierSpansMs,
  type ISaveAuraInterval,
  isStolenAuraAcquisition,
  OWN_SHIELD_PRESS_LOOKBACK_MS,
  ownPressedShieldSpansMs,
  readDefensiveAuraIntervals,
  SAVE_CAST_AURA_PAIR_S,
} from "./enemyDefensives";
import { isResyncBatchAt } from "./resyncBatch";

type Span = { fromMs: number; toMs: number };
type Evidence = {
  via: "carrier-relisted" | "shield-relisted";
  pressMs: number;
  carrierId: string;
  landedMs: number;
  relistedMs: number;
  limitMs: number;
  hits: number[];
};
export interface ShieldLife {
  holderId: string;
  casterId: string;
  spellId: string;
  logged: Span;
  inferredEnd: boolean;
  coverage: Span[];
  evidence?: Evidence;
  observedPresses?: BloodShieldReceipt[];
}
type Aura = NonNullable<ICombatUnit["auraEvents"]>[number];
type Cast = NonNullable<ICombatUnit["spellCastEvents"]>[number];
type Absorb = NonNullable<ICombatUnit["absorbsIn"]>[number];
type Index = { auras: Map<string, Aura[]>; absorbs: Map<string, Absorb[]> };
function append<T>(m: Map<string, T[]>, key: string, x: T) {
  const list = m.get(key);
  if (list) list.push(x);
  else m.set(key, [x]);
}
const keyOf = (src: string | undefined, id: string | undefined) =>
  src + "|" + id;
const up = (a: Aura) => a.logLine.event === LogEvent.SPELL_AURA_APPLIED;
const off = (a: Aura) => a.logLine.event === LogEvent.SPELL_AURA_REMOVED;

/**
 * The parts of one run of a shield aura on `holder` during which it is an
 * own pressed shield (`ownPressedShieldSpansMs`), with the run as the kill
 * windows read it: an end the builder inferred runs on while the log shows
 * the shield absorbing for its holder (up to its next application), a start
 * the log re-stated late (`isResyncBatchAt`) begins at its first absorb
 * since the previous run, a stolen copy counts for nothing, and the caster
 * is whoever pressed it. One reading for the kill windows' `defenseless`
 * spans and KILL ATTEMPTS' `ownShieldAbsorbedIn` (pipeline T511, codex
 * 85-tk-L6-T511-1: a Holy Bulwark 78 s past its press, a Chi Cocoon carried
 * by Enveloping Mist).
 */
export function ownPressedShieldRunSpansMs(
  holder: ICombatUnit,
  iv: ISaveAuraInterval,
  /** the holder's runs of one spell */
  intervalsOfSpell: (spellId: string) => readonly ISaveAuraInterval[],
  /** the holder's side */
  enemies: readonly ICombatUnit[],
  allUnits: readonly ICombatUnit[],
  matchStartMs: number,
): Array<{ fromMs: number; toMs: number }> {
  // an end the builder inferred (the official length — no REMOVED) is
  // no end while the log shows the shield still absorbing for its
  // holder (codex 20-F16-15 #1, 2d35e62f r1: Holy Bulwark pressed
  // 373.457 s, inferred to 393.457 s, its own absorbs at 398.3–402.8 s
  // — the span read defenseless 393.5–403.0 s)
  // …up to the shield's next application, whose own absorbs they are
  // (codex 20-F17-04 #1: a shield at 10 s with no REMOVED, re-applied
  // at 100 s, read 10–102 s off the second one's absorb)
  // (read only for an inferred end, over the holder's runs of this
  // spell alone — T39: every interval filtered the holder's whole list)
  const nextApplicationMs = (): number =>
    Math.min(
      Infinity,
      ...intervalsOfSpell(iv.spellId)
        .filter((o) => o.fromS > iv.fromS)
        .map((o) => matchStartMs + o.fromS * 1000),
    );
  let lastOwnAbsorbMs = -Infinity;
  if (iv.inferredEnd) {
    const nextMs = nextApplicationMs();
    lastOwnAbsorbMs = Math.max(
      -Infinity,
      ...(holder.absorbsIn ?? [])
        .filter(
          (a) =>
            a.spellId === iv.spellId &&
            a.srcUnitId === iv.srcUnitId &&
            a.timestamp > matchStartMs + iv.toS * 1000 &&
            a.timestamp < nextMs,
        )
        .map((a) => a.timestamp),
    );
  }
  const runEndMs = Math.max(matchStartMs + iv.toS * 1000, lastOwnAbsorbMs);
  // …and a start the log wrote late — the run re-stated when its unseen
  // holder came back (`isResyncBatchAt`) — is no start while the shield
  // was already absorbing for it before, back to its previous run's end
  // (fact11 D19, 7708f698 r0 1:06: an ally's no-target Void Shield
  // pressed at 33.018, the vanished rogue's absorbs from 33.471, its
  // APPLIED re-stated at 34.189 — 1.17 s after the press, past
  // `ALLY_SHIELD_PRESS_PAIR_MS`, and the run counted for nothing inside
  // `defenseless 1:14–1:22`)
  const loggedStartMs = matchStartMs + iv.fromS * 1000;
  const prevRunEndMs = (): number =>
    Math.max(
      -Infinity,
      ...intervalsOfSpell(iv.spellId)
        .filter((o) => o.toS < iv.fromS)
        .map((o) => matchStartMs + o.toS * 1000),
    );
  let runStartMs = loggedStartMs;
  if (isResyncBatchAt(holder, loggedStartMs)) {
    const prevEndMs = prevRunEndMs();
    runStartMs = Math.min(
      loggedStartMs,
      ...(holder.absorbsIn ?? [])
        .filter(
          (a) =>
            a.spellId === iv.spellId &&
            a.srcUnitId === iv.srcUnitId &&
            a.timestamp > prevEndMs &&
            a.timestamp < loggedStartMs,
        )
        .map((a) => a.timestamp),
    );
  }
  // the caster is whoever pressed it, on either side: a shield absorbs
  // the attackers' damage whoever cast it (T127, fact13 D35: b8a9f3e3 r0,
  // a priest's Void Shield went onto the warlock it had Mind-Controlled
  // in the ms the control ended, 118k, and absorbed 117k of the priest's
  // own team's damage inside `defenseless 0:56–1:12`)
  // …but not a copy the holder stole: it keeps its victim's caster as
  // its source, and a stolen shield does not count (user ruling
  // 2026-10-30, #167; batch review 80-PIPE-87-B78)
  // (checked from the reconstructed start: batch review 80-PIPE-97-B85)
  const shieldCaster = isStolenAuraAcquisition(
    holder,
    iv.spellId,
    runStartMs,
    loggedStartMs,
  )
    ? undefined
    : (enemies.find((u) => u.id === iv.srcUnitId) ??
      allUnits.find((u) => u.id === iv.srcUnitId));
  const shieldSpans = shieldCaster
    ? ownPressedShieldSpansMs(
        holder,
        iv.spellId,
        runStartMs,
        runEndMs,
        shieldCaster,
        loggedStartMs,
      )
    : [];
  return shieldSpans;
}

export class DefensiveState {
  private readonly index = new Map<ICombatUnit, Index>();
  private readonly bloodShieldPresses = new WeakMap<ICombatUnit, BloodShieldReceipt[]>();
  private readonly histories = new Map<string, ShieldLife[]>();
  private readonly shieldSpans = new WeakMap<ISaveAuraInterval, Span[]>();
  private readonly carriers = new Map<
    string,
    ReturnType<typeof allyShieldCarrierSpansMs>
  >();
  private data(holder: ICombatUnit) {
    let db = this.index.get(holder);
    if (db) return db;
    db = { auras: new Map(), absorbs: new Map() };
    for (const a of holder.auraEvents ?? []) {
      if (
        a.destUnitId === holder.id &&
        (up(a) || off(a) || a.logLine.event === LogEvent.SPELL_AURA_REFRESH)
      )
        append(db.auras, keyOf(a.srcUnitId, a.spellId), a);
    }
    for (const x of holder.absorbsIn ?? []) {
      if (x.absorbedAmount)
        append(db.absorbs, keyOf(x.srcUnitId, x.spellId), x);
    }
    this.index.set(holder, db);
    return db;
  }
  /** No evidence of a pressed shield does not establish defenselessness. */
  shieldAt(holderId: string, atMs: number) {
    const active = (this.histories.get(holderId) ?? []).filter((l) =>
      l.coverage.some((s) => s.fromMs <= atMs && atMs <= s.toMs),
    );
    return {
      state: active.length ? ("covered" as const) : ("unknown" as const),
      active,
    };
  }
  get lives() {
    return Array.from(this.histories.values()).flat();
  }
  private directRelisting(
    holder: ICombatUnit,
    caster: ICombatUnit,
    spellId: string,
    from: number,
  ): { pressMs: number; limitMs: number } | undefined {
    if (!isResyncBatchAt(holder, from)) return;
    const rows = (holder.auraEvents ?? []).filter(
      (a) =>
        a.destUnitId === holder.id &&
        a.spellId === spellId &&
        (a.srcUnitId === caster.id ||
          !a.srcUnitId ||
          a.srcUnitId === "0000000000000000"),
    );
    if (
      !rows.some(
        (a) => up(a) && a.timestamp === from && a.srcUnitId === caster.id,
      )
    )
      return;
    const target = (c: Cast) =>
      c.destUnitId === holder.id ||
      (holder.id === caster.id &&
        (!c.destUnitId ||
          // Divine Shield's untargeted success carries a zero GUID. The
          // self aura above still has to identify both caster and holder.
          (spellId === "642" && c.destUnitId === "0000000000000000")));
    const presses = (caster.spellCastEvents ?? []).filter(
      (c) =>
        c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        c.spellId === spellId &&
        c.timestamp >= from - OWN_SHIELD_PRESS_LOOKBACK_MS &&
        c.timestamp < from,
    );
    const press = presses.at(-1);
    // Two targets at the same instant leave the cast attribution ambiguous.
    // Repeated rows naming the same target still give one timing witness.
    if (
      !press ||
      !target(press) ||
      presses.some((c) => c.timestamp === press.timestamp && !target(c)) ||
      isStolenAuraAcquisition(holder, spellId, press.timestamp, from)
    )
      return;
    // An earlier aura mutation could belong to another application. Include
    // a removal with missing source, which the aura builder can match to ours.
    const previous = rows.filter((a) => a.timestamp < from).at(-1);
    if (previous && (previous.timestamp >= press.timestamp || !off(previous)))
      return;
    const duration = buffFullDurationForCaster(
      spellId,
      caster,
      press.timestamp,
    );
    const limitMs = press.timestamp + (duration ?? 0) * 1000;
    if (!duration || limitMs < from) return;
    return { pressMs: press.timestamp, limitMs };
  }

  /** The first visible aura row can arrive after its targeted cast. Its
   * inferred end cannot get a new budget at that visibility boundary. */
  boundedAuraIntervals<T extends IAuraInterval>(
    holder: ICombatUnit,
    intervals: T[],
    units: Readonly<Record<string, ICombatUnit>>,
    startMs: number,
  ): T[] {
    return intervals.map((iv) => {
      if (
        !iv.inferredEnd ||
        iv.inferredStart ||
        !iv.srcUnitId ||
        (iv.capFromS !== undefined && iv.capFromS !== iv.fromS)
      )
        return iv;
      const from = Math.round(startMs + iv.fromS * 1000);
      const caster = iv.srcUnitId === holder.id ? holder : units[iv.srcUnitId];
      if (!caster || caster.reaction !== holder.reaction) return iv;
      const relisted = this.directRelisting(holder, caster, iv.spellId, from);
      if (!relisted || from - relisted.pressMs <= SAVE_CAST_AURA_PAIR_S * 1000)
        return iv;
      const limitS = (relisted.limitMs - startMs) / 1000;
      if (limitS >= iv.toS) return iv;
      const witnesses = this.data(holder).absorbs.get(
        keyOf(caster.id, iv.spellId),
      );
      if (
        witnesses?.some(
          (a) =>
            a.logLine.timestamp > relisted.limitMs &&
            a.logLine.timestamp <= startMs + iv.toS * 1000,
        )
      )
        return iv;
      return {
        ...iv,
        toS: limitS,
        capFromS: (relisted.pressMs - startMs) / 1000,
        capToS: limitS,
        anchorsS: undefined,
        anchorCapsS: undefined,
      };
    });
  }

  /** The direct pairing for the external shield reader and kill attempts. */
  relistedExternalShieldAura(
    holder: ICombatUnit,
    caster: ICombatUnit,
    spellId: string,
    intervals: readonly ISaveAuraInterval[],
    pressMs: number,
    startMs: number,
  ): ISaveAuraInterval | undefined {
    if (holder.id === caster.id || holder.reaction !== caster.reaction) return;
    return intervals.find(
      (iv) =>
        iv.spellId === spellId &&
        iv.srcUnitId === caster.id &&
        !iv.inferredStart &&
        !iv.startedByRepress &&
        this.directRelisting(
          holder,
          caster,
          spellId,
          Math.round(startMs + iv.fromS * 1000),
        )?.pressMs === pressMs,
    );
  }

  /** Add solely the directly witnessed absorb rows before the aura's first
   * visibility update. Preserve the logged application and its own end. */
  externalShieldAbsorbed(
    holder: ICombatUnit,
    caster: ICombatUnit,
    iv: ISaveAuraInterval,
    startMs: number,
    pressS?: number,
  ): number | undefined {
    if (
      iv.inferredStart ||
      iv.startedByRepress ||
      iv.srcUnitId !== caster.id ||
      holder.reaction !== caster.reaction
    )
      return absorbedDuring(holder, iv, startMs);
    // T597. A paired press already supplies the start to the shared absorb
    // reader. Do not add the same pre-application receipts again below.
    if (iv.spellId === "410358" && pressS !== undefined && pressS <= iv.fromS)
      return absorbedDuring(holder, iv, startMs, pressS);
    const logged = absorbedDuring(holder, iv, startMs);
    const from = Math.round(startMs + iv.fromS * 1000);
    const to = Math.round(startMs + iv.toS * 1000);
    // The aura interval builder can already have backdated the start to
    // this press. The first actual APPLIED still owns the absorb reader's
    // floor, so resolve that raw row even for a backdated interval.
    const listed = this.data(holder)
      .auras.get(keyOf(caster.id, iv.spellId))
      ?.find((a) => up(a) && a.timestamp >= from && a.timestamp <= to);
    if (!listed) return logged;
    const relisted = this.directRelisting(
      holder,
      caster,
      iv.spellId,
      listed.timestamp,
    );
    if (!relisted || (listed.timestamp !== from && relisted.pressMs !== from))
      return logged;
    const earlier = this.data(holder).absorbs.get(keyOf(caster.id, iv.spellId));
    const before = (earlier ?? []).reduce((sum, row) => {
      const at = row.logLine.timestamp;
      return at > relisted.pressMs && at < listed.timestamp && at <= to
        ? sum + row.absorbedAmount
        : sum;
    }, 0);
    return before ? (logged ?? 0) + before : logged;
  }
  private link(
    holder: ICombatUnit,
    caster: ICombatUnit,
    spellId: string,
    from: number,
    hits: number[],
  ): Evidence | undefined {
    if (
      holder.id === caster.id ||
      caster.reaction !== holder.reaction ||
      isStolenAuraAcquisition(holder, spellId, from)
    )
      return;
    const db = this.data(holder);
    const casts = (caster.spellCastEvents ?? []).filter(
      (c: Cast) =>
        c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        c.timestamp >= from - OWN_SHIELD_PRESS_LOOKBACK_MS &&
        c.timestamp <= from &&
        // Only carrier links use this list. A self-targeted cast may put
        // a copy on an ally. allyShieldCarrierSpansMs must independently
        // confirm that initial landing on the actual holder.
        (c.destUnitId === holder.id || c.destUnitId === caster.id),
    );
    const direct = this.directRelisting(holder, caster, spellId, from);
    if (direct)
      return {
        via: "shield-relisted",
        ...direct,
        carrierId: spellId,
        landedMs: from,
        relistedMs: from,
        hits,
      };
    const key = keyOf(holder.id, keyOf(caster.id, spellId));
    let spans = this.carriers.get(key);
    if (!spans) {
      spans = allyShieldCarrierSpansMs(holder, caster, spellId);
      this.carriers.set(key, spans);
    }
    // Keep the existing press/landing and reset rules. Only reconsider a
    // cut at a repeated APPLIED in a mass visibility update. An intervening
    // removal, unpaired REFRESH or isolated application still cuts the link.
    for (const p of spans) {
      if (p.toMs >= from || from - p.pressMs > OWN_SHIELD_PRESS_LOOKBACK_MS)
        continue;
      const cast = casts.find((c) => c.timestamp === p.pressMs);
      if (!cast?.spellId) continue;
      // The span omits cast and aura IDs. Reject ambiguous simultaneous
      // casts (including self casts that could copy to this target).
      if (
        (caster.spellCastEvents ?? []).filter(
          (c) =>
            c.timestamp === p.pressMs &&
            c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
            (c.destUnitId === holder.id || c.destUnitId === caster.id),
        ).length !== 1
      )
        continue;
      const ids = triggeredEffectAurasOfCast(cast.spellId).filter(
        (id) => id !== spellId,
      );
      if (ids.length !== 1) continue;
      const id = ids[0]!;
      const rows = db.auras.get(keyOf(caster.id, id)) ?? [];
      if (!rows.some((a) => !off(a) && a.timestamp === p.fromMs)) continue;
      const later = rows.filter(
        (a) => a.timestamp >= p.fromMs && a.timestamp <= from,
      );
      const batch = later.find((a) => up(a) && a.timestamp > p.toMs);
      if (
        !batch ||
        batch.timestamp !== p.toMs + 1 ||
        !isResyncBatchAt(holder, batch.timestamp)
      )
        continue;
      // A logged removal can prove a longer lifetime (e.g. a refreshed
      // Holy Bulwark). With no uninterrupted end, use the nominal limit.
      const duration = buffFullDurationForCaster(id, caster, p.pressMs);
      if (!duration) continue;
      const stop = rows.find(
        (a) =>
          a.timestamp > p.fromMs &&
          (off(a) ||
            (a.timestamp > p.pressMs + ALLY_SHIELD_CARRIER_LAND_MAX_MS &&
              (!up(a) || !isResyncBatchAt(holder, a.timestamp)))),
      );
      // T621: expiry limits the start of the last pulse. Its shield
      // has its own lifetime, including when logged beside REMOVED.
      const lastStart =
        stop && off(stop)
          ? stop.timestamp + ALLY_SHIELD_CARRIER_END_SLACK_MS
          : p.fromMs + duration * 1000;
      if (from > lastStart) continue;
      if (
        later.some((a) =>
          off(a)
            ? a !== stop
            : a.timestamp > p.pressMs + ALLY_SHIELD_CARRIER_LAND_MAX_MS &&
              (!up(a) ||
                !isResyncBatchAt(holder, a.timestamp) ||
                (stop && a.timestamp >= stop.timestamp)),
        )
      )
        continue;
      if (
        casts.some((c) => c.spellId === cast.spellId && c.timestamp > p.pressMs)
      )
        continue;
      return {
        via: "carrier-relisted",
        pressMs: p.pressMs,
        carrierId: id,
        landedMs: p.fromMs,
        relistedMs: batch.timestamp,
        limitMs: p.pressMs + OWN_SHIELD_PRESS_LOOKBACK_MS,
        hits,
      };
    }
  }
  read(...args: Parameters<typeof ownPressedShieldRunSpansMs>): Span[] {
    const [, iv] = args;
    let spans = this.shieldSpans.get(iv);
    if (!spans) {
      spans = this.readUncached(...args);
      this.shieldSpans.set(iv, spans);
    }
    return spans;
  }

  private readUncached(
    ...args: Parameters<typeof ownPressedShieldRunSpansMs>
  ): Span[] {
    const [holder, iv, , team, , start] = args;
    const spans = ownPressedShieldRunSpansMs(...args);
    if (!iv.srcUnitId || (!spans.length && !abilityProfile(iv.spellId).absorbs))
      return spans;
    const from = Math.round(start + iv.fromS * 1000),
      to = Math.round(start + iv.toS * 1000);
    const life: ShieldLife = {
      holderId: holder.id,
      casterId: iv.srcUnitId,
      spellId: iv.spellId,
      logged: { fromMs: from, toMs: to },
      inferredEnd: iv.inferredEnd,
      coverage: spans,
    };
    if (iv.srcUnitId === holder.id && iv.spellId === deathStrikeShield.aura) {
      let receipts = this.bloodShieldPresses.get(holder);
      if (!receipts) {
        receipts = bloodShieldReceipts(holder);
        this.bloodShieldPresses.set(holder, receipts);
      }
      const observed = receipts.filter(({ aura }) =>
        aura.ms === from || (from < aura.ms && aura.ms < to),
      );
      if (observed.length) life.observedPresses = observed;
    }
    append(this.histories, holder.id, life);
    if (spans.length || iv.srcUnitId === holder.id || iv.inferredStart)
      return spans;
    const caster = team.find((u) => u.id === iv.srcUnitId);
    if (!caster) return spans;
    const db = this.data(holder);
    const key = keyOf(caster.id, iv.spellId);
    const hits = (db.absorbs.get(key) ?? [])
      .map((a) => a.logLine.timestamp)
      .filter((t) => from <= t && t <= to);
    if (!hits.length) return spans;
    const evidence = this.link(holder, caster, iv.spellId, from, hits);
    if (!evidence) return spans;
    // Only admit a run that actually absorbed. Do not extend estimated
    // coverage past the last witness or through a removal / new application.
    const cut = db.auras
      .get(key)
      ?.find(
        (a) =>
          a.timestamp > from &&
          (off(a) || up(a) || a.logLine.event === LogEvent.SPELL_AURA_REFRESH),
      );
    const until = Math.min(
      to,
      cut ? cut.timestamp - (off(cut) ? 0 : 1) : Infinity,
      evidence.limitMs,
      evidence.pressMs + OWN_SHIELD_PRESS_LOOKBACK_MS,
    );
    evidence.hits = hits.filter((t) => t <= until);
    if (!evidence.hits.length) return spans;
    life.evidence = evidence;
    life.coverage = [
      {
        fromMs: from,
        toMs:
          iv.inferredEnd || (cut && up(cut) && cut.timestamp <= to)
            ? Math.max(...evidence.hits)
            : until,
      },
    ];
    return life.coverage;
  }
}

/** One fresh reader per build. Coaching fills it on demand. A retrospective
 * replay needs both teams populated before exposing shield histories. */
export function createRoundDefense(
  ...round: [] | [
    combat: AtomicArenaCombat,
    friends: readonly ICombatUnit[],
    enemies: readonly ICombatUnit[],
  ]
): DefensiveState {
  const state = new DefensiveState();
  if (!round.length) return state;
  const [combat, friends, enemies] = round;
  const units = Object.values(combat.units);
  for (const side of [friends, enemies]) {
    for (const holder of side) {
      const intervals = readDefensiveAuraIntervals(holder, side, combat, state);
      const bySpell = new Map<string, ISaveAuraInterval[]>();
      for (const iv of intervals) append(bySpell, iv.spellId, iv);
      for (const iv of intervals)
        state.read(
          holder,
          iv,
          (id) => bySpell.get(id) ?? [],
          side,
          units,
          combat.startTime,
        );
    }
  }
  return state;
}
