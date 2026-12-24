import { parentPort, workerData } from "node:worker_threads";

import { type ActionReviewRequest, inspectStoredActions } from "./actionReviewArchive";

const port = parentPort;
if (port) {
  const { archiveDir, request } = workerData as { archiveDir: string; request: ActionReviewRequest };
  void inspectStoredActions(archiveDir, request).then(
    review => port.postMessage(review),
    () => port.postMessage(undefined),
  );
}
