/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (auraEvents, actionIn, spellCastEvents) */
/**
 * scan5/effectEnd.ts — class 8 of the round-7 audit (fact7 F21): when an
 * effect ended and why. One check per sub-class, each read off the round's
 * own rows, never through the predicate it audits (lookups — names, DB2 — are
 * fine):
 *
 *  - `ccEndCauseLogged` (D3, D38, D73): a control line printing `ended early —
 *    cause not logged`, its aura's REMOVED row found on the holder. Kinds:
 *    `break row` (a BROKEN row of that aura within `NEAR_MS` of the REMOVED,
 *    either side), `dispel` (a SPELL_DISPEL naming it), `sanctuary` (a
 *    Blessing of Sanctuary landing on the holder), `ran its length` (the run
 *    reached the official length at the printed DR step, less `JITTER_MS`).
 *  - `naturalEndAtDeath` (D15): a line blaming a death for an end —
 *    `removed at your death`, `ended at their death`, `ended at death`, `its
 *    target died` — whose run reached the aura's full length for its caster
 *    (× the printed DR step; a control line's length is the producer's for
 *    that application, `ccFullDurationForApplication` with its
 *    `ccLandingStateAt` — GH #250). The run is the line's own: `removed at your
 *    death` the owner's copy, `its target died` a dead unit's copy of that
 *    source, a control or `[ENEMY DEF]` line the named unit's copy applied in
 *    the printed second (those lines stand at the start). Another caster's
 *    copy on another unit says nothing about this one. Kinds `full length`,
 *    `left a survivor` (the same source's aura left a unit that lived on, in
 *    the same millisecond).
 *  - `channelOutlived` (D12): `[YOU] [CD] X (channeled Ns, ended m:ss)` with
 *    a cast row of the owner's inside the printed length: a channel does not
 *    run through the caster's next cast (a cast row of a button:
 *    `isButtonPress`, not a pet command). Off-GCD and castable-while-casting
 *    spells are what `kind` names, one kind per spell, so an exception shows.
 *  - `wallHeldPastHold` (D76, user ruling 2026-10-31): `defenseless a–b` on a
 *    unit whose own wall aura, the one its `[ENEMY DEF]` line prints with a
 *    length, ran into the span: the aura's logged REMOVED lies after a + 1 s.
 *    A talent-reduction fact line (`TALENT_REDUCTION_FACT_LINE_NAMES`, R52)
 *    is not a wall and is not read.
 *  - `unseenEndOpener` (D59): `X active ON THE TARGET Ns` of a stealth /
 *    invisibility aura with no end row, printed longer than the gap to the
 *    first debuff its holder put on another unit (a stealth opener whose cast
 *    row the log lost): the gap + 0.1 s. The run is the line's own: the
 *    burst target's run applied `pressed Ns after` the burst head's start, or
 *    the last one before that start for `already up`, chosen among all its
 *    runs and then read only when its REMOVED is not logged. Which debuff opens is the
 *    product's own reading (`holderOpenerDebuffAfter`, with row order inside
 *    the application's millisecond): not a snare, not one the state allows,
 *    not a standing press inside its length, not a press's own landing logged
 *    below the application (T261; codex 85-mac-minifix-T261-1 #1).
 *  - `immuneCauseUnnamed` (D61): `[CC NOT LANDED] … — logged IMMUNE` with no
 *    cause, while an aura with a DB2 school immunity covering the control's
 *    school, or a mechanic immunity for its mechanic, was up on the target.
 *  - `kickBackVsNextPress` (D28): a `[RES]` `cd:` entry or `[KICK] … back m:ss`
 *    of an interrupt putting it back later than its unit's next press of it.
 */
