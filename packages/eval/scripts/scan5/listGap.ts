/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units, spellCastEvents) */
/**
 * scan5/listGap.ts — class 3 of the round-7 audit (fact7 F21, D7 D8 D16 D45
 * D51 D55 D69 D75 D78): a real cooldown press with no line in the prompt. The
 * forward half of the Curated-List Completeness Rule for the hand rosters a
 * press has to pass to be printed (`classMetadata`, `OFFENSIVE_CD_SPELL_IDS`,
 * `SPELL_EFFECT_OVERRIDES`): the ids come from the log, not from the audit.
 *
 * Log truth, rows only: every player's SPELL_CAST_SUCCESS inside the round
 * whose official cooldown (DB2, `effectiveCooldownSeconds`, ≥ 30 s) makes it a
 * major button — an id with no cooldown row of its own read as the button it
 * aliases (`canonicalSpellId`: Heroic Leap 52174 → 6544, pipeline T375).
 * Rendered truth, the context text only:
 *  - `pressLine`: a timeline line of a press tag within 1 s of the press that
 *    names the spell with this caster behind it (a damage / CC tag naming it —
 *    `[CC BROKEN] … ← Odyn's Fury` — is no press line, and another player's
 *    line of the same spell is no line of this press);
 *  - `kit`: the caster's `<cooldowns>` row names it.
 *
 * Kinds: `<filled|control|healerRacial|listed|offList|offListUnder45>/<side>/<noLine|kitOnly>`.
 * `healerRacial` (out of the total) is a healer's offensive racial window
 * (`isHealerHeldOffensive`): no line by ruling R55.
 * `disarm` (out of the total) is an enemy's disarm press
 * (`isDisarmPress`), on the footing of `control` (T205): its line is the
 * `[DISARM]` landing (A54), which scan5 t252 `enemyDisarmLine` /
 * `friendlyNoLine` checks for every landed disarm on our team; a disarm press that landed on no one of ours prints
 * nothing, by the same rule as an enemy control. Owner and ally disarm
 * presses stay in the total. `refused` (out of the total) also takes an enemy external the
 * `[ENEMY DEF]` builder drops as never reaching its ally
 * (`externalPressMissed`, no event of the press; GH #249).
 * `control` (out of the total) is an enemy's control press
 * (`isControlCast`): its lines are the landing's, not a press tag's, and a
 * control that touched nobody has none. `offListUnder45` is out of the
 * total too.
 * `offList` is what the class is about: on none of the roster keys, with an
 * official cooldown of `PRESS_LINE_MIN_CD_SECONDS` or more — the `[PRESS]`
 * line's (GH #176, user ruling 2026-11-02), and so is a picked button under
 * it (`PRESS_LINE_WHITELIST_IDS`, GH #183), so it must reach 0;
 * `offListUnder45` is every other button under it, left out by the user's
 * picks. `filled` labels the ids the
 * class fix answers for, which must reach 0. `form/<side>/noLine` is an
 * APPLIED row of a form whose press the log writes only as the form (Void
 * Metamorphosis 1217607, D69; a press since T291) that no `[CD]` /
 * `[ENEMY CD]` line names. `report()` prints the ranked gap list, one row per
 * id. A press some other family carries (a press tag of its own) is no gap:
 * `PRESS_LINE_TAG` lists them; a PvP trinket's line names no spell, its tag
 * does. A press that spent no cooldown (`unreleasedHoldMs`) is no press.
 * A Stasis replay of a stored spell (`isStasisReplayCast`) is no press.
 * The rosters, the tags and the caster reading are the renderer's own
 * (`utils/offListPress.ts`: `isRosterPressId`, `lineStatesPress`).
 */
