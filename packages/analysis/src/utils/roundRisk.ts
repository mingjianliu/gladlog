import model from "../data/roundRisk.generated.json";
import type { UnitSnapshot } from "./roundState";

type Participant = { side: number; healer: boolean };

/** HGB binary decision function. A leaf contains only its log-odds increment.
 * Missing values have their own trained branch, including completely missing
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
  units: readonly UnitSnapshot[],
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
    if (u.hp === 0) return null;
    const healers = players.flatMap((p, j) =>
      j !== i && p.side === players[i].side && p.healer ? [units[j]] : [],
    );
    const h = healers.length === 1 ? healers[0] : undefined;
    const cap = u.maxHp || NaN;
    return predict([
      u.hp ?? NaN,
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