import { parseResRow } from "@gladlog/analysis/src/context/resRow";
import { withoutDemonFormNote } from "@gladlog/analysis/src/context/timelineSections/demonFormStartNote";
import { spellEffectData } from "@gladlog/analysis/src/data/spellEffectData";
import {
  immunityCoversSpell,
  spellSchoolMask,
} from "@gladlog/analysis/src/data/spellSchools";
import {
  buildAuraIntervals,
  officialDurationS,
} from "@gladlog/analysis/src/utils/auraIntervals";
import { buffFullDurationForCaster } from "@gladlog/analysis/src/utils/buffDuration";
import {
  channelRunsThroughPress,
  isButtonPress,
} from "@gladlog/analysis/src/utils/castCommitSpans";
import { ccLandingStateAt } from "@gladlog/analysis/src/utils/ccBreakAnalysis";
import { ccFullDurationForApplication } from "@gladlog/analysis/src/utils/ccDuration";
import { stasisReplayWindows } from "@gladlog/analysis/src/utils/combatStates";
import {
  ENEMY_DEF_TAG_NAME_RE_SRC,
  SAVE_AURA_END_UNSEEN_IDS,
} from "@gladlog/analysis/src/utils/enemyDefensives";
import { INTERRUPT_SPELL_IDS } from "@gladlog/analysis/src/utils/enemyInterrupts";
import { TALENT_REDUCTION_FACT_LINE_NAMES } from "@gladlog/analysis/src/utils/selfDefensiveMechanism";
import {
  auraBlocksMechanic,
  ccMechanicOf,
} from "@gladlog/analysis/src/utils/spellMechanics";
import { holderOpenerDebuffAfter } from "@gladlog/analysis/src/utils/stealthActionEnd";
import { AURA_NATURAL_END_JITTER_S } from "@gladlog/analysis/src/utils/unitDeath";

import {
  APPLIED,
  ev,
  fmtS,
  type IRoundCtx,
  nameOf,
  REFRESH,
  REMOVED,
  secOf,
  SUCCESS,
  successesOf,
  tsOf,
} from "./ctx";

export const CHECKS = [
  "ccEndCauseLogged",
  "naturalEndAtDeath",
  "channelOutlived",
  "wallHeldPastHold",
  "unseenEndOpener",
  "immuneCauseUnnamed",
  "kickBackVsNextPress",
] as const;

export const OUT_OF_TOTAL: ReadonlySet<string> = new Set([]);

