/** kickEatenScan.ts — every enemy kick that landed on a friendly owner, one
 * JSON line per kick, with the kick-eaten line the product would print for it
 * **with the per-round cap bypassed** (triage 2026-09-29, kick-eaten theme).
 *
 * Why: `acceptanceCapture.ts` sees only the kicks that survive
 * `KICK_EATEN_CAP`, so a facts change on a kick the cap drops is invisible in
 * a before/after capture, and a change that reorders the cap looks like a
 * facts change. This scan asks the product's own builder
 * (`ownerKickEatenEvents`) about one kick at a time, and separately records
 * which kicks the capped menu kept (`listed`).
 *
 * Per row: file, round index and start, owner (name / spec / whether this
 * owner recorded the log — only the recorder has SPELL_CAST_FAILED), the
 * instance's classification fields, `facts` (null = harmless, not listed in
 * any case), `listed` (on the product's menu: before the round's playable
 * end and kept by `kickEatenEvents`' sort and cap) and
 * `lockout` / `lockEndedBySuccessS` and `rejects` (the owner's raw rejected
 * presses after the kick: offset, spell, not-ready reason, dropped as a key
 * repeat), and
 * `srcCasts` (what the kick's source cast in the 3 s before the kick: the
 * forward check for `GAP_CLOSER_SPELL_IDS` — a spell that recurs on kicks
 * whose `sourceDistYd` exceeded `kickRangeYd` and is not on the list is a
 * candidate).
 *
 * Same walk as `acceptanceCapture.ts`: every round of every file, every
 * friendly owner, raw streams on. Run it before and after a change with the
 * same manifest and diff the two files by (file, round, owner, t).
 *
 * 用法:
 *   npx tsx packages/eval/scripts/kickEatenScan.ts \
 *     --manifest $GLADLOG_EVAL_HOME/corpus/manifest-archive-<date>.txt [--every 30] \
 *     --out /path/kicks.jsonl
 *   manifest 行是绝对路径(.txt 或 .gz)或相对 --archive-dir 的路径。
 */
import {
  analyzePlayerCCAndTrinket,
  ensureAnalysisData,
  ownerKickEatenEvents,
  playableEndMs,
  specToString,
} from "@gladlog/analysis";
import {
  dropKeyRepeatRejects,
  NOT_READY_REASONS,
} from "@gladlog/analysis/src/analysis/candidates/shared";
import {
  schoolLockedBy,
  spellSchoolMask,
} from "@gladlog/analysis/src/data/spellSchools";
import { POST_KICK_WINDOW_S } from "@gladlog/analysis/src/utils/ccTrinketAnalysis";
import { castFailedInWindow } from "@gladlog/analysis/src/utils/rawStreams";
import { GladLogParser, type GladMatch } from "@gladlog/parser";
import { type ICombatUnit, toLegacyMatch } from "@gladlog/parser-compat";
import { readFileSync, writeFileSync } from "fs";
import { resolve } from "path";

import { roundRawStreams } from "../src/corpus/appCandidates";
import {
  rawStreamsOfLines,
  readLogLines,
  unreadableLog,
} from "../src/corpus/logLines";
import { splitTeams } from "../src/explore/storeAccess";
import { arg, argOf } from "./lib/cli";

const manifest = arg("--manifest", "");
const every = argOf("--every", 1);
const archiveDir = arg("--archive-dir", "");
const outPath = arg("--out", "");
if (!manifest || !outPath) {
  console.error(
    "usage: kickEatenScan.ts --manifest <path> [--every N] [--archive-dir <dir>] --out <file.jsonl>",
  );
  process.exit(1);
}

/** How far before the kick the source's casts are listed (`srcCasts`). */
const SRC_CAST_LOOKBACK_MS = 3_000;

await ensureAnalysisData();
const files = readFileSync(manifest, "utf8")
  .split("\n")
  .map((s) => s.trim())
  .filter(Boolean)
  .filter((_, i) => i % every === 0);

