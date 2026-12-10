import { useState } from "react";

import type { MessageKey } from "../../../../shared/i18n";
import { useT } from "../../i18n/LangProvider";

/**
 * First-visit coach marks (T582, GH #152 §18): the report's clickable parts
 * — death markers, the timeline's shaded bands, dragging out a window, the
 * replay's player chips and casts — were found only by accident. The first
 * time each view opens, a small card lists them; "Got it" hides it for good
 * (localStorage, per view).
 */
export type CoachView = "report" | "replay";

export const COACH_TIPS: Record<CoachView, MessageKey[]> = {
  report: [
    "report.coach.deaths",
    "report.coach.bands",
    "report.coach.drag",
    "report.coach.stats",
  ],
  replay: ["report.coach.chips", "report.coach.casts"],
};

const storageKey = (view: CoachView) => `gladlog.coachMarks.${view}`;

/** Views dismissed in this session whose "seen" could not be written (a
 * full or refused localStorage): "Got it" still holds until the app
 * restarts (T582 review #7). */
const dismissedUnsaved = new Set<CoachView>();

function seen(view: CoachView): boolean {
  if (dismissedUnsaved.has(view)) return true;
  try {
    return localStorage.getItem(storageKey(view)) === "1";
  } catch {
    return true; // no storage: never nag
  }
}

function markSeen(view: CoachView): void {
  try {
    localStorage.setItem(storageKey(view), "1");
  } catch {
    dismissedUnsaved.add(view);
  }
}

/** Every view's marks as seen (the visual test bed: its screenshots show the
 * views as a returning player sees them). */
export function markAllCoachMarksSeen(): void {
  for (const v of Object.keys(COACH_TIPS) as CoachView[]) markSeen(v);
}

/**
 * The view's coach-mark card, once: nothing when `enabled` is false (only
 * the app shell turns them on — and the views turn it off where the controls
 * a tip names are not drawn), when this view's marks were dismissed before,
 * or after "Got it". "Seen" is read on each render, so a card switched off
 * and on again (the replay's map-only layout) follows the stored state.
 */
export function CoachMarks({
  view,
  enabled,
  without = [],
}: {
  view: CoachView;
  enabled: boolean;
  /** tips whose control is not drawn yet (the meters' Stats mode before
   * its rows exist — round 2): left out until it is */
  without?: readonly MessageKey[];
}) {
  const { t } = useT();
  const [, setDismissed] = useState(false);
  if (!enabled || seen(view)) return null;
  return (
    <div className="rpt-coach" role="note" data-testid={`coach-${view}`}>
      <span className="rpt-coach-title">{t("report.coach.title")}</span>
      <ul>
        {COACH_TIPS[view]
          .filter((k) => !without.includes(k))
          .map((k) => (
          <li key={k}>{t(k)}</li>
        ))}
      </ul>
      <button
        type="button"
        onClick={() => {
          markSeen(view);
          setDismissed(true);
        }}
      >
        {t("report.coach.gotIt")}
      </button>
    </div>
  );
}
