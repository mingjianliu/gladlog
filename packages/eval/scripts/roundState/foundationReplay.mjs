// Probe the same live question before and after withholding later parsed rows.
// Preserve the roster, loadout, clock and end boundary to isolate row visibility.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

import { ensureAnalysisData } from "@gladlog/analysis";
import { allyTargetKind } from "@gladlog/analysis/src/data/spellAllyTargetKind";
import { parseRawTimestamp } from "@gladlog/analysis/src/utils/rawStreams";
import { makeReplayCooldown } from "@gladlog/analysis/src/utils/replayCooldown";
import { resyncBatchWitnessAt } from "@gladlog/analysis/src/utils/resyncBatch";
import {
  roundState,
  vitalTimeline,
} from "@gladlog/analysis/src/utils/roundState";
import { parseLine } from "@gladlog/parser";

import { roundRawStreams } from "../../src/corpus/appCandidates.ts";
import { rawStreamsOfLines, readLogLines } from "../../src/corpus/logLines.ts";
import { splitTeams } from "../../src/explore/storeAccess.ts";
import { buildRound, parseLines } from "../verify/rounds.ts";
import { isMainScan } from "../verify/scan.ts";
import { buildActionCooldown, historyClock } from "./actionCooldown.ts";
import { buildActionGcd } from "./actionGcd.ts";
import { buildActionReach } from "./actionReach.ts";
import { buildActionTiming } from "./actionTiming.ts";
import { sourceHash } from "./auditSystem.mjs";
import { auditControlId } from "./controlAudit.ts";
import { fingerprint } from "./reconciliation.ts";

