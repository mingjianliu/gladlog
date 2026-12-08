/**
 * Haste rating → haste (pipeline T369, GH #219 step 3): the two official
 * pieces the cooldown ledger needs to turn COMBATANT_INFO's haste rating into
 * a haste factor.
 *
 * 1. The rating one percent of haste costs at the arena level — the client
 *    GameTable `CombatRatings` (FileDataID 1391669), row = level, columns
 *    "Haste - Melee" / "Haste - Ranged" / "Haste - Spell" (asserted equal).
 *    12.0.1 … 12.1.5: 44 at level 90. The Mastery column is 46 rating
 *    per point at that level, used for Scatter Shot's logged range floor.
 * 2. The secondary-stat diminishing curve — DB2 `CurvePoint`, CurveID 21024
 *    (the id the public simulator applies to every secondary rating): x = the
 *    percent the rating buys before diminishing, y = after. 12.0.1 … 12.1.5:
 *    (0,0) (30,30) (40,39) (50,47) (60,54) (80,66) (100,76) (200,126).
 *    Nothing in DB2 names the curve's use, so the id is checked by shape on
 *    every run: 21024 must be the ONLY curve that starts at (0,0), runs on the
 *    identity to (30,30) and stays below it after with falling slopes — a
 *    renumbering fails here instead of silently reading another curve.
 *
 * Corpus check (T369, 605 + 1215 raw logs, hard-cast durations against the
 * logged rating): the conversion is 43 ± 1 rating per percent below 30 %; the
 * curve's range is barely reached (players top out near 42 % raw, where it
 * changes the speed by < 1 %).
 *
 * Usage: DATAGEN_BUILD=<build> [DATAGEN_CACHE=<dir>] npx tsx
 *   packages/analysis/scripts/datagen/genHasteRating.ts [build]
 */
import { writeArtifact } from "./lib/emit";
import {
  assertColumns,
  fetchGameTable,
  fetchTable,
  parseCsv,
  resolveBuild,
} from "./lib/wagoCsv";

const COMBAT_RATINGS_FDID = 1391669;
const ARENA_LEVEL = 90;
const DR_CURVE_ID = "21024";
const HASTE_COLUMNS = ["Haste - Melee", "Haste - Ranged", "Haste - Spell"];

type Point = [number, number];

/** starts at (0,0), identity to (30,30), below it after, slopes falling */
function isSecondaryDrShape(pts: Point[]): boolean {
  if (pts.length < 4) return false;
  if (pts[0]![0] !== 0 || pts[0]![1] !== 0) return false;
  if (pts[1]![0] !== 30 || pts[1]![1] !== 30) return false;
  let prevSlope = 1;
  for (let i = 2; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1]!;
    const [x1, y1] = pts[i]!;
    if (x1 <= x0 || y1 >= x1) return false;
    const slope = (y1 - y0) / (x1 - x0);
    if (slope <= 0 || slope > prevSlope + 1e-9) return false;
    prevSlope = slope;
  }
  return true;
}

async function main() {
  const build = await resolveBuild(process.argv[2]);
  const cacheDir = process.env.DATAGEN_CACHE ?? undefined;

  const gt = (
    await fetchGameTable(COMBAT_RATINGS_FDID, "CombatRatings", build, cacheDir)
  )
    .split(/\r?\n/)
    .filter((l) => l.trim() !== "")
    .map((l) => l.split("\t"));
  const header = gt[0]!;
  for (const c of ["Level", ...HASTE_COLUMNS, "Mastery"]) {
    if (!header.includes(c)) throw new Error(`CombatRatings: no column ${c}`);
  }
  const row = gt.find(
    (r) => Number(r[header.indexOf("Level")]) === ARENA_LEVEL,
  );
  if (!row) throw new Error(`CombatRatings: no row for level ${ARENA_LEVEL}`);
  const haste = HASTE_COLUMNS.map((c) => Number(row[header.indexOf(c)]));
  if (!haste.every((v) => Number.isFinite(v) && v > 0 && v === haste[0])) {
    throw new Error(
      `CombatRatings level ${ARENA_LEVEL}: haste columns ${haste}`,
    );
  }
  const masteryRatingPerPoint = Number(row[header.indexOf("Mastery")]);
  if (!Number.isFinite(masteryRatingPerPoint) || masteryRatingPerPoint <= 0) {
    throw new Error(
      `CombatRatings level ${ARENA_LEVEL}: mastery ${masteryRatingPerPoint}`,
    );
  }

  const cp = parseCsv(await fetchTable("CurvePoint", build, cacheDir));
  assertColumns(
    cp.header,
    ["CurveID", "OrderIndex", "Pos_0", "Pos_1"],
    "CurvePoint",
  );
  const curves = new Map<string, { o: number; p: Point }[]>();
  for (const r of cp.rows) {
    const id = r.CurveID!;
    if (!curves.has(id)) curves.set(id, []);
    curves
      .get(id)!
      .push({ o: Number(r.OrderIndex), p: [Number(r.Pos_0), Number(r.Pos_1)] });
  }
  const pointsOf = (id: string): Point[] =>
    (curves.get(id) ?? []).sort((a, b) => a.o - b.o).map((x) => x.p);
  const shaped = [...curves.keys()].filter((id) =>
    isSecondaryDrShape(pointsOf(id)),
  );
  if (shaped.length !== 1 || shaped[0] !== DR_CURVE_ID) {
    throw new Error(
      `CurvePoint: the secondary-stat DR shape is on curve(s) [${shaped.join(", ")}], expected exactly ${DR_CURVE_ID}`,
    );
  }

  const out = {
    meta: {
      producer: "packages/analysis/scripts/datagen/genHasteRating.ts",
      build,
      source: `GameTable CombatRatings (FileDataID ${COMBAT_RATINGS_FDID}) level ${ARENA_LEVEL} ${HASTE_COLUMNS.join(" / ")} / Mastery; DB2 CurvePoint CurveID ${DR_CURVE_ID} (checked by shape: the only curve that is the identity to 30 and below it after)`,
    },
    level: ARENA_LEVEL,
    hasteRatingPerPercent: haste[0]!,
    masteryRatingPerPoint,
    drCurveId: Number(DR_CURVE_ID),
    drCurve: pointsOf(DR_CURVE_ID),
  };
  const outPath = new URL(
    "../../src/data/hasteRatingGenerated.json",
    import.meta.url,
  ).pathname;
  writeArtifact(outPath, JSON.stringify(out, null, 2) + "\n");
  console.log(
    `hasteRatingGenerated.json: ${haste[0]} rating per 1 % at level ${ARENA_LEVEL}, curve ${DR_CURVE_ID} ${out.drCurve.length} points (build ${build})`,
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
