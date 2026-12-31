import { ensureAnalysisData } from "@gladlog/analysis";
import {
  type ActionActor, type ActionWindowAudit, type AlternativeWindow, evaluateActionWindows, reviewSeparateStarts,
} from "@gladlog/analysis/src/actionWindows/alternatives";
import { isArmamentButton } from "@gladlog/analysis/src/actionWindows/armamentOpportunities";
import { possibleRapidFireReset } from "@gladlog/analysis/src/actionWindows/rapidFireReset";
import { hasTemporaryCharge, temporaryCharge } from "@gladlog/analysis/src/actionWindows/temporaryCharge";
import { isFormReshiftCast } from "@gladlog/analysis/src/utils/castPress";
import { LOCK_LATE_OVERRIDE_BUFFS } from "@gladlog/analysis/src/utils/lockLateOverride";
import { logInstantOf } from "@gladlog/analysis/src/utils/logEra";
import { analyzeMitigationTiming } from "@gladlog/analysis/src/utils/mitigationTiming";
import { makeReplayCooldown } from "@gladlog/analysis/src/utils/replayCooldown";
import { buildRescueState } from "@gladlog/analysis/src/utils/rescueState";
import { type AtomicArenaCombat, type ISpellEvent, LogEvent } from "@gladlog/parser-compat";

import { forEachContext, type IContext, listContextFiles } from "../verify/rounds";
import { isMainScan } from "../verify/scan";
import { verifyActionEvidence } from "./actionControls";
import { executionFacts } from "./actionExecution";
import { overrideIndex } from "./actionOverrideFacts";
import { buildActionReach } from "./actionReach";
import { mechanismFacts } from "./mechanismFacts";
import { refusalChecks } from "./refusalChecks";

export * from "@gladlog/analysis/src/actionWindows/alternatives";

// Independent negative controls: at t-1 ms, the live reader should not
// exclude a real press about to succeed. This post-pass does not feed picks.
export function verifyActualPresses(
  combat: AtomicArenaCombat,
  actors: ReadonlyMap<string, Pick<ActionActor, "unit" | "presses" | "cooldown" | "clock">>,
  options: ReadonlySet<string>,
) {
  const counts: Record<string, number> = {};
  const conflicts: {
    actor: string;
    spell: string;
    ms: number;
    code: string;
    line: number | null;
    refs: string[];
    context: string;
  }[] = [];
  for (const [actor, a] of actors) {
    const previous = new Map<string, ISpellEvent>();
    const reads = makeReplayCooldown(combat, a.unit);
    for (const press of a.presses) {
      const id = press.spellId;
      if (!options.has(actor + "/" + id) && id !== "257044" && !hasTemporaryCharge(id) && !isArmamentButton(id)) continue;
      const ms = press.timestamp - 1;
      const prior = previous.get(id);
      previous.set(id, press);
      if (ms <= combat.startTime || (prior && prior.timestamp >= ms)) continue;
      const read = reads(ms, "live").find((r) => r.id === id);
      const out = a.cooldown(id, ms, read, prior, press.destUnitId || actor);
      const code = out.code ?? "other";
      const key = code + "/" + out.state;
      counts[key] = (counts[key] ?? 0) + 1;
      if (out.state === "restricted") {
        const grant = temporaryCharge(a.unit, id, prior, ms, a.clock(ms) ?? undefined);
        const reset = possibleRapidFireReset(a.unit, id, prior, ms);
        conflicts.push({
          actor,
          spell: id,
          ms,
          code,
          line: press.logLine.lineIndex ?? null,
          refs: out.refs,
          // Classification is retrospective only. Keep every contradiction
          // visible, including state changes in the final millisecond.
          context: grant?.code ?? (reset ? "possible-surging-shots" :
            isFormReshiftCast(a.unit, press)
            ? "form-reshift"
            : (code === "override-ended" ||
                  code === "override-base-observed") &&
                a.unit.auraEvents.some(
                  (e) =>
                    e.srcUnitId === actor &&
                    e.destUnitId === actor &&
                    LOCK_LATE_OVERRIDE_BUFFS[id]?.includes(e.spellId) &&
                    (e.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
                      e.logLine.event === LogEvent.SPELL_AURA_REFRESH) &&
                    e.timestamp === press.timestamp &&
                    e.logLine.lineIndex != null &&
                    press.logLine.lineIndex != null &&
                    e.logLine.lineIndex < press.logLine.lineIndex,
                )
              ? "grant-before-success-same-ms"
              : "unexplained"),
        });
      }
    }
  }
  return { counts, conflicts };
}

