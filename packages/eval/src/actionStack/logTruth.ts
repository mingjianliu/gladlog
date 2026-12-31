/**
 * logTruth.ts — what the log itself proves about both sides' answers, whatever
 * the menu says: a press that went out was possible the moment before, a clean
 * "not ready yet" refusal says the button was not in hand.
 *
 * Every question goes through `answer` (`prefix.ts`), at the logged row's own
 * place. The ledger is asked of the round cut at that place: asked of the whole
 * round it would answer with rows the client had not seen — and with every
 * switch off (`ledgerOnly`): the ledger's own functions and window lists give
 * the stack's answer while one is on.
 */
import { setActionStack } from "@gladlog/analysis/src/actionWindows/enable";
import {
  dropKeyRepeatRejects,
  gcdLockedUntilS,
  NOT_READY_REASONS,
} from "@gladlog/analysis/src/analysis/candidates/shared";
import { getEnglishSpellName } from "@gladlog/analysis/src/data/spellEffectData";
import {
  enemySourceIds,
  pressBlockedIntervalsForSpells,
} from "@gladlog/analysis/src/utils/cannotCastIntervals";
import {
  CD_INSTANT_SLACK_S,
  unitCooldownAvailableAt,
  unitCooldownEntry,
  unitCooldownLedger,
} from "@gladlog/analysis/src/utils/cooldowns";
import type { RawStreams } from "@gladlog/analysis/src/utils/rawStreams";
import {
  type AtomicArenaCombat,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";

import { runsOf, steadyState } from "./compareCaptures";
import { answer, cutRound, type Question } from "./prefix";

export type Tally = Record<string, number>;
export const bump = (t: Tally, k: string, n = 1) => void (t[k] = (t[k] ?? 0) + n);

const NEAR_KICK_MS = 8_000;
/** A button of less than this is not what the ledger tracks. */
const MIN_TRACKED_CD_S = 8;
/** A control's own first and last milliseconds are not evidence. */
const EDGE_MS = 50;
/** One press can log a row per recipient (Power Infusion). */
const SAME_PRESS_MS = 300;
const EXAMPLES_PER_KIND = 12;

/** Read the ledger alone. Everything this file calls the ledger's comes
 * through here; the switches of the arm under test are put back after. */
export function ledgerOnly<T>(read: () => T): T {
  const back = setActionStack("off");
  try {
    return read();
  } finally {
    back();
  }
}

/** The ledger's own "in hand" at the question's place. Whatever row the cut
 * left has happened, the ones of the asked millisecond too. `exact`: at the
 * instant itself, as the readers of refused presses read it; else through the
 * rendered second's slack, as the ledger's other readers do. */
export function ledgerAnswer(
  combat: AtomicArenaCombat,
  streams: RawStreams,
  q: Question,
  exact: boolean,
): "none" | "ready" | "down" {
  const { round } = cutRound(combat, streams, q.ms, q.cut);
  const slack = exact ? CD_INSTANT_SLACK_S : 0;
  const yes = ledgerOnly(() =>
    unitCooldownAvailableAt(
      round.units[q.unitId]!,
      round,
      q.spellId,
      // half a millisecond past the rows of the instant, seconds being floats
      (q.ms + 0.5 - combat.startTime) / 1000 - slack,
    ),
  );
  return yes === undefined ? "none" : yes ? "ready" : "down";
}

export const successOf = (u: ICombatUnit) =>
  u.spellCastEvents.filter(
    (r) =>
      r.srcUnitId === u.id &&
      !!r.spellId &&
      r.logLine.event === LogEvent.SPELL_CAST_SUCCESS,
  );

/** Whose button: the recorder's own (the one unit whose refused presses are
 * logged), a teammate's, an enemy's. */
export const layerIn =
  (combat: { units: Record<string, ICombatUnit>; playerId?: string }) =>
  (unitId: string): string =>
    unitId === combat.playerId
      ? "本人"
      : combat.units[unitId]?.reaction === 1
        ? "队友"
        : "对手";

export interface Example {
  kind: string;
  unit: string;
  id: string;
  spell: string;
  /** seconds from the round's start, and the row's line in it */
  t: number;
  line?: number;
  [more: string]: unknown;
}

export function truthOf(
  combat: AtomicArenaCombat,
  streams: RawStreams,
  recorderId: string | undefined,
): {
  tally: Tally;
  examples: Example[];
  /** every refused press with no other reason near it, none left out */
  refused: Example[];
} {
  const tally: Tally = {};
  const examples: Example[] = [];
  const refused: Example[] = [];
  const kinds = new Map<string, number>();
  const note = (row: Example) => {
    const n = kinds.get(row.kind) ?? 0;
    kinds.set(row.kind, n + 1);
    if (n < EXAMPLES_PER_KIND) examples.push(row);
  };
  const units = combat.units as Record<string, ICombatUnit>;
  const players = Object.values(units).filter((u) => !!u.info);
  const { startTime, endTime } = combat;
  const layer = layerIn({ units, playerId: recorderId });
  const rel = (ms: number) => (ms - startTime) / 1000;
  const entryOf = (u: ICombatUnit, id: string) => {
    const entry = ledgerOnly(() => unitCooldownEntry(u, combat, id));
    return entry && !entry.isProcOnly && entry.cooldownSeconds >= MIN_TRACKED_CD_S
      ? entry
      : undefined;
  };
  const bookOf = (u: ICombatUnit) =>
    ledgerOnly(() =>
      unitCooldownLedger(u, combat).map((cd) => ({
        spellId: cd.spellId,
        spellName: cd.spellName,
        isProcOnly: cd.isProcOnly,
        windows: [...(cd.readyWindows ?? cd.availableWindows)],
      })),
    );

  for (const u of players) {
    const side = layer(u.id);
    const casts = successOf(u);
    const foes = enemySourceIds(
      players.filter((p) => p.reaction !== u.reaction),
      Object.values(units),
    );
    const holds = new Map<string, { from: number; to: number }[]>();
    const tracked = new Set(bookOf(u).map((cd) => cd.spellId));
    const prev = new Map<string, number>();
    for (const c of casts) {
      const id = c.spellId!;
      const again = c.timestamp - (prev.get(id) ?? -Infinity) < SAME_PRESS_MS;
      prev.set(id, c.timestamp);
      if (again || c.timestamp <= startTime || c.timestamp >= endTime) continue;
      const entry = entryOf(u, id);
      if (!entry) continue;
      const dest =
        c.destUnitId && units[c.destUnitId]?.info ? c.destUnitId : u.id;
      const aimed =
        dest === u.id ? "self" : foes.has(dest) ? "at-foe" : "at-ally";
      const book = tracked.has(entry.spellId) ? "ledger" : "other";
      const row = {
        book,
        unit: u.name,
        id,
        spell: getEnglishSpellName(id),
        t: rel(c.timestamp),
        line: c.logLine.lineIndex,
      };
      // before every row of the press's millisecond: its own aura can be
      // written ahead of the cast row
      const q: Question = {
        read: "cooldown",
        unitId: u.id,
        spellId: id,
        ms: c.timestamp,
        cut: "before",
        targetId: dest,
      };
      const ledger = ledgerAnswer(combat, streams, q, false);
      const said = answer(combat, q);
      const late =
        said.state === "down" && said.readyMs !== undefined
          ? said.readyMs - c.timestamp
          : undefined;
      const stack =
        late !== undefined && late <= CD_INSTANT_SLACK_S * 1000
          ? "down≤0.5s"
          : said.state;
      bump(tally, `press|cooldown|${book}|${side}|${aimed}|${ledger}→${stack}`);
      if (said.state === "unknown")
        bump(tally, `press-unknown|cooldown|${side}|${said.code}`);
      if (ledger === "down")
        note({ kind: `press-ledger-down-${book}`, ...row, stack, code: said.code });
      if (stack === "down")
        note({ kind: `press-stack-down-${book}`, ...row, ledger, code: said.code, late });

      // the unit's own state: an instant only (a cast is pressed at its start)
      if (
        (u.castStartEvents ?? []).some(
          (s) =>
            s.spellId === id &&
            s.timestamp <= c.timestamp &&
            s.timestamp > c.timestamp - 6000,
        )
      )
        continue;
      const onSelf = dest === u.id;
      const key = `${id}|${onSelf}`;
      const blocked =
        holds.get(key) ??
        ledgerOnly(() =>
          pressBlockedIntervalsForSpells(u, foes, [id], Object.values(units), onSelf, {
            hardCcPerSpell: true,
            lifeSavingCounts: true,
          }),
        );
      holds.set(key, blocked);
      const held = blocked.some(
        (x) => x.from + EDGE_MS < c.timestamp && x.to - EDGE_MS > c.timestamp,
      );
      // the same restriction before, at and after the press: read point by
      // point, two stretches that say the same are one
      const around = [c.timestamp - EDGE_MS, c.timestamp, c.timestamp + EDGE_MS].map(
        (ms) => ({
          fromMs: ms,
          ...answer(combat, { ...q, read: "control", ms, cut: "after", onSelf }),
        }),
      );
      const ctl = steadyState(around, around[0]!.fromMs, around[2]!.fromMs);
      bump(tally, `press|control|${side}|${held ? "down" : "ready"}→${ctl}`);
      if (held || ctl === "down")
        note({
          kind: held ? "press-ledger-held" : "press-stack-held",
          ...row,
          stack: ctl,
          code: around[1]!.code,
        });
      const gcd = answer(combat, { ...q, read: "gcd" });
      const free =
        gcdLockedUntilS(
          casts.filter((x) => x.timestamp < c.timestamp).map((x) => rel(x.timestamp)),
          row.t,
        ) === undefined;
      bump(tally, `press|gcd|${side}|${free ? "free" : "locked"}→${gcd.state}`);
      if (gcd.state === "unknown")
        bump(tally, `press-unknown|gcd|${side}|${gcd.code}`);
      if (gcd.state === "down")
        note({ kind: "press-stack-gcd", ...row, code: gcd.code });
      const life = answer(combat, { ...q, read: "life", ms: c.timestamp - 1 });
      bump(tally, `press|life|${side}|→${life.state}`);
      if (aimed === "at-ally") {
        const reach = answer(combat, { ...q, read: "reach", ms: c.timestamp - 1 });
        bump(tally, `press|reach|${side}|→${reach.state}`);
        if (reach.state === "down")
          note({
            kind: "press-stack-reach",
            ...row,
            dest: units[dest]?.name,
            code: reach.code,
          });
      }
    }
    secondsOf(u, side, casts);
  }

  /** Every tracked button once in each whole second of the round, at its half:
   * who has it in hand, and what the log says of a stretch in which the two
   * sides differ. The last fraction of a second is in no count: the
   * denominator is the whole seconds sampled (`seconds|…|sampled`). */
  function secondsOf(
    u: ICombatUnit,
    side: string,
    casts: ReturnType<typeof successOf>,
  ): void {
    const near = [...casts, ...(u.castStartEvents ?? [])].map((c) => c.timestamp);
    const length = Math.floor(rel(endTime));
    for (const cd of bookOf(u)) {
      if (cd.isProcOnly) continue;
      const { windows } = cd;
      const seconds = Array.from({ length }, (_, s) => {
        const mid = s + 0.5;
        const ledger = windows.some(
          (w) => w.fromSeconds <= mid && w.toSeconds >= mid,
        );
        const said = answer(combat, {
          read: "cooldown",
          unitId: u.id,
          spellId: cd.spellId,
          ms: startTime + mid * 1000,
          cut: "after",
          button: true,
        });
        return { ledger: ledger ? "ready" : "down", said };
      });
      const presses = casts
        .filter((c) => c.spellId === cd.spellId)
        .map((c) => rel(c.timestamp));
      bump(tally, `seconds|${side}|buttons`);
      bump(tally, `seconds|${side}|sampled`, length);
      for (const { from, to, first } of runsOf(
        seconds,
        (x) => `${x.ledger}→${x.said.state}|${x.said.code}`,
      )) {
        const cell = `${side}|${first.ledger}→${first.said.state}`;
        bump(tally, `seconds|${cell}`, to - from);
        if (first.said.state === first.ledger || to - from <= 1) continue;
        // read at half seconds: the change itself is up to half a second off
        const pressed = presses.filter((t) => t > from + 0.5 && t < to - 0.5);
        const refused = streams.castFailed.filter(
          (h) =>
            h.unitGuid === u.id &&
            String(h.spellId) === cd.spellId &&
            NOT_READY_REASONS.has(h.reason) &&
            h.tSeconds > from + 0.5 &&
            h.tSeconds < to - 0.5 &&
            !near.some((ms) => {
              const ago = h.tSeconds - rel(ms);
              return ago >= 0 && ago < 1.5;
            }),
        );
        const proof = pressed.length
          ? "pressed"
          : refused.length
            ? "refused"
            : "unproven";
        const code = first.said.state === "ready" ? "" : `|${first.said.code}`;
        bump(tally, `stretch|${cell}${code}|${proof}`);
        if (first.said.state !== "unknown" || proof !== "unproven")
          note({
            kind: `stretch ${cell} ${proof}`,
            unit: u.name,
            id: cd.spellId,
            spell: cd.spellName,
            t: from,
            to,
            code: first.said.code,
            pressed: pressed.slice(0, 3),
            refused: refused.slice(0, 3).map((h) => h.tSeconds),
          });
      }
    }
  }

  const me = recorderId ? units[recorderId] : undefined;
  if (!me || !streams.available) return { tally, examples, refused };
  const own = successOf(me).map((c) => ({
    spellId: c.spellId!,
    tSeconds: rel(c.timestamp),
  }));
  // a cast with a cast time starts the global cooldown at its start
  const began = (me.castStartEvents ?? []).map((r) => rel(r.timestamp));
  const kicked = (me.actionIn ?? [])
    .filter((a) => a.logLine.event === LogEvent.SPELL_INTERRUPT)
    .map((a) => a.timestamp);
  const mine = new Set(bookOf(me).map((cd) => cd.spellId));
  let last: { id: string; t: number } | undefined;
  for (const h of dropKeyRepeatRejects(
    streams.castFailed.filter(
      (h) => h.unitGuid === me.id && NOT_READY_REASONS.has(h.reason),
    ),
    own,
  )) {
    const id = String(h.spellId);
    const same = last?.id === id && h.tSeconds - last.t < 1;
    last = { id, t: h.tSeconds };
    const entry = entryOf(me, id);
    if (same || h.tSeconds <= 0 || !entry) continue;
    const book = mine.has(entry.spellId) ? "ledger" : "other";
    const q = refusedQuestion(me.id, h, startTime);
    // what else the client answers with the same words for
    const why =
      gcdLockedUntilS(
        own.map((c) => c.tSeconds),
        h.tSeconds,
      ) !== undefined
        ? "after-own-cast"
        : began.some((b) => b <= h.tSeconds && h.tSeconds - b < 1.5)
          ? "after-own-start"
          : kicked.some((k) => k <= q.ms && k > q.ms - NEAR_KICK_MS)
            ? "after-kick"
            : "clean";
    const ledger = ledgerAnswer(combat, streams, q, true);
    const said = answer(combat, q);
    // without its line the log does not say what the refusal had seen
    const place = h.lineIndex === undefined ? "|no-line" : "";
    bump(tally, `refused|${book}|${why}${place}|${ledger}→${said.state}`);
    if (why !== "clean") continue;
    const row = {
      kind: `refused-but-ready-${book}`,
      unit: me.name,
      id,
      spell: getEnglishSpellName(id),
      t: h.tSeconds,
      line: h.lineIndex,
      ledger,
      stack: said.state,
      code: said.code,
    };
    refused.push(row);
    if (ledger === "ready" || said.state === "ready") note(row);
  }
  return { tally, examples, refused };
}

/** The refused presses the second reading says the button was ready at and the
 * first did not. */
export function newlyContradicted(
  before: readonly Example[],
  after: readonly Example[],
): Example[] {
  const key = (e: Example) => `${e.unit}|${e.id}|${e.t}|${e.line}`;
  const was = new Map(before.map((e) => [key(e), e.stack]));
  return after.filter(
    (e) => e.stack === "ready" && was.get(key(e)) !== "ready",
  );
}

/** A logged refusal as the question it settles: at its own line. */
export const refusedQuestion = (
  unitId: string,
  h: { spellId: number; tSeconds: number; lineIndex?: number },
  startTime: number,
): Question => ({
  read: "cooldown",
  unitId,
  spellId: String(h.spellId),
  ms: Math.round(startTime + h.tSeconds * 1000),
  cut: h.lineIndex === undefined ? "before" : { line: h.lineIndex },
});
