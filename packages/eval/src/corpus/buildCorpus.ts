import {
  buildFindingsPrompt,
  buildMatchContext,
  ensureAnalysisData,
  isHealerSpec,
  specToString,
} from "@gladlog/analysis";
import { isAttemptWindow } from "@gladlog/analysis/src/analysis/defensiveAttempts";
import { CANDIDATE_TYPE_FLAGS } from "@gladlog/analysis/src/data/candidateTypeFlags";
import { ProductionDiagnostics } from "@gladlog/analysis/src/utils/productionDiagnostics";
import { GladLogParser } from "@gladlog/parser";
import {
  CombatUnitReaction,
  toLegacyMatch,
  toLegacyShuffle,
} from "@gladlog/parser-compat";
import fs from "fs-extra";
import path from "path";

import { archiveDecisions } from "../ab/decisionArchive";
import { candidatesAsTheAppRuns, roundRawStreams } from "./appCandidates";
import { rawStreamsOfLines, readLogLines, unreadableLog } from "./logLines";
import { buildPromptCoverage } from "./promptCoverage";

export interface IndexEntry {
  ordinal: number;
  file: string;
  matchId: string;
  spec: string;
  result: string;
  /** Name of the prompt's protagonist unit — the verification gates restore the
   * viewpoint from it (absent = old corpus, where the gates fall back to the
   * friendly healer). */
  ownerName?: string;
  /** Observed teammate healer CDs that overlap each numbered burst, in
   * ledger order. An empty list for a burst means no overlap. */
  healerHeldBurstOverlaps?: string[][];
}

/** The owner a corpus prompt is written for. `healer` = the friendly healer,
 * `recorder` = the unit that wrote the log (`combat.playerId`), `dps` = the
 * friendly non-healer with the most damage (deterministic; ties → first
 * iterated), otherwise the first player. One predicate for buildCorpus and
 * `scripts/abPairSelect.ts` (the differing-prompt pre-selection for A/Bs). */
export function selectCorpusOwner(
  players: any[],
  combat: { playerId?: string },
  ownerFilter: "healer" | "dps" | "recorder" | undefined,
): any | null {
  if (ownerFilter === "healer") {
    return (
      players.find(
        (u) =>
          isHealerSpec(u.spec) && u.reaction === CombatUnitReaction.Friendly,
      ) ?? null
    );
  }
  if (ownerFilter === "recorder")
    return players.find((u) => u.id === combat.playerId) ?? null;
  if (ownerFilter === "dps") {
    let best: any = null;
    let bestDmg = -1;
    for (const u of players) {
      if (u.reaction !== CombatUnitReaction.Friendly) continue;
      if (isHealerSpec(u.spec)) continue;
      const dmg = (u.damageOut ?? []).reduce(
        (sum: number, e: any) => sum + Math.abs(e.effectiveAmount ?? 0),
        0,
      );
      if (dmg > bestDmg) {
        bestDmg = dmg;
        best = u;
      }
    }
    return best;
  }
  return players[0] ?? null;
}

