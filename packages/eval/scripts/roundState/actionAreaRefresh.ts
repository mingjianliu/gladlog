import { buffFullDurationForCaster } from "@gladlog/analysis/src/utils/buffDuration";
import { AURA_BEFORE_CAST_ROW_MAX_MS, CAST_ROW_LAG_MAX_MS } from "@gladlog/analysis/src/utils/castRowLag";
import { isNoPlayerPressRow } from "@gladlog/analysis/src/utils/pressRow";
import { isResyncBatchAt, RESYNC_BATCH_SPAN_MS } from "@gladlog/analysis/src/utils/resyncBatch";
import { parseLine } from "@gladlog/parser";
import { type AtomicArenaCombat, CombatUnitPowerType, type ICombatUnit, type ISpellEvent, LogEvent } from "@gladlog/parser-compat";

import type { AreaPress, AreaReceipt } from "./actionAreaReceipt";
import routes from "./actionAreaReceipts.json";
import { compressedSpendEvidence } from "./actionGcd";
import { paidVoidShieldTail } from "./actionPaidVoidShield";

export type AreaRefreshProof = {
  priorLine: number;
  priorMs: number;
  peerLine: number;
  peerMs: number;
  peerId: string;
  anchorLine: number;
  anchorMs: number;
  anchorEvent: "SPELL_CAST_START" | "SPELL_AURA_REMOVED";
};

const nil = "0000000000000000";
const refreshEvent = LogEvent.SPELL_AURA_REFRESH;
const lifeBoundary = new Set(["UNIT_DIED", "UNIT_DESTROYED", "SPELL_RESURRECT"]);
type ReadRaw = (line: number | undefined, event: LogEvent, at: number, target: string) => ReturnType<typeof parseLine> | undefined;

/** Verify the reported line facts and the complete nearby raw stream
 * independently of the parsed aura/press selection. */
