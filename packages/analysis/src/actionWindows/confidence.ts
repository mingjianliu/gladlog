/** Evidence for a specific claim, never a probability of player error.
 * A witnessed button can bound readiness without observing the reset. */
export const levels = [
  "observed",
  "derived",
  "bounded",
  "hypothesis",
  "unknown",
] as const;
export type EvidenceLevel = (typeof levels)[number];
export interface Evidence {
  level: EvidenceLevel;
  source: string;
  reason: string;
  refs: string[];
}
export function evidence(
  level: EvidenceLevel,
  source: string,
  reason: string,
  refs: readonly string[],
): Evidence {
  if (
    !levels.includes(level) ||
    !source.trim() ||
    !reason.trim() ||
    refs.some((r) => !r.trim()) ||
    (level !== "unknown" && !refs.length)
  )
    throw new Error(
      "Evidence must identify the claim, reason and supporting records",
    );
  return { level, source, reason, refs: [...new Set(refs)] };
}

/** Every dependency is required. Alternative explanations must stay separate. */
export function combineEvidence(
  source: string,
  reason: string,
  inputs: readonly Evidence[],
  ceiling: Exclude<EvidenceLevel, "observed"> = "derived",
): Evidence {
  if (!inputs.length)
    return evidence("unknown", source, "No contributing evidence", []);
  const weakest = Math.max(
    levels.indexOf(ceiling),
    ...inputs.map((x) => levels.indexOf(x.level)),
  );
  return evidence(
    levels[weakest],
    source,
    reason,
    inputs.flatMap((x) => x.refs),
  );
}
export type Claim<T> =
  | { evidence: Evidence; value: T; lower?: never; upper?: never }
  | { evidence: Evidence; value?: never; lower?: number; upper?: number };

export function bound(
  source: string,
  reason: string,
  refs: readonly string[],
  bounds: { lower?: number; upper?: number },
): Claim<number> {
  const { lower, upper } = bounds;
  const limits = [lower, upper].filter((v): v is number => v !== undefined);
  if (!limits.length || !limits.every(Number.isFinite))
    throw Error("A bound needs a finite endpoint");
  if (lower !== undefined && upper !== undefined && lower > upper)
    return {
      evidence: evidence(
        "unknown",
        source,
        "Conflicting bounds: " + reason,
        refs,
      ),
    };
  return { evidence: evidence("bounded", source, reason, refs), ...bounds };
}

/** Review-only evidence must not leak into the earlier live query. */
export function observedAt<T>(
  source: string,
  clockMs: number,
  rows: readonly { atMs: number; value: T; ref: string }[],
  mode: "live" | "review",
): Claim<T> {
  if (!Number.isFinite(clockMs) || rows.some((r) => !Number.isFinite(r.atMs)))
    throw Error("Invalid evidence clock");
  const visible = rows.filter((r) => mode === "review" || r.atMs <= clockMs);
  if (!visible.length)
    return {
      evidence: evidence(
        "unknown",
        source,
        "No observation available at query time",
        [],
      ),
    };
  const refs = visible.map((r) => r.ref);
  if (visible.some((r) => !Object.is(r.value, visible[0].value)))
    return {
      evidence: evidence(
        "unknown",
        source,
        "Conflicting observations for the same fact",
        refs,
      ),
    };
  return {
    evidence: evidence("observed", source, "Direct observation", refs),
    value: visible[0].value,
  };
}