function bump(obj, key, n = 1) {
  obj[key] = (obj[key] ?? 0) + n;
}
export function clippedUnit(unit, ms) {
  const out = { ...unit };
  for (const [name, rows] of Object.entries(unit)) {
    if (!Array.isArray(rows)) continue;
    out[name] = rows.filter((row) => {
      const time = row?.timestamp ?? row?.logLine?.timestamp;
      if (time == null) return true;
      assert(Number.isFinite(time), "Invalid event clock " + name);
      return time <= ms;
    });
  }
  return out;
}
function inputs(combat, streams, ms) {
  const units = Object.fromEntries(
    Object.entries(combat.units).map(([id, u]) => [id, clippedUnit(u, ms)]),
  );
  const past = (row) =>
    combat.startTime + Math.round(row.tSeconds * 1000) <= ms;
  return [
    { ...combat, units, rawLines: [] },
    streams && {
      ...streams,
      castFailed: streams.castFailed.filter(past),
      manaSamples: streams.manaSamples.filter(past),
    },
  ];
}
// Deliberately select questions at event boundaries. The event may choose
// the instant, never the answer. Count each distinct millisecond only once.
export function boundaryCuts(units, streams, start, end) {
  const cuts = new Set(),
    opportunities = {};
  const mark = (key, at) => {
    if (!Number.isFinite(at) || at < start || at > end) return;
    bump(opportunities, "boundary/" + key);
    for (const offset of [-1, 0, 1]) {
      const ms = at + offset;
      if (ms >= start && ms <= end) cuts.add(ms);
    }
  };
  for (const u of units) {
    for (const r of u.unconsciousRecords ?? [])
      mark("unconscious", r.timestamp);
    for (const r of u.deathRecords ?? []) mark("death", r.timestamp);
    const first = (rows, predicate) =>
      rows?.find(
        (r) => r.timestamp >= start && r.timestamp <= end && predicate(r),
      );
    mark(
      "bar",
      first(u.castStartEvents, (e) => e.srcUnitId === u.id)?.timestamp,
    );
    const applied = (a) =>
      a.destUnitId === u.id && a.logLine.event === "SPELL_AURA_APPLIED";
    mark(
      "control",
      first(u.auraEvents, (a) => applied(a) && auditControlId(a.spellId))
        ?.timestamp,
    );
    const batch = first(
      u.auraEvents,
      (a) => applied(a) && resyncBatchWitnessAt(u, a.timestamp) > a.timestamp,
    );
    if (batch) mark("resync", resyncBatchWitnessAt(u, batch.timestamp));
    const refused = streams?.castFailed.find(
      (r) => r.unitGuid === u.id && r.tSeconds >= 0,
    );
    if (refused) mark("refusal", start + Math.round(refused.tSeconds * 1000));
  }
  return { cuts, opportunities };
}
function readers(c, streams, clock) {
  const { friends, enemies } = splitTeams(c);
  const state = roundState(c, friends, enemies, undefined, streams);
  const reach = buildActionReach(c, state);
  const buttons = new Map(
    state.players.map(({ id }) => {
      const unit = c.units[id];
      return [
        id,
        {
          cooldown: clock && buildActionCooldown(c, unit, clock),
          replay: clock && makeReplayCooldown(c, unit),
          gcd: buildActionGcd(
            unit,
            c.startTime,
            c.endTime,
            streams?.available ? streams.castFailed : null,
            c,
          ),
          timing: buildActionTiming(c, unit),
        },
      ];
    }),
  );
  return { state, reach, buttons };
}
export function compareFields(a, b, record) {
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)]))
    record(k, a[k], b[k]);
}
function audit(r, streams, expected, edges) {
  const c = edges ? { ...r.legacy, rawLines: r.rawLines } : r.legacy,
    { owner } = splitTeams(c);
  assert(
    owner?.id && fingerprint([r.start, owner.id]) === expected,
    "Owner or round drift",
  );
  const clock = historyClock(r.start, r.rawLines);
  const all = readers(c, streams, edges ? clock : null);
  const times =
    edges &&
    r.rawLines.map((line) => {
      const split = line.indexOf("  ");
      return split < 0 ? null : parseRawTimestamp(line.slice(0, split));
    });
  const counts = {},
    diff = {},
    examples = [],
    ids = new Set();
  const end = Math.min(
    r.roundEndAt,
    r.start + Math.floor(all.state.duration * 1000),
  );
  assert(end > r.start, "Empty timeline");
  const cuts = new Set(
    [0.25, 0.5, 0.75].map(
      (frac) => r.start + Math.floor((end - r.start) * frac),
    ),
  );
  const event = owner.spellCastEvents.find(
    (e) =>
      e.timestamp > r.start + (end - r.start) / 2 &&
      e.timestamp < end &&
      e.srcUnitId === owner.id,
  );
  if (event) {
    cuts.add(event.timestamp - 1);
    cuts.add(event.timestamp);
  }
  if (edges) {
    const extra = boundaryCuts(
      all.state.players.map((p) => c.units[p.id]),
      streams,
      r.start,
      end,
    );
    Object.assign(counts, extra.opportunities);
    for (const ms of extra.cuts) cuts.add(ms);
  }
  const track = (key, id, ms, actual, short) => {
    bump(counts, key);
    if (isDeepStrictEqual(actual, short)) return;
    bump(diff, key);
    if (examples.filter((x) => x.key === key).length < 2)
      examples.push({ key, id, ms, actual, short });
  };
  const players = all.state.players;
  for (const player of players) {
    const u = c.units[player.id];
    for (const cast of u.spellCastEvents) {
      if (
        cast.srcUnitId !== u.id ||
        cast.timestamp < r.start ||
        cast.timestamp > end ||
        cast.logLine.event !== "SPELL_CAST_SUCCESS"
      )
        continue;
      ids.add(cast.spellId);
      const i = cast.logLine.lineIndex;
      const raw = i == null ? null : parseLine(r.rawLines[i]);
      if (raw?.base && !/^0+$/.test(raw.base.destGuid) && raw.base.destGuid)
        track(
          "castTarget",
          u.id,
          cast.timestamp,
          cast.destUnitId,
          raw.base.destGuid,
        );
      track(
        "castSource",
        u.id,
        cast.timestamp,
        [u.id, cast.spellId, cast.timestamp, "SPELL_CAST_SUCCESS"],
        raw
          ? [
              raw.base?.srcGuid,
              String(raw.spell?.spellId),
              raw.timestamp,
              raw.eventName,
            ]
          : null,
      );
    }
  }
  for (const ms of [...cuts].sort((a, b) => a - b)) {
    const [prefix, pastStreams] = inputs(c, streams, ms);
    if (edges)
      prefix.rawLines = r.rawLines.filter(
        (_, i) => times[i] != null && times[i] <= ms,
      );
    const pastClock = edges ? historyClock(r.start, prefix.rawLines) : clock;
    if (edges) track("button/history", owner.id, ms, clock(ms), pastClock(ms));
    const short = readers(prefix, pastStreams, edges ? pastClock : null);
    const t = (ms - r.start) / 1000;
    const full = all.state.at(t, "live"),
      past = short.state.at(t, "live");
    assert.deepEqual(all.state.players, short.state.players);
    bump(counts, "cuts");
    for (const { id, side } of players) {
      const x = full.unit(id),
        y = past.unit(id);
      compareFields(x, y, (k, a, b) => track("live/" + k, id, ms, a, b));
      const unit = c.units[id];
      if (x.sampleMs !== null) {
        const erased = vitalTimeline({ ...unit, advancedActions: [] }, end)(
          ms,
          "live",
        );
        track(
          "remove/samples",
          id,
          ms,
          [erased.sampleMs, erased.hp, erased.pos, erased.powers],
          [null, null, null, []],
        );
      }
      const prior = unit.spellCastEvents.filter(
        (e) =>
          e.timestamp < ms &&
          e.srcUnitId === id &&
          e.logLine.event === "SPELL_CAST_SUCCESS",
      );
      // Select the questions from the prefix alone, never from a future success.
      const spell = prior.at(-1)?.spellId;
      const bar = unit.castStartEvents
        ?.filter((e) => e.timestamp < ms && e.srcUnitId === id)
        .at(-1)?.spellId;
      for (const key of new Set([spell, bar].filter(Boolean))) {
        const a = all.buttons.get(id),
          b = short.buttons.get(id);
        if (edges) {
          const priorCast = prior.findLast((e) => e.spellId === key);
          const ask = (reader) =>
            reader.cooldown(
              key,
              ms,
              reader.replay(ms, "live").find((cd) => cd.id === key),
              priorCast,
              priorCast?.destUnitId || id,
            );
          track("button/cooldown", id, ms, ask(a), ask(b));
        }
        track(
          "button/gcd",
          id,
          ms,
          a.gcd(key, ms, clock(ms)),
          b.gcd(key, ms, pastClock(ms)),
        );
        track(
          "button/timing",
          id,
          ms,
          a.timing(key, ms, ms + 1500),
          b.timing(key, ms, ms + 1500),
        );
      }
      const ally = players.find((p) => p.side === side && p.id !== id);
      const button = prior.findLast(
        (e) => allyTargetKind(e.spellId) === "unit",
      );
      if (button && ally) {
        const ask = { actorId: id, targetId: ally.id, spellId: button.spellId };
        const a = all.reach(ask, ms),
          b = short.reach(ask, ms);
        if (a || b) track("button/reach", id, ms, a, b);
      }
    }
  }
  return {
    identity: expected,
    start: r.start,
    counts,
    diff,
    examples,
    ids: [...ids].sort(),
  };
}
function load(p) {
  return JSON.parse(readFileSync(p, "utf8"));
}
function save(path, data) {
  const temp = path + "." + process.pid + ".tmp";
  writeFileSync(temp, JSON.stringify(data), { flag: "wx", mode: 0o600 });
  renameSync(temp, path);
}
export function checkedRows(batch, hash, version, views) {
  assert(batch.hash === hash && batch.version === version, "Stale probe");
  assert.deepEqual(
    batch.rows.map((r) => r.identity),
    views.map((v) => v.identity),
    "Missing or reordered views",
  );
  assert.equal(batch.checksum, fingerprint(batch.rows), "Corrupt probe");
  return batch.rows;
}
if (isMainScan(import.meta.url)) {
  const [dir, out, part, total, mode, ...extra] = process.argv.slice(2);
  assert(
    !extra.length && (mode === undefined || mode === "boundaries"),
    "Unknown probe mode",
  );
  const edges = mode === "boundaries";
  const run = load(join(dir, "latest.json"));
  const source = sourceHash();
  const version = edges ? fingerprint([source, mode]) : source;
  if (part === "merge") {
    const views = new Map(run.views.map((v) => [v.identity, v]));
    assert(
      views.size === run.views.length &&
        views.size === Number(total) &&
        views.size > 0,
      "View inventory mismatch",
    );
    const counts = {},
      diff = {},
      examples = [],
      ids = new Set(),
      archives = new Set();
    for (const src of run.sources) {
      assert(!archives.has(src.hash), "Duplicate archive");
      archives.add(src.hash);
      const stamp = load(join(dir, "cache", src.id, "complete.json"));
      assert(
        stamp.id === src.id && stamp.hash === src.hash && stamp.views.length,
      );
      for (const row of checkedRows(
        load(join(out, src.hash + ".json")),
        src.hash,
        version,
        stamp.views,
      )) {
        assert(
          views.get(row.identity)?.key.startsWith(row.start + "-") &&
            views.delete(row.identity),
          "Unexpected view",
        );
        assert(
          row.counts.cuts > 0 && row.counts["live/hp"] > 0,
          "Empty timeline",
        );
        for (const [k, n] of Object.entries(row.counts)) bump(counts, k, n);
        for (const [k, n] of Object.entries(row.diff)) bump(diff, k, n);
        for (const x of row.examples)
          examples.push({ identity: row.identity, start: row.start, ...x });
        for (const id of row.ids) ids.add(id);
      }
    }
    assert.equal(views.size, 0, "Missing views");
    for (const key of [
      "castSource",
      "castTarget",
      "remove/samples",
      "button/gcd",
      "button/timing",
      "button/reach",
    ])
      assert(counts[key] > 0, "Missing opportunity " + key);
    if (edges)
      for (const key of ["button/history", "button/cooldown"])
        assert(counts[key] > 0, "Missing opportunity " + key);
    const report = {
      source,
      mode: mode ?? "standard",
      version,
      run: run.run,
      views: run.views.length,
      archives: archives.size,
      counts,
      diff,
      ids: [...ids].sort(),
      examples,
    };
    save(join(out, "report.json"), report);
    console.log(JSON.stringify({ version, counts, diff }));
    if (Object.keys(diff).length) process.exitCode = 1;
  } else {
    assert(
      Number.isInteger(+part) &&
        Number.isInteger(+total) &&
        +part >= 0 &&
        +part < +total &&
        +total <= run.sources.length,
    );
    mkdirSync(out, { recursive: true });
    await ensureAnalysisData();
    for (const [i, src] of run.sources.entries()) {
      if (i % +total !== +part) continue;
      const { file, hash, id } = src;
      const stamp = load(join(dir, "cache", id, "complete.json"));
      assert(stamp.id === id && stamp.hash === hash && stamp.views.length);
      assert.equal(
        createHash("sha256").update(readFileSync(file)).digest("hex"),
        hash,
        "Archive changed",
      );
      const dest = join(out, hash + ".json");
      if (existsSync(dest)) {
        checkedRows(load(dest), hash, version, stamp.views);
        continue;
      }
      const lines = readLogLines(file),
        items = parseLines(lines);
      const raw = rawStreamsOfLines(lines);
      assert.equal(items.length, stamp.views.length);
      const rows = items.map((item, i) => {
        const r = buildRound(item, false);
        return audit(
          r,
          roundRawStreams(r.legacy, raw),
          stamp.views[i].identity,
          edges,
        );
      });
      const batch = { hash, version, rows, checksum: fingerprint(rows) };
      checkedRows(batch, hash, version, stamp.views);
      save(dest, batch);
      console.log(i + 1, rows.length);
    }
  }
}
