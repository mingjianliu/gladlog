/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units, spellCastEvents) */
/**
 * scan5/t288.ts — ticket T288 (audit-1215 07 D1): one button press that
 * writes two `SPELL_CAST_SUCCESS` rows under two ids, both read as presses.
 * Felblade 232893 (the button: one DUMMY effect, DB2 12.1.5) writes the
 * 213243 row of its hit (SCHOOL_DAMAGE + ENERGIZE) at the same target 0–199
 * ms before it; `[ROOT] … cast N spells on others meanwhile` listed
 * `Felblade → X, Felblade → X` for one press.
 *
 *  - `pressTwinRow`: the forward check of `COMPANION_CAST_ROWS` (Curated-List
 *    Rule): every player's cast row the product reads as a press
 *    (`isNoPressRow` false — the press filter the readers share) with
 *    another such row of the same caster under ANOTHER id, the same English
 *    name, at the same target, within `TWIN_MS`. Kind = `<name> <id>+<id>`
 *    (the pair, ids sorted). Checked = the press rows judged. Each round is
 *    judged once (`firstOwnerOfRound`).
 *    Out of the total (T436, GH #244): a button and its own second stage
 *    (`SECOND_STAGE_PRESSES` — Alter Time 342245 and its return 342247) are
 *    two presses the player made, however close; kind `TWO_PRESSES`.
 */
import { SECOND_STAGE_PRESSES } from "@gladlog/analysis/src/data/secondStagePresses";
import { isNoPressRow } from "@gladlog/analysis/src/utils/castPress";

import { type IRoundCtx, nameOf, successesOf, tsOf } from "./ctx";

export const CHECKS = ["pressTwinRow"] as const;

const TWO_PRESSES = "two presses: a button and its second stage";
export const OUT_OF_TOTAL: ReadonlySet<string> = new Set([
  `pressTwinRow|${TWO_PRESSES}`,
]);
/** is one of the two ids the registered second stage of the other */
const isSecondStagePair = (a: string, b: string): boolean =>
  SECOND_STAGE_PRESSES.get(a)?.firstStageId === b ||
  SECOND_STAGE_PRESSES.get(b)?.firstStageId === a;

/** the widest lead of a companion row measured (Felblade 199 ms, 1215) plus
 * margin: two presses of one name at one target this close are one press */
const TWIN_MS = 250;

export function run(ctx: IRoundCtx): void {
  if (!ctx.firstOwnerOfRound) return;
  for (const u of ctx.players as any[]) {
    const rows = successesOf(u);
    // in time order (codex T288-1 #4: a row logged out of order read a
    // pair 1 s apart as `-1000 ms`)
    const presses = rows
      .filter((r) => !!r.spellId && !!r.destUnitId && !isNoPressRow(r, rows))
      .sort((x, y) => tsOf(x) - tsOf(y));
    for (const [i, a] of presses.entries()) {
      ctx.bump("pressTwinRow");
      const name = nameOf(a.spellId, a.spellName ?? "");
      if (!name) continue;
      // the pair is reported once, from its earlier row
      const j = presses.findIndex(
        (o, k) =>
          k > i &&
          o.spellId !== a.spellId &&
          o.destUnitId === a.destUnitId &&
          tsOf(o) - tsOf(a) <= TWIN_MS &&
          nameOf(o.spellId, o.spellName ?? "") === name,
      );
      if (j < 0) continue;
      const b = presses[j];
      const ids = [String(a.spellId), String(b.spellId)].sort();
      ctx.violate(
        "pressTwinRow",
        isSecondStagePair(ids[0]!, ids[1]!)
          ? TWO_PRESSES
          : `${name} ${ids.join("+")}`,
        tsOf(a),
        // both rows' log lines (codex #5: two pairs at one ms of one target)
        `${ctx.roundKey}|${u.id}|${a.logLine?.lineIndex ?? tsOf(a)}|${b.logLine?.lineIndex ?? tsOf(b)}`,
        `${name}: ${a.spellId} and ${b.spellId} ${tsOf(b) - tsOf(a)} ms apart at ${a.destUnitName ?? a.destUnitId} (${((tsOf(a) - ctx.start) / 1000).toFixed(2)}s), both read as presses`,
      );
    }
  }
}