import { isHealerHeldOffensive } from "@gladlog/analysis/src/data/healerHeldOffensive";
import { OFFENSIVE_RACIAL_WINDOW_IDS } from "@gladlog/analysis/src/data/racialAbilities";
import { effectiveCooldownSeconds } from "@gladlog/analysis/src/data/spellEffectData";
import { offensiveReadBounds } from "@gladlog/analysis/src/utils/auraSurelyUp";
import {
  isControlCast,
  isDisarmPress,
} from "@gladlog/analysis/src/utils/castMissRows";
import { isFormReshiftCast } from "@gladlog/analysis/src/utils/castPress";
import { isStasisReplayCast } from "@gladlog/analysis/src/utils/combatStates";
import {
  canonicalSpellId,
  MIN_CD_SECONDS,
  unreleasedHoldMs,
} from "@gladlog/analysis/src/utils/cooldowns";
import { pressEffectRefusedAtCast } from "@gladlog/analysis/src/utils/enemyCDs";
import {
  enemyDefensiveEvents,
  externalPressMissed,
  isExternalSaveId,
} from "@gladlog/analysis/src/utils/enemyDefensives";
import {
  auraOffensiveOccurrences,
  NO_PRESS_SUFFIX,
  OFFENSIVE_FORM_FACT_AURAS,
} from "@gladlog/analysis/src/utils/offensiveAuraOccurrences";
import {
  FILLED_HEAL_IDS,
  isOffListPressId,
  isRosterPressId,
  lineStatesPress,
  pressLineCaster,
  pressLineNearPress,
  TRINKET_LINE_IDS,
} from "@gladlog/analysis/src/utils/offListPress";
import { roundEndMs } from "@gladlog/analysis/src/utils/roundEnd";
import { OFFENSIVE_PRESS_FACT_IDS } from "@gladlog/analysis/src/utils/spellDanger";

import { ev, type IRoundCtx, nameOf, tsOf } from "./ctx";

export const CHECKS = ["listGapPress"] as const;

const SIDES = ["owner", "ally", "enemy"] as const;
const SHOWN = ["noLine", "kitOnly"] as const;
/** T205 — the kinds that are no gap by the product's own rules, counted but
 * out of the total: a button under the `[PRESS]` line's cooldown floor the
 * user's picks leave out (`offListUnder45`), and an ENEMY's control press,
 * whose lines are its landing's (`[CC ON TEAM]`, `[CC AVOIDED?]` — up to
 * seconds after a totem, a trap or a ground effect is put down, and none
 * when it touched nobody). The owner's and an ally's control press prints a
 * press line of its own (`[YOU] [CC]` / `[TEAM] [CC]`, landed or not) and
 * stays in the total (codex 85-tk-EVAL-T205-1 #1). */
export const OUT_OF_TOTAL: ReadonlySet<string> = new Set([
  ...SIDES.flatMap((side) =>
    SHOWN.map((shown) => `listGapPress|offListUnder45/${side}/${shown}`),
  ),
  ...SHOWN.map((shown) => `listGapPress|control/enemy/${shown}`),
  // GH #249: an enemy's disarm press (`isDisarmPress`, the press lines'
  // own test) prints at its landing on our team — the `[DISARM]` line
  // (ruling A54), which scan5 t252 `enemyDisarmLine` / `friendlyNoLine`
  // checks for every landed disarm on our team — and one that landed on no one of ours prints nothing, as for
  // an enemy control (T205): Sticky Tar Bomb lands ~2 s after its press,
  // and a Faerie Swarm into a pet or reflected back disarmed no one of ours
  // (605 | 1215: 2 | 4 facts). Owner and ally disarm presses stay counted.
  ...SHOWN.map((shown) => `listGapPress|disarm/enemy/${shown}`),
  // T243: a healer's offensive racial is no cooldown line by ruling (A16 /
  // R55, `isHealerHeldOffensive`); the kit row keeps it, and one the kit
  // row lacks too stays a gap (codex 85-tk-L5-T243-1 #1)
  ...SIDES.map((side) => `listGapPress|healerRacial/${side}/kitOnly`),
  // T315: an enemy's press the game refused (`pressEffectRefusedAtCast`, the
  // product's one refusal reading, T29) ran nothing — the aura-anchored
  // `[ENEMY DEF]` family never prints one, the class `immunityPressTag|no
  // press line` already keeps out (B-report rank 14: 25 rows / 9 facts of
  // the 605 — Pain Suppression into a Freezing Trap, Touch of Karma MISS)
  ...SHOWN.map((shown) => `listGapPress|refused/enemy/${shown}`),
]);

