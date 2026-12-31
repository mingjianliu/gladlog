/* eslint-disable @typescript-eslint/no-explicit-any -- the legacy round objects are untyped, as in buildCorpus */
/**
 * The rounds `buildCorpus` must write for one log and one owner view, counted
 * straight from the parser (a match is one round, a shuffle one per round)
 * and kept only where the shared `selectCorpusOwner` finds an owner — the one
 * skip buildCorpus is allowed. A gate run compares its entries against this,
 * so no swallowed error can shrink the set it checks (codex 30-RV-01 #3).
 */
import { GladLogParser, parseTimestamp } from "@gladlog/parser";
import { toLegacyMatch, toLegacyShuffle } from "@gladlog/parser-compat";

import { selectCorpusOwner } from "../../src/corpus/buildCorpus";
import { readLogLines } from "../../src/corpus/logLines";

export function expectedCorpusRounds(
  logPath: string,
  ownerFilter: "healer" | "dps" | "recorder",
): { id: string; refusedPresses: string }[] {
  const rounds: { id: string; combat: any }[] = [];
  const parser = new GladLogParser();
  parser.on("match", (m: any) =>
    rounds.push({ id: m.id, combat: toLegacyMatch(m) }),
  );
  parser.on("shuffle", (sh: any) =>
    (toLegacyShuffle(sh).rounds ?? []).forEach((combat: any, i: number) =>
      rounds.push({
        id: sh.rounds[i]?.id ?? `${sh.rounds[0]?.id}-r${i}`,
        combat,
      }),
    ),
  );
  for (const line of readLogLines(logPath)) parser.push(line);
  parser.end();
  return rounds.flatMap(({ id, combat }) => {
    const players = Object.values(combat.units as object).filter(
      (u: any) => u.info,
    );
    const owner = selectCorpusOwner(players, combat, ownerFilter);
    return owner ? [{ id, refusedPresses: refusedPressesOf(combat, owner) }] : [];
  });
}

/** What the owner's roster line must carry about refused presses, read off
 * the round's raw rows here and spelled out — not asked of the product's
 * predicate, whose missing attribute the gate reads as "visible". */
function refusedPressesOf(combat: any, owner: any): string {
  const by = new Set<string>();
  for (const l of combat.rawLines as string[]) {
    const m = /^(.*?) {2}SPELL_CAST_FAILED,([^,]+),/.exec(l);
    if (!m) continue;
    const t = parseTimestamp(m[1]!);
    if (t !== null && t >= combat.startTime && t <= combat.endTime)
      by.add(m[2]!);
  }
  if (by.has(owner.id)) return "";
  return ` refused_presses="${by.size > 0 ? "not in this log" : "unknown"}"`;
}
