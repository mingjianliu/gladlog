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
 *    X [`, `…'s guardian: X` ([MINOR DISPELS]), `X (by …'s guardian)`, `X (off …'s guardian)` (codex
 *    85-tk-L11-T556-1 #2: the dash and `(by …)` forms were read as bare and
 *    skipped, and the `'s X` form ate the prose after X). The summons it can
 *    be are the owner's that did X — cast it, or dealt, healed or applied it
 *    (codex #1: Xuen's Crackling Tiger Lightning is no cast of its) — or,
 *    for `(off …)`, that had X on them (codex #3: the owner's whole roster
 *    stood in for the dispel's target). Kind `guardian`: the label says
 *    guardian and every such summon is pet-typed. Kind `pet`: the label says
 *    pet and none is. A label naming nothing is not read. A dispel's labels
 *    are read at their folded entry's own time and against the summons that
 *    lost the aura in that second, counted by word (codex 85-tk-L11-T556-1b
 *    #1, #4); a Grounding Totem's `X (…'s guardian)` and `(by …; cast …)`
 *    are `did` forms (#2).
 */
import { CombatUnitType } from "@gladlog/parser-compat";

import { type IRoundCtx, nameOf, tsOf } from "./ctx";

export const CHECKS = ["summonPetTypeWord"] as const;

/** an English ability name: capitalised words, lowercase joiners between
 * (`Master of the Glaive`, `Grip of the Dead` — codex 85-tk-L11-T556-1b
 * #3), a capitalised parenthesised qualifier (`Rejuvenation
 * (Germination)`) */
const NAME = String.raw`[A-Z][\w'’:-]*(?: (?:(?:of|the|and|to|in|from|a) )*[A-Z][\w'’:-]*)*(?: \([A-Z][\w'’ ]*\))?`;
const LABEL = String.raw`(\d+)\([A-Za-z]+\)'s (guardian|pet)`;
const FORMS: { re: RegExp; did: boolean }[] = [
  { re: new RegExp(`${LABEL}'s (${NAME})`, "g"), did: true },
  { re: new RegExp(`${LABEL} — (${NAME}) \\[`, "g"), did: true },
  // the [MINOR DISPELS] form `…'s guardian: Spellsteal (passive)` / `…'s
  // pet: Devour Magic ×1 (…)` (B293 review: 605 715 | 1215 1,086 lines
  // were skipped; 49643222 r3 0:30, an Arcane Phoenix's Spellsteal)
  { re: new RegExp(`${LABEL}: (${NAME})`, "g"), did: true },
  // `X (by …)`, `X (by …; cast 0:35)`, and a Grounding Totem's
  // `[ABSORBED: X (…'s guardian), …]` (codex -1b #2)
  { re: new RegExp(`(${NAME}) \\((?:by )?${LABEL}[);]`, "g"), did: true },
  { re: new RegExp(`(${NAME}) \\(off ${LABEL}\\)`, "g"), did: false },
];
/** a folded dispel entry's own time, `(0:43 …` / `; 1:04 …` (codex -1b #4) */
const ENTRY_TIME = /(?:\(|; )(\d+):(\d\d) /g;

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
  /** the owner's summons a dispel took `ability` off from second `sec`,
   * one entry per row: its SPELL_DISPEL / SPELL_STOLEN rows by destination
   * (codex 85-tk-L11-T556-1c: 1215 5bb146e8 r1, two summons lost Master of
   * the Glaive and one was dispelled; 605 14646bb2 r6, two copies of
   * Virulent Plague off one pet), else its REMOVED rows. Two seconds: one
   * folded cast's removals cross a second boundary (605 f9e9e83f r3, Renew
   * off two summons at 0:56.978 and 0:57.024, printed at 0:56). Codex
   * 85-tk-L11-T556-1b #1: 1215 6b854f2a r6, Arcane Torrent took Chi Cocoon
   * off a Guardian-typed and a Pet-typed elemental in one ms. */
  const lostIn = (summons: any[], ability: string, sec: number) => {
    const from = ctx.start + sec * 1000;
    const inWin = (r: any) => tsOf(r) >= from && tsOf(r) < from + 2000;
    const per = (rows: (u: any) => any[]) =>
      summons.flatMap((u) =>
        rows(u)
          .filter(inWin)
          .map(() => u),
      );
    const dispelled = per((u) =>
      ((u.actionIn ?? []) as any[]).filter(
        (a) =>
          (a.logLine?.event === "SPELL_DISPEL" ||
            a.logLine?.event === "SPELL_STOLEN") &&
          a.destUnitId === u.id &&
          nameOf(String(a.extraSpellId ?? ""), a.extraSpellName ?? "") ===
            ability,
      ),
    );
    if (dispelled.length > 0) return dispelled;
    return per((u) =>
      ((u.auraEvents ?? []) as any[]).filter(
        (a) =>
          a.destUnitId === u.id &&
          a.logLine?.event === "SPELL_AURA_REMOVED" &&
          nameOf(String(a.spellId ?? ""), a.spellName ?? "") === ability,
      ),
    );
  };
  let sec = 0;
  for (const line of ctx.lines) {
    const tm = /^\s*(\d+):(\d\d)\s/.exec(line);
    if (tm) sec = Number(tm[1]) * 60 + Number(tm[2]);
    const entries = [...line.matchAll(ENTRY_TIME)].map((e) => ({
      at: e.index!,
      sec: Number(e[1]) * 60 + Number(e[2]),
    }));
    const secAt = (index: number) =>
      entries.filter((e) => e.at < index).at(-1)?.sec ?? sec;
    // the `(off …)` labels of one owner, ability and second, counted by word
    const offs = new Map<
      string,
      {
        owner: any;
        ability: string;
        sec: number;
        n: Record<string, number>;
        text: string;
      }
    >();
    for (const { re, did } of FORMS) {
      for (const m of line.matchAll(re)) {
        // the label's groups come first in the `'s X` / dash forms
        const after = /^\d+$/.test(m[1]!);
        const [pid, word, raw] = after
          ? [m[1]!, m[2]!, m[3]!]
          : [m[2]!, m[3]!, m[1]!];
        const owner = ctx.unitOfPid(pid);
        const summons = owner ? summonsOf.get(owner.id) : undefined;
        if (!summons?.length) continue;
        // the name match can take in a word of the line beside it
        // (`[ABSORBED: Fire Blast …`): the longest run of its words, on the
        // label's side, that a summon did (or had)
        const words = raw.replace(/:$/, "").split(" ");
        const cuts = words.map((_, k) =>
          (after ? words.slice(0, words.length - k) : words.slice(k))
            .join(" ")
            .replace(/:$/, ""),
        );
        const ability =
          cuts.find((c) =>
            summons.some((u) => (did ? didNames(u) : hadNames(u)).has(c)),
          ) ?? cuts[0]!;
        const at = secAt(m.index!);
        if (!did) {
          const key = `${owner.id}#${ability}#${at}`;
          const g = offs.get(key) ?? {
            owner,
            ability,
            sec: at,
            n: { guardian: 0, pet: 0 },
            text: m[0],
          };
          g.n[word] = (g.n[word] ?? 0) + 1;
          offs.set(key, g);
          continue;
        }
        const them = summons.filter((u) => didNames(u).has(ability));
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
          ctx.start + at * 1000,
          `${owner.id}#${word}#${ability}#${at}`,
          `${m[0]}: ${them.map((u) => `${u.name} (${isPet(u) ? "pet" : "not pet"}-typed)`).join(", ")}`,
          line.trim(),
        );
      }
    }
    // a dispel's labels against the summons it took the aura off: more
    // `guardian` labels than non-pet summons that lost it (or more `pet`
    // than pet ones) is a wrong word; with no removal row in that second,
    // the summons that ever had it, all of one type
    for (const g of offs.values()) {
      const summons = summonsOf.get(g.owner.id)!;
      const lost = lostIn(summons, g.ability, g.sec);
      const them = lost.length
        ? lost
        : summons.filter((u) => hadNames(u).has(g.ability));
      if (them.length === 0) continue;
      ctx.bump(C);
      const pets = them.filter(isPet).length;
      const others = them.length - pets;
      const kind =
        g.n.guardian! > 0 &&
        (lost.length ? g.n.guardian! > others : others === 0)
          ? "guardian"
          : g.n.pet! > 0 && (lost.length ? g.n.pet! > pets : pets === 0)
            ? "pet"
            : null;
      if (!kind) continue;
      ctx.violate(
        C,
        kind,
        ctx.start + g.sec * 1000,
        `${g.owner.id}#${kind}#${g.ability}#${g.sec}`,
        `${g.text} ×${g.n.guardian! + g.n.pet!}: ${them.map((u) => `${u.name} (${isPet(u) ? "pet" : "not pet"}-typed)`).join(", ")}`,
        line.trim(),
      );
    }
  }
}
