// Recreate the offline calibration on a disjoint archive manifest. No
// individual match, timestamp, player ID or file path goes into the table.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { ensureAnalysisData } from "@gladlog/analysis";
import { successfulCooldownPressRows } from "@gladlog/analysis/src/utils/cooldownLifecycle";
import {
  cooldownEntryExactAt,
  cooldownViewBefore,
  unitCooldownEntry,
} from "@gladlog/analysis/src/utils/cooldowns";

import { parseTimestamp } from "../../../parser/src/l1/timestamp.ts";
import { readLogLines, readManifest } from "../../src/corpus/logLines.ts";
import { buildRound, parseLines } from "../verify/rounds.ts";
import { isMainScan } from "../verify/scan.ts";

const sampleIds = new Set(
  "17 1044 194509 33206 471195 116849 190784 107574 363534 1953 2050 235450 11426 357170 374251 22842 18562 235313 1850 358267 33891 109132 121536 48792 45438 115310 6940 47788 204018 1022 47585".split(
    " ",
  ),
);

// With C charges initially full, a sequence of N>C spends requires
// N-C sequential recharges. Check all suffixes, not just adjacent gaps.
export function requiredRecharge(times, capacity) {
  const last = times.length - 1;
  let fastest = Infinity;
  for (let i = 0; i <= last - capacity; i++) {
    fastest = Math.min(
      fastest,
      (times[last] - times[i]) / (last - i + 1 - capacity),
    );
  }
  return fastest;
}

export function priestIntervals(lines, record) {
  let actors = new Map(),
    events = new Map();
  function flush() {
    for (const rows of events.values()) {
      const triggers = rows.filter((r) => r.id === "472433");
      const paid = { 17: [], 194509: [] };
      for (const { id, t } of rows) {
        if (
          id === "472433" ||
          (id === "194509" && triggers.some((e) => Math.abs(e.t - t) <= 150))
        )
          continue;
        const cap = id === "17" ? 1 : 2;
        const times = paid[id];
        times.push(t);
        if (times.length > cap)
          record("256/" + id + "/" + cap, requiredRecharge(times, cap));
      }
    }
    actors = new Map();
    events = new Map();
  }
  for (const line of lines) {
    if (line.includes("  ARENA_MATCH_START,")) {
      flush();
      continue;
    }
    if (line.includes("  COMBATANT_INFO,")) {
      const fields = line.split(",[")[0].split(",");
      actors.set(fields[1], fields.at(-1));
      continue;
    }
    if (!line.includes("  SPELL_CAST_SUCCESS,Player-")) continue;
    const fields = line.split(",", 11),
      actor = fields[1];
    const id = fields[9] === "1253593" ? "17" : fields[9];
    if (actors.get(actor) !== "256" || !["17", "194509", "472433"].includes(id))
      continue;
    const t = parseTimestamp(line.split("  ")[0]);
    if (!t) continue;
    if (!events.has(actor)) events.set(actor, []);
    events.get(actor).push({ id, t });
  }
  flush();
}

async function main() {
  const [manifest, ...excluded] = process.argv.slice(2);
  assert(
    manifest && excluded.length,
    "Expected calibration manifest and at least one excluded latest.json",
  );
  const seen = new Set(
    excluded.flatMap((path) =>
      JSON.parse(readFileSync(path, "utf8")).sources.map((s) => s.hash),
    ),
  );
  const minimum = {},
    maximum = {};
  await ensureAnalysisData();
  const files = readManifest(manifest);
  assert(files.length);
  for (const file of files) {
    const hash = createHash("sha256").update(readFileSync(file)).digest("hex");
    assert(!seen.has(hash), "Duplicate or evaluation archive in training data");
    seen.add(hash);
    const lines = readLogLines(file);
    const local = new Set();
    function add(table, k, v) {
      const row = (table[k] ??= { archives: 0, n: 0, ms: v });
      const key = (table === minimum ? "min" : "max") + k;
      if (!local.has(key)) row.archives++;
      local.add(key);
      row.n++;
      row.ms = table === minimum ? Math.min(row.ms, v) : Math.max(row.ms, v);
    }
    priestIntervals(lines, (k, v) => add(minimum, k, v));
    for (const item of parseLines(lines)) {
      const r = buildRound(item, false);
      const combat = { ...r.legacy, rawLines: r.rawLines };
      for (const unit of Object.values(combat.units)) {
        if (!unit.spec) continue;
        const ids = new Set(
          successfulCooldownPressRows(unit, r.start, r.roundEndAt)
            .map((p) => p.spellId)
            .filter((id) => sampleIds.has(id)),
        );
        for (const id of ids) {
          const e = unitCooldownEntry(unit, combat, id);
          if (!e || e.isProcOnly || e.spellId !== id) continue;
          for (const cast of e.casts.slice(1)) {
            const t = cast.timeSeconds;
            const x = cooldownEntryExactAt(
              cooldownViewBefore(e, t),
              t - 0.001,
              { pressesBefore: true },
            );
            if (x)
              add(
                maximum,
                [unit.spec, id, e.charges ?? 1].join("/"),
                Math.round(x.remainingS * 1000),
              );
          }
        }
      }
    }
  }
  console.log(
    JSON.stringify({ archives: files.length, minimum, maximum }, null, 2),
  );
}
if (isMainScan(import.meta.url)) await main();
