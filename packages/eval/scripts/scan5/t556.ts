/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units, spellCastEvents) */
/**
 * scan5/t556.ts — pipeline T556 (GH #268 H3; bdc3b3a8 D2): a summon the log
 * types as a pet was labelled `guardian`. The Frost Mage's Water Elemental
 * logs as `Creature-…-78116` with flags 0x1111 (COMBATLOG_OBJECT_TYPE_PET)
 * on every row, and the prompt read `broken by 1(FMage)'s guardian's
 * Waterbolt`, `Regrowth (off 1(FMage)'s guardian)`: `summonKindWord` took
 * every `Creature-` GUID that was not a totem for a guardian.
 *
 * Truth from the log: the owner's summons (`ownerId`) and the parser's unit
 * type of each (a unit ever flagged Guardian is a Guardian).
 *
 *  - `summonPetTypeWord`: every `N(Spec)'s guardian` / `'s pet` label that
 *    names what the summon did or had — `…'s guardian's X`, `…'s guardian —
 *    X [`, `X (by …'s guardian)`, `X (off …'s guardian)` (codex
 *    85-tk-L11-T556-1 #2: the dash and `(by …)` forms were read as bare and
 *    skipped, and the `'s X` form ate the prose after X). The summons it can
 *    be are the owner's that did X — cast it, or dealt, healed or applied it
 *    (codex #1: Xuen's Crackling Tiger Lightning is no cast of its) — or,
 *    for `(off …)`, that had X on them (codex #3: the owner's whole roster
 *    stood in for the dispel's target). Kind `guardian`: the label says
 *    guardian and every such summon is pet-typed. Kind `pet`: the label says
 *    pet and none is. A label naming nothing is not read.
 */
import { CombatUnitType } from "@gladlog/parser-compat";

import { type IRoundCtx, nameOf } from "./ctx";

export const CHECKS = ["summonPetTypeWord"] as const;

/** an English ability name: capitalised words, a lowercase joiner between */
const NAME = String.raw`[A-Z][\w'’:-]*(?: (?:(?:of|the|and|to|in|from) )?[A-Z][\w'’:-]*)*`;
const LABEL = String.raw`(\d+)\([A-Za-z]+\)'s (guardian|pet)`;
const FORMS: { re: RegExp; did: boolean }[] = [
  { re: new RegExp(`${LABEL}'s (${NAME})`, "g"), did: true },
  { re: new RegExp(`${LABEL} — (${NAME}) \\[`, "g"), did: true },
  { re: new RegExp(`(${NAME}) \\(by ${LABEL}\\)`, "g"), did: true },
  { re: new RegExp(`(${NAME}) \\(off ${LABEL}\\)`, "g"), did: false },
];

export function run(ctx: IRoundCtx): void {
  const C = "summonPetTypeWord";
  const summonsOf = new Map<string, any[]>();
  for (const u of ctx.units as any[]) {
    if (!u.ownerId || String(u.id).startsWith("Player-")) continue;
    const l = summonsOf.get(u.ownerId) ?? [];
    l.push(u);
    summonsOf.set(u.ownerId, l);
  }
  const memo = new Map<string, Set<string>>();
  const names = (key: string, rows: any[]): Set<string> => {
    let s = memo.get(key);
    if (!s) {
      s = new Set(
        rows.map((c) => nameOf(String(c.spellId ?? ""), c.spellName ?? "")),
      );
      memo.set(key, s);
    }
    return s;
  };
  const didNames = (u: any) =>
    names(`did#${u.id}`, [
      ...(u.spellCastEvents ?? []),
      ...(u.damageOut ?? []),
      ...(u.healOut ?? []),
      ...(u.actionOut ?? []),
    ]);
  const hadNames = (u: any) =>
    names(
      `had#${u.id}`,
      ((u.auraEvents ?? []) as any[]).filter((a) => a.destUnitId === u.id),
    );
  const isPet = (u: any) => u.type === CombatUnitType.Pet;
  let sec = 0;
  for (const line of ctx.lines) {
    const tm = /^\s*(\d+):(\d\d)\s/.exec(line);
    if (tm) sec = Number(tm[1]) * 60 + Number(tm[2]);
    for (const { re, did } of FORMS) {
      for (const m of line.matchAll(re)) {
        // the label's groups come first in the `'s X` / dash forms
        const [pid, word, raw] = m[1]!.match(/^\d+$/)
          ? [m[1]!, m[2]!, m[3]!]
          : [m[2]!, m[3]!, m[1]!];
        const ability = raw.replace(/:$/, "");
        const owner = ctx.unitOfPid(pid);
        const summons = owner ? summonsOf.get(owner.id) : undefined;
        if (!summons?.length) continue;
        const them = summons.filter((u) =>
          (did ? didNames(u) : hadNames(u)).has(ability),
        );
        if (them.length === 0) continue;
        ctx.bump(C);
        const kind =
          word === "guardian" && them.every(isPet)
            ? "guardian"
            : word === "pet" && !them.some(isPet)
              ? "pet"
              : null;
        if (!kind) continue;
        ctx.violate(
          C,
          kind,
          ctx.start + sec * 1000,
          `${owner.id}#${word}#${ability}#${sec}`,
          `${m[0]}: ${them.map((u) => `${u.name} (${isPet(u) ? "pet" : "not pet"}-typed)`).join(", ")}`,
          line.trim(),
        );
      }
    }
  }
}
