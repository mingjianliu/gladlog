/**
 * Cooldown modifiers that only hold while a BUFF is up — the rows
 * compileCooldownModifiers drops on purpose (activation "whileAura"). User
 * ruling 2026-09-26 (talent impact audit): model them.
 *
 * Two kinds, per agy review of the design (2026-09-26):
 *   - "rate": charge / category recovery-rate auras (454 charge recovery
 *     multiplier, 148 category recovery rate). While the carrier aura is up
 *     the cooldown clock runs at `mult` × its normal rate (mult = 1 + v/100 for 148,
 *     1 / (1 − p) for 454, a −100 % capped at ×20). Applied to single-charge
 *     and charge spells alike (the charge simulation runs on the warped clock).
 *   - "snapshot": SpellMod cooldown rows (aura 107/108/218/219 op 11, 453/341)
 *     — WoW snapshots them at the cast, so a press made while the carrier is
 *     up gets its own cooldown. Single-charge spells ONLY: a charge spell's
 *     press consumes a charge, and a class-mask SpellMod that overlaps it
 *     (Berserk −100 % hitting Frenzied Regeneration) does not make the press
 *     free.
 *
 * Source: talentEffectInventoryGenerated.json (targets already resolved by
 * class mask / label / category) + SpellCategories for aura 148, whose
 * misc0 is a ChargeCategory the inventory does not resolve. Carrier = the
 * row's spell (the buff's aura id). Only targets the inventory tracks.
 *
 * A second pass (cooldown mastery round, 2026-10-20) reads EVERY SpellEffect
 * row of the three recovery-rate auras, whatever spell carries it — the
 * buffs that speed a cooldown are mostly procs no talent reaches within the
 * inventory's two hops (Heart of the Jade Serpent's 443421 / 443616 and its
 * PvP 1238904 on Life Cocoon and Strike of the Windlord, Flow State's 390148
 * on Obsidian Scales): aura 148 by SpellCategory (the cooldown category or
 * the charge category), 143 by SpellLabel, 286 by class mask (the carrier's
 * own SpellClassSet). mult = 1 + points × PvpMultiplier / 100. And aura 454
 * by SpellCategory, mult = 1 / (1 − p) (fix-F16, 2026-10-22: Blessing of
 * the Bronze 381753, −15 % on "Class - Priest - Leap of Faith" 2308 — an
 * evoker ally's raid buff on the priest; fact3 D13, recasts 84.3 / 81.6 s
 * under a [90s] kit). A carrier is an aura ON the unit, whoever applied it. The runtime
 * applies a carrier only over the intervals the log shows it on the unit,
 * and only carriers the corpus has ever shown are kept
 * (observedSpellIdsGenerated.json — 15 of 64; the rest are raid and item
 * auras an arena log never carries, 20,000 rows of dead weight).
 *
 * A fourth pass (pipeline T292, 2026-11-27): a buff that raises a charge
 * pool's cap (aura 411 MOD_MAX_CHARGES, misc0 = the ChargeCategory) while it
 * is up — Call of the Elder Druid 319454's +1 Frenzied Regeneration (DB2
 * SpellEffect 1005992, category 1568): a Restoration Druid's two presses
 * 1.15–1.46 s apart under it are two charges, 9 of 9 such pairs in 605 +
 * 1215. kind "charges", n = points × PvpMultiplier (`pvpBasePoints`: an
 * explicit 0 stays 0). Observed carriers only; a passive talent's row (the
 * inventory's "passive", Innate Resolve 377811) is a standing charge
 * `talentModifiers.json` already prices. A proc aura (a SpellAuraOptions row
 * with a ProcChance or ProcCharges — Shadowy Insight 375981, Shot in the
 * Dark 257506, Time Spiral 3752xx, Save the Day 458650, …) is a free cast
 * the next press spends, not a raised cap while it is up (codex
 * 85-tk-L6-T292-1 #1/#2: a Mind Blast paid by Shadowy Insight is no second
 * charge of a running recharge), and stays with the free-press readings
 * (Time Spiral, `FREE_RECAST_WINDOWS`). Call of the Elder Druid and Heart of
 * the Wild have no SpellAuraOptions row.
 *
 * Output: src/data/conditionalCooldownsGenerated.json
 *   { [targetSpellId]: [{ carrier, kind: "rate", mult } | { carrier, kind:
 *     "snapshot", flatS?, pct? } | { carrier, kind: "charges", n }] }
 */
import fs from "fs-extra";

