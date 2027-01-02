/**
 * The `message` of the coach-chat result main returns when the user pressed
 * "stop" (main/coachChat.ts). The renderer (CoachChatCard) compares against it
 * to tell a cancel from a failure, so both sides import this one constant.
 * A protocol sentinel, never rendered: its value stays as it was.
 */
export const CHAT_STOPPED_MESSAGE = "已停止";

/**
 * What a coach-chat answer may cite in this match (GH #262). The renderer
 * builds it from the same analysis input the findings prompt was built from
 * (derive/chatEvidence.ts) and sends it with every question; main checks each
 * citation of the answer's analysis steps against it before storing the turn
 * (main/coachChatAnalysis.ts). A question sent without it stores no
 * citations: what cannot be checked is not kept.
 */
export type ChatEvidence = {
  /** The match's event menu: the ids an answer may cite. `t` is the event's
   * own time fact (seconds from the match start), absent on a whole-round
   * observation. `spell` and `facts` are not shown to the model again: they
   * are the copy a stored turn keeps of what it cited. */
  events: Array<{
    id: string;
    type: string;
    t?: string;
    unitNames: string[];
    spell?: string;
    facts?: Record<string, string>;
  }>;
  /** Names of the match's players, as the match context writes them. */
  unitNames: string[];
  /** Length of the analysed span in seconds (the match up to where the
   * round was over): a cited span lies inside it. */
  durationS: number;
};