const NEAR_MS = 50;
// the product's own tolerance for "ran its length" (`auraRanItsLength`)
const JITTER_MS = AURA_NATURAL_END_JITTER_S * 1000;
const SANCTUARY = "210256";
const BROKEN = new Set(["SPELL_AURA_BROKEN", "SPELL_AURA_BROKEN_SPELL"]);
const CC_LINE =
  /^\s*(\d+:\d\d)\s+\[(?:CC ON TEAM|CC ON ENEMY|SILENCE)\]\s+(\d+)\([^)]*\) ← (.+?) \(by .*ended early — cause not logged/;
const DR_SHARE: Record<string, number> = { Full: 1, "50%": 0.5, "25%": 0.25 };

const rowsOf = (u: any, id: string): any[] =>
  ((u.auraEvents ?? []) as any[]).filter(
    (a) => a.spellId === id && a.destUnitId === u.id,
  );
const idsNamed = (u: any, name: string): string[] => [
  ...new Set(
    ((u.auraEvents ?? []) as any[])
      .filter((a) => a.spellId && nameOf(a.spellId, a.spellName ?? "") === name)
      .map((a) => a.spellId as string),
  ),
];

function ccEndCause(ctx: IRoundCtx, line: string): void {
  const m = CC_LINE.exec(line);
  if (!m) return;
  const holder = ctx.unitOfPid(m[2]);
  if (!holder) return;
  ctx.bump("ccEndCauseLogged");
  const t = secOf(m[1]!);
  const lo = ctx.start + t * 1000;
  for (const id of idsNamed(holder, m[3]!)) {
    const rows = rowsOf(holder, id);
    const apply = rows.find(
      (a) => ev(a) === APPLIED && tsOf(a) >= lo && tsOf(a) < lo + 1000,
    );
    if (!apply) continue;
    const rm = rows.find((a) => ev(a) === REMOVED && tsOf(a) >= tsOf(apply));
    if (!rm) continue;
    const at = tsOf(rm);
    const fact = `${holder.name}#${id}#${at}`;
    const near = (x: number) => Math.abs(x - at) <= NEAR_MS;
    const say = (kind: string, d: string) =>
      ctx.violate("ccEndCauseLogged", kind, at, fact, d, line);
    if (rows.some((a) => BROKEN.has(ev(a)) && near(tsOf(a))))
      say(
        "break row",
        `${m[3]} on ${holder.name}: a BROKEN row beside its REMOVED`,
      );
    else if (
      ((holder.actionIn ?? []) as any[]).some(
        (x) =>
          ev(x) === "SPELL_DISPEL" && x.extraSpellId === id && near(tsOf(x)),
      )
    )
      say(
        "dispel",
        `${m[3]} on ${holder.name}: a dispel row beside its REMOVED`,
      );
    else if (
      ctx.units.some((u) =>
        successesOf(u).some(
          (c) =>
            c.spellId === SANCTUARY &&
            c.destUnitId === holder.id &&
            near(tsOf(c)),
        ),
      )
    )
      say(
        "sanctuary",
        `${m[3]} on ${holder.name}: Sanctuary landed at its REMOVED`,
      );
    else {
      const dr = /\[DR: \S+ (Full|50%|25%)\]/.exec(line)?.[1];
      const full = spellEffectData[id]?.durationSeconds;
      if (
        dr &&
        full &&
        at - tsOf(apply) >= full * 1000 * DR_SHARE[dr]! - JITTER_MS
      )
        say(
          "ran its length",
          `${m[3]} on ${holder.name}: ${((at - tsOf(apply)) / 1000).toFixed(3)}s of ${full}s × ${dr}`,
        );
    }
    return;
  }
}

const DEATH_LINE = new RegExp(
  String.raw`^\s*(\d+:\d\d)\s+\[(BUFF FADED|CC ON TEAM|CC ON ENEMY|${ENEMY_DEF_TAG_NAME_RE_SRC}|SILENCE)\]\s+(.*)$`,
);
const DEATH_WORDS =
  /removed at your death|ended at their death|ended at death|its target died/;

function naturalEndAtDeath(ctx: IRoundCtx, line: string): void {
  if (!DEATH_WORDS.test(line)) return;
  const m = DEATH_LINE.exec(line);
  if (!m) return;
  const faded = m[2] === "BUFF FADED";
  const rest = m[3]!;
  const named = faded
    ? undefined
    : ctx.unitOfPid(/^(\d+)\(/.exec(rest)?.[1] ?? "");
  const name = faded
    ? /^(.+?) \(/.exec(rest)?.[1]
    : (/← (.+?) \(by /.exec(rest)?.[1] ?? /: (.+?) \(/.exec(rest)?.[1]);
  if ((!faded && !named) || !name) return;
  ctx.bump("naturalEndAtDeath");
  const targetDied = /its target died/.test(rest);
  // whose copy the line talks about, and from whom
  const first = faded ? ctx.owner : named;
  const holders = targetDied ? ctx.players.filter((p) => p !== first) : [first];
  const by = /\(by (\d+)\(/.exec(rest)?.[1];
  const source = targetDied ? first : by ? ctx.unitOfPid(by) : undefined;
  const share =
    DR_SHARE[/\[DR: \S+ (Full|50%|25%)\]/.exec(rest)?.[1] ?? "Full"]!;
  const lo = ctx.start + secOf(m[1]!) * 1000;
  const dies = (u: any, at: number) =>
    ((u.deathRecords ?? []) as any[]).some(
      (d) => d.timestamp >= at - 200 && d.timestamp - at <= 200,
    );
  for (const holder of holders) {
    // one aura name can be two ids: the line's run is the one that went on
    // to the death (Snowdrift's 2 s slow beside its 4 s stun, Berserker
    // Shout's 0.1 s 384102 beside its 6 s 384100)
    const run = idsNamed(holder, name)
      .flatMap((id) => {
        const rows = rowsOf(holder, id).filter(
          (a) => !source || a.srcUnitId === source.id,
        );
        // a [BUFF FADED] line stands at the end, the rest at the start
        const started = faded
          ? undefined
          : rows.find(
              (a) =>
                ev(a) === APPLIED && tsOf(a) >= lo - 200 && tsOf(a) < lo + 1000,
            );
        if (!faded && !started) return [];
        const rm = rows.find(
          (a) =>
            ev(a) === REMOVED &&
            (started
              ? tsOf(a) >= tsOf(started)
              : tsOf(a) >= lo - 1000 && tsOf(a) < lo + 2000),
        );
        if (!rm) return [];
        const apply =
          started ??
          rows
            .filter(
              (a) =>
                (ev(a) === APPLIED || ev(a) === REFRESH) && tsOf(a) <= tsOf(rm),
            )
            .pop();
        return apply ? [{ id, rm, apply, at: tsOf(rm) as number }] : [];
      })
      .sort((x, y) => y.at - x.at)[0];
    if (!run) continue;
    const { id, rm, apply, at } = run;
    if (targetDied && !dies(holder, at)) continue;
    const caster = ctx.units.find((u) => u.id === apply.srcUnitId);
    // a control line's length is the producer's for that application
    // (`ccFullDurationForApplication` with the state it landed in,
    // `ccLandingStateAt`: an Oppressing Roar runs a Terror of the Skies
    // 3.9 s — GH #250, T428: 1215 2fbd5714 r1 2:46 read 2.935 s "of 3 s"); a
    // `[SILENCE]` line's is silence.ts's `silenceEndReading` natural end,
    // `officialDurationS` (codex 85-tk-L2-T428-1 #2: 605 7951f46f r1 3:46,
    // an Oppressing Roar silence priced 5.2 s by the control reading, 4 s
    // by the line's producer); anything else the buff's
    const full =
      m[2] === "SILENCE"
        ? officialDurationS(id, caster, tsOf(apply))
        : ((/^CC ON /.test(m[2]!)
            ? ccFullDurationForApplication(
                id,
                caster,
                ccLandingStateAt(holder, apply),
              )
            : undefined) ?? buffFullDurationForCaster(id, caster, tsOf(apply)));
    const fact = `${name}#${at}`;
    if (full && Math.abs(at - tsOf(apply) - full * share * 1000) <= JITTER_MS)
      ctx.violate(
        "naturalEndAtDeath",
        "full length",
        at,
        fact,
        `${name} on ${holder.name}: ran ${((at - tsOf(apply)) / 1000).toFixed(3)}s of ${full}s × ${share}`,
        line,
      );
    else if (
      ctx.players.some(
        (o) =>
          o !== holder &&
          !dies(o, at) &&
          rowsOf(o, id).some(
            (a) =>
              ev(a) === REMOVED &&
              tsOf(a) === at &&
              a.srcUnitId === rm.srcUnitId,
          ),
      )
    )
      ctx.violate(
        "naturalEndAtDeath",
        "left a survivor",
        at,
        fact,
        `${name} left a unit that lived on in the ms it left ${holder.name}`,
        line,
      );
  }
}

const CHANNEL_LINE =
  /^\s*(\d+:\d\d)\s+\[YOU\] \[CD\]\s+(.+?) \((?:channeled|interrupted at) (\d+\.\d)s(?:, ended|, ended) /;

function channelOutlived(ctx: IRoundCtx, line: string): void {
  const m = CHANNEL_LINE.exec(line);
  if (!m) return;
  ctx.bump("channelOutlived");
  const t = secOf(m[1]!);
  const lo = ctx.start + t * 1000;
  const press = successesOf(ctx.owner).find(
    (c) =>
      nameOf(c.spellId, c.spellName ?? "") === m[2] &&
      tsOf(c) >= lo &&
      tsOf(c) < lo + 1000,
  );
  const startRow = ((ctx.owner.spellCastEvents ?? []) as any[]).find(
    (c) =>
      ev(c) === "SPELL_CAST_START" &&
      nameOf(c.spellId, c.spellName ?? "") === m[2] &&
      tsOf(c) >= lo - 3000 &&
      tsOf(c) < lo + 1000,
  );
  const at = press ? tsOf(press) : startRow ? tsOf(startRow) : undefined;
  if (at === undefined) return;
  const channelId = String((press ?? startRow).spellId);
  const end = at + Number(m[3]) * 1000;
  const replays = stasisReplayWindows(ctx.owner);
  const inside = ((ctx.owner.spellCastEvents ?? []) as any[]).find(
    (c) =>
      (ev(c) === "SPELL_CAST_START" ||
        // a cast row with no DB2 SpellCooldowns row is no button press (a
        // pet command: Command Demon's Spell Lock 119910 inside Dark
        // Harvest, its ticks running on — `isButtonPress`, codex 20-F25-01)
        (ev(c) === SUCCESS &&
          isButtonPress(String(c.spellId)) &&
          // Stasis letting a stored spell go is no press either: the
          // channel runs on (`stasisReplayWindows`; T85, wide s0/200 r3: a
          // Dream Breath row 6 ms after the ready aura ran out, Emerald
          // Communion's aura and heal ticks going on to the printed 3.6 s)
          !replays.some((w) => tsOf(c) >= w.from && tsOf(c) <= w.to))) &&
      c.srcUnitId === ctx.owner.id &&
      nameOf(c.spellId, c.spellName ?? "") !== m[2] &&
      tsOf(c) > at + 100 &&
      tsOf(c) < end - 100 &&
      // a press the channel ran on through, the producer's reading (T284:
      // Ultimate Penitence's ascent before its bolts, codex
      // 85-tk-L5-T284-1c #4)
      !channelRunsThroughPress(ctx.owner, channelId, at, tsOf(c)),
  );
  if (inside)
    ctx.violate(
      "channelOutlived",
      nameOf(inside.spellId, inside.spellName ?? ""),
      at,
      `${m[2]}#${at}`,
      `${m[2]} printed ${m[3]}s, ${nameOf(inside.spellId, inside.spellName ?? "")} ${ev(inside)} at +${((tsOf(inside) - at) / 1000).toFixed(3)}s`,
      line,
    );
}

/** the kill target is the one the window header names (`[KILL WINDOW] a–b
 * [(Ns)] on <Spec> (<name>):`), never a later ` on cooldown (back inside: …)`
 * (batch review 80-PIPE-202-B184 #2: the greedy ` on ` took T167's clause as
 * the target and the check never saw the line); a realm with its own
 * parentheses (`Duibz-Aggra(Português)-EU`) is one name, as promptQualityCheck
 * reads it (lane review 85-tk-WIN-T167-3) */
export const KILL_WINDOW_ON =
  /\[(?:KILL WINDOW|VULNERABLE)\] \d+:\d\d–\d+:\d\d(?: \(\d+s\))? on [^(]+ \(([^()]+(?:\([^()]*\)[^()]*)*)\):.*defenseless (\d+:\d\d)–(\d+:\d\d)/;
const ENEMY_DEF_WALL =
  /^\s*(\d+:\d\d)\s+\[ENEMY DEF\]\s+(\d+)\([^)]*\)(?: \([^)]*\))?: (.+?) \((?:\d+%), (\d+\.\d)s/;

function wallHeldPastHold(ctx: IRoundCtx): void {
  const walls = ctx.lines.flatMap((l) => {
    const m = ENEMY_DEF_WALL.exec(l);
    // a talent-reduction fact line (`Feint (20%, 6.0s)`, R52) is no wall: the
    // span is not held by it, by ruling
    return m && !TALENT_REDUCTION_FACT_LINE_NAMES.includes(m[3]!)
      ? [
          {
            at: secOf(m[1]!),
            unit: ctx.unitOfPid(m[2]),
            name: m[3]!,
            len: Number(m[4]),
          },
        ]
      : [];
  });
  for (const line of ctx.lines) {
    const m = KILL_WINDOW_ON.exec(line);
    if (!m) continue;
    const unit = ctx.byName.get(m[1]!);
    if (!unit) continue;
    ctx.bump("wallHeldPastHold");
    const a = secOf(m[2]!);
    const b = secOf(m[3]!);
    for (const w of walls) {
      if (w.unit !== unit) continue;
      const end = w.at + w.len;
      if (w.at <= a && end > a + 1 && a < b)
        ctx.violate(
          "wallHeldPastHold",
          "aura outlasted the hold",
          ctx.start + a * 1000,
          `${unit.name}#${w.name}#${w.at}#${a}`,
          `${w.name} on ${unit.name} ${fmtS(w.at)} for ${w.len}s, span opens ${m[2]}`,
          line,
        );
    }
  }
}

const BURST_HEAD = /^\s*Burst #\d+ — (\d+:\d\d)–(\d+:\d\d)/;
const UNSEEN_LINE =
  /(.+?) active ON THE TARGET (\d+\.\d)s of this burst(?: \((already up|(?:pressed )?(<?\d+\.\d)s after))?/;
/** the ledger's target line, with or without its HP readings (scan5 t114) */
const BURST_TARGET = /^\s+Target: (.+?) (?:\d+% → |\| )/;

function unseenEndOpener(ctx: IRoundCtx): void {
  // the ledger's sentence names the aura; its row sits under the burst head,
  // below the burst's `Target:` line — the holder is that target, a player
  // (codex 85-mac-minifix-T261-1c #1 / #4: a target line with no HP
  // readings; a pet of the same name)
  let burst: { from: number; to: number } | undefined;
  let target: any;
  for (const line of ctx.lines) {
    const h = BURST_HEAD.exec(line);
    if (h) {
      burst = {
        from: ctx.start + secOf(h[1]!) * 1000,
        to: ctx.start + (secOf(h[2]!) + 1) * 1000,
      };
      target = undefined;
    }
    const tl = BURST_TARGET.exec(line);
    if (tl && burst) target = ctx.players.find((p: any) => p.name === tl[1]);
    const m = UNSEEN_LINE.exec(line);
    if (!m || !burst || !target) continue;
    const name = m[1]!.replace(/^.*: /, "").trim();
    const s = Number(m[2]);
    const after = m[4] ? Number(m[4].replace("<", "")) * 1000 : undefined;
    const u = target;
    const burstAt = burst.from;
    // the line's own run is one of the intervals the ledger itself reads
    // (`buildAuraIntervals` on the target) that overlaps the burst — the
    // one whose `pressed Ns after` puts the opening in the head's second,
    // or the last one up by the head for `already up` — and only an end the interval builder could
    // not see is checked (`inferredEnd`; codex 85-mac-minifix-T261-1b #1,
    // -1c #2 / #3: a closed run before the burst, a REFRESH before the
    // logged REMOVED)
    const ivs = buildAuraIntervals(u, ctx.legacy)
      .filter(
        (iv) =>
          SAVE_AURA_END_UNSEEN_IDS.has(iv.spellId) &&
          nameOf(iv.spellId, iv.spellName ?? "") === name &&
          ctx.start + iv.fromS * 1000 < burst!.to &&
          ctx.start + iv.toS * 1000 > burst!.from,
      )
      .map((iv) => ({ iv, fromMs: ctx.start + iv.fromS * 1000 }));
    // `pressed Ns after`: the opening it implies (start − N) lies in the
    // head's printed second, give or take the tenth's rounding (codex
    // 85-mac-minifix-T261-1c #2: a run closed before a 0:09.9 opening sat
    // nearer the floored head than the burst's own run)
    const own =
      after !== undefined
        ? ivs
            .filter(
              (x) =>
                x.fromMs - after >= burstAt - 100 &&
                x.fromMs - after < burstAt + 1100,
            )
            .sort(
              (x, y) =>
                Math.abs(x.fromMs - burstAt - after) -
                Math.abs(y.fromMs - burstAt - after),
            )[0]
        : ivs.filter((x) => x.fromMs <= burstAt + 1000).pop();
    if (!own || !own.iv.inferredEnd) continue;
    const id = own.iv.spellId;
    // the application's own row (its index orders the rows of its
    // millisecond)
    const run = rowsOf(u, id).find(
      (a) => ev(a) === APPLIED && Math.abs(tsOf(a) - own.fromMs) < 1,
    );
    const t = run ? (tsOf(run) as number) : own.fromMs;
    ctx.bump("unseenEndOpener");
    // the first debuff it landed on another unit after the application
    // that opens something: the product's own reading and row
    // (`holderOpenerDebuffAfter`, row order inside the application's
    // millisecond — codex 85-mac-minifix-T261-1 #1, -1b #2)
    const first: any = holderOpenerDebuffAfter(
      u,
      t,
      id,
      ctx.units,
      run?.logLine?.lineIndex,
    );
    if (!first) continue;
    const gap = (tsOf(first) - t) / 1000;
    if (s > gap + 0.1)
      ctx.violate(
        "unseenEndOpener",
        name,
        t,
        `${u.name}#${id}#${t}`,
        `${name} on ${u.name}: printed ${s}s, ${nameOf(first.spellId, first.spellName ?? "")} of theirs landed ${gap.toFixed(3)}s in`,
        line,
      );
  }
}

/** DB2 aura 186 (spells miss the holder) → its school mask: the immunity the
 * generated school table does not carry (forward query on SpellEffect ×
 * observedSpellIdsGenerated, 12.1.5.70575) */
const SPELL_MISS_AURAS: ReadonlyMap<string, number> = new Map([
  ["31224", 126], // Cloak of Shadows
  ["186265", 127], // Aspect of the Turtle
  ["408558", 127], // Phase Shift
  ["409293", 127], // Burrow
]);

const NOT_LANDED =
  /^\s*(\d+:\d\d)\s+\[CC NOT LANDED\]\s+(\d+)\([^)]*\) ← (.+?) \(by (\d+)\([^)]*\).*— logged IMMUNE\s*$/;

function immuneCauseUnnamed(ctx: IRoundCtx, line: string): void {
  const m = NOT_LANDED.exec(withoutDemonFormNote(line));
  if (!m) return;
  const target = ctx.unitOfPid(m[2]);
  const caster = ctx.unitOfPid(m[4]);
  if (!target || !caster) return;
  ctx.bump("immuneCauseUnnamed");
  const lo = ctx.start + secOf(m[1]!) * 1000;
  const miss = ((target.missesIn ?? []) as any[]).find(
    (x) =>
      x.missType === "IMMUNE" &&
      x.srcUnitId === caster.id &&
      nameOf(x.spellId, x.spellName ?? "") === m[3] &&
      x.timestamp >= lo &&
      x.timestamp < lo + 1000,
  );
  if (!miss) return;
  const at: number = miss.timestamp;
  const mech = ccMechanicOf(miss.spellId);
  const upIds = new Set<string>();
  for (const a of (target.auraEvents ?? []) as any[]) {
    if (a.destUnitId !== target.id || tsOf(a) > at) continue;
    if (ev(a) === APPLIED || ev(a) === REFRESH) upIds.add(a.spellId);
    else if (ev(a) === REMOVED) upIds.delete(a.spellId);
  }
  for (const id of upIds) {
    if (
      immunityCoversSpell(id, miss.spellId) === true ||
      (mech !== undefined && auraBlocksMechanic(id, mech) === true) ||
      (SPELL_MISS_AURAS.get(id) ?? 0) & (spellSchoolMask(miss.spellId) ?? 0)
    ) {
      ctx.violate(
        "immuneCauseUnnamed",
        nameOf(id),
        at,
        `${target.name}#${miss.spellId}#${at}`,
        `${m[3]} IMMUNE on ${target.name} with ${nameOf(id)} (${id}) up`,
        line,
      );
      return;
    }
  }
}

/** Grimoire of Sacrifice's own Spell Lock: a cooldown of its own beside the
 * pet's 19647 (be070452 r3, 23:07: 132409 at 11.486, the pet's 19647 at
 * 13.616, the next 132409 at 58.219). A [KICK] line's back is its button's. */
const SPELL_LOCK_OWN = "132409";

const KICK_BACK =
  /^\s*(\d+:\d\d)\s+\[KICK\]\s+(?:(\d+)\([^)]*\)|your) .*\(([^;)]+); back (\d+:\d\d)\)/;
const RES_CD = /(?:^|[ ,])(?:(\d+):)?([A-Z][^,()[\]]*?)\((\d+)s\)/g;

function kickBack(ctx: IRoundCtx): void {
  const kickNames = new Set(
    INTERRUPT_SPELL_IDS.map((id) => nameOf(id)).filter(Boolean),
  );
  const rowsNamed = (u: any, name: string): any[] =>
    [...successesOf(u), ...((u.petSpellCastEvents ?? []) as any[])]
      .filter(
        (c) =>
          ev(c) === SUCCESS && nameOf(c.spellId, c.spellName ?? "") === name,
      )
      .sort((x, y) => tsOf(x) - tsOf(y));
  const pressesOf = (u: any, name: string): number[] =>
    rowsNamed(u, name).map(tsOf);
  /** the presses of the button the kick in this second came from */
  const buttonPressesOf = (u: any, name: string, at: number): number[] => {
    const rows = rowsNamed(u, name);
    const own = rows.find((c) => tsOf(c) >= at && tsOf(c) < at + 1000);
    if (!own) return rows.map(tsOf);
    const isOwn = own.spellId === SPELL_LOCK_OWN;
    return rows
      .filter((c) => (c.spellId === SPELL_LOCK_OWN) === isOwn)
      .map(tsOf);
  };
  let t = 0;
  for (const line of ctx.lines) {
    const head = /^\s*(\d+:\d\d)\s/.exec(line);
    if (head) t = secOf(head[1]!);
    const k = KICK_BACK.exec(line);
    if (k) {
      const unit = k[2] ? ctx.unitOfPid(k[2]) : ctx.owner;
      if (unit) {
        const at = ctx.start + secOf(k[1]!) * 1000;
        const back = ctx.start + secOf(k[4]!) * 1000;
        ctx.bump("kickBackVsNextPress");
        const next = buttonPressesOf(unit, k[3]!, at).find(
          (p) => p >= at + 1000,
        );
        if (next !== undefined && next < back - 1000)
          ctx.violate(
            "kickBackVsNextPress",
            `[KICK] ${k[3]}`,
            at,
            `${unit.name}#${k[3]}#${k[1]}#kick`,
            `back ${k[4]}, pressed again ${fmtS((next - ctx.start) / 1000)}`,
            line,
          );
      }
    }
    const cd = parseResRow(line)?.cd;
    if (!cd) continue;
    for (const e of cd.matchAll(RES_CD)) {
      if (!kickNames.has(e[2]!)) continue;
      const unit = e[1] ? ctx.unitOfPid(e[1]) : ctx.owner;
      if (!unit) continue;
      ctx.bump("kickBackVsNextPress");
      const at = ctx.start + t * 1000;
      const back = at + Number(e[3]) * 1000;
      const next = pressesOf(unit, e[2]!).find((p) => p >= at + 1000);
      if (next !== undefined && next < back - 2000)
        ctx.violate(
          "kickBackVsNextPress",
          `[RES] ${e[2]}`,
          at,
          `${unit.name}#${e[2]}#${t}#res`,
          `${e[2]}(${e[3]}s) at ${fmtS(t)}, pressed again ${fmtS((next - ctx.start) / 1000)}`,
          line,
        );
    }
  }
}

export function run(ctx: IRoundCtx): void {
  for (const line of ctx.lines) {
    ccEndCause(ctx, line);
    naturalEndAtDeath(ctx, line);
    channelOutlived(ctx, line);
    immuneCauseUnnamed(ctx, line);
  }
  wallHeldPastHold(ctx);
  unseenEndOpener(ctx);
  kickBack(ctx);
}
