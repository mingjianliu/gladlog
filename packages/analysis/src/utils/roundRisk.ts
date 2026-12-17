import model from "../data/roundRisk.generated.json";
import { INTERP_MAX_GAP_MS } from "./positionSampling";
import type { UnitSnapshot } from "./roundState";

type Participant = { side: number; healer: boolean };
type HealthSnapshot = Pick<UnitSnapshot, "dead" | "hp"> & { sampleMs: number | null };
type RiskFeatures = Pick<UnitSnapshot,
  "dead" | "hp" | "maxHp" | "damage" | "heal" | "absorb" |
  "controls" | "locks" | "effects" | "pos"
>;
type RiskHealth = {
  state: "fresh" | "carried" | "stale" | "missing";
  ageMs: number | null;
  hp: number | null;
  baseline: number | null;
};

export const ROUND_RISK_HORIZON_SECONDS = 5;
export const ROUND_RISK_LOCATE_SECONDS = 2;
const FRESH_HP_MS = 500;

function hasUsableHp(hp: number | null): hp is number {
  return hp !== null && Number.isFinite(hp) && hp > 0 && hp <= 100;
}

/** Evaluate the last past-only health reading on the existing 1.5s cutoff.
 * The baseline ranks by lowest health with no model features or fitted weights.
 * Keep age for stale and invalid readings so their absence is diagnosable. */
export function roundRiskHealth(
  units: readonly HealthSnapshot[],
  atMs: number,
): RiskHealth[] {
  const finished = units.some((unit) => unit.dead);
  return units.map(({ sampleMs, hp }) => {
    const age = sampleMs === null ? NaN : atMs - sampleMs;
    if (!Number.isFinite(age) || age < 0)
      return { state: "missing", ageMs: null, hp: null, baseline: null };
    if (age > INTERP_MAX_GAP_MS)
      return { state: "stale", ageMs: age, hp: null, baseline: null };
    if (!hasUsableHp(hp) && hp !== 0)
      return { state: "missing", ageMs: age, hp: null, baseline: null };
    return {
      state: age <= FRESH_HP_MS ? "fresh" : "carried",
      ageMs: age,
      hp,
      baseline: !finished && hasUsableHp(hp) ? (100 - hp) / 100 : null,
    };
  });
}

/** HGB binary decision function. A leaf contains only its log-odds increment.
 * Optional features have their own trained missing branch, including missing
 * healer observations. Never substitute a zero distance or full health. */
function predict(features: number[]) {
  let logit = model.bias;
  for (const tree of model.trees) {
    let node = tree[0];
    while (node.length > 1) {
      const [i, threshold, left, right, missingLeft] = node;
      const value = features[i];
      node =
        tree[
          (Number.isFinite(value) ? value <= threshold : missingLeft === 1)
            ? left
            : right
        ];
    }
    logit += node[0];
  }
  return 1 / (1 + Math.exp(-logit));
}

/** Relative score for being first to die within 5s. Pass past-only frames.
 * Once any participant has died the target is undefined for the entire lobby.
 * The model and the feature order are exported by roundState/export_risk.py. */
export function scoreRoundRisk(
  players: readonly Participant[],
  units: readonly RiskFeatures[],
  elapsed: number,
) {
  if (
    players.length !== units.length ||
    !Number.isFinite(elapsed) ||
    elapsed < 0
  )
    throw new RangeError("invalid risk frame");
  if (units.some((u) => u.dead)) return units.map(() => null);
  return units.map((u, i) => {
    if (!hasUsableHp(u.hp)) return null;
    const healers = players.flatMap((p, j) =>
      j !== i && p.side === players[i].side && p.healer ? [units[j]] : [],
    );
    const h = healers.length === 1 ? healers[0] : undefined;
    const cap = u.maxHp || NaN;
    return predict([
      u.hp,
      u.damage / cap,
      u.heal / cap,
      u.absorb / cap,
      u.controls.length,
      u.locks.length,
      u.effects.filter((e) => e.kind === "mitigation" || e.kind === "immunity")
        .length,
      u.effects.filter((e) => e.kind === "shield").length,
      h?.controls.length ?? NaN,
      h?.pos && u.pos
        ? Math.hypot(h.pos[0] - u.pos[0], h.pos[1] - u.pos[1])
        : NaN,
      elapsed,
    ]);
  });
}