export function verifyAreaRefreshBatch(
  press: AreaPress, target: string, receipt: AreaReceipt, until: number,
  lines: readonly string[],
): boolean {
  const proof = receipt.refresh;
  const { atMs: at, line, spellId: id, actorId } = press;
  const hit = receipt.atMs;
  const closed = hit + CAST_ROW_LAG_MAX_MS;
  const max = routes[id as keyof typeof routes]?.[3];
  if (!proof || typeof max !== "number" || press.selectedTargetId !== null ||
      line == null || receipt.pressLine !== line || receipt.event !== refreshEvent ||
      receipt.spellId !== id || line >= receipt.line || at > hit ||
      hit - at > CAST_ROW_LAG_MAX_MS || closed >= until ||
      proof.priorLine >= line || proof.priorMs >= at - RESYNC_BATCH_SPAN_MS ||
      hit - proof.priorMs >= max || proof.peerId === target ||
      proof.peerLine === receipt.line || proof.peerMs - at > CAST_ROW_LAG_MAX_MS ||
      (proof.peerLine < receipt.line ? proof.peerMs > hit : proof.peerMs < hit) ||
      Math.abs(proof.peerMs - hit) > RESYNC_BATCH_SPAN_MS) return false;
  const nativeStart = id === "48438";
  if (nativeStart
    ? proof.anchorEvent !== LogEvent.SPELL_CAST_START ||
      proof.priorLine >= proof.anchorLine || proof.anchorLine !== line - 1 ||
      proof.anchorMs > at || at - proof.anchorMs > 1
    : proof.anchorEvent !== LogEvent.SPELL_AURA_REMOVED || at + AURA_BEFORE_CAST_ROW_MAX_MS >= until ||
      proof.anchorLine <= line || proof.anchorLine >= receipt.line ||
      proof.anchorMs < at || proof.anchorMs > hit || proof.anchorMs - at > RESYNC_BATCH_SPAN_MS) return false;
  const earlySelf = nativeStart && proof.peerId === actorId && proof.peerLine + 1 === proof.anchorLine &&
    proof.peerMs <= proof.anchorMs && at - proof.peerMs <= 1;
  if (!earlySelf && (proof.peerLine <= Math.max(line, proof.anchorLine) ||
      proof.peerMs < Math.max(at, proof.anchorMs))) return false;
  const cast = parseLine(lines[line] ?? "");
  if (cast?.eventName !== LogEvent.SPELL_CAST_SUCCESS || cast.timestamp !== at ||
      cast.params[0] !== actorId || cast.params[4] !== nil || cast.params[8] !== id ||
      cast.castCosts?.length !== 1 || cast.castCosts[0]!.powerType !== CombatUnitPowerType.Mana ||
      cast.castCosts[0]!.cost <= 0) return false;
  const match = (index: number, ms: number, event: string, dest: string, spell: string) => {
    const row = parseLine(lines[index] ?? "");
    return row?.eventName === event && row.timestamp === ms && row.params[0] === actorId &&
      row.params[4] === dest && row.params[8] === spell &&
      (event === LogEvent.SPELL_CAST_START || row.params[11] === "BUFF");
  };
  if (!match(proof.priorLine, proof.priorMs, LogEvent.SPELL_AURA_APPLIED, target, id) ||
      !match(proof.peerLine, proof.peerMs, LogEvent.SPELL_AURA_APPLIED, proof.peerId, id) ||
      !match(receipt.line, hit, refreshEvent, target, id) ||
      !match(proof.anchorLine, proof.anchorMs, proof.anchorEvent, nativeStart ? nil : actorId,
        nativeStart ? id : "1253591")) return false;
  // Raw combat includes deaths or duplicate rows that need not reach the
  // typed aura lists. Start before the parent interval and read past delivery.
  const parentFrom = at - CAST_ROW_LAG_MAX_MS;
  const effectFrom = at - RESYNC_BATCH_SPAN_MS;
  let begin = proof.priorLine;
  while (begin > 0) {
    const previous = parseLine(lines[begin - 1] ?? "");
    if (!previous || previous.timestamp < parentFrom) break;
    begin--;
  }
  const last = Math.max(receipt.line, proof.peerLine);
  for (let index = begin; index < lines.length; index++) {
    const row = parseLine(lines[index] ?? "");
    if (!row) return false;
    if (row.timestamp > closed) return index > last;
    const [src, , , , dest, , , , spell] = row.params;
    if (lifeBoundary.has(row.eventName) && index > proof.priorLine &&
        (dest === target || dest === actorId || (dest === proof.peerId && row.timestamp >= effectFrom))) return false;
    if (src !== actorId) continue;
    if (row.eventName === LogEvent.SPELL_CAST_SUCCESS && index !== line && row.timestamp >= parentFrom)
      return false;
    if (spell !== id || !row.eventName.startsWith("SPELL_AURA_")) continue;
    if ((dest === target && index > proof.priorLine && index !== receipt.line) ||
        (dest === proof.peerId && row.timestamp >= effectFrom && index !== proof.peerLine)) return false;
  }
  return true;
}

