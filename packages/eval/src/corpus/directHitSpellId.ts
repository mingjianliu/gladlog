/** The event and the first eight fields (the two units; a name may hold a
 * comma inside its quotes), then the ninth. */
const DIRECT_HIT_ROW =
  /^\S+ \S+ {2}(?:SPELL_DAMAGE|RANGE_DAMAGE|SPELL_MISSED|RANGE_MISSED|SPELL_ABSORBED),(?:(?:"[^"]*"|[^",]*),){8}(\d+),/;

/**
 * The spell id a raw log line gives a direct hit — landed, missed, or eaten by
 * a shield (`SPELL_ABSORBED` names the attack, not the shield) — or undefined:
 * another event, a periodic one, or a swing (a swing's `SPELL_ABSORBED` has
 * the shield owner's GUID in that field).
 */
export function directHitSpellId(line: string): string | undefined {
  const id = DIRECT_HIT_ROW.exec(line)?.[1];
  return id === undefined || /^0+$/.test(id) ? undefined : id;
}
