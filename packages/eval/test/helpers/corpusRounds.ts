/* eslint-disable @typescript-eslint/no-explicit-any -- the legacy round objects are untyped, as in buildCorpus */
/**
 * The rounds `buildCorpus` must write for one log and one owner view, counted
 * straight from the parser (a match is one round, a shuffle one per round)
 * and kept only where the shared `selectCorpusOwner` finds an owner — the one
 * skip buildCorpus is allowed. A gate run compares its entries against this,
 * so no swallowed error can shrink the set it checks (codex 30-RV-01 #3).
 */
import { GladLogParser, parseLine } from "@gladlog/parser";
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
export function refusedPressesOf(
  combat: { rawLines: string[]; startTime: number; endTime: number },
  owner: { id: string },
): string {
  const by = new Set<string>();
  for (const l of combat.rawLines) {
    if (!l.includes("SPELL_CAST_FAILED")) continue;
    const r = parseLine(l);
    if (r?.eventName !== "SPELL_CAST_FAILED") continue;
    const [guid, spellId, spellName, reason] = [0, 8, 9, 11].map(
      (i) => r.params[i],
    );
    // a row cut short is no refusal: it must state the spell and the reason
    if (guid === undefined || spellName === undefined || reason === undefined)
      continue;
    if (!Number.isFinite(parseInt(spellId ?? "", 10))) continue;
    if (r.timestamp >= combat.startTime && r.timestamp <= combat.endTime)
      by.add(guid);
  }
  if (by.has(owner.id)) return "";
  return ` refused_presses="${by.size > 0 ? "not in this log" : "unknown"}"`;
}
