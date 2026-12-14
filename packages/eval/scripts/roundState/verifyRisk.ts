/** Recompute every held-out prediction in the actual TS runtime, including
 * feature extraction, and compare with scikit-learn on the same frame IDs. */
import { readdirSync, readFileSync } from "node:fs";

import { scoreRoundRisk } from "@gladlog/analysis/src/utils/roundRisk";

import { readCapture } from "./readCapture";
const root = process.argv[2];
const rows = readFileSync(root + "/product/heldout.i32");
const values = readFileSync(root + "/product/heldout.f64");
let offset = 0,
  cursor = 0,
  abstained = 0,
  maxError = 0;
if (!rows.length || rows.length * 2 !== values.length)
  throw Error("missing reference");
for (const file of readdirSync(root + "/out")
  .filter((x) => x.endsWith(".gz"))
  .sort((a, b) => parseInt(a) - parseInt(b))) {
  const { players, frames } = JSON.parse(readCapture(root, file.slice(0, -3)));
  for (const { units, t } of frames) {
    if (
      cursor * 4 < rows.length &&
      rows.readInt32LE(cursor * 4) < offset + units.length
    ) {
      const scores = scoreRoundRisk(players, units, t);
      for (const [i, score] of scores.entries()) {
        if (
          cursor * 4 >= rows.length ||
          offset + i !== rows.readInt32LE(cursor * 4)
        )
          continue;
        // Historical exports include predictions with no observed HP.
        // Production must abstain on exactly these rows, even on old captures.
        if (units[i].hp === null) {
          if (score !== null) throw Error("score without health " + cursor);
          abstained++;
          cursor++;
          continue;
        }
        if (score === null || !Number.isFinite(score))
          throw Error("missing prediction " + cursor);
        maxError = Math.max(
          maxError,
          Math.abs(score - values.readDoubleLE(cursor * 8)),
        );
        cursor++;
      }
    }
    offset += units.length;
  }
}
console.log({ checked: cursor - abstained, abstained, maxError });
if (cursor === abstained || cursor * 4 !== rows.length || !(maxError < 1e-10))
  throw Error("prediction mismatch");
