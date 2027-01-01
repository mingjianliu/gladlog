import { CombatUnitPowerType } from "@gladlog/parser-compat";

import rating from "./hasteRatingGenerated.json";
import { reviewedBuild } from "./mechanismBuilds";
import { observedProcRecoveryRules } from "./observedProcRechargeRules";
import sources from "./rechargeSources.json";
import { improvedGarroteDuration } from "./spellEffectData";
import {
  EVENT_COOLDOWN_REDUCTIONS,
  FELBLADE_RETREAT_SPENDS,
  TIME_SPIRAL_FREE_PRESSES,
} from "./talentScriptedCooldowns";

export const replayBuildMatches = reviewedBuild("replayRecharge", sources.build) && sources.build === rating.meta.build;

// 71319: 411+500 on categories 1181, 1602, 2458 and 1518.
// Epiphany bypasses the current cooldown for one cast, with no reset or
// resource refund. The Mistweaver set instead raises the pool's capacity.
export const grants: Record<
  string,
  {
    spec: string;
    buttons: readonly string[];
    anyTalent?: readonly string[];
    set?: string;
    grantAtStart?: true;
    extraCapacity?: 1;
  }
> = {
  "414556": { spec: "257", buttons: ["33076"], anyTalent: ["414553"] },
  "375981": { spec: "258", buttons: ["8092"], anyTalent: ["375888", "450138"], grantAtStart: true },
  "1262830": { spec: "263", buttons: ["187874"], anyTalent: ["1262713"] },
  "1296687": {
    spec: "270", buttons: TIME_SPIRAL_FREE_PRESSES["1296687"]!.spellIds, set: "2061", extraCapacity: 1,
  },
};

// Source, spec, equipment, target family, evidence and PvP-scaled seconds.
// SpellEffect 1335958, 1319298 and 1332922, each with PvP multiplier 0.5.
export const setRules = [
  {
    source: "1296577",
    spec: "256",
    set: "2063",
    pieces: 2,
    targets: ["8092"],
    trigger: "47540",
    hit: false,
    seconds: 1,
  },
  {
    source: "1296628",
    spec: "263",
    set: "2065",
    pieces: 4,
    targets: ["187874"],
    trigger: "333974",
    receipt: { aura: "1299991", hit: "333977" },
    hit: false,
    seconds: 1,
  },
  {
    source: "1296634",
    spec: "254",
    set: "2059",
    pieces: 4,
    targets: ["19434", "257044"],
    trigger: "212680",
    hit: true,
    seconds: 0.25,
  },
];

