/** Read-only, one output line per round. The previous capture supplies
 * archive addresses and round numbers only. Recompute windows from scratch. */
import { createHash } from "node:crypto";

import { ensureAnalysisData } from "@gladlog/analysis";
import { DefensiveState } from "@gladlog/analysis/src/utils/defensiveLifecycle";
import {
  buildDpsKillWindowLines,
  createKillWindowFactsComputer,
} from "@gladlog/analysis/src/utils/killWindowFacts";
import { computeOffensiveWindowsUncached } from "@gladlog/analysis/src/utils/offensiveWindows";

import { splitTeams } from "../src/explore/storeAccess";
import { loadLegacyWindows } from "./roundState/reference";
import { SPAN } from "./scan5/allyShield";
import { secOf, tsOf } from "./scan5/ctx";
import { forEachContext, listContextFiles } from "./verify/rounds";
import { isMainScan } from "./verify/scan";
if (isMainScan(import.meta.url)) {
  const [dir, shard, mode, part = "0", parts = "1"] = process.argv.slice(2);
  if (!["baseline", "pilot"].includes(mode) || !(+part >= 0 && +part < +parts))
    throw Error("capture sN baseline|pilot [part parts]");
  const seen = new Set<string>();
  const files = listContextFiles(dir).filter((f) => {
    const key = f.fileNo + ":" + f.round;
    if (f.shard !== shard || f.fileNo % +parts !== +part || seen.has(key))
      return false;
    seen.add(key);
    return true;
  });
  if (!files.length) throw Error("empty scan");
  await ensureAnalysisData();
  const legacy = mode === "baseline" ? await loadLegacyWindows() : undefined;
  const missing: string[] = [];
  forEachContext(
    dir,
    files,
    (c) => {
      const { friends, enemies } = splitTeams(c.legacy);
      const begin = performance.now();
      const state = mode === "pilot" ? new DefensiveState() : undefined;
      const windows = legacy
        ? legacy(enemies, friends, c.legacy)
        : computeOffensiveWindowsUncached(
            enemies,
            friends,
            c.legacy,
            undefined,
            state,
          );
      const ms = performance.now() - begin;
      const lines = buildDpsKillWindowLines(
        windows,
        enemies,
        createKillWindowFactsComputer(c.legacy, friends, enemies),
      );
      const spans = new Map<string, unknown>();
      for (const line of lines) {
        const m = SPAN.exec(line);
        if (!m) throw Error("Unknown window " + line);
        const holder = c.byName.get(m[4]);
        const span = /\(defenseless (\d+:\d+)–(\d+:\d+)\)/.exec(m[5]);
        if (
          !span &&
          !(m[1] === "VULNERABLE" && m[5].includes("no major defensives"))
        )
          continue;
        const a = secOf(span?.[1] ?? m[2]),
          b = secOf(span?.[2] ?? m[3]);
        const hits = [];
        for (const r of holder.absorbsIn ?? []) {
          const at = tsOf(r) - c.start;
          if (at < (a + 1) * 1000 || at > b * 1000 || !Number(r.absorbedAmount))
            continue;
          hits.push([at, r.srcUnitId, r.spellId, r.absorbedAmount]);
        }
        spans.set([holder.id, a, b].join("|"), { id: holder.id, a, b, hits });
      }
      console.log(
        JSON.stringify({
          key: c.roundKey,
          lives: state?.lives.length,
          added: state?.lives.filter((l) => l.evidence),
          where: c.where,
          start: c.start,
          ms,
          rss: process.memoryUsage().rss,
          hash: createHash("sha256")
            .update(JSON.stringify(windows))
            .digest("hex"),
          lines,
          spans: [...spans.values()],
        }),
      );
    },
    missing,
  );
  if (missing.length) throw Error(missing.join("\n"));
}
