// Standalone Node entry. Load each checkout through its own workspace links.
// Keep the desktop renderer and its browser globals out of eval's TS project.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { join,resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  forEachLogFileLine,
  readManifest,
  sha256OfLogLines,
} from "../../src/corpus/logLines.ts";
import { isMainScan } from "../verify/scan.ts";
import {
  compareInventory,
  compareRounds,
  fingerprint as hash,
  outputs,
} from "./reconciliation.ts";

export function digest(result) {
  const stats = result.stats;
  return {
    facts: Object.fromEntries(
      outputs.map((key) => {
        assert.ok(Object.hasOwn(result, key), "missing " + key);
        return [key, hash(result[key])];
      }),
    ),
    stats,
    bars: ["completed", "none", "stopped", "refused", "kicked"].reduce(
      (n, key) => n + (stats[key] ?? 0),
      0,
    ),
    unmatched: stats.ambiguousOrMissing ?? 0,
    excess: stats.over ?? 0,
    discrepancies: result.examples.map(hash),
  };
}

export async function createReader(checkout) {
  const root = realpathSync(checkout);
  const desktop = join(root, "packages/desktop/src/renderer/src/report/derive");
  const from = (dir, name) =>
    import(pathToFileURL(join(dir, name + ".ts")).href);
  const ui = (name) => from(desktop, name);
  const a = join(root, "packages/analysis/src");
  assert.equal(
    realpathSync(
      createRequire(join(desktop, "analysisInput.ts")).resolve(
        "@gladlog/analysis",
      ),
    ),
    realpathSync(join(a, "index.ts")),
  );
  const {
    ensureAnalysisData,
    buildFindingsPrompt,
    combatUpToRoundOver,
    castBarOutcomesOf,
  } = await from(a, "index");
  await ensureAnalysisData();
  const { inspectRound, inspectRescue } = await ui("roundInspector");
  const { toLegacySafe } = await ui("legacySource");
  const { ensureRawStreams } = await ui("rawStreamsCache");
  const { deriveCastBars } = await ui("castBars");
  const { roundEndMs } = await from(a, "utils/roundEnd");
  const { deriveMistakes } = await ui("mistakes");
  const { deriveReplay, sampleAt, pathUpTo } = await ui("replay");
  const { buildAnalysisInputWith, buildWindowAnalysisRequest } =
    await ui("analysisInput");
  const { deriveUncoveredHighlights } = await ui("uncoveredHighlights");
  const { makeReplayControl } = await from(a, "utils/replayControl");
  const { controlApplications } = await from(a, "utils/controlLifecycle");
  return async function inspect(source, fetchRaw) {
    const previous = globalThis.window;
    try {
      globalThis.window = {
        __gladlogFixture: { matches: { getRawStreams: fetchRaw } },
      };
      const raw = await ensureRawStreams(source);
      assert(raw.available, "missing raw evidence");
      const combat = toLegacySafe(source),
        stop = roundEndMs(combatUpToRoundOver(combat));
      const stats = {},
        examples = [];
      const all = [];
      const inc = (k) => (stats[k] = (stats[k] ?? 0) + 1);
      for (const u of Object.values(combat.units).filter((u) => u.info)) {
        const bars = deriveCastBars(source, u.id, raw),
          fallback = deriveCastBars(source, u.id, undefined);
        const outcomes = castBarOutcomesOf({
          unit: u,
          startMs: source.startTime,
          failed: raw.castFailed.filter((x) => x.unitGuid === u.id),
        });
        const credited = new Map();
        for (const x of outcomes)
          if (x.end.kind === "completed") {
            const t = source.startTime + Math.round(1000 * x.end.atS);
            if (t >= stop) continue;
            const key = x.id + "-" + t;
            const n = (credited.get(key) || 0) + 1;
            credited.set(key, n);
            if (
              n >
              u.spellCastEvents.filter(
                (z) =>
                  z.spellId === x.id &&
                  z.logLine.event === "SPELL_CAST_SUCCESS" &&
                  z.logLine.timestamp === t,
              ).length
            )
              inc("over");
          }
        all.push([outcomes, bars]);
        for (const x of outcomes) {
          const from = source.startTime + Math.round(x.t * 1000);
          if (from >= stop) continue;
          const select = (arr) =>
            arr.filter(
              (y) => y.fromMs === from && Number(y.spellId) === Number(x.id),
            );
          const b = select(bars),
            old = select(fallback);
          if (b.length !== 1) {
            inc("ambiguousOrMissing");
            continue;
          }
          const y = b[0],
            k = x.end.kind,
            end =
              k === "none"
                ? null
                : source.startTime + Math.round(x.end.atS * 1000);
          if (y.toMs >= stop || (end !== null && end >= stop)) continue;
          inc(k);
          if (
            old.length === 1 &&
            (old[0].outcome !== y.outcome || old[0].toMs !== y.toMs)
          )
            inc("rawAffects");
          if (
            (k === "completed" &&
              (y.outcome !== "completed" || end !== y.toMs)) ||
            (k === "none" && y.outcome === "completed") ||
            (k !== "none" &&
              k !== "completed" &&
              (y.outcome !== "cut" || end !== y.toMs))
          ) {
            inc(k + "Vs" + y.outcome);
            examples.push([
              u.id,
              x.id,
              x.t,
              k,
              x.end.atS,
              y.outcome,
              (y.toMs - source.startTime) / 1000,
            ]);
          }
        }
      }
      const c = combatUpToRoundOver(combat);
      const players = Object.values(c.units).filter((u) => u.info);
      const dr = players.map((u) => {
        const read = makeReplayControl(
          c,
          u,
          players.filter((x) => x.reaction !== u.reaction),
          raw.castFailed.filter((x) => x.unitGuid === u.id),
        );
        const ts = new Set([c.startTime, stop - 1]);
        for (const z of controlApplications(u)) {
          for (const t of [z.opening.ms, z.close?.ms, z.uncertainAt?.ms])
            if (Number.isFinite(t))
              for (const ms of [0, 400, 16000, 20000]) ts.add(t + ms);
        }
        return [...ts].map((t) =>
          ["live", "review"].map((m) => {
            const r = read(t, m);
            return [t, r.dr, r.drEvidence];
          }),
        );
      });
      const replay = deriveReplay(source);
      const frames = replay.tracks.map((track) =>
        track.samples
          .filter((s, i) => i % 25 === 0)
          .map((s) => [
            sampleAt(track, s.t),
            sampleAt(track, s.t + 1),
            pathUpTo(track, s.t).length,
          ]),
      );
      const seconds = (stop - source.startTime) / 1000;
      const rescue = await inspectRescue(source);
      const r = rescue.firstDeath(seconds, "review");
      const input = buildAnalysisInputWith(source, source.id, raw);
      const prompt = input?.richContext
        ? buildFindingsPrompt(input.candidates, input.richContext, input.spec)
        : null;
      const rows = deriveMistakes(source, undefined, "zh", raw);
      const highlights = deriveUncoveredHighlights(source, seconds, []);
      const windowed = buildWindowAnalysisRequest(
        source,
        Math.max(0, seconds - 10),
        seconds,
      );
      const result = {
        stats,
        examples,
        barHash: hash(all),
        dr: hash(dr),
        drN: dr.flat().length,
        frames: hash([replay, frames]),
        rescue: hash(r ?? null),
        rescueN: !!r,
        window: hash(windowed ?? null),
        windowN: !!windowed,
        inputN: !!input,
        prompt,
        candidates: input?.candidates ?? null,
        rows,
        highlights,
        shields: hash((await inspectRound(source)).shields),
      };
      return result;
    } finally {
      if (previous === undefined) delete globalThis.window;
      else globalThis.window = previous;
    }
  };
}

