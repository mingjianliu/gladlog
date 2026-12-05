import {
  ADAPTATION_TRIGGER_AURA_ID,
  analyzeBurstLedger,
  analyzePlayerCCAndTrinket,
  computeOwnerPositionEvents,
  computePressureWindows,
  DEFENSIVE_TAGS,
  detectHealingGaps,
  detectPanicDefensives,
  dmgSpikeWindowsOf,
  extractMajorCooldowns,
  type IDRInfo,
  isBurstConverted,
  isHealerSpec,
  isMeleeSpec,
  POSITION_MISTAKES,
  pvpTrinketUses,
  reconstructDispelSummary,
  reconstructEnemyCDTimeline,
  stayedInHadRealCost,
  trinketSpellIds,
} from "@gladlog/analysis";
import { CombatUnitReaction } from "@gladlog/parser-compat";

import { type Language, translate } from "../../../../shared/i18n";
import { SPEC_NAMES_ZH } from "../data/specNames";
import { analysedEndSeconds, deathOutsideAnalysedRound } from "./analysedSpan";
import { resolveOwner } from "./analysisInput";
import { burstDangerLabel, dispelPriorityLabel, drChip } from "./enumLabels";
import { toLegacySafe } from "./legacySource";
import { spellNoPressText } from "./phraseText";
import { langMemoKey, sourceMemo } from "./sourceMemo";
import { withBacklashSuffix } from "./spellLabel";
import { shortUnitName } from "./teamSide";
import type { ReportSource } from "./types";

export type KeyMomentKind =
  | "death"
  | "burst-band"
  | "defensive"
  | "dispel"
  | "cc"
  | "heal-gap"
  | "position";

export interface KeyMoment {
  /** Relative seconds (from combat start). */
  t: number;
  /** burst-band only: end of the band interval. */
  toT?: number;
  kind: KeyMomentKind;
  /** Two moment levels (P0-2): major = deaths / burst bands (full pill),
   * minor = defensives / dispels / CC (small text rows, consecutive same-kind
   * entries can fold). Finding cards are always major. */
  weight: "major" | "minor";
  side: "friendly" | "enemy";
  title: string;
  detail?: string;
  /** The moment is after the analysed end of the round (pipeline T507, user
   * ruling R137: event cards list every logged entry and mark those after
   * the cut — `analysedSpan`). */
  afterAnalysedEnd?: true;
  /** Language-independent identity of the moment (T382-2, the findingKey
   * rule): kind + the source fact's own ids and log time, never a translated
   * title — the axis keys its rows (and their expanded segments) by it, so a
   * row keeps its key across an en / zh render. */
  id: string;
  /** defensive only (#10 T5): raw spell id, used to join with panic detection;
   * left unset for non-defensive kinds. */
  spellId?: string;
  unitNames: string[];
  /** Seek target in seconds (= t), the replay seek contract. */
  jumpT: number;
}

const MAJOR_KINDS: ReadonlySet<KeyMomentKind> = new Set([
  "death",
  "burst-band",
]);

const CC_MIN_S = 3;

/** DR-level suffix for cc details (#10 T2). The level is analysis's
 * (`IDRInfo.level`); its wording goes through the dictionary (`drChip`, T382:
 * en keeps analysis's DR_LEVEL_LABEL, zh 递减 50%). "Full" (not yet
 * diminished) gets no suffix — it holds for the vast majority of first CC
 * applications, so labelling each one "full duration" is noise. */
const drSuffix = (drInfo: IDRInfo | null, lang: Language): string =>
  drInfo && drInfo.level !== "Full" ? ` · ${drChip(lang, drInfo.level)}` : "";

/**
 * Key-moment axis data (spec: 2026-07-18-ai-analysis-key-moment-axis-design).
 * Six event kinds (heal-gap added by #10 T3); every predicate is reused from
 * analysis. Each kind has its own try/catch so one failing kind does not take
 * the rest down.
 */
