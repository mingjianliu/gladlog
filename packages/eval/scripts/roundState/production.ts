/** Exercise shipping producers on stored matches with no rawLines available.
 * Compare the legacy path from the pinned checkout against the frozen context and require the default
 * path to be identical before and after the isolated arms. */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

import {
  analyzeMitigationTiming,
  buildMatchContext,
  buildRescueState,
  createRoundDefense,
  ensureAnalysisData,
  peerMedallionWindows,
  roundEvidence,
  roundState,
} from "@gladlog/analysis";

import { roundRawStreams } from "../../src/corpus/appCandidates";
import { splitTeams } from "../../src/explore/storeAccess";
import { forEachContext, listContextFiles } from "../verify/rounds";
import { isMainScan } from "../verify/scan";
import { auditCasts } from "./castAudit";
import { loadReference } from "./reference";
import { check } from "./scan";
import { auditRoundStates } from "./stateAudit";

if (isMainScan(import.meta.url)) {
  await ensureAnalysisData();
  const reference = await loadReference();
  const [run, shard, selection] = process.argv.slice(2);
  const dir = run + "/product";
  mkdirSync(dir + "/components/arms", { recursive: true });
  mkdirSync(dir + "/text", { recursive: true });
  const files = listContextFiles(run + "/sample").filter(
    (f) =>
      (!shard || shard === f.shard) &&
      (!selection || selection.split(",").includes(String(f.fileNo))),
  );
  const missing: string[] = [];
  forEachContext(
    run + "/sample",
    files,
    (c) => {
      const id = c.f.fileNo;
      const { friends, enemies } = splitTeams(c.logged);
      const options = {
        owner: c.owner,
        rawStreams: roundRawStreams(c.logged, c.rawAbsolute()),
      };
      const render = () =>
        buildMatchContext(c.logged, friends, enemies, options);
      const historical = (
        flags: Parameters<typeof reference.buildMatchContext>[3],
      ) =>
        reference.buildMatchContext(c.logged, friends, enemies, {
          ...options,
          ...flags,
        });
      const off = {
        controlEvidence: false,
        observeCooldownReturns: false,
        defensiveLifecycle: "legacy",
      } as const;
      const old = readFileSync(run + "/base/" + id + ".txt", "utf8");
      const both = render();
      const normal = historical(off);
      const paths = {
        normal,
        defense: historical({ ...off, defensiveLifecycle: "current" }),
        cooldown: historical({ ...off, observeCooldownReturns: true }),
        control: historical({ ...off, controlEvidence: true }),
        both,
      };
      const arms = Object.fromEntries(
        Object.entries(paths).map(([key, text]) => [
          key,
          {
            changed: normal !== text,
            bytes: Buffer.byteLength(text),
            hits: check(c, text).hits.map((h) => h.rule + "|" + h.key),
          },
        ]),
      );
      const teams = splitTeams(c.legacy);
      const shield = createRoundDefense(c.legacy, teams.friends, teams.enemies);
      const replay = roundState(
        c.legacy,
        teams.friends,
        teams.enemies,
        shield,
        options.rawStreams,
      );
      const t = Math.max(0, (replay.deaths[0]?.t ?? replay.duration) - 1);
      const pressure = replay.riskAt(t);
      const api = buildRescueState(c.legacy, replay);
      const rescue = api.firstDeath(t, "review");
      const evidence = roundEvidence(c.legacy, replay, api);
      // The app consumes stored events. The independent check alone gets
      // the original lines, including successes that the app did not select.
      if (!c.rawLines.length) throw Error("missing raw evidence " + id);
      const castFindings = auditCasts(
        c.rawLines,
        c.legacy.startTime,
        replay.duration,
        replay.players,
        evidence,
      );
      const stateAudit = auditRoundStates(
        c.rawLines,
        c.legacy.startTime,
        replay.duration,
        replay.players,
        evidence,
      );
      const peer = peerMedallionWindows(
        c.legacy,
        teams.friends,
        teams.enemies,
        c.byName.get(c.ownerName)!,
      );
      const timing = analyzeMitigationTiming(c.legacy);
      const variants = timing.results.flatMap((s) => s.variants).length;
      if (!pressure.every((s) => s === null || (s >= 0 && s <= 1)))
        throw Error("invalid risk " + id);
      const health = {
        players: replay.players.length,
        checkedCasts: evidence.length,
        linkedCompanions: evidence.filter((e) => e.kind === "companion").length,
        automaticEffects: evidence.filter((e) => e.kind === "automatic").length,
        matchedAuras: evidence.filter((e) => e.auraLine !== null).length,
        stateFailures: stateAudit.failures.length,
        cooldownConflicts: stateAudit.cooldown.length,
        slackReturns: evidence.filter((e) => e.withinSlack).length,
        missingPositions: evidence.filter(
          (e) => e.observed && e.distance === null,
        ).length,
        replayedCasts: evidence.filter((e) => e.kind === "replay").length,
        uncertainCasts: evidence.filter((e) => e.kind === "uncertain").length,
        linkedEffects: evidence.filter((e) => e.effectTargetId !== null).length,
        castAlerts: castFindings.length,
        logOnly: evidence.filter((e) => e.observedOnly).length,
        missingSpells: evidence.filter((e) => e.missing).length,
        positionConflicts: evidence.filter(
          (e) => e.observed && (e.obstacle || e.outside),
        ).length,
        at: t,
        risk: pressure.filter((s) => s !== null).length,
        shields: shield.lives.length,
        firstDeath: !!rescue,
        peer: peer.length,
        referencedPeers: peer.filter((e) => e.reference !== null).length,
        healerPeers: peer.filter((e) => e.role === "healer").length,
        referencedHealers: peer.filter(
          (e) => e.role === "healer" && e.reference !== null,
        ).length,
        variants,
        checkedHits: timing.checkedHits,
      };
      writeFileSync(dir + "/text/" + id + ".txt", both);
      writeFileSync(
        dir + "/components/arms/" + id + ".json",
        JSON.stringify({
          id,
          start: c.start,
          baselineDrift: normal !== old,
          readerDrift: normal !== historical(off),
          trialDrift: both !== render(),
          arms,
          castFindings,
          stateAudit,
          health,
        }),
      );
      console.log(id);
    },
    missing,
  );
  if (missing.length || !files.length)
    throw Error("unmapped " + missing.join(" "));
}
