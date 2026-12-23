import { CombatUnitPowerType } from "@gladlog/parser-compat";

import type { RecoveryRule } from "./replayRechargeRules";
import { EVENT_COOLDOWN_REDUCTIONS } from "./talentScriptedCooldowns";

const grandCrusader = EVENT_COOLDOWN_REDUCTIONS["85043"]!;

export const observedProcRecoveryRules: readonly RecoveryRule[] = [
  // Hack and Slash (71319 effect 1016065). One paid Rampage and
  // its new self buff witness one refund, even across the two aliases.
  {
    spec: "72", source: "383877", targets: ["85288", "335097"], triggers: ["383873"],
    via: "aura", kind: "refund", rawPrefix: true,
    receipt: { cast: "184367", maxMs: 100, internalMs: 500, price: { type: CombatUnitPowerType.Rage, cost: 800 } },
  },
  // Surging Shots and Focus Fire share a proc. Without both talents
  // the Aimed Shot success does not establish a Rapid Fire refund.
  {
    spec: "254", source: "391559", targets: ["257044"], triggers: ["1277549"],
    via: "aura", kind: "refund", rawPrefix: true,
    receipt: { cast: "19434", maxMs: 0, talent: "1277546" },
  },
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
    rawPrefix: true,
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
