/**
 * What the product says Cloak of Shadows 31224 does (FIX-CLOAK, user ruling
 * C, 2026-12-27) — one source for the `[ENEMY DEF]` label, its legends and
 * the gates that re-parse them.
 *
 * The aura is two things. The press triggers about a second of magic immunity
 * (DB2 effect 64 → 35729, 1,000 ms; the log writes no row for it, so the
 * second is inferred), then the 5 s aura itself is DB2 aura 186, −200 % spell
 * hit: attacks that roll to hit as spells miss, while magic damage from melee
 * or ranged rolls, or that cannot miss, still lands. 687 archives, direct hits
 * after the first second: spell-roll magic missed 95.7 % of 4,110 (baseline
 * 0.22 %), melee-roll magic 3.3 % of 487, ranged-roll 0 of 71. `immune to
 * magic, 5.0s` said none of it was possible.
 *
 * Wording only: the mask every predicate reads (`limitedImmunitySchoolMask`)
 * is unchanged. KILL ATTEMPTS keeps that mask too, less the magic that landed
 * through the aura after its first second (`cloakLandedMagic.ts`).
 */
import type { ICombatUnit } from "@gladlog/parser-compat";

import {
  CLOAK_AURA_LOGGED_LATE_TAG,
  CLOAK_OF_SHADOWS_ID,
  CLOAK_OF_SHADOWS_LABEL_RE_SRC,
  CLOAK_OF_SHADOWS_SHORT_LABEL,
} from "../data/cloakOfShadowsLabel";
import { talentMitigationModifiersFor } from "../data/talentMitigationModifiers";
import {
  type IEnemyDefensiveEvent,
  renderedObservedSeconds,
} from "./enemyDefensives";
import { talentModifierOwnershipOf } from "./talentOwnership";

/** +2 s (DB2 aura 107 on class mask 0/65536, the Cloak's own) */
const ETHEREAL_CLOAK_ID = "457022";
/** −20 to the Cloak's physical aura-87 effect (DB2 effect 1252137, the same
 * mask) — priced in `talentMitigationModifiers.ts` */
const BAIT_AND_SWITCH_ID = "457034";

type TalentHolder = Parameters<typeof talentModifierOwnershipOf>[0];

/** `Bait and Switch: 20% less physical damage taken (game data)` */
export function baitAndSwitchWords(): string {
  const pct = talentMitigationModifiersFor(CLOAK_OF_SHADOWS_ID).find(
    (m) => m.talentSpellId === BAIT_AND_SWITCH_ID,
  )?.modPct;
  return `Bait and Switch: ${pct}% less physical damage taken (game data)`;
}

/** The end of a Cloak line whose rogue has Bait and Switch
 * (`talentModifierOwnershipOf`: the loadout, or a successful cast of the
 * talent's own id); "" when it does not, or cannot be read. */
export function baitAndSwitchClause(rogue: TalentHolder): string {
  return talentModifierOwnershipOf(rogue, BAIT_AND_SWITCH_ID) === "yes"
    ? ` | ${baitAndSwitchWords()}`
    : "";
}

/** DB2 35729, the immunity the press triggers: 1,000 ms. */
export const CLOAK_FIRST_PART_S = 1;

/** A Cloak line's printed length that says its first part alone. Asked of the
 * number the line prints (`renderedObservedSeconds`), by the producer and by
 * the gate that re-parses it: 0.96 s prints `1.0s` and says both parts. */
export const cloakLengthIsFirstPart = (printedSeconds: number): boolean =>
  printedSeconds < CLOAK_FIRST_PART_S;

type CloakEvidence = Pick<
  IEnemyDefensiveEvent,
  | "atSeconds"
  | "pressSeconds"
  | "noPressLogged"
  | "unseenPress"
  | "observedSeconds"
  | "endNotLogged"
  | "durationIsLowerBound"
>;

/** Its press and its end are in the log, and the length it prints is the
 * first part's. The round's end is an end here: nothing after it is told. */
function printsFirstPartLength(
  d: CloakEvidence,
): d is CloakEvidence & { pressSeconds: number; observedSeconds: number } {
  return (
    d.pressSeconds !== undefined &&
    !d.noPressLogged &&
    !d.unseenPress &&
    !d.endNotLogged &&
    !d.durationIsLowerBound &&
    d.observedSeconds !== undefined &&
    cloakLengthIsFirstPart(renderedObservedSeconds(d.observedSeconds))
  );
}

/** Did the aura end a second or more after the press, unrounded? (1e-6: the
 * seconds are differences of the log's milliseconds, in floating point.) */
const endedPastFirstPart = (d: {
  atSeconds: number;
  pressSeconds: number;
  observedSeconds: number;
}): boolean =>
  d.atSeconds + d.observedSeconds - d.pressSeconds >= CLOAK_FIRST_PART_S - 1e-6;

/**
 * Does this Cloak's line say the first part alone? A press the log does not
 * show, or an end it does not, answers no: the part seen may be the later one.
 * So does an aura row that came late, or a second one of the same press
 * (`cloakAuraLoggedLate`).
 */
export const cloakEndedInFirstPart = (d: CloakEvidence): boolean =>
  printsFirstPartLength(d) && !endedPastFirstPart(d);

