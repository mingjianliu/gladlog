/* eslint-disable @typescript-eslint/no-explicit-any -- the legacy parse objects are untyped */
/**
 * scan5/t301.ts — pipeline T301 (found out of scope in T255, codex
 * 85-tk-L4-T255-1d #1 / 1e #1): an offensive cooldown's DEBUFF reflected
 * back onto its own caster (Spell Reflection of The Hunt 370969,
 * Mindgames, Execution Sentence 343527, Ray of Frost, …) is logged with
 * the caster as both source and target, and the readers take it for the
 * caster's cooldown still running on him (be070452 r3: `[friendly
 * offensive CD active]` on a Dark Pact at 20.3 s, 2.4 s after The Hunt's
 * own 370965 ended).
 *
 * THIS SCAN RE-RUNS THE PRODUCERS on the round as logged and on the same
 * round with only those reflected rows taken out of the caster's
 * auraEvents, and counts where the answer changes. Once per round.
 *
 *  - `reflectedOffensiveRow` (inventory, not in the total): every such
 *    APPLIED row, by `<cooldown> <cdId> ← <auraId>` in the message; kind
 *    `inventory` when the producer's `reflectedOffensiveAuraRuns` keys it
 *    (a REFLECT miss row of the caster's of the same cooldown before it),
 *    `no REFLECT row (left as it is)` when it does not.
 *  - `reflectedReaderFlip`, kind = the reader:
 *      `active (friendly tag)` — `friendlyOffensiveCdActiveAt` for the
 *        caster's side, probed every 250 ms over the reflected span;
 *      `active (any source)` — `hasOffensiveSpellActive(…, null)` (the
 *        enemy-threat / panic reader), same probes;
 *      `enemy CD timeline` — `reconstructEnemyCDTimeline` entries of the
 *        caster for that cooldown (casts, buff ends, availability);
 *      `occurrences` — `auraOffensiveOccurrences` of the caster;
 *      `crisis evidence` — `buildCrisisAnswerEvidence`'s "active" items of
 *        that cooldown, an opponent's view at the middle of the span.
 *    Counted: every (reflected application × reader) pair.
 *  - `reflectedTagPrinted`: a printed `[friendly offensive CD active]`
 *    line in a second of a reflected span whose tag the reflected rows
 *    alone hold up (all five probes of the second true → false without
 *    them, on the owner's side). Counted: every tagged line in a span.
 */
import { effectSpanIdsOfCast } from "@gladlog/analysis/src/data/castEffectAuras";
import { getEnglishSpellName } from "@gladlog/analysis/src/data/spellEffectData";
import { dropAuraRebroadcasts } from "@gladlog/analysis/src/utils/auraRebroadcast";
import {
  friendlyOffensiveCdActiveAt,
  hasOffensiveSpellActive,
  offensiveCdOfAura,
} from "@gladlog/analysis/src/utils/cooldowns";
// a namespace read, so the scan also runs on a tree from before T301 (its
// before numbers): there every row with the signature is unkeyed
import * as cooldownsModule from "@gladlog/analysis/src/utils/cooldowns";
import {
  EFFECT_START_AFTER_S,
  reconstructEnemyCDTimeline,
} from "@gladlog/analysis/src/utils/enemyCDs";
import * as enemyCDsModule from "@gladlog/analysis/src/utils/enemyCDs";
import { auraOffensiveOccurrences } from "@gladlog/analysis/src/utils/offensiveAuraOccurrences";
import { roundEndMs } from "@gladlog/analysis/src/utils/roundEnd";

import { buildCrisisAnswerEvidence } from "../../src/explore/crisisAnswerEvidence";
import { APPLIED, ev, fmtS, type IRoundCtx, REMOVED, tsOf } from "./ctx";

export const CHECKS = [
  "reflectedOffensiveRow",
  "reflectedReaderFlip",
  "reflectedTagPrinted",
] as const;
export const OUT_OF_TOTAL: ReadonlySet<string> = new Set([
  "reflectedOffensiveRow|inventory",
  "reflectedOffensiveRow|no REFLECT row (left as it is)",
]);
const TAG = "[friendly offensive CD active]";
const PROBE_MS = 250;
const CRISIS_PROBE_MS = 500;

