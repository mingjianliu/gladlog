/** Leave one output path enabled at a time. Compare with the frozen paired
 * run as well as re-rendering the default to detect accidental drift. */
import { readFileSync, writeFileSync } from "node:fs";

import { ensureAnalysisData } from "@gladlog/analysis";
import { buildMatchContext } from "@gladlog/analysis/src/context/buildMatchContext";
import { reviewControl } from "@gladlog/analysis/src/utils/controlLifecycle";
import { reviewCooldown } from "@gladlog/analysis/src/utils/cooldownLifecycle";
import { DefensiveState } from "@gladlog/analysis/src/utils/defensiveLifecycle";

import { roundRawStreams } from "../../src/corpus/appCandidates";
import { splitTeams } from "../../src/explore/storeAccess";
import { forEachContext, listContextFiles } from "../verify/rounds";
import { isMainScan } from "../verify/scan";
import { readCapture } from "./readCapture";
import { check } from "./scan";
if (isMainScan(import.meta.url)) {
  await ensureAnalysisData();
  const [dir, shard] = process.argv.slice(2);
  const files = listContextFiles(dir + "/sample").filter(
    (f) => f.shard === shard,
  );
  const missing: string[] = [];
  forEachContext(
    dir + "/sample",
    files,
    (c) => {
      const id = c.f.fileNo;
      const old = readFileSync(dir + "/base/" + id + ".txt", "utf8");
      const saved = JSON.parse(readCapture(dir, id));
      const { friends, enemies } = splitTeams(c.logged);
      const options = {
        owner: c.owner,
        controlEvidence: false,
        observeCooldownReturns: false,
        rawStreams: roundRawStreams(c.logged, c.rawAbsolute()),
      };
      const normal = buildMatchContext(c.logged, friends, enemies, {
        ...options,
        defensiveLifecycle: "legacy",
      });
      const defense = buildMatchContext(c.logged, friends, enemies, {
        ...options,
        defensiveState: new DefensiveState(),
      });
      const input = {
        combat: { ...c.legacy, rawLines: c.rawLines },
        ...splitTeams(c.legacy),
        owner: c.byName.get(c.ownerName),
      };
      const cd = (text: string) => reviewCooldown({ ...input, text }).text;
      const cc = (text: string) => reviewControl({ ...input, text }).text;
      const both = cc(cd(defense));
      const arms = {
        normal,
        defense,
        cooldown: cd(normal),
        control: cc(normal),
        both,
      };
      const memo = new Map<string, ReturnType<typeof check>>();
      const stats = Object.entries(arms).map(([key, text]) => {
        let a = memo.get(text);
        if (!a) {
          a = check(c, text);
          memo.set(text, a);
        }
        return [
          key,
          {
            changed: normal !== text,
            bytes: Buffer.byteLength(text),
            hits: a.hits.map((h) => h.rule + "|" + h.key),
          },
        ];
      });
      writeFileSync(
        dir + "/components/arms/" + id + ".json",
        JSON.stringify({
          id,
          start: c.start,
          baselineDrift: normal !== old,
          trialDrift: both !== saved.text,
          arms: Object.fromEntries(stats),
        }),
      );
    },
    missing,
  );
  if (missing.length) throw Error(missing.join("\n"));
}