function json(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}
function save(file, value) {
  writeFileSync(file, JSON.stringify(value) + "\n", { flag: "wx" });
}

export function compare(base, run) {
  const before = json(join(base, "index.json")),
    after = json(join(run, "index.json"));
  const { paired, missing, fresh } = compareInventory(before, after);
  const changes = [],
    totals = { views: paired.length, bars: 0, excess: 0, discrepancies: 0 };
  for (const key of paired) {
    assert.match(key, /^[a-f0-9]{64}$/);
    const old = json(join(base, key + ".json")),
      current = json(join(run, key + ".json"));
    const diff = compareRounds(old, current);
    totals.bars += current.bars;
    totals.excess += current.excess;
    totals.discrepancies += current.discrepancies.length;
    if (
      diff.changed.length ||
      diff.coverageChanged ||
      diff.added.length ||
      diff.removed.length ||
      diff.excess
    )
      changes.push({ key, ...diff });
  }
  return { totals, missing, fresh, changes };
}

// Recycle renderer caches at file boundaries. Publish the index only on success.
function capture(manifest, out, root) {
  const files = readManifest(manifest);
  mkdirSync(out, { recursive: true });
  assert.equal(readdirSync(out).length, 0, "use a new output directory");
  const inventory = [];
  for (let i = 0; i < files.length; i += 12) {
    const part = join(out, "part-" + i + ".json");
    execFileSync(
      process.execPath,
      [
        "--import",
        "tsx",
        fileURLToPath(import.meta.url),
        "batch",
        part,
        out,
        root,
      ],
      {
        input: JSON.stringify(files.slice(i, i + 12)),
        stdio: ["pipe", "inherit", "inherit"],
      },
    );
    inventory.push(...json(part));
  }
  const keys = inventory.map((row) => row.key);
  compareInventory(keys, keys);
  save(join(out, "sources.json"), inventory);
  save(join(out, "index.json"), keys);
}