export async function buildCorpus(opts: {
  logPaths: string[];
  outDir: string;
  /** healer = the friendly healer; dps = the friendly non-healer with the
   * highest total damage (the D2 degraded verification corpus: the log recorder
   * is not that DPS, but every deterministic analysis is viewpoint-independent
   * and only [YOU]'s intentionality is one notch weaker); recorder = the log
   * recorder themselves (same semantics as the product's
   * StructuredAnalysisPanel — use this for a true DPS-viewpoint corpus). */
  ownerFilter?: "healer" | "dps" | "recorder";
  /** which prompt to write: `context` = the bare rich context, `findings` =
   * the production single-shot prompt (candidate menu + legend + context).
   * Unset: `GLADLOG_CORPUS_PROMPT=findings` → findings, else context. A gate
   * run passes it explicitly — the bare context has no candidate rows, so a
   * menu-reading gate never sees an input (codex 30-RV-01 #2). */
  prompt?: "context" | "findings";
  /** rethrow a log's parse / prompt-generation error instead of warning and
   * moving on: the catch is per file, so one error silently drops that
   * file's remaining rounds from whatever checks the corpus (codex
   * 30-RV-01 #3: a throw on round 2 of six left 1 entry, 0 hardFailures) */
  strict?: boolean;
}): Promise<{ entries: IndexEntry[]; fingerprint: string }> {
  const { logPaths, outDir, ownerFilter } = opts;
  const promptMode =
    opts.prompt ??
    (process.env.GLADLOG_CORPUS_PROMPT === "findings" ? "findings" : "context");
  // The spell-name / talent tables load in the background and the prompt must
  // never degrade — they have to be ready before any prompt is built (contract
  // in analysis' data/ensure.ts).
  await ensureAnalysisData();
  const entries: IndexEntry[] = [];
  const diagnostics = new ProductionDiagnostics();

  // Ensure output directories
  await fs.ensureDir(path.join(outDir, "prompts"));
  await fs.ensureDir(path.join(outDir, "manifests"));

  let ordinal = 1;

  for (const logPath of logPaths) {
    // The PvP log archive is gzip (`archive-gz/…/*.txt.gz`); reading it as
    // utf-8 parsed garbage and produced zero combats without an error. Its
    // lines, never one string (GH #228 / T451); a log that cannot be read is
    // reported as such, never built as an empty one.
    let contentLines: string[];
    try {
      contentLines = readLogLines(logPath);
    } catch (err) {
      if (opts.strict)
        throw new Error(`buildCorpus: ${logPath}: ${String(err)}`, {
          cause: err,
        });
      unreadableLog(logPath, err);
      continue;
    }
    try {
      const content = rawStreamsOfLines(contentLines);
      const parser = new GladLogParser();
      const combats: { gladId: string; combat: any }[] = [];

      parser.on("match", (m: any) =>
        combats.push({ gladId: m.id, combat: toLegacyMatch(m) }),
      );
      parser.on("shuffle", (sh: any) => {
        const legacy = toLegacyShuffle(sh);
        (legacy.rounds ?? []).forEach((round: any, idx: number) =>
          combats.push({
            gladId: sh.rounds[idx]?.id ?? `${sh.rounds[0]?.id}-r${idx}`,
            combat: round,
          }),
        );
      });

      for (const line of contentLines) {
        parser.push(line);
      }
      parser.end();

      // Process each combat
      for (const { gladId, combat } of combats) {
        const units: any[] = Object.values(combat.units);
        const players = units.filter((u) => u.info);

        // Select owner based on filter (shared with abPairSelect.ts so the
        // pair-selection pass and the corpus build agree on the owner)
        const owner: any = selectCorpusOwner(players, combat, ownerFilter);
        if (!owner) continue;

        // Separate friends and enemies
        const friends = players.filter((u) => u.reaction === owner.reaction);
        const enemies = players.filter((u) => u.reaction !== owner.reaction);

        // Build prompt (the timeline variant is the default, matching
        // production; GLADLOG_TIMELINE_PROMPT=0 falls back to the sparse variant
        // for a control arm)
        let healerHeldBurstOverlaps: IndexEntry["healerHeldBurstOverlaps"];
        const richContext = diagnostics.run(() => buildMatchContext(combat, friends, enemies, {
          owner,
          rawStreams: roundRawStreams(combat, content),
          onBurstLedger: (bursts) => {
            healerHeldBurstOverlaps = bursts.map(
              (burst) => burst.healerHeldOverlapping ?? [],
            );
          },
        }));
        // GLADLOG_CORPUS_PROMPT=findings renders the PRODUCTION single-shot
        // prompt (candidate menu + legend + rich context, exactly what
        // desktop/main/analysis.ts sends) instead of the bare context. Needed
        // for any A/B whose change lives in the candidate menu — with the bare
        // context both arms are byte-identical and eval-ab correctly aborts
        // (2026-08-30: five candidate-menu A/Bs hit exactly that).
        // GLADLOG_CANDIDATE_FLAGS_OFF=backlashDispel,kickPriority builds a
        // control arm on the SAME code with the named CANDIDATE_TYPE_FLAGS
        // forced false (the harness precedent: flags are flipped by direct
        // assignment). Same commit both arms → the only prompt delta is the
        // candidate lines the flags gate, which is exactly the A/B question.
        for (const key of (process.env.GLADLOG_CANDIDATE_FLAGS_OFF ?? "")
          .split(",")
          .map((k) => k.trim())
          .filter(Boolean)) {
          if (key in CANDIDATE_TYPE_FLAGS)
            (CANDIDATE_TYPE_FLAGS as Record<string, boolean>)[key] = false;
          else
            throw new Error(`GLADLOG_CANDIDATE_FLAGS_OFF: unknown flag ${key}`);
        }
        const candidates =
          promptMode === "findings"
            ? diagnostics.run(() => candidatesAsTheAppRuns(combat, owner.id, content, { collectDefensiveAttempts: true }))
            : undefined;
        const prompt = candidates
          ? diagnostics.run(() => buildFindingsPrompt(
              candidates,
              richContext,
              specToString(owner.spec) || String(owner.spec),
            ))
          : richContext;

        // Write prompt file
        const nnn = String(ordinal).padStart(3, "0");
        const id8 = gladId.slice(0, 8);
        const promptFile = path.join(outDir, "prompts", `${nnn}-${id8}.txt`);
        await fs.writeFile(promptFile, prompt, "utf-8");

        // Write manifest
        const { manifest, logged, cut } = diagnostics.run(() => buildPromptCoverage(combat, gladId));
        // Preserve the uncut audit separately. Never put a second manifest
        // under manifests/, where consumers enumerate one file per prompt.
        await fs.outputJson(
          path.join(outDir, "logged", nnn + ".json"),
          { cut: cut ?? null, logged },
          { spaces: 2 },
        );
        const manifestFile = path.join(outDir, "manifests", `${nnn}.json`);
        const kickSources = candidates
          ?.filter((c) => c.ourBurstSources)
          .map(({ id, ourBurstSources }) => ({ id, ourBurstSources }));
        const external = candidates && process.env.GLADLOG_EXTERNAL_WINDOWS === "1"
          ? await import("../../scripts/roundState/externalWindow")
          : undefined;
        const windows = candidates && external
          ? diagnostics.run(() => external.externalWindows(
              combat,
              owner,
              candidates,
              roundRawStreams(combat, content),
              contentLines,
            ))
          : [];
        const deathAttempts = candidates
          ?.filter(isAttemptWindow)
          .map(({ id, defensiveAttempts }) => ({
            id,
            defensiveAttempts: defensiveAttempts ?? [],
          }));
        await fs.writeJson(
          manifestFile,
          {
            ...manifest,
            ...(candidates ? { decisionArchive: archiveDecisions(prompt, candidates) } : {}),
            ...(kickSources?.length ? { kickSources } : {}),
            ...(deathAttempts?.length ? { deathAttempts } : {}),
            ...(windows.length ? { externalWindows: windows } : {}),
          },
          { spaces: 2 },
        );

        // result is from the owner's viewpoint (contract of the old ledger /
        // calibration suite: 'Win' | 'Loss' | 'Unknown')
        const winningTeamId = combat.winningTeamId;
        const ownerTeamId = owner.info?.teamId;
        const result =
          winningTeamId != null && ownerTeamId != null
            ? String(winningTeamId) === String(ownerTeamId)
              ? "Win"
              : "Loss"
            : "Unknown";

        // Create index entry
        entries.push({
          ordinal,
          file: `prompts/${nnn}-${id8}.txt`,
          matchId: gladId,
          spec: specToString(owner.spec) || String(owner.spec),
          result,
          ownerName: owner.name,
          healerHeldBurstOverlaps,
        });

        ordinal++;
      }
    } catch (err) {
      if (opts.strict)
        throw new Error(`buildCorpus: ${logPath}: ${String(err)}`, {
          cause: err,
        });
      // Log error but continue processing other files
      console.warn(`WARN: ${logPath}: ${err}`);
    }
  }

  // Outside the lenient per-file catch: a degraded corpus must never pass.
  diagnostics.assertComplete();

  // Write index
  const indexFile = path.join(outDir, "index.json");
  await fs.writeJson(indexFile, entries, { spaces: 2 });

  // Compute fingerprint
  let fingerprint: string;
  if (entries.length === 0) {
    fingerprint = "0: ..";
  } else {
    const first = entries[0].matchId.slice(0, 8);
    const last = entries[entries.length - 1].matchId.slice(0, 8);
    fingerprint = `${entries.length}: ${first}..${last}`;
  }

  // Write fingerprint
  const fingerprintFile = path.join(outDir, "fingerprint.txt");
  await fs.writeFile(fingerprintFile, fingerprint + "\n", "utf-8");

  return { entries, fingerprint };
}