const LINE_AT = /^\s*(\d+):(\d\d)\s+(.*)$/;
const TRINKET_TAG = /\[(ENEMY )?TRINKET\]/;

interface IGapRow {
  name: string;
  cd: number;
  casts: number;
  rounds: Set<string>;
  specs: Map<string, number>;
  kinds: Map<string, number>;
}
let gaps = new Map<string, IGapRow>();

/** a unit's kit row: the text of the `<cooldowns>` after its `<unit>` tag */
function kitOf(lines: string[], name: string): string {
  const i = lines.findIndex((l) => l.includes(`name="${name}"`));
  if (i < 0) return "";
  for (let j = i; j < Math.min(i + 6, lines.length); j++)
    if (lines[j]!.includes("<cooldowns>")) return lines[j]!;
  return "";
}

/**
 * GH #249: the `[ENEMY DEF]` builder (`enemyDefensiveEvents`) drops an
 * external press its own miss row says never reached the ally
 * (`externalPressMissed`, fact3 D24) — Blessing of Sacrifice / Ironbark /
 * Anti-Magic Shell 410358 into an IMMUNE ally. The refusal reading above
 * keeps such a press when anything of its name lands later or a summon
 * follows (605 cbe5eb15 r4 1:44: a Grove Guardians summon 0.2 s after an
 * Ironbark IMMUNE), so the gate asks the builder's own two answers: no
 * event of this press, and its miss row on the ally it was cast at.
 */
function externalNeverReached(
  ctx: IRoundCtx,
  unit: any,
  cast: any,
  at: number,
): boolean {
  // the builder's own scope: an external save id cast at a teammate
  // (`isExternalSaveId`; the recipient among the caster's own team)
  if (!isExternalSaveId(String(cast.spellId))) return false;
  const team = ctx.players.filter((u) => u.info?.teamId === unit.info?.teamId);
  const dest = cast.destUnitId;
  if (dest === unit.id || !team.some((u) => u.id === dest)) return false;
  if (!externalPressMissed(unit, cast, dest)) return false;
  const atS = (at - ctx.legacy.startTime) / 1000;
  return !enemyDefensiveEvents(
    unit,
    team as never,
    ctx.legacy as never,
    roundEndMs(ctx.legacy),
  ).some(
    (e) =>
      e.kind === "external" &&
      e.spellId === String(cast.spellId) &&
      e.atSeconds === atS,
  );
}

