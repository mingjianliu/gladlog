/**
 * Read-back grammar of the printed rows. Only syntax lives here. In particular
 * a timestamp is fmtTime's m:ss, never a test of whether a row exists.
 * Keep these exports alongside the renderer, including when a row is renamed.
 */
export const CLOCK_SOURCE = String.raw`(0|[1-9]\d*):([0-5]\d)`;
export const CLOCK_SPAN_SOURCE = `${CLOCK_SOURCE}–${CLOCK_SOURCE}`;
export const TIMELINE_STAMP = new RegExp(`^${CLOCK_SOURCE}\\s+$`);
export const PRINTED_DECIMAL = /^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/;
export const FIELD_SEPARATOR = "=";
export const COLUMN_SEPARATOR = " | ";
export const SPELL_SEPARATOR = " + ";

export const CARRIER_TAGS = {
  enemyCc: "[CC ON ENEMY]",
  matchEnd: "[MATCH END]",
  root: "[ROOT]",
  healing: "[HEALING]",
  avoided: "[CC AVOIDED?]",
  exposure: "[HEALER EXPOSURE]",
  vulnerable: "[VULNERABLE]",
  offensive: "[OFFENSIVE WINDOW]",
  defense: "[ENEMY DEF]",
  kick: "[KICK]",
} as const;

export const KICK_CLAUSE_HEADS = {
  firstSuccess: "first successful cast",
  first: "first cast",
  idleSuccess: "no successful cast",
  idle: "no cast",
  inside: "inside the lockout",
  own: "not ready yet — its own cooldown or the GCD",
  proven: "— still not ready after the lock",
  notReady: "not ready yet",
  span: "for 5s after the kick",
  death: "before dying",
  roundEnd: "before the round ended",
  afterKick: "after the kick",
  pressed: "pressed",
  rejected: "but rejected",
  after: "after the lockout",
  switched: "acted on another school",
  waited: "waited out the lockout",
  outside: "outside the locked school",
} as const;
export const MENU_TYPES = {
  death: "death-setup",
  sync: "missed-sync-window",
  kick: "kick-eaten",
  hoarded: "cd-hoarded",
  waste: "cd-waste",
  priorityMissed: "kick-priority-missed",
  priorityTeam: "kick-priority-team",
  backlash: "backlash-dispel",
  backlashWindow: "backlash-dispel-window",
} as const;
export const MENU_FIELDS = {
  time: "t=",
  units: "units=",
  facts: "facts={",
} as const;
export const MENU_ITEM = new RegExp(
  String.raw`^\s*- id=(.+?) type=(\S+) ${MENU_FIELDS.time}(\S+)(?: ${MENU_FIELDS.units}(.*?))? ${MENU_FIELDS.facts.slice(0, -1)}\{(.*)\}\s*$`,
);