const isSignature = (u: any, a: any): boolean =>
  a.auraType === "DEBUFF" &&
  a.srcUnitId === u.id &&
  a.destUnitId === u.id &&
  !!a.spellId &&
  offensiveCdOfAura(String(a.spellId)) !== undefined;

/** every application with the signature (self-sourced, self-targeted
 * offensive DEBUFF): [APPLIED ms, end ms, auraId] — the inventory. A
 * re-broadcast pair (`dropAuraRebroadcasts`) joins; an APPLIED in an open
 * span starts its own (codex 85-tk-L4-T301-1b #4, be070452 r2 The Hunt
 * 73.622 / 74.227; 1c #8). */
function signatureSpansOf(
  u: any,
  endMs: number,
): Array<[number, number, string]> {
  const out: Array<[number, number, string]> = [];
  const open = new Map<string, number>();
  const sig = ((u.auraEvents ?? []) as any[]).filter((a) => isSignature(u, a));
  for (const a of dropAuraRebroadcasts(sig)) {
    const id = String(a.spellId);
    if (ev(a) === APPLIED) {
      if (open.has(id)) out.push([open.get(id)!, tsOf(a) - 1, id]);
      open.set(id, tsOf(a));
    } else if (ev(a) === REMOVED && open.has(id)) {
      out.push([open.get(id)!, tsOf(a), id]);
      open.delete(id);
    }
  }
  for (const [id, t] of open) out.push([t, endMs, id]);
  return out.sort((x, y) => x[0] - y[0]);
}

type IRun = {
  spellId: string;
  cdId: string;
  fromMs: number;
  toMs: number;
  rows: any[];
};
/** The producer's selections, written out here for a tree without them
 * (the base of the before count); where the producer's exist the two are
 * compared (`selection mismatch`). The runs (`reflectedOffensiveAuraRuns`):
 * a REFLECT miss row of the caster's of the same cooldown at most 1 s
 * before the APPLIED; a re-broadcast pair continues the run; an APPLIED in
 * an open run ends it 1 ms before and is asked anew. */
