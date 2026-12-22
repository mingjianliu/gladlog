// A DB2 edge describes a potential button, not a spend or the current form.
import { OVERRIDE_VARIANTS_GENERATED } from "@gladlog/analysis/src/data/overrideVariantsGenerated";
import { SECOND_STAGE_PRESSES } from "@gladlog/analysis/src/data/secondStagePresses";
import { LOCK_LATE_OVERRIDE_BUFFS } from "@gladlog/analysis/src/utils/lockLateOverride";
import type { LogInstant } from "@gladlog/analysis/src/utils/logEra";
import { variantSharesCooldownAt } from "@gladlog/analysis/src/utils/overrideVariantEra";

import catalog from "./actionOverrides.json";

type Pair = { category?: string; charge?: string; talentPair?: boolean };
const pairs: Readonly<Record<string, Pair>> = catalog.pairs;
const bases = new Map<string, Set<string>>();
for (const [, base, variant] of catalog.edges) {
  if (!base || !variant || base === variant) continue;
  const ids = bases.get(variant) ?? new Set<string>();
  ids.add(base);
  bases.set(variant, ids);
}

// Always join by all three IDs. A stage ID can also appear on another
// carrier, and a variant can draw on different buttons by specialization.
export function overrideCatalog(epoch: LogInstant) {
  return catalog.edges.map(([carrier, base, variant]) => {
    if (!carrier || !variant) throw new Error("Invalid override edge");
    const pair = pairs[base + "/" + variant];
    const stage = SECOND_STAGE_PRESSES.get(variant);
    const kind = !base ? "unknown-base" : base === variant ? "same-id" :
      stage?.firstStageId === base && stage.readyAuraId === carrier ? "second-stage" :
      carrier === base ? "self-carrier" : "candidate";
    const alias = kind === "candidate" && OVERRIDE_VARIANTS_GENERATED[variant] === base;
    return {
      carrier, base, variant, kind,
      multipleBases: (bases.get(variant)?.size ?? 0) > 1,
      category: pair?.category ?? null,
      charge: pair?.charge ?? null,
      talentPair: !!pair?.talentPair,
      lateLockCarrier: !!LOCK_LATE_OVERRIDE_BUFFS[variant]?.includes(carrier),
      // Player ruling, conditional on a live and unused grant. It does not
      // establish that the actor has that grant, or can cast the variant.
      forcedForSpec: base === "17" && variant === "1253593" && carrier === "1253591"
        ? "256" : null,
      timerAlias: alias && variantSharesCooldownAt(variant, epoch),
    };
  });
}

export function overrideIndex(epoch: LogInstant) {
  const index = new Map<string, ReturnType<typeof overrideCatalog>>();
  const ambiguous = new Map<string, ReturnType<typeof overrideCatalog>>();
  for (const edge of overrideCatalog(epoch)) {
    if (edge.kind === "same-id") continue;
    const list = index.get(edge.carrier) ?? [];
    list.push(edge);
    index.set(edge.carrier, list);
    if (edge.multipleBases) {
      const candidates = ambiguous.get(edge.variant) ?? [];
      candidates.push(edge);
      ambiguous.set(edge.variant, candidates);
    }
  }
  return { byCarrier: index, ambiguous };
}
