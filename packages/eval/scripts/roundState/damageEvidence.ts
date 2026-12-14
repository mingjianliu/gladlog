import { parseLine } from "@gladlog/parser";

// Keep the raw source empty. The closest preceding action is a lead for
// review, never an inferred player credit or a replacement damage event.
export function missingSourceEvidence(raw: readonly string[], line: number) {
  const hit = parseLine(raw[line] ?? "");
  if (!hit?.damage || !hit.base || !/^0*$/.test(hit.base.srcGuid ?? ""))
    return null;
  if (hit.eventName === "ENVIRONMENTAL_DAMAGE")
    return { kind: "environment" as const, line };
  if (hit.spell?.spellId !== 32409)
    return { kind: "unresolved" as const, line };
  let impact: number | undefined;
  for (let i = line - 1; i >= 0; i--) {
    const text = raw[i]!;
    if (!text.includes(",32379,")) continue;
    const action = parseLine(text);
    if (
      !action?.base ||
      action.base.srcGuid !== hit.base.destGuid ||
      action.spell?.spellId !== 32379 ||
      action.timestamp > hit.timestamp
    )
      continue;
    if (action.eventName === "SPELL_CAST_SUCCESS") {
      return {
        kind: "backlash" as const,
        line,
        cast: i,
        impact,
        delayMs: hit.timestamp - action.timestamp,
      };
    }
    if (action.eventName === "SPELL_DAMAGE") {
      if (impact !== undefined) break;
      impact = i;
    }
  }
  return { kind: "backlash" as const, line, impact };
}