export function run(ctx: IRoundCtx): void {
  const ownerPid = ctx.pidOf(ctx.owner.name);
  const formEndAt = roundEndMs(ctx.legacy);
  // the round's bounds, as the enemy timeline reads the occurrences
  // the product's own bounds, with the round's players and bracket
  // (`offensiveReadBounds`, setup.ts `roundBounds`): T308's run-on reads only
  // on bounds that carry the units (sol 80-WSL-BW57-7, the class of #1 / #3)
  const bounds = offensiveReadBounds(
    ctx.legacy.startTime,
    ctx.legacy.endTime,
    ctx.players,
    (ctx.legacy as any)?.startInfo?.bracket,
  );
  const friendly = new Set(
    ctx.players
      .filter((u) => u.info?.teamId === ctx.owner.info?.teamId)
      .map((u) => u.id),
  );
  const timed = ctx.lines
    .map((l) => {
      const m = LINE_AT.exec(l);
      return m ? { t: +m[1]! * 60 + +m[2]!, text: m[3]! } : undefined;
    })
    .filter((x): x is { t: number; text: string } => x !== undefined);
  for (const unit of ctx.players) {
    const kit = kitOf(ctx.lines, unit.name);
    const pid = ctx.pidOf(unit.name);
    const side =
      unit.id === ctx.owner.id
        ? "owner"
        : friendly.has(unit.id)
          ? "ally"
          : "enemy";
    // the form's entries as the renderer reads them (`auraOffensiveOccurrences`
    // — one per form, a Shadowmeld restating it mid-form is no entry: codex
    // 85-tk-L6-T291-1 #2, 11333a32 r5 0:48.393)
    for (const o of auraOffensiveOccurrences(unit, bounds).occurrences) {
      if (!OFFENSIVE_FORM_FACT_AURAS.has(o.spellId)) continue;
      const at = o.startMs;
      // the timeline's own round end (`roundEndMs`, setup.ts), not the 3v3
      // deciding death: it renders a form entered after that death (codex
      // 85-tk-L6-T291-2: 97529075 r1 2:17.738, 78408483 r1 4:24.452)
      if (at < ctx.start || at > formEndAt) continue;
      ctx.bump("listGapPress");
      const name = OFFENSIVE_FORM_FACT_AURAS.get(o.spellId)!;
      const sec = Math.floor((at - ctx.start) / 1000);
      if (
        timed.some(
          (l) =>
            Math.abs(l.t - sec) <= 1 &&
            l.text.includes(name) &&
            // a press line: the old `(no press)` wording states none (codex
            // -1 #3)
            !l.text.includes(`${name}${NO_PRESS_SUFFIX}`) &&
            /\[CD\]|\[ENEMY CD\]/.test(l.text) &&
            pressLineCaster(l.text, name, ownerPid) === pid,
        )
      )
        continue;
      ctx.violate(
        "listGapPress",
        `form/${side}/noLine`,
        at,
        `${unit.name}#${o.spellId}#${at}`,
        `${unit.name} (${unit.spec}) ${name} ${o.spellId} entered at +${at - ctx.start}ms`,
      );
    }
    for (const c of (unit.spellCastEvents ?? []) as any[]) {
      if (ev(c) !== "SPELL_CAST_SUCCESS" || !c.spellId) continue;
      const at = c.logLine?.timestamp ?? tsOf(c);
      if (at < ctx.start || at > ctx.roundEndAt) continue;
      const id = String(c.spellId);
      // a logged id with no cooldown row of its own is its button's press
      // (`canonicalSpellId`, the predicate's own alias reading — GH #225 B6,
      // pipeline T375: Heroic Leap's 52174 is the 6544 button's press, and
      // the gate never asked it)
      const cd =
        effectiveCooldownSeconds(id) ??
        effectiveCooldownSeconds(canonicalSpellId(id)) ??
        0;
      if (cd < MIN_CD_SECONDS) continue;
      // a press that spent nothing — a hold never released, a release that
      // hit nothing, a cleanse that removed nothing — owns no line (the
      // renderer's own exclusion, `unreleasedHoldMs`; GH #179 batch 3b)
      if (unreleasedHoldMs(unit, id, [at]).length) continue;
      // …and a shift back into a form whose cooldown is already running is
      // no press of it (`isFormReshiftCast`, the ledger's own exclusion —
      // T205: 82 Incarnation: Tree of Life facts of the 605 were re-shifts
      // inside the Incarnation the line before them had printed)
      if (isFormReshiftCast(unit, c)) continue;
      // …and Stasis replaying a stored spell is its copy, not a press (the
      // renderer's own exclusion, `isStasisReplayCast`, GH #176 — pipeline
      // T317: 2e512b3e r1, a Cauterizing Flame stored at 2:24 and replayed
      // by the release at 2:53 read as a press with no line)
      if (isStasisReplayCast(unit, id, at, c.logLine?.lineIndex)) continue;
      ctx.bump("listGapPress");
      const name = nameOf(id, c.spellName ?? "");
      const sec = Math.floor((at - ctx.start) / 1000);
      const pressLine = timed.some(
        (l) =>
          pressLineNearPress(l.text, l.t, sec) &&
          (lineStatesPress(l.text, name, pid, ownerPid) ||
            (TRINKET_LINE_IDS.has(id) &&
              TRINKET_TAG.test(l.text) &&
              pressLineCaster(l.text, undefined, ownerPid) === pid)),
      );
      if (pressLine) continue;
      const inKit = kit.includes(name);
      // a refusal excuses only the enemy side's lines, whose families are
      // aura-anchored; our own press lines print a refused press, tagged
      // `[IMMUNE]` (codex 85-claude-b-T315-1 #1: an owner's Hammer of
      // Justice line deleted read `refused`)
      const off =
        side === "enemy" &&
        (pressEffectRefusedAtCast(unit, id, at, Infinity, ctx.legacy) ||
          externalNeverReached(ctx, unit, c, at))
          ? "refused"
          : OFFENSIVE_PRESS_FACT_IDS.has(id) || FILLED_HEAL_IDS.has(id)
            ? "filled"
            : side === "enemy" && isControlCast(id)
              ? "control"
              : side === "enemy" && isDisarmPress(id)
                ? "disarm"
                : inKit &&
                    OFFENSIVE_RACIAL_WINDOW_IDS.has(id) &&
                    isHealerHeldOffensive(id, unit.spec)
                  ? "healerRacial"
                  : isRosterPressId(id)
                    ? "listed"
                    : isOffListPressId(id)
                      ? "offList"
                      : "offListUnder45";
      const kind = `${off}/${side}/${inKit ? "kitOnly" : "noLine"}`;
      ctx.violate(
        "listGapPress",
        kind,
        at,
        `${unit.name}#${id}#${at}`,
        `${unit.name} (${unit.spec}) ${name} ${id} [${cd}s] at +${at - ctx.start}ms`,
      );
      const row = gaps.get(id) ?? {
        name,
        cd,
        casts: 0,
        rounds: new Set<string>(),
        specs: new Map<string, number>(),
        kinds: new Map<string, number>(),
      };
      row.casts++;
      row.rounds.add(ctx.roundKey);
      row.specs.set(unit.spec, (row.specs.get(unit.spec) ?? 0) + 1);
      row.kinds.set(kind, (row.kinds.get(kind) ?? 0) + 1);
      gaps.set(id, row);
    }
  }
}

