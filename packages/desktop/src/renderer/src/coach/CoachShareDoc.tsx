import type {
  CoachConversationView,
  CoachMomentDetail,
  CoachTurn,
} from "../../../shared/globalCoach";
import type { Language, MessageKey, MessageParams } from "../../../shared/i18n";
import { SPEC_NAMES_ZH } from "../report/data/specNames";
import { renderMarkdown } from "../report/derive/markdown";
import { clock } from "./coachText";
import { gridRows, heat, placeMoments } from "./moments";
import { roundLabel, shareText, signature } from "./share";

/** By turn id, then in the order of the turn's moments. */
export type ShareDetails = Record<string, (CoachMomentDetail | null)[]>;

/** What a friend sees: the picture, and the page of the web page file. Has no
 * hooks and no colours from the app's stylesheet, so that it stands alone. */
export function CoachShareDoc({
  conversation: c,
  turns,
  hide,
  lang,
  t,
  details,
}: {
  conversation: CoachConversationView;
  turns: readonly CoachTurn[];
  hide: boolean;
  lang: Language;
  t: (key: MessageKey, params?: MessageParams) => string;
  /** With it every moment can be unfolded (the web page file). */
  details?: ShareDetails;
}) {
  const text = shareText({ turns, ledger: c.ledger, hide, lang, t });
  return (
    <main className="share">
      {turns.map((turn) => {
        const moments = turn.moments ?? [];
        const placed = placeMoments(moments, c.ledger);
        const rows = gridRows(placed);
        const columns = Math.max(0, ...rows.map((r) => r.cells.length));
        return (
          <article key={turn.id}>
            <p className="ask">{text(turn.question)}</p>
            {renderMarkdown(turn.answer!, text)}
            {rows.length > 0 && (
              <table className="grid">
                {columns > 1 && (
                  <thead>
                    <tr>
                      <th>{t("coach.grid.rounds")}</th>
                      {Array.from({ length: columns }, (_, i) => (
                        <th key={i}>{i + 1}</th>
                      ))}
                    </tr>
                  </thead>
                )}
                <tbody>
                  {rows.map(({ round, cells }) => (
                    <tr key={round.matchId}>
                      <th>
                        {(lang === "zh" && round.spec
                          ? SPEC_NAMES_ZH[round.spec]
                          : round.spec) ?? ""}
                        <small>
                          {roundLabel({ ...round, roundsInMatch: 1 }, lang, t)}
                        </small>
                      </th>
                      {cells.map((hits, i) => (
                        <td key={i} data-heat={heat(hits.length)}>
                          {hits.length || ""}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {details && placed.length > 0 && (
              <section>
                <p className="note">
                  {t("coach.share.moments", { n: placed.length })}
                </p>
                {placed.map((m, i) => {
                  const { round: _, ...own } = m;
                  const at = moments.findIndex(
                    (x) =>
                      x.r === own.r && x.tS === own.tS && x.label === own.label,
                  );
                  const d = details[turn.id]?.[at];
                  return (
                    <details key={i}>
                      <summary>
                        <b>{clock(m.tS)}</b> {text(m.label)}
                        <small>{roundLabel(m.round, lang, t)}</small>
                      </summary>
                      {d ? (
                        <>
                          <table>
                            <tbody>
                              {d.rows.map((row, k) => (
                                <tr key={k}>
                                  <td>{clock(row.tS)}</td>
                                  <td>{text(row.who)}</td>
                                  <td>
                                    {t(`coach.share.${row.what}`, {
                                      spell: text(row.spell ?? ""),
                                    })}
                                  </td>
                                  <td>{row.target ? text(row.target) : ""}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                          {d.hp.map((h) => (
                            <p key={h.who} className="note">
                              {t("coach.share.hp", {
                                who: text(h.who),
                                from: h.from,
                                to: h.to,
                              })}
                            </p>
                          ))}
                        </>
                      ) : (
                        <p className="note">{t("coach.share.none")}</p>
                      )}
                    </details>
                  );
                })}
              </section>
            )}
          </article>
        );
      })}
      <footer>{signature(turns, lang, t)}</footer>
    </main>
  );
}

export const SHARE_CSS = `
.share{box-sizing:border-box;max-width:760px;margin:0 auto;padding:28px 32px;background:#1d2026;color:#e7e2d7;font:15px/1.65 Inter,-apple-system,"PingFang SC","Microsoft YaHei","Noto Sans CJK SC",system-ui,sans-serif;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.share article+article{margin-top:32px;padding-top:28px;border-top:1px solid #2a2e37}
.share .ask{margin:0 0 16px;color:#b8b4ab;font-size:16px}
.share p,.share ul,.share ol{margin:0 0 12px}
.share ul,.share ol{padding-left:20px}
.share li{margin:4px 0}
.share .coach-md-sub{margin-left:18px;list-style:circle}
.share h3,.share h4,.share h5,.share h6{margin:20px 0 6px;font-size:16px}
.share table{margin:0 0 14px;border-collapse:collapse;font-size:14px}
.share th,.share td{padding:5px 14px 5px 0;border:0;border-bottom:1px solid #2a2e37;text-align:left;font-weight:400;vertical-align:top}
.share code{font-family:inherit}
.share small,.share .note,.share footer{color:#8f94a1;font-size:13px}
.share .grid{margin-top:20px;border-collapse:separate;border-spacing:4px;margin-left:-4px}
.share .grid th{padding:0 18px 0 0;border:0;line-height:1.3;vertical-align:middle}
.share .grid small{display:block}
.share .grid thead th{color:#8f94a1;text-align:center;padding:0}
.share .grid thead th:first-child{text-align:left;font-size:13px}
.share .grid td{width:38px;height:36px;padding:0;border:0;border-radius:5px;background:#17191e;text-align:center;vertical-align:middle;font-weight:600;font-size:16px}
.share .grid td[data-heat="1"]{background:#453a26}
.share .grid td[data-heat="2"]{background:#604f2c}
.share .grid td[data-heat="3"]{background:#836a33}
.share details{border-bottom:1px solid #2a2e37}
.share summary{padding:9px 0;cursor:pointer}
.share summary small{margin-left:10px}
.share details[open]{padding-bottom:10px}
.share details table{margin:0 0 8px;font-size:13px}
.share footer{margin-top:24px}
`;