function localRuns(u: any): IRun[] {
  const reflects = ((u.missesOut ?? []) as any[]).filter(
    (m) => m.missType === "REFLECT" && !!m.spellId,
  );
  if (reflects.length === 0) return [];
  const own = ((u.auraEvents ?? []) as any[]).filter(
    (a) =>
      a.auraType === "DEBUFF" &&
      !!a.spellId &&
      a.srcUnitId === u.id &&
      a.destUnitId === u.id,
  );
  const kept = new Set(dropAuraRebroadcasts(own));
  const out: IRun[] = [];
  const open = new Map<string, IRun>();
  for (const a of own) {
    const id = String(a.spellId);
    const run = open.get(id);
    if (!kept.has(a)) {
      run?.rows.push(a);
      continue;
    }
    if (run) {
      if (ev(a) === REMOVED) {
        run.rows.push(a);
        run.toMs = tsOf(a);
        open.delete(id);
        continue;
      }
      if (ev(a) !== APPLIED) {
        run.rows.push(a);
        continue;
      }
      run.toMs = tsOf(a) - 1;
      open.delete(id);
    }
    if (ev(a) !== APPLIED) continue;
    const cdId = offensiveCdOfAura(id, u.spec);
    if (cdId === undefined) continue;
    const t = tsOf(a);
    if (
      !reflects.some(
        (m) =>
          tsOf(m) <= t &&
          t - tsOf(m) <= 1000 &&
          (m.spellId === id ||
            m.spellId === cdId ||
            offensiveCdOfAura(String(m.spellId), u.spec) === cdId),
      )
    )
      continue;
    const r: IRun = { spellId: id, cdId, fromMs: t, toMs: Infinity, rows: [a] };
    out.push(r);
    open.set(id, r);
  }
  return out;
}
/** `reflectedCopyRowsOfPress`, written out (see `localRuns`) */
function localCopyRows(
  u: any,
  runs: readonly IRun[],
  castSpellId: string,
  castMs: number,
  untilMs: number,
  units: Record<string, any> | undefined,
): Set<object> {
  const out = new Set<object>();
  const ids = effectSpanIdsOfCast(castSpellId);
  const cd = offensiveCdOfAura(castSpellId, u.spec) ?? castSpellId;
  const mine = runs.filter(
    (r) =>
      r.fromMs >= castMs - 1 &&
      r.fromMs < untilMs - 1 &&
      r.fromMs <= castMs + EFFECT_START_AFTER_S * 1000 + 1000 &&
      (ids.has(r.spellId) || r.cdId === cd || r.cdId === castSpellId),
  );
  if (mine.length === 0) return out;
  const name = getEnglishSpellName(castSpellId, "");
  for (const r of mine) for (const a of r.rows) out.add(a);
  const spells = (d: any): Array<[string, string]> => [
    ...(d.spellId ? [[d.spellId, d.spellName ?? ""] as [string, string]] : []),
    ...(d.attackSpellId
      ? [[d.attackSpellId, d.attackSpellName ?? ""] as [string, string]]
      : []),
  ];
  const byName = ([id, nm]: [string, string]) =>
    name !== "" && getEnglishSpellName(id, nm) === name;
  const rows = [
    ...((u.damageOut ?? []) as any[]),
    ...((u.healOut ?? []) as any[]),
    ...((u.missesOut ?? []) as any[]).filter((m) => m.missType === "ABSORB"),
  ];
  const toMs = Math.max(...mine.map((r) => r.toMs));
  const inPress = (t: number) =>
    t >= castMs - 500 &&
    t < untilMs &&
    t <=
      Math.min(untilMs, Number.isFinite(toMs) ? toMs : castMs + 10_000) + 1000;
  const landedElsewhere =
    rows.some(
      (d) =>
        d.srcUnitId === u.id &&
        d.destUnitId !== u.id &&
        inPress(tsOf(d)) &&
        spells(d).some(([id]) => ids.has(id)),
    ) ||
    Object.values(units ?? {}).some(
      (x: any) =>
        x.id !== u.id &&
        ((x.auraEvents ?? []) as any[]).some(
          (a) =>
            a.srcUnitId === u.id &&
            !!a.spellId &&
            ids.has(a.spellId) &&
            ev(a) !== REMOVED &&
            inPress(tsOf(a)),
        ),
    );
  const fully = mine.some((r) => r.spellId === castSpellId) && !landedElsewhere;
  const nameOnly = (d: any) =>
    spells(d).some(byName) && !spells(d).some(([id]) => ids.has(id));
  const inRun = (t: number, lead: number) =>
    mine.some((r) => t >= r.fromMs - lead && t < untilMs && t <= r.toMs + 1000);
  for (const d of rows) {
    if (d.srcUnitId !== u.id) continue;
    const t = tsOf(d);
    const onCaster =
      d.destUnitId === u.id &&
      inRun(t, 0) &&
      spells(d).some(
        ([id, nm]) =>
          mine.some((r) => r.spellId === id) || ids.has(id) || byName([id, nm]),
      );
    if (onCaster || (fully && nameOnly(d) && inRun(t, 1000))) out.add(d);
  }
  if (fully)
    for (const a of (u.auraEvents ?? []) as any[])
      if (a.srcUnitId === u.id && nameOnly(a) && inRun(tsOf(a), 1000))
        out.add(a);
  return out;
}
const producerRuns = (cooldownsModule as any).reflectedOffensiveAuraRuns as
  ((x: any) => readonly IRun[]) | undefined;
const producerCopyRows = (enemyCDsModule as any).reflectedCopyRowsOfPress as
  | ((
      x: any,
      castSpellId: string,
      castMs: number,
      untilMs: number,
      units?: Record<string, any>,
    ) => ReadonlySet<object>)
  | undefined;
const runsOf = (u: any): readonly IRun[] =>
  producerRuns ? producerRuns(u) : localRuns(u);
/** the presses whose copy a run is: the caster's cast rows from 3 s before
 * it to 1 ms after (the producer's window opens 1 ms before the press,
 * codex 85-tk-L4-T301-1d #10), each with its next press of the spell */
