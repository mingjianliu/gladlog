import type { AnalysisFallbackReason } from "../../../../shared/analysisFallback";
import { type Language, translate } from "../../../../shared/i18n";
import { sideOfUnit } from "./teamSide";
import type { ReportSource } from "./types";

/** Whether a player of the recorder's side died in `m` (a death, not a feign:
 * `unconscious` rows are not deaths, as `summary.ts` counts them) — the
 * empty-menu sentence's "no one on your team died" holds only when not
 * (T632 review: a 2v2 menu admits only cd-hoarded / missed-cleanse, so it
 * can be empty with a teammate dead — 13505e18, the hunter at 0:49). */
export function ourTeamDied(m: ReportSource): boolean {
  return Object.values(m.units).some(
    (u) =>
      !!u.info &&
      (u.deaths ?? []).some((d) => !d.unconscious) &&
      sideOfUnit(m, u.id) === "friendly",
  );
}

/**
 * The sentence the analysis panel shows under the key-moment axis when a
 * result has no findings — one per reason, so a 0-finding result says why.
 * In the UI language, like the rest of the panel's own text.
 *
 * `empty-reply` is a fresh analysis that ran and wrote nothing; before it had
 * its own value it fell to the last branch and read as a stale cache. That
 * branch is unchanged: a result with no reason and nothing dropped is a cache
 * from before the field existed.
 */
export function zeroFindingText(
  r: {
    dropped: number;
    fallbackReason?: AnalysisFallbackReason;
  },
  lang: Language = "zh",
  /** a teammate died (`ourTeamDied`): the empty menu gets the neutral sentence */
  teamDied = false,
): string {
  if (r.dropped > 0)
    return translate(lang, "report.zeroFinding.dropped", { n: r.dropped });
  switch (r.fallbackReason) {
    case "no-candidates":
      return translate(
        lang,
        teamDied
          ? "report.zeroFinding.noCandidatesTeamDied"
          : "report.zeroFinding.noCandidates",
      );
    case "no-client":
      return translate(lang, "report.zeroFinding.noClient");
    case "bad-json":
      return translate(lang, "report.zeroFinding.badJson");
    case "empty-reply":
      return translate(lang, "report.zeroFinding.emptyReply");
    default:
      return translate(lang, "report.zeroFinding.stale");
  }
}
