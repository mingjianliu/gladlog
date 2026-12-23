import { getNpcIdFromGuid } from "@gladlog/analysis/src/utils/npcGuid";
import { uniqueOpeningRoster } from "@gladlog/analysis/src/utils/openingHistory";
import { parseRawTimestamp } from "@gladlog/analysis/src/utils/rawStreams";
import {
  RESYNC_BATCH_MIN_APPLIED,
  RESYNC_BATCH_SPAN_MS,
} from "@gladlog/analysis/src/utils/resyncBatch";
import {
  recordedPassiveRank,
  talentOwnershipFromTables,
} from "@gladlog/analysis/src/utils/talentOwnership";
import { parseLine } from "@gladlog/parser";
import { type AtomicArenaCombat, CombatUnitSpec } from "@gladlog/parser-compat";

const NPC = "221177";
const SUMMON = 445624;
const UNLEASH_LIFE = 73685;
const ANCESTRAL_SWIFTNESS = 443454;
const STORMKEEPER = 191634;
const LAVA_BURST = 51505;
const RIPTIDE = 61295;
const FINAL_CALLING_DAMAGE = 465717;
const HYDROBUBBLE = 444490;
const HYDROBUBBLE_RENEWAL_PAIR_MS = 1;
const copiedDamageIds = new Set([447419, 447425]); // Lava Burst, Chain Lightning
const copiedHealIds = new Set([447415, 447433]); // Healing Surge, Chain Heal
const SOURCE_WINDOW_MS = 2;
// Covers the observed jitter of the isolated lifetimes used to check the
// model. This only withdraws attribution near an older possible expiration.
const RENEWAL_COLLISION_MS = 160;
const triggerIds = new Set([UNLEASH_LIFE, ANCESTRAL_SWIFTNESS, STORMKEEPER, LAVA_BURST, RIPTIDE]);

type Row = { line: number; ms: number };
type Cast = Row & { spell: number };
type Receipt = Cast & (
  { event: "SPELL_DAMAGE" | "SPELL_HEAL" } |
  { event: "SPELL_AURA_APPLIED"; target: string }
);
type ReceiptKind = "copied" | "final-calling" | "other";
type Birth = Row & { owner: string; guid: string; conflictingOwner: boolean };
type Source = "ordinary" | "unleash-life" | "unknown";

interface AncestorSummonDuration {
  guid: string;
  owner: string;
  birthLine: number;
  birthMs: number;
  rosterLine: number | null;
  source: Source;
  trigger: Cast | null;
  nominalMs: number | null;
  nominalUntilMs: number | null;
  death: Row | null;
  lastDirectEffect: Cast | null;
  lastDirectEffectKind: ReceiptKind | null;
  lastCopiedEffect: Receipt | null;
  lastFinalCallingEffect: Receipt | null;
  lastOtherDirectEffect: Receipt | null;
  possibleRenewal: { priorGuid: string; finalCalling: Receipt } | null;
}

function append<K, V>(index: Map<K, V[]>, key: K, value: V) {
  const entries = index.get(key);
  if (entries) entries.push(value);
  else index.set(key, [value]);
}

function openingLoadout(combat: AtomicArenaCombat, birth: Birth) {
  const unit = combat.units[birth.owner];
  if (!unit) return;
  const roster = uniqueOpeningRoster(combat, unit, birth.ms);
  if (!roster) return;
  const spec = String(roster.info.specId);
  if (spec !== CombatUnitSpec.Shaman_Elemental && spec !== CombatUnitSpec.Shaman_Restoration) return;
  const talents = roster.info.talents;
  if (!talents.length || talents.some(t => t.length !== 3 || t.some(n => !Number.isInteger(n)))) return;
  const actor = {
    spec,
    info: {
      ...unit.info!,
      talents: talents.map(([id1, id2, count]) => ({ id1, id2, count })),
      pvpTalents: roster.info.pvpTalents.map(String),
    },
  };
  const extended = recordedPassiveRank(actor, "443444")?.count === 1;
  const rank = extended ? 1 : talentOwnershipFromTables(actor, "443444") === "no" ? 0 : null;
  return {
    rosterLine: roster.row,
    spec,
    rank,
    routine: recordedPassiveRank(actor, "443445")?.count === 1,
    canRenew: talentOwnershipFromTables(actor, "443423") !== "no",
    ancientFellowship: recordedPassiveRank(actor, "443423")?.count === 1,
    finalCalling: recordedPassiveRank(actor, "443446")?.count === 1,
  };
}