function deriveKeyMomentsUncached(
  source: ReportSource,
  ownerId: string | undefined,
  lang: Language,
): KeyMoment[] {
  const out: Array<Omit<KeyMoment, "weight">> = [];
  let legacy: ReturnType<typeof toLegacySafe>;
  try {
    legacy = toLegacySafe(source);
  } catch {
    return [];
  }
  const start = legacy.startTime;
  const rel = (ms: number) => (ms - start) / 1000;
  const units = Object.values(legacy.units);
  const players = units.filter((u) => u.info);
  const friends = players.filter(
    (u) => u.reaction === CombatUnitReaction.Friendly,
  );
  const enemies = players.filter(
    (u) => u.reaction !== CombatUnitReaction.Friendly,
  );
  const petsOf = (side: typeof friends) => {
    const ids = new Set(side.map((u) => u.id));
    return units.filter((u) => u.ownerId && ids.has(u.ownerId));
  };
  const friendlyPets = petsOf(friends);
  const enemyPets = petsOf(enemies);
  // Owner: the explicit POV override first, then the SAME predicate the AI
  // panel and the pro comparison use (`resolveOwner`: playerId matched
  // against a Friendly unit, falling back to the friendly healer), then the
  // first friendly as the last resort. Used to be an inline chain (#10
  // residual, consolidated 2026-09-02; S2 605-file parity probe: the two
  // chains picked the same unit on all 1,270 rounds — every archive round
  // resolves its playerId to a Friendly unit with COMBATANT_INFO, so the
  // healer fallback and friends[0] never had to decide).
  const owner =
    (ownerId ? players.find((u) => u.id === ownerId) : undefined) ??
    resolveOwner(legacy) ??
    friends[0];
  // The positioning block (below) reuses these three — the same
  // "capture opportunistically, do not recompute" pattern as deepDive.ts:411.
  let enemyTl: ReturnType<typeof reconstructEnemyCDTimeline> | null = null;
  let ownerCds: ReturnType<typeof extractMajorCooldowns> | undefined;
  let ownerCcSummary: ReturnType<typeof analyzePlayerCCAndTrinket> | undefined;

  // death
  try {
    for (const u of players) {
      for (const d of u.deathRecords ?? []) {
        const side =
          u.reaction === CombatUnitReaction.Friendly ? "friendly" : "enemy";
        out.push({
          id: `death:${u.id}:${d.timestamp}`,
          t: rel(d.timestamp),
          kind: "death",
          side,
          title: translate(
            lang,
            side === "friendly"
              ? "report.keyMoment.died"
              : "report.keyMoment.kill",
          ),
          unitNames: [u.name],
          jumpT: rel(d.timestamp),
        });
      }
    }
  } catch {
    /* one failing kind must not take the rest down */
  }

  // burst-band: our side = the owner's burst ledger (isBurstConverted is the
  // single source for the "converted" flag)
  try {
    if (owner && !isHealerSpec(owner.spec)) {
      const allies = friends.filter((u) => u.id !== owner.id);
      for (const b of analyzeBurstLedger(owner, allies, enemies, legacy)) {
        const t = b.dominantTarget;
        const converted = t !== null && isBurstConverted(t);
        out.push({
          id: `burst-band:friendly:${owner.id}:${b.fromSeconds}`,
          t: b.fromSeconds,
          toT: b.toSeconds,
          kind: "burst-band",
          side: "friendly",
          title: translate(
            lang,
            converted
              ? "report.keyMoment.burstConverted"
              : "report.keyMoment.burstUnconverted",
          ),
          detail: t
            ? `${(t.damage / 1_000_000).toFixed(2)}M → ${shortUnitName(t.unitName)}`
            : undefined,
          unitNames: [owner.name, ...(t ? [t.unitName] : [])],
          jumpT: b.fromSeconds,
        });
      }
    }
  } catch {
    /* as above */
  }
  // burst-band: enemy side = aligned burst windows (same predicate as
  // [OFFENSIVE WINDOW])
  try {
    enemyTl = reconstructEnemyCDTimeline(enemies, legacy, owner, friends);
    for (const w of enemyTl.alignedBurstWindows) {
      out.push({
        id: `burst-band:enemy:${w.fromSeconds}`,
        t: w.fromSeconds,
        // where the log shows it end: a buff running past the round's end
        // drew the band over seconds after it (T237, codex 80-PIPE-234-B212)
        toT: w.observedToSeconds ?? w.toSeconds,
        kind: "burst-band",
        side: "enemy",
        title: translate(lang, "report.keyMoment.enemyBurst"),
        detail: enemyBurstDetail(w.activeCDs, lang),
        unitNames: [...new Set(w.activeCDs.map((c) => c.playerName))],
        jumpT: w.fromSeconds,
      });
    }
  } catch {
    /* as above */
  }

  // defensive: our big defensive CD casts (Defensive/External and not
  // throughput) + trinket uses.
  // Panic usage (#10 T5): gate predicates are the spec — consume analysis's
  // detectPanicDefensives directly (the same judgement as the def_used rows in
  // the death review), align it entry by entry with the cd.casts that function
  // already computed, keyed on (spellId, ~cast second, caster name), and append
  // the hint to detail.
  try {
    const panics = detectPanicDefensives(friends, enemies, legacy);
    for (const u of friends) {
      const cds = extractMajorCooldowns(u, legacy);
      if (u === owner) ownerCds = cds;
      for (const cd of cds) {
        if (!DEFENSIVE_TAGS.has(cd.tag) || cd.isThroughput) continue;
        for (const cast of cd.casts) {
          const isPanic = panics.some(
            (p) =>
              p.spellId === cd.spellId &&
              p.casterName === u.name &&
              Math.abs(p.timeSeconds - cast.timeSeconds) < 1,
          );
          out.push({
            id: `defensive:${u.id}:${cd.spellId}:${cast.timeSeconds}`,
            t: cast.timeSeconds,
            kind: "defensive",
            side: "friendly",
            title: cd.spellName,
            detail:
              [
                cast.timingLabel,
                isPanic
                  ? translate(lang, "report.keyMoment.panicUse")
                  : undefined,
              ]
                .filter(Boolean)
                .join(" · ") || undefined,
            spellId: cd.spellId,
            unitNames: [u.name],
            jumpT: cast.timeSeconds,
          });
        }
      }
      // the PvP trinket's uses as the prompt reads them (`pvpTrinketUses`):
      // the Medallion, and Adaptation — which logs no cast, only its
      // self-aura (round1+2, 13g #3 follow-up: Adaptation never showed)
      for (const use of pvpTrinketUses(u)) {
        out.push({
          id: `trinket:${u.id}:${use.kind}:${use.atMs}`,
          t: rel(use.atMs),
          kind: "defensive",
          side: "friendly",
          title: translate(lang, "report.keyMoment.trinket"),
          spellId:
            use.kind === "adaptation"
              ? ADAPTATION_TRIGGER_AURA_ID
              : trinketSpellIds[0],
          unitNames: [u.name],
          jumpT: rel(use.atMs),
        });
      }
    }
  } catch {
    /* as above */
  }

  // dispel: Critical/High (same measure as F163)
  try {
    const ds = reconstructDispelSummary(
      friends,
      enemies,
      legacy,
      friendlyPets,
      enemyPets,
    );
    for (const e of [...ds.allyCleanse, ...ds.ourPurges]) {
      if (e.priority !== "Critical" && e.priority !== "High") continue;
      out.push({
        id: `dispel:${e.sourceName}:${e.dispelSpellId}:${e.targetName}:${e.removedSpellId}:${e.timeSeconds}`,
        t: e.timeSeconds,
        kind: "dispel",
        side: "friendly",
        title: `${e.dispelSpellName}(${dispelPriorityLabel(lang, e.priority)})`,
        detail: translate(lang, "report.keyMoment.dispelled", {
          spell: e.removedSpellName,
        }),
        unitNames: [e.sourceName, e.targetName],
        jumpT: e.timeSeconds,
      });
    }
  } catch {
    /* as above */
  }

  // cc: CC on our side (≥3s or it forced a trinket); successful CC we landed
  // (≥3s or the target was a healer)
  try {
    for (const u of friends) {
      const s = analyzePlayerCCAndTrinket(u, enemies, legacy, enemyPets);
      if (u === owner) ownerCcSummary = s;
      for (const cc of s.ccInstances) {
        if (cc.durationSeconds < CC_MIN_S && cc.trinketState !== "used")
          continue;
        out.push({
          id: `cc:taken:${u.id}:${cc.sourceId}:${cc.spellId}:${cc.atSeconds}`,
          t: cc.atSeconds,
          kind: "cc",
          side: "enemy",
          // a dispel backlash's silence says so, as every other view's name
          // does (`withBacklashSuffix`, ruling 12-05; codex 85-tk-L9-T491-2 #4)
          title: translate(lang, "report.keyMoment.ccTaken", {
            spell: withBacklashSuffix(cc.spellId, cc.spellName, lang),
          }),
          detail: `${cc.durationSeconds.toFixed(0)}s${
            cc.trinketState === "used"
              ? translate(lang, "report.keyMoment.trinketedOut")
              : ""
          }${drSuffix(cc.drInfo, lang)}`,
          // Both caster and victim go into unitNames so the replay can
          // highlight the enemy caster too
          unitNames: [cc.sourceName, u.name],
          jumpT: cc.atSeconds,
        });
      }
    }
    for (const e of enemies) {
      const s = analyzePlayerCCAndTrinket(e, friends, legacy, friendlyPets);
      for (const cc of s.ccInstances) {
        if (cc.durationSeconds < CC_MIN_S && !isHealerSpec(e.spec)) continue;
        out.push({
          id: `cc:landed:${e.id}:${cc.sourceId}:${cc.spellId}:${cc.atSeconds}`,
          t: cc.atSeconds,
          kind: "cc",
          side: "friendly",
          title: translate(lang, "report.keyMoment.ccLanded", {
            spell: withBacklashSuffix(cc.spellId, cc.spellName, lang),
          }),
          detail: `${cc.durationSeconds.toFixed(0)}s → ${shortUnitName(e.name)}${drSuffix(cc.drInfo, lang)}`,
          unitNames: [cc.sourceName, e.name],
          jumpT: cc.atSeconds,
        });
      }
    }
  } catch {
    /* as above */
  }

  // heal-gap: healing gaps (when the owner is a healer) — same gate predicate
  // detectHealingGaps, sharing one detector with healerMetrics's
  // healingGapSeconds/Count (#10 T3).
  try {
    if (owner && isHealerSpec(owner.spec)) {
      for (const g of detectHealingGaps(owner, friends, enemies, legacy)) {
        out.push({
          id: `heal-gap:${owner.id}:${g.fromSeconds}`,
          t: g.fromSeconds,
          toT: g.toSeconds,
          kind: "heal-gap",
          side: "friendly",
          title: translate(lang, "report.keyMoment.healGap", {
            s: g.durationSeconds.toFixed(1),
          }),
          detail: healGapDetail(g, lang),
          unitNames: [owner.name],
          jumpT: g.fromSeconds,
        });
      }
    }
  } catch {
    /* as above */
  }

  // position: positioning mistakes (#10 T4) — only the three genuine mistake
  // types reach the axis, sharing the predicate with hasCoachableSignal in
  // deepDive.ts: KITED/SPLIT_PUSH/HEALER_TRAINED are not mistakes (they may be
  // correct calls or unsalvageable), and STAYED_IN only reaches the axis when
  // stayedInHadRealCost proves a real HP cost was paid — not the "HP 100%→98%
  // also counts as a mistake" noise.
  if (owner && enemyTl) {
    try {
      // Confirmed by an agy review: ownerCds/ownerCcSummary are captured
      // opportunistically, not guaranteed — if a teammate ordered before the
      // owner in `friends` makes the defensive/cc block throw, the loop aborts
      // before reaching the owner and both variables stay undefined forever.
      // Fall back to computing the owner's own copy here rather than depending
      // on whether the earlier blocks got as far as the owner.
      const posEvents = computeOwnerPositionEvents({
        owner,
        enemies,
        combat: legacy,
        burstWindows: enemyTl.alignedBurstWindows,
        ownerCooldowns: ownerCds ?? extractMajorCooldowns(owner, legacy),
        ownerCCSummary:
          ownerCcSummary ??
          analyzePlayerCCAndTrinket(owner, enemies, legacy, enemyPets),
        isHealer: isHealerSpec(owner.spec),
        ownerIsMelee: isMeleeSpec(owner.spec),
        friends,
        spikeWindows: dmgSpikeWindowsOf(
          computePressureWindows(friends, legacy),
        ),
      });
      for (const e of posEvents) {
        // Single-source whitelist (analysis's POSITION_MISTAKES, the same one
        // deepDive.ts uses) — KITED/SPLIT_PUSH/HEALER_TRAINED are not
        // "mistakes" and never reach the axis. STAYED_IN adds one further gate
        // on top: stayedInHadRealCost (only counts if a real HP cost was paid).
        if (!POSITION_MISTAKES.has(e.type)) continue;
        if (
          e.type === "STAYED_IN" &&
          !stayedInHadRealCost(e.ownerHpMinPct, e.ownerHpStartPct)
        ) {
          continue;
        }
        const title = translate(
          lang,
          e.type === "STAYED_IN"
            ? "report.keyMoment.stayedIn"
            : e.type === "MISSED_PUSH"
              ? "report.keyMoment.missedPush"
              : "report.keyMoment.outOfRange",
        );
        const detail =
          e.type === "STAYED_IN"
            ? translate(lang, "report.keyMoment.stayedInDetail", {
                from: `${e.startDistanceYards}`,
                to: `${e.endDistanceYards}`,
                enemy: shortUnitName(e.nearestEnemyName ?? ""),
                danger: e.dangerLabel
                  ? translate(lang, "report.keyMoment.danger", {
                      label: burstDangerLabel(lang, e.dangerLabel),
                    })
                  : "",
                // the true trough, as the prompt prints it (codex R6C-01 #4)
                hp:
                  e.ownerHpStartPct != null &&
                  (e.ownerHpLowPct ?? e.ownerHpMinPct) != null
                    ? ` · HP ${e.ownerHpStartPct}%→${e.ownerHpLowPct ?? e.ownerHpMinPct}%`
                    : "",
              })
            : e.type === "MISSED_PUSH"
              ? translate(lang, "report.keyMoment.missedPushDetail", {
                  yd: `${e.startDistanceYards}`,
                })
              : translate(lang, "report.keyMoment.outOfRangeDetail", {
                  spell: e.spellName ?? "",
                  yd: `${e.startDistanceYards}`,
                });
        out.push({
          id: `position:${owner.id}:${e.type}:${e.atSeconds}`,
          t: e.atSeconds,
          toT: e.toSeconds,
          kind: "position",
          side: "friendly",
          title,
          detail,
          unitNames: [owner.name],
          jumpT: e.atSeconds,
        });
      }
    } catch {
      /* positioning analysis needs advanced logging / geometry; without it this
         kind is simply absent */
    }
  }

  const analysedEndS = analysedEndSeconds(source);
  const outsideDeath = deathOutsideAnalysedRound(source);
  const deathsOutside = new Set<string>();
  if (analysedEndS !== undefined)
    for (const u of Object.values(legacy.units))
      for (const d of u.deathRecords ?? [])
        if (outsideDeath(u.id, d.timestamp))
          // the death moment's own id, by unit id: a summon of the same
          // name is another unit (T507 review -2 #4)
          deathsOutside.add(`death:${u.id}:${d.timestamp}`);
  return uniqueMomentIds(
    out
      .map((m): KeyMoment => ({
        ...m,
        weight: MAJOR_KINDS.has(m.kind) ? "major" : "minor",
        ...(analysedEndS !== undefined &&
        (m.t > analysedEndS ||
          // a death of the end's own millisecond that the cut left out
          (m.kind === "death" && deathsOutside.has(m.id)))
          ? { afterAnalysedEnd: true as const }
          : {}),
      }))
      .sort((a, b) => a.t - b.t),
  );
}

