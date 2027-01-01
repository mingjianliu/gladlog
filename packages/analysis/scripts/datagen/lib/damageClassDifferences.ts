type Row = Record<string, string>;
type Sets = Record<"melee" | "ranged" | "suppress", ReadonlySet<string>>;

/** SPELL_ATTR3_SUPPRESS_TARGET_PROCS */
const SUPPRESS_TARGET_PROCS = 0x20000;

/** Where the damage class sets and DB2 disagree, one line per id and set:
 * `spells` are the ids the table was made for, `categories` / `misc` the raw
 * rows of SpellCategories / SpellMisc. */
export function damageClassDifferences(
  spells: ReadonlySet<string>,
  categories: readonly Row[],
  misc: readonly Row[],
  sets: Sets,
): string[] {
  const column = (rows: readonly Row[], name: string) => {
    const of = new Map<string, string>();
    for (const r of rows)
      if (r.DifficultyID === "0" && !of.has(r.SpellID!))
        of.set(r.SpellID!, r[name]!);
    return of;
  };
  const defense = column(categories, "DefenseType");
  const attributes = column(misc, "Attributes_3");
  const db2: Record<keyof Sets, (id: string) => boolean> = {
    melee: (id) => defense.get(id) === "2",
    ranged: (id) => defense.get(id) === "3",
    suppress: (id) =>
      (Number(attributes.get(id) ?? 0) & SUPPRESS_TARGET_PROCS) !== 0,
  };
  return (Object.keys(sets) as Array<keyof Sets>).flatMap((k) => [
    ...[...spells]
      .filter((id) => db2[k](id) && !sets[k].has(id))
      .map((id) => `${id}: DB2 says ${k}, the table does not`),
    ...[...sets[k]]
      .filter((id) => !spells.has(id) || !db2[k](id))
      .map(
        (id) =>
          `${id}: ${k} in the table, ${spells.has(id) ? "not in DB2" : "outside the observed ids"}`,
      ),
  ]);
}
