/**
 * GH #99 item 3, Rule A — AoE CC folding: the AoE CC events from the outgoing
 * CC chains, the shared set of the ones already folded into a friendly cast line,
 * and the two helpers the cast-line emitters call (find-and-consume, and the
 * `→ a, b [n enemies]` target part). Renders nothing itself; [YOU] [CD],
 * [TEAM] [CD], the healer gap-filler and [CC CAST] use what it returns.
 *
 * Cut out of buildMatchTimeline verbatim (GH #116); the body is unchanged, only
 * its closure inputs now arrive through `ctx`, and the four results come back
 * to the caller (the two helpers keep closing over the same
 * `consumedAoeEvents` set). Output is pinned by the 605-file acceptanceCapture
 * context hash.
 */
import {
  AOE_CC_FOLD_LATENCY_MS,
  extractAoeCCEvents,
  type IAoeCCEvent,
} from "../../utils/drAnalysis";
import { toRenderSecond } from "../../utils/renderGrid";
import type { TimelineCtx } from "./ctx";

export function prepareAoeCcFolding(
  ctx: Pick<TimelineCtx, "outgoingCCChains" | "owner" | "pid" | "enemyPid">,
) {
  const { outgoingCCChains, owner, pid, enemyPid } = ctx;

  const aoeCCEvents =
    outgoingCCChains && outgoingCCChains.length > 0
      ? extractAoeCCEvents(outgoingCCChains)
      : [];
  const consumedAoeEvents = new Set<IAoeCCEvent>();

  /** The two names are one player. Two full names (`Name-Realm`) that differ
   * are two players — same-named characters from two realms on one team,
   * whose landings a delayed control (`landing`) would otherwise hand to
   * whichever cast line asks first. The character-name / roster-label
   * comparison is the fallback for a name that carries no realm. */
  const sameCaster = (a: string, b: string): boolean => {
    if (a === b) return true;
    if (a.includes("-") && b.includes("-")) return false;
    return a.split("-")[0] === b.split("-")[0] || pid(a) === pid(b);
  };

  function findAndConsumeAoeCC(
    castTimeSeconds: number,
    casterName: string,
    spellName: string,
    isOwnerCast: boolean,
    /** a delayed control's landing window after the cast
     * (`AOE_CC_LANDING_WINDOW_S`); absent = it lands in the cast's own
     * rendered second */
    landing?: { fromS: number; toS: number; every?: boolean },
    /** the presser's GUID: an event its own aura rows carry (`sourceUnitId`)
     * is taken before one a unit of the same owner wrote — a guardian's
     * Psychic Scream in the same second is the guardian's, not this press's
     * (codex 85-tk-L7-T375-1 #6). A press whose control only its summon
     * applies (Capacitor Totem) still takes the summon's event. */
    casterUnitId?: string,
  ): IAoeCCEvent | undefined {
    const castSec = toRenderSecond(castTimeSeconds);
    const matches = (aoe: IAoeCCEvent): boolean => {
      if (consumedAoeEvents.has(aoe)) return false;
      if (landing) {
        const after = aoe.atSeconds - castTimeSeconds;
        if (after < landing.fromS || after > landing.toS) return false;
      } else if (
        toRenderSecond(aoe.atSeconds) !== castSec &&
        // a landing logged just past the second's edge is still this
        // press's (T519: a fear 1 ms after a press at m:ss.999) — rows the
        // presser itself wrote only: a summon's control of the next second
        // stays its own line (codex 85-tk-L8-T519-1 #2), and the bound is
        // read in whole milliseconds (#5: 0.250 s in floats is 250.0000000002)
        !(
          casterUnitId !== undefined &&
          aoe.sourceUnitId === casterUnitId &&
          aoe.atSeconds >= castTimeSeconds &&
          Math.round((aoe.atSeconds - castTimeSeconds) * 1000) <=
            AOE_CC_FOLD_LATENCY_MS
        )
      )
        return false;
      if (aoe.spellName !== spellName) return false;
      // rows a PLAYER wrote are that player's landings, whatever the names
      // say: the GUID decides (T492, codex 85-tk-L8-T492-1b: a same-named
      // teammate from another realm pressed Bull Rush 0.5 s later, and the
      // owner's missed press took its two landings inside the fold window).
      // A summon's rows stay with the name test — the press's own totem
      // applies them.
      if (
        casterUnitId !== undefined &&
        aoe.sourceUnitId !== undefined &&
        aoe.sourceUnitId.startsWith("Player-")
      )
        return aoe.sourceUnitId === casterUnitId;
      const aoeIsOwner = sameCaster(aoe.casterName, owner.name);
      if (isOwnerCast) return aoeIsOwner;
      return !aoeIsOwner && sameCaster(aoe.casterName, casterName);
    };
    const own = casterUnitId
      ? aoeCCEvents.find(
          (aoe) => aoe.sourceUnitId === casterUnitId && matches(aoe),
        )
      : undefined;
    const aoe = own ?? aoeCCEvents.find(matches);
    if (!aoe) return undefined;
    consumedAoeEvents.add(aoe);
    if (!landing?.every) return aoe;
    // a charge reaches its targets one after another: every landing group of
    // the window is this press's, each enemy once (T492, wsl2 check T492-3:
    // d4244239 r1 0:40, the group of the next second printed as a `[CC CAST]`
    // line beside the cast line)
    const targets = [...aoe.targets];
    for (const later of aoeCCEvents) {
      if (later.sourceUnitId !== aoe.sourceUnitId || !matches(later)) continue;
      consumedAoeEvents.add(later);
      for (const t of later.targets)
        if (!targets.some((x) => x.name === t.name)) targets.push(t);
    }
    return { ...aoe, targets };
  }

  // The cast line keeps its own target part verbatim (primary target plus any
  // HP / velocity note) and the AoE landing list is appended after it; the
  // primary target stays first even when it is absent from the landed list
  // (immune / missed — 2/309 prompts on the first fold, both Intimidating
  // Shout), so no (second, caster, spell, target) fact is lost by folding.
  function formatAoeTargetPart(
    aoe: IAoeCCEvent,
    existingTargetPart: string,
  ): string {
    const labels = aoe.targets.map((t) => enemyPid(t.name));
    const primary = existingTargetPart.match(/→ (\S+)/)?.[1] ?? "";
    const others = primary ? labels.filter((l) => l !== primary) : labels;
    const total =
      primary && !labels.includes(primary) ? labels.length + 1 : labels.length;
    const countNote = total > 1 ? ` [${total} enemies]` : "";
    if (!existingTargetPart) return ` → ${others.join(", ")}${countNote}`;
    if (others.length === 0) return `${existingTargetPart}${countNote}`;
    return `${existingTargetPart}, ${others.join(", ")}${countNote}`;
  }

  // exported: returned to the caller (GH #116)
  return {
    aoeCCEvents,
    consumedAoeEvents,
    findAndConsumeAoeCC,
    formatAoeTargetPart,
  };
}
