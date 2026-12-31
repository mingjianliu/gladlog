/** actionStackCompare.ts — 旧冷却台账与 0.4.0 行动推演栈的逐条对比(替换预演,2026-12-30)。
 *
 * 每个日志从 raw 重解析。每回合、每个友方视角跑:关栈(旧侧)、四臂 A–D ×「未知照旧指控 / 撤卡」,
 * D 臂再各跑一次带对敌开场证明。「降为复盘建议」= 照旧指控里被撤卡拿走的那些(产品代码的
 * 定义),由两次运行之差得出,不另跑。候选按 id 配对(id 含类型、单位、技能或时刻)。
 *
 * 日志真值与候选无关,单独成表:
 *  - 实际按键:按出来的那一刻,模型说「没好 / 被控 / 手被占 / 已死 / 够不着」就是错;
 *  - 被拒按键(只有录制者有):客户端答「尚未恢复」而没有公共冷却、踢锁、连按能解释时,
 *    模型说「好了」就是错。
 *
 * 用法:
 *   npx tsx packages/eval/scripts/actionStackCompare.ts --manifest <清单> --out <文件.jsonl> [--fresh] [--arms A,B,C,D] [--no-truth]
 *   npx tsx packages/eval/scripts/actionStackCompare.ts --report <a.jsonl> [<b.jsonl> …]
 * `--fresh`:每次运行都用新建的回合对象(验证复用对象不改结果时用;慢)。
 */
import {
  type CandidateEvent,
  englishNameIndex,
  ensureAnalysisData,
  isHealerSpec,
} from "@gladlog/analysis";
import { buildActionChannel } from "@gladlog/analysis/src/actionWindows/actionChannel";
import { buildActionTiming } from "@gladlog/analysis/src/actionWindows/actionTiming";
import {
  type ActionStackArm,
  setActionStack,
} from "@gladlog/analysis/src/actionWindows/enable";
import { stackRoundRead } from "@gladlog/analysis/src/actionWindows/stackProvider";
import {
  dropKeyRepeatRejects,
  gcdLockedUntilS,
  NOT_READY_REASONS,
} from "@gladlog/analysis/src/analysis/candidates/shared";
import { buildMatchContext } from "@gladlog/analysis/src/context/buildMatchContext";
import { getEnglishSpellName } from "@gladlog/analysis/src/data/spellEffectData";
import { prepareAnalysedRound } from "@gladlog/analysis/src/utils/arenaLeave";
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
import {
  type RawStreams,
  type RawStreamsAbsolute,
  rawStreamsAbsoluteCollector,
} from "@gladlog/analysis/src/utils/rawStreams";
import { roundState } from "@gladlog/analysis/src/utils/roundState";
import {
  guardedRead,
  stackCounts,
  stackProvider,
  stackRoundOfUnit,
  type UnknownPolicy,
} from "@gladlog/analysis/src/utils/stackReadiness";
import { GladLogParser, type GladMatch } from "@gladlog/parser";
import {
  type ICombatUnit,
  LogEvent,
  toLegacyMatch,
} from "@gladlog/parser-compat";
import { appendFileSync, readFileSync, writeFileSync } from "fs";

import {
  candidatesAsTheAppRuns,
  roundRawStreams,
} from "../src/corpus/appCandidates";
import {
  forEachLogFileLine,
  readManifest,
  unreadableLog,
} from "../src/corpus/logLines";
import { splitTeams } from "../src/explore/storeAccess";

type Legacy = ReturnType<typeof toLegacyMatch>;
type Menu = Map<string, CandidateEvent>;
interface Run {
  key: string;
  arm: ActionStackArm;
  unknown: UnknownPolicy;
  foeOpening: boolean;
}

