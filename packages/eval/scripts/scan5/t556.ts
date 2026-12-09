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
 *  - `summonPetTypeWord`: every `N(Spec)'s guardian` label. Kind
 *    `ability`: the label names the summon's ability (`…'s guardian's X`)
 *    and every summon of that owner that cast X is a pet-typed `Creature-`
 *    unit. Kind `bare`: the label names no ability and the owner's only
 *    `Creature-` summons are pet-typed (no Guardian-typed one to mean).
 */
import { CombatUnitType } from "@gladlog/parser-compat";

import { type IRoundCtx, nameOf } from "./ctx";

export const CHECKS = ["summonPetTypeWord"] as const;

const LABEL =
  /(\d+)\([A-Za-z]+\)'s guardian(?:'s ([A-Z][A-Za-z' :-]*[A-Za-z]))?/g;

export function run(ctx: IRoundCtx): void {
  const C = "summonPetTypeWord";
  const summonsOf = new Map<string, any[]>();
  for (const u of ctx.units as any[]) {
    if (!u.ownerId || !String(u.id).startsWith("Creature-")) continue;
    const l = summonsOf.get(u.ownerId) ?? [];
    l.push(u);
    summonsOf.set(u.ownerId, l);
  }
  const castNames = new Map<string, Set<string>>();
  const namesOf = (u: any): Set<string> => {
    let s = castNames.get(u.id);
    if (!s) {
      s = new Set(
        ((u.spellCastEvents ?? []) as any[]).map((c) =>
          nameOf(String(c.spellId ?? ""), c.spellName ?? ""),
        ),
      );
      castNames.set(u.id, s);
    }
    return s;
  };
  let sec = 0;
  for (const line of ctx.lines) {
    const tm = /^\s*(\d+):(\d\d)\s/.exec(line);
    if (tm) sec = Number(tm[1]) * 60 + Number(tm[2]);
    for (const m of line.matchAll(LABEL)) {
      const owner = ctx.unitOfPid(m[1]!);
      const summons = owner ? summonsOf.get(owner.id) : undefined;
      if (!summons?.length) continue;
      ctx.bump(C);
      const isPet = (u: any) => u.type === CombatUnitType.Pet;
      let kind: string | null = null;
      if (m[2]) {
        const casters = summons.filter((u) => namesOf(u).has(m[2]!));
        if (casters.length > 0 && casters.every(isPet)) kind = "ability";
      } else if (summons.every(isPet)) kind = "bare";
      if (!kind) continue;
      ctx.violate(
        C,
        kind,
        ctx.start + sec * 1000,
        `${owner.id}#${m[0]}#${sec}`,
        `${m[0]}: ${summons
          .filter(isPet)
          .map((u) => u.name)
          .join(", ")} — pet-typed in the log`,
        line.trim(),
      );
    }
  }
}
