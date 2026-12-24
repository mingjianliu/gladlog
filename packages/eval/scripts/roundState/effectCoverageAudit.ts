/** Raw witnessed replay checks beyond simple APPLIED/REMOVED pairs.
 * tsx effectCoverageAudit.ts MANIFEST OUTPUT SHARD */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { ensureAnalysisData, roundState } from "@gladlog/analysis";
import { REFLECT_DIRECT_RETURN_MS } from "@gladlog/analysis/src/context/spellOutcomeLines";
import { abilityProfile } from "@gladlog/analysis/src/data/abilityProfile";
import {
  ALLY_DISPEL_MATCH_TOLERANCE_S,
  AURA_BREAK_TO_REMOVED_MS,
  dropAuraRebroadcasts,
} from "@gladlog/analysis/src/utils/auraRebroadcast";
import { CAST_MISS_WINDOW_MS } from "@gladlog/analysis/src/utils/castMissRows";
import { AURA_BEFORE_CAST_ROW_MAX_MS } from "@gladlog/analysis/src/utils/castRowLag";
import { AURA_BREAK_AFTER_REMOVED_MS } from "@gladlog/analysis/src/utils/ccTrinketAnalysis";
import {
  RESYNC_BATCH_MIN_APPLIED,
  RESYNC_BATCH_SPAN_MS,
} from "@gladlog/analysis/src/utils/resyncBatch";
import {
  GladLogParser,
  type GladMatch,
  type GladShuffleRound,
  parseLine,
} from "@gladlog/parser";
import { toLegacyMatch } from "@gladlog/parser-compat";

import { readLogLines, readManifest } from "../../src/corpus/logLines";
import { splitTeams } from "../../src/explore/storeAccess";
import { isMainScan } from "../verify/scan";
import { auditControlId } from "./controlAudit";

const APPLIED = "SPELL_AURA_APPLIED";
const REMOVED = "SPELL_AURA_REMOVED";
const REFRESH = "SPELL_AURA_REFRESH";
const DOSE_UP = "SPELL_AURA_APPLIED_DOSE";
const DOSE_DOWN = "SPELL_AURA_REMOVED_DOSE";
const DISPEL = "SPELL_DISPEL";
const SUCCESS = "SPELL_CAST_SUCCESS";
const BROKEN = new Set(["SPELL_AURA_BROKEN", "SPELL_AURA_BROKEN_SPELL"]);
const INTEREST =
  / {2}(?:SPELL_(?:AURA_(?:APPLIED|REMOVED|REFRESH|APPLIED_DOSE|REMOVED_DOSE|BROKEN|BROKEN_SPELL)|DISPEL|ABSORBED)|UNIT_DIED),/;
const LIFEBLOOM = 33763;
const BLOOM = 33778;
// The observed purge/close/heal batch can straddle timestamps (full26
// L95119–95122, 9 ms). The tooltip gives the mechanic, not the log delay.
const BLOOM_RECEIPT_MS = 10;
type Lane = "defense" | "control";
type Kind =
  | "refresh"
  | "retained-dose"
  | "dispel"
  | "broken"
  | "relist"
  | "dose-without-count"
  | "broken-tail"
  | "paired-tail";
type Evidence = {
  lane: Lane;
  kind: Kind;
  line: number;
  ms: number;
  id: string;
  target: string;
  sources: string[];
  expected: boolean | null;
  why?: string;
  closeLine?: number;
  supportLine?: number;
};
type Row = {
  event: string;
  ms: number;
  line: number;
  actor: string;
  target: string;
  id: string;
  lane: Lane;
  amount?: number;
};

type BloomRow = {
  line: number;
  ms: number;
  actor: string;
  kind: "dispel" | "remove" | "apply" | "bloom" | "tick" | "death";
};

/** Link three observed Lifebloom rows in either log order. Photosynthesis
 * can also emit 33778, so a competing tick withholds the association. */
