import type { Finding } from "@gladlog/analysis";

import type { AiFailure } from "../../src/renderer/src/i18n/aiErrorText";
import type { SelfReviewView } from "../../src/renderer/src/report/derive/selfReviewNote";

/** What tests read of the payloads main sends to the page, whatever the
 * event: each field is there on the events that carry it. */
export type SentPayload = AiFailure & {
  matchId: string;
  code: string;
  attempt?: number;
  unstopped?: boolean;
  deepened?: boolean;
  result: {
    findings: Finding[];
    dropped: number;
    hadNarration: boolean;
    fallbackReason?: string;
    selfReview: SelfReviewView;
  };
};
