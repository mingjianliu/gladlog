import type { RecoveryRule } from "./replayRechargeRules";
import { EVENT_COOLDOWN_REDUCTIONS } from "./talentScriptedCooldowns";

const grandCrusader = EVENT_COOLDOWN_REDUCTIONS["85043"]!;

export const observedProcRecoveryRules: readonly RecoveryRule[] = [
  // Tactician is the witnessed random proc, not the Rage spender.
  // Its one-charge return leaves an unfinished second charge in flight.
  {
    spec: "71",
    source: "184783",
    targets: ["7384"],
    triggers: ["199854"],
    via: "aura",
    kind: "refund",
    rawPrefix: true,
  },
  // Fury's Execute clock recovers on a new Sudden Death proc. Both
  // sources emit the same self aura; counting the triggering attack
  // as well would give the same proc two credits.
  {
    spec: "72",
    source: "29725",
    targets: ["280735"],
    triggers: ["52437"],
    via: "aura",
    kind: "refund",
    strictAuraPrefix: true,
  },
  // Reuse the legacy ledger's witnessed shield reset.
  {
    spec: "66",
    source: "85043",
    targets: grandCrusader.targets,
    triggers: grandCrusader.triggerSelfAuraAppliedNoCastIds!,
    via: "aura",
    kind: "reset",
    rawPrefix: true,
  },
];
