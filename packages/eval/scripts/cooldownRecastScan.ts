/**
 * cooldownRecastScan.ts — every cooldown the analysis reads OUTSIDE the
 * major-cooldown ledger, checked against the log (GH #124, 2026-10-20).
 *
 * `ledgerImpossibleCastScan.ts` covers the ledger (`extractMajorCooldowns`).
 * Interrupts, CC, dispels, gap closers, enemy cooldowns and the kill-window
 * readers ask `unitCooldownOf` instead — the talent-resolved static number,
 * with none of the ledger's per-press effects. This scan asks that function
 * the same question for every spell a player cast at least twice in a round:
 * a press with no charge back under that number (charges recharge one at a
 * time, `chargeImpossibleAt`; `CD_INSTANT_SLACK_S` of slack) was impossible
 * under the model — the modelled number is too LONG for that player.
 * The other direction rides along: per (spell, spec, cooldown) the smallest
 * recast ratio over many pairs well above 1 says the modelled number may be
 * too SHORT (a "ready" the game never gave).
 *
 * Ledger spells are NOT skipped: the ledger answers for the log owner's side,
 * but the enemy-side readers (kill windows, enemy cooldown windows, enemy
 * defensives) ask `unitCooldownOf` for the very same spells. Each record
 * says `onLedger`, so the two populations can be told apart.
 * Casts after the round's end (`roundEndMs`) and druid form re-shifts
 * (`isFormReshiftCast`) are not presses.
 *
 * Two readings per record: `impossibleAt` against the static
 * `unitCooldownOf` (the pre-2026-10-20 reader), and `modelImpossibleAt` /
 * `modelFloorExplained` / `modelRatios` against the shared model the readers
 * read since (`unitCooldownEntry`: the ledger's press identification and
 * per-press effects) — the same predicate pair `ledgerImpossibleCastScan`
 * uses (`cdAvailableAt` on the presses before, then `cdMaybeAvailableAt`).
 * A model ratio is a recast gap over that press's realised cooldown
 * (single-charge entries), so its minimum well above 1 over many pairs says
 * the model's number is too short. A charge entry's ratio (`modelCharge…`)
 * runs from the press that spent its last charge: the next press over the
 * model's time to a charge back.
 * A press whose cooldown was started by an undated press (`timedAtLatest`: a
 * press no cast row dates, placed at the latest it can have been) is counted
 * as `modelUndatedAnchorAt`, not as impossible — when the model lets it
 * through without the undated presses — and no model ratio is measured
 * across an undated press: the
 * real press is at or before that time, so the gap from it reads short — the
 * rule scan5 `t16` already reads (T266: Demonic Circle placed in preparation
 * and re-stated by the round's opening batch, then moved 3.3 s in).
 *
 * Every record carries the `era` of its round (`logEraOf`: pre-12.1 /
 * 12.1.0 / 12.1.5) and every summary row an `eras` split — counts and the
 * smallest model ratio per era (GH #160 item 3): a floor pooled over a patch
 * that changed the cooldown is the shorter era's. Finer: `hotfixSides` per
 * record and a `hotfixEras` split per summary row and in the head — one
 * bucket per side of each `DATED_COOLDOWN_VALUES` cutover whose number
 * priced the cooldown read (`unitDatedCooldownRowsOf` on the same id as
 * `unitCooldownOf`; pipeline T584).
 *
 * Usage:
 *   npx tsx packages/eval/scripts/cooldownRecastScan.ts --manifest <m> [--every 1] [--min-cd 8] [--spells <id>,…] [--no-gear] --out <file.jsonl> > summary.json
 * Output: one JSON line per (round, unit, spell) with ≥ 2 casts, and a
 * summary on stdout per (spell, spec, cooldown, charges) — `recastAggKey`.
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import { NOT_READY_REASONS } from "@gladlog/analysis/src/analysis/candidates/shared";
import { classSetPiecesOf } from "@gladlog/analysis/src/data/classSetBonuses";
import {
  OFF_GCD_SPELL_IDS,
  ON_GCD_SPELL_IDS,
} from "@gladlog/analysis/src/data/offGcdGenerated";
import { getEnglishSpellName } from "@gladlog/analysis/src/data/spellEffectData";
import {
  TIME_SPIRAL_FREE_PRESSES,
  timeSpiralPressInstantMs,
} from "@gladlog/analysis/src/data/talentScriptedCooldowns";
import {
  enemySourceIds,
  spellPressBlockedAt,
} from "@gladlog/analysis/src/utils/cannotCastIntervals";
import {
  castBarOutcomesOf,
  JUKE_LOOKBACK_MS,
} from "@gladlog/analysis/src/utils/castBarOutcomes";
import {
  channelSpans,
  empowerSpans,
  pressRidesAlong,
} from "@gladlog/analysis/src/utils/castCommitSpans";
import { isFormReshiftCast } from "@gladlog/analysis/src/utils/castPress";
import {
  canonicalSpellId,
  castSpellName,
  CD_INSTANT_SLACK_S,
  cdAvailableAt,
  cdMaybeAvailableAt,
  cooldownViewBefore,
  entryAvailabilityTransitions,
  extractMajorCooldowns,
  HAND_CANONICAL_IDS,
  playerTalentIdSets,
  pressReadyAgainAtSeconds,
  unitCooldownEntry,
  unitCooldownOf,
  unitDatedCooldownRowsOf,
} from "@gladlog/analysis/src/utils/cooldowns";
import { logInstantOf } from "@gladlog/analysis/src/utils/logEra";
import { castRowActivationMs } from "@gladlog/analysis/src/utils/offensiveAuraOccurrences";
import {
  isLedgerDroppedRosterPress,
  isOffListPressId,
} from "@gladlog/analysis/src/utils/offListPress";
import {
  parseRawTimestamp,
  splitRawLine,
} from "@gladlog/analysis/src/utils/rawStreams";
import { roundEndMs } from "@gladlog/analysis/src/utils/roundEnd";
import { GladLogParser, type GladMatch } from "@gladlog/parser";
import { toLegacyMatch } from "@gladlog/parser-compat";
import { appendFileSync, writeFileSync } from "fs";
import { resolve } from "path";

import {
  readLogLines,
  readManifest,
  unreadableLog,
} from "../src/corpus/logLines";
import {
  chargeImpossibleAt,
  recastAggKey,
  REJECT_GCD_MS,
  REJECT_QUEUED_MS,
} from "./lib/chargeRecast";
import { arg } from "./lib/cli";
import {
  bumpEra,
  bumpHotfixSides,
  hotfixSideKeys,
  type LogEra,
  logEraOf,
} from "./lib/logEra";
import {
  anchoredOnFlushedPress,
  earliestRoundSecondsOf,
  flushWindowsWithin,
  inFlush,
} from "./lib/logStall";

const manifest = arg("--manifest", "");
const every = Number(arg("--every", "1"));
const minCd = Number(arg("--min-cd", "8"));
const out = arg("--out", "");
const noGear = process.argv.includes("--no-gear");

/** A press the model itself reads as free (`freeRecast`: Time Spiral's, GH
 * #176) spends nothing and waits for nothing — it is no contradiction of the
 * modelled cooldown (pipeline T77: 24 of the 36 "impossible" Preservation
 * Hover presses on the 605 — 757 → 697 over the eight scanned movement
 * spells). */
