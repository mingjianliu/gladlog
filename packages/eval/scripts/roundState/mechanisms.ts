import { createHash } from "node:crypto";

import { effectiveCooldownSeconds } from "@gladlog/analysis/src/data/spellEffectData";
import { isButtonPress } from "@gladlog/analysis/src/utils/castCommitSpans";
import { successfulCooldownPressRows } from "@gladlog/analysis/src/utils/cooldownLifecycle";
import {
  CD_INSTANT_SLACK_S,
  cdIsProcOnly,
  chargeStateAt,
  cooldownEntryExactAt,
  cooldownViewBefore,
  lockCastsOf,
  playerTalentIdSets,
  unitCooldownEntry,
  unitCooldownLedger,
} from "@gladlog/analysis/src/utils/cooldowns";
import { parseRawTimestamp } from "@gladlog/analysis/src/utils/rawStreams";
import {
  isResyncBatchAt,
  lowerBound,
} from "@gladlog/analysis/src/utils/resyncBatch";
import {
  isLoadoutFullyResolved,
  talentsOf,
} from "@gladlog/analysis/src/utils/talents";
import {
  type AtomicArenaCombat,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";

import type { IContext } from "../verify/rounds";
import { evidence } from "./confidence";

const MIN_COOLDOWN_S = 8;
const EXPOSURE_MS = 6000;
const MAX_FEATURES_PER_CELL = 5;
const MIN_TRAIN_PER_ARM = 8;
const MIN_HOLDOUT_PER_ARM = 5;
const MIN_EFFECT = 0.1;
const MIN_ARC_SUPPORT = 2;
const CD_SLACK_MS = Math.round(CD_INSTANT_SLACK_S * 1000);

type IntervalState = "control" | "explained" | "unexplained" | "ambiguous";

export interface MechanismRow {
  ref: string;
  archive: string;
  round: string;
  actor: string;
  spec: string;
  build: string | null;
  spell: string;
  name: string;
  capacity: number;
  fromMs: number;
  toMs: number;
  fromLine: number | null;
  toLine: number | null;
  staticMs: number;
  modeledRemainingMs: number | null;
  state: IntervalState;
  reason: string;
  /** Space-bounded feature tokens; full references are reconstructed on export. */
  features: string[] | null;
}

type EventFeature = { key: string; ref: string; atMs: number };

const featureKey = (token: string) => token.split("@", 1)[0]!;

export function mechanismFold(actor: string): "train" | "holdout" {
  return createHash("sha256").update(actor).digest()[0]! < 171
    ? "train"
    : "holdout";
}

const archiveBuilds = new Map<string, string | null>();
function roundBuild(c: IContext): string | null {
  if (archiveBuilds.has(c.archive)) return archiveBuilds.get(c.archive) ?? null;
  const builds = new Set<string>();
  for (const line of c.fileLines()) {
    if (line.includes("COMBAT_LOG_VERSION")) {
      const build = /\bBUILD_VERSION,"?(\d+(?:\.\d+)+)/.exec(line)?.[1];
      if (build) builds.add(build);
      if (builds.size > 1) break;
    }
  }
  // An archive with version transitions needs a trustworthy per-round header.
  // Do not infer the patch from the archive's directory or its mtime.
  const build =
    builds.size === 1 ? (builds.values().next().value ?? null) : null;
  archiveBuilds.set(c.archive, build);
  return build;
}

// An entire common exposure window can be invisible in this interval.
export function roundGaps(
  c: Pick<IContext, "rawLines" | "start" | "roundEndAt">,
): Array<[number, number]> {
  const gaps: Array<[number, number]> = [];
  let prior: number | null = null;
  for (const line of c.rawLines) {
    const cut = line.indexOf("  ");
    if (cut < 0) continue;
    const at = parseRawTimestamp(line.slice(0, cut));
    if (at === null || at < c.start || at > c.roundEndAt) continue;
    if (prior !== null && at - prior >= EXPOSURE_MS) gaps.push([prior, at]);
    prior = Math.max(prior ?? at, at);
  }
  return gaps;
}

function strictPresses(unit: ICombatUnit, c: IContext) {
  return successfulCooldownPressRows(unit, c.start, c.roundEndAt).filter(
    (row) =>
      isButtonPress(row.spellId) &&
      !isResyncBatchAt(unit, row.logLine.timestamp),
  );
}

function eventFeatures(
  c: IContext,
  unit: ICombatUnit,
  presses: ReturnType<typeof strictPresses>,
): EventFeature[] {
  const rows: EventFeature[] = [];
  const record = (key: string, atMs: number, line: number | undefined) =>
    rows.push({ key, atMs, ref: `${atMs - c.start}ms:L${line ?? "?"}` });
  for (const row of presses) {
    record("cast:" + row.spellId, row.timestamp, row.logLine.lineIndex);
  }
  for (const row of unit.auraEvents) {
    if (row.destUnitId !== unit.id || row.srcUnitId !== unit.id) continue;
    const event = row.logLine.event;
    const kind =
      event === LogEvent.SPELL_AURA_APPLIED ||
      event === LogEvent.SPELL_AURA_REFRESH
        ? "aura"
        : event === LogEvent.SPELL_AURA_REMOVED
          ? "aura-end"
          : null;
    if (kind && !isResyncBatchAt(unit, row.timestamp))
      record(kind + ":" + row.spellId, row.timestamp, row.logLine.lineIndex);
  }
  for (const row of unit.actionOut) {
    if (row.srcUnitId !== unit.id) continue;
    if (row.logLine.event === LogEvent.SPELL_INTERRUPT)
      record("interrupt:" + row.spellId, row.timestamp, row.logLine.lineIndex);
    if (row.logLine.event === LogEvent.SPELL_DISPEL)
      record("dispel:" + row.spellId, row.timestamp, row.logLine.lineIndex);
  }
  return rows.sort((a, b) => a.atMs - b.atMs);
}

const collectedByRound = new WeakMap<AtomicArenaCombat, MechanismRow[]>();

/** One capture can contain multiple owner viewpoints of the same round. The
 * features are owner-independent; discovery also deduplicates serialized rows. */
export function collectMechanisms(c: IContext): MechanismRow[] {
  const combat = c.legacy as AtomicArenaCombat;
  const cached = collectedByRound.get(combat);
  if (cached) return cached;
  const build = roundBuild(c);
  const gaps = roundGaps(c);
  const rows: MechanismRow[] = [];
  for (const unit of c.players as ICombatUnit[]) {
    if (!unit.id.startsWith("Player-") || !unit.info || Number(unit.spec) <= 0)
      continue;
    const presses = strictPresses(unit, c);
    const pressesAt = new Map(
      presses.map((p) => [`${p.spellId}|${p.logLine.timestamp}`, p]),
    );
    const castCounts = new Map<string, number>();
    for (const p of presses)
      castCounts.set(p.spellId, (castCounts.get(p.spellId) ?? 0) + 1);

    const entries = new Map(
      unitCooldownLedger(unit, combat).map((cd) => [cd.spellId, cd]),
    );
    // Include real repeated DB2 cooldown buttons beyond the major roster.
    for (const [id, count] of castCounts) {
      if (
        count < 2 ||
        entries.has(id) ||
        (effectiveCooldownSeconds(id) ?? 0) < MIN_COOLDOWN_S
      )
        continue;
      const entry = unitCooldownEntry(unit, combat, id);
      if (entry) entries.set(entry.spellId, entry);
    }
    const loadout = talentsOf(unit);
    const talentSets = playerTalentIdSets(unit);
    const known =
      !!loadout?.some((talent) => !!talent?.count) &&
      isLoadoutFullyResolved(Number(unit.spec), loadout);
    const talents: string[] = [];
    if (known) {
      for (const [id, rank] of talentSets.talentRanks ?? [])
        talents.push(`talent:${id}:rank${rank}`);
      for (const id of talentSets.pvpTalentIds)
        talents.push(`pvp-talent:${id}`);
    }
    const events = known ? eventFeatures(c, unit, presses) : [];
    const times = events.map((e) => e.atMs);
    for (const entry of entries.values()) {
      if (
        cdIsProcOnly(entry) ||
        entry.cooldownSeconds < MIN_COOLDOWN_S ||
        !Number.isFinite(entry.cooldownSeconds)
      )
        continue;
      const casts = [...entry.casts].sort(
        (a, b) => a.timeSeconds - b.timeSeconds,
      );
      if (casts.length < 2) continue;
      const capacity = Math.max(1, entry.charges ?? 1);
      const spent = lockCastsOf(entry).filter(
        (cast) =>
          !cast.unreleased && !cast.freeRecast && !cast.bonusChargeSpent,
      );
      for (let i = 1; i < casts.length; i++) {
        const from = casts[i - 1]!;
        const to = casts[i]!;
        const fromMs = Math.round(from.timeSeconds * 1000);
        const toMs = Math.round(to.timeSeconds * 1000);
        const fromRow = pressesAt.get(
          `${from.pressedId ?? entry.spellId}|${c.start + fromMs}`,
        );
        const toRow = pressesAt.get(
          `${to.pressedId ?? entry.spellId}|${c.start + toMs}`,
        );
        if (!fromRow || !toRow || fromMs >= toMs) continue;
        const staticMs = Math.round(entry.cooldownSeconds * 1000);
        // The timestamp is exact, but the availability view cannot consume the
        // recast itself or credit a give-back it earned.
        const cutoff = (toMs - 1) / 1000;
        const past = spent.filter((cast) => cast.timeSeconds <= cutoff);
        const stat = chargeStateAt(
          past.map((cast) => cast.timeSeconds),
          entry.cooldownSeconds,
          capacity,
          cutoff,
        );
        const staticShort =
          stat.charges === 0 &&
          (stat.nextRecharge - cutoff) * 1000 > CD_SLACK_MS;
        const exact =
          staticShort && known
            ? cooldownEntryExactAt(
                cooldownViewBefore(entry, toMs / 1000),
                cutoff,
                { pressesBefore: true },
              )
            : undefined;
        const modeledRemainingMs = exact
          ? Math.round(exact.remainingS * 1000)
          : null;
        let state: IntervalState = "control";
        let reason = "static charge was already in hand";
        if (
          !known ||
          from.timedAtLatest ||
          to.timedAtLatest ||
          past.some((cast) => cast.timedAtLatest) ||
          gaps.some(
            ([left, right]) =>
              c.start + fromMs < right && c.start + toMs > left,
          )
        ) {
          state = "ambiguous";
          reason =
            "unresolved loadout or an undated cast or archive gap in the history";
        } else if (from.unreleased || to.unreleased) {
          state = "ambiguous";
          reason = "cast was not released";
        } else if (
          from.freeRecast ||
          to.freeRecast ||
          from.bonusChargeSpent ||
          to.bonusChargeSpent
        ) {
          state = "explained";
          reason = "recognized free recast or bonus charge";
        } else if (staticShort) {
          if (modeledRemainingMs === null) {
            state = "ambiguous";
            reason = "known cooldown cannot be replayed exactly";
          } else if (modeledRemainingMs === 0) {
            state = "explained";
            reason =
              "existing dynamic cooldown or charge model permits this recast";
          } else if (modeledRemainingMs <= CD_SLACK_MS) {
            state = "ambiguous";
            reason = "within the shared cooldown clock tolerance";
          } else {
            state = "unexplained";
            reason = "recast precedes both the static and known dynamic return";
          }
        }
        const featureStart = c.start + fromMs;
        const featureEnd = featureStart + EXPOSURE_MS;
        const exposure = new Map(talents.map((key) => [key, key]));
        let count = 0;
        for (
          let j = lowerBound(times, featureStart + 1);
          j < events.length && events[j]!.atMs < featureEnd;
          j++
        ) {
          const { key, ref } = events[j]!;
          if (
            key.endsWith(":" + toRow.spellId) ||
            key.endsWith(":" + fromRow.spellId)
          )
            continue;
          if (key.startsWith("cast:")) count++;
          if (!exposure.has(key)) exposure.set(key, key + "@" + ref);
        }
        if (count >= 4) exposure.set("activity:4-casts", "activity:4-casts");
        rows.push({
          ref: `${c.roundKey}|${unit.id}|${entry.spellId}|${fromMs}-${toMs}ms`,
          archive: c.archive,
          round: c.roundKey,
          actor: unit.id,
          spec: unit.spec,
          build,
          spell: entry.spellId,
          name: entry.spellName,
          capacity,
          fromMs,
          toMs,
          fromLine: fromRow.logLine.lineIndex ?? null,
          toLine: toRow.logLine.lineIndex ?? null,
          staticMs,
          modeledRemainingMs,
          state,
          reason,
          features:
            (state === "control" || state === "unexplained") &&
            toMs - fromMs > EXPOSURE_MS
              ? [...exposure.values()]
              : null,
        });
      }
    }
  }
  collectedByRound.set(combat, rows);
  return rows;
}

function uniqueRows(rows: readonly MechanismRow[]) {
  const unique = new Map<string, MechanismRow | null>();
  for (const row of rows) {
    const previous = unique.get(row.ref);
    if (previous === undefined) unique.set(row.ref, row);
    else if (
      previous !== null &&
      (previous.state !== row.state ||
        previous.build !== row.build ||
        previous.staticMs !== row.staticMs ||
        previous.modeledRemainingMs !== row.modeledRemainingMs)
    )
      unique.set(row.ref, null);
  }
  return [...unique.values()].filter(
    (row): row is MechanismRow => row !== null,
  );
}

function cellsBy(
  rows: readonly MechanismRow[],
  keyOf: (row: MechanismRow) => string,
) {
  const cells = new Map<string, MechanismRow[]>();
  for (const row of rows) {
    const key = keyOf(row);
    const cell = cells.get(key);
    if (cell) cell.push(row);
    else cells.set(key, [row]);
  }
  return cells;
}

function rates(rows: readonly MechanismRow[]) {
  const actors = cellsBy(rows, (r) => r.actor);
  const positives = rows.filter((r) => r.state === "unexplained");
  const actorRate = actors.size
    ? [...actors.values()].reduce(
        (total, own) =>
          total +
          own.filter((r) => r.state === "unexplained").length / own.length,
        0,
      ) / actors.size
    : 0;
  return {
    n: rows.length,
    actors: actors.size,
    archives: new Set(rows.map((r) => r.archive)).size,
    positive: positives.length,
    positiveActors: new Set(positives.map((r) => r.actor)).size,
    positiveArchives: new Set(positives.map((r) => r.archive)).size,
    rate: actorRate,
  };
}

function supported(
  a: ReturnType<typeof rates>,
  b: ReturnType<typeof rates>,
  n: number,
) {
  return (
    a.n >= n &&
    b.n >= n &&
    a.actors >= 2 &&
    b.actors >= 2 &&
    a.archives >= MIN_ARC_SUPPORT &&
    b.archives >= MIN_ARC_SUPPORT
  );
}

function contrasts(rows: readonly MechanismRow[], feature: string) {
  const on: MechanismRow[] = [];
  const off: MechanismRow[] = [];
  for (const row of rows) {
    if (row.features?.some((item) => featureKey(item) === feature))
      on.push(row);
    else off.push(row);
  }
  const exposed = rates(on);
  const unexposed = rates(off);
  const byExposedActor = cellsBy(on, (r) => r.actor);
  const byUnexposedActor = cellsBy(off, (r) => r.actor);
  const withinActor = [...byExposedActor].flatMap(([actor, held]) => {
    const control = byUnexposedActor.get(actor);
    return control ? [rates(held).rate - rates(control).rate] : [];
  });
  return {
    exposed,
    unexposed,
    difference: exposed.rate - unexposed.rate,
    withinActor: {
      matchedActors: withinActor.length,
      difference: withinActor.length
        ? withinActor.reduce((sum, gap) => sum + gap, 0) / withinActor.length
        : null,
    },
  };
}

function featureRefs(rows: readonly MechanismRow[], id: string) {
  const examples = rows.flatMap((row) => {
    const hit =
      row.state === "unexplained" &&
      row.features?.find((f) => featureKey(f) === id);
    return hit ? [[row.ref, row.ref + "|" + hit]] : [];
  });
  return examples.slice(0, 8).flat();
}

function discoverAssociations(cells: Map<string, MechanismRow[]>) {
  const output = [];
  for (const [cell, rows] of cells) {
    const train = rows.filter((row) => mechanismFold(row.actor) === "train");
    const holdout = rows.filter(
      (row) => mechanismFold(row.actor) === "holdout",
    );
    if (train.length < 2 * MIN_TRAIN_PER_ARM) continue;
    const features = new Set(
      train.flatMap((row) =>
        row.state === "unexplained"
          ? (row.features?.map(featureKey) ?? [])
          : [],
      ),
    );
    const chosen = [...features]
      .map((key) => ({ key, train: contrasts(train, key) }))
      .filter(
        ({ train: t }) =>
          supported(t.exposed, t.unexposed, MIN_TRAIN_PER_ARM) &&
          t.exposed.positiveActors >= 2 &&
          t.exposed.positiveArchives >= MIN_ARC_SUPPORT &&
          t.difference >= MIN_EFFECT,
      )
      .sort(
        (a, b) =>
          b.train.difference - a.train.difference || a.key.localeCompare(b.key),
      )
      .slice(0, MAX_FEATURES_PER_CELL);
    for (const item of chosen) {
      const held = contrasts(holdout, item.key);
      const replicated =
        supported(held.exposed, held.unexposed, MIN_HOLDOUT_PER_ARM) &&
        held.exposed.positiveActors >= 2 &&
        held.exposed.positiveArchives >= MIN_ARC_SUPPORT &&
        held.difference >= MIN_EFFECT;
      const refs = [
        ...featureRefs(train, item.key),
        ...featureRefs(holdout, item.key),
      ];
      const first = rows[0]!;
      output.push({
        cell,
        spell: first.spell,
        name: first.name,
        spec: first.spec,
        build: first.build,
        feature: item.key,
        train: item.train,
        holdout: held,
        replicated,
        evidence: evidence(
          "hypothesis",
          "matched cooldown recast comparison",
          replicated
            ? "Enrichment replicated in character-held-out rows"
            : "Training lead with insufficient or inconsistent held-out support",
          refs,
        ),
      });
    }
  }
  return output;
}

function buildComparator(a: string, b: string) {
  return a.localeCompare(b, "en", { numeric: true });
}

function discoverBuildDrift(rows: readonly MechanismRow[]) {
  const output = [];
  const cells = cellsBy(
    rows.filter((r) => r.build !== null),
    (r) => `${r.spec}|${r.spell}|${r.capacity}`,
  );
  for (const [cell, values] of cells) {
    const builds = cellsBy(values, (r) => r.build!);
    const ordered = [...builds.keys()].sort(buildComparator);
    for (let i = 1; i < ordered.length; i++) {
      const older = ordered[i - 1]!;
      const newer = ordered[i]!;
      const old = builds.get(older)!;
      const next = builds.get(newer)!;
      const contrast = (fold: ReturnType<typeof mechanismFold>) => {
        const before = rates(
          old.filter((r) => mechanismFold(r.actor) === fold),
        );
        const after = rates(
          next.filter((r) => mechanismFold(r.actor) === fold),
        );
        return { before, after, difference: after.rate - before.rate };
      };
      const train = contrast("train");
      if (
        !supported(train.before, train.after, MIN_TRAIN_PER_ARM) ||
        Math.abs(train.difference) < MIN_EFFECT
      )
        continue;
      const holdout = contrast("holdout");
      const replicated =
        supported(holdout.before, holdout.after, MIN_HOLDOUT_PER_ARM) &&
        Math.sign(train.difference) * holdout.difference >= MIN_EFFECT;
      const refs = [old, next].flatMap((rs) =>
        ["train", "holdout"].flatMap((fold) =>
          rs
            .filter((r) => mechanismFold(r.actor) === fold)
            .sort(
              (a, b) =>
                Number(b.state === "unexplained") -
                Number(a.state === "unexplained"),
            )
            .slice(0, 3)
            .map((r) => r.ref),
        ),
      );
      output.push({
        cell,
        spell: values[0]!.spell,
        name: values[0]!.name,
        spec: values[0]!.spec,
        older,
        newer,
        train,
        holdout,
        replicated,
        evidence: evidence(
          "hypothesis",
          "observed client-build comparison",
          replicated
            ? "Residual recast rate shifted on both character splits"
            : "Build shift only in training or insufficient held-out coverage",
          refs,
        ),
      });
    }
  }
  return output;
}

export function discoverMechanisms(rows: ReturnType<typeof collectMechanisms>) {
  const unique = uniqueRows(rows);
  const eligible = unique.filter(
    (row) => row.state === "control" || row.state === "unexplained",
  );
  const associations = discoverAssociations(
    cellsBy(
      eligible.filter((row) => row.features !== null),
      (row) =>
        `${row.spec}|${row.spell}|${row.capacity}|${row.build ?? "unstated"}`,
    ),
  );
  const byFeature = new Map<string, typeof associations>();
  for (const lead of associations.filter((a) => a.replicated)) {
    const key = `${lead.spec}|${lead.build ?? "unstated"}|${lead.feature}`;
    const matching = byFeature.get(key);
    if (matching) matching.push(lead);
    else byFeature.set(key, [lead]);
  }
  const crossSpell = [...byFeature].flatMap(([key, hits]) => {
    const spells = [...new Set(hits.map((a) => a.spell))];
    return spells.length >= 2
      ? [
          {
            key,
            spells,
            evidence: evidence(
              "hypothesis",
              "repeatable feature across multiple cooldowns",
              "The same association replicated on multiple buttons; shared cause remains unverified",
              hits.flatMap((hit) => hit.evidence.refs),
            ),
          },
        ]
      : [];
  });
  const examples = unique
    .filter((r) => r.state === "unexplained")
    .slice(0, 25)
    .map((r) => ({
      spell: r.spell,
      name: r.name,
      elapsedMs: r.toMs - r.fromMs,
      staticMs: r.staticMs,
      modeledRemainingMs: r.modeledRemainingMs,
      evidence: evidence(
        "bounded",
        "two witnessed button presses",
        "Cooldown was usable by the second press; exact ready time and mechanism remain unknown",
        [r.ref + `|L${r.fromLine ?? "?"}->L${r.toLine ?? "?"}`],
      ),
    }));
  const train = eligible.filter((row) => mechanismFold(row.actor) === "train");
  const holdout = eligible.filter(
    (row) => mechanismFold(row.actor) === "holdout",
  );
  const states = { control: 0, explained: 0, unexplained: 0, ambiguous: 0 };
  for (const row of unique) states[row.state]++;
  return {
    summary: {
      inputRows: rows.length,
      uniqueRows: unique.length,
      rounds: new Set(unique.map((row) => row.round)).size,
      states,
      train: rates(train),
      holdout: rates(holdout),
      fixedExposureMs: EXPOSURE_MS,
      associationEligible: eligible.filter((row) => row.features !== null)
        .length,
      unknownBuild: unique.filter((row) => row.build === null).length,
      builds: Object.fromEntries(
        [...cellsBy(unique, (r) => r.build ?? "unstated")].map(
          ([build, rs]) => [build, rs.length],
        ),
      ),
      minCooldownS: MIN_COOLDOWN_S,
      withinClockSlackMs: CD_SLACK_MS,
    },
    hypotheses: associations,
    crossSpell,
    versionDrift: discoverBuildDrift(eligible),
    examples,
    limits: [
      "Case/control enrichment is descriptive among repeated logged buttons; a delayed or absent second press cannot date readiness.",
      "Only the common six-second prefix enters event comparisons. Shorter intervals remain in recast counts.",
      "Train and holdout characters are disjoint; controls are compared within specialization, spell, capacity and available client build. Unstated client builds may mix patches.",
      "Within-character paired rates are a sensitivity check when both exposures occur. Activity, rotation, loadout, uploader differences and correlated talents may confound.",
      "Replication is a descriptive screen. It does not establish a mechanism, a game rule, or a calibrated error rate.",
    ],
  };
}
