import { createHash } from "node:crypto";

export const fingerprint = (data: unknown) =>
  createHash("sha256").update(JSON.stringify(data)).digest("hex");

export const outputs = [
  "barHash",
  "dr",
  "frames",
  "rescue",
  "shields",
  "window",
  "prompt",
  "candidates",
  "rows",
  "highlights",
] as const;
type Output = (typeof outputs)[number];
export interface RecordDigest {
  facts: Record<Output, string>;
  bars: number;
  excess: number;
  unmatched: number;
  discrepancies: string[];
  stats: Record<string, number>;
}

export function compareRounds(before: RecordDigest, after: RecordDigest) {
  for (const record of [before, after]) {
    if (
      outputs.some((key) => !/^[a-f0-9]{64}$/.test(record.facts[key])) ||
      ![
        record.bars,
        record.excess,
        record.unmatched,
        ...Object.values(record.stats),
      ].every((n) => Number.isSafeInteger(n) && n >= 0) ||
      !Array.isArray(record.discrepancies)
    )
      throw Error("Incomplete round digest");
  }
  const changed = outputs.filter(
    (key) => before.facts[key] !== after.facts[key],
  );
  const old = new Set(before.discrepancies);
  const now = new Set(after.discrepancies);
  return {
    changed,
    added: [...now].filter((x) => !old.has(x)),
    removed: [...old].filter((x) => !now.has(x)),
    coverageChanged:
      before.bars !== after.bars ||
      before.unmatched !== after.unmatched ||
      [
        ...new Set([...Object.keys(before.stats), ...Object.keys(after.stats)]),
      ].some((k) => (before.stats[k] ?? 0) !== (after.stats[k] ?? 0)),
    excess: after.excess,
  };
}

export function compareInventory(before: string[], after: string[]) {
  const known = new Set(before),
    current = new Set(after);
  if (
    !known.size ||
    !current.size ||
    known.size !== before.length ||
    current.size !== after.length
  )
    throw Error("Empty or duplicated round inventory");
  return {
    paired: before.filter((k) => current.has(k)),
    missing: before.filter((k) => !current.has(k)),
    fresh: after.filter((k) => !known.has(k)),
  };
}
