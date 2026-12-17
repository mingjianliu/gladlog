// A reverse check of replayed *player* successes. Start with the raw event,
// not the cast list. Keep the uncut parser and the analysed span separate.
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

import { ensureAnalysisData, roundOver } from "@gladlog/analysis";
import {
  parseRawTimestamp,
  rawLineInstantMs,
} from "@gladlog/analysis/src/utils/rawStreams";

import { readLogLines } from "../../src/corpus/logLines.ts";
import { splitTeams } from "../../src/explore/storeAccess.ts";
import { buildRound, parseLines } from "../verify/rounds.ts";
import { isMainScan } from "../verify/scan.ts";
import { sourceHash } from "./auditSystem.mjs";
import { fingerprint } from "./reconciliation.ts";

const sha = (data) => createHash("sha256").update(data).digest("hex");
const read = (file) => JSON.parse(readFileSync(file, "utf8"));
function save(file, value) {
  const temp = file + "." + process.pid + ".tmp";
  writeFileSync(temp, JSON.stringify(value), { mode: 0o600, flag: "wx" });
  renameSync(temp, file);
}

// Base fields only. Quoted names may contain commas. An unsupported shape
// fails the run instead of silently dropping that opportunity.
const success =
  /^SPELL_CAST_SUCCESS,([^,]+),(?:"(?:[^"]|"")*"|[^,"]*),[^,]*,[^,]*,([^,]+),(?:"(?:[^"]|"")*"|[^,"]*),[^,]*,[^,]*,(\d+),/;
export function rawSuccess(line) {
  const cut = line.indexOf("  ");
  if (cut < 0 || !line.startsWith("SPELL_CAST_SUCCESS,", cut + 2)) return null;
  const match = success.exec(line.slice(cut + 2));
  const ms = parseRawTimestamp(line.slice(0, cut));
  assert(match && Number.isFinite(ms), "Unrecognised success prefix");
  return [match[1], match[3], match[2], ms];
}
function byLine(rows) {
  const m = new Map();
  for (const [line, ...fields] of rows) {
    assert(
      Number.isInteger(line) && line >= 0 && !m.has(line),
      "Missing or repeated source line",
    );
    m.set(line, fields);
  }
  return m;
}
export function compareSuccesses(raw, parsed) {
  const a = byLine(raw),
    b = byLine(parsed);
  const issues = [];
  for (const [line, row] of a) {
    const other = b.get(line);
    if (!isDeepStrictEqual(row, other))
      issues.push({
        line,
        kind: other ? "disagreement" : "raw-only",
        raw: row,
        parsed: other,
      });
    b.delete(line);
  }
  for (const [line, row] of b)
    issues.push({ line, kind: "parsed-only", parsed: row });
  return issues;
}

