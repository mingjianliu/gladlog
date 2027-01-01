/**
 * readinessReaders.ts — every place of the product that names a reading of
 * "could this unit press this": in hand, on cooldown, trinket, control, reach.
 *
 * Found on the syntax tree, not by what the three-world ruler sees: a reader
 * that never asks the stack says the same in all three worlds, so the ruler
 * cannot tell it from one that was moved. Each place is a row of
 * `readinessReaders.tsv` with what becomes of it; one that is not there is
 * red (`test/readinessReaders.test.ts`).
 *
 * What it does not see:
 *  - a reading taken under another name (`const ready = cdAvailableAt;
 *    ready(cd, t)`) is counted where it is renamed, once;
 *  - a sum with a cooldown in it under a name `ARITHMETIC` does not know, or
 *    with the length first put in a variable of another name;
 *  - a value handed on in an object field: only the fields of `TRACKED` are
 *    followed (`trinketState`, `readyWindows`, …);
 *  - the same name for two things is one row: names, not types, are matched.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

import ts from "typescript";

export const PACKAGES = resolve(import.meta.dirname, "../../..");
const words = (s: string) => s.trim().split(/\s+/);

/** The readings themselves, and the functions that hand one on. */
export const TRACKED: Record<string, readonly string[]> = {
  cooldown: words(`
    cdReadyInTimeAt cdReadiness cdReadinessInTime cdAvailableAt
    cdMaybeAvailableAt cdChargesAvailableAt cdChargeStateAt cdChargesReadyAt
    chargesAvailableAt chargesReadyCount chargeStateAt
    chargeAvailabilityTransitions isCooldownAvailableFromLastUse
    cdSecondsUntilReady cdLatestRemainingSeconds cdRealisedSecondsUntilReady
    cdEverReady kitSpellReadyAt pressReadyAgainAtSeconds
    unitCooldownAvailableAt unitCooldownReadiness unitCooldownDownThrough
    unitCooldownThroughout unitCooldownExactAt cooldownEntryExactAt
    entryAvailabilityTransitions standingFlips readyAfterReductions
    resStateOf resReadinessOf isReadyAt isReadyInTimeAt isAvailableAt interruptBackAtMs
    interruptCooldownRemainingMs interruptReadySinceMs isInterruptUsable
    computeEnemyInterruptAvailability enemyCcOnCooldownAt
    castPricedRemovalBackAtMs castPricedRemovalOnCooldown purgeReadyAtSeconds
    removalIdsInHandForWindow removalIdsInHandOver placingPressReadyAt
    reverseMagicReadyForWindow ownerCcBackSecond ccBackForPressInSecond
    isCCReadyAt cdBackForPressInSecond computeReadyNames externalNotReadySpans
    lastPressBehindAvailability availabilityWindow pressReadiness backAtMs
    freeToPressMsBefore unpressedKitDefensiveInHand kwAuraReadUnpressedInHand
    ordinaryCleanseBackAt removalBackAtMs
    removalOpportunity interruptModelAt healCooldownModel buttonReadyAt selfOffCooldownSinceS`),
  trinket: words(`
    getTrinketStateAtTime getTrinketStateAtSeconds pvpTrinketReadyAtSecond
    pvpTrinketRemainingSecondsAt pvpTrinketStateAt trinketLockReadyAt
    trinketReadiness trinketRacialReadyMs readyTrinketRacialNameAt
    trinketUseRemainingSeconds racialTrinketLockUntilSeconds trinketStateFact
    killAttemptRacialReadyFact hiddenTrinketPressRemainingSeconds
    hiddenTrinketPressMayFallIn lastTrinketPressBefore lockedTierTrinketHold`),
  control: words(`
    cannotCastIntervals cannotCastIntervalsForSpells buildCannotCastIntervals namedCannotCastIntervals
    ownerCannotCastAtSecond castBlockingAuraAt castBlockingAuraIntervals
    hardCcAuraAt pressBlockedIntervalsForSpells spellPressBlockedAt
    spellPressBlockingAt wasLockedOutByCannotCast wasLockedOutByStunOnly
    wasLockedOutThroughWindow wasSpellLockedOutThroughWindow
    usableWhileStunned usableWhileStunnedInJudgment blockedForEverySpell
    actionBlockedAt gcdLockedUntilS stealthControlUsableAt
    dispellersBlockedMsInWindow`),
  reach: words(`
    spanReach canReachTargetAt pairInReachAt beyondReachThroughout
    losBlockedOnBothReadings losBlockedOnEitherReading ccReachAt
    cleanseReachUnitAt cleanseReachSourcesAt positionalWallReach
    positionalWallReaches anyDispellerReachable enemyTargetReaches
    externalOutOfReachSpans saveReachEvidence kickEatenReach`),
};
/** …and the ones kept in a field. */
export const FIELDS: Record<string, readonly string[]> = {
  cooldown: words("availableWindows readyWindows neverUsed"),
  trinket: words(`trinketState trinketUseTimes trinketReadyAt
    racialTrinketLocks trinketHiddenPressTimes missedTrinketWindows
    trinketAvailable`),
};