export function analyzeAlternatives(c: Pick<IContext, "legacy" | "rawLines" | "rawStreams" | "roundEndAt" | "start">,
  { reviewEndpoints = false } = {},
): {
  startMs: number;
  endMs: number;
  windows: AlternativeWindow[];
  cacheReads?: { hits: number; misses: number };
  mitigation?: ReturnType<typeof analyzeMitigationTiming>;
  actionChecks?: ReturnType<typeof verifyActionEvidence> & { refusals: ReturnType<typeof refusalChecks> };
  pressChecks?: ReturnType<typeof verifyActualPresses>;
} {
  let snapshot: ActionWindowAudit | undefined;
  const result = evaluateActionWindows(c, { reviewEndpoints }, state => { snapshot = state; });
  if (!snapshot) return result;
  const { windows, startMs, endMs } = result;
  const { actors, friends, enemies, combat, streams, retiredHealKeys,
    replay: r, clock, cacheHits, cacheMisses } = snapshot;
  const attempts = streams.available ? streams.castFailed : null;
  const auditKeys = new Set(windows.flatMap(w => w.options.map(o => o.actorId + "/" + o.spellId)));
  for (const key of retiredHealKeys) auditKeys.add(key);
  return {
    startMs,
    endMs,
    windows,
    pressChecks: verifyActualPresses(combat, actors, auditKeys),
    cacheReads: { hits: cacheHits, misses: cacheMisses },
    mitigation: analyzeMitigationTiming(combat, {
      players: [...friends, ...enemies],
      endMs,
      includeEstimates: false,
    }),
    actionChecks: {
      ...verifyActionEvidence(
        combat,
        actors,
        auditKeys,
        streams.castFailed,
        buildActionReach(combat, buildRescueState(combat, r), clock),
        reviewSeparateStarts([...actors.values()], startMs, endMs, streams.castFailed, c.rawLines, clock),
      ),
      refusals: refusalChecks(combat, actors, attempts, friends, enemies, endMs),
    },
  };
}

if (isMainScan(import.meta.url)) {
  await ensureAnalysisData();
  const args = process.argv.slice(2);
  const [capture, fileNos] = args.filter(a => a !== "--facts");
  if (!capture)
    throw new Error(
      "Usage: alternatives.ts <capture> [comma-separated file numbers] [--facts]",
    );
  const wanted = fileNos ? new Set(fileNos.split(",").map(Number)) : undefined;
  const files = listContextFiles(capture).filter(
    (f) => !wanted || wanted.has(f.fileNo),
  );
  if (!files.length) throw new Error("No alternatives capture views");
  const unmapped: string[] = [];
  forEachContext(
    capture,
    files,
    (c) => {
      const result = analyzeAlternatives(c, { reviewEndpoints: true });
      const facts = args.includes("--facts") ? mechanismFacts(
        { ...c.legacy, rawLines: c.rawLines } as AtomicArenaCombat, result.windows,
      ) : undefined;
      const stream = facts && c.rawStreams();
      const edges = stream ? overrideIndex(logInstantOf(c.legacy as AtomicArenaCombat, c.start)) : undefined;
      const executions = stream && Object.values((c.legacy as AtomicArenaCombat).units)
        .filter(u => u.id.startsWith("Player-"))
        .flatMap(u => executionFacts(u, c.start, c.roundEndAt,
          stream.available ? stream.castFailed : null, edges));
      console.log(
        JSON.stringify({
          where: c.where,
          round: c.roundKey,
          ...result, facts, executions,
        }),
      );
    },
    unmapped,
  );
  if (unmapped.length) throw new Error(unmapped.join("\n"));
}