// Only the witnessed, unconditional part of each scripted rule is priced.
// In particular, do not infer a random proc from its triggering cast.
export type RecoveryRule = {
  spec: string;
  source: string;
  targets: readonly string[];
  triggers: readonly string[];
  via: "cast" | "aura" | "aura-spend" | "stack" | "damage" | "direct-hit" | "splinter-hit" | "channel-hit" | "paired-proc";
  proc?: { talent: string; companion: string; maxMs: number; followingMs?: number };
  channel?: { id: string; maxMs: number };
  receipt?: {
    cast: string;
    maxMs: number;
    talent?: string;
    internalMs?: number;
    price?: { type: CombatUnitPowerType; cost: number };
  };
  ground?: { cast: string; maxTargets: number };
  spend?: {
    aura: string;
    withinMs: number;
    stacked?: true;
    price: { type: CombatUnitPowerType; cost: number };
  };
  kind: "refund" | "reset" | "talent" | "base-cast";
  seconds?: number;
  rankFactors?: readonly number[];
  refundCount?: number;
  rawPrefix?: true;
};
function script(spec: string, source: string, via: "cast" | "aura" | "splinter-hit"): RecoveryRule {
  const r = EVENT_COOLDOWN_REDUCTIONS[source]!;
  const seconds = r.seconds;
  if (typeof seconds !== "number") throw new Error("Expected fixed recovery amount");
  return {
    source,
    spec,
    via,
    targets: r.targets,
    triggers: via === "cast" ? r.triggerCastIds
      : via === "aura" ? r.triggerSelfAuraAppliedNoCastIds! : r.triggerHitIds!,
    kind: seconds === Infinity ? (r.oneCharge ? "refund" : "reset") : "talent",
    ...(Number.isFinite(seconds) && { seconds }),
  };
}
const valiance = EVENT_COOLDOWN_REDUCTIONS["432919"]!;
const valianceSpends = valiance.triggerAuraConsumed!;
export const recoveryRules: readonly RecoveryRule[] = [
  ...observedProcRecoveryRules,
  script("270", "173841", "cast"),
  script("270", "1277302", "cast"),
  // Price only Sharp Reflexes' base reduction, without assuming Zenith uptime.
  script("269", "261917", "cast"),
  script("269", "1249625", "cast"),
  script("269", "1250566", "aura"),
  script("70", "402912", "aura"),
  script("577", "388112", "cast"),
  // 1253342 casts 303753. Effect 779584 gives one recharge in category 1614.
  {
    spec: "251", source: "1249658", targets: ["47568"], triggers: ["1249658"],
    via: "cast", kind: "refund", rawPrefix: true,
  },
  // Frostbound Will 1235910 applies on a witnessed Rime spend. The logged
  // zero is Runic Power, a corroborating shape alongside the aura receipt.
  {
    spec: "251", source: "1238680", targets: ["47568"], triggers: ["49184"],
    via: "aura-spend", kind: "talent", seconds: 6,
    spend: { aura: "59052", withinMs: 150, price: { type: CombatUnitPowerType.RunicPower, cost: 0 } },
  },
  // Reaping's witnessed gain has its own target-specific effect 1244148.
  {
    spec: "252", source: "377514", targets: ["343294"], triggers: ["1242654"],
    via: "aura", kind: "refund", rawPrefix: true,
  },
  // Harbinger of Doom 1282078 prices the Lesser Ghoul charge spent on a
  // Scourge Strike or Vampiric Strike. The separate ground-hit rule is not part of this receipt.
  {
    spec: "252", source: "276023", targets: ["1247378"], triggers: ["55090", "433895"],
    via: "aura-spend", kind: "talent", seconds: 2.5,
    spend: { aura: "1254252", withinMs: 150, stacked: true, price: { type: CombatUnitPowerType.Runes, cost: 1 } },
  },
  // Cycle of Death effects 1309984 and 1310224. Price a distinct target
  // once per witnessed ground cast within the documented 3-second ceiling.
  {
    spec: "252", source: "1290864", targets: ["1247378"], triggers: ["52212"],
    via: "direct-hit", kind: "talent", seconds: 0.3, rawPrefix: true,
    ground: { cast: "43265", maxTargets: 10 },
  },
  // "Reset" on a multi-charge ability establishes at most one usable
  // charge here. Do not infer a full pool, or grant on a possible proc.
  { spec: "70", source: "406064", targets: ["184575"], triggers: ["406086"], via: "aura", kind: "refund" },
  { spec: "64", source: "190447", targets: ["44614"], triggers: ["190446"], via: "aura", kind: "refund" },
  // Spellfrost Teachings effects 1141696 and 1210399 are spec-specific.
  // For Frost, price only the logged direct hit (including a full absorb).
  {
    spec: "62", source: "444986", targets: ["153626"], triggers: ["443763"],
    via: "splinter-hit", kind: "talent", seconds: 0.3, rawPrefix: true,
  },
  { ...script("64", "444986", "splinter-hit"), rawPrefix: true },
  // Protection Word of Glory consumes Shining Light. The zero-Mana row
  // corroborates the receipt and does not record a Holy Power balance.
  {
    spec: "66", source: "432919", targets: valiance.targets, triggers: ["85673"],
    via: "aura-spend", kind: "talent", seconds: valiance.seconds as number, rawPrefix: true,
    spend: { aura: "327510", withinMs: valianceSpends.withinMs, stacked: true,
      price: { type: CombatUnitPowerType.Mana, cost: 0 } },
  },
  // The live client and recast evidence support one charge. Preserve a
  // second charge already recharging despite SimC's full-reset call.
  { ...script("1467", "441257", "cast"), triggers: ["357210", "433874"], rawPrefix: true },
  {
    spec: "1480",
    source: "1238488",
    targets: ["1226019"],
    triggers: ["1238495"],
    via: "aura",
    kind: "refund",
  },
  {
    spec: "577",
    source: FELBLADE_RETREAT_SPENDS.talentId,
    targets: [FELBLADE_RETREAT_SPENDS.spellId],
    triggers: [FELBLADE_RETREAT_SPENDS.retreatId],
    via: "cast",
    kind: "reset",
  },
  // Stormsurge (201845) resets one strike charge. Stormblast (319930)
  // supplies a second witness, not the reset itself. Only use the short
  // primary-strike cluster; delayed secondary deliveries are ambiguous.
  {
    spec: "263",
    source: "319930",
    targets: ["17364", "115356"],
    triggers: ["201846"],
    via: "paired-proc",
    kind: "refund",
    proc: { talent: "319930", companion: "470466", maxMs: 100, followingMs: 25 },
  },
  // Improved Raging Blow's own reset also triggers Surge of Adrenaline.
  // Retain the raw spender. The epoch-specific alias maps both to one clock.
  {
    spec: "72",
    source: "383854",
    targets: ["85288", "335097"],
    triggers: ["280270"],
    via: "paired-proc",
    kind: "refund",
    proc: { talent: "1265359", companion: "1265560", maxMs: 150 },
  },
  // 71319: 1020847 triggers 386631, whose mask (1020849) names Mortal Strike.
  { spec: "71", source: "386630", targets: ["12294"], triggers: ["386631"], via: "aura", kind: "reset" },
  // 71319, SimC hunter: War Orders effect 3, Scent of Blood effect 1.
  // These buttons can independently refill one pool and reduce another.
  {
    spec: "253",
    source: "393933",
    targets: ["34026"],
    triggers: ["217200"],
    via: "cast",
    kind: "talent",
    seconds: 3,
  },
  { spec: "253", source: "193532", targets: ["217200"], triggers: ["19574"], via: "cast", kind: "refund" },
  // Wildfire Infusion 1167624 prices the hunter's command, not the pet hit.
  {
    spec: "255", source: "460198", targets: ["259495"], triggers: ["259489"],
    via: "cast", kind: "talent", seconds: 1, rawPrefix: true,
  },
  // Lock and Load: an observed gain resets ONE charge, not a free use of
  // the cooldown. Its zero Focus cost and instant cast are separate facts.
  { spec: "254", source: "194595", targets: ["19434"], triggers: ["194594"], via: "aura", kind: "refund" },
  // Steady Shot effect 101525 is a 2,000 ms script on the base button.
  // In 71319 the Marksmanship description and execute path target Aimed Shot.
  { spec: "254", source: "56641", targets: ["19434"], triggers: ["56641"], via: "cast", kind: "base-cast", seconds: 2 },
  // Take Aim 1, effect 2. Count delivered primary shots, not a presumed
  // number of ticks at channel start, cleave victims or triggered copies.
  {
    spec: "254",
    source: "1273132",
    targets: ["19434"],
    triggers: ["257045"],
    via: "channel-hit",
    channel: { id: "257044", maxMs: 2000 },
    kind: "talent",
    seconds: 0.5,
  },
  // 481423 and 1184531 are independent reductions from the same paid action.
  {
    spec: "253",
    source: "193455",
    targets: ["34026"],
    triggers: ["193455"],
    via: "cast",
    kind: "talent",
    seconds: 1,
  },
  {
    spec: "253",
    source: "469880",
    targets: ["217200"],
    triggers: ["193455"],
    via: "cast",
    kind: "talent",
    seconds: 2,
  },
  // 1152655, TraitDefinition 140378, operation 1, curve 91425.
  {
    spec: "63",
    source: "451875",
    targets: ["108853"],
    triggers: ["190319"],
    via: "cast",
    kind: "refund",
    rankFactors: [1, 2],
  },
  // 843375 / 1163098. Limit direct damage to primary player spell hits.
  {
    spec: "63",
    source: "342344",
    targets: ["108853"],
    triggers: ["133", "11366", "2948", "108853"],
    via: "damage",
    kind: "talent",
    seconds: 0.5,
  },
  // 1265236 (label 5673) modifies the gain, not every refresh of 1257350.
  {
    spec: "63",
    source: "1257349",
    targets: ["108853"],
    triggers: ["1257350"],
    via: "stack",
    kind: "talent",
    seconds: 2.5,
    rankFactors: [1, 2], // 141799 effect 0, operation 1, curve 98932.
  },
];