/** Exported under a name that says readiness, and no reading of one. */
export const ONLY_SOUNDS_LIKE: Record<string, string> = Object.fromEntries(
  Object.entries({
    "words, a legend or a section printed from a reading made elsewhere": `
      allyReachTalentNote blockedSecondsText defensiveAvailableAfterPressNote
      defensiveAvailableRefusedNote formatCCTrinketForContext
      formatForcedTrinketFollowUps formatKitUnusedNote kitUnusedNeedsLegend
      formatRootReachabilityEntries killAttemptAlreadyUpFact lockedSchoolsText
      lowPressureUnusedDefensiveNote missedExternalReachNote
      parseSyncReadyCdEntry printedCannotCastSeconds reachFacts
      resCcRemainingText rootReachProvenFact stayedInCannotCastClause
      syncReadyCdEntry syncReadyCdsText syncReadyTimingFacts
      cdRemainingWholeSeconds externalUnusedInputOf emitTrinketCcOnTeamEntries`,
    "a length in yards, no place asked": `
      ccThreatReachYards cdOutOfRangeReachYards cleanseReachYardsAt
      cooldownTalentAllyReach dispelReachYards externalReachYards
      externalReachYd healerReachToAccuse healerReachYards isPlaceholderReach
      meleeKickReachYd scopedToolReachYards spellReachForCaster
      spellReachToAccuse summonReach`,
    "what the game lets a spell do, no unit's state": `
      controlReachesPlayers detectTrinketType hasPressablePvpTrinket
      isCastBlockingAuraType saveRoleReachesAlly heroTalentsReady`,
    "what was pressed or owned, nothing of its being back": `
      externalsInHandOf forcedTrinketFollowUps kitRowUnused positionalOutOfReachNames
      pvpTrinketUses pvpTrinketUsesUncached unusedKitRows wallInHandKitNames
      readyKitNames`,
    "a module's own loading, a slot of time, a list kept or dropped": `
      usableFindings
      ccRemainingSeconds cannotCastRuns dispelReachSweepStartMs
      dropCdHoardedBesideExternalUnused externalReachNotReadSpans
      immunityCountsWhenAlreadyUp isAccusableBacklashDispel
      judgeAlreadyUpExternals memoizeWhenReady pressDidNotReachPressured
      resCcRemainingOf saveAuraCountsWhenAlreadyUp setSourceMemoReadyForTest
      sourceMemoReady`,
    "a whole analysis: its own reads of a reading are rows": `
      analyzePlayerCCAndTrinket computeRootReachability
      computeUnusedSelfCounterfactuals externalUnusedEvents
      readyDuringHealerControlRuns reachReading`,
  }).flatMap(([why, names]) => words(names).map((n) => [n, why])),
);
const SOUNDS_LIKE =
  /([Rr]eady|[Aa]vail|[Uu]sable|[Ll]ocked|[Cc]anCast|[Cc]annotCast|[Tt]rinket|[Cc]astBlock|[Cc]harges?(At|State)|OnCooldown|[Ii]nHand|[Bb]ackAt|[Pp]ressable|[Rr]each(?!ed)|[Rr]emaining|[Uu]nused)/;

const ARITHMETIC =
  /(cooldown|recharge|recovery)(Seconds|S|Ms)$|^(availableAgainAtSeconds|readyAgainAtSeconds|nextRecharge|backAtSeconds|backAtMs)$/;
const SUMS = new Set([
  ts.SyntaxKind.PlusToken,
  ts.SyntaxKind.MinusToken,
  ts.SyntaxKind.LessThanToken,
  ts.SyntaxKind.LessThanEqualsToken,
  ts.SyntaxKind.GreaterThanToken,
  ts.SyntaxKind.GreaterThanEqualsToken,
]);
/** An instant: what a length has to be put beside to say when a button is back. */
const INSTANT = /(time|at|last|press|now|start)[A-Za-z]*(seconds|ms|s)?$/i;

const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? // (the stack itself, and the tables)
        ["node_modules", "data", "actionWindows"].includes(e.name)
        ? []
        : sources(join(dir, e.name))
      : /\.tsx?$/.test(e.name) && !/\.test\.|\.d\.ts$/.test(e.name)
        ? [join(dir, e.name)]
        : [],
  );
export const productFiles = (): string[] =>
  ["analysis/src", "desktop/src"].flatMap((d) => sources(join(PACKAGES, d)));

const kindOf = (table: Record<string, readonly string[]>) =>
  new Map(Object.entries(table).flatMap(([k, ns]) => ns.map((n) => [n, k])));
