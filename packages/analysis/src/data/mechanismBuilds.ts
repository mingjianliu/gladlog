// Inclusive live-build ranges. Extend only the reviewed mechanism after checking
// its DB2 rows and corpus witnesses. A shared default upper bound would let one
// review silently enable unrelated mechanisms.
export const ranges = {
  // Refresh check for SET_BONUS_DURATION_ROWS["1302255"] in classSetBonuses.
  genesisFourPieceDuration: ["12.1.7.71319", "12.1.7.71319"],
  darkEnlightenmentGcd: ["12.1.7.71319", "12.1.7.71319"],
  powerInfusionGcd: ["12.1.7.71319", "12.1.7.71319"],
  localGcdFloor: ["12.1.7.71319", "12.1.7.71319"],
  openingHaste: ["12.1.7.71319", "12.1.7.71319"],
  bearTheBurdenMana: ["12.1.7.71319", "12.1.7.71319"],
  surgeMana: ["12.1.7.71319", "12.1.7.71319"],
  selectedInstants: ["12.1.7.71319", "12.1.7.71319"],
  naturesSwiftness: ["12.1.7.71319", "12.1.7.71319"],
  spiritfont: ["12.1.7.71319", "12.1.7.71319"],
  unwaveringWill: ["12.1.7.71319", "12.1.7.71319"],
  treeOfLife: ["12.1.7.71319", "12.1.7.71319"],
  regrowthManaWaiver: ["12.1.7.71319", "12.1.7.71319"],
  replayRecharge: ["12.1.7.71319", "12.1.7.71319"],
  vivifyReplacement: ["12.1.7.71319", "12.1.7.71319"],
  hasteRechargeScenarios: ["12.1.7.71319", "12.1.7.71319"],
} as const;

type Mechanism = keyof typeof ranges;

function compareBuild(a: string, b: string) {
  const parts = b.split(".").map(Number);
  for (const [i, value] of a.split(".").entries()) {
    const delta = Number(value) - parts[i]!;
    if (delta !== 0) return delta;
  }
  return 0;
}

export function reviewedBuild(key: Mechanism, build: string) {
  const [first, last] = ranges[key];
  if (build === last) return true;
  return /^\d+\.\d+\.\d+\.\d+$/.test(build) &&
    compareBuild(build, first) >= 0 && compareBuild(build, last) <= 0;
}

export function verifyMechanismBuild(build: string) {
  const expired = (Object.keys(ranges) as Mechanism[]).filter(
    (key) => !reviewedBuild(key, build),
  );
  if (expired.length)
    throw new Error(`Re-verify mechanisms for ${build}: ${expired.join(", ")}`);
}
