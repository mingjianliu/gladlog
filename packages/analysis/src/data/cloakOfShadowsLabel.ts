/** Cloak of Shadows 31224 and what its `[ENEMY DEF]` line says it does, where
 * `immune to magic` stood (FIX-CLOAK, user ruling C, 2026-12-27) — the reason
 * is in `utils/cloakOfShadows.ts`. A file of its own, with no import: the
 * label is read while `utils/enemyDefensives.ts` loads. */
export const CLOAK_OF_SHADOWS_ID = "31224";
export const CLOAK_OF_SHADOWS_LABEL =
  "brief magic immunity, then resists most harmful spells";
/** … of one seen for less than its first part (`cloakEndedInFirstPart`). */
export const CLOAK_OF_SHADOWS_SHORT_LABEL = "brief magic immunity";
/** Either, as a gate re-parses it. */
export const CLOAK_OF_SHADOWS_LABEL_RE_SRC = `${CLOAK_OF_SHADOWS_SHORT_LABEL}(?:${CLOAK_OF_SHADOWS_LABEL.slice(CLOAK_OF_SHADOWS_SHORT_LABEL.length)})?`;