export function lifebloomPurgeBlooms(
  lines: readonly string[],
  start: number,
  end: number,
  holders: ReadonlySet<string>,
) {
  const lifebloomToken = `,${LIFEBLOOM},`;
  const bloomToken = `,${BLOOM},`;
  if (
    !lines.some(
      (text) => text.includes(" SPELL_DISPEL,") && text.includes(lifebloomToken),
    )
  )
    return [];
  const byTarget = new Map<string, BloomRow[]>();
  for (const [line, text] of lines.entries()) {
    if (
      !text.includes(lifebloomToken) &&
      !text.includes(bloomToken) &&
      !text.includes(" SPELL_PERIODIC_HEAL,") &&
      !text.includes(" UNIT_DIED,")
    )
      continue;
    const row = parseLine(text);
    if (
      !row?.base ||
      row.timestamp < start ||
      row.timestamp >= end ||
      !holders.has(row.base.destGuid)
    )
      continue;

    let kind: BloomRow["kind"];
    const { eventName, spell } = row;
    if (eventName === "SPELL_PERIODIC_HEAL") kind = "tick";
    else if (eventName === "UNIT_DIED" && !row.unitDied?.unconscious) kind = "death";
    else if (
      eventName === DISPEL &&
      row.extraSpell?.extraSpellId === LIFEBLOOM &&
      row.params[14] === "BUFF" &&
      !/^0*$/.test(row.base.srcGuid)
    )
      kind = "dispel";
    else if (
      spell?.spellId === BLOOM &&
      eventName === "SPELL_HEAL" &&
      row.heal &&
      row.heal.amount > 0
    )
      kind = "bloom";
    else if (spell?.spellId === LIFEBLOOM && row.aura?.auraType === "BUFF") {
      if (eventName === REMOVED) kind = "remove";
      else if (eventName === APPLIED || eventName === REFRESH) kind = "apply";
      else continue;
    } else continue;

    const target = row.base.destGuid;
    const event = { line, ms: row.timestamp, actor: row.base.srcGuid, kind };
    const existing = byTarget.get(target);
    if (existing) existing.push(event);
    else byTarget.set(target, [event]);
  }

  const receipts: {
    caster: string;
    target: string;
    dispel: number;
    removal: number;
    bloom: number;
  }[] = [];
  const near = (a: BloomRow, b: BloomRow) =>
    Math.abs(a.ms - b.ms) <= BLOOM_RECEIPT_MS;
  for (const [target, rows] of byTarget) {
    for (const dispel of rows) {
      if (dispel.kind !== "dispel") continue;
      const nearby = rows.filter((row) => near(row, dispel));
      const closes = nearby.filter((row) => row.kind === "remove");
      const [removal] = closes;
      if (
        closes.length !== 1 ||
        !removal ||
        !holders.has(removal.actor) ||
        dispel.actor === removal.actor
      )
        continue;
      const heals = nearby.filter(
        (row) => row.kind === "bloom" && row.actor === removal.actor,
      );
      const [bloom] = heals;
      if (heals.length !== 1 || !bloom || !near(removal, bloom)) continue;
      if (
        rows.some(
          (row) =>
            (row.kind === "apply" ||
              row.kind === "death" ||
              (row.kind === "dispel" && row !== dispel)) &&
            (near(row, dispel) || near(row, removal) || near(row, bloom)),
        )
      )
        continue;
      if (
        rows.some(
          (row) =>
            row.kind === "tick" &&
            row.actor === removal.actor &&
            row.line < bloom.line &&
            row.ms <= bloom.ms &&
            near(row, bloom),
        )
      )
        continue;
      receipts.push({
        caster: removal.actor,
        target,
        dispel: dispel.line,
        removal: removal.line,
        bloom: bloom.line,
      });
    }
  }
  return receipts.sort((a, b) => a.dispel - b.dispel);
}

const HAVOC = "80240";
const CHAOS_BOLT = 116858;

type BoltRow = {
  line: number;
  timestamp: number;
  srcUnitId: string;
  destUnitId: string;
};
type BoltImpact = BoltRow & { outcome: string };
type HavocAura = BoltRow & { spellId: string; logLine: { event: string } };

/** An observed 116858 completion and the distinct outcomes on its own
 * target and the caster's already marked 80240 target. */
