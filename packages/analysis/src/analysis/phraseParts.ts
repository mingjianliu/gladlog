/**
 * Structured forms of the free-text phrases the candidate builders put in
 * `facts` (GH #229 step 3, pipeline T383; inventory T355 sections A + B).
 *
 * A phrase such as `rose 1k -> 261k` or `on cooldown (25.4s)` is English the
 * prompt reads, and the desktop splices the same string into a zh card
 * sentence. The builder now produces the phrase's parts first and renders the
 * English from them with `renderPhraseEn` — one function, so `facts` (and the
 * prompt) keep their bytes — and carries the parts beside the facts
 * (`CandidateEvent.factParts`) for the desktop to word in the UI language.
 * The prompt builder never reads the parts.
 *
 * No imports: the desktop renderer deep-imports this module (eslint GH #117
 * allowlist), so it stays pure.
 */
/** The words an occurrence no press backs closes on (`offensiveAuraOccurrences`
 * appends it to the spell name; re-exported there). */
export const NO_PRESS_SUFFIX = " (no press)";

/** One enemy cooldown pressed with a burst's opener (`burstExtrasLabel`). */
export interface ExtrasItem {
  /** the spell's English name, without `NO_PRESS_SUFFIX` */
  spell: string;
  /** the spell was seen only as its aura (` (no press)` in English) */
  noPress?: boolean;
  /** another enemy than the opener's caster pressed it */
  by?: { name: string; spec: string };
  /** whole seconds after the opener; absent when pressed with it */
  laterS?: number;
}

/** A teammate who could have kicked, at a distance (`kickPriorityTeamEvents`). */
export interface TeammateItem {
  /** the player — the pet's owner for a pet's kick */
  name: string;
  /** the pet whose kick it is (`<name>'s <pet>`) */
  pet?: string;
  /** whole yards, or "?" */
  yd: string;
}

/** Why the owner could not kick (`kickPriorityTeamEvents`' `ownerWhy`). */
export type OwnerWhyReason =
  "noInterrupt" | "onCooldown" | "locked" | "outOfRange" | "rooted" | "unknown";

export type SaveReach =
  | { kind: "area" | "copy" | "redirect" }
  | {
      kind: "samples";
      total: number;
      outOfReach: number;
      blocked: number;
      missing: number;
    };

export type PhrasePart =
  | {
      kind: "saveReach";
      params: { items: { spell?: string; reading: SaveReach }[] };
    }
  | { kind: "extras"; params: { items: ExtrasItem[] } }
  | { kind: "sharedCd"; params: { spells: string[] } }
  | {
      kind: "trend";
      params: {
        dir: "rose" | "fell" | "flat";
        beforeK: string;
        afterK: string;
      };
    }
  | {
      kind: "backlash";
      params:
        { effect: "silence" | "horror"; s: number } | { effect: "unknown" };
    }
  | {
      kind: "ownerWhy";
      params: {
        reason: OwnerWhyReason;
        /** cooldown left, as `fmt` prints it */
        s?: string;
        /** whole yards, or "?" */
        yd?: string;
        /** a pet's kick: whose pet, and which */
        pet?: { owner: string; pet: string };
      };
    }
  | { kind: "teammates"; params: { items: TeammateItem[] } }
  | {
      kind: "refTop";
      params: { items: Array<{ response: string; pct: number }> };
    }
  | { kind: "leadCd"; params: { spell: string; noPress: boolean } }
  | { kind: "names"; params: { items: string[] } }
  /** a pet that kicks, named through its owner (kick-priority-missed
   * `kicker`) */
  | { kind: "pet"; params: { owner: string; pet: string } };

/** The facts a candidate carries in structured form, by fact key. */
export type FactParts = Partial<Record<string, PhrasePart>>;

/** What closes a cd-waste `spell` fact naming the buttons of ONE cooldown
 * (X1) — `A / B (one shared cooldown)`; read back by `cdWasteSpellNames`. */
export const CD_WASTE_SHARED_COOLDOWN_NOTE = "(one shared cooldown)";