// Optional facts may be absent, never silently reinterpreted as a new key.
const menuKeys = {
  hoarded: [
    "t",
    "crisisUnit",
    "crisisHpPct",
    "dmg2sPct",
    "readyCds",
    "rangeEvidence",
    "own",
    "refDeathSpent",
    "refDeathHeld",
    "refN",
    "attempted",
    "attemptedAt",
    "freeAfterAttemptS",
    "windowS",
    "crisisUnitSaved",
    "teamAnswered",
    "pressedLate",
    "spentElsewhere",
    "ownerCc",
    "ownerFreeS",
    "ownerFreeLongestS",
    "ownBurstPressed",
    "otherAttempts",
  ],
  waste: [
    "spell",
    "unit",
    "costNorm",
    "attempted",
    "readTo",
    "logRanTo",
  ],
  priorityMissed: [
    "t",
    "healer",
    "heal",
    "castS",
    "target",
    "targetHpPct",
    "healK",
    "healCasts",
    "healedWhom",
    "windowFrom",
    "windowTo",
    "kick",
    "kickRangeYd",
    "kickNeverUsed",
    "kickReadyForS",
    "kicker",
    "kickerYd",
    "distanceYd",
    "reachYd",
    "othersFeasible",
    "youChannelling",
    "refNCompleted",
    "refNInterrupted",
    "refDeathCompleted",
    "refDeathInterrupted",
    "refContrast",
  ],
  priorityTeam: [
    "t",
    "healer",
    "heal",
    "castS",
    "target",
    "targetHpPct",
    "healK",
    "healCasts",
    "healedWhom",
    "windowFrom",
    "windowTo",
    "ownerWhy",
    "teammates",
    "refNCompleted",
    "refNInterrupted",
    "refDeathCompleted",
    "refDeathInterrupted",
    "refContrast",
  ],
  backlash: [
    "t",
    "target",
    "debuff",
    "stacks",
    "targetHpPct",
    "backlash",
    "backlashLanded",
    "healTrend",
    "selfDmgTrend",
    "coRemoved",
    "cdCcTarget",
    "cdCcSpell",
    "cdCcT",
    "cdCcDurationS",
    "cdCcBlockedS",
    "cdCcDr",
    "refKey",
    "refN",
    "refRemovedK",
    "refHealLostK",
    "refBacklashDmgK",
    "refCcExposureS",
  ],
  backlashWindow: [
    "t",
    "target",
    "debuff",
    "stacks",
    "targetHpPct",
    "dots",
    "reason",
    "backlash",
    "immuneBuff",
    "casterDmgAfterK",
    "refKey",
    "refND",
    "refNL",
    "refDeathDispelled",
    "refDeathLeft",
    "refNetK",
  ],
  kick: [
    "t",
    "interrupted",
    "kick",
    "source",
    "lockout",
    "lockedSchool",
    "kickSilence",
    "yourReachYd",
    "kickRangeYd",
    "kickLandedFromYd",
    "outRangeable",
    "sourceDistYd",
    "sourceKickReadyAtCastStart",
    "nearestKickerDistYd",
    "nearestKicker",
    "kickersInRange",
    "maxKickRangeYd",
    "youImmobileAtCastStart",
    "youImmobileEndedS",
    "kickDepthPct",
    "kickImmunityEnded",
    "phase",
    "channelS",
    "channelPressTarget",
    "ccInWindowS",
    "postKick",
    "ourLowUnit",
    "ourLowPct",
    "ourLowT",
    "theirLowUnit",
    "theirLowPct",
    "theirLowT",
    "ourDeathUnit",
    "ourDeathT",
    "theirDeathUnit",
    "theirDeathT",
    "enemyBurst",
    "ourBurst",
    "burstReady",
    "castStartT",
    "burstAfterCastStart",
    "yourCancels",
    "cancelsBeforeThisKick",
    "yourCancelMedianPct",
    "baitedKicks",
    "baitedBeforeThisKick",
    "baitedThisKickerT",
    "stoppedJustBefore",
    "sameKicker",
  ],
  sync: [
    "t",
    "windowEndT",
    "healer",
    "cc",
    "dr",
    "durationS",
    "readyCds",
    "enemyMinHpPct",
    "enemyMinHpUnit",
    "pressedAfter",
    "readyFrom",
    "holderCc",
    "alsoHeldAt",
    "endedBy",
    "enteredNextLock",
    "priorPress",
    "setupBy",
    "alsoHeldSetupBy",
    "refusedInLock",
    "ownerFollowUpCc",
    "refN",
    "refKillEntered",
    "refKillUnentered",
    "cellKey",
  ],
} as const;

export const MENU_FACT_KEYS: Readonly<
  Record<keyof typeof menuKeys, ReadonlySet<string>>
> = {
  kick: new Set(menuKeys.kick),
  sync: new Set(menuKeys.sync),
  hoarded: new Set(menuKeys.hoarded),
  waste: new Set(menuKeys.waste),
  priorityMissed: new Set(menuKeys.priorityMissed),
  priorityTeam: new Set(menuKeys.priorityTeam),
  backlash: new Set(menuKeys.backlash),
  backlashWindow: new Set(menuKeys.backlashWindow),
};

export const MENU_KIND_BY_TYPE = new Map<string, keyof typeof menuKeys>(
  (Object.keys(menuKeys) as (keyof typeof menuKeys)[]).map((kind) => [
    MENU_TYPES[kind],
    kind,
  ]),
);

// Check both directions against inferred production rows, *before* their
// return type widens facts to Record<string,string>. Optional spreads count
// as writes. This checks inferred keys only. Spreading a Record may erase
// its index signature, so serialization also checks the final object.
type MenuKey<K extends keyof typeof menuKeys> = (typeof menuKeys)[K][number];
type WrittenKeys<F> = F extends unknown ? keyof F : never;
export type ExactMenuRows<
  K extends keyof typeof menuKeys,
  R extends { facts: object }[],
> =
  Exclude<WrittenKeys<R[number]["facts"]>, MenuKey<K>> extends never
    ? Exclude<MenuKey<K>, WrittenKeys<R[number]["facts"]>> extends never
      ? R
      : { missing: Exclude<MenuKey<K>, WrittenKeys<R[number]["facts"]>> }
    : { unknown: Exclude<WrittenKeys<R[number]["facts"]>, MenuKey<K>> };