export function havocBoltReceipts(
  lines: readonly string[],
  start: number,
  end: number,
  holders: ReadonlySet<string>,
) {
  const marks: HavocAura[] = [];
  const markPresses: BoltRow[] = [];
  const casts: BoltRow[] = [];
  const impacts: BoltImpact[] = [];
  const absorbed: BoltRow[] = [];
  const auraLosses: BoltRow[] = [];
  const otherCopies = new Set<string>();
  // Mayhem and Bane of Havoc have their own parent and target rules.
  const otherCopiesIds = new Set([394087, 200546, 200548]);
  const ordered = (a: BoltRow, b: BoltRow) =>
    a.timestamp - b.timestamp || a.line - b.line;
  const fliesTo = (cast: BoltRow, row: BoltRow) =>
    ordered(cast, row) < 0 &&
    row.timestamp - cast.timestamp <= CAST_MISS_WINDOW_MS;
  const markToken = `,${HAVOC},`;
  const boltToken = `,${CHAOS_BOLT},`;
  if (!lines.some((text) => text.includes(markToken))) return [];
  for (const [line, text] of lines.entries()) {
    if (
      !text.includes(markToken) &&
      !text.includes(boltToken) &&
      !text.includes(",394087,") &&
      !text.includes(",200546,") &&
      !text.includes(",200548,")
    )
      continue;
    const r = parseLine(text);
    if (!r || r.timestamp < start || r.timestamp >= end) continue;
    const { timestamp, eventName } = r;
    if (r.absorbed?.attackSpellId === CHAOS_BOLT) {
      absorbed.push({
        line, timestamp,
        srcUnitId: r.absorbed.attackerGuid,
        destUnitId: r.absorbed.victimGuid,
      });
      continue;
    }
    if (!r.base) continue;
    const evidence = {
      line, timestamp,
      srcUnitId: r.base.srcGuid,
      destUnitId: r.base.destGuid,
    };
    const id = r.spell?.spellId;
    if (
      (eventName === DISPEL || eventName === "SPELL_STOLEN") &&
      String(r.extraSpell?.extraSpellId) === HAVOC
    ) {
      auraLosses.push(evidence);
    } else if (id === CHAOS_BOLT) {
      if (eventName === SUCCESS) casts.push(evidence);
      if (eventName === "SPELL_DAMAGE" && r.damage)
        impacts.push({ ...evidence, outcome: "damage" });
      else if (eventName === "SPELL_MISSED" && r.missed?.missType)
        impacts.push({ ...evidence, outcome: r.missed.missType });
    } else if (String(id) === HAVOC) {
      if (eventName === SUCCESS) markPresses.push(evidence);
      else if (
        r.aura?.auraType === "DEBUFF" &&
        (eventName === APPLIED || eventName === REMOVED || eventName === REFRESH)
      ) marks.push({ ...evidence, spellId: HAVOC, logLine: { event: eventName } });
    } else if (
      id !== undefined && otherCopiesIds.has(id) &&
      (eventName === SUCCESS || eventName === APPLIED || eventName === REFRESH)
    ) otherCopies.add(evidence.srcUnitId);
  }

  const marksBySource = new Map<string, HavocAura[]>();
  for (const row of dropAuraRebroadcasts(marks).sort(ordered)) {
    const grouped = marksBySource.get(row.srcUnitId);
    if (grouped) grouped.push(row);
    else marksBySource.set(row.srcUnitId, [row]);
  }
  const receipts = [];
  const result = (row: BoltImpact) => ({
    target: row.destUnitId, line: row.line, outcome: row.outcome,
  });
  for (const cast of casts) {
    const actor = cast.srcUnitId;
    const casterMarks = marksBySource.get(actor);
    if (
      !casterMarks ||
      !holders.has(actor) ||
      !holders.has(cast.destUnitId) ||
      otherCopies.has(actor) ||
      cast.timestamp + CAST_MISS_WINDOW_MS >= end
    )
      continue;
    const latest = new Map<string, HavocAura>();
    for (const row of casterMarks) {
      if (ordered(row, cast) >= 0) break;
      latest.set(row.destUnitId, row);
    }
    const liveMarks = [...latest.values()].filter((r) => r.logLine.event !== REMOVED);
    const [mark] = liveMarks;
    if (
      liveMarks.length !== 1 ||
      !mark ||
      mark.logLine.event !== APPLIED ||
      mark.timestamp === cast.timestamp ||
      mark.destUnitId === cast.destUnitId ||
      !holders.has(mark.destUnitId)
    )
      continue;
    const sameTarget = casterMarks.filter((r) => r.destUnitId === mark.destUnitId);
    const markIndex = sameTarget.indexOf(mark);
    const prior = sameTarget[markIndex - 1];
    const removal = sameTarget[markIndex + 1];
    if ((prior && prior.logLine.event !== REMOVED) || removal?.logLine.event !== REMOVED)
      continue;
    const ownPresses = markPresses.filter((r) =>
      r.srcUnitId === actor &&
      r.destUnitId === mark.destUnitId &&
      ordered(r, cast) < 0 &&
      Math.abs(r.timestamp - mark.timestamp) <= AURA_BEFORE_CAST_ROW_MAX_MS,
    );
    const [havoc] = ownPresses;
    if (ownPresses.length !== 1 || !havoc) continue;

    const hits = impacts.filter((r) => r.srcUnitId === actor && fliesTo(cast, r));
    if (hits.length !== 2) continue;
    const primary = hits.find((r) => r.destUnitId === cast.destUnitId);
    const secondary = hits.find((r) => r.destUnitId === mark.destUnitId);
    if (!primary || !secondary) continue;
    const through = Math.max(primary.timestamp, secondary.timestamp);
    if (
      through >= removal.timestamp ||
      markPresses.some((r) =>
        r !== havoc && r.srcUnitId === actor &&
        ordered(havoc, r) < 0 && r.timestamp <= through,
      ) ||
      casterMarks.some((r) =>
        r.destUnitId !== mark.destUnitId && r.logLine.event !== REMOVED &&
        cast.timestamp <= r.timestamp && r.timestamp <= through,
      ) ||
      auraLosses.some((r) =>
        r.destUnitId === mark.destUnitId &&
        r.timestamp >= mark.timestamp &&
        r.timestamp <= through,
      ) ||
      casts.some((r) =>
        r !== cast && r.srcUnitId === actor &&
        hits.some((hit) => fliesTo(r, hit)),
      ) ||
      impacts.some((r) =>
        r.outcome === "REFLECT" &&
        r.destUnitId === actor &&
        hits.some((hit) =>
          ordered(r, hit) < 0 &&
          hit.timestamp - r.timestamp <= REFLECT_DIRECT_RETURN_MS,
        ),
      ) ||
      absorbed.some((r) =>
        r.srcUnitId === actor && fliesTo(cast, r) &&
        !hits.some((hit) =>
          hit.destUnitId === r.destUnitId &&
          (hit.outcome === "damage" || hit.outcome === "ABSORB") &&
          Math.abs(hit.timestamp - r.timestamp) <= 1,
        ),
      )
    )
      continue;
    receipts.push({
      caster: actor, havoc: havoc.line, mark: mark.line, cast: cast.line,
      primary: result(primary), secondary: result(secondary),
    });
  }
  return receipts.sort((a, b) => a.cast - b.cast);
}