import { writeArtifact } from "./lib/emit";
import { PVP_MULTIPLIER_COLUMN, pvpBasePoints } from "./lib/pvpMultiplier";
import {
  assertColumns,
  fetchTable,
  parseCsv,
  pinnedBuild,
  resolveBuild,
} from "./lib/wagoCsv";

interface Row {
  spellId: string;
  effect: number;
  aura: number;
  misc0: number;
  basePoints: number;
  pvpMultiplier: number;
  targets: Array<{ spellId: string }>;
  activation: string;
}
type Mod =
  | { carrier: string; kind: "rate"; mult: number; spec?: string }
  | { carrier: string; kind: "snapshot"; flatS?: number; pct?: number }
  | { carrier: string; kind: "charges"; n: number };

const RATE_CAP = 20;

async function main() {
  const dataDir = new URL("../../src/data/", import.meta.url).pathname;
  const inv = JSON.parse(
    fs.readFileSync(`${dataDir}talentEffectInventoryGenerated.json`, "utf8"),
  ) as { _meta: { build: string }; rows: Row[] };
  // The tables must be the inventory's build. An explicit argument or the
  // batch pin (DATAGEN_BUILD) that names another build is a mixed-build run
  // and is refused — the inventory's own build used to win silently over the
  // pin (pipeline T250 review). With neither, the inventory's build is used.
  // `pinnedBuild`: an empty argument or variable is absent, and
  // DATAGEN_BUILD=latest-live is resolved before it is compared (T453)
  const asked = await pinnedBuild(process.argv[2]);
  if (asked && asked !== inv._meta.build) {
    throw new Error(
      `genConditionalCooldowns: talentEffectInventoryGenerated.json is build ${inv._meta.build}, the run asks for ${asked} — regenerate the inventory at ${asked} first`,
    );
  }
  const build = await resolveBuild(inv._meta.build);
  const cacheDir = process.env.DATAGEN_CACHE ?? undefined;
  const cats = parseCsv(await fetchTable("SpellCategories", build, cacheDir));
  assertColumns(
    cats.header,
    ["SpellID", "DifficultyID", "ChargeCategory", "Category"],
    "SpellCategories",
  );
  const chargeCat = new Map<number, string[]>();
  const chargedSpells = new Set<string>();
  for (const r of cats.rows) {
    if (r.DifficultyID !== "0" || !r.SpellID) continue;
    const c = Number(r.ChargeCategory ?? 0);
    if (!c) continue;
    chargedSpells.add(r.SpellID);
    const l = chargeCat.get(c) ?? [];
    if (!l.includes(r.SpellID)) l.push(r.SpellID);
    chargeCat.set(c, l);
  }
  const tracked = new Set(
    inv.rows.flatMap((r) => r.targets.map((t) => t.spellId)),
  );
  // the second pass's tables
  const effects = parseCsv(await fetchTable("SpellEffect", build, cacheDir));
  // a renamed column would read as 0 / NaN and drop rows silently (codex
  // 85-tk-L6-T292-2 #3)
  assertColumns(
    effects.header,
    [
      "SpellID",
      "DifficultyID",
      "Effect",
      "EffectAura",
      "EffectMiscValue_0",
      "EffectBasePointsF",
      PVP_MULTIPLIER_COLUMN,
    ],
    "SpellEffect",
  );
  const classOpts = parseCsv(
    await fetchTable("SpellClassOptions", build, cacheDir),
  );
  const labels = parseCsv(await fetchTable("SpellLabel", build, cacheDir));
  const spellEffectData = JSON.parse(
    fs.readFileSync(`${dataDir}spellEffectGenerated.json`, "utf8"),
  ) as Record<
    string,
    { cooldownSeconds?: number | null; charges?: unknown } | undefined
  >;
  const hasCooldown = (id: string) =>
    !!spellEffectData[id] &&
    (!!spellEffectData[id]!.cooldownSeconds || !!spellEffectData[id]!.charges);
  const cooldownCat = new Map<number, string[]>();
  for (const r of cats.rows) {
    if (r.DifficultyID !== "0" || !r.SpellID) continue;
    const c = Number(r.Category ?? 0);
    if (!c) continue;
    const l = cooldownCat.get(c) ?? [];
    if (!l.includes(r.SpellID)) l.push(r.SpellID);
    cooldownCat.set(c, l);
  }
  const familyOf = new Map<string, number>();
  const byFamily = new Map<number, Array<{ id: string; masks: number[] }>>();
  for (const r of classOpts.rows) {
    if (!r.SpellID) continue;
    const fam = Number(r.SpellClassSet ?? 0);
    familyOf.set(r.SpellID, fam);
    const l = byFamily.get(fam) ?? [];
    l.push({
      id: r.SpellID,
      masks: [0, 1, 2, 3].map((i) => Number(r[`SpellClassMask_${i}`] ?? 0)),
    });
    byFamily.set(fam, l);
  }
  const observed = new Set(
    (
      JSON.parse(
        fs.readFileSync(`${dataDir}observedSpellIdsGenerated.json`, "utf8"),
      ) as number[]
    ).map(String),
  );
  const labelSpells = new Map<number, string[]>();
  for (const r of labels.rows) {
    const l = labelSpells.get(Number(r.LabelID)) ?? [];
    l.push(r.SpellID ?? "");
    labelSpells.set(Number(r.LabelID), l);
  }

  const out: Record<string, Mod[]> = {};
  const add = (target: string, m: Mod) => {
    const l = (out[target] ??= []);
    if (!l.some((x) => JSON.stringify(x) === JSON.stringify(m))) l.push(m);
  };
  for (const r of inv.rows) {
    if (r.activation !== "whileAura" || r.effect !== 6) continue;
    const v = Math.round(r.basePoints * r.pvpMultiplier * 1000) / 1000;
    if (v === 0) continue;
    if (r.aura === 148) {
      const mult = Math.min(RATE_CAP, 1 + v / 100);
      if (mult <= 1) continue;
      for (const t of chargeCat.get(r.misc0) ?? [])
        if (tracked.has(t)) add(t, { carrier: r.spellId, kind: "rate", mult });
    } else if (r.aura === 454) {
      const p = -v / 100; // −100 → 1
      const mult = p >= 1 ? RATE_CAP : Math.min(RATE_CAP, 1 / (1 - p));
      if (mult <= 1) continue;
      for (const t of r.targets)
        add(t.spellId, { carrier: r.spellId, kind: "rate", mult });
    } else if (
      ([107, 108, 218, 219].includes(r.aura) && r.misc0 === 11) ||
      r.aura === 453 ||
      r.aura === 341
    ) {
      const pct = r.aura === 108 || r.aura === 218;
      for (const t of r.targets) {
        if (chargedSpells.has(t.spellId)) continue; // snapshot: single-charge only
        add(
          t.spellId,
          pct
            ? { carrier: r.spellId, kind: "snapshot", pct: -v }
            : {
                carrier: r.spellId,
                kind: "snapshot",
                flatS: Math.abs(v) > 500 ? -v / 1000 : -v,
              },
        );
      }
    }
  }
  for (const r of effects.rows) {
    const aura = Number(r.EffectAura ?? 0);
    if (Number(r.Effect ?? 0) !== 6 || ![143, 148, 286, 454].includes(aura))
      continue;
    if (r.DifficultyID && r.DifficultyID !== "0") continue;
    if (!observed.has(r.SpellID ?? "")) continue;
    // GH #220: effect 352485 slows label 219. The other Delirium effect
    // (aura 173, category 216) does not apply to Sprint.
    const delirium = r.SpellID === "233397" && aura === 143;
    const pvp = r.PvpMultiplier === undefined ? 1 : Number(r.PvpMultiplier);
    const points = delirium
      ? pvpBasePoints(r)
      : Number(r.EffectBasePointsF ?? 0) * (pvp || 1);
    const v = Math.round(points * 1000) / 1000;
    // 454 is a charge-recovery MULTIPLIER (−15 → 1 / 0.85), the others a
    // rate bonus (+100 → ×2) — the first pass's two formulas
    const p = -v / 100;
    const mult =
      aura === 454
        ? p >= 1
          ? RATE_CAP
          : Math.min(RATE_CAP, 1 / (1 - p))
        : Math.min(RATE_CAP, 1 + v / 100);
    if (!(mult > 1 || (delirium && mult > 0 && mult < 1))) continue;
    const misc0 = Number(r.EffectMiscValue_0 ?? 0);
    let targets: string[] = [];
    if (aura === 148 || aura === 454)
      targets = [
        ...(cooldownCat.get(misc0) ?? []),
        ...(chargeCat.get(misc0) ?? []),
      ];
    else if (aura === 143) targets = labelSpells.get(misc0) ?? [];
    else {
      const masks = [0, 1, 2, 3].map((i) =>
        Number(r[`EffectSpellClassMask_${i}`] ?? 0),
      );
      const fam = familyOf.get(r.SpellID ?? "");
      if (fam !== undefined && masks.some((m) => m !== 0))
        targets = (byFamily.get(fam) ?? [])
          .filter((t) => masks.some((m, i) => (m & t.masks[i]!) !== 0))
          .map((t) => t.id);
    }
    for (const t of new Set(targets)) {
      if (!hasCooldown(t)) continue;
      if (delirium) {
        // The observed window fit is for Assassination Sprint. Outlaw's
        // Restless Blades interaction and other label targets are unresolved.
        if (t === "2983")
          add(t, { carrier: r.SpellID!, kind: "rate", mult, spec: "259" });
      } else {
        add(t, { carrier: r.SpellID!, kind: "rate", mult });
      }
    }
  }
  // Third pass (fact10 D6): a SpellLabel cooldown SpellMod (aura 218 pct /
  // 219 flat, op 11 in misc0, the label in misc1) on an observed carrier no
  // talent reaches — the per-class Blessing of the Bronze auras 381746 /
  // 381749 / 381754 / 381756 / 381757, −15 % on label 1381 (Sprint, Dash,
  // Spirit Walk, …), listed on COMBATANT_INFO and up all round. A snapshot,
  // as the first pass reads the same mod off the inventory.
  const invCarriers = new Set(inv.rows.map((r) => r.spellId));
  for (const r of effects.rows) {
    const aura = Number(r.EffectAura ?? 0);
    if (Number(r.Effect ?? 0) !== 6 || (aura !== 218 && aura !== 219)) continue;
    if (Number(r.EffectMiscValue_0 ?? 0) !== 11) continue;
    if (r.DifficultyID && r.DifficultyID !== "0") continue;
    if (!observed.has(r.SpellID ?? "") || invCarriers.has(r.SpellID ?? ""))
      continue;
    const pvp = r.PvpMultiplier === undefined ? 1 : Number(r.PvpMultiplier);
    const v =
      Math.round(Number(r.EffectBasePointsF ?? 0) * (pvp || 1) * 1000) / 1000;
    if (v >= 0) continue; // a lengthening is no faster recovery
    for (const t of new Set(
      labelSpells.get(Number(r.EffectMiscValue_1 ?? 0)) ?? [],
    )) {
      if (!hasCooldown(t) || chargedSpells.has(t)) continue;
      add(
        t,
        aura === 218
          ? { carrier: r.SpellID!, kind: "snapshot", pct: -v }
          : {
              carrier: r.SpellID!,
              kind: "snapshot",
              flatS: Math.abs(v) > 500 ? -v / 1000 : -v,
            },
      );
    }
  }
  // Fourth pass (T292): aura 411 on a buff — its charge category's spells
  // hold `n` more charges while it is up
  const passiveCarriers = new Set(
    inv.rows.filter((r) => r.activation === "passive").map((r) => r.spellId),
  );
  const auraOpts = parseCsv(
    await fetchTable("SpellAuraOptions", build, cacheDir),
  );
  assertColumns(
    auraOpts.header,
    ["SpellID", "DifficultyID", "ProcChance", "ProcCharges"],
    "SpellAuraOptions",
  );
  const procAuras = new Set(
    auraOpts.rows
      .filter(
        (r) =>
          (!r.DifficultyID || r.DifficultyID === "0") &&
          (Number(r.ProcChance ?? 0) > 0 || Number(r.ProcCharges ?? 0) > 0),
      )
      .map((r) => r.SpellID ?? ""),
  );
  for (const r of effects.rows) {
    if (Number(r.Effect ?? 0) !== 6 || Number(r.EffectAura ?? 0) !== 411)
      continue;
    if (r.DifficultyID && r.DifficultyID !== "0") continue;
    const carrier = r.SpellID ?? "";
    if (
      !observed.has(carrier) ||
      passiveCarriers.has(carrier) ||
      procAuras.has(carrier)
    )
      continue;
    const n = Math.round(pvpBasePoints(r as Record<string, string>));
    if (!(n > 0)) continue;
    for (const t of chargeCat.get(Number(r.EffectMiscValue_0 ?? 0)) ?? [])
      if (hasCooldown(t)) add(t, { carrier, kind: "charges", n });
  }
  const sorted = Object.fromEntries(
    Object.entries(out).sort((a, b) => Number(a[0]) - Number(b[0])),
  );
  writeArtifact(
    `${dataDir}conditionalCooldownsGenerated.json`,
    `${JSON.stringify({ _meta: { build, generator: "scripts/datagen/genConditionalCooldowns.ts" }, byTarget: sorted }, null, 1)}\n`,
  );
  console.log(
    `conditional cooldowns: ${Object.keys(sorted).length} targets, ${Object.values(sorted).flat().length} modifiers`,
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
