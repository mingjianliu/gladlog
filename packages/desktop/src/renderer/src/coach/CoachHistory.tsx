import { useState } from "react";

import type { CoachConversationSummary } from "../../../shared/globalCoach";
import type { MessageKey } from "../../../shared/i18n";
import { useT } from "../i18n/LangProvider";
import { TrashIcon } from "./icons";

const DAY = 86_400_000;

function groupOf(at: number, now: Date): MessageKey {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (at >= today.getTime()) return "coach.group.today";
  return at >= today.getTime() - 7 * DAY
    ? "coach.group.week"
    : "coach.group.older";
}

/** Every conversation, the latest first. */
export function CoachHistory({
  items,
  current,
  scopeLabel,
  onPick,
  onNew,
  onRemove,
  onBack,
}: {
  items: CoachConversationSummary[];
  current: string | null;
  scopeLabel: (s: CoachConversationSummary["scope"]) => string;
  onPick: (id: string) => void;
  onNew: () => void;
  onRemove: (id: string) => void;
  /** Absent when the thread is beside the list. */
  onBack?: () => void;
}) {
  const { t } = useT();
  const [query, setQuery] = useState("");
  const [asking, setAsking] = useState<string | null>(null);
  const q = query.trim().toLowerCase();
  const hits = items.filter((c) => c.title.toLowerCase().includes(q));
  const now = new Date();
  const groups = (
    ["coach.group.today", "coach.group.week", "coach.group.older"] as const
  )
    .map((key) => ({
      key,
      items: hits.filter((c) => groupOf(c.updatedAt, now) === key),
    }))
    .filter((g) => g.items.length > 0);

  return (
    <div className="coach-history">
      <div className="coach-history-top">
        <button type="button" className="coach-primary" onClick={onNew}>
          {t("coach.new")}
        </button>
        {onBack && (
          <button type="button" className="coach-quiet" onClick={onBack}>
            {t("coach.back")}
          </button>
        )}
      </div>
      <input
        type="search"
        aria-label={t("coach.search")}
        placeholder={t("coach.search")}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <div className="coach-history-list">
        {groups.map((g) => (
          <section key={g.key}>
            <h3>{t(g.key)}</h3>
            <ul>
              {g.items.map((c) => (
                <li key={c.id} className={c.id === current ? "is-current" : ""}>
                  <button
                    type="button"
                    className="coach-history-item"
                    aria-current={c.id === current || undefined}
                    onClick={() => onPick(c.id)}
                  >
                    {c.title}
                    <span>{scopeLabel(c.scope)}</span>
                  </button>
                  {asking === c.id ? (
                    <span className="coach-history-ask">
                      <button
                        type="button"
                        autoFocus
                        onClick={() => {
                          setAsking(null);
                          onRemove(c.id);
                        }}
                      >
                        {t("coach.deleteConfirm")}
                      </button>
                      <button type="button" onClick={() => setAsking(null)}>
                        {t("coach.deleteKeep")}
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="coach-icon coach-history-delete"
                      aria-label={t("coach.delete", { title: c.title })}
                      onClick={() => setAsking(c.id)}
                    >
                      <TrashIcon />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </section>
        ))}
        {groups.length === 0 && (
          <p className="coach-note">
            {t(q ? "coach.noHits" : "coach.noneYet")}
          </p>
        )}
      </div>
    </div>
  );
}