export const autoStrike = { spec: "71", source: "386628", target: "12294", trigger: "446035" } as const;
// 71319 effect 1030587, SimC garrote_t::update_ready. Only an observed
// purchase can extend the base window. Energy cost is independent.
export const cooldownWaivers = [
  { spec: "259", talent: "381632", source: "392401", spellId: "703", duration: improvedGarroteDuration },
];

export const ashenRule = {
  key: "390370", spellId: "60103", flameShock: "188389", spec: "263", seconds: 2,
} as const;

// Evidence that the plain Steed clock may be faster or the ride free.
export const steedClockAuras: ReadonlySet<string> = new Set([
  "328622", "404977", "390148", "431698", "375253", "381752",
]);

export const replayEffectIds = () => [
  ...steedClockAuras,
  ashenRule.key, ashenRule.spellId, ashenRule.flameShock,
  ...cooldownWaivers.flatMap(r => [r.talent, r.source, r.spellId, r.duration.talentSpellId]),
  autoStrike.source,
  autoStrike.target,
  autoStrike.trigger,
  ...recoveryRules.flatMap((r) => [
    r.source,
    ...r.targets,
    ...r.triggers,
    ...(r.proc ? [r.proc.talent, r.proc.companion] : []),
    ...(r.channel ? [r.channel.id] : []),
    ...(r.receipt ? [r.receipt.cast, ...(r.receipt.talent ? [r.receipt.talent] : [])] : []),
    ...(r.ground ? [r.ground.cast] : []),
    ...(r.spend ? [r.spend.aura] : []),
  ]),
  ...Object.keys(grants),
  ...Object.values(grants).flatMap((g) => [...g.buttons, ...(g.anyTalent ?? [])]),
  ...setRules.flatMap((r) => [
    r.source, r.trigger, ...r.targets, ...(r.receipt ? [r.receipt.aura, r.receipt.hit] : []),
  ]),
  ...Object.keys(sources.fixed),
  ...Object.keys(sources.bloodlust),
  "1250835",
  "390691",
  "390692",
  "10060",
];