function nativeAnchor(
  combat: AtomicArenaCombat, actor: ICombatUnit, input: ISpellEvent,
  until: number, read: ReadRaw,
) {
  const line = input.logLine.lineIndex!;
  const at = input.timestamp;
  if (input.spellId === "48438") {
    if (String(actor.spec) !== "105") return;
    // These paid Wild Growth casts log START beside SUCCESS, including
    // on the same millisecond. This is an input witness, never a cast bar.
    const row = actor.castStartEvents?.find(x =>
      x.spellId === input.spellId && x.srcUnitId === actor.id &&
      x.logLine.event === LogEvent.SPELL_CAST_START && x.logLine.lineIndex === line - 1 &&
      x.timestamp === x.logLine.timestamp && x.timestamp <= at && at - x.timestamp <= 1 &&
      x.destUnitId === nil,
    );
    if (row && read(line - 1, LogEvent.SPELL_CAST_START, row.timestamp, nil))
      return { anchorLine: line - 1, anchorMs: row.timestamp, anchorEvent: "SPELL_CAST_START" } as const;
    return;
  }
  const cutoff = at + AURA_BEFORE_CAST_ROW_MAX_MS;
  if (cutoff >= until) return;
  const compressed = compressedSpendEvidence(actor, combat.startTime);
  const proof = paidVoidShieldTail(combat, actor, input, cutoff,
    actor.spellCastEvents.filter(e => e.timestamp < cutoff),
    (spend, query) => !!compressed(spend, query));
  const carrier = actor.auraEvents.find(e =>
    e.spellId === "1253591" && e.srcUnitId === actor.id && e.destUnitId === actor.id &&
    e.logLine.event === LogEvent.SPELL_AURA_REMOVED &&
    e.logLine.lineIndex != null && proof?.includes("L" + e.logLine.lineIndex),
  );
  const index = carrier?.logLine.lineIndex;
  const raw = index == null ? undefined : parseLine(combat.rawLines?.[index] ?? "");
  if (carrier && index != null && !isResyncBatchAt(actor, carrier.timestamp) && raw?.eventName === "SPELL_AURA_REMOVED" &&
      raw.timestamp === carrier.timestamp && raw.params[0] === actor.id &&
      raw.params[4] === actor.id && raw.params[8] === carrier.spellId && raw.params[11] === "BUFF")
    return { anchorLine: index, anchorMs: carrier.timestamp, anchorEvent: "SPELL_AURA_REMOVED" } as const;
}

/** Refreshes may be passive. Bind a paid native input, a live prior aura
 * on the recipient and a separate new application in the same batch. */