const pressesOf = (u: any, runs: readonly IRun[]) => {
  const casts = ((u.spellCastEvents ?? []) as any[]).filter(
    (e) => ev(e) === "SPELL_CAST_SUCCESS",
  );
  return casts
    .filter((e) =>
      runs.some((r) => tsOf(e) <= r.fromMs + 1 && r.fromMs - tsOf(e) <= 3000),
    )
    .map((e) => ({
      e,
      untilMs:
        casts.find((x) => x.spellId === e.spellId && tsOf(x) > tsOf(e))?.logLine
          .timestamp ?? Infinity,
    }));
};
/** every row the copies' presses do not count as a landing, by the
 * producer's selection (or its written-out copy) */
const copyRowsOf = (
  u: any,
  units: Record<string, any> | undefined,
  local = false,
): Set<object> => {
  const runs = local ? localRuns(u) : runsOf(u);
  const out = new Set<object>(runs.flatMap((r) => r.rows));
  for (const { e, untilMs } of pressesOf(u, runs))
    for (const x of !local && producerCopyRows
      ? producerCopyRows(u, String(e.spellId), tsOf(e), untilMs, units)
      : localCopyRows(u, runs, String(e.spellId), tsOf(e), untilMs, units))
      out.add(x);
  return out;
};

/** the unit with the copies' whole footprint taken out — the round as if
 * nothing had been reflected onto it (codex 85-tk-L4-T301-1c #6: with only
 * the aura rows out, a reflected Mindgames' 375904 reversal heal stayed
 * and read as the press landing) */
const without = (u: any, units: Record<string, any> | undefined): any => {
  const rows = copyRowsOf(u, units);
  const keep = (list: any[] | undefined) =>
    (list ?? []).filter((x) => !rows.has(x));
  return {
    ...u,
    auraEvents: keep(u.auraEvents),
    damageOut: keep(u.damageOut),
    healOut: keep(u.healOut),
    missesOut: keep(u.missesOut),
  };
};

// a round's cleaned units, once per round object
const cleaned = new WeakMap<object, Map<string, any>>();

