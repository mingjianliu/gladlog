/**
 * datagen-manifest.json summary: records the build and the size of each
 * artifact, so the update-wow-data workflow can decide whether an update is
 * needed.
 */
import { existsSync, readFileSync, statSync } from "fs";

import { writeArtifact } from "./lib/emit";
import { resolveBuild } from "./lib/wagoCsv";

export async function main(): Promise<void> {
  // DATAGEN_BUILD pins the build number: stay on the same build as every
  // generator script, so the manifest never records a build newer than the
  // artifacts actually generated, which would make the next update-wow-data
  // wrongly conclude "already up to date".
  const build = await resolveBuild();
  const dataDir = new URL("../../src/data/", import.meta.url).pathname;

  const readJson = (f: string) =>
    JSON.parse(readFileSync(dataDir + f, "utf-8"));
  const generatedEntries = (f: string) => {
    const t = readFileSync(dataDir + f, "utf-8");
    return Object.keys(
      JSON.parse(t.slice(t.indexOf("= {") + 2, t.lastIndexOf(";"))),
    ).length;
  };
  // Same as generatedEntries, but returns member counts grouped by key (the
  // per-category counts of drCategoriesGenerated's five categories, rather
  // than the number of categories itself).
  const generatedGroupCounts = (f: string) => {
    const t = readFileSync(dataDir + f, "utf-8");
    const obj = JSON.parse(
      t.slice(t.indexOf("= {") + 2, t.lastIndexOf(";")),
    ) as Record<string, unknown[]>;
    return Object.fromEntries(
      Object.entries(obj).map(([k, v]) => [k, v.length]),
    );
  };
  // These artifacts are `new Set([...])` literals (offGcd and dispelObserved),
  // and some carry per-entry `// ×N` comments that make them invalid JSON —
  // counting the quoted numeric ids is actually the most robust approach.
  const countQuotedIds = (f: string) => {
    const t = readFileSync(dataDir + f, "utf-8");
    return (t.match(/"\d+"/g) ?? []).length;
  };

  // A `new Map([[key, [ids]], …])` literal: one entry per key.
  const countMapEntries = (f: string) => {
    const t = readFileSync(dataDir + f, "utf-8");
    return (t.match(/^\s*\["\d+", \[/gm) ?? []).length;
  };

  // The enum artifact lives in another package and is a TS enum, not JSON —
  // count member lines, do not try to JSON.parse it.
  const countEnumMembers = () => {
    const p = new URL(
      "../../../parser-compat/src/enumsGenerated.ts",
      import.meta.url,
    ).pathname;
    const text = readFileSync(p, "utf-8");
    const count = (enumName: string) => {
      const body = text.match(
        new RegExp(`export enum ${enumName} \\{([^}]*)\\}`),
      )?.[1];
      return body ? body.split("\n").filter((l) => l.includes("=")).length : 0;
    };
    return {
      specs: count("CombatUnitSpec"),
      classes: count("CombatUnitClass"),
      bytes: statSync(p).size,
    };
  };

  const manifest = {
    build,
    generatedAt: new Date().toISOString(),
    artifacts: {
      "talentIdMap.json": { specs: readJson("talentIdMap.json").length },
      "spellNames.json": {
        entries: Object.keys(readJson("spellNames.json")).length,
        bytes: statSync(dataDir + "spellNames.json").size,
      },
      "spellNamesZhGenerated.json": {
        entries: Object.keys(readJson("spellNamesZhGenerated.json")).length,
        bytes: statSync(dataDir + "spellNamesZhGenerated.json").size,
      },
      // Same as spellIconsGenerated: the .ts is now just an import shell, so
      // count from the .json
      "spellEffectGenerated.ts": {
        entries: Object.keys(readJson("spellEffectGenerated.json")).length,
        bytes: statSync(dataDir + "spellEffectGenerated.json").size,
      },
      "spellClassMapGenerated.ts": {
        entries: generatedEntries("spellClassMapGenerated.ts"),
      },
      // Count from the .json (we used to count the .ts `= {` literal; once
      // that file became an import shell the count froze at 3568 while the
      // true value was 41707 — the monitoring measure went blind for a whole
      // release and nobody noticed).
      // The .json is dictionary-encoded {names, ids}: entries = number of ids
      // keys, distinct = length of names.
      "spellIconsGenerated.ts": {
        entries: Object.keys(readJson("spellIconsGenerated.json").ids).length,
        distinctIcons: readJson("spellIconsGenerated.json").names.length,
        bytes: statSync(dataDir + "spellIconsGenerated.json").size,
      },
      "trinketItemIds.json": {
        adaptation: readJson("trinketItemIds.json").adaptationItemIds.length,
        relentless: readJson("trinketItemIds.json").relentlessItemIds.length,
      },
      "talentModifiers.json": {
        trackedSpells: Object.keys(readJson("talentModifiers.json")).length,
      },
      // GH #96 M1 (2026-09-13): the shared talent evidence inventory that
      // genTalentModifiers writes next to talentModifiers.json. `edges` and
      // `truncatedTriggerEdges` are tracked beside `rows` because a talent
      // universe or trigger-walk regression shrinks reachability without
      // necessarily moving the row count.
      "talentEffectInventoryGenerated.json": {
        rows: readJson("talentEffectInventoryGenerated.json").rows.length,
        edges: readJson("talentEffectInventoryGenerated.json").edges.length,
        truncatedTriggerEdges: readJson("talentEffectInventoryGenerated.json")
          ._meta.truncatedTriggerEdges,
        bytes: statSync(dataDir + "talentEffectInventoryGenerated.json").size,
      },
      // Talent impact audit batch C (2026-09-26): buff-conditional cooldown
      // modifiers (genConditionalCooldowns.ts). `modifiers` beside `entries`:
      // a decode regression can drop one kind while the targets stay.
      "conditionalCooldownsGenerated.json": {
        entries: Object.keys(
          readJson("conditionalCooldownsGenerated.json").byTarget,
        ).length,
        modifiers: Object.values(
          readJson("conditionalCooldownsGenerated.json").byTarget as Record<
            string,
            unknown[]
          >,
        ).flat().length,
      },
      "mitigationGenerated.json": {
        entries: Object.keys(readJson("mitigationGenerated.json").entries)
          .length,
        unresolved: readJson("mitigationGenerated.json").unresolved.length,
        bytes: statSync(dataDir + "mitigationGenerated.json").size,
      },
      // 2026-08-18: the talent-granted half of mitigation. Separate artifact
      // from mitigationGenerated.json on purpose — that table's key set is
      // asserted against the 32 signed mitigationVerdicts entries, so folding
      // ~35 talent ids into it would demand 35 new verdicts for a different
      // question ("still worth hitting?") than the one this table answers
      // ("how much DR does this talent grant?"). pendingRuling is tracked here
      // too: it is the DUMMY-aura queue that machine extraction cannot settle,
      // and a shrinking queue with no signed rulings would mean silent loss.
      "talentMitigationGenerated.json": {
        entries: Object.keys(readJson("talentMitigationGenerated.json").entries)
          .length,
        // Tracked separately from `entries` because a shrinking queue with no
        // signed rulings behind it means silent loss, not progress.
        pendingRuling: readJson("talentMitigationGenerated.json").pendingRuling
          .length,
        bytes: statSync(dataDir + "talentMitigationGenerated.json").size,
      },
      // GH #155: talent duration extensions read off the tooltips; the
      // unparsed sentences tracked like talentMitigation's pendingRuling
      "talentDurationTooltipsGenerated.json": {
        entries: readJson("talentDurationTooltipsGenerated.json").entries
          .length,
        unparsed: readJson("talentDurationTooltipsGenerated.json").unparsed
          .length,
        bytes: statSync(dataDir + "talentDurationTooltipsGenerated.json").size,
      },
      "offGcdGenerated.ts": {
        entries: countQuotedIds("offGcdGenerated.ts"),
      },
      "channeledGenerated.ts": {
        entries: countQuotedIds("channeledGenerated.ts"),
      },
      "spellStateAttrsGenerated.ts": {
        entries: countQuotedIds("spellStateAttrsGenerated.ts"),
      },
      "spellParryGenerated.ts": {
        entries: countQuotedIds("spellParryGenerated.ts"),
      },
      // pipeline T266: DB2 damage class (melee / ranged) of observed spells
      "spellDamageClassGenerated.ts": {
        entries: countQuotedIds("spellDamageClassGenerated.ts"),
      },
      // GH #167: the forward check of SELF_CAST_NOOP_EXTERNAL_IDS
      "excludeCasterGenerated.ts": {
        entries: countQuotedIds("excludeCasterGenerated.ts"),
      },
      // pipeline T312: shapeshift aura → the form's creature type
      "shapeshiftCreatureTypeGenerated.ts": {
        entries: countQuotedIds("shapeshiftCreatureTypeGenerated.ts"),
      },
      // GH #167.21: press → triggered impact (SpellEffect charge effects)
      "pressTriggeredCastsGenerated.ts": {
        edges: countMapEntries("pressTriggeredCastsGenerated.ts"),
      },
      // pipeline T215: pressed aura → periodic dispel spell (aura 23)
      "channelTickDispelsGenerated.ts": {
        edges: countMapEntries("channelTickDispelsGenerated.ts"),
      },
      "summonGenerated.ts": {
        entries: countQuotedIds("summonGenerated.ts"),
      },
      "rootAuraGenerated.ts": {
        entries: countQuotedIds("rootAuraGenerated.ts"),
      },
      // pipeline T108: what obscures a target (aura 322) and the area casts
      // that drop one (Smoke Bomb)
      "visionObscuringAuraGenerated.ts": {
        entries: countQuotedIds("visionObscuringAuraGenerated.ts"),
      },
      // …and whether a refused spell can aim at an enemy (ImplicitTarget on
      // every row, dummy rows included; codex 85-tk-N-T108-1d)
      "refusedSpellAimGenerated.ts": {
        bytes: statSync(dataDir + "refusedSpellAimGenerated.ts").size,
      },
      "periodicAuraGenerated.ts": {
        entries: countQuotedIds("periodicAuraGenerated.ts"),
      },
      // Triage G3 (2026-10-02, ruling A10): the DB2 half of the cast → effect
      // table — nominations only; the corpus half follows below.
      "castEffectNominationsGenerated.json": {
        casts: readJson("castEffectNominationsGenerated.json").casts,
        pairs: readJson("castEffectNominationsGenerated.json").pairs,
      },
      // spell → charge pool pairs: count the keys, not every quoted number
      // (each row also quotes its category id).
      "sharedChargeGenerated.ts": {
        entries: (
          readFileSync(dataDir + "sharedChargeGenerated.ts", "utf-8").match(
            /"\d+": "\d+"/g,
          ) ?? []
        ).length,
      },
      // F20 D23 / D31 (2026-10-28): override variants on one cooldown, and
      // Magic buffs one purge press removes — count the rows, not every
      // quoted id (each variant row quotes its overridden id too).
      "overrideVariantsGenerated.ts": {
        pairs: (
          readFileSync(dataDir + "overrideVariantsGenerated.ts", "utf-8").match(
            /"\d+": "\d+"/g,
          ) ?? []
        ).length,
      },
      // pipeline T417 (2026-11-30): shapeshift-form auras (EffectAura 36)
      "shapeshiftFormsGenerated.ts": {
        entries: (
          readFileSync(dataDir + "shapeshiftFormsGenerated.ts", "utf-8")
            .split("new Set(")[1]
            ?.match(/"\d+"/g) ?? []
        ).length,
      },
      "purgeRemovalsGenerated.ts": {
        entries: (
          readFileSync(dataDir + "purgeRemovalsGenerated.ts", "utf-8").match(
            /"\d+": \d+/g,
          ) ?? []
        ).length,
      },
      // pipeline T370 (codex 85-tk-L6-T370-1 #7): counted, not carried over
      // — a refresh that adds a ninth self-dispel spell must say 9
      "selfDispelTypesGenerated.ts": {
        entries: (
          readFileSync(dataDir + "selfDispelTypesGenerated.ts", "utf-8").match(
            /"\d+": \[/g,
          ) ?? []
        ).length,
      },
      // GH #28 (2026-08-22): official "does this spell reach a friendly unit
      // other than the caster" flags. `reaching` is tracked next to `entries`
      // because the interesting failure is one-sided — a decode regression
      // that marks everything self-only would keep `entries` steady while
      // silently emptying the ally-reaching half.
      // GH #29 阶段 1:官方学派/免疫事实。三个计数分开记,因为它们各自会单向
      // 退化 —— schools 掉说明宇宙缩了,immunities 掉说明 aura39 解码断了。
      // GH #29 阶段 2 地基:吸收/治疗/受治疗/加速四维。四个计数分开记 —— 任一维
      // 掉到 0 都说明对应的 aura 解码断了,而总 entries 不会动。
      "abilityEffectsGenerated.ts": {
        entries: Object.keys(readJson("abilityEffectsGenerated.json")).length,
        absorbs: Object.values(
          readJson("abilityEffectsGenerated.json") as Record<
            string,
            { absorbs?: boolean }
          >,
        ).filter((f) => f.absorbs).length,
        healsOthers: Object.values(
          readJson("abilityEffectsGenerated.json") as Record<
            string,
            { healsOthers?: boolean }
          >,
        ).filter((f) => f.healsOthers).length,
        hitsEnemy: Object.values(
          readJson("abilityEffectsGenerated.json") as Record<
            string,
            { hitsEnemy?: boolean }
          >,
        ).filter((f) => f.hitsEnemy).length,
        bytes: statSync(dataDir + "abilityEffectsGenerated.json").size,
      },
      "spellSchoolsGenerated.ts": {
        entries: Object.keys(readJson("spellSchoolsGenerated.json")).length,
        withSchool: Object.values(
          readJson("spellSchoolsGenerated.json") as Record<
            string,
            { school?: number }
          >,
        ).filter((f) => f.school !== undefined).length,
        withSchoolImmunity: Object.values(
          readJson("spellSchoolsGenerated.json") as Record<
            string,
            { immuneSchools?: number }
          >,
        ).filter((f) => f.immuneSchools !== undefined).length,
        bytes: statSync(dataDir + "spellSchoolsGenerated.json").size,
      },
      "spellTargetingGenerated.ts": {
        entries: Object.keys(readJson("spellTargetingGenerated.json")).length,
        reaching: Object.values(
          readJson("spellTargetingGenerated.json") as Record<string, boolean>,
        ).filter(Boolean).length,
        bytes: statSync(dataDir + "spellTargetingGenerated.json").size,
      },
      "spellAllyTargetKindGenerated.json": {
        entries: Object.keys(
          (
            readJson("spellAllyTargetKindGenerated.json") as {
              spells: Record<string, string>;
            }
          ).spells,
        ).length,
        unit: Object.values(
          (
            readJson("spellAllyTargetKindGenerated.json") as {
              spells: Record<string, string>;
            }
          ).spells,
        ).filter((k) => k === "unit").length,
        bytes: statSync(dataDir + "spellAllyTargetKindGenerated.json").size,
      },
      "spellAimedAtEnemyGenerated.json": {
        entries: Object.keys(
          (
            readJson("spellAimedAtEnemyGenerated.json") as {
              spells: Record<string, boolean>;
            }
          ).spells,
        ).length,
        aimed: Object.values(
          (
            readJson("spellAimedAtEnemyGenerated.json") as {
              spells: Record<string, boolean>;
            }
          ).spells,
        ).filter(Boolean).length,
        bytes: statSync(dataDir + "spellAimedAtEnemyGenerated.json").size,
      },
      "drCategoriesGenerated.ts": {
        byCategory: generatedGroupCounts("drCategoriesGenerated.ts"),
      },
      "pvpTalentReplacesGenerated.ts": {
        pairs: generatedEntries("pvpTalentReplacesGenerated.ts"),
      },
      "pvpTalentPoolGenerated.ts": {
        specs: generatedEntries("pvpTalentPoolGenerated.ts"),
      },
      "specIconsGenerated.ts": {
        entries: generatedEntries("specIconsGenerated.ts"),
      },
      // The producers of the next two are NOT in this directory
      // (scripts/datagen/) but in packages/eval/scripts/ — they are
      // corpus-driven (empirical, from the full match-log corpus), not driven
      // by the wago.tools DB2 build; do not look for their generators under
      // datagen.
      "dispelObservedGenerated.ts": {
        entries: countQuotedIds("dispelObservedGenerated.ts"),
        producer: "packages/eval/scripts/confidenceAudit.ts --emit-table",
      },
      "observedSpellIdsGenerated.json": {
        entries: readJson("observedSpellIdsGenerated.json").length,
        producer: "packages/eval/scripts/observedSpellIds.ts",
      },
      "observedDamageSpellIdsGenerated.json": {
        entries: readJson("observedDamageSpellIdsGenerated.json").length,
        producer: "packages/eval/scripts/observedDamageSpellIds.ts",
        consumer:
          "genSpellDamageClass.ts (with observedSpellIdsGenerated.json) and data/spellDamageClass.ts damageClassAsked",
      },
      "behaviorPriorGenerated.json": {
        entries: Object.keys(readJson("behaviorPriorGenerated.json").cells)
          .length,
        producer: "packages/eval/scripts/behaviorPriorScan.ts emit-table",
      },
      // GH #60 phase 1 (2026-08-31): the enemy-burst-window outcome reference.
      // Same corpus-driven shape as behaviorPriorGenerated.json above — the
      // producer lives in packages/eval, not under datagen.
      // Triage G3 (2026-10-02, ruling A10): the corpus half of the cast →
      // effect table, verified over the DB2 nominations above.
      "castEffectAuraGenerated.json": {
        casts: Object.keys(readJson("castEffectAuraGenerated.json").casts)
          .length,
        pairs: Object.values(
          readJson("castEffectAuraGenerated.json").casts as Record<
            string,
            unknown[]
          >,
        ).reduce((n, rows) => n + rows.length, 0),
        producer: "packages/eval/scripts/castEffectAuraScan.ts --emit",
      },
      "burstWindowPriorGenerated.json": {
        entries: Object.keys(readJson("burstWindowPriorGenerated.json").cells)
          .length,
        producer: "packages/eval/scripts/burstWindowScan.ts emit-table",
      },
      // GH #83 (2026-09-23): how far CC casters close in before their CC lands,
      // per CC aura id — corpus-driven like the two tables above.
      "ccCloseInGenerated.json": {
        entries: Object.keys(readJson("ccCloseInGenerated.json").spells).length,
        producer: "packages/eval/scripts/ccCloseInScan.ts --emit",
      },
      // GH #106 step 3 (2026-09-24): per (spell, spec) recast floors behind
      // the [RES] ledger's tri-state readiness — corpus-driven, like above.
      "cdRecastFloorGenerated.json": {
        entries: Object.keys(readJson("cdRecastFloorGenerated.json").floors)
          .length,
        producer: "packages/eval/scripts/cdRecastFloorScan.ts --out",
      },
      // "Usable while stunned" (B1, task-3): only the stunned dimension
      // resolves to a unique SpellMisc bit combo; feared/confused are a
      // documented gap (see the artifact's own file header and
      // task-3-report.md) with NO ground-truth layer as of Task 5's shim
      // migration — cooldowns.ts USABLE_WHILE_CC_SPELL_IDS is now
      // stunned-only (generated 468 ∪ unconditional gap layer), not a
      // hand-written fallback for all three dimensions; consumers gate
      // feared/disorient/incapacitate lockouts by CC type instead (finding
      // #1, 2026-08-14 final review) rather than consulting this table. Only
      // stunned is counted here.
      // 2026-09-04: three dimensions from the NAMED SpellMisc bits (BACKLOG
      // #41 (8)); counted per `<dim>: new Set([...])` block.
      "usableWhileCcGenerated.ts": (() => {
        const t = readFileSync(dataDir + "usableWhileCcGenerated.ts", "utf-8");
        const count = (dim: string) => {
          const m = t.match(
            new RegExp(`${dim}: new Set\\(\\s*(\\[[^\\]]*\\])`),
          );
          return m ? (JSON.parse(m[1]!) as string[]).length : 0;
        };
        return {
          stunned: count("stunned"),
          feared: count("feared"),
          confused: count("confused"),
        };
      })(),
      "uncertainManaDebitsGenerated.json": {
        entries: readJson("uncertainManaDebitsGenerated.json").length,
        bytes: statSync(dataDir + "uncertainManaDebitsGenerated.json").size,
      },
      // BACKLOG #26 Task 4 (raw-streams plan): per-spell mana cost table
      // (genSpellManaCost.ts), scoped to observedSpellIdsGenerated's
      // mana-type (PowerType=0) spells. Entries with spec-conditional rows
      // (bySpec present) are counted separately so a manifest diff shows
      // when the spec-aura mapping's coverage shifts, not just total count.
      "spellManaCostGenerated.json": {
        entries: Object.keys(readJson("spellManaCostGenerated.json").entries)
          .length,
        bySpecEntries: Object.values(
          readJson("spellManaCostGenerated.json").entries as Record<
            string,
            { bySpec?: unknown }
          >,
        ).filter((e) => e.bySpec).length,
        bytes: statSync(dataDir + "spellManaCostGenerated.json").size,
      },
      // pipeline T369 (GH #219 step 3): haste rating per 1 % at the arena
      // level (GameTable CombatRatings) and the secondary-stat DR curve
      // (CurvePoint 21024, shape-checked by the generator).
      "hasteRatingGenerated.json": {
        ratingPerPercent: readJson("hasteRatingGenerated.json")
          .hasteRatingPerPercent,
        curvePoints: readJson("hasteRatingGenerated.json").drCurve.length,
        producer: "packages/analysis/scripts/datagen/genHasteRating.ts",
      },
      // The only artifact that does not live under analysis/src/data (the
      // enums belong to parser-compat). It is recorded here so that
      // update-wow-data also re-runs genCombatUnitEnums — the symptom of
      // skipping it is that a new expansion's new specs are absent from the
      // enum, and absence raises no error, it just silently drops data.
      "parser-compat/enumsGenerated.ts": countEnumMembers(),
      // GH #34 ② (2026-08-29): per-spell official reach for externals
      // (genSpellReach.ts). Was registered in the manifest by hand when it
      // landed; the script did not know it, so the next writeManifest run
      // silently dropped the entry and datagenManifest.test went red
      // (caught 2026-09-01 while refreshing mitigationGenerated for GH #44).
      // GH #77: tracked per field — each decodes a different DB2 column and
      // can empty on its own while the id count holds.
      "spellMechanicsGenerated.json": (() => {
        const sp = Object.values(
          readJson("spellMechanicsGenerated.json").spells,
        ) as Array<{
          mech?: number;
          castMs?: number;
          immuneMech?: number[];
          locksCasting?: boolean;
        }>;
        return {
          entries: sp.length,
          mech: sp.filter((e) => e.mech !== undefined).length,
          instant: sp.filter((e) => e.castMs === 0).length,
          immuneMech: sp.filter((e) => e.immuneMech).length,
          locksCasting: sp.filter((e) => e.locksCasting).length,
          bytes: statSync(dataDir + "spellMechanicsGenerated.json").size,
        };
      })(),
      "spellReachGenerated.json": {
        spells: Object.keys(readJson("spellReachGenerated.json").spells).length,
        bytes: statSync(dataDir + "spellReachGenerated.json").size,
        generator: "scripts/datagen/genSpellReach.ts",
        consumer:
          "utils/spellRange.ts (caster + talent range: kicks, externals, cleanse / purge, healer reach, CC threat — GH #83); utils/deathOutcomeAnalysis.ts externalReachYards (GH #34 ②)",
      },
      // Corpus-observed kick lockouts (GH #62, 2026-09-02): not a DB2 artifact —
      // regenerated per season from the archive by the eval script; listed here
      // so the manifest test notices a stale or missing table.
      "kickLockoutObservedGenerated.json": {
        kicks: Object.keys(
          readJson("kickLockoutObservedGenerated.json").entries,
        ).length,
        bytes: statSync(dataDir + "kickLockoutObservedGenerated.json").size,
        generator: "packages/eval/scripts/kickLockoutScan.ts",
        consumer:
          "data/spellEffectData.ts kickLockoutSeconds — verification gate, official DB2 PvP duration first (GH #62, 2026-09-04)",
      },
      // Live hotfix overlay from SimulationCraft's generated data (BACKLOG #41
      // (3), 2026-09-04): not a wago artifact — the client build's CSV cannot
      // carry hotfixes. Applied at generation time by every SpellEffect-reading
      // generator (genMitigation / genTalentMitigation / genAbilityEffects /
      // genTalentModifiers); the hotfix date is the freshness stamp.
      "hotfixOverlayGenerated.json": {
        effects: Object.keys(readJson("hotfixOverlayGenerated.json").effects)
          .length,
        spells: new Set(
          Object.values(
            readJson("hotfixOverlayGenerated.json").effects as Record<
              string,
              { spellId: number }
            >,
          ).map((e) => e.spellId),
        ).size,
        clientBuild: readJson("hotfixOverlayGenerated.json").meta.clientBuild,
        hotfixDate: readJson("hotfixOverlayGenerated.json").meta.hotfixDate,
        simc: `${readJson("hotfixOverlayGenerated.json").meta.branch}@${String(readJson("hotfixOverlayGenerated.json").meta.commit).slice(0, 12)}`,
        generator: "scripts/datagen/fetchSimcHotfixes.ts",
      },
    },
  };

  // Entries this script does not build itself — the eval scans' `emit-table`
  // registrations (syncWindowPrior, cdTriggerPrior, …) — are carried over from
  // the previous manifest instead of being dropped by the rewrite (2026-09-04:
  // a full regeneration silently lost two of them; datagenManifest.test.ts
  // caught it).
  const manifestPath = dataDir + "datagen-manifest.json";
  if (existsSync(manifestPath)) {
    const prev = JSON.parse(readFileSync(manifestPath, "utf8")) as {
      artifacts?: Record<string, unknown>;
    };
    for (const [k, v] of Object.entries(prev.artifacts ?? {}))
      if (!(k in manifest.artifacts))
        (manifest.artifacts as Record<string, unknown>)[k] = v;
  }

  writeArtifact(
    dataDir + "datagen-manifest.json",
    JSON.stringify(manifest, null, 2) + "\n",
  );
  console.log(`manifest written (build ${build})`);
}

if (
  typeof process !== "undefined" &&
  process.argv &&
  process.argv[1]?.endsWith("writeManifest.ts")
) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
