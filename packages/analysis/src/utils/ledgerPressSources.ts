/**
 * Where the prompt's cooldown ledger takes a press from (`buildCooldownEntry`'s
 * `rawCasts`), and which buttons each source prices. A source that names its
 * buttons has to say of every one of them whether the readers that go second
 * by second spend it too (`CASTLESS_PRESSES`) or not, and why
 * (`CASTLESS_NO_SPEND`): castlessPresses.test.ts holds this list to the
 * ledger's code and the two tables to this list, so a recovery added to the
 * ledger alone fails there.
 */
import { AURA_ONLY_ACTIVATION_IDS } from "../data/auraActivation";
import { ENEMY_IMMUNITY_EXTERNAL_CASTS } from "../data/spellIdLists";
import { PRESS_PROOF_AURA_IDS } from "./hiddenPress";

export interface LedgerPressSource {
  /** the buttons it prices off a named piece of evidence */
  readonly buttons: readonly string[];
  /** …and what it takes for any button at all */
  readonly any?: string;
}
/** by the name of the list in `rawCasts` */
export const LEDGER_PRESS_SOURCES: Readonly<Record<string, LedgerPressSource>> = {
  castRawCasts: { buttons: [], any: "the button's own cast row" },
  auraRawCasts: { buttons: Object.keys(AURA_ONLY_ACTIVATION_IDS) },
  markerRawCasts: {
    buttons: Object.entries(ENEMY_IMMUNITY_EXTERNAL_CASTS).flatMap(
      ([cast, aura]) => (cast === aura ? [] : [cast]),
    ),
  },
  cocoonRawCasts: { buttons: ["116849"] },
  hiddenRawCasts: {
    buttons: [...PRESS_PROOF_AURA_IDS.keys()],
    any: "an own aura listed anew when the unit is stated again: pressed out of sight, some time before",
  },
  effectRawCasts: {
    buttons: [],
    any: "an effect only the button leaves, in a round with no other trace of a press: pressed at the latest then",
  },
};
