import { type ReactNode, useMemo } from "react";

import {
  type CoachLedger,
  shortName,
  unitsInWords,
} from "../../../shared/globalCoach";
import { useT } from "../i18n/LangProvider";
import { useAnalysisDataEpoch } from "../report/components/useAnalysisData";
import { SPEC_NAMES_ZH } from "../report/data/specNames";
import { makeRichText } from "../report/derive/inlineRich";
import type { ReportSource } from "../report/derive/types";

/** No one match is behind an answer: names come from the whole tables. */
const NO_MATCH = { units: {} } as unknown as ReportSource;
/** A tag, with the spec that follows it. */
const TAG = /(\{p\d+\}(?:\([^()\n]{3,40}\))?)/;

/** How the coach's own text is shown: player tags as names, spells and specs
 * in the player's language with their icons. */
export function useCoachText(ledger: CoachLedger) {
  const { t, lang } = useT();
  // the names of the spells come after the page does
  const dataEpoch = useAnalysisDataEpoch();
  return useMemo(() => {
    const rich = makeRichText(NO_MATCH, lang);
    return (text?: string | null): ReactNode => {
      if (!text) return text ?? null;
      const parts = unitsInWords(text, t("coach.me"), (owner, name) =>
        t("coach.pet", { owner, name }),
      ).split(TAG);
      if (parts.length === 1) return rich(parts[0]);
      return parts.map((part, i) => {
        if (i % 2 === 0) return <span key={i}>{rich(part)}</span>;
        const [, n, spec] = /^\{p(\d+)\}(?:\((.*)\))?$/.exec(part)!;
        const name = ledger.players[Number(n) - 1]?.name;
        return (
          <span key={i} className="coach-name">
            {name ? shortName(name) : t("coach.someone")}
            {spec && (
              <span>{(lang === "zh" && SPEC_NAMES_ZH[spec]) || spec}</span>
            )}
          </span>
        );
      });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ledger, lang, t, dataEpoch]);
}

/** "1:31" */
export const clock = (s: number) =>
  `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

export const WHEN: Intl.DateTimeFormatOptions = {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
};
