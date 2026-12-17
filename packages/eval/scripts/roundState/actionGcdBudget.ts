import type { AlternativeConstraint } from "./alternatives";

export type CatalogueGap = {
  atMs: number;
  startMs: number;
  nativeMs: number;
  spellId: string;
  line: number;
  kind: "instant" | "cast-start";
};

export function advanceMs(gap: CatalogueGap) {
  return gap.startMs + gap.nativeMs - gap.atMs;
}

export function intervalBucket(gap?: CatalogueGap) {
  if (!gap) return "unpriced";
  const remaining = advanceMs(gap);
  if (remaining <= 0) return "lag-only";
  if (remaining <= 100) return "1-100";
  if (remaining <= 250) return "101-250";
  if (remaining <= 500) return "251-500";
  return "over-500";
}

// Compare only instants that pass every other required input. A margin
// is a sensitivity of the nominal model, never a queue or readiness fact.
export function gcdBudget(
  slots: readonly { atMs: number; constraints: readonly AlternativeConstraint[] }[],
  read: (ms: number) => CatalogueGap | undefined,
) {
  let best: CatalogueGap | undefined;
  let eligible = 0, unpriced = 0;
  for (const slot of slots) {
    if (slot.constraints.some((c) => c.state === "restricted")) continue;
    const missing = slot.constraints.filter((c) => c.required !== false && c.state === "unknown");
    if (missing.length !== 1 || missing[0]!.key !== "gcd") continue;
    eligible++;
    // This instant still counts as a GCD gap, but its ordering is
    // unresolved. A strict prefix could only price an earlier button.
    const gap = missing[0]!.code === "gcd-control-release" ? undefined : read(slot.atMs);
    if (!gap) unpriced++;
    else if (!best || advanceMs(gap) < advanceMs(best)) best = gap;
  }
  if (!eligible) return;
  return { eligible, unpriced, best: best ?? null, bucket: intervalBucket(best) };
}