function possibleRenewal(
  birth: Birth, prior: readonly AncestorSummonDuration[], rank: number | null,
) {
  const baseMs = rank === 1 ? 12000 : 8000;
  return prior.some(older => {
    const age = birth.ms - older.birthMs;
    if (
      older.birthLine >= birth.line || age < baseMs - RENEWAL_COLLISION_MS
    ) return false;
    if (older.death && older.death.line < birth.line && older.nominalUntilMs !== null &&
        older.death.ms < older.nominalUntilMs - RENEWAL_COLLISION_MS) return false;
    const possibleMs = older.nominalMs === null ? [baseMs, baseMs + 4000] : [older.nominalMs];
    return possibleMs.some(ms => Math.abs(age - ms) <= RENEWAL_COLLISION_MS);
  });
}

function sourceOf(
  loadout: NonNullable<ReturnType<typeof openingLoadout>>,
  birth: Birth,
  nearby: readonly Cast[],
): { source: Source; trigger: Cast | null } {
  const [trigger] = nearby;
  if (!trigger || nearby.length !== 1) return { source: "unknown", trigger: null };
  if (
    loadout.spec === CombatUnitSpec.Shaman_Restoration && trigger.spell === UNLEASH_LIFE &&
    trigger.ms <= birth.ms && birth.ms - trigger.ms <= 1
  ) return { source: "unleash-life", trigger };
  if (
    trigger.spell === ANCESTRAL_SWIFTNESS ||
    (loadout.spec === CombatUnitSpec.Shaman_Elemental &&
      (trigger.spell === STORMKEEPER || (trigger.spell === LAVA_BURST && loadout.routine))) ||
    (loadout.spec === CombatUnitSpec.Shaman_Restoration && trigger.spell === RIPTIDE && loadout.routine)
  ) return { source: "ordinary", trigger };
  return { source: "unknown", trigger: null };
}

type OpeningLoadout = ReturnType<typeof openingLoadout>;

function receiptKind(receipt: Receipt, loadout: OpeningLoadout): ReceiptKind {
  if (loadout?.finalCalling &&
    ((loadout.spec === CombatUnitSpec.Shaman_Elemental &&
      receipt.event === "SPELL_DAMAGE" && receipt.spell === FINAL_CALLING_DAMAGE) ||
      (loadout.spec === CombatUnitSpec.Shaman_Restoration &&
      receipt.event === "SPELL_AURA_APPLIED" && receipt.spell === HYDROBUBBLE))
  ) return "final-calling";
  if (
    (receipt.event === "SPELL_DAMAGE" && copiedDamageIds.has(receipt.spell)) ||
    (receipt.event === "SPELL_HEAL" && copiedHealIds.has(receipt.spell))
  ) return "copied";
  return "other";
}

function hasRestatement(rows: readonly Row[], ms: number) {
  return rows.filter(row => Math.abs(row.ms - ms) <= RESYNC_BATCH_SPAN_MS).length >= RESYNC_BATCH_MIN_APPLIED;
}