function freePressTimes(
  entry: NonNullable<ReturnType<typeof unitCooldownEntry>>,
): Set<number> {
  return new Set(
    entry.casts.filter((c) => c.freeRecast).map((c) => c.timeSeconds),
  );
}

type FreeSource = "unreleased" | "window" | "bonus" | "spiral";

/** Each press the model reads as free, with the reason it is free (T195,
 * GH #218 item 1.9): `unreleased` — a hold or release the model reads as
 * never gone out (`unreleased`: an interrupted empower, a release that hit
 * nothing, a cleanse that removed nothing); `window` — inside a held
 * talent's free-recast window: the model anchored it (`freeRecastOf`) on an
 * opener whose `freeRecastUntil` covers it; `bonus` — a buff's bonus charge
 * spent (T292, `bonusChargeSpent`); `spiral` — any other free press,
 * Time Spiral's (anchored on the last press that was not free). Read from the
 * model's own anchor, not the spell: Leap of Faith is both a window spell
 * (Save the Day) and a Time Spiral one (review 85-tk-CD-T195-1). */
function freePressesBySource(
  entry: ReturnType<typeof unitCooldownEntry>,
): Array<{ t: number; by: FreeSource }> {
  if (!entry) return [];
  const inWindow = (c: (typeof entry.casts)[number]): boolean =>
    c.freeRecastOf !== undefined &&
    entry.casts.some(
      (o) =>
        o.freeRecastUntil !== undefined &&
        o.timeSeconds === c.freeRecastOf &&
        c.timeSeconds <= o.freeRecastUntil,
    );
  return entry.casts
    .filter((c) => c.freeRecast)
    .map((c) => ({
      t: Math.round(c.timeSeconds * 10) / 10,
      by: c.unreleased
        ? ("unreleased" as const)
        : c.bonusChargeSpent
          ? ("bonus" as const)
          : inWindow(c)
            ? ("window" as const)
            : ("spiral" as const),
    }));
}

/** Does the model's "impossible" for the press at `pt` rest on an undated
 * press (`timedAtLatest`)? One lies before it, and with the undated presses
 * taken out the model lets the press through. A press a dated spend still
 * locks — its own, or the shared pool's — stays impossible, and so the
 * question is put to the model, not to the last N presses (codex
 * 85-tk-L6-T266-1 #4: a shared-pool spend; a third charge's recharge
 * depending on a spend older than the last two). */
function anchoredOnUndatedPress(
  entry: NonNullable<ReturnType<typeof unitCooldownEntry>>,
  pt: number,
): boolean {
  const before = entry.casts.filter((c) => c.timeSeconds < pt);
  if (!before.some((c) => c.timedAtLatest)) return false;
  const dated = {
    ...entry,
    casts: before.filter((c) => !c.timedAtLatest),
    sharedCasts: (entry.sharedCasts ?? []).filter((c) => c.timeSeconds < pt),
  };
  return (
    dated.casts.length + dated.sharedCasts.length === 0 ||
    cdAvailableAt(dated, pt) ||
    cdMaybeAvailableAt(dated, pt)
  );
}

/** Is every press at `pt` undated (`timedAtLatest`, an aura-only entry)?
 * Such a press proves no press at that time, so it is never judged
 * impossible (pipeline T339, codex 85-claude-b-T339-1 #2: 3409b19c r1, the
 * Malevolence aura at 38.378 s read as an impossible press). */
function onlyUndatedAt(
  entry: NonNullable<ReturnType<typeof unitCooldownEntry>>,
  pt: number,
): boolean {
  return !entry.casts.some((c) => c.timeSeconds === pt && !c.timedAtLatest);
}

/** the presses the model says were impossible (the loop below, without its
 * floor and ratio bookkeeping) */
