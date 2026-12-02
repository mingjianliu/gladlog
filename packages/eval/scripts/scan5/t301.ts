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
import { getEnglishSpellName } from "@gladlog/analysis/src/data/spellEffectData";
import { dropAuraRebroadcasts } from "@gladlog/analysis/src/utils/auraRebroadcast";
import {
  friendlyOffensiveCdActiveAt,
  hasOffensiveSpellActive,
  offensiveCdOfAura,
  reflectedOffensiveAuraRuns,
} from "@gladlog/analysis/src/utils/cooldowns";
import {
  copyRunInPressWindow,
  reconstructEnemyCDTimeline,
  reflectedCopyRowsOfPress,
  reflectedCopyRunsOfPress,
} from "@gladlog/analysis/src/utils/enemyCDs";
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
  // the caster's spec, as the producer asks it (codex 85-tk-L4-T301-bwb-1
  // #2: a spec-keyed cooldown aura was no candidate here)
  offensiveCdOfAura(String(a.spellId), u.spec) !== undefined;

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

/** the producer's runs (`reflectedOffensiveAuraRuns`) — imported, never
 * restated here (Shared-Predicate Rule; codex 80-WSL-BWB-1 #9: the gate ran
 * its own copies, with a literal 1 s window, beside the producer's). The
 * before count's written-out selectors (for a tree without these exports)
 * are kept outside the gate, in eval-private
 * runs/next-round-2026-11-24/T301-bwb/t301-with-local-selectors.ts. */
type IRun = ReturnType<typeof reflectedOffensiveAuraRuns>[number];
const runsOf = (u: any): readonly IRun[] => reflectedOffensiveAuraRuns(u);
/** the presses whose copy a run is — those the producer gives a copy run
 * (`reflectedCopyRunsOfPress`, its own window; codex 85-tk-L4-T301-bwb-1
 * #1) — each with its next press of the spell */
const pressesOf = (u: any) => {
  const casts = ((u.spellCastEvents ?? []) as any[]).filter(
    (e) => ev(e) === "SPELL_CAST_SUCCESS",
  );
  return casts
    .map((e) => ({
      e,
      untilMs:
        casts.find((x) => x.spellId === e.spellId && tsOf(x) > tsOf(e))?.logLine
          .timestamp ?? Infinity,
    }))
    .filter(
      ({ e, untilMs }) =>
        reflectedCopyRunsOfPress(u, String(e.spellId), tsOf(e), untilMs)
          .length > 0,
    );
};
/** every row the copies' presses do not count as a landing, by the
 * producer's selection (`reflectedCopyRowsOfPress`) */
const copyRowsOf = (
  u: any,
  units: Record<string, any> | undefined,
): Set<object> => {
  const runs = runsOf(u);
  const out = new Set<object>(runs.flatMap((r) => r.rows));
  for (const { e, untilMs } of pressesOf(u))
    for (const x of reflectedCopyRowsOfPress(
      u,
      String(e.spellId),
      tsOf(e),
      untilMs,
      units,
    ))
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
      // one population member per signature span, bumped below — not one
      // more per caster (GH #256 S5b7: 605 read 35 checked for 19 spans)
      for (const [from, sigTo, auraId] of signatureSpansOf(u, endMs)) {
        const run = runs.find((r) => r.spellId === auraId && r.fromMs === from);
        const to = run ? Math.min(run.toMs, endMs) : sigTo;
        const cdId = offensiveCdOfAura(auraId, u.spec)!;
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
                // whose press's start window the span opens in, the
                // producer's own window (`copyRunInPressWindow`, codex
                // 85-tk-L4-T301-bwb-1 #1)
                .filter(
                  (c) =>
                    c.spellId === cdId ||
                    c.spellId === auraId ||
                    (typeof c.castTimeSeconds === "number" &&
                      copyRunInPressWindow(
                        from,
                        ctx.start + c.castTimeSeconds * 1000,
                      )),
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
