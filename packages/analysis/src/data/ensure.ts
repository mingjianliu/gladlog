import { ensureHeroTalents, heroTalentsReady } from "../utils/talents";
import { ensureSpellNames, spellNamesReady } from "./spellEffectData";
import { ensureTalentData, talentDataReady } from "./talentStrings";

/** The large data tables (spellNames 12MB / talentIdMap 1.6MB) load in the
 * background: module evaluation kicks the load off without blocking the module
 * graph (top-level await once made the renderer's first paint wait serially on
 * 12MB).
 *
 * Contract: **every entry point that builds a prompt must await this function
 * first** — spell and talent names must never degrade inside a prompt (the
 * gate recomputes the rendered text). UI display paths need not wait (they
 * fall back to logName / empty arrays and heal themselves on the next render
 * after loading completes).
 * Degradation is not only cosmetic: without the talent table the roster loses
 * talent cooldown modifiers and replacement abilities (2026-09-24: Divine
 * Shield rendered 300 s instead of 210 s, phantom charges, six abilities
 * missing).
 * App entry points: the renderer's StructuredAnalysisPanel (via the dataReady
 * gate) and main's deepenInner / analysis service. Scripts: every file under a
 * `scripts/` directory that reaches a prompt builder — enforced by
 * packages/eval/test/ensureAnalysisDataEntrypoints.test.ts. */
export async function ensureAnalysisData(): Promise<void> {
  await Promise.all([
    ensureSpellNames(),
    ensureTalentData(),
    ensureHeroTalents(),
  ]);
}

/** Which of the three lazy tables are in, as a bit set. A cache
 * of a reading that may fall back before a table loads keys on this
 * (utils/combatMemo.ts, utils/epochCache.ts), so a result computed against a
 * missing table is never served once the table is there. */
export const analysisDataEpoch = (): number =>
  (spellNamesReady() ? 1 : 0) |
  (talentDataReady() ? 2 : 0) |
  (heroTalentsReady() ? 4 : 0);

/** Every table is in — the synchronous form of "`ensureAnalysisData()` has
 * resolved", and the only readiness there is to ask for: whatever is sent to
 * a model or written to disk is built from a ready state, never from some of
 * the tables. It used to answer for the talents alone ("all three finish at
 * almost the same moment"); the names land up to half a second later, and a
 * prompt built in between printed `47770` for Roll Dice. */
export const analysisDataReady = (): boolean => analysisDataEpoch() === 7;
