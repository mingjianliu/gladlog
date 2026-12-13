import {
  type AtomicArenaCombat,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";

import { DR_CATEGORIES_GENERATED } from "../data/drCategoriesGenerated";
import peerMedallion from "../data/peerMedallionAggregate.json";
import { controlApplications } from "./controlLifecycle";
import { isHealerSpec } from "./cooldowns";
import { MEDALLION_SPELL_ID } from "./pvpTrinketUses";
import { makeReplayControl } from "./replayControl";
import { makeReplayCooldown } from "./replayCooldown";
import { roundEndMs, SOLO_SHUFFLE_BRACKET } from "./roundEnd";
import { vitalTimeline } from "./roundState";

const FRAME_MS = 500;
const WINDOW_MS = 3_000;
const HP_FRESH_MS = 2_000;
const CONTROL_IDS = new Set(
  ["stun", "incapacitate", "disorient"].flatMap(
    (name) => DR_CATEGORIES_GENERATED[name] ?? [],
  ),
);

export interface PeerMedallionWindow {
  atSeconds: number;
  role: "healer" | "other";
  ownHp: number;
  partyMinHp: number;
  control: { spellId: string; spellName: string; lineIndex?: number };
  observedPress: { atSeconds: number; lineIndex?: number } | null;
  reference: {
    minimumPersonalRating: number;
    ratePct: number;
    sampleBand: string;
    partyHealth: string;
  } | null;
}

/** Query an anonymous behavior reference for the recorded player's first
 * Medallion. The input is the current round, with no history-file dependency.
 * Display the outcome as an observed decision, separate from the eligible
 * snapshot and the reference rate. */
export function peerMedallionWindows(
  combat: AtomicArenaCombat,
  friends: ICombatUnit[],
  enemies: ICombatUnit[],
  owner: ICombatUnit,
): PeerMedallionWindow[] {
  if (
    combat.startInfo.bracket !== SOLO_SHUFFLE_BRACKET ||
    friends.length !== 3 ||
    enemies.length !== 3 ||
    !friends.some((unit) => unit.id === owner.id)
  )
    return [];

  const opponentIds = new Set(enemies.map((unit) => unit.id));
  const openings = controlApplications(owner, false)
    .map((item) => item.opening)
    .filter(
      (row) => CONTROL_IDS.has(row.spellId) && opponentIds.has(row.source),
    );
  if (openings.length === 0) return [];

  const start = combat.startTime;
  const end =
    start + Math.floor((roundEndMs(combat) - start) / FRAME_MS) * FRAME_MS;
  const firstPress = owner.spellCastEvents
    .filter(
      (row) =>
        row.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        row.srcUnitId === owner.id &&
        row.spellId === MEDALLION_SPELL_ID &&
        row.logLine.timestamp >= start &&
        row.logLine.timestamp <= end,
    )
    .sort((a, b) => a.logLine.timestamp - b.logLine.timestamp)[0];
  const pressMs = firstPress?.logLine.timestamp ?? Infinity;
  const readHealth = friends.map(vitalTimeline);
  const ownerIndex = friends.findIndex((unit) => unit.id === owner.id);
  const readControl = makeReplayControl(combat, owner, enemies);
  const readCooldown = makeReplayCooldown(combat, owner);
  const role = isHealerSpec(owner.spec) ? "healer" : "other";
  const windows: PeerMedallionWindow[] = [];
  let lastObservedWindowMs = -Infinity;
  for (const frame of new Set(
    openings.map(
      (row) => start + Math.ceil((row.ms - start) / FRAME_MS) * FRAME_MS,
    ),
  )) {
    if (
      frame < start + 5_000 ||
      frame + WINDOW_MS > end ||
      frame - lastObservedWindowMs < WINDOW_MS ||
      frame >= pressMs
    )
      continue;
    const trinket = readCooldown(frame, "live").find(
      (cooldown) => cooldown.id === MEDALLION_SPELL_ID,
    );
    if (
      trinket?.basis !== "equipped; use state unobserved" ||
      trinket.pressMs !== null
    )
      continue;

    const health = readHealth.map((read) => read(frame));
    const hp = health.map((sample) =>
      !sample.dead &&
      sample.sampleMs !== null &&
      sample.sampleMs <= frame &&
      frame - sample.sampleMs <= HP_FRESH_MS
        ? sample.hp
        : null,
    );
    if (!hp.every((value): value is number => value !== null)) continue;
    const control = readControl(frame, "live")
      .controls.filter(
        (row) =>
          row.from > frame - FRAME_MS &&
          row.from <= frame &&
          opponentIds.has(row.source) &&
          CONTROL_IDS.has(row.id),
      )
      .sort(
        (a, b) =>
          a.from - b.from ||
          a.id.localeCompare(b.id) ||
          a.source.localeCompare(b.source),
      )[0];
    if (!control) continue;

    lastObservedWindowMs = frame;
    const partyMinHp = Math.min(...hp);
    const hpBand = partyMinHp <= 60 ? "atMost60" : "over60";
    const reference = peerMedallion.cells.find(
      (cell) =>
        cell.role === role &&
        (cell.partyHealth === hpBand || cell.partyHealth === "all"),
    );
    const opening = openings.find(
      (row) =>
        row.spellId === control.id &&
        row.ms === control.from &&
        row.source === control.source,
    );
    windows.push({
      atSeconds: (frame - start) / 1000,
      role,
      ownHp: hp[ownerIndex],
      partyMinHp,
      control: {
        spellId: control.id,
        spellName:
          owner.auraEvents.find(
            (aura) =>
              aura.spellId === control.id &&
              aura.logLine.timestamp === control.from &&
              aura.srcUnitId === control.source,
          )?.spellName ?? control.name,
        lineIndex: opening?.lineIndex,
      },
      observedPress:
        firstPress && pressMs <= frame + WINDOW_MS
          ? {
              atSeconds: (pressMs - start) / 1000,
              lineIndex: firstPress.logLine.lineIndex,
            }
          : null,
      reference: reference
        ? {
            minimumPersonalRating: peerMedallion.minimumPersonalRating,
            ratePct: reference.ratePct,
            sampleBand: reference.sampleBand,
            partyHealth: reference.partyHealth,
          }
        : null,
    });
  }
  return windows;
}
