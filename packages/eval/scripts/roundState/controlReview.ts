import { getEnglishSpellName } from "@gladlog/analysis/src/data/spellEffectData";
import { renderedCcDuration } from "@gladlog/analysis/src/utils/ccTrinketAnalysis";
import {
  type ControlApplication,
  controlApplications,
  makeControlPressWitness,
} from "@gladlog/analysis/src/utils/controlLifecycle";
import {
  formatControlPressNote,
  withoutControlPressNote,
} from "@gladlog/analysis/src/utils/controlPressNote";
import { fmtTime } from "@gladlog/analysis/src/utils/renderGrid";
import {
  ROOT_REACH_COUNT_ANY_WORDING_RE_SRC,
  rootedCastsOnOthers,
  rootIntervalsInRound,
  rootSweptSeconds,
} from "@gladlog/analysis/src/utils/rootReachability";
import { roundEndMs } from "@gladlog/analysis/src/utils/roundEnd";
import {
  type AtomicArenaCombat,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";

interface ControlReviewInput {
  combat: AtomicArenaCombat;
  friends: ICombatUnit[];
  enemies: ICombatUnit[];
  owner: ICombatUnit;
  text: string;
}

interface ReviewEvidence {
  rule: string;
  reason: string;
  unitId: string;
  before: string;
  after?: string;
  rows: unknown[];
}

const TIMELINE =
  /^(\d+:\d\d) +\[(ROOT|SILENCE|DISARM|CC ON TEAM|CC ON ENEMY|CC NOT LANDED)\] +(.*)$/;
// the reach count in the producer's wording, or the `for Ns` of the pinned
// reference commit's output (`ROOT_REACH_COUNT_ANY_WORDING_RE_SRC`):
// group 5 = the claim as worded, 6 = its count
const ROOT = new RegExp(
  String.raw`^(.*?) \(from .*?\) rooted (?:friendly|enemy) (?:\[YOU\] )?(\d+)\(.*? for ([\d.]+)s — (?:\[YOU\] )?(?:(\d+)\([^)]*\) )?.*?(${ROOT_REACH_COUNT_ANY_WORDING_RE_SRC}) — (?:could not (attack|be healed)|position-based reach estimate)`,
);
const EFFECT = /^(?:\[YOU\] )?(\d+)\([^)]*\) ← (.+?) \((?:by |reflected back)/;
const PRINTED_DURATION = / \| (<1|\d+)s\b/;

export function reviewControl(input: ControlReviewInput): {
  text: string;
  evidence: ReviewEvidence[];
  checked: number;
} {
  const { combat, friends, enemies, owner, text } = input;
  const players = [
    ...new Map([owner, ...friends, ...enemies].map((u) => [u.id, u])).values(),
  ];
  const playerOf = new Map<string, ICombatUnit>();
  for (const [, pid, name, role] of text.matchAll(
    /<unit id="(\d+)" name="([^"]+)"[^>]*role="([^"]+)"/g,
  )) {
    const roster =
      role === "enemy" ? enemies : role === "log owner" ? [owner] : friends;
    const matches = roster.filter((u) => u.name === name);
    if (matches.length === 1) playerOf.set(pid, matches[0]);
  }
  const endMs = roundEndMs(combat);
  const arms = new Map<ICombatUnit, ControlApplication[]>();
  const applicationsOf = (u: ICombatUnit) => {
    let applications = arms.get(u);
    if (applications === undefined) {
      applications = controlApplications(u);
      arms.set(u, applications);
    }
    return applications;
  };
  const evidence: ReviewEvidence[] = [];
  let checked = 0;
  const lines = text.split("\n").map((line) => {
    const fact = TIMELINE.exec(line);
    if (!fact) return line;
    const [, time, tag, body] = fact;
    const record = (
      rule: string,
      reason: string,
      player: ICombatUnit,
      rows: unknown[],
      after?: string,
    ) => {
      evidence.push({
        rule,
        reason,
        unitId: player.id,
        before: line,
        rows,
        ...(after ? { after } : {}),
      });
      return after ?? line;
    };
    if (tag === "ROOT") {
      const root = ROOT.exec(body);
      const player = root && playerOf.get(root[2]);
      if (!root || !player) return line;
      const spans = rootIntervalsInRound(player, combat).filter(
        (span) =>
          fmtTime(span.fromS) === time &&
          (span.toS - span.fromS).toFixed(1) === root[3] &&
          getEnglishSpellName(span.spellId, span.spellName) === root[1],
      );
      if (spans.length !== 1) return line;
      const [span] = spans;
      checked++;
      const from = combat.startTime + span.fromS * 1000;
      const to = combat.startTime + span.toS * 1000;
      const grid = rootSweptSeconds(span);
      const casts = rootedCastsOnOthers(player, players, from, to).filter(
        (cast) => cast.atMs > from && cast.atMs < to,
      );
      const subject = playerOf.get(root[4]);
      const healerReach =
        root[7] === "be healed" || body.includes(" (healer) for ");
      const correctTarget = casts.filter((cast) =>
        healerReach
          ? cast.destId === subject?.id
          : players.some(
              (u) => u.id === cast.destId && u.reaction !== player.reaction,
            ),
      );
      const reached = new Set(
        correctTarget.map((cast) =>
          Math.floor((cast.atMs - combat.startTime) / 1000),
        ),
      );
      const maxUnreachable = grid.filter(
        (second) => !reached.has(second),
      ).length;
      const printed = Number(root[6]);
      const application = applicationsOf(player).find(
        (a) =>
          a.opening.spellId === span.spellId &&
          a.opening.source === span.srcUnitId &&
          Math.abs(a.opening.ms - from) < 0.01,
      );
      const rows = [application, ...correctTarget].filter(
        (row) => row !== undefined,
      );
      if (reached.size && maxUnreachable < printed) {
        return record(
          "root-reach",
          "Targeted success reduces the maximum number of unreachable grid seconds",
          player,
          rows,
          line
            .replace(
              // the claim as the line words it (either wording)
              `${root[5]} — ${root[7] ? `could not ${root[7]}` : "position-based reach estimate"}`,
              `in the reach estimate — a successful cast reached the stated target during the root (at most ${maxUnreachable}s unreachable)`,
            )
            .replace(
              /; this stretch worked like hard CC(?: on the healer)?/,
              "",
            ),
        );
      }
      if (!line.includes("; this stretch worked like hard CC")) return line;
      return record(
        "root-mobility",
        "A positional reach observation does not establish a cast lock",
        player,
        rows,
        line.replace(
          /; this stretch worked like hard CC(?: on the healer)?/,
          "; movement was restricted by the root",
        ),
      );
    }
    const effect = EFFECT.exec(body);
    const player = effect && playerOf.get(effect[1]);
    if (!effect || !player) return line;
    if (tag === "CC NOT LANDED") {
      if (!body.includes(" — logged IMMUNE")) return line;
      const misses = (player.missesIn ?? []).filter(
        (e) =>
          e.missType === "IMMUNE" &&
          fmtTime((e.timestamp - combat.startTime) / 1000) === time &&
          getEnglishSpellName(e.spellId, e.spellName) === effect[2],
      );
      if (misses.length !== 1) return line;
      checked++;
      return line;
    }
    const matches = applicationsOf(player).filter(
      (a) =>
        a.opening.spellName === effect[2] &&
        fmtTime((a.opening.ms - combat.startTime) / 1000) === time,
    );
    if (matches.length !== 1) return line;
    checked++;
    const [application] = matches;
    const { opening, close, closeKind } = application;
    if (!close || close.ms > endMs) return line;
    const printed = PRINTED_DURATION.exec(body);
    const observed = renderedCcDuration({
      durationSeconds: (close.ms - opening.ms) / 1000,
    });
    if (
      opening.event === LogEvent.SPELL_AURA_APPLIED &&
      closeKind === "dispelled" &&
      printed &&
      !body.includes(" | dispelled by ") &&
      parseInt(printed[1], 10) >
        (observed === "<1s" ? 0 : parseInt(observed, 10))
    ) {
      return record(
        "control-dispel",
        "Exact target and dispelled aura with a single observed copy",
        player,
        [application],
        line.replace(
          printed[0],
          ` | ${observed} | dispelled by ${close.spellName}`,
        ),
      );
    }
    if (
      (application.kind !== "silence" && application.kind !== "disarm") ||
      line !== withoutControlPressNote(line)
    )
      return line;
    const witness = makeControlPressWitness(player, applicationsOf(player));
    const act = witness({
      spellId: opening.spellId,
      sourceId: opening.source,
      fromMs: opening.ms,
      toMs: close.ms,
    });
    if (!act) return line;
    return record(
      "control-legal-press",
      "The log shows a successful spell permitted by this restriction",
      player,
      [application, act],
      line + formatControlPressNote(act, combat.startTime, application.kind),
    );
  });
  return { text: lines.join("\n"), evidence, checked };
}