export function reviewAreaRefresh(
  id: string, actor: ICombatUnit, ally: ICombatUnit, actual: readonly AreaPress[],
  until: number, team: readonly ICombatUnit[], combat: AtomicArenaCombat,
): AreaReceipt | undefined {
  if (!team.includes(actor) || !team.includes(ally) || !actor.id.startsWith("Player-") ||
      !ally.id.startsWith("Player-") || actor.id === ally.id || !combat.rawLines) return;
  const presses = actual.filter(p => p.spellId === id && p.actorId === actor.id);
  const [press] = presses;
  const line = press?.line;
  if (presses.length !== 1 || line == null || press?.selectedTargetId !== null ||
      press.atMs < combat.startTime || press.atMs + CAST_ROW_LAG_MAX_MS >= until) return;
  const at = press.atMs;
  const read: ReadRaw = (index, event, ms, target) => {
    if (!Number.isSafeInteger(index) || index == null || index < 0) return;
    const raw = parseLine(combat.rawLines?.[index] ?? "");
    return raw?.eventName === event && raw.timestamp === ms && raw.params[0] === actor.id &&
      raw.params[4] === target && raw.params[8] === id ? raw : undefined;
  };
  const cast = read(line, LogEvent.SPELL_CAST_SUCCESS, at, nil);
  const costs = cast?.castCosts;
  if (costs?.length !== 1 || costs[0]!.powerType !== CombatUnitPowerType.Mana || costs[0]!.cost <= 0 ||
      isResyncBatchAt(actor, at)) return;
  const ownAura = (e: ICombatUnit["auraEvents"][number], target: ICombatUnit) =>
    e.spellId === id && e.srcUnitId === actor.id && e.destUnitId === target.id &&
    e.logLine.lineIndex != null && e.timestamp === e.logLine.timestamp;
  const changes = ally.auraEvents.filter(e => ownAura(e, ally));
  const [hit, another] = changes.filter(e =>
    !!e.logLine.event?.startsWith("SPELL_AURA_") &&
    e.timestamp >= at - RESYNC_BATCH_SPAN_MS && e.timestamp <= at + CAST_ROW_LAG_MAX_MS);
  const hitLine = hit?.logLine.lineIndex;
  if (another || !hit || hitLine == null || hitLine <= line || hit.timestamp < at ||
      hit.timestamp + CAST_ROW_LAG_MAX_MS >= until || hit.auraType !== "BUFF" ||
      hit.logLine.event !== LogEvent.SPELL_AURA_REFRESH ||
      read(hitLine, LogEvent.SPELL_AURA_REFRESH, hit.timestamp, ally.id)?.params[11] !== "BUFF" ||
      isResyncBatchAt(ally, hit.timestamp)) return;
  if (changes.some(e => e !== hit && e.timestamp > at + CAST_ROW_LAG_MAX_MS &&
      e.timestamp <= hit.timestamp + CAST_ROW_LAG_MAX_MS)) return;
  const direct = actor.spellCastEvents.filter(e =>
    e.srcUnitId === actor.id && e.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
    e.timestamp >= at - CAST_ROW_LAG_MAX_MS && e.timestamp <= hit.timestamp + CAST_ROW_LAG_MAX_MS);
  const [input] = direct;
  if (direct.length !== 1 || !input || input.spellId !== id || input.destUnitId !== nil ||
      input.timestamp !== at || input.logLine.timestamp !== at || input.logLine.lineIndex !== line ||
      input.powerCosts?.length !== 1 || input.powerCosts[0]!.type !== CombatUnitPowerType.Mana ||
      input.powerCosts[0]!.cost !== costs[0]!.cost || isNoPlayerPressRow(input, actor.spellCastEvents)) return;
  const prior = changes.filter(e => e.logLine.lineIndex! < line && e.timestamp < at).at(-1);
  const priorLine = prior?.logLine.lineIndex;
  const duration = prior && buffFullDurationForCaster(id, actor, prior.timestamp);
  if (!prior || priorLine == null || !duration || prior.timestamp < combat.startTime ||
      prior.timestamp + duration * 1000 <= hit.timestamp ||
      prior.logLine.event !== LogEvent.SPELL_AURA_APPLIED || prior.auraType !== "BUFF" ||
      read(priorLine, LogEvent.SPELL_AURA_APPLIED, prior.timestamp, ally.id)?.params[11] !== "BUFF" ||
      isResyncBatchAt(ally, prior.timestamp)) return;
  const anchor = nativeAnchor(combat, actor, input, until, read);
  if (!anchor || (anchor.anchorEvent === "SPELL_AURA_REMOVED" &&
      (anchor.anchorLine >= hitLine || anchor.anchorMs > hit.timestamp))) return;

  for (const peer of team) {
    if (peer.id === ally.id || !peer.id.startsWith("Player-")) continue;
    for (const aura of peer.auraEvents) {
      const peerLine = aura.logLine.lineIndex;
      const peerMs = aura.timestamp;
      if (peerLine == null || !ownAura(aura, peer) || aura.auraType !== "BUFF" ||
          aura.logLine.event !== LogEvent.SPELL_AURA_APPLIED ||
          Math.abs(peerMs - hit.timestamp) > RESYNC_BATCH_SPAN_MS) continue;
      if (peer.auraEvents.some(e => e !== aura && ownAura(e, peer) &&
          e.timestamp >= at - RESYNC_BATCH_SPAN_MS && e.timestamp <= hit.timestamp + CAST_ROW_LAG_MAX_MS) ||
          isResyncBatchAt(peer, peerMs)) continue;
      const receipt = {
        pressLine: line, line: hitLine, atMs: hit.timestamp, spellId: id, event: "SPELL_AURA_REFRESH",
        refresh: { priorLine, priorMs: prior.timestamp, peerLine, peerMs, peerId: peer.id, ...anchor },
      };
      if (verifyAreaRefreshBatch(press, ally.id, receipt, until, combat.rawLines)) return receipt;
    }
  }
}