const NAMES = kindOf(TRACKED);
const KEPT = kindOf(FIELDS);

export interface Reader {
  /** `<file>#<outermost function>` */
  at: string;
  kind: string;
  /** the reading; `.field`, `STANDING`, or `sum` for one worked out by hand */
  what: string;
}

function readingAt(n: ts.Node): [kind: string, what: string] | undefined {
  const p = n.parent;
  if (ts.isIdentifier(n)) {
    const declared =
      (ts.isFunctionDeclaration(p) ||
        ts.isVariableDeclaration(p) ||
        ts.isParameter(p) ||
        ts.isPropertyAssignment(p)) &&
      p.name === n;
    const ofAnother = ts.isPropertyAccessExpression(p) && p.name === n;
    const name = NAMES.get(n.text);
    if (name && !declared && !ofAnother) return [name, n.text];
    const field = KEPT.get(n.text);
    if (field && (ofAnother || (ts.isBindingElement(p) && !declared)))
      return [field, `.${n.text}`];
    // "what the ledger said" wherever the stack does not know
    if (n.text === "STANDING" && !declared && !ofAnother)
      return ["fallback", "STANDING"];
  }
  if (
    ts.isBinaryExpression(n) &&
    SUMS.has(n.operatorToken.kind) &&
    !(ts.isBinaryExpression(p) && SUMS.has(p.operatorToken.kind))
  ) {
    let length = false;
    let instant = false;
    const look = (x: ts.Node): void => {
      if (ts.isIdentifier(x)) {
        if (ARITHMETIC.test(x.text)) length = true;
        else if (INSTANT.test(x.text)) instant = true;
      }
      ts.forEachChild(x, look);
    };
    look(n);
    if (length && instant) return ["cooldown", "sum"];
  }
  return undefined;
}

export function readersIn(file: string, text: string): Reader[] {
  const source = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const out: Reader[] = [];
  const visit = (n: ts.Node, within: string): void => {
    if (ts.isTypeNode(n) || ts.isImportDeclaration(n) || ts.isExportDeclaration(n))
      return;
    if (ts.isInterfaceDeclaration(n) || ts.isTypeAliasDeclaration(n)) return;
    let here = within;
    if (!here && (ts.isFunctionDeclaration(n) || ts.isVariableDeclaration(n)))
      here = n.name?.getText() ?? "";
    const hit = readingAt(n);
    if (hit) out.push({ at: `${file}#${here || "(module)"}`, kind: hit[0], what: hit[1] });
    ts.forEachChild(n, (c) => visit(c, here));
  };
  visit(source, "");
  return out;
}

/** Exported functions that sound like a reading and are on neither list. */
export function unlistedExports(file: string, text: string): string[] {
  return [
    ...text.matchAll(/^export (?:async )?(?:function|const) (\w+)(.*)$/gm),
  ].flatMap(([, name, rest]) =>
    SOUNDS_LIKE.test(name!) &&
    !/^[A-Z0-9_]+$/.test(name!) &&
    !/^: (ReadonlySet|Set|Record|ReadonlyMap|string|number)\b/.test(rest!) &&
    !NAMES.has(name!) &&
    !ONLY_SOUNDS_LIKE[name!]
      ? [`${file}#${name}`]
      : [],
  );
}

/** reading → how often, by place */
export function productReaders(): Map<string, number> {
  const out = new Map<string, number>();
  for (const path of productFiles())
    for (const r of readersIn(relative(PACKAGES, path), readFileSync(path, "utf8"))) {
      const key = `${r.at}\t${r.kind}\t${r.what}`;
      out.set(key, (out.get(key) ?? 0) + 1);
    }
  return out;
}

export const VERDICTS = {
  stack: "asks the stack, and says what it does with an unknown",
  menu: "asks the stack; the menu's own gate takes an unproven card back",
  ledger: "the ledger's half of a reading, or reached with the stack off only",
  relay: "hands the answer on under a name that is itself tracked",
  model: "the ledger's own arithmetic, which the stack is built on too",
  fact: "what was logged, not whether a button was there",
  open: "says something of readiness the stack is not asked about",
  unsure: "not settled",
} as const;
export type Verdict = keyof typeof VERDICTS;

export interface Row {
  verdict: Verdict;
  count: number;
  note: string;
}
export const TABLE = join(import.meta.dirname, "readinessReaders.tsv");
/** `place \t kind \t reading \t count \t verdict \t note` */
export function tableRows(): Map<string, Row> {
  return new Map(
    readFileSync(TABLE, "utf8")
      .split("\n")
      .filter((l) => l && !l.startsWith("#"))
      .map((l) => {
        const [at, kind, what, count, verdict, note = ""] = l.split("\t");
        return [
          `${at}\t${kind}\t${what}`,
          { count: Number(count), verdict: verdict as Verdict, note },
        ];
      }),
  );
}
