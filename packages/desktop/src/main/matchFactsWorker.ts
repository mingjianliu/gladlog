import { parentPort, workerData } from "node:worker_threads";

import type { FactsProducer } from "../shared/matchFacts";
import { buildMatchFacts } from "./matchFactsBuild";
import { writeMatchFacts } from "./matchFactsFile";

/** One match per worker: the parse of a six-round log needs about 1 GB, and
 * ending the thread gives it back. */
const { dir, producer } = workerData as {
  dir: string;
  producer: FactsProducer;
};
void buildMatchFacts(dir, producer)
  .then((facts) => writeMatchFacts(dir, facts))
  .then(
    () => parentPort?.postMessage({ ok: true }),
    (e: unknown) =>
      parentPort?.postMessage({
        ok: false,
        reason: e instanceof Error ? e.message : String(e),
      }),
  );
