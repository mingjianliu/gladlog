import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { ensureAnalysisData } from "@gladlog/analysis";
import type { Finding } from "@gladlog/analysis/src/analysis/types";
import { controlRejectKindOf } from "@gladlog/analysis/src/context/controlRejectedPresses";
import { getEnglishSpellName } from "@gladlog/analysis/src/data/spellEffectData";
import {
  namedCannotCastIntervals,
  spellPressBlockingAt,
} from "@gladlog/analysis/src/utils/cannotCastIntervals";
import { forbearanceStopsPress } from "@gladlog/analysis/src/utils/cooldowns";
import { parseLine } from "@gladlog/parser";
import { parseOptionsOf } from "@gladlog/parser/src/l3/timezone";

import {
  candidatesAsTheAppRuns,
  roundRawStreams,
} from "../../src/corpus/appCandidates";
import { rawStreamsOfLines, readLogLines } from "../../src/corpus/logLines";
import {
  type Action,
  auditTactics,
  type Evidence,
} from "../../src/quality/tacticalAudit";
import { buildRound, parseLines } from "../verify/rounds";
import { isMainScan } from "../verify/scan";

interface Capture {
  key: string;
  archive: string;
  startTime: number;
  ownerGuid: string;
  rawHash: string;
  findings: Finding[];
}

// Use round-local raw lines for provenance and the production reconstruction
// for eligibility. Do not use the model's statements as clocks.
export function loadTacticalRound(p: Omit<Capture, "findings">) {
  const lines = readLogLines(p.archive);
  const matches = parseLines(lines).filter((m) => m.startTime === p.startTime);
  assert.equal(matches.length, 1, "Missing or ambiguous round");
  const r = buildRound(matches[0], false);
  const me = r.players.find((u) => u.id === p.ownerGuid);
  assert(me, "Owner not in roster");
  const raw = rawStreamsOfLines(lines);
  const streams = roundRawStreams(r.logged, raw);
  assert(
    streams &&
      createHash("sha256").update(JSON.stringify(streams)).digest("hex") ===
        p.rawHash,
    "Round evidence mismatch",
  );
  const candidates = candidatesAsTheAppRuns(r.logged, p.ownerGuid, raw);
  const enemies = new Set<string>(
    r.players.filter((u) => u.reaction !== me.reaction).map((u) => u.id),
  );
  const intervals = namedCannotCastIntervals(me, enemies, r.units);
  const blocked = spellPressBlockingAt(me, enemies, r.units, true);
  const options = parseOptionsOf(matches[0]);
  const actions: Action[] = [];
  for (const [index, line] of r.rawLines.entries()) {
    const e = parseLine(line, options);
    if (
      !e?.spell ||
      !e.base ||
      e.timestamp < r.start ||
      e.timestamp > r.roundEndAt
    )
      continue;
    const id = String(e.spell.spellId);
    actions.push({
      at: e.timestamp - r.start,
      line: index + 1,
      kind: e.eventName,
      src: e.base.srcGuid,
      dst: e.base.destGuid,
      id,
      name: getEnglishSpellName(id, e.spell.spellName),
      miss: e.missed?.missType,
      controlRejected:
        (e.eventName === "SPELL_CAST_FAILED" &&
          !!controlRejectKindOf(e.params[11] ?? "")) ||
        undefined,
    });
  }
  actions.sort((a, b) => a.at - b.at || a.line - b.line);
  const evidence: Evidence = {
    owner: me.id,
    actions,
    enemies,
    controls: intervals
      .filter((iv) => !iv.lockout)
      .map((iv) => ({
        from: iv.from - r.start,
        to: iv.to - r.start,
        id: iv.spellId,
        blocks: (spell, at) =>
          blocked(spell, r.start + at).some(
            (x) => x.spellId === iv.spellId && !x.lockout,
          ),
      })),
    forbidden: (id, dst, at) => {
      const unit = r.players.find((u) => u.id === dst);
      return (
        !!unit &&
        forbearanceStopsPress(me, id, unit, r.units, at / 1000, r.start)
      );
    },
  };
  return { r, me, streams, candidates, evidence };
}

export function replayTactics(p: Capture) {
  const { evidence, candidates } = loadTacticalRound(p);
  const audit = auditTactics(evidence, candidates, p.findings);
  return {
    key: p.key,
    startTime: p.startTime,
    ownerGuid: p.ownerGuid,
    rawHash: p.rawHash,
    audit,
  };
}

if (isMainScan(import.meta.url)) {
  const captures: Capture[] = JSON.parse(readFileSync(process.argv[2], "utf8"));
  assert(
    Array.isArray(captures) &&
      captures.length &&
      new Set(captures.map((p) => p.key)).size === captures.length,
    "Expected distinct captures",
  );
  await ensureAnalysisData();
  for (const p of captures) console.log(JSON.stringify(replayTactics(p)));
}