function lastReceipts(
  birth: Birth, loadout: OpeningLoadout, rows: readonly Receipt[], death: Row | null,
  applied: ReadonlyMap<string, readonly Row[]>, observedThrough: number,
) {
  let direct: Receipt | null = null;
  let directKind: ReceiptKind | null = null;
  const byKind: Partial<Record<ReceiptKind, Receipt>> = {};
  for (const row of rows) {
    if (row.line <= birth.line || row.ms < birth.ms ||
      (death && (row.line >= death.line || row.ms > death.ms))) continue;
    const kind = receiptKind(row, loadout);
    const previous = byKind[kind];
    if (row.event === "SPELL_AURA_APPLIED" && (
      kind !== "final-calling" || observedThrough <= row.ms + RESYNC_BATCH_SPAN_MS ||
      hasRestatement(applied.get(row.target) ?? [], row.ms)
    )) continue;
    if (!previous || row.ms >= previous.ms) byKind[kind] = row;
    if (row.event !== "SPELL_AURA_APPLIED" && (!direct || row.ms >= direct.ms)) {
      direct = row;
      directKind = kind;
    }
  }
  return {
    lastDirectEffect: direct ? { line: direct.line, ms: direct.ms, spell: direct.spell } : null,
    lastDirectEffectKind: directKind,
    lastCopiedEffect: byKind.copied ?? null,
    lastFinalCallingEffect: byKind["final-calling"] ?? null,
    lastOtherDirectEffect: byKind.other ?? null,
  };
}

function hydrobubbleRenewalCandidate(birth: Birth, prior: readonly AncestorSummonDuration[]) {
  // Only the Restoration aura application is a usable nearby witness.
  // Elemental Blast is a missile. A same-batch impact can belong to an
  // earlier departure. Even a unique bubble and birth only show co-occurrence.
  const matches = prior.flatMap(older => {
    const receipt = older.lastFinalCallingEffect;
    return receipt?.spell === HYDROBUBBLE && older.birthMs < birth.ms &&
      Math.abs(receipt.ms - birth.ms) <= HYDROBUBBLE_RENEWAL_PAIR_MS
      ? [{ priorGuid: older.guid, finalCalling: receipt }] : [];
  });
  return matches.length === 1 ? matches[0] : null;
}

/** Per-GUID audit of 12.1.7 births, observed death and direct effect receipts.
 * 447244 belongs to the owner, so its stack rows never close a pet lifetime.
 * The nominal field is a model deadline. Direct effects are logged receipts,
 * including terminal spells and travel time, and do not measure the despawn
 * instant. With a proved death the receipt search stops at that row.
 * throughLine, when present, is an inclusive 1-based raw row cutoff. */