/** The separator of the English lists below: `, ` is the facts block's own
 * separator the gate splits on, so a list inside one fact uses `; `. */
const EN_LIST_SEP = "; ";

const spellEn = (spell: string, noPress?: boolean) =>
  noPress ? `${spell}${NO_PRESS_SUFFIX}` : spell;

/** A spell name as a builder has it, split into the name and whether it
 * carries `NO_PRESS_SUFFIX`. */
export function splitNoPress(name: string): {
  spell: string;
  noPress: boolean;
} {
  return name.endsWith(NO_PRESS_SUFFIX)
    ? { spell: name.slice(0, -NO_PRESS_SUFFIX.length), noPress: true }
    : { spell: name, noPress: false };
}

const petEn = (p: { owner: string; pet: string }) => `${p.owner}'s ${p.pet}`;

/** The English a part stands for: exactly the `facts` string the builder
 * used to write (pinned per family by phraseParts.test.ts). */
export function renderPhraseEn(part: PhrasePart): string {
  switch (part.kind) {
    case "extras":
      return part.params.items
        .map((c) => {
          const by = c.by ? ` by ${c.by.name} (${c.by.spec})` : "";
          const name = spellEn(c.spell, c.noPress);
          return c.laterS !== undefined
            ? `${name}${by} ${c.laterS}s later`
            : `${name}${by}`;
        })
        .join(EN_LIST_SEP);
    case "sharedCd":
      return `${part.params.spells.join(" / ")} ${CD_WASTE_SHARED_COOLDOWN_NOTE}`;
    case "trend": {
      const { dir, beforeK, afterK } = part.params;
      return dir === "flat"
        ? `flat at ${afterK}k`
        : `${dir} ${beforeK}k -> ${afterK}k`;
    }
    case "backlash":
      return part.params.effect === "unknown"
        ? "unknown"
        : `${part.params.effect} ${part.params.s}s`;
    case "ownerWhy": {
      const { reason, s, yd, pet } = part.params;
      const petTail = pet ? `, ${petEn(pet)}` : "";
      switch (reason) {
        case "noInterrupt":
          return "no interrupt";
        case "onCooldown":
          return `on cooldown (${s}s)`;
        case "locked":
          return pet ? `locked (${petEn(pet)})` : "locked";
        case "rooted":
          return `rooted through the cast (${yd} yd${petTail})`;
        case "outOfRange":
          return `out of range (${yd} yd${petTail})`;
        case "unknown":
          return "unknown";
      }
      return "unknown";
    }
    case "teammates":
      return part.params.items
        .map(
          (f) =>
            `${f.pet ? petEn({ owner: f.name, pet: f.pet }) : f.name} ${f.yd} yd`,
        )
        .join(EN_LIST_SEP);
    case "refTop":
      return part.params.items
        .map((r) => `${r.response} ${r.pct}%`)
        .join(EN_LIST_SEP);
    case "leadCd":
      return spellEn(part.params.spell, part.params.noPress);
    case "saveReach":
      return part.params.items
        .map(({ spell, reading }) => {
          const prefix = spell ? `${spell} — ` : "";
          switch (reading.kind) {
            case "copy":
              return (
                prefix +
                "Talent-shared copy; the logged cast target does not establish the recipient"
              );
            case "redirect":
              return (
                prefix +
                "Redirect effect; actual protection depends on where the effect lands"
              );
            case "area":
              return (
                prefix +
                "Area effect; coverage depends on effect location and the ally's position"
              );
            case "samples": {
              const { outOfReach, total, blocked, missing } = reading;
              const notes = [];
              if (outOfReach)
                notes.push(
                  `${outOfReach}/${total} sampled points out of reach`,
                );
              if (blocked)
                notes.push(
                  `${blocked}/${total} sampled points blocked by line of sight`,
                );
              if (missing)
                notes.push(
                  `${missing}/${total} sampled points without position data`,
                );
              return prefix + notes.join("; ");
            }
          }
        })
        .join("; ");
    case "names":
      return part.params.items.join(EN_LIST_SEP);
    case "pet":
      return petEn(part.params);
  }
}