export const FACT_NAME = /^[A-Za-z][A-Za-z0-9_]*$/;
export const ROSTER_ROW =
  /^\s*<unit id="([1-9]\d*)" name="([^"]+)" spec="([^"]+)" role="(log owner|teammate|enemy)">\s*$/;
export const ROSTER_START = /^\s*<\s*unit\b/i;

// timelineHelpers.renderHealingBlock, including the no-buckets form.
export const NO_HEALING = "No healing logged during this window";
export const HEALING_BUCKET =
  /^(\d+(?:\.\d+)?)–(\d+(?:\.\d+)?)s: -?\d+(?:\.\d+)?k HPS(?: \(round over\))?$/;
export const OVERHEAL_FIELD = /^Overheal: (\d+(?:\.\d+)?)%$/;
export const KARMA_FEED_LABELS = {
  untraced: "nothing absorbed traced to a cast",
  under1k: "under 1k each",
  before: "pressed before that",
  rest: "procs / auto-attacks / pets",
  dots: "DoTs already ticking",
} as const;
export const KARMA_FEED = "fed by";
export const KARMA_FEED_LEAD = COLUMN_SEPARATOR + KARMA_FEED;
export const KARMA_TOTAL = new RegExp(
  `^absorbed (\\d+)k in all by ${CLOCK_SOURCE}$`,
);
export const BURST_HEADER = new RegExp(
  `^\\s*Burst #(\\d+) — ${CLOCK_SPAN_SOURCE} \\| (.+)$`,
);
export const BURST_SPELL = new RegExp(`^[^+|]+ ${CLOCK_SPAN_SOURCE}$`);
export const VULNERABLE_SPAN = new RegExp(`^\\s+${CLOCK_SPAN_SOURCE}\\s`);
export const SPIKE_PLACEMENT = new RegExp(
  `^\\s+${CLOCK_SPAN_SOURCE} \\| peak spike \\d+(?:\\.\\d+)?M on .+? over ${CLOCK_SPAN_SOURCE}(.*?) \\| CDs:`,
);

export const CC_NOTE_ROW = new RegExp(`^\\s*${CLOCK_SOURCE}\\s+\\[`);
export const CONTROL_NOTE_TAG = new RegExp(
  `^\\s*${CLOCK_SOURCE}\\s+\\[CC ON (?:TEAM|ENEMY)\\]`,
);
export const DAMAGE_ON_TARGET = "your damage on it";
export const BURST_ROW_START = /^\s*burst\s*#/i;
export const SINGLE_SPELL = /^(?!.*(?:\d+:|[+|–]))\S.*$/;
export const KARMA_PART_SEPARATOR = " · ";

// Historical readers accept non-canonical timestamps. Keep their wider
// discovery syntax separate from the strict decoding grammar.
export const BURST_LEDGER_LINE =
  /^\s*Burst #(\d+) — (\d+):(\d{2})–(\d+):(\d{2}) \|/;
export const OFFENSIVE_WINDOW_HEADER =
  /^\s*\d+:\d{2}\s+\[OFFENSIVE WINDOW\]\s+(\d+):(\d{2})–(\d+):(\d{2}) \| (.*) \| CDs: /;
export const MENU_LINE_TYPE = /\btype=(\S+)/;

// First tags in the timeline time column. Inline spell outcomes, e.g.
// [IMMUNE] and [DR: ...], belong to the row body, not this vocabulary.
export const TIMELINE_TAGS: ReadonlySet<string> = new Set([
  ...Object.values(CARRIER_TAGS),
  "[BUFF FADED]",
  "[BURST ANSWERED]",
  "[CAST STOPPED]",
  "[CC BOOKMARK]",
  "[CC BROKEN]",
  "[CC CAST]",
  "[CC NOT LANDED]",
  "[CC ON TEAM]",
  "[CC REMOVED]",
  "[CD PRIOR]",
  "[CLEANSE]",
  "[CONSEQ]",
  "[DEATH]",
  "[DEFENSIVE AVAILABLE]",
  "[DISARM]",
  "[DMG SPIKE]",
  "[DR CLASH]",
  "[ENEMY BUFF]",
  "[ENEMY BUFF END]",
  "[ENEMY CD]",
  "[ENEMY CLEANSE]",
  "[ENEMY HARD CAST]",
  "[ENEMY HEAL CD]",
  "[ENEMY PURGE]",
  "[ENEMY SUMMON]",
  "[ENEMY TRINKET]",
  "[ENEMY UTILITY]",
  "[FORCED TRINKET]",
  "[GRIP]",
  "[GROUNDED]",
  "[HEALER CC]",
  "[INACTIVITY]",
  "[KILL]",
  "[MANA]",
  "[MINOR DISPELS]",
  "[MISSED PURGE OPPORTUNITY]",
  "[PASSIVE]",
  "[PEEL OPTION]",
  "[PRESS]",
  "[PURGE]",
  "[REFLECTED]",
  "[REJECTED]",
  "[ROSTER]",
  "[ROT PRESSURE]",
  "[SHIELD ON ENEMY]",
  "[SILENCE]",
  "[STACKED DEFENSIVES]",
  "[STATE]",
  "[TEAM]",
  "[TRINKET]",
  "[UNCLEANSED DEBUFF]",
  "[UNIT DESTROYED]",
  "[UNUSED]",
  "[YOU]",
]);

// Parameterized tags in the timestamp column. Position analysis prints
// its opening-distance rows with the same m:ss prefix as the timeline.
export function isKnownPrimaryTag(tag: string): boolean {
  return (
    TIMELINE_TAGS.has(tag) ||
    /^\[DAMPENING ALERT: \d+%\]$/.test(tag) ||
    /^\[(?:Low|Moderate|High|Critical) burst\]$/.test(tag)
  );
}