export function extraEffectWitnesses(
  lines: readonly string[],
  start: number,
  end: number,
  holders: ReadonlySet<string>,
): Evidence[] {
  const rows: Row[] = [];
  const applied = new Map<string, number[]>();
  const deaths = new Map<string, number[]>();
  const absorbed = new Map<string, number>();
  for (const [line, text] of lines.entries()) {
    if (!INTEREST.test(text)) continue;
    const r = parseLine(text);
    if (!r || r.timestamp < start || r.timestamp >= end) continue;
    const absorb = r.absorbed;
    if (absorb && absorb.absorbedAmount > 0 && holders.has(absorb.victimGuid))
      absorbed.set(
        [
          "defense",
          absorb.victimGuid,
          absorb.shieldSpellId,
          absorb.shieldOwnerGuid,
          r.timestamp,
        ].join("|"),
        line,
      );
    if (!r.base) continue;
    const { destGuid: target, srcGuid: actor } = r.base;
    if (!holders.has(target)) continue;
    if (r.eventName === "UNIT_DIED" && !r.unitDied?.unconscious)
      deaths.set(target, [...(deaths.get(target) ?? []), r.timestamp]);
    if (!r.spell) continue;
    if (r.eventName === APPLIED) {
      const bucket = applied.get(target);
      if (bucket) bucket.push(r.timestamp);
      else applied.set(target, [r.timestamp]);
    }
    const dispel = r.eventName === DISPEL;
    const aura = dispel ? r.params[14] : r.aura?.auraType;
    const id = String(dispel ? r.extraSpell?.extraSpellId : r.spell.spellId);
    const profile = aura === "BUFF" ? abilityProfile(id) : undefined;
    const lane =
      aura === "DEBUFF" && auditControlId(id)
        ? "control"
        : profile &&
            (profile.immuneSchools || profile.absorbs || profile.mitigationPct)
          ? "defense"
          : null;
    if (lane)
      rows.push({
        lane,
        line,
        target,
        actor,
        id,
        ms: r.timestamp,
        event: r.eventName,
        amount: r.aura?.amount,
      });
  }
  const resync = (r: Row) =>
    (applied.get(r.target) ?? []).filter(
      (ms) => Math.abs(r.ms - ms) <= RESYNC_BATCH_SPAN_MS,
    ).length >= RESYNC_BATCH_MIN_APPLIED;
  const active = new Map<string, Set<string>>();
  const plainOpens = new Map<string, Row | null>();
  const previousRemoval = new Map<string, number>();
  const ticks = new Map<string, Row[]>();
  const transitions = new Map<string, Row[]>();
  const breakEnds = new Map<number, Row>();
  const witnesses: Evidence[] = [];
  const key = (r: Row) => [r.lane, r.target, r.id].join("|");
  const named = (r: Row) =>
    r.event === REMOVED && r.actor !== "0000000000000000" && r.actor !== "";
  const unnamedClose = (r: Row) => r.event === DISPEL || BROKEN.has(r.event);
  const isVisible = (r: Row) =>
    r.event === APPLIED ||
    r.event === REFRESH ||
    ((r.event === DOSE_UP || r.event === DOSE_DOWN) && (r.amount ?? 0) > 0);
  for (const r of rows) {
    const tick = key(r) + "|" + r.ms;
    const bucket = ticks.get(tick) ?? [];
    bucket.push(r);
    ticks.set(tick, bucket);
    const events = transitions.get(key(r)) ?? [];
    events.push(r);
    transitions.set(key(r), events);
  }
  const priorNamedRemoval = (row: Row): Row | undefined => {
    const radius =
      row.event === DISPEL
        ? 1000 * ALLY_DISPEL_MATCH_TOLERANCE_S
        : AURA_BREAK_AFTER_REMOVED_MS;
    const nearby = (transitions.get(key(row)) ?? []).filter(
      (other) => Math.abs(other.ms - row.ms) <= radius,
    );
    const removals = nearby.filter(named);
    if (removals.length !== 1 || nearby.filter(unnamedClose).length !== 1)
      return undefined;
    const removal = removals[0]!;
    if (removal.line >= row.line || removal.ms > row.ms) return undefined;
    if (BROKEN.has(row.event) && removal.line !== row.line - 1)
      return undefined;
    if (
      nearby.some((other) => other.line > removal.line && other.line < row.line)
    )
      return undefined;
    return removal;
  };
  // Walk back from each named end. An intervening application, refresh,
  // dispel or conflicting timestamp blocks this causal evidence.
  const nextRemoved = new Map<string, Row>();
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i]!;
    if (row.lane !== "control") continue;
    const k = key(row);
    const found = nextRemoved.get(k);
    if (named(row)) nextRemoved.set(k, row);
    else if (!BROKEN.has(row.event)) nextRemoved.delete(k);
    else if (
      found &&
      found.ms >= row.ms &&
      found.ms - row.ms <= AURA_BREAK_TO_REMOVED_MS
    )
      breakEnds.set(row.line, found);
    else if (found && found.ms < row.ms) nextRemoved.delete(k);
  }
  const brokenTail = new Set<number>();
  for (const r of rows) {
    const k = key(r);
    const open = active.get(k) ?? new Set<string>();
    active.set(k, open);
    const tick = ticks.get(k + "|" + r.ms) ?? [];
    const sameTickHasLaterRow = tick.at(-1)?.line !== r.line;
    const life = k + "|" + r.actor;
    function emit(
      kind: Kind,
      sources: string[],
      expected: boolean | null,
      why?: string,
      closeLine?: number,
    ) {
      witnesses.push({
        lane: r.lane,
        line: r.line,
        ms: r.ms,
        id: r.id,
        target: r.target,
        kind,
        sources,
        expected,
        ...(why ? { why } : {}),
        ...(closeLine === undefined ? {} : { closeLine }),
      });
    }
    if (unnamedClose(r)) {
      const kind = r.event === DISPEL ? "dispel" : "broken";
      const sources = [...open];
      const namedRemovals = tick.filter(named);
      const nextNamed = BROKEN.has(r.event)
        ? namedRemovals.find(
            (end) => end.line === r.line + 1 && open.has(end.actor),
          )
        : undefined;
      const explicit =
        namedRemovals.length === 1 && tick.filter(unnamedClose).length === 1
          ? namedRemovals[0]
          : (nextNamed ?? priorNamedRemoval(r));
      if (explicit) {
        // The named row identifies which copy ended. At the millisecond's
        // end only its own later application could change that verdict.
        const reopens = tick.some(
          (other) =>
            other.line > explicit.line &&
            other.actor === explicit.actor &&
            isVisible(other),
        );
        if (reopens)
          emit(kind, [explicit.actor], null, "another-same-ms-transition");
        else emit(kind, [explicit.actor], false, undefined, explicit.line);
        // Leave consumption to the authoritative named row, including when
        // it was already read before this damage/dispel row.
        continue;
      }
      const laterRemoval = breakEnds.get(r.line);
      if (laterRemoval && laterRemoval.ms > r.ms) {
        const exactSource =
          open.has(laterRemoval.actor) &&
          (sources.length === 1 || laterRemoval.line === r.line + 1);
        const crossesDeath = (deaths.get(r.target) ?? []).some(
          (ms) => r.ms <= ms && ms <= laterRemoval.ms,
        );
        if (!exactSource || crossesDeath)
          emit(
            kind,
            sources,
            null,
            crossesDeath ? "crosses-death" : "caster-not-unique",
          );
        else if (!brokenTail.has(laterRemoval.line)) {
          brokenTail.add(laterRemoval.line);
          witnesses.push({
            lane: r.lane,
            kind: "broken-tail",
            line: r.line,
            ms: laterRemoval.ms - 1,
            target: r.target,
            id: r.id,
            sources: [laterRemoval.actor],
            expected: true,
            closeLine: laterRemoval.line,
          });
        }
        // A hit before the aura's own end does not consume the open copy.
        continue;
      }
      if (sources.length !== 1) emit(kind, sources, null, "caster-not-unique");
      else if (sameTickHasLaterRow)
        emit(kind, sources, null, "another-same-ms-transition");
      else emit(kind, sources, false);
      for (const source of sources) plainOpens.delete(k + "|" + source);
      if (sources.length === 1) open.clear();
    } else if (r.event === REMOVED) {
      const first = plainOpens.get(life);
      plainOpens.delete(life);
      open.delete(r.actor);
      previousRemoval.set(life, r.ms);
      if (first && !brokenTail.has(r.line) && r.ms - first.ms >= 2) {
        const mayReopen = tick.some(
          (other) =>
            other.line > r.line && other.actor === r.actor && isVisible(other),
        );
        const sampleMs = r.ms - 1;
        const deathsInSpan = (deaths.get(r.target) ?? []).filter(
          (ms) => first.ms <= ms && ms <= r.ms,
        );
        const hit =
          mayReopen || deathsInSpan.length > 0
            ? absorbed.get(life + "|" + sampleMs)
            : undefined;
        // Direct absorption can witness the last live millisecond even
        // when the subsequent removal belongs to the death teardown.
        const strictHit =
          hit !== undefined &&
          hit < r.line &&
          deathsInSpan.every((ms) => ms > sampleMs) &&
          !(ticks.get(k + "|" + sampleMs) ?? []).some(
            (other) =>
              other.line > hit &&
              (unnamedClose(other) ||
                (other.actor === r.actor && named(other))),
          );
        const why = strictHit
          ? null
          : deathsInSpan.length > 0
            ? "crosses-death"
            : mayReopen
              ? "another-same-ms-transition"
              : null;
        witnesses.push({
          lane: r.lane,
          line: r.line,
          ms: sampleMs,
          id: r.id,
          target: r.target,
          kind: "paired-tail",
          sources: [r.actor],
          expected: why ? null : true,
          ...(why ? { why } : {}),
          ...(!why && strictHit ? { supportLine: hit } : {}),
        });
      }
    } else if (isVisible(r)) {
      const kind =
        r.event === REFRESH
          ? "refresh"
          : r.event === APPLIED
            ? resync(r)
              ? "relist"
              : null
            : "retained-dose";
      if (kind) {
        const last = tick
          .filter(
            (other) =>
              other.line > r.line &&
              (other.actor === r.actor || unnamedClose(other)),
          )
          .at(-1);
        if (!last || (last.actor === r.actor && isVisible(last)))
          emit(kind, [r.actor], true);
        else if (named(last) && last.actor === r.actor)
          emit(kind, [r.actor], false, undefined, last.line);
        else emit(kind, [r.actor], null, "another-same-ms-transition");
      }
      plainOpens.set(
        life,
        r.event === APPLIED &&
          !kind &&
          !open.has(r.actor) &&
          previousRemoval.get(life) !== r.ms
          ? r
          : null,
      );
      // Keeps only the evidence to identify a later dispel's aura caster.
      // Re-listing proves simultaneous presence, never a new cast or DR step.
      open.add(r.actor);
    } else {
      plainOpens.delete(life);
      emit("dose-without-count", [r.actor], null, "zero-or-unstated-stack");
    }
  }
  return witnesses;
}

