/**
 * hiddenPressRefusedScan.ts — the forward check of `canBeHiddenPress`
 * (utils/hiddenPress.ts, pipeline T483): the auras with an official cooldown
 * that a player's re-listing batch showed new, by id, split by what the
 * predicate answers. `refused` rows are the ids the hidden-press readers (the
 * ledger, `[ENEMY CD]`, `[ENEMY HEAL CD]`, `[ENEMY DEF]`, `[PRESS]`) no longer
 * take for a press: each should be an aura nothing presses (Call of the Elder
 * Druid, Tyr's Deliverance). A button in that list is one whose cast row the
 * generated set `observedCastSpellIdsGenerated.json` has not seen — regenerate
 * the set (`observedCastSpellIds.ts`) over a wider manifest, or add the button
 * to `AURA_ONLY_ACTIVATION_IDS` when its press writes no cast row at all.
 *
 * Usage: npx tsx packages/eval/scripts/hiddenPressRefusedScan.ts --manifest <m> [--out <rows.txt>]
 */
/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { gunzipSync } from "node:zlib";

import { ensureAnalysisData } from "@gladlog/analysis";
import {
  effectiveCooldownSeconds,
  getEnglishSpellName,
} from "@gladlog/analysis/src/data/spellEffectData";
import { canBeHiddenPress } from "@gladlog/analysis/src/utils/hiddenPress";
import { isResyncBatchAt } from "@gladlog/analysis/src/utils/resyncBatch";
import { roundEndMs } from "@gladlog/analysis/src/utils/roundEnd";
import { GladLogParser, type GladMatch } from "@gladlog/parser";
import { toLegacyMatch } from "@gladlog/parser-compat";

import { arg } from "./lib/cli";

const manifest = arg("--manifest", "");
const outPath = arg("--out", "");

await ensureAnalysisData();
const files = readFileSync(manifest, "utf8")
  .split("\n")
  .map((s) => s.trim())
  .filter(Boolean);

const byId = new Map<string, { refused: boolean; n: number; rounds: number }>();
const rows: string[] = [];
let nFiles = 0;
let nRounds = 0;

for (const f of files) {
  const parser = new GladLogParser();
  const items: GladMatch[] = [];
  parser.on("match", (m) => items.push(m));
  parser.on("shuffle", (s) => items.push(...(s.rounds as never[])));
  let text: string;
  try {
    const raw = readFileSync(resolve(f));
    text = (f.endsWith(".gz") ? gunzipSync(raw) : raw).toString("utf8");
  } catch {
    continue;
  }
  nFiles++;
  for (const line of text.split("\n")) parser.push(line);
  parser.end();
  const tag = f.split("/").pop()!.slice(0, 8);
  items.forEach((m, ri) => {
    let legacy: any;
    try {
      legacy = toLegacyMatch({ ...m, rawLines: [] } as GladMatch);
    } catch {
      return;
    }
    nRounds++;
    const start: number = legacy.startTime;
    const endMs = roundEndMs(legacy);
    const seen = new Set<string>();
    for (const u of Object.values(legacy.units ?? {}) as any[]) {
      if (!u.info) continue;
      for (const a of (u.auraEvents ?? []) as any[]) {
        if (
          a.logLine.event !== "SPELL_AURA_APPLIED" ||
          !a.spellId ||
          a.srcUnitId !== u.id ||
          a.destUnitId !== u.id
        )
          continue;
        const ms: number = a.logLine.timestamp;
        if (ms < start || ms > endMs) continue;
        if (!((effectiveCooldownSeconds(a.spellId) ?? 0) > 0)) continue;
        if (!isResyncBatchAt(u, ms)) continue;
        // a logged press of it beside the batch: seen, not hidden
        if (
          ((u.spellCastEvents ?? []) as any[]).some(
            (c) =>
              c.logLine.event === "SPELL_CAST_SUCCESS" &&
              c.spellId === a.spellId &&
              Math.abs(c.logLine.timestamp - ms) <= 2000,
          )
        )
          continue;
        const refused = !canBeHiddenPress(a.spellId);
        const e = byId.get(a.spellId) ?? { refused, n: 0, rounds: 0 };
        e.n++;
        if (!seen.has(a.spellId)) e.rounds++;
        seen.add(a.spellId);
        byId.set(a.spellId, e);
        if (refused)
          rows.push(
            `${tag} r${ri + 1} spec ${u.spec} ${getEnglishSpellName(a.spellId, "") || a.spellId} (${a.spellId}) at ${((ms - start) / 1000).toFixed(2)}s`,
          );
      }
    }
  });
}

console.log(`files ${nFiles} rounds ${nRounds}`);
for (const refused of [true, false]) {
  const list = [...byId].filter(([, e]) => e.refused === refused);
  console.log(
    `${refused ? "refused" : "admitted"} by canBeHiddenPress: ${list.length} ids, ${list.reduce((s, [, e]) => s + e.n, 0)} batch applications`,
  );
  for (const [id, e] of list.sort((a, b) => b[1].n - a[1].n).slice(0, 60))
    console.log(
      `  ${getEnglishSpellName(id, "") || id} (${id}): ${e.n} in ${e.rounds} rounds, ${effectiveCooldownSeconds(id)}s cd`,
    );
}
if (outPath) writeFileSync(outPath, rows.join("\n") + "\n");