/** Does its line print less than the first part's second though the aura
 * ended a second or more after the press? The line says both parts and
 * carries `CLOAK_AURA_LOGGED_LATE_TAG`: the text alone could not tell it from
 * a first part. */
export const cloakAuraLoggedLate = (d: CloakEvidence): boolean =>
  printsFirstPartLength(d) && endedPastFirstPart(d);

const CLOAK_LINE_RE = new RegExp(
  String.raw`\[ENEMY DEF\].* \((${CLOAK_OF_SHADOWS_LABEL_RE_SRC})[,)]`,
);

/** The Cloak's label on a rendered `[ENEMY DEF]` line; undefined on any other
 * line. */
export const cloakOfShadowsLabelOf = (line: string): string | undefined =>
  CLOAK_LINE_RE.exec(line)?.[1];

/** A rendered `[ENEMY DEF]` line of the Cloak in the words above. */
export const isCloakOfShadowsLine = (line: string): boolean =>
  cloakOfShadowsLabelOf(line) !== undefined;

const RECAP_LABEL = new RegExp(
  String.raw`^\s*Mitigation audit: Cloak of Shadows (?:\(magic damage\) )?\((${CLOAK_OF_SHADOWS_LABEL_RE_SRC})\) was up `,
);

/** The physical reduction, where present, has a separate arithmetic line. */
export const cloakRecapLabelOf = (line: string): string | undefined =>
  RECAP_LABEL.exec(line)?.[1];

/** Print one legend for enemy defenses and friendly death recaps combined.
 * Include Ethereal Cloak only for a rogue whose line is present and who
 * has the talent (`talentModifierOwnershipOf`: the loadout, or a successful
 * cast of the talent's own id), never for a 7 s length. */
export function cloakOfShadowsLegends(
  enemyDefLines: readonly string[],
  enemies: readonly ICombatUnit[],
  enemyPid: (name: string) => string,
  recaps: readonly { line: string; rogue?: ICombatUnit }[] = [],
): string[] {
  const lines = enemyDefLines.filter(isCloakOfShadowsLine);
  if (lines.length === 0 && recaps.length === 0) return [];
  const ethereal =
    recaps.some(
      ({ rogue }) =>
        rogue && talentModifierOwnershipOf(rogue, ETHEREAL_CLOAK_ID) === "yes",
    ) ||
    enemies.some(
      (e) =>
        lines.some((l) => l.includes(`   ${enemyPid(e.name)} (`)) &&
        talentModifierOwnershipOf(e, ETHEREAL_CLOAK_ID) === "yes",
    );
  return [
    recaps.length
      ? "    `brief magic immunity, then resists most harmful spells` = Cloak of Shadows; the time shown measures the aura (only its overlap with the final window in a death recap). Incoming damage includes absorbed amounts."
      : "    `brief magic immunity, then resists most harmful spells` = Cloak of Shadows; Ts is the length of the aura as the log shows it, not of the immunity alone.",
    "    For roughly the first second after the press, nearly all direct magic hits in the logs checked were logged as IMMUNE; this",
    "    timing is inferred, the log does not mark it. After that, most spell-based magic attacks miss; magic attacks using melee or",
    "    ranged hit checks, and attacks that cannot miss, can still land. Physical attacks can land throughout. Assess crowd control",
    "    separately from damage. The two parts are how the aura works in general, not a claim that both were seen that time. KILL",
    "    ATTEMPTS uses a separate coverage rule;",
    ...(lines.some((l) => l.includes(CLOAK_AURA_LOGGED_LATE_TAG))
      ? [
          `    \`${CLOAK_AURA_LOGGED_LATE_TAG}\` = the aura row came later than the press, so the length shown starts after the Cloak began;`,
          "    the first part may already have passed;",
        ]
      : []),
    ...(recaps.some(
      ({ line }) => cloakRecapLabelOf(line) === CLOAK_OF_SHADOWS_SHORT_LABEL,
    ) ||
    lines.some((l) => cloakOfShadowsLabelOf(l) === CLOAK_OF_SHADOWS_SHORT_LABEL)
      ? [
          "    `brief magic immunity` alone = the aura was seen for less than about a second after the press, so the second part is not shown",
          "    to have begun;",
        ]
      : []),
    ...(ethereal
      ? [
          "    Ethereal Cloak (talent identified from the loadout or a logged successful cast under the talent's own spell ID): the aura usually lasts 7 s.",
          "    In the 2 s it adds, magic attacks using melee or ranged hit checks and attacks that cannot miss have not been checked;",
        ]
      : []),
    ...(lines.some((l) => l.includes(` | ${baitAndSwitchWords()}`))
      ? [
          `    \`${baitAndSwitchWords()}\` = talent identified from the loadout or a logged successful cast under the talent's own spell ID; the number is the game's own, not measured in this match;`,
        ]
      : []),
  ];
}

/** The `immune to magic` / `immune to physical` legend. A round that prints
 * the Cloak in its own words leaves it out of the examples; any other round
 * keeps the sentence as it was. */
export const schoolImmunityLegend = (cloakPrinted: boolean): string =>
  `    \`immune to magic\` / \`immune to physical\` = an immunity to those schools only — the other school still hits (${cloakPrinted ? "" : "Cloak of Shadows, "}Blessing of Protection, Blessing of Spellwarding);`;