async function batch(files, out, root, part) {
  const inspect = await createReader(root);
  const { GladLogParser } = await import("@gladlog/parser");
  const { rawStreamsOfLines } = await import("../../src/corpus/logLines.ts");
  const { rawStreamsForRound } =
    await import("@gladlog/analysis/src/utils/rawStreams");
  const inventory = [];
  for (const file of files) {
    const parser = new GladLogParser(),
      matches = [];
    parser.on("match", (m) => matches.push(m));
    parser.on("shuffle", (s) => matches.push(...s.rounds));
    forEachLogFileLine(file, (line) => parser.push(line), { crlf: true });
    parser.end();
    if (!matches.length) throw Error("No complete match in " + file);
    for (const match of matches) {
      const key = hash([
        match.startTime,
        match.id,
        sha256OfLogLines(match.rawLines),
      ]);
      const source = JSON.parse(
        JSON.stringify({ ...match, id: key, rawLines: [] }),
      );
      const result = await inspect(source, async (_id, start, duration) =>
        rawStreamsForRound(rawStreamsOfLines(match.rawLines), start, duration),
      );
      save(join(out, key + ".json"), digest(result));

      inventory.push({ key, file, start: match.startTime });
    }
  }
  save(part, inventory);
}

if (isMainScan(import.meta.url)) {
  const [cmd, left, right, root = process.cwd()] = process.argv.slice(2);
  if (cmd === "capture" && left && right) capture(left, right, resolve(root));
  else if (cmd === "batch" && left && right)
    await batch(json(0), right, root, left);
  else if (cmd === "compare" && left && right) {
    const report = compare(left, right);
    console.log(JSON.stringify(report, null, 2));
    if (report.missing.length || report.fresh.length || report.changes.length)
      process.exitCode = 1;
  } else
    throw Error(
      "Usage: capture MANIFEST OUT [CHECKOUT] or compare BEFORE AFTER",
    );
}