export function ancestorSummonDurations(
  combat: AtomicArenaCombat, throughMs = combat.endTime, throughLine?: number, timezone?: string,
): AncestorSummonDuration[] {
  const rawLines = combat.rawLines ?? [];
  if (!rawLines.some(line => line.includes("-" + NPC + "-"))) return [];
  const births = new Map<string, Birth>();
  const casts = new Map<string, Cast[]>();
  const deathRows = new Map<string, Row[]>();
  const effects = new Map<string, Receipt[]>();
  const applied = new Map<string, Row[]>();
  const cutoffMs = Math.min(throughMs, combat.endTime);
  let observedThrough = combat.startTime;
  let visibleLines = 0;
  for (const [index, raw] of rawLines.entries()) {
    const line = index + 1;
    if (throughLine !== undefined && line > throughLine) break;
    const separator = raw.indexOf("  ");
    if (separator < 0) continue;
    const ms = parseRawTimestamp(raw.slice(0, separator), { timezone });
    if (ms === null || ms < combat.startTime) continue;
    if (ms > cutoffMs) break;
    const event = raw.slice(separator + 2, raw.indexOf(",", separator + 2));
    observedThrough = Math.max(observedThrough, ms);
    if (event === "ARENA_MATCH_END") break;
    visibleLines = line;
    const npcRow = raw.includes("-" + NPC + "-");
    if (
      !npcRow && event !== "SPELL_CAST_SUCCESS" && event !== "SPELL_AURA_APPLIED"
    ) continue;
    const parsed = parseLine(raw, { timezone });
    if (!parsed) continue;
    const src = parsed.params[0] ?? "";
    const dest = parsed.params[4] ?? "";
    const id = parsed.spell?.spellId;
    if (event === "SPELL_SUMMON" && id === SUMMON && src.startsWith("Player-") && getNpcIdFromGuid(dest) === NPC) {
      const found = births.get(dest);
      if (!found) births.set(dest, { line, ms, owner: src, guid: dest, conflictingOwner: false });
      else if (found.owner !== src) found.conflictingOwner = true;
    } else if (event === "SPELL_CAST_SUCCESS" && id !== undefined && src.startsWith("Player-")) {
      append(casts, src, { line, ms, spell: id });
    } else if (
      (event === "UNIT_DIED" && parsed.unitDied?.unconscious === false) ||
      (event === "UNIT_DESTROYED" && npcRow) ||
      ((parsed.damage?.overkill ?? 0) > 0 && getNpcIdFromGuid(dest) === NPC)
    ) {
      append(deathRows, dest, { line, ms });
    } else if (event === "SPELL_AURA_APPLIED") {
      if (dest) append(applied, dest, { line, ms });
      if (dest && id === HYDROBUBBLE && getNpcIdFromGuid(src) === NPC) {
        append(effects, src, { line, ms, spell: id, event, target: dest });
      }
    } else if (
      (event === "SPELL_DAMAGE" || event === "SPELL_HEAL") && id !== undefined &&
      getNpcIdFromGuid(src) === NPC
    ) {
      append(effects, src, { line, ms, spell: id, event });
    }
  }
  if (!births.size) return [];
  const prefix = { ...combat, rawLines: rawLines.slice(0, visibleLines) };
  const result: AncestorSummonDuration[] = [];
  const priorByOwner = new Map<string, AncestorSummonDuration[]>();
  const birthsByOwner = new Map<string, Birth[]>();
  for (const birth of births.values()) append(birthsByOwner, birth.owner, birth);
  for (const birth of births.values()) {
    const { guid, owner, ms, line } = birth;
    const death = deathRows.get(guid)?.find(row => row.line > line && row.ms >= ms) ?? null;
    const loadout = openingLoadout(prefix, birth);
    const receipts = lastReceipts(
      birth, birth.conflictingOwner ? undefined : loadout, effects.get(guid) ?? [], death,
      applied, observedThrough,
    );
    const sameBatch = birthsByOwner.get(owner)?.some(other =>
      other.guid !== guid && Math.abs(other.ms - ms) <= 2 * SOURCE_WINDOW_MS);
    const restatement = [owner, guid].some(target => hasRestatement(applied.get(target) ?? [], ms));
    const prior = priorByOwner.get(owner) ?? [];
    let attribution: ReturnType<typeof sourceOf> = { source: "unknown", trigger: null };
    const unambiguousBirth = !birth.conflictingOwner && !sameBatch && !restatement &&
      observedThrough > ms + RESYNC_BATCH_SPAN_MS;
    const nearby = (casts.get(owner) ?? []).filter(cast => Math.abs(cast.ms - ms) <= SOURCE_WINDOW_MS);
    if (loadout && unambiguousBirth && !(loadout.canRenew && possibleRenewal(birth, prior, loadout.rank))) {
      attribution = sourceOf(loadout, birth, nearby.filter(cast => triggerIds.has(cast.spell)));
    }
    const renewal = unambiguousBirth && loadout?.ancientFellowship && nearby.length === 0
      ? hydrobubbleRenewalCandidate(birth, prior) : null;
    const { source, trigger } = attribution;
    // Elemental's +4 exists in DB2. The archive audit did not independently
    // validate that PvP branch, so keep the observed source with no deadline.
    const rank = loadout?.rank;
    const nominalMs = source === "unknown" || rank == null ||
      (rank === 1 && loadout?.spec === CombatUnitSpec.Shaman_Elemental)
      ? null : (source === "unleash-life" ? 12000 : 8000) + rank * 4000;
    const reading = {
      guid, owner, birthLine: line, birthMs: ms, rosterLine: loadout?.rosterLine ?? null,
      source, trigger, nominalMs, nominalUntilMs: nominalMs === null ? null : ms + nominalMs,
      death, ...receipts, possibleRenewal: renewal,
    };
    append(priorByOwner, owner, reading);
    result.push(reading);
  }
  return result;
}
