import { parseLine } from "@gladlog/parser";

/**
 * Backfill of `victimId` on the absorb rows of a document stored before the
 * parser kept it (00ee71108, 2026-08-23; GH #256 Pa5, pipeline T469).
 *
 * An absorb row names three units — attacker, shield owner, victim — and the
 * victim was only ever in the row's `params[4]`, which the archive slimmer
 * clears. Such a document hands the shared victim-keyed grouping
 * (`buildAbsorbsByVictim`) no victim at all, so the desktop healing-received
 * report credits no shield in it. raw.txt, kept beside the document, still
 * has the line: every absorb row keeps its `lineIndex` (the index within its
 * match / round), and raw.txt is the concatenation of the stored rounds'
 * lines in `sequenceNumber` order — the same offset rule `MatchStore.rawLine`
 * reads (the earlier rounds' `linesTotal`, summed).
 *
 * The victim is read with the parser's own decoder (`parseLine` →
 * `decodeAbsorbed().victimGuid`, what a fresh parse stores). A line is taken
 * only when it is the row it should be: a SPELL_ABSORBED whose attacker
 * (or the nil GUID), shield spell and absorbed amount are the row's. Anything else leaves the
 * row as it was. raw.txt is only read.
 */

type AbsorbRow = {
  lineIndex?: unknown;
  victimId?: unknown;
  attackerId?: unknown;
  spellId?: unknown;
  absorbedAmount?: unknown;
};

type Item = {
  sequenceNumber?: unknown;
  linesTotal?: unknown;
  units?: Record<string, { absorbsIn?: unknown; absorbsOut?: unknown }>;
};

/** A line's attacker can be the nil GUID while the stored row names the
 * creature the parser resolved for it (absorbs of a summoned creature's
 * Withering Grasp: 0.1-1.5 % of a document's rows in the local library);
 * the shield spell and the amount still bind the line to its row. */
const NIL_GUID = "0000000000000000";

const hasVictim = (r: AbsorbRow) =>
  typeof r.victimId === "string" && r.victimId !== "";

function absorbRowsOf(item: Item): AbsorbRow[] {
  const out: AbsorbRow[] = [];
  for (const u of Object.values(item.units ?? {})) {
    for (const arr of [u?.absorbsIn, u?.absorbsOut])
      if (Array.isArray(arr))
        for (const r of arr)
          if (r != null && typeof r === "object") out.push(r as AbsorbRow);
  }
  return out;
}

/** The match, or every round of the shuffle, in `doc.data`. */
function itemsOf(doc: unknown): { items: Item[]; isShuffle: boolean } | null {
  const data = (doc as { data?: unknown } | null)?.data;
  if (data == null || typeof data !== "object") return null;
  const rounds = (data as { rounds?: unknown }).rounds;
  if (Array.isArray(rounds))
    return {
      items: rounds.filter(
        (r): r is Item => r != null && typeof r === "object",
      ),
      isShuffle: true,
    };
  return { items: [data as Item], isShuffle: false };
}

/** Does every absorb row of the document carry a victim? (What the store's
 * `absorbVictims` mark means.) */
export function absorbVictimsComplete(doc: unknown): boolean {
  const it = itemsOf(doc);
  if (!it) return false;
  return it.items.every((x) => absorbRowsOf(x).every(hasVictim));
}

/**
 * Write `victimId` onto every absorb row of `doc.data` that has none, from
 * raw.txt (`rawText`; null = not available, nothing written). For a shuffle
 * nothing is written unless the rounds are numbered 0..n-1 and each carries
 * its `linesTotal` (the line offsets depend on it).
 *
 * `complete` = every absorb row carries a victim now; `filled` / `unresolved`
 * count the rows this call wrote and the rows it found missing but could not
 * match to their line. All or nothing: with any row unresolved, no row is
 * written (codex T469-1 #2 / -1b).
 */
export function backfillAbsorbVictims(
  doc: unknown,
  rawText: string | null,
): { changed: boolean; complete: boolean; filled: number; unresolved: number } {
  const it = itemsOf(doc);
  if (!it) return { changed: false, complete: false, filled: 0, unresolved: 0 };
  const { items, isShuffle } = it;
  const missing = items.map((x) =>
    absorbRowsOf(x).filter((r) => !hasVictim(r)),
  );
  const nMissing = missing.reduce((s, m) => s + m.length, 0);
  if (nMissing === 0)
    return { changed: false, complete: true, filled: 0, unresolved: 0 };
  const numbered =
    !isShuffle ||
    (new Set(items.map((x) => x.sequenceNumber)).size === items.length &&
      items.every(
        (x) =>
          Number.isInteger(x.sequenceNumber) &&
          (x.sequenceNumber as number) >= 0 &&
          (x.sequenceNumber as number) < items.length &&
          Number.isInteger(x.linesTotal) &&
          (x.linesTotal as number) >= 0,
      ));
  if (rawText === null || !numbered)
    return { changed: false, complete: false, filled: 0, unresolved: nMissing };
  const lines = rawText.split("\n");
  // the offset of a round's first line in raw.txt: the earlier rounds' lines
  const offsetOf = (x: Item): number =>
    isShuffle
      ? items
          .filter(
            (y) => (y.sequenceNumber as number) < (x.sequenceNumber as number),
          )
          .reduce((s, y) => s + (y.linesTotal as number), 0)
      : 0;
  const victimAt = new Map<number, ReturnType<typeof parseLine>>();
  // all or nothing: a document's rows name their victims on every row or
  // on none (what the parser writes, and what MatchStore's no-parse check on
  // the bytes relies on), so nothing is written unless every row resolves
  const writes: Array<[AbsorbRow, string]> = [];
  let unresolved = 0;
  items.forEach((x, k) => {
    const base = offsetOf(x);
    for (const r of missing[k]!) {
      const li = r.lineIndex;
      if (!Number.isInteger(li) || (li as number) < 0) {
        unresolved++;
        continue;
      }
      const at = base + (li as number);
      if (!victimAt.has(at)) {
        const line = lines[at];
        victimAt.set(
          at,
          line === undefined ? null : parseLine(line.replace(/\r$/, "")),
        );
      }
      const p = victimAt.get(at);
      const a = p?.eventName === "SPELL_ABSORBED" ? p.absorbed : undefined;
      if (
        a &&
        a.victimGuid !== "" &&
        (a.attackerGuid === r.attackerId || a.attackerGuid === NIL_GUID) &&
        String(a.shieldSpellId) === String(r.spellId) &&
        a.absorbedAmount === r.absorbedAmount
      )
        writes.push([r, a.victimGuid]);
      else unresolved++;
    }
  });
  if (unresolved > 0)
    return { changed: false, complete: false, filled: 0, unresolved };
  for (const [r, v] of writes) r.victimId = v;
  return {
    changed: writes.length > 0,
    complete: true,
    filled: writes.length,
    unresolved: 0,
  };
}