function modelImpossibleTimes(
  entry: ReturnType<typeof unitCooldownEntry>,
  // T377 B: the same flush reading as the main loop (codex
  // 85-claude-b-T377-1 #4: on the equipped side alone it read as gear)
  earliestOf: (t: number) => number = (t) => t,
): number[] {
  if (!entry || entry.isProcOnly) return [];
  const out: number[] = [];
  // a free press is no contradiction, here as in the main loop (codex
  // 85-tk-F-T77-1 #4: judged on the --no-gear side alone, it read as gear
  // explaining a press)
  const free = freePressTimes(entry);
  for (const pt of entry.casts
    .map((c) => c.timeSeconds)
    .sort((x, y) => x - y)) {
    if (free.has(pt)) continue;
    if (onlyUndatedAt(entry, pt)) continue;
    // the model's "presses before t" view (T418, codex 85-tk-L6-T418-1 #3)
    const before = cooldownViewBefore(entry, pt);
    if (!before.casts.length && !before.sharedCasts?.length) continue;
    if (cdAvailableAt(before, pt) || cdMaybeAvailableAt(before, pt)) continue;
    if (anchoredOnUndatedPress(entry, pt)) continue;
    if (anchoredOnFlushedPress(entry, pt, earliestOf)) continue;
    out.push(Math.round(pt * 10) / 10);
  }
  return out;
}

// only these spells (comma list); empty → every spell
const onlySpells = new Set(arg("--spells", "").split(",").filter(Boolean));
if (!manifest || !out) {
  console.error(
    "usage: --manifest <m> --out <file.jsonl> [--every 1] [--min-cd 8]",
  );
  process.exit(1);
}

await ensureAnalysisData();
const files = readManifest(manifest).filter((_, i) => i % every === 0);
// 2026-11-20 (T195 wide): a manifest filtered down to 0 files ran, wrote an empty summary and exited 0.
if (files.length === 0) {
  console.error(`cooldownRecastScan: ${manifest} lists no files`);
  process.exit(1);
}
writeFileSync(out, "");

interface Agg {
  spellId: string;
  name: string;
  spec: string;
  cooldownSeconds: number;
  charges: number;
  records: number;
  pairs: number;
  impossible: number;
  ratios: number[];
  modelImpossible: number;
  modelFloorExplained: number;
  /** presses judged against a cooldown an undated press started */
  modelUndatedAnchor: number;
  /** … or a press stamped inside a log flush (T377 B) */
  modelFlushAnchor: number;
  /** single-charge recast gaps whose END is an undated press
   * (`timedAtLatest`, an aura-only entry) — pipeline T339 */
  modelUndatedEnd: number;
  modelRatios: number[];
  modelChargeRatios: number[];
  /** the model's presses of this spell, and those it reads as free by
   * source (`freePressesBySource`; T195, GH #218 item 1.9) */
  modelPresses: number;
  free: Record<FreeSource, number>;
  eras: Partial<Record<LogEra, IEraCounts>>;
  eraMinModelRatio: Partial<Record<LogEra, number>>;
  hotfixEras: IHotfixCounts;
}
type IHotfixCounts = Record<
  string,
  Partial<Record<"before" | "since", IEraCounts>>
>;
type IEraCounts = Record<
  | "records"
  | "pairs"
  | "impossible"
  | "modelImpossible"
  | "modelFloorExplained"
  | "modelPairs",
  number
>;
const eraTotals: Partial<Record<LogEra, IEraCounts>> = {};
const hotfixTotals: IHotfixCounts = {};
/** every model-impossible press once: file | round | unit | its exact time */
const modelImpossibleDistinct = new Set<string>();
const agg = new Map<string, Agg>();
let rounds = 0;
let fileNo = 0;
let flushWindowsSeen = 0;