/** Two moments can share every fact the id is built from — one Greater Purge
 * removing two copies of a buff (two casters, two SPELL_DISPEL rows) in one
 * ms (codex 85-claude-b-T382-2 #1). The repeat gets `#n` by its order, which
 * the derivation fixes (the sort is stable, the producers' order is the log's)
 * and which does not depend on the language. */
export function uniqueMomentIds(ms: KeyMoment[]): KeyMoment[] {
  const seen = new Map<string, number>();
  return ms.map((m) => {
    const n = seen.get(m.id) ?? 0;
    seen.set(m.id, n + 1);
    return n ? { ...m, id: `${m.id}#${n}` } : m;
  });
}

/** deriveKeyMomentsUncached, kept per source object and owner across mounts (see
 * sourceMemo.ts). */
/** An enemy burst band's detail: its cooldowns joined by ` + `, an
 * aura-only occurrence's `(no press)` worded (T390; en keeps the analysis
 * string byte for byte). */
export function enemyBurstDetail(
  cds: ReadonlyArray<{ spellName: string }>,
  lang: Language,
): string {
  return cds
    .map((c) =>
      spellNoPressText(c.spellName, (key, params) =>
        translate(lang, key, params),
      ),
    )
    .join(" + ");
}

/** A heal gap's detail: the most damaged unit's spec (zh through
 * SPEC_NAMES_ZH, T390; none when the log named none), name and damage
 * taken. */
export function healGapDetail(
  g: {
    mostDamagedSpec: string;
    mostDamagedName: string;
    mostDamagedAmount: number;
  },
  lang: Language,
): string {
  const name = shortUnitName(g.mostDamagedName);
  const k = Math.round(g.mostDamagedAmount / 1000);
  // a spec the log never named (`Unknown`, ``) is left out in both
  // languages (user ruling 2026-11-30, codex T390-1 #1)
  if (!Object.hasOwn(SPEC_NAMES_ZH, g.mostDamagedSpec))
    return translate(lang, "report.keyMoment.healGapDetailNoSpec", { name, k });
  return translate(lang, "report.keyMoment.healGapDetail", {
    spec: lang === "zh" ? SPEC_NAMES_ZH[g.mostDamagedSpec]! : g.mostDamagedSpec,
    name,
    k,
  });
}

export function deriveKeyMoments(
  source: ReportSource,
  ownerId?: string,
  lang: Language = "zh",
): ReturnType<typeof deriveKeyMomentsUncached> {
  return sourceMemo(
    source,
    langMemoKey(`deriveKeyMoments:${ownerId ?? ""}`, lang),
    () => deriveKeyMomentsUncached(source, ownerId, lang),
  );
}