if (isMainScan(import.meta.url)) {
  const [manifest, out, part] = process.argv.slice(2);
  if (!/^[0-3]$/.test(part)) throw Error("Shard must be 0..3");
  await ensureAnalysisData();
  mkdirSync(out, { recursive: true });
  const files = readManifest(manifest);
  for (const [i, file] of files.entries()) {
    if (i % 4 !== Number(part)) continue;
    const parser = new GladLogParser();
    const matches: (GladMatch | GladShuffleRound)[] = [];
    parser.on("match", (m) => matches.push(m));
    parser.on("shuffle", (s) => matches.push(...s.rounds));
    for (const line of readLogLines(file, { crlf: true })) parser.push(line);
    parser.end();
    if (!matches.length) throw Error("No rounds in file " + i);
    for (const m of matches) {
      const c = toLegacyMatch({ ...m, kind: "match", rawLines: [] });
      const { friends, enemies } = splitTeams(c);
      const state = roundState(c, friends, enemies);
      const end = c.startTime + Math.round(1000 * state.duration);
      const holders = new Set(state.players.map((p) => p.id));
      const rows = extraEffectWitnesses(m.rawLines, c.startTime, end, holders);
      const purgeBlooms = lifebloomPurgeBlooms(m.rawLines, c.startTime, end, holders);
      const havocBolts = havocBoltReceipts(m.rawLines, c.startTime, end, holders);
      const counts: Record<string, number> = {};
      const examples = [];
      const inc = (name: string) => (counts[name] = (counts[name] ?? 0) + 1);
      for (const row of rows) {
        const key = row.lane + "|" + row.kind;
        if (row.expected === null) {
          inc(key + "|unknown|" + row.why);
          continue;
        }
        for (const mode of ["live", "review"] as const) {
          if (
            (row.kind === "paired-tail" || row.kind === "broken-tail") &&
            mode === "live"
          )
            continue;
          const unit = state
            .at((row.ms - c.startTime) / 1000, mode)
            .unit(row.target);
          if (unit.dead) {
            inc(key + "|" + mode + "|unknown|death");
            continue;
          }
          const effects = row.lane === "control" ? unit.controls : unit.effects;
          const observed = effects.some(
            (effect) =>
              effect.id === row.id && row.sources.includes(effect.source),
          );
          inc(
            key +
              "|" +
              mode +
              "|" +
              (observed === row.expected ? "agree" : "conflict"),
          );
          if (observed !== row.expected)
            examples.push({ ...row, mode, observed });
        }
      }
      writeFileSync(
        join(out, c.startTime + ".json"),
        JSON.stringify({ file, start: c.startTime, counts, examples, purgeBlooms, havocBolts }),
        { flag: "wx" },
      );
    }
  }
}