const NAMES = /、|; /;
/** The buttons an event accuses its presser of holding, off its own facts. */
export function accusedButtons(
  c: CandidateEvent,
  ownerId: string,
): { presser: string; byName: boolean; names: string[] }[] {
  const f = (c as { facts?: Record<string, string> }).facts ?? {};
  const own = (names: (string | undefined)[]) => [
    {
      presser: ownerId,
      byName: false,
      names: names.flatMap((n) => (n ? [n.trim()] : [])),
    },
  ];
  const list = (s: string | undefined, by: RegExp) => s?.split(by) ?? [];
  switch (c.type) {
    case "cd-hoarded":
      return own(list(f.readyCds, /; /));
    case "cd-waste":
      return own([c.spell]);
    case "external-unused":
      return own([f.external]);
    case "cc-avoidable":
      return own(list(f.avoidableWith, NAMES));
    case "kick-priority-missed":
      return own([f.kick]);
    case "missed-cleanse":
      return own(list(f.ownerDispelSpell, NAMES));
    case "md-cyclone-window":
      return own([c.spell]);
    case "missed-sync-window":
      // `Combustion (Name-Realm's); …`
      return list(f.readyCds, /; /).flatMap((s) => {
        const m = /^(.+?) \((.+)'s\)$/.exec(s);
        return m
          ? [{ presser: m[2]!, byName: true, names: [m[1]!] }]
          : own([s.replace(/ \(.*\)$/, "")]);
      });
    default:
      return [];
  }
}

/** Whose hand a candidate's readiness facts are about: an eaten kick's are the
 * enemy kickers', a sync window's its holder's, any other's the player's. */
function askedLayer(
  c: CandidateEvent,
  ownerId: string,
  units: readonly ICombatUnit[],
  layerOf: (unitId: string) => string,
): string {
  if (c.type === "kick-eaten") return "对手";
  const by = accusedButtons(c, ownerId)[0];
  const presser = by?.byName
    ? units.find((u) => u.name === by.presser)?.id
    : undefined;
  return layerOf(presser ?? ownerId);
}

const COUNTED = ["readings", "unknown", "errors"] as const;
const NEAR_KICK_MS = 8_000;
/** A button of less than this is not what the ledger tracks. */
const MIN_TRACKED_CD_S = 8;

const successOf = (u: ICombatUnit) =>
  u.spellCastEvents.filter(
    (r) =>
      r.srcUnitId === u.id &&
      !!r.spellId &&
      r.logLine.event === LogEvent.SPELL_CAST_SUCCESS,
  );

function idsOfName(unit: ICombatUnit, combat: Legacy, name: string): string[] {
  const first = name.split(" / ")[0]!;
  const held = [
    ...unitCooldownLedger(unit, combat as never).map((cd) => cd.spellId),
    ...successOf(unit).map((r) => r.spellId!),
  ].filter((id) => getEnglishSpellName(id) === first);
  const ids = held.length ? held : (englishNameIndex()?.get(first) ?? []);
  return [...new Set(ids)].filter((id) =>
    unitCooldownEntry(unit, combat as never, id),
  );
}

type Tally = Record<string, number>;
const bump = (t: Tally, k: string, n = 1) => void (t[k] = (t[k] ?? 0) + n);

type Note = (kind: string, row: object) => void;

/** Every stretch over a second long in which one side has a tracked button in
 * hand and the other has not, and whether the log settles it: a press inside
 * it proves the button was in hand, a clean "not ready" refusal that it was
 * not. */
function stretchesOf(
  combat: Legacy,
  streams: RawStreams | undefined,
  players: ICombatUnit[],
  tally: Tally,
  note: Note,
): void {
  const { startTime } = combat;
  for (const u of players) {
    const round = stackRoundOfUnit(u);
    if (!round) continue;
    const casts = successOf(u);
    const near = [
      ...casts.map((c) => c.timestamp),
      ...(u.castStartEvents ?? []).map((c) => c.timestamp),
    ];
    for (const cd of unitCooldownLedger(u, combat as never)) {
      if (cd.isProcOnly) continue;
      const spans = stackProvider().spans(round, u.id, cd.spellId);
      if (!spans?.length) continue;
      const windows = cd.readyWindows ?? cd.availableWindows;
      const said = [
        ...new Set([
          ...spans.map((x) => (x.fromMs - startTime) / 1000),
          ...windows.flatMap((w) => [w.fromSeconds, w.toSeconds]),
        ]),
      ].sort((a, b) => a - b);
      const presses = casts
        .filter((c) => c.spellId === cd.spellId)
        .map((c) => (c.timestamp - startTime) / 1000);
      let sum = 0;
      for (const [i, from] of said.entries()) {
        const to = said[i + 1];
        if (to === undefined || to - from <= 1e-6) continue;
        const mid = (from + to) / 2;
        const ledger = windows.some(
          (w) => w.fromSeconds <= mid && w.toSeconds >= mid,
        );
        const at = spans
          .filter((x) => x.fromMs <= startTime + mid * 1000)
          .at(-1);
        if (!at) continue;
        const cell = `${layerIn(combat)(u.id)}|${ledger ? "ready" : "down"}→${at.state}`;
        bump(tally, `seconds|${cell}`, to - from);
        sum += to - from;
        if (at.state === (ledger ? "ready" : "down") || to - from <= 1)
          continue;
        const pressed = presses.filter(
          (t) => t > from + 0.01 && t <= to + 0.001,
        );
        const refused = (streams?.castFailed ?? []).filter(
          (h) =>
            h.unitGuid === u.id &&
            String(h.spellId) === cd.spellId &&
            NOT_READY_REASONS.has(h.reason) &&
            h.tSeconds > from &&
            h.tSeconds < to &&
            !near.some((ms) => {
              const ago = h.tSeconds - (ms - startTime) / 1000;
              return ago >= 0 && ago < 1.5;
            }),
        );
        // a press at the very end says it was in hand then, not before
        const proof = pressed.some((t) => t < to - 0.05)
          ? "pressed"
          : pressed.length
            ? "ends-at-press"
            : refused.length
              ? "refused"
              : "unproven";
        const code = at.state === "ready" ? "" : `|${at.code}`;
        bump(tally, `stretch|${cell}${code}|${proof}`);
        if (at.state !== "unknown" || proof !== "unproven")
          note(`stretch ${cell} ${proof}`, {
            unit: u.name,
            id: cd.spellId,
            spell: cd.spellName,
            from,
            to,
            code: at.code,
            pressed: pressed.slice(0, 3),
            refused: refused.slice(0, 3).map((h) => h.tSeconds),
          });
      }
      if (sum > 0) bump(tally, `seconds|${layerIn(combat)(u.id)}|buttons`);
    }
  }
}

/** Whose button: the recorder's own (the one unit whose refused presses are
 * logged), a teammate's, an enemy's. */
const layerIn = (combat: Legacy) => (unitId: string) =>
  unitId === combat.playerId
    ? "本人"
    : (combat.units as Record<string, ICombatUnit>)[unitId]?.reaction === 1
      ? "队友"
      : "对手";

/** What the log itself proves about both sides' answers. */
function truthOf(
  combat: Legacy,
  streams: RawStreams | undefined,
  tally: Tally,
  examples: object[],
  where: object,
): void {
  const units = combat.units as Record<string, ICombatUnit>;
  const players = Object.values(units).filter((u) => !!u.info);
  const { startTime } = combat;
  const note: Note = (kind, row) => {
    if (
      examples.filter((e) => (e as { kind: string }).kind === kind).length < 12
    )
      examples.push({ kind, ...where, ...row });
  };
  for (const u of players) {
    const side = layerIn(combat)(u.id);
    const round = stackRoundOfUnit(u);
    if (!round) continue;
    const casts = successOf(u);
    // the enemy players and their pets, as every reader of the controls asks
    const foes = enemySourceIds(
      players.filter((p) => p.reaction !== u.reaction),
      Object.values(units),
    );
    const holds = new Map<string, { from: number; to: number }[]>();
    const starts = new Map<string, number[]>();
    for (const s of u.castStartEvents ?? [])
      if (s.spellId)
        starts.set(s.spellId, [...(starts.get(s.spellId) ?? []), s.timestamp]);
    // the buttons the coaching reads, apart from the rotation's
    const tracked = new Set(
      unitCooldownLedger(u, combat as never).map((cd) => cd.spellId),
    );
    const castSeconds = casts.map((c) => (c.timestamp - startTime) / 1000);
    const prev = new Map<string, number>();
    for (const c of casts) {
      const id = c.spellId!;
      // one press can log a row per recipient (Power Infusion)
      const again = c.timestamp - (prev.get(id) ?? -Infinity) < 300;
      prev.set(id, c.timestamp);
      if (again || c.timestamp <= startTime || c.timestamp >= combat.endTime)
        continue;
      const s = (c.timestamp - startTime) / 1000;
      const entry = unitCooldownEntry(u, combat as never, id);
      if (
        !entry ||
        entry.isProcOnly ||
        entry.cooldownSeconds < MIN_TRACKED_CD_S
      )
        continue;
      const dest =
        c.destUnitId && units[c.destUnitId]?.info ? c.destUnitId : u.id;
      const aimed =
        dest === u.id ? "self" : foes.has(dest) ? "at-foe" : "at-ally";
      // the last instant before the press spent anything
      const before = c.timestamp - 1;
      const book = tracked.has(entry.spellId) ? "ledger" : "other";
      const row = {
        book,
        unit: u.name,
        id,
        spell: getEnglishSpellName(id),
        t: s,
      };
      // cooldown
      const ledger = unitCooldownAvailableAt(u, combat as never, id, s, {
        before: true,
      });
      const p = stackProvider();
      const said = p.cooldown(round, u.id, id, before, dest);
      const foe = setActionStack("off", { foeOpening: true });
      const opened = p.cooldown(round, u.id, id, before, dest);
      foe();
      const late =
        said?.state === "down" && said.readyMs !== undefined
          ? said.readyMs - c.timestamp
          : undefined;
      const stack =
        said?.state === "down" &&
        late !== undefined &&
        late <= CD_INSTANT_SLACK_S * 1000
          ? "down≤0.5s"
          : (said?.state ?? "none");
      bump(
        tally,
        `press|cooldown|${book}|${side}|${aimed}|${ledger ? "ready" : "down"}→${stack}`,
      );
      if (opened && opened.state !== said?.state)
        bump(
          tally,
          `press|foe-opening|${book}|${side}|${aimed}|${said?.state}→${opened.state}`,
        );
      if (!ledger)
        note(`press-ledger-down-${book}`, { ...row, stack, code: said?.code });
      if (stack === "down")
        note(`press-stack-down-${book}`, {
          ...row,
          ledger,
          code: said?.code,
          late,
        });
      // the unit's own state: an instant only (a cast is pressed at its start)
      const instant = !starts
        .get(id)
        ?.some((ms) => ms <= c.timestamp && ms > c.timestamp - 6000);
      if (!instant) continue;
      const onSelf = dest === u.id;
      let iv = holds.get(`${id}|${onSelf}`);
      if (!iv) {
        iv = pressBlockedIntervalsForSpells(
          u,
          foes,
          [id],
          Object.values(units),
          onSelf,
          {
            hardCcPerSpell: true,
            lifeSavingCounts: true,
          },
        );
        holds.set(`${id}|${onSelf}`, iv);
      }
      // a control's own first and last milliseconds are not evidence
      const held = iv.some(
        (x) => x.from + 50 < c.timestamp && x.to - 50 > c.timestamp,
      );
      const spans = p.control(round, u.id, id, onSelf) ?? [];
      const at = spans.filter((h) => h.fromMs <= c.timestamp - 50).at(-1);
      const until = spans[spans.indexOf(at!) + 1]?.fromMs ?? Infinity;
      const ctl =
        at && until > c.timestamp + 50 ? at.state : at ? "edge" : "none";
      bump(tally, `press|control|${side}|${held ? "down" : "ready"}→${ctl}`);
      if (held || ctl === "down")
        note(held ? "press-ledger-held" : "press-stack-held", {
          ...row,
          stack: ctl,
          code: at?.code,
          by: at?.by?.spellId,
        });
      const gcd = p.gcd(round, u.id, id, before);
      const others = castSeconds.filter((x) => x < s - 1e-6);
      const oldGcd = gcdLockedUntilS(others, s) === undefined;
      bump(
        tally,
        `press|gcd|${side}|${oldGcd ? "free" : "locked"}→${gcd?.state ?? "none"}`,
      );
      if (gcd?.state === "down")
        note("press-stack-gcd", { ...row, code: gcd.code });
      const life = p.life(round, u.id, before);
      bump(tally, `press|life|${side}|→${life?.state ?? "none"}`);
      if (aimed === "at-ally") {
        const reach = p.reach(round, u.id, id, dest, before);
        bump(tally, `press|reach|${side}|→${reach?.state ?? "none"}`);
        if (reach?.state === "down")
          note("press-stack-reach", {
            ...row,
            dest: units[dest]?.name,
            code: reach.code,
          });
      }
    }
  }
  stretchesOf(combat, streams, players, tally, note);
  const me = units[combat.playerId as string];
  const round = me && stackRoundOfUnit(me);
  if (!me || !round || !streams?.available) return;
  const casts = successOf(me);
  const own = casts.map((c) => ({
    spellId: c.spellId!,
    tSeconds: (c.timestamp - startTime) / 1000,
  }));
  // a cast with a cast time starts the global cooldown at its start
  const began = (me.castStartEvents ?? []).map(
    (r) => (r.timestamp - startTime) / 1000,
  );
  const kicked = (me.actionIn ?? [])
    .filter((a) => a.logLine.event === LogEvent.SPELL_INTERRUPT)
    .map((a) => a.timestamp);
  const refused = dropKeyRepeatRejects(
    streams.castFailed.filter(
      (h) => h.unitGuid === me.id && NOT_READY_REASONS.has(h.reason),
    ),
    own,
  );
  let last: { id: string; t: number } | undefined;
  for (const h of refused) {
    const id = String(h.spellId);
    const same = last?.id === id && h.tSeconds - last.t < 1;
    last = { id, t: h.tSeconds };
    const ms = startTime + h.tSeconds * 1000;
    const entry = unitCooldownEntry(me, combat as never, id);
    if (
      same ||
      h.tSeconds <= 0 ||
      !entry ||
      entry.isProcOnly ||
      entry.cooldownSeconds < MIN_TRACKED_CD_S
    )
      continue;
    const book = unitCooldownLedger(me, combat as never).some(
      (cd) => cd.spellId === entry.spellId,
    )
      ? "ledger"
      : "other";
    const p = stackProvider();
    // what else the client answers with the same words for
    const why =
      gcdLockedUntilS(
        own.map((c) => c.tSeconds),
        h.tSeconds,
      ) !== undefined
        ? "after-own-cast"
        : began.some((b) => b <= h.tSeconds && h.tSeconds - b < 1.5)
          ? "after-own-start"
          : kicked.some((k) => k <= ms && k > ms - NEAR_KICK_MS)
            ? "after-kick"
            : "clean";
    const ledger = unitCooldownAvailableAt(
      me,
      combat as never,
      id,
      h.tSeconds,
      {
        before: true,
      },
    );
    const said = p.cooldown(round, me.id, id, ms, me.id);
    const foe = setActionStack("off", { foeOpening: true });
    const opened = p.cooldown(round, me.id, id, ms, me.id);
    foe();
    bump(
      tally,
      `refused|${book}|${why}|${ledger ? "ready" : "down"}→${said?.state ?? "none"}`,
    );
    if (opened?.state !== said?.state)
      bump(
        tally,
        `refused|foe-opening|${book}|${why}|${said?.state}→${opened?.state}`,
      );
    if (why === "clean" && (ledger || said?.state === "ready"))
      note(`refused-but-ready-${book}`, {
        id,
        spell: getEnglishSpellName(id),
        t: h.tSeconds,
        ledger,
        stack: said?.state,
        code: said?.code,
      });
  }
}

/** Both sides' answers for one accused button at the event's instant, and what
 * the player did next. */
function buttonEvidence(
  combat: Legacy,
  streams: RawStreams | undefined,
  presser: ICombatUnit,
  name: string,
  tS: number,
  target: string | undefined,
  facts: (s: number) => ReturnType<ReturnType<typeof roundState>["at"]>,
) {
  const round = stackRoundOfUnit(presser);
  const ids = idsOfName(presser, combat, name);
  if (!round || !ids.length) return { name, unresolved: true };
  const { startTime } = combat;
  const ms = startTime + tS * 1000;
  const p = stackProvider();
  const mine = streams?.available
    ? streams.castFailed.filter((h) => h.unitGuid === presser.id)
    : [];
  return {
    name,
    ids: ids.map((id) => {
      const ledger = unitCooldownAvailableAt(presser, combat as never, id, tS);
      const cd = p.cooldown(round, presser.id, id, ms, target ?? presser.id);
      const next = successOf(presser).find(
        (c) => c.spellId === id && c.timestamp >= ms,
      );
      const attempts = streams?.available ? streams.castFailed : null;
      const { clock } = stackRoundRead(round);
      const active = guardedRead(
        () => facts(tS).facts(presser.id).cast as never,
      );
      const commit = guardedRead(
        () =>
          buildActionChannel(combat as never, presser, attempts, clock)(
            id,
            target ?? presser.id,
            ms,
            ms + 1500,
            active as never,
          ).commitment,
      );
      const timing = guardedRead(() =>
        buildActionTiming(combat as never, presser, clock)(
          id,
          ms,
          ms + 1500,
          target ?? presser.id,
        ),
      );
      const hold = (p.control(round, presser.id, id, !target) ?? [])
        .filter((h) => h.fromMs <= ms)
        .at(-1);
      return {
        id,
        ledger: ledger === undefined ? "none" : ledger ? "ready" : "down",
        stack: cd?.state ?? "none",
        code: cd?.code,
        backInS:
          cd?.readyMs !== undefined ? (cd.readyMs - ms) / 1000 : undefined,
        control: hold && `${hold.state}/${hold.code}/${hold.by?.spellId ?? ""}`,
        gcd: p.gcd(round, presser.id, id, ms)?.state,
        reach: target
          ? p.reach(round, presser.id, id, target, ms)?.code
          : undefined,
        commit: commit && `${commit.state}/${commit.code ?? ""}`,
        timing: timing && `${timing.state}/${timing.code}`,
        nextPressS: next && (next.timestamp - ms) / 1000,
        refused: mine
          .filter(
            (h) =>
              String(h.spellId) === id &&
              h.tSeconds > tS - 3 &&
              h.tSeconds < tS + 6,
          )
          .slice(0, 6)
          .map((h) => [h.tSeconds, h.reason]),
      };
    }),
  };
}

const lineDiff = (a: string, b: string) => {
  const left = new Map<string, number>();
  for (const l of a.split("\n")) left.set(l, (left.get(l) ?? 0) + 1);
  const added: string[] = [];
  for (const l of b.split("\n")) {
    const n = left.get(l) ?? 0;
    if (n > 0) left.set(l, n - 1);
    else added.push(l);
  }
  const removed = [...left].flatMap(([l, n]) => Array<string>(n).fill(l));
  return { removed, added };
};

async function run(argv: string[]): Promise<void> {
  const opt = (k: string) => {
    const i = argv.indexOf(k);
    return i < 0 ? undefined : argv[i + 1];
  };
  const out = opt("--out")!;
  const fresh = argv.includes("--fresh");
  const arms = (opt("--arms") ?? "D,C,B,A").split(",") as ActionStackArm[];
  await ensureAnalysisData();
  // The first one is the timed one: a whole D pass on a new round object.
  const runs: Run[] = [
    ...arms.flatMap((arm) =>
      (["drop", "accuse"] as const).map((unknown) => ({
        key: `${arm}/${unknown}`,
        arm,
        unknown,
        foeOpening: false,
      })),
    ),
    ...(arms.includes("D")
      ? (["drop", "accuse"] as const).map((unknown) => ({
          key: `D/${unknown}/foe`,
          arm: "D" as const,
          unknown,
          foeOpening: true,
        }))
      : []),
  ];
  writeFileSync(out, "");
  const emit = (row: object) => appendFileSync(out, JSON.stringify(row) + "\n");
  for (const file of readManifest(opt("--manifest")!, {})) {
    const parser = new GladLogParser();
    const items: GladMatch[] = [];
    parser.on("match", (m) => items.push(m));
    parser.on("shuffle", (s) => items.push(...(s.rounds as never[])));
    const streams = rawStreamsAbsoluteCollector();
    try {
      forEachLogFileLine(file, (line) => {
        parser.push(line);
        streams.push(line);
      });
    } catch (e) {
      unreadableLog(file, e);
      emit({ row: "unreadable", file });
      continue;
    }
    parser.end();
    const pass: RawStreamsAbsolute = streams.result();
    for (const [i, m] of items.entries()) {
      const build = (): Legacy =>
        toLegacyMatch({ ...m, rawLines: [] } as GladMatch);
      const where = { file: file.split("/").at(-1)!.slice(0, 8), round: i };
      let old: Legacy;
      try {
        old = build();
      } catch (e) {
        emit({ row: "failed", ...where, at: "legacy", why: String(e) });
        continue;
      }
      const { friends } = splitTeams(old);
      stackCounts.layerOf = layerIn(old);
      const ms: Tally = {};
      const menus = new Map<string, Menu>();
      const menu = (key: string, legacy: Legacy, owner: string) => {
        const t0 = performance.now();
        try {
          const list = candidatesAsTheAppRuns(legacy, owner, pass);
          menus.set(`${key}|${owner}`, new Map(list.map((c) => [c.id, c])));
        } catch (e) {
          emit({ row: "failed", ...where, at: key, owner, why: String(e) });
        }
        bump(ms, key, performance.now() - t0);
      };
      for (const o of friends) menu("off", old, o.id);
      for (const k of COUNTED) stackCounts[k].clear();
      let shared = build();
      for (const r of runs) {
        if (fresh) shared = build();
        const back = setActionStack(r.arm, {
          unknown: r.unknown,
          foeOpening: r.foeOpening,
        });
        for (const o of friends) menu(r.key, shared, o.id);
        back();
      }
      const ctx = new Map<string, string>();
      for (const [key, legacy] of [
        ["off", old],
        ["D/accuse", shared],
      ] as const) {
        const back = setActionStack(key === "off" ? "off" : "D");
        const teams = splitTeams(legacy);
        for (const o of friends) {
          const t0 = performance.now();
          try {
            ctx.set(
              `${key}|${o.id}`,
              buildMatchContext(legacy, teams.friends, teams.enemies, {
                owner: teams.friends.find((x) => x.id === o.id)!,
                rawStreams: roundRawStreams(legacy, pass),
              }),
            );
          } catch (e) {
            emit({
              row: "failed",
              ...where,
              at: `ctx ${key}`,
              owner: o.id,
              why: String(e),
            });
          }
          bump(ms, `ctx ${key}`, performance.now() - t0);
        }
        back();
      }
      const counts = Object.fromEntries(
        COUNTED.map((k) => [k, Object.fromEntries(stackCounts[k])]),
      );
      // Evidence is read off a round object with the switches off: the ledger
      // answers alone, the stack is asked by name.
      const on = setActionStack("D");
      const { combat, rawStreams } = prepareAnalysedRound(
        shared,
        roundRawStreams(shared, pass),
      );
      on();
      const lookup = combat as Legacy;
      const teams = splitTeams(lookup);
      const state = roundState(
        lookup as never,
        teams.friends,
        teams.enemies,
        undefined,
        rawStreams,
      );
      let frame: { s: number; f: ReturnType<typeof state.at> } | undefined;
      const facts = (s: number) =>
        (frame?.s === s ? frame : (frame = { s, f: state.at(s, "live") })).f;
      const units = Object.values(
        lookup.units as Record<string, ICombatUnit>,
      ).filter((u) => u.info);
      for (const o of friends) {
        const off = menus.get(`off|${o.id}`) ?? new Map();
        const all = new Map(off);
        for (const r of runs)
          for (const [id, c] of menus.get(`${r.key}|${o.id}`) ?? [])
            if (!all.has(id)) all.set(id, c);
        const who = {
          owner: o.name,
          spec: String(o.spec),
          role: isHealerSpec(o.spec) ? "healer" : "dps",
          recorder: o.id === old.playerId,
        };
        for (const [id, c] of all) {
          const sides: Record<string, unknown> = {};
          for (const r of runs) {
            const got = menus.get(`${r.key}|${o.id}`)?.get(id);
            const was = off.get(id);
            const f = (x?: CandidateEvent) =>
              (x as { facts?: Record<string, unknown> } | undefined)?.facts ??
              {};
            sides[r.key] = !got
              ? was
                ? "gone"
                : "absent"
              : !was
                ? "new"
                : JSON.stringify(f(got)) === JSON.stringify(f(was))
                  ? "same"
                  : Object.fromEntries(
                      [
                        ...new Set([
                          ...Object.keys(f(got)),
                          ...Object.keys(f(was)),
                        ]),
                      ]
                        .filter((k) => f(got)[k] !== f(was)[k])
                        .map((k) => [k, [f(was)[k], f(got)[k]]]),
                    );
          }
          const victim = (c as { facts?: Record<string, string> }).facts
            ?.victim;
          const target = units.find((u) => u.name === victim)?.id;
          emit({
            row: "candidate",
            ...where,
            ...who,
            type: c.type,
            id,
            asked: askedLayer(c, o.id, units, layerIn(old)),
            t: c.t,
            facts: (c as { facts?: unknown }).facts,
            sides,
            buttons: accusedButtons(c, o.id).flatMap((b) => {
              const u = units.find((x) =>
                b.byName ? x.name === b.presser : x.id === b.presser,
              );
              return u
                ? b.names.map((n) => ({
                    presser: u.name,
                    ...buttonEvidence(
                      lookup,
                      rawStreams,
                      u,
                      n,
                      c.t,
                      c.type === "external-unused" ? target : undefined,
                      facts,
                    ),
                  }))
                : [];
            }),
          });
        }
        const a = ctx.get(`off|${o.id}`);
        const b = ctx.get(`D/accuse|${o.id}`);
        if (a !== undefined && b !== undefined && a !== b)
          emit({ row: "context", ...where, ...who, ...lineDiff(a, b) });
      }
      const tally: Tally = {};
      const examples: object[] = [];
      const t0 = performance.now();
      if (!argv.includes("--no-truth"))
        try {
          truthOf(lookup, rawStreams, tally, examples, where);
        } catch (e) {
          emit({
            row: "failed",
            ...where,
            at: "truth",
            why: String((e as Error).stack),
          });
        }
      emit({
        row: "round",
        ...where,
        bracket: (old as { startInfo?: { bracket?: string } }).startInfo
          ?.bracket,
        durationS: (lookup.endTime - lookup.startTime) / 1000,
        owners: friends.length,
        ms: Object.fromEntries(
          Object.entries({ ...ms, truth: performance.now() - t0 }).map(
            ([k, v]) => [k, Math.round(v)],
          ),
        ),
        counts,
        tally,
        examples,
      });
    }
  }
}

/** one JSONL line as the report reads it back (each `row` kind fills its own part) */
interface ReportRow {
  row: string;
  file: string;
  owners: number;
  sides: Record<string, unknown>;
  type: string;
  role: string;
  spec: string;
  recorder: boolean;
  asked: string;
  buttons: { ids?: Record<string, unknown>[] }[];
  tally: Record<string, number>;
  counts: Record<string, Record<string, number> | undefined>;
  ms: Record<string, number>;
  removed: unknown[];
  added: unknown[];
}

function report(files: string[]): void {
  const rows = files.flatMap((f) =>
    readFileSync(f, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as ReportRow),
  );
  const of = (k: string) => rows.filter((r) => r.row === k);
  const cands = of("candidate");
  const rounds = of("round");
  console.log(
    `文件 ${new Set(rows.map((r) => r.file)).size} 回合 ${rounds.length} 视角 ${rounds.reduce((n, r) => n + r.owners, 0)} 失败 ${of("failed").length} 读不了 ${of("unreadable").length}`,
  );
  const old = cands.filter((c) =>
    Object.values(c.sides).some((s) => s !== "absent" && s !== "new"),
  );
  console.log(`旧侧候选 ${old.length}`);
  const arms = Object.keys(cands[0]?.sides ?? {}).sort();
  const kind = (s: unknown) => (typeof s === "string" ? s : "fields");
  const table = (label: string, pick: (c: ReportRow) => string) => {
    console.log(`\n## ${label}`);
    const t = new Map<string, Tally>();
    for (const c of cands)
      for (const a of arms) {
        const k = `${pick(c)}`;
        const cell = t.get(k) ?? {};
        bump(cell, `${a} ${kind(c.sides[a])}`);
        t.set(k, cell);
      }
    for (const [k, cell] of [...t].sort())
      console.log(
        `${k}: ${arms
          .map(
            (a) =>
              `${a} ${["same", "gone", "new", "fields"].map((s) => cell[`${a} ${s}`] ?? 0).join("/")}`,
          )
          .join(" | ")}`,
      );
  };
  console.log("(每格 一致/旧有新无/旧无新有/字段变)");
  table("总", () => "全部");
  table("录制者", (c) => (c.recorder ? "录制者" : "旁观"));
  table("被问的单位", (c) => c.asked);
  table("候选类型 × 被问的单位", (c) => `${c.type} ${c.asked}`);
  table("专精", (c) => `${c.role} ${c.spec}`);
  // what "demote" would mark and "drop" take away, and whether the fact lines
  // (an unknown keeps the ledger's answer there) still call that button ready
  console.log("\n## 撤卡 / 降级,与事实行同屏不一致");
  for (const drop of arms.filter((a) => a.includes("/drop"))) {
    const accuse = drop.replace("/drop", "/accuse");
    const t: Tally = {};
    for (const c of cands) {
      if (c.sides[accuse] === "gone" || c.sides[accuse] === "absent") continue;
      const gone = c.sides[drop] === "gone" || c.sides[drop] === "absent";
      const thinner = !gone && kind(c.sides[drop]) !== kind(c.sides[accuse]);
      if (!gone && !thinner) continue;
      bump(t, `${c.type} ${gone ? "撤" : "字段变"}`);
      if (
        gone &&
        c.buttons.some((b) =>
          b.ids?.some((i) => i.ledger === "ready" && i.stack === "unknown"),
        )
      )
        bump(t, `${c.type} 撤且事实行仍说就绪`);
    }
    console.log(`${drop}: ${JSON.stringify(t)}`);
  }
  console.log("\n## 只记录:指控时刻的施法占用与读条(按点名的按钮计)");
  const busy: Tally = {};
  for (const c of cands)
    for (const b of c.buttons)
      for (const i of b.ids ?? [])
        for (const k of ["commit", "timing"])
          bump(busy, `${k} ${String(i[k]).split("/")[0]}`);
  console.log(JSON.stringify(busy));
  const total: Tally = {};
  for (const r of rounds)
    for (const [k, n] of Object.entries(r.tally)) bump(total, k, n as number);
  console.log("\n## 日志真值");
  for (const [k, n] of Object.entries(total).sort())
    console.log(`${k} ${Math.round(n)}`);
  for (const name of ["readings", "unknown", "errors"]) {
    const t: Tally = {};
    for (const r of rounds)
      for (const [k, n] of Object.entries(r.counts[name] ?? {}))
        bump(t, k, n as number);
    console.log(`\n## ${name}`);
    for (const [k, n] of Object.entries(t).sort()) console.log(`${k} ${n}`);
  }
  console.log("\n## 每档耗时(秒)");
  const byFile = new Map<string, Tally>();
  for (const r of rounds) {
    const t = byFile.get(r.file) ?? {};
    for (const [k, n] of Object.entries(r.ms)) bump(t, k, (n as number) / 1000);
    byFile.set(r.file, t);
  }
  for (const [f, t] of byFile)
    console.log(
      f,
      Object.entries(t)
        .map(([k, n]) => `${k} ${n.toFixed(1)}`)
        .join(" "),
    );
  const ctx = of("context");
  console.log(
    `\n## 上下文(关栈 对 D 臂)有差异的视角 ${ctx.length},少 ${ctx.reduce((n, c) => n + c.removed.length, 0)} 行,多 ${ctx.reduce((n, c) => n + c.added.length, 0)} 行`,
  );
  for (const f of of("failed")) console.log("失败", JSON.stringify(f));
}

const argv = process.argv.slice(2);
const at = argv.indexOf("--report");
if (at >= 0) report(argv.slice(at + 1));
else if (argv.includes("--manifest") && argv.includes("--out")) await run(argv);
else {
  console.error(
    "usage: actionStackCompare.ts --manifest <path> --out <file.jsonl> [--fresh] [--arms A,B,C,D] [--no-truth] | --report <file.jsonl> …",
  );
  process.exit(1);
}
