/**
 * Reading a creature's NPC id off its GUID, and the one test for "this
 * destination is a Grounding Totem". A leaf module (no imports): the cast
 * press filter (`castPress.ts`) reads it, and that file sits below the
 * timeline helpers these used to live in.
 */

export function getNpcIdFromGuid(guid: string): string | null {
  if (!guid) return null;
  const parts = guid.split("-");
  if (
    parts.length >= 6 &&
    (guid.startsWith("Creature") ||
      guid.startsWith("Vehicle") ||
      guid.startsWith("Pet") ||
      guid.startsWith("GameObject"))
  ) {
    return parts[5]!;
  }
  return null;
}

export const GROUNDING_TOTEM_NPC_ID = "5925";

/** GUID first (locale-independent), the English name as the GUID-less
 *  fallback — the same test `[absorbed: Grounding Totem]` uses. */
export function isGroundingTotemTarget(
  destUnitId: string | undefined,
  destUnitName: string | undefined,
): boolean {
  return (
    getNpcIdFromGuid(destUnitId ?? "") === GROUNDING_TOTEM_NPC_ID ||
    (destUnitName?.toLowerCase().includes("grounding totem") ?? false)
  );
}