for (const f of files) {
  fileNo++;
  const parser = new GladLogParser();
  const items: GladMatch[] = [];
  parser.on("match", (m) => items.push(m));
  parser.on("shuffle", (s) => items.push(...(s.rounds as never[])));
  let textLines: string[];
  try {
    textLines = readLogLines(resolve(f));
  } catch (e) {
    unreadableLog(resolve(f), e);
    continue;
  }
  // unit GUID → spell id → ms of its "not ready" SPELL_CAST_FAILED rows
  // (the recorder's only; `--spells` runs). Fields by the parser's own
  // quote-aware split: a spell name with a comma ("Invoke Chi-Ji, the Red
  // Crane") shifted every later field (codex 85-tk-L6-T266-2 #4).
  const rejected = new Map<string, Map<string, number[]>>();
  // unit GUID → every SPELL_CAST_FAILED row of it, for its cast bars' ends
  const failedRows = new Map<
    string,
    Array<{ absMs: number; spellId: number; spellName: string; reason: string }>
  >();
  // every row's own ms, for the recording client's stall flushes (T377 B)
  const rowMs: number[] = [];
  for (const line of textLines) {
    parser.push(line);
    const dsi = line.indexOf("  ");
    if (dsi > 0) {
      const at = parseRawTimestamp(line.substring(0, dsi));
      if (at !== null) rowMs.push(at);
    }
    if (!onlySpells.size) continue;
    if (!line.includes("SPELL_CAST_FAILED,")) continue;
    const split = splitRawLine(line.endsWith("\r") ? line.slice(0, -1) : line);
    if (!split) continue;
    const { datePart, eventName, params } = split;
    const at = parseRawTimestamp(datePart);
    if (at === null) continue;
    if (eventName !== "SPELL_CAST_FAILED") continue;
    // base units [0..7], spell id [8], the localized reason [11]
    const id = params[8] ?? "";
    const reason = (params[11] ?? "").replace(/"/g, "").trim();
    failedRows.set(params[0] ?? "", [
      ...(failedRows.get(params[0] ?? "") ?? []),
      {
        absMs: at,
        spellId: Number(id),
        spellName: (params[9] ?? "").replace(/"/g, ""),
        reason,
      },
    ]);
    // every not-ready refusal: the round's grouping decides whose press it
    // was (T310 codex #4 — a variant's refusal is its row's)
    if (!NOT_READY_REASONS.has(reason)) continue;
    const bySpellId =
      rejected.get(params[0] ?? "") ?? new Map<string, number[]>();
    bySpellId.set(id, [...(bySpellId.get(id) ?? []), at]);
    rejected.set(params[0] ?? "", bySpellId);
  }
  parser.end();
  const lines: string[] = [];
  for (const m of items) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let legacy: any;
    try {
      legacy = toLegacyMatch({ ...m, rawLines: [] } as GladMatch);
    } catch {
      continue;
    }
    rounds++;
    const era = logEraOf(legacy, legacy.startTime);
    const endMs = roundEndMs(legacy);
    // T377 B: this round's flush windows, from its own rows only (codex
    // 85-claude-b-T377-1 #3: the break before a Shuffle round is no stall)
    const flushes = flushWindowsWithin(rowMs, legacy.startTime, endMs);
    flushWindowsSeen += flushes.length;
    const earliestOf = earliestRoundSecondsOf(flushes, legacy.startTime);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    for (const u of Object.values(legacy.units ?? {}) as any[]) {
      if (!u.info) continue;
      let ledgerIds: Set<string>;
      try {
        ledgerIds = new Set(
          extractMajorCooldowns(u, legacy).map((cd) => String(cd.spellId)),
        );
      } catch {
        continue;
      }
      // T310: presses grouped on the cooldown they spend — the product's
      // own id for it (`canonicalSpellId`, dated as `unitCooldownEntry`
      // matches its ledger rows): an override variant sharing its button's
      // cooldown (Abyssal Gaze 452497 on Eye Beam 198013) is read on that
      // row, as every reader reads it — never as an entry of its own, which
      // lacks the row's per-press effects (Cycle of Hatred's stack row is
      // keyed on 198013; T294-1)
      //
      // …except a press the product reads on an entry of its own id: the
      // `[PRESS]` line (`extractOffListPresses`) asks `unitCooldownEntry`
      // for the logged id of every press `isOffListPressId` /
      // `isLedgerDroppedRosterPress` hands it (codex T310-1 #1: Pierce the
      // Veil 1245483, whose own entry gives a later ready time than the
      // Voidblade 1245412 row) — those keep their own group, so the scan
      // audits the entry that reader prints. Each press is dated at its own
      // row (`isPressOfCooldown`'s reading, codex #6).
      type Presses = { name: string; t: number[]; ids: Set<string> };
      const bySpell = new Map<string, Presses>();
      const ownEntry = new Map<string, boolean>();
      const groupIdOf = (pressId: string, atMs: number): string => {
        let own = ownEntry.get(pressId);
        if (own === undefined) {
          own =
            isOffListPressId(pressId) ||
            isLedgerDroppedRosterPress(u, legacy, pressId);
          ownEntry.set(pressId, own);
        }
        return own
          ? pressId
          : canonicalSpellId(pressId, logInstantOf(legacy, atMs));
      };
      // the cast rows of each Time Spiral movement button, grouped once per
      // unit (T510 codex -1b: re-filtering every row for every row cost
      // 55-60 ms a round on fa06e324 r1)
      const spiralRowsMs = new Map<string, number[]>();
      for (const id of Object.values(TIME_SPIRAL_FREE_PRESSES).flatMap(
        (r) => r.spellIds,
      ))
        spiralRowsMs.set(canonicalSpellId(id), []);
      for (const r of (u.spellCastEvents ?? []) as Array<{
        logLine: { event: string; timestamp: number };
        spellId?: string;
      }>) {
        if (r.logLine.event !== "SPELL_CAST_SUCCESS") continue;
        spiralRowsMs
          .get(canonicalSpellId(String(r.spellId)))
          ?.push(r.logLine.timestamp);
      }
      for (const e of u.spellCastEvents ?? []) {
        if (e.logLine.event !== "SPELL_CAST_SUCCESS") continue;
        const pressId = String(e.spellId);
        // a press dated as the ledger dates it (`castRowActivationMs`): a
        // Havoc Metamorphosis landing 200166 logged after the round's end
        // was pressed inside it (codex T310-1d, c964b67e r3: 185.545 s
        // activation, 186.471 s landing, round end 185.725 s)
        // …and a Time Spiral free leap at its press, the aura's REMOVED,
        // the instant the ledger keeps for it (pipeline T510 codex -1 #4:
        // d90bd21f r5, 48.9 s in freeAt and 49.5 s here)
        const button = canonicalSpellId(pressId);
        const buttonRowsMs = spiralRowsMs.get(button);
        const pressMs =
          (buttonRowsMs &&
            timeSpiralPressInstantMs(
              u,
              button,
              buttonRowsMs,
              e.logLine.timestamp,
            )) ??
          castRowActivationMs(u, pressId, e.logLine.timestamp);
        if (pressMs > endMs) continue;
        if (isFormReshiftCast(u, e)) continue;
        const id = groupIdOf(pressId, pressMs);
        const g: Presses = bySpell.get(id) ?? {
          // the row's own name (codex #7: a variant's press first)
          name: getEnglishSpellName(id, String(e.spellName)),
          t: [],
          ids: new Set(),
        };
        g.ids.add(pressId);
        g.t.push((pressMs - legacy.startTime) / 1000);
        bySpell.set(id, g);
      }
      const sets = playerTalentIdSets(u);
      for (const [id, g] of bySpell) {
        // selected by its id, a logged id of its presses, or a refused id
        // that falls in it (codex T310-1b #2)
        if (
          onlySpells.size &&
          !onlySpells.has(id) &&
          ![...g.ids].some((x) => onlySpells.has(x)) &&
          ![...(rejected.get(u.id) ?? [])].some(
            ([rid, list]) =>
              onlySpells.has(rid) &&
              // this round's refusals only (codex T310-1c #4)
              list.some(
                (ms) =>
                  ms >= legacy.startTime &&
                  ms <= endMs &&
                  groupIdOf(rid, ms) === id,
              ),
          )
        )
          continue;
        // a hand alias is a press of its canonical button and has no row of
        // its own worth reading (Heroic Leap's logged 52174 read −10.5 s and
        // was skipped while the model priced it as 6544: codex
        // 85-tk-L10-T359-1b #7, 49643222 r0)
        const ownId = HAND_CANONICAL_IDS[id] ?? id;
        const own = unitCooldownOf(u, ownId);
        if (!own || !(own.cooldownSeconds >= minCd)) continue;
        // two logged presses of the group (known gap, as on base — codex
        // T310-1b #1: an entry that counts another id's press, Pierce the
        // Veil's own entry with a Voidblade press, is not judged on one
        // press of its own; admitting the entry's casts admitted aura-read
        // and other-cooldown rows too, codex T310-1c #1 / #3)
        if (g.t.length < 2) continue;
        const cd = own.cooldownSeconds;
        const cap = Math.max(1, own.charges);
        const t = g.t.sort((a, b) => a - b);
        const key = recastAggKey(id, String(u.spec), cd, cap);
        const a: Agg = agg.get(key) ?? {
          spellId: id,
          name: g.name,
          spec: String(u.spec),
          cooldownSeconds: cd,
          charges: cap,
          records: 0,
          pairs: 0,
          impossible: 0,
          ratios: [],
          modelImpossible: 0,
          modelFloorExplained: 0,
          modelUndatedAnchor: 0,
          modelFlushAnchor: 0,
          modelUndatedEnd: 0,
          modelRatios: [],
          modelChargeRatios: [],
          modelPresses: 0,
          free: { unreleased: 0, window: 0, bonus: 0, spiral: 0 },
          eras: {},
          eraMinModelRatio: {},
          hotfixEras: {},
        };
        for (let i = cap; i < t.length; i++) {
          a.pairs++;
          a.ratios.push((t[i]! - t[i - cap]!) / cd);
        }
        const impossibleAt = chargeImpossibleAt(
          t,
          cd,
          cap,
          CD_INSTANT_SLACK_S,
        ).map((x) => Math.round(x * 10) / 10);
        // the shared model's reading of the same unit and spell
        const entry = unitCooldownEntry(u, legacy, id);
        // `--no-gear`: the same model with the unit's gear taken off — the
        // reading before any set-bonus row (T35; non-holders are the control:
        // their two readings must agree)
        const noGearImpossibleAt = noGear
          ? modelImpossibleTimes(
              unitCooldownEntry(
                { ...u, info: { ...u.info, equipment: [] } },
                legacy,
                id,
              ),
              earliestOf,
            )
          : undefined;
        const modelImpossibleAt: number[] = [];
        const modelUndatedAnchorAt: number[] = [];
        // pipeline T377 (global2 call B): judged against a cooldown a press
        // stamped inside a log flush started — its true time is earlier
        const modelFlushAnchorAt: number[] = [];
        // pipeline T339: a recast gap that ends on an undated press
        const modelUndatedEndAt: number[] = [];
        // the opposite error (pipeline T266): a press the game refused as
        // "not ready" — no cast of the unit's in the 1.6 s before it, so no
        // global cooldown — at a time the model calls the spell ready
        const modelReadyAtRejected: number[] = [];
        let rejectedOnCooldown = 0;
        const undated = new Set(
          (entry?.casts ?? [])
            .filter((c) => c.timedAtLatest)
            .map((c) => c.timeSeconds),
        );
        // …and the presses stamped inside a log flush: no ratio is measured
        // across one either (codex 85-claude-b-T377-1 #5: f281cc6f r4,
        // Blinding Light's flushed 64.6 s press set modelMinRatio 0.929)
        // — the pool's shared spends too (codex -2 #3)
        const flushedAt = [
          ...(entry?.casts ?? []),
          ...(entry?.sharedCasts ?? []),
        ]
          .filter((c) =>
            inFlush(flushes, legacy.startTime + c.timeSeconds * 1000),
          )
          .map((c) => c.timeSeconds);
        const ratioVoid = new Set([...undated, ...flushedAt]);
        let modelFloorExplained = 0;
        const modelRatios: number[] = [];
        const modelChargeRatios: number[] = [];
        if (entry && !entry.isProcOnly) {
          const presses = entry.casts
            .map((c) => c.timeSeconds)
            .sort((x, y) => x - y);
          const freePresses = freePressTimes(entry);
          for (const pt of presses) {
            if (freePresses.has(pt)) continue;
            if (onlyUndatedAt(entry, pt)) continue;
            // the model's "presses before t" view, as the comparison path
            // above (codex 85-tk-L13-T538-2 #1: the hand copy kept what the
            // press left out had earned)
            const before = cooldownViewBefore(entry, pt);
            if (!before.casts.length && !before.sharedCasts?.length) continue;
            if (cdAvailableAt(before, pt)) continue;
            if (cdMaybeAvailableAt(before, pt)) {
              modelFloorExplained++;
              continue;
            }
            if (anchoredOnUndatedPress(entry, pt)) {
              modelUndatedAnchorAt.push(Math.round(pt * 10) / 10);
              continue;
            }
            if (
              flushes.length &&
              anchoredOnFlushedPress(entry, pt, earliestOf)
            ) {
              modelFlushAnchorAt.push(Math.round(pt * 10) / 10);
              continue;
            }
            modelImpossibleAt.push(Math.round(pt * 10) / 10);
            // one press, once in the total, whichever entries judged it
            // (codex T310-1b #3: Immolation Aura 258920 / 427917) — keyed on
            // the press's own name too, so two spells' presses in one ms stay
            // two (codex T310-1c #2: Holy Fire and Prayer of Mending)
            const judged = entry.casts.find((c) => c.timeSeconds === pt);
            modelImpossibleDistinct.add(
              `${f}|${rounds}|${u.id}|${pt}|${judged ? castSpellName(entry, judged) : entry.spellName}`,
            );
          }
          // what else the game can refuse a press for (codex
          // 85-tk-L6-T266-3): the global cooldown of a cast of its own; a
          // cast of its own in progress (Haunt refused during an Unstable
          // Affliction cast, dca02448 r3); a control or a school lockout
          // that stops the spell (`spellPressBlockedAt`: Teleport refused
          // under a Rake stun, a5355113 r2; a kick lockout only for its
          // school, not a blanket window — Dark Pact refused 0.7 s short of
          // its cooldown 0.8 s after a Shadow kick, dca02448 r5); and a
          // charge spell, whose refusal says nothing of one charge's return
          // (Conflagrate refused with a charge spent, 41243fd2 r6)
          // its casts that start the global cooldown: DB2's on-GCD ones
          // (`ON_GCD_SPELL_IDS`) only — an off-GCD one starts none (codex
          // -6: Teleport refused twice after Soulburn, 41243fd2 r6;
          // Combustion after Fire Blast, cf6c4474 r1), nor a passive's row
          // in neither set (-7 #2: Crusading Strikes, f55b2412 r4)
          const ownCastMs: number[] = [];
          for (const c of u.spellCastEvents ?? [])
            if (
              c.logLine.event === "SPELL_CAST_SUCCESS" &&
              ON_GCD_SPELL_IDS.has(String(c.spellId))
            )
              ownCastMs.push(c.logLine.timestamp);
          // its cast bars, start to the row that ended them (the shared
          // pairing: an interrupt, a stop, a superseding bar or press; an
          // unexplained end at the cast-bar cap), and its channels
          // (codex 85-tk-L6-T266-4 #1 #2: Haunt refused twice during
          // Unstable Affliction bars, dca02448 r3; Teleport refused during
          // a Dark Harvest channel, r2)
          const casting: Array<[number, number]> = [
            ...castBarOutcomesOf({
              unit: u,
              startMs: legacy.startTime,
              failed: (failedRows.get(u.id) ?? []).map((r) => ({
                tSeconds: (r.absMs - legacy.startTime) / 1000,
                unitGuid: u.id,
                spellId: r.spellId,
                spellName: r.spellName,
                reason: r.reason,
              })),
            }).map((b): [number, number] => {
              const endS =
                b.end.kind === "none"
                  ? (b.end.superseded?.atS ?? b.t + JUKE_LOOKBACK_MS / 1000)
                  : b.end.atS;
              return [
                legacy.startTime + b.t * 1000,
                legacy.startTime + endS * 1000,
              ];
            }),
            ...channelSpans(u).map((c): [number, number] => [
              c.startMs,
              c.endMs,
            ]),
            // and its empower holds (codex -5 #2: Tip the Scales refused
            // during a Fire Breath hold, 4d4e8810 r1)
            ...(empowerSpans(u) ?? []).map((e): [number, number] => [
              e.startMs,
              e.endMs,
            ]),
          ];
          // …unless the spell rides along with a cast (DB2: off the global
          // cooldown and castable while channelling — codex -5 #1:
          // Combustion refused during a Polymorph bar, cf6c4474 r1)
          const ridesAlong = pressRidesAlong(id);
          const units = Object.values(legacy.units ?? {}) as any[];
          const blockedAt = spellPressBlockedAt(
            u,
            enemySourceIds(
              units.filter(
                (o) => o.type === u.type && o.reaction !== u.reaction,
              ),
              units,
            ),
            units,
            false,
          );
          // every refused id of the unit whose press would be this group's,
          // pressed in the round or not (codex #4: a Metamorphosis 191427
          // refusal beside 200166 landings)
          const refusals = [...(rejected.get(u.id) ?? [])].flatMap(
            ([rid, list]) =>
              list
                .filter((ms) => groupIdOf(rid, ms) === id)
                .map((ms) => ({ rid, ms })),
          );
          for (const { rid, ms } of refusals) {
            if ((entry.charges ?? 1) > 1) break;
            if (ms < legacy.startTime || ms > endMs) continue;
            // the global cooldown refuses only an on-GCD spell (codex -7 #3:
            // Unending Resolve refused 916 ms after a Conflagrate, its own
            // cooldown 0.45 s from its end, fddc9b24)
            if (
              !OFF_GCD_SPELL_IDS.has(rid) &&
              ownCastMs.some((c) => c <= ms && ms - c < REJECT_GCD_MS)
            )
              continue;
            if (
              (u.spellCastEvents ?? []).some(
                (c: {
                  spellId?: string;
                  logLine: { event: string; timestamp: number };
                }) =>
                  c.logLine.event === "SPELL_CAST_SUCCESS" &&
                  String(c.spellId) === rid &&
                  c.logLine.timestamp >= ms &&
                  c.logLine.timestamp - ms <= REJECT_QUEUED_MS,
              )
            )
              continue;
            if (!ridesAlong && casting.some(([a, b]) => a <= ms && ms < b))
              continue;
            if (blockedAt(rid, ms)) continue;
            const rt = (ms - legacy.startTime) / 1000;
            const before = {
              ...entry,
              casts: entry.casts.filter((c) => c.timeSeconds < rt),
              sharedCasts: (entry.sharedCasts ?? []).filter(
                (c) => c.timeSeconds < rt,
              ),
            };
            // a spend before it: a free press alone spends nothing (codex
            // 85-tk-L6-T266-2, a free-only history)
            if (
              !before.casts.some((c) => !freePresses.has(c.timeSeconds)) &&
              !before.sharedCasts.length
            )
              continue;
            rejectedOnCooldown++;
            // the model's own ready instant, without the rendering slack
            // `cdAvailableAt` adds (codex -2 #3: two refusals 0.4 s before
            // the modelled return)
            if (cdAvailableAt(before, rt - CD_INSTANT_SLACK_S))
              modelReadyAtRejected.push(Math.round(rt * 10) / 10);
          }
          if ((entry.charges ?? 1) <= 1)
            for (let i = 1; i < presses.length; i++) {
              if (undated.has(presses[i]!))
                modelUndatedEndAt.push(Math.round(presses[i]! * 1000) / 1000);
              // no ratio measured across an undated press: the pair's first
              // press, one between them (a free press between hides it), or
              // its last — an undated press proves no return either, the rule
              // `ownShortestRecast` reads (T316, codex 85-tk-L8-T316-1b #3;
              // pipeline T339: 3409b19c r1 Malevolence, an aura-only entry at
              // 38.378 s ended a 22.887 s "recast" against 60 s). One
              // cooldown's ratio reads its own press only, so an older
              // undated press does not void it (codex -2 #5: Demonic
              // Circle's undated 0.080 placement voided 6.719 -> 73.060)
              if (
                [...ratioVoid].some(
                  (u) => u >= presses[i - 1]! && u <= presses[i]!,
                )
              )
                continue;
              const back = pressReadyAgainAtSeconds(entry, presses[i - 1]!);
              const own = back === null ? null : back - presses[i - 1]!;
              if (own && own > 0)
                modelRatios.push((presses[i]! - presses[i - 1]!) / own);
            }
          else {
            // a charge spell: from the press that spent the last charge to
            // the model's next charge back, against the next press. The
            // charge back is read off the presses up to that one only — a
            // next press a hair before it (inside the slack) re-anchors the
            // full history's recharge and would push its flip far later.
            const horizon = entry.cooldownSeconds * (entry.charges ?? 1);
            const outs = entryAvailabilityTransitions(
              entry,
              presses[presses.length - 1]! + horizon,
            ).filter((x) => !x.available);
            for (const o of outs) {
              const next = presses.find((x) => x > o.atSeconds + 0.05);
              if (next === undefined) continue;
              // a charge's return reads the spends of one recharge horizon
              // before it, so only an undated press inside it voids the ratio
              // — the next press itself included (codex 85-claude-b-T339-1
              // #1: dac75479, Blink's aura-only entry at 157.504 s read as the
              // next press, modelChargeMinRatio 0.718)
              if (
                [...ratioVoid].some(
                  (u) => u > o.atSeconds - horizon && u <= next,
                )
              )
                continue;
              // a flushed spend can reach the charge's return through a
              // recharge that kept running from before the lookback (codex
              // -2 #4): any one up to the next press voids the ratio
              if (flushedAt.some((u) => u <= next)) continue;
              const upTo = (c: { timeSeconds: number }) =>
                c.timeSeconds <= o.atSeconds + 0.05;
              const backOf = (casts: typeof entry.casts) =>
                entryAvailabilityTransitions(
                  {
                    ...entry,
                    casts: casts.filter(upTo),
                    sharedCasts: (entry.sharedCasts ?? []).filter(upTo),
                  },
                  o.atSeconds + horizon,
                ).find((x) => x.available && x.atSeconds > o.atSeconds);
              const back = backOf(entry.casts);
              // an older undated press can still reach this spend through
              // later spends that keep one recharge timer running (codex
              // 85-claude-b-T339-1b #1: 82e9c56d r1, Shadow Dance's undated
              // entry at 72.293 s, 46 s before the 118.201 s spend; without
              // it a charge was left, ratio 1.536 to nothing): the dated
              // history alone must give the same last-charge spend and the
              // same return
              if (undated.size > 0) {
                const dated = entry.casts.filter((c) => !c.timedAtLatest);
                const datedOut = entryAvailabilityTransitions(
                  { ...entry, casts: dated },
                  o.atSeconds + 0.1,
                ).some(
                  (x) =>
                    !x.available && Math.abs(x.atSeconds - o.atSeconds) <= 0.05,
                );
                const datedBack = backOf(dated);
                if (
                  !datedOut ||
                  !back ||
                  !datedBack ||
                  Math.abs(datedBack.atSeconds - back.atSeconds) > 0.05
                )
                  continue;
              }
              const own = back ? back.atSeconds - o.atSeconds : 0;
              if (own > 0) modelChargeRatios.push((next - o.atSeconds) / own);
            }
          }
        }
        a.modelImpossible += modelImpossibleAt.length;
        a.modelFloorExplained += modelFloorExplained;
        a.modelUndatedAnchor += modelUndatedAnchorAt.length;
        a.modelFlushAnchor += modelFlushAnchorAt.length;
        a.modelUndatedEnd += modelUndatedEndAt.length;
        a.modelRatios.push(...modelRatios);
        a.modelChargeRatios.push(...modelChargeRatios);
        const freeAt = freePressesBySource(entry);
        for (const x of freeAt) a.free[x.by]++;
        a.modelPresses += entry?.casts.length ?? 0;
        a.records++;
        a.impossible += impossibleAt.length;
        const eraCounts: IEraCounts = {
          records: 1,
          pairs: Math.max(0, t.length - cap),
          impossible: impossibleAt.length,
          modelImpossible: modelImpossibleAt.length,
          modelFloorExplained,
          modelPairs: modelRatios.length,
        };
        bumpEra(a.eras, era, eraCounts);
        bumpEra(eraTotals, era, eraCounts);
        const hotfixSides = hotfixSideKeys(unitDatedCooldownRowsOf(u, ownId));
        bumpHotfixSides(a.hotfixEras, hotfixSides, eraCounts);
        bumpHotfixSides(hotfixTotals, hotfixSides, eraCounts);
        if (modelRatios.length)
          a.eraMinModelRatio[era] =
            Math.round(
              Math.min(a.eraMinModelRatio[era] ?? Infinity, ...modelRatios) *
                1000,
            ) / 1000;
        agg.set(key, a);
        lines.push(
          JSON.stringify({
            file: f,
            round: rounds,
            era,
            hotfixSides,
            unit: u.id,
            spec: u.spec,
            spellId: id,
            // the logged ids of its presses (T310: a variant's on its row)
            pressedIds: [...g.ids].sort(),
            // the entry read is a ledger row (codex #2: Deep Breath's row is
            // 433874, its group 357210)
            onLedger:
              ledgerIds.has(id) ||
              (!!entry && ledgerIds.has(String(entry.spellId))),
            cooldownSeconds: cd,
            charges: cap,
            talentsKnown: own.talentsKnown,
            // class set → pieces worn, for a split by set holder (T35)
            classSetPieces: classSetPiecesOf(u),
            casts: t.map((x) => Math.round(x * 10) / 10),
            impossibleAt,
            modelImpossibleAt,
            modelUndatedAnchorAt,
            modelFlushAnchorAt,
            modelUndatedEndAt,
            rejectedOnCooldown,
            modelReadyAtRejected,
            freeAt,
            modelPresses: entry?.casts.length ?? 0,
            ...(noGearImpossibleAt ? { noGearImpossibleAt } : {}),
            modelFloorExplained,
            modelMinRatio: modelRatios.length
              ? Math.round(Math.min(...modelRatios) * 1000) / 1000
              : null,
            modelChargeMinRatio: modelChargeRatios.length
              ? Math.round(Math.min(...modelChargeRatios) * 1000) / 1000
              : null,
            talents: [
              ...(sets.talentedSpellIds ?? []),
              ...sets.pvpTalentIds,
            ].sort(),
          }),
        );
      }
    }
  }
  if (lines.length) appendFileSync(out, lines.join("\n") + "\n");
  if (fileNo % 50 === 0)
    console.error(`[${fileNo}/${files.length}] rounds=${rounds}`);
}

const q = (v: number[], p: number) => v[Math.floor((v.length - 1) * p)] ?? 0;
const rows = [...agg.entries()]
  .map(([key, a]) => {
    const r = [...a.ratios].sort((x, y) => x - y);
    const mr = [...a.modelRatios].sort((x, y) => x - y);
    const mc = [...a.modelChargeRatios].sort((x, y) => x - y);
    const {
      ratios: _ratios,
      modelRatios: _modelRatios,
      modelChargeRatios: _modelChargeRatios,
      ...rest
    } = a;
    return {
      key,
      ...rest,
      minRatio: Math.round(q(r, 0) * 1000) / 1000,
      p05Ratio: Math.round(q(r, 0.05) * 1000) / 1000,
      medianRatio: Math.round(q(r, 0.5) * 1000) / 1000,
      modelPairs: mr.length,
      modelMinRatio: mr.length ? Math.round(q(mr, 0) * 1000) / 1000 : null,
      modelP05Ratio: mr.length ? Math.round(q(mr, 0.05) * 1000) / 1000 : null,
      modelChargePairs: mc.length,
      modelChargeMinRatio: mc.length
        ? Math.round(q(mc, 0) * 1000) / 1000
        : null,
      modelChargeP05Ratio: mc.length
        ? Math.round(q(mc, 0.05) * 1000) / 1000
        : null,
    };
  })
  .sort((x, y) => y.impossible - x.impossible);
console.log(
  JSON.stringify(
    {
      files: files.length,
      rounds,
      totalPairs: rows.reduce((s, r) => s + r.pairs, 0),
      totalImpossible: rows.reduce((s, r) => s + r.impossible, 0),
      // each press once across the entries that judged it impossible (T310
      // codex #3); the per-entry sum beside it
      totalModelImpossible: modelImpossibleDistinct.size,
      totalModelImpossibleByEntry: rows.reduce(
        (s, r) => s + r.modelImpossible,
        0,
      ),
      totalModelFloorExplained: rows.reduce(
        (s, r) => s + r.modelFloorExplained,
        0,
      ),
      totalModelUndatedAnchor: rows.reduce(
        (s, r) => s + r.modelUndatedAnchor,
        0,
      ),
      totalModelUndatedEnd: rows.reduce((s, r) => s + r.modelUndatedEnd, 0),
      totalModelFlushAnchor: rows.reduce((s, r) => s + r.modelFlushAnchor, 0),
      flushWindows: flushWindowsSeen,
      totalFree: rows.reduce(
        (s, r) => {
          for (const k of Object.keys(s) as FreeSource[]) s[k] += r.free[k];
          return s;
        },
        { unreleased: 0, window: 0, bonus: 0, spiral: 0 },
      ),
      eras: eraTotals,
      hotfixEras: hotfixTotals,
      spells: rows,
    },
    null,
    1,
  ),
);