const rows: string[] = [];
let rounds = 0;
let kicks = 0;
let listed = 0;
for (const f of files) {
  const p = f.startsWith("/") ? f : resolve(archiveDir, f);
  const parser = new GladLogParser();
  const items: GladMatch[] = [];
  parser.on("match", (m) => items.push(m));
  parser.on("shuffle", (s) => items.push(...(s.rounds as never[])));
  let textLines: string[];
  try {
    textLines = readLogLines(p);
  } catch (e) {
    unreadableLog(p, e);
    continue;
  }
  for (const line of textLines) parser.push(line);
  parser.end();
  let idx = 0;
  for (const m of items) {
    idx++;
    let legacy: ReturnType<typeof toLegacyMatch>;
    try {
      legacy = toLegacyMatch({ ...m, rawLines: [] } as GladMatch);
    } catch {
      continue;
    }
    rounds++;
    const { friends, enemies } = splitTeams(legacy);
    const enemyIds = new Set(enemies.map((u) => u.id));
    const enemyPets = (
      Object.values(legacy.units) as unknown as ICombatUnit[]
    ).filter((u) => u.ownerId && enemyIds.has(u.ownerId));
    const rawStreams = roundRawStreams(legacy, rawStreamsOfLines(textLines));
    for (const owner of friends) {
      try {
        const cc = analyzePlayerCCAndTrinket(
          owner,
          enemies,
          legacy as never,
          enemyPets,
        );
        if (cc.interruptInstances.length === 0) continue;
        const ctx = { combat: legacy, owner, friends, enemies, rawStreams };
        // `listed` = the product's own call: kicks past the playable end are
        // dropped before the sort and the cap (the per-kick call below keeps
        // them, so every kick still has its line)
        const menuIds = new Set(
          ownerKickEatenEvents(
            {
              ...ctx,
              playableEndMs: playableEndMs(
                legacy,
                Object.values(legacy.units) as never[],
              ),
            },
            cc.interruptInstances,
          ).map((e) => e.id),
        );
        const ownerCasts = (owner.spellCastEvents ?? []).map((e) => ({
          spellId: String(e.spellId ?? ""),
          tSeconds: (e.logLine.timestamp - legacy.startTime) / 1000,
        }));
        const recorder =
          rawStreams?.castFailed.some((e) => e.unitGuid === owner.id) ?? false;
        for (const k of cc.interruptInstances) {
          const ev = ownerKickEatenEvents(ctx, [k])[0] ?? null;
          kicks++;
          const isListed = ev !== null && menuIds.has(ev.id);
          if (isListed) listed++;
          // forward check for GAP_CLOSER_SPELL_IDS: what the source cast in
          // the 3 s before its kick landed (the kick itself excluded)
          const kickMs = legacy.startTime + k.atSeconds * 1000;
          const src = (legacy.units as Record<string, ICombatUnit>)[k.sourceId];
          const srcCasts = (src?.spellCastEvents ?? [])
            .filter(
              (e) =>
                e.logLine.event === "SPELL_CAST_SUCCESS" &&
                e.logLine.timestamp <= kickMs &&
                e.logLine.timestamp >= kickMs - SRC_CAST_LOOKBACK_MS &&
                e.spellId !== k.kickSpellId,
            )
            .map((e) => String(e.spellId ?? ""));
          // the owner's rejected presses in the post-kick window, raw: `nr`
          // = a not-ready reason, `kr` = dropped from the text as a key
          // repeat (`dropKeyRepeatRejects`)
          const raw = rawStreams
            ? castFailedInWindow(
                rawStreams,
                owner.id,
                k.atSeconds,
                k.atSeconds + POST_KICK_WINDOW_S,
              ).filter((h) => h.tSeconds > k.atSeconds)
            : [];
          const kept = new Set(dropKeyRepeatRejects(raw, ownerCasts));
          const lockMask = spellSchoolMask(k.interruptedSpellId);
          rows.push(
            JSON.stringify({
              file: f,
              round: idx,
              startTime: legacy.startTime,
              owner: owner.name,
              spec: specToString(owner.spec),
              recorder,
              at: Math.round(k.atSeconds * 1000) / 1000,
              kickSpellId: k.kickSpellId,
              interruptedSpellId: k.interruptedSpellId,
              postKick: k.postKick,
              switchWasHardCast: k.switchWasHardCast,
              listed: isListed,
              lockout: k.lockoutDurationSeconds,
              lockEndedBySuccessS: k.lockEndedBySuccessS ?? null,
              rejects: raw.map((h) => {
                const m = spellSchoolMask(String(h.spellId));
                const lastOwn = ownerCasts
                  .filter(
                    (c) =>
                      c.spellId === String(h.spellId) &&
                      c.tSeconds <= h.tSeconds,
                  )
                  .reduce((a, c) => Math.max(a, c.tSeconds), -Infinity);
                return {
                  dt: Math.round((h.tSeconds - k.atSeconds) * 1000) / 1000,
                  id: String(h.spellId),
                  nr: NOT_READY_REASONS.has(h.reason),
                  kr: !kept.has(h),
                  // seconds since the same spell last succeeded (null = never)
                  gap: Number.isFinite(lastOwn)
                    ? Math.round((h.tSeconds - lastOwn) * 1000) / 1000
                    : null,
                  // does the kick's lock cover this spell (null = unknown school)
                  sl:
                    lockMask === undefined || m === undefined
                      ? null
                      : schoolLockedBy(m, lockMask),
                };
              }),
              srcCasts,
              facts: ev?.facts ?? null,
            }),
          );
        }
      } catch {
        /* owner not analysable → excluded on both sides */
      }
    }
  }
}
writeFileSync(outPath, rows.join("\n") + "\n");
console.log(
  `files=${files.length} rounds=${rounds} kicks=${kicks} listed=${listed}`,
);
