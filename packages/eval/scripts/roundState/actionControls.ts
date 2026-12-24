import {
  dropKeyRepeatRejects,
  NOT_READY_REASONS,
} from "@gladlog/analysis/src/analysis/candidates/shared";
import { allyTargetKind } from "@gladlog/analysis/src/data/spellAllyTargetKind";
import {
  allyCopyEvidence,
  isAllyCopyWallId,
} from "@gladlog/analysis/src/utils/allyCopyWall";
import {
  castBarStartsOf,
  castCompletionTimes,
  JUKE_LOOKBACK_MS,
  sameMillisecondCastSuccessLines,
} from "@gladlog/analysis/src/utils/castBarOutcomes";
import type { CastFailedEvent } from "@gladlog/analysis/src/utils/rawStreams";
import { makeReplayCooldown } from "@gladlog/analysis/src/utils/replayCooldown";
import { isInstantCast } from "@gladlog/analysis/src/utils/spellMechanics";
import { type AtomicArenaCombat, LogEvent } from "@gladlog/parser-compat";

import type { SeparateStart } from "./actionDirectCasts";
import { intervalBucket } from "./actionGcdBudget";
import type { buildActionReach } from "./actionReach";
import type { ActionActor } from "./alternatives";

// Independent controls run after choices have been frozen. A refusal
// does not identify its target or distinguish GCD from a school lock.
export function verifyActionEvidence(
  combat: AtomicArenaCombat,
  actors: Map<string, ActionActor>,
  keys: ReadonlySet<string>,
  failures: CastFailedEvent[],
  reach: ReturnType<typeof buildActionReach>,
  separateStarts: SeparateStart[],
) {
  const counts: Record<string, number> = {};
  const leads: {
    actor: string;
    spell: string;
    ms: number;
    test: string;
    reason: string;
    refs: string[];
  }[] = [];
  const untrustedCompletions: {
    actor: string;
    spell: string;
    ms: number;
    startLine: number;
    sameMillisecondSuccessLine: number;
    discardedEndMs: number;
  }[] = [];
  const bump = (k: string) => {
    counts[k] = (counts[k] ?? 0) + 1;
  };
  const start = combat.startTime;
  for (const [actor, a] of actors) {
    const relevant = (id: string) => keys.has(actor + "/" + id);
    const starts = castBarStartsOf(a.unit, start).map((r) => ({
      spellId: r.id,
      timestamp: start + Math.round(r.t * 1000),
      lineIndex: r.line,
    }));
    // Count attributed deliveries separately. All starts and successes
    // remain in the unfiltered falsification control below.
    if (a.recorded && a.recorded !== a.presses) {
      const direct = new Set(a.presses);
      for (const row of a.recorded) if (!direct.has(row)) bump("invocation/" + row.spellId);
    }
    // Query the strict prefix at the real action, including cast starts
    // and actions outside the menu. Never use the result for inference.
    if (actor === combat.playerId) {
      for (const row of [...a.unit.spellCastEvents, ...(a.unit.castStartEvents ?? [])]) {
        const at = row.logLine.timestamp;
        if (row.srcUnitId !== actor || at <= start || at > combat.endTime) continue;
        const check = a.gcd(row.spellId, at, a.clock(at));
        bump("local-floor-control/" + (check.floor ? "restricted" : "no-conflict"));
        if (check.floor) leads.push({
          actor, spell: row.spellId, ms: at, test: "local-floor-control",
          reason: check.code, refs: check.refs,
        });
      }
    }
    const ends = castCompletionTimes(
      starts,
      a.presses.map((r) => ({
        spellId: r.spellId,
        timestamp: r.timestamp,
        lineIndex: r.logLine.lineIndex,
      })),
      JUKE_LOOKBACK_MS,
    );
    const sameMillisecond = sameMillisecondCastSuccessLines(
      starts,
      a.unit.spellCastEvents
        .filter((r) => r.srcUnitId === actor && r.logLine.event === LogEvent.SPELL_CAST_SUCCESS)
        .map((r) => ({
          spellId: r.spellId,
          timestamp: r.logLine.timestamp,
          lineIndex: r.logLine.lineIndex,
        })),
    );
    // Restore a completion only to its own bar, after the legacy
    // assignments are frozen. An empowered SUCCESS begins a hold.
    const extraEnds = new Map(separateStarts.filter(r =>
      r.actorId === actor && r.kind === "completed").map(r => [r.start.line, r.success.atMs]));
    for (const [i, row] of starts.entries()) {
      const at = row.timestamp,
        id = row.spellId,
        end = ends[i] ?? (row.lineIndex == null ? undefined : extraEnds.get(row.lineIndex));
      if (
        !relevant(id) ||
        end === undefined ||
        end <= at ||
        at <= start ||
        end > combat.endTime
      )
        continue;
      const witness = sameMillisecond[i];
      if (
        ends[i] !== undefined &&
        row.lineIndex !== undefined &&
        witness !== undefined &&
        a.unit.castStartEvents?.some(r =>
          r.srcUnitId === actor && r.logLine.event === LogEvent.SPELL_CAST_START &&
          r.spellId === id && r.logLine.timestamp === at && r.logLine.lineIndex === row.lineIndex)
      ) {
        // Keep the original sample in the audit, without rating the model
        // against a later ms reached by skipping this raw success.
        bump("completion/untrusted-pairing");
        untrustedCompletions.push({
          actor, spell: id, ms: at, startLine: row.lineIndex,
          sameMillisecondSuccessLine: witness, discardedEndMs: end,
        });
        continue;
      }
      const prediction = a.timing(id, at, end + 1);
      if (prediction.latestFinishMs !== null) {
        const delta = end - prediction.latestFinishMs;
        bump(
          "estimate/" +
            (delta <= 0
              ? "on-time"
              : delta <= 50
                ? "late-1-50"
                : delta <= 250
                  ? "late-51-250"
                  : "late-over-250"),
        );
        bump(
          "deadline1500/" +
            (prediction.latestFinishMs < at + 1500 ? "fits" : "miss") +
            "/" +
            (end < at + 1500 ? "fits" : "miss"),
        );
      }
      const flag =
        prediction.state === "restricted"
          ? "excluded"
          : prediction.latestFinishMs !== null &&
              prediction.latestFinishMs < end
            ? "later-than-model"
            : prediction.state;
      bump("completion/" + flag);
      if (flag === "excluded" || flag === "later-than-model")
        leads.push({
          actor,
          spell: id,
          ms: at,
          test: "completion/" + flag,
          reason: prediction.code,
          refs: [
            ...prediction.refs,
            "estimate:" + prediction.latestFinishMs,
            "observed-end:" + end,
          ],
        });
    }
    for (const press of a.presses) {
      const id = press.spellId,
        ms = press.timestamp - 1;
      if (!relevant(id) || ms <= start || !isInstantCast(id)) continue;
      const gcd = a.gcd(id, ms, a.clock(ms));
      bump("instant-gcd/" + gcd.state);
      if (gcd.required && gcd.state === "unknown")
        bump("nominal-gap/success/" + intervalBucket(a.gcd.catalogueGap(id, ms)));
      if (gcd.state === "restricted")
        leads.push({
          actor,
          spell: id,
          ms,
          test: "instant-gcd",
          reason: gcd.code,
          refs: gcd.refs,
        });
      if (isAllyCopyWallId(id)) {
        const hit = allyCopyEvidence(actor, press, Object.values(combat.units));
        bump(
          !hit
            ? "ally-copy/no-application"
            : hit.unit.id === press.destUnitId
              ? "ally-copy/matched"
              : "ally-copy/different-recipient",
        );
        if (!hit) continue;
        for (const g of reach(
          { actorId: actor, targetId: hit.unit.id, spellId: id },
          ms,
          false,
        ) ?? []) {
          bump("ally-copy/" + g.state);
          if (g.state === "restricted")
            leads.push({
              actor,
              spell: id,
              ms,
              test: "ally-copy",
              reason: g.code ?? g.reason,
              refs: [...g.refs, "application:" + hit.line],
            });
        }
        continue;
      }
      const targetId = press.destUnitId;
      if (
        !targetId ||
        targetId === actor ||
        !actors.has(targetId) ||
        allyTargetKind(id) !== "unit" ||
        actors.get(targetId)!.unit.reaction !== a.unit.reaction
      )
        continue;
      const gates = reach({ actorId: actor, targetId, spellId: id }, ms, false);
      if (!gates) continue;
      for (const g of gates) {
        bump("successful-target/" + g.key + "/" + g.state);
        if (g.state === "restricted")
          leads.push({
            actor,
            spell: id,
            ms,
            test: "successful-target/" + g.key,
            reason: g.code ?? g.reason,
            refs: g.refs,
          });
      }
    }
    const rejects = failures.filter(
      (r) =>
        r.unitGuid === actor &&
        relevant(String(r.spellId)) &&
        NOT_READY_REASONS.has(r.reason),
    );
    const independent = dropKeyRepeatRejects(
      rejects,
      a.presses.map((p) => ({
        spellId: p.spellId,
        tSeconds: (p.timestamp - start) / 1000,
      })),
    );
    counts["not-ready/repeated"] =
      (counts["not-ready/repeated"] ?? 0) + rejects.length - independent.length;
    if (!independent.length) continue;
    const reads = makeReplayCooldown(combat, a.unit);
    for (const hit of independent) {
      const ms = start + Math.round(hit.tSeconds * 1000) - 1,
        id = String(hit.spellId);
      if (ms <= start || ms >= combat.endTime) continue;
      const previous = a.presses
        .slice()
        .reverse()
        .find((p) => p.spellId === id && p.timestamp < ms);
      const read = reads(ms, "live").find((r) => r.id === id);
      const gcd = a.gcd(id, ms, a.clock(ms));
      const cd = a.cooldown(id, ms, read, previous, actor);
      if (gcd.required && gcd.state === "unknown" && isInstantCast(id))
        bump("nominal-gap/refusal/" + intervalBucket(a.gcd.catalogueGap(id, ms)));
      const state = [gcd, cd].some((g) => g.state === "restricted")
        ? "restricted"
        : [gcd, cd].every((g) => g.state === "supported")
          ? "both-clear"
          : "unknown";
      bump("not-ready/" + state);
      if (state === "both-clear")
        leads.push({
          actor,
          spell: id,
          ms,
          test: "not-ready",
          reason: hit.reason,
          refs: [...cd.refs, ...gcd.refs],
        });
    }
  }
  return {
    counts,
    leads,
    ...(untrustedCompletions.length ? { untrustedCompletions } : {}),
    ...(separateStarts.length ? { separateStarts } : {}),
  };
}
