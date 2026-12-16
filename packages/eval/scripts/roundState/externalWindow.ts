import { externalUnusedInputOf } from "@gladlog/analysis/src/analysis/candidateFindings";
import { EXTERNAL_FREE_WINDOW_S } from "@gladlog/analysis/src/analysis/candidates/death";
import { saveReachEvidence } from "@gladlog/analysis/src/analysis/candidates/saveReachEvidence";
import type {
  ActionPoint,
  CandidateEvent,
} from "@gladlog/analysis/src/analysis/types";
import {
  cdReadyInTimeAt,
  extractMajorCooldowns,
} from "@gladlog/analysis/src/utils/cooldowns";
import type { RawStreams } from "@gladlog/analysis/src/utils/rawStreams";
import { affordableAt } from "@gladlog/analysis/src/utils/resourceAt";
import type { AtomicArenaCombat, ICombatUnit } from "@gladlog/parser-compat";

import { historyClock } from "./actionCooldown";
import { buildActionGcd } from "./actionGcd";

export function externalWindows(
  combat: AtomicArenaCombat,
  owner: ICombatUnit,
  events: readonly CandidateEvent[],
  raw: RawStreams | undefined,
  lines: readonly string[],
) {
  const saves = events.filter((e) => e.type === "external-unused");
  if (!saves.length) return [];
  const start = combat.startTime;
  const units = Object.values(combat.units);
  const enemies = units.filter((u) => u.info && u.reaction !== owner.reaction);
  const ownerCds = extractMajorCooldowns(owner, combat);
  const clock = historyClock(start, lines);
  const gcd = buildActionGcd(owner, start, combat.endTime, raw?.castFailed);
  return saves.map((e) => {
    const victim = units.find(
      (u) =>
        u.info &&
        u.reaction === owner.reaction &&
        u.id !== owner.id &&
        e.id === `external-unused:${owner.id}:${u.id}:${Math.round(e.t)}`,
    );
    const cd = ownerCds.find(
      (c) => c.spellId === e.spellId && c.spellName === e.facts.external,
    );
    if (!victim || !cd) throw new Error("Missing external identity: " + e.id);
    const spell = cd.spellId;
    const input = externalUnusedInputOf({
      combat,
      units,
      start,
      enemies,
      owner,
      victim,
      deathT: e.t,
      ownerCds,
      // Only the generic ownerCC fallback uses this callback. Fail closed if it is needed.
      ownerCcInstances: () => {
        throw new Error("Missing control evidence");
      },
      rawStreams: raw,
    });
    const blocked = input.ownerBlockedFor!(spell);
    const mana = raw?.available
      ? { rawStreams: raw, matchStartMs: start }
      : undefined;
    const points: ActionPoint[] = [];
    saveReachEvidence(
      owner,
      victim,
      spell,
      combat,
      Math.max(0, e.t - EXTERNAL_FREE_WINDOW_S),
      e.t,
      (ms, range, sight) => {
        const offset = ms - start;
        if (offset >= Math.round(e.t * 1000)) return;
        const global = gcd(spell, ms, clock(ms));
        const balance = affordableAt(owner, spell, ms, mana, combat);
        points.push({
          ms: offset,
          checks: {
            control: !blocked.some(
              (b) =>
                Math.round(b.atSeconds * 1000) <= offset &&
                offset < Math.round((b.atSeconds + b.durationSeconds) * 1000),
            ),
            cooldown: cdReadyInTimeAt(cd, offset / 1000),
            gcd:
              global.state === "unknown" ? null : global.state === "supported",
            mana: balance?.affordable ?? null,
            range,
            sight,
          },
        });
      },
    );
    return { id: e.id, spell: e.facts.external, deathS: e.t, points };
  });
}