export function report(): string[] {
  const rows = [...gaps].sort(
    (a, b) => b[1].rounds.size - a[1].rounds.size || b[1].casts - a[1].casts,
  );
  return [
    `listGapPress ranked ids (${rows.length}): rounds casts id name [cd] specs kinds`,
    ...rows.map(
      ([id, r]) =>
        `  ${r.rounds.size} ${r.casts} ${id} ${r.name} [${r.cd}s] ${[...r.specs].map(([s, n]) => `${s}×${n}`).join(",")} ${[...r.kinds].map(([k, n]) => `${k}×${n}`).join(" ")}`,
    ),
  ];
}

export const state = () => ({ gaps });
export const load = (s: ReturnType<typeof state>): void => {
  ({ gaps } = s);
};
/** one row per id: the numbers that add, and the name and cooldown as read */
export const merge = {
  gaps: (a: Map<string, IGapRow>, b: Map<string, IGapRow>) => {
    for (const [id, r] of b) {
      const x = a.get(id);
      if (!x) {
        a.set(id, r);
        continue;
      }
      x.casts += r.casts;
      for (const k of r.rounds) x.rounds.add(k);
      for (const [k, n] of r.specs) x.specs.set(k, (x.specs.get(k) ?? 0) + n);
      for (const [k, n] of r.kinds) x.kinds.set(k, (x.kinds.get(k) ?? 0) + n);
    }
    return a;
  },
};
