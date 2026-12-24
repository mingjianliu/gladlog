import { dropAuraRebroadcasts } from "@gladlog/analysis/src/utils/auraRebroadcast";
import { parseLine } from "@gladlog/parser";

// Keep the raw source empty. The closest preceding action is a lead for
// review, never an inferred player credit or a replacement damage event.
export function missingSourceEvidence(raw: readonly string[], line: number) {
  const hit = parseLine(raw[line] ?? "");
  if (!hit?.damage || !hit.base || !/^0*$/.test(hit.base.srcGuid ?? ""))
    return null;
  if (hit.eventName === "ENVIRONMENTAL_DAMAGE")
    return { kind: "environment" as const, line };
  if (hit.spell?.spellId !== 32409)
    return { kind: "unresolved" as const, line };
  let impact: number | undefined;
  for (let i = line - 1; i >= 0; i--) {
    const text = raw[i]!;
    if (!text.includes(",32379,")) continue;
    const action = parseLine(text);
    if (
      !action?.base ||
      action.base.srcGuid !== hit.base.destGuid ||
      action.spell?.spellId !== 32379 ||
      action.timestamp > hit.timestamp
    )
      continue;
    if (action.eventName === "SPELL_CAST_SUCCESS") {
      return {
        kind: "backlash" as const,
        line,
        cast: i,
        impact,
        delayMs: hit.timestamp - action.timestamp,
      };
    }
    if (action.eventName === "SPELL_DAMAGE") {
      if (impact !== undefined) break;
      impact = i;
    }
  }
  return { kind: "backlash" as const, line, impact };
}

const TOUCH_AURA = 210824;
const TOUCH_EXPLOSION = 210833;
// The independently observed immediate receipt band (0–3 ms). Longer
// delays and splash still retain their original damage rows.
const TOUCH_RECEIPT_MS = 3;

type TouchRow = {
  line: number;
  timestamp: number;
  srcUnitId: string;
  destUnitId: string;
};

/** Evidence of a primary-target explosion alongside the same caster's
 * aura closing. No press, splash attribution or accumulated pool is inferred. */
export function touchExplosionEvidence(raw: readonly string[]) {
  const auras: (TouchRow & { spellId: string; logLine: { event: string } })[] = [];
  const hits: TouchRow[] = [];
  for (const [line, text] of raw.entries()) {
    if (!text.includes(`,${TOUCH_AURA},`) && !text.includes(`,${TOUCH_EXPLOSION},`))
      continue;
    const r = parseLine(text);
    if (!r?.base) continue;
    const { srcGuid: srcUnitId, destGuid: destUnitId } = r.base;
    if (srcUnitId === destUnitId) continue;
    const evidence = { line, timestamp: r.timestamp, srcUnitId, destUnitId };
    if (
      r.spell?.spellId === TOUCH_AURA &&
      r.aura?.auraType === "DEBUFF" &&
      (r.eventName === "SPELL_AURA_APPLIED" ||
        r.eventName === "SPELL_AURA_REFRESH" ||
        r.eventName === "SPELL_AURA_REMOVED")
    ) {
      auras.push({
        ...evidence,
        spellId: String(TOUCH_AURA),
        logLine: { event: r.eventName },
      });
    } else if (
      destUnitId.startsWith("Player-") &&
      r.spell?.spellId === TOUCH_EXPLOSION &&
      r.eventName === "SPELL_DAMAGE" &&
      r.damage &&
      r.damage.amount > 0 &&
      srcUnitId.startsWith("Player-")
    ) {
      hits.push(evidence);
    }
  }

  const open = new Map<string, Map<string, TouchRow | null>>();
  const receipts: { application: number; removal: number; impact: number }[] = [];
  const closes = auras.filter((r) => r.logLine.event === "SPELL_AURA_REMOVED");
  // A pet can be a competing source of splash. Its removal can veto
  // ownership, but only a player target can receive a primary link here.
  const players = auras.filter((r) => r.destUnitId.startsWith("Player-"));
  for (const row of dropAuraRebroadcasts(players)) {
    const { srcUnitId, destUnitId, timestamp } = row;
    if (!srcUnitId.startsWith("Player-")) {
      if (row.logLine.event === "SPELL_AURA_REMOVED") open.delete(destUnitId);
      continue;
    }
    let byCaster = open.get(destUnitId);
    if (!byCaster) {
      byCaster = new Map();
      open.set(destUnitId, byCaster);
    }
    if (row.logLine.event === "SPELL_AURA_APPLIED") {
      // Two unmatched applications cannot establish an exclusive life.
      byCaster.set(srcUnitId, byCaster.has(srcUnitId) ? null : row);
      continue;
    }
    if (row.logLine.event === "SPELL_AURA_REFRESH") {
      byCaster.set(srcUnitId, null);
      continue;
    }
    const application = byCaster.get(srcUnitId);
    byCaster.delete(srcUnitId);
    if (!application || application.timestamp >= timestamp) continue;
    // Two nearby removals of this caster (even on different targets) can
    // both produce damage on the primary target through splash.
    if (
      closes.some(
        (other) =>
          other !== row &&
          other.srcUnitId === srcUnitId &&
          Math.abs(other.timestamp - timestamp) <= TOUCH_RECEIPT_MS,
      )
    )
      continue;
    const matches = hits.filter(
      (hit) =>
        hit.srcUnitId === srcUnitId &&
        hit.destUnitId === destUnitId &&
        Math.abs(hit.timestamp - timestamp) <= TOUCH_RECEIPT_MS,
    );
    const [hit] = matches;
    if (
      matches.length !== 1 ||
      !hit ||
      hit.line <= row.line ||
      hit.timestamp < timestamp
    )
      continue;
    receipts.push({
      application: application.line,
      removal: row.line,
      impact: hit.line,
    });
  }
  return receipts;
}