function capture(item, expected) {
  const r = buildRound(item, false),
    c = r.legacy;
  const owner = splitTeams(c).owner?.id;
  const players = Object.values(r.logged.units).filter((u) => u.info);
  const ids = new Set(players.map((u) => u.id));
  assert(
    owner && ids.has(owner) && fingerprint([r.start, owner]) === expected,
    "Recorder drift",
  );
  const raw = [];
  let otherPlayer = 0,
    nonPlayer = 0;
  for (const [i, line] of r.rawLines.entries()) {
    const fields = rawSuccess(line);
    if (!fields) continue;
    if (ids.has(fields[0])) raw.push([i, ...fields]);
    else if (fields[0].startsWith("Player-")) otherPlayer++;
    else nonPlayer++;
  }
  const casts = (u) =>
    u.spellCastEvents.filter(
      (e) => e.srcUnitId === u.id && e.logLine.event === "SPELL_CAST_SUCCESS",
    );
  const parsed = players.flatMap((u) =>
    casts(u).map((e) => [
      e.logLine.lineIndex,
      u.id,
      e.spellId,
      e.destUnitId,
      e.timestamp,
    ]),
  );
  const kept = players.flatMap((u) =>
    casts(c.units[u.id]).map((e) => e.logLine.lineIndex),
  );
  const lines = new Set(kept);
  assert(lines.size === kept.length, "Repeated kept line");
  const visible = raw.filter(([i]) => lines.has(i));
  const over = roundOver(r.logged);
  const deaths = players.flatMap((u) =>
    u.deathRecords.map((d) => {
      const line = r.rawLines[d.lineIndex];
      const at = line?.indexOf("  ");
      const parts = line?.slice(at + 2).split(",");
      const verified =
        at > 0 &&
        parseRawTimestamp(line.slice(0, at)) === d.timestamp &&
        parts[0] === "UNIT_DIED" &&
        parts[5] === u.id;
      return {
        ms: d.timestamp - r.start,
        line: d.lineIndex,
        id: u.id,
        verified,
        kept: c.units[u.id].deathRecords.some(
          (x) => x.lineIndex === d.lineIndex && x.timestamp === d.timestamp,
        ),
      };
    }),
  );
  const first = r.rawLines[0];
  const instant = rawLineInstantMs(first.slice(0, first.indexOf("  ")));
  return {
    id: item.id,
    identity: expected,
    start: r.start,
    stated: instant,
    players: [...ids].sort(),
    owner,
    cut: c.endTime - r.start,
    span: r.logged.endTime - r.start,
    why: over?.why,
    deaths,
    counts: {
      raw: raw.length,
      parsed: parsed.length,
      retained: kept.length,
      visible: visible.length,
      otherPlayer,
      nonPlayer,
    },
    issues: compareSuccesses(raw, parsed),
    casts: visible.map(([line, actor, spell, target, ms]) => [
      actor,
      spell,
      target,
      ms - r.start,
      line,
    ]),
  };
}
if (isMainScan(import.meta.url)) {
  const [root, dest, ...extra] = process.argv.slice(2);
  assert(root && dest && !extra.length, "Expected AUDIT_ROOT OUT");
  mkdirSync(dest, { recursive: true });
  const version = sourceHash(),
    run = read(join(root, "latest.json"));
  const expected = new Set(run.views.map((v) => v.identity));
  assert(expected.size && expected.size === run.views.length);
  const counts = {},
    seen = new Set();
  for (const src of run.sources) {
    assert(!seen.has(src.hash) && /^[a-f0-9]{64}$/.test(src.hash));
    seen.add(src.hash);
    const path = join(dest, src.hash + ".json");
    const stamp = read(join(root, "cache", src.id, "complete.json"));
    assert(
      stamp.hash === src.hash && stamp.id === src.id && stamp.views.length,
    );
    assert.equal(sha(readFileSync(src.file)), src.hash, "Input changed");
    if (!existsSync(path)) {
      await ensureAnalysisData();
      const items = parseLines(readLogLines(src.file));
      assert.equal(items.length, stamp.views.length);
      const rows = items.map((item, i) =>
        capture(item, stamp.views[i].identity),
      );
      save(path, {
        hash: src.hash,
        version,
        rows,
        checksum: fingerprint(rows),
      });
    }
    const b = read(path);
    assert(
      b.hash === src.hash &&
        b.version === version &&
        b.checksum === fingerprint(b.rows),
      "Stale or corrupt shard",
    );
    assert.deepEqual(
      b.rows.map((r) => r.identity),
      stamp.views.map((v) => v.identity),
    );
    for (const r of b.rows) {
      assert(expected.delete(r.identity), "Unexpected recorder");
      const bump = (k, n) => (counts[k] = (counts[k] ?? 0) + n);
      for (const [key, n] of Object.entries(r.counts)) bump(key, n);
      bump("issues", r.issues.length);
      bump("deaths", r.deaths.length);
      bump("unverifiedDeaths", r.deaths.filter((d) => !d.verified).length);
      bump("afterCut", r.deaths.filter((d) => !d.kept).length);
      bump("views", 1);
    }
    console.log(seen.size, counts.views);
  }
  assert(!expected.size && counts.raw > 0 && version === sourceHash());
  const summary = { version, run: run.run, archives: [...seen], counts };
  save(join(dest, "report.json"), summary);
  console.log(JSON.stringify(counts));
  if (
    counts.issues ||
    counts.unverifiedDeaths ||
    counts.visible !== counts.retained
  )
    process.exitCode = 1;
}