export function run(ctx: IRoundCtx): void {
  const legacy: any = ctx.legacy;
  const endMs = roundEndMs(legacy);
  const round = { startTime: ctx.start, endTime: ctx.end };
  const casters = (ctx.players as any[]).filter((u) =>
    ((u.auraEvents ?? []) as any[]).some((a) => isSignature(u, a)),
  );
  if (casters.length === 0) return;
  let swap = cleaned.get(legacy);
  if (!swap) {
    swap = new Map(
      casters
        .filter((u) => runsOf(u).length > 0)
        .map((u) => [u.id, without(u, legacy.units)]),
    );
    cleaned.set(legacy, swap);
  }
  const swapped = (list: any[]) => list.map((u) => swap!.get(u.id) ?? u);

  if (ctx.firstOwnerOfRound) {
    const cleanLegacy = {
      ...legacy,
      units: Object.fromEntries(
        Object.entries(legacy.units ?? {}).map(([k, u]: [string, any]) => [
          k,
          swap!.get(u.id) ?? u,
        ]),
      ),
    };
    for (const u of casters) {
      const team = (ctx.players as any[]).filter(
        (p) => p.reaction === u.reaction,
      );
      const others = (ctx.players as any[]).filter(
        (p) => p.reaction !== u.reaction,
      );
      const teamIds = new Set<string>(team.map((p) => p.id));
      const clean = swap.get(u.id) ?? u;
      const runs = runsOf(u);
      if (producerRuns) {
        // the runs and the rows they select (codex 85-tk-L4-T301-1b #7)
        const idx = new Map<any, number>(
          ((u.auraEvents ?? []) as any[]).map((x, i) => [x, i]),
        );
        const key = (r: IRun) =>
          `${r.spellId}|${r.fromMs}|${r.toMs}|${r.rows.map((x) => idx.get(x) ?? -1).join(".")}`;
        const rowIds = (set: Set<object>) =>
          [...set]
            .map(
              (x: any) =>
                idx.get(x) ??
                // an effect row: its line, or its instant, spell and target
                // (codex 85-tk-L4-T301-1d #11)
                `x${x.logLine?.lineIndex ?? ""}|${tsOf(x)}|${x.spellId}|${x.destUnitId}`,
            )
            .sort()
            .join(".");
        const a = `${runs.map(key).join(",")} / ${rowIds(copyRowsOf(u, legacy.units))}`;
        const b = `${localRuns(u).map(key).join(",")} / ${rowIds(copyRowsOf(u, legacy.units, true))}`;
        ctx.bump("reflectedOffensiveRow");
        if (a !== b)
          ctx.violate(
            "reflectedOffensiveRow",
            "selection mismatch",
            ctx.start,
            `${u.id}|mismatch`,
            `${u.name}: producer ${a} vs scan ${b}`,
          );
      }
      for (const [from, sigTo, auraId] of signatureSpansOf(u, endMs)) {
        const run = runs.find((r) => r.spellId === auraId && r.fromMs === from);
        const to = run ? Math.min(run.toMs, endMs) : sigTo;
        const cdId = offensiveCdOfAura(auraId)!;
        const label = `${getEnglishSpellName(cdId, "")} ${cdId} ← ${auraId}`;
        const fact = `${u.id}|${auraId}|${from}`;
        const at = `${u.name} at ${fmtS(Math.floor((from - ctx.start) / 1000))}–${fmtS(Math.floor((to - ctx.start) / 1000))}`;
        ctx.bump("reflectedOffensiveRow");
        // the producer's own selection keys the run on a REFLECT miss row; a
        // row with the signature and none is left as it is, listed, and no
        // reader is compared on it (both views keep it)
        ctx.violate(
          "reflectedOffensiveRow",
          run ? "inventory" : "no REFLECT row (left as it is)",
          from,
          fact,
          `${label}: ${at}`,
        );
        if (!run) continue;
        const flip = (reader: string, changed: boolean, how: string) => {
          ctx.bump("reflectedReaderFlip");
          if (changed)
            ctx.violate(
              "reflectedReaderFlip",
              reader,
              from,
              `${fact}|${reader}`,
              `${label}: ${at}: ${how}`,
            );
        };
        const probes: number[] = [];
        for (let t = from; t <= Math.min(to, endMs); t += PROBE_MS)
          probes.push(t);
        const fl = probes.filter(
          (t) =>
            friendlyOffensiveCdActiveAt(team, others, teamIds, t, round) &&
            !friendlyOffensiveCdActiveAt(
              swapped(team),
              swapped(others),
              teamIds,
              t,
              round,
            ),
        );
        flip(
          "active (friendly tag)",
          fl.length > 0,
          `${fl.length} of ${probes.length} probes true only with the reflected rows`,
        );
        const an = probes.filter(
          (t) =>
            hasOffensiveSpellActive(u, t, null, undefined, round) &&
            !hasOffensiveSpellActive(clean, t, null, undefined, round),
        );
        flip(
          "active (any source)",
          an.length > 0,
          `${an.length} of ${probes.length} probes true only with the reflected rows`,
        );
        let tl = "";
        try {
          const pick = (tlx: any) =>
            JSON.stringify(
              (tlx.players as any[])
                .filter((p) => p.playerName === u.name)
                .flatMap((p) => [
                  ...(p.offensiveCDs ?? []),
                  ...(p.offensiveFacts ?? []),
                ])
                // the press whose copy the span is, whatever id its press
                // is logged under (Predator's Wake 1259431 for 1246167's
                // copy 1246168, codex 85-tk-L4-T301-1f #1): the entry
                // pressed up to 3 s before the span, to 1 ms after
                .filter(
                  (c) =>
                    c.spellId === cdId ||
                    c.spellId === auraId ||
                    (typeof c.castTimeSeconds === "number" &&
                      from - (ctx.start + c.castTimeSeconds * 1000) <= 3000 &&
                      ctx.start + c.castTimeSeconds * 1000 <= from + 1),
                )
                // a refused press's intent end reads its copy as the
                // channel's length (the channel ran that long): not the
                // caster's cooldown running, so not compared (codex
                // 85-tk-L4-T301-1e #4: 62b60b4f / 4bba0c31 / f9db22a8)
                .map((c) => ({ ...c, refusedOfficialEndSeconds: undefined })),
            );
          const a = pick(reconstructEnemyCDTimeline(team, legacy, others[0]));
          const b = pick(
            reconstructEnemyCDTimeline(
              swapped(team),
              cleanLegacy,
              swapped(others)[0],
            ),
          );
          if (a !== b) tl = `${a.slice(0, 160)} vs ${b.slice(0, 160)}`;
        } catch (e) {
          tl = `threw: ${(e as Error).message.slice(0, 80)}`;
        }
        flip("enemy CD timeline", tl !== "", tl);
        const bounds = { startTime: ctx.start, endTime: endMs };
        const occ = (x: any) =>
          JSON.stringify(
            auraOffensiveOccurrences(x, bounds).occurrences.filter(
              (o: any) => o.spellId === cdId || o.spellId === auraId,
            ),
          );
        const oa = occ(u);
        const ob = occ(clean);
        flip(
          "occurrences",
          oa !== ob,
          `${oa.slice(0, 160)} vs ${ob.slice(0, 160)}`,
        );
        // crisis evidence: every opponent's view (the producer gates on
        // damage to that owner just before), every 500 ms over the span
        let ce = "";
        try {
          const teams = {
            friendIds: others.map((p) => p.id),
            enemyIds: team.map((p) => p.id),
          };
          const name = getEnglishSpellName(cdId, "");
          const active = (lg: any, ownerId: string, tSec: number) =>
            (
              buildCrisisAnswerEvidence(lg, ownerId, tSec, teams).items as any[]
            ).filter(
              (it) =>
                it.kind === "enemy-offensive-active" &&
                (it.spellId === auraId ||
                  it.spellId === cdId ||
                  (name !== "" && String(it.text).startsWith(name))),
            ).length;
          let hits = 0;
          let first = "";
          let n = 0;
          for (const owner of others)
            for (let t = from; t <= Math.min(to, endMs); t += CRISIS_PROBE_MS) {
              const tSec = (t - ctx.start) / 1000;
              n++;
              const n0 = active(legacy, owner.id, tSec);
              const n1 = active(cleanLegacy, owner.id, tSec);
              if (n0 === n1) continue;
              hits++;
              first ||= `${owner.name} at ${tSec.toFixed(2)} s: ${n0} vs ${n1}`;
            }
          if (hits > 0) ce = `${hits} of ${n} owner probes, first ${first}`;
        } catch (e) {
          ce = `threw: ${(e as Error).message.slice(0, 80)}`;
        }
        flip("crisis evidence", ce !== "", ce);
      }
    }
  }

  // printed tags the reflected rows alone hold up, on this owner's side
  const side = (ctx.owner as any).reaction;
  const friends = (ctx.players as any[]).filter((p) => p.reaction === side);
  const foes = (ctx.players as any[]).filter((p) => p.reaction !== side);
  const fIds = new Set<string>(friends.map((p) => p.id));
  const spans = friends.flatMap((u) =>
    runsOf(u).map((r) => [r.fromMs, Math.min(r.toMs, endMs)] as const),
  );
  if (spans.length === 0) return;
  for (const raw of ctx.lines) {
    const line = raw.trim();
    if (!line.includes(TAG)) continue;
    const m = /^(\d+):(\d\d) /.exec(line);
    if (!m) continue;
    const s = Number(m[1]) * 60 + Number(m[2]);
    const from = ctx.start + s * 1000;
    if (!spans.some(([a, b]) => a < from + 1000 && b >= from)) continue;
    ctx.bump("reflectedTagPrinted");
    const probes = [0, 250, 500, 750, 999].map((q) => from + q);
    const up = probes.some((t) =>
      friendlyOffensiveCdActiveAt(friends, foes, fIds, t, round),
    );
    const upClean = probes.some((t) =>
      friendlyOffensiveCdActiveAt(
        swapped(friends),
        swapped(foes),
        fIds,
        t,
        round,
      ),
    );
    if (up && !upClean)
      ctx.violate(
        "reflectedTagPrinted",
        /\[(ENEMY DEF|ENEMY TRINKET|ENEMY CD)\]/.exec(line)?.[1] ??
          "other line",
        from,
        `${(ctx.owner as any).id}|${line.slice(0, 60)}`,
        `tag at ${fmtS(s)} held up only by a reflected offensive debuff`,
        line,
      );
  }
}
