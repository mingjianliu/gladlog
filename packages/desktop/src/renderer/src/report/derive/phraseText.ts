/**
 * A candidate's structured phrase (`CandidateEvent.factParts`, analysis
 * `phraseParts.ts`) worded in the UI language — GH #229 step 3, T383. The
 * analysis layer writes the English of the same part into `facts` for the
 * prompt (`renderPhraseEn`); here every word goes through a dictionary key
 * (`report.phrase.*`), and in English the result is that same string
 * (pinned by test/phraseText.test.ts). Spell and unit names stay as the row
 * has them, like every other name on the cards; a spec is said in the UI
 * language.
 */
import {
  type PhrasePart,
  splitNoPress,
} from "@gladlog/analysis/src/analysis/phraseParts";

import {
  type Language,
  type MessageKey,
  translate,
} from "../../../../shared/i18n";
import { SPEC_NAMES_ZH } from "../data/specNames";

/** The response keys of the corpus references (`refTop`) the dictionary
 * words; another key prints as it is. */
const RESPONSE_KEYS = new Set([
  "selfHeal",
  "carriedHeal",
  "attackerMoved",
  "wall",
  "protective",
  "external",
  "control",
  "peel",
  "kite",
  "proc",
  "cheatDeath",
  "healCd",
]);

/** A spell name as analysis wrote it, an aura-only occurrence's
 * ` (no press)` worded through report.phrase.noPress (zh `(未见按键)`; en
 * the same bytes). `t` is the caller's translate (a derive's or `useT`'s). */
export function spellNoPressText(
  spellName: string,
  t: (key: MessageKey, params: Record<string, string>) => string,
): string {
  const { spell, noPress } = splitNoPress(spellName);
  return noPress ? t("report.phrase.noPress", { spell }) : spell;
}

export function phraseText(part: PhrasePart, lang: Language): string {
  const t = (key: MessageKey, params?: Record<string, string | number>) =>
    translate(lang, key, params);
  const withNoPress = (spell: string, noPress?: boolean) =>
    noPress ? t("report.phrase.noPress", { spell }) : spell;
  const pet = (owner: string, petName: string) =>
    t("report.phrase.pet", { owner, pet: petName });
  const spec = (s: string) => (lang === "zh" ? (SPEC_NAMES_ZH[s] ?? s) : s);
  const list = (xs: string[]) => xs.join(t("report.phrase.listSep"));
  switch (part.kind) {
    case "extras":
      return part.params.items
        .map((c) => {
          const name = withNoPress(c.spell, c.noPress);
          const what = c.by
            ? t("report.phrase.extras.by", {
                spell: name,
                name: c.by.name,
                spec: spec(c.by.spec),
              })
            : name;
          return c.laterS !== undefined
            ? t("report.phrase.extras.later", { what, s: c.laterS })
            : what;
        })
        .join(t("report.phrase.extrasSep"));
    case "sharedCd":
      return t("report.phrase.sharedCd", {
        spells: part.params.spells.join(" / "),
      });
    case "trend": {
      const { dir, beforeK, afterK } = part.params;
      return t(
        dir === "rose"
          ? "report.phrase.trend.rose"
          : dir === "fell"
            ? "report.phrase.trend.fell"
            : "report.phrase.trend.flat",
        { before: beforeK, after: afterK },
      );
    }
    case "backlash":
      return part.params.effect === "unknown"
        ? t("report.phrase.backlash.unknown")
        : t(
            part.params.effect === "silence"
              ? "report.phrase.backlash.silence"
              : "report.phrase.backlash.horror",
            { s: part.params.s },
          );
    case "ownerWhy": {
      const { reason, s, yd, pet: p } = part.params;
      const petName = p ? pet(p.owner, p.pet) : undefined;
      switch (reason) {
        case "noInterrupt":
          return t("report.phrase.ownerWhy.noInterrupt");
        case "onCooldown":
          return t("report.phrase.ownerWhy.onCooldown", { s: s ?? "?" });
        case "locked":
          return petName
            ? t("report.phrase.ownerWhy.lockedPet", { pet: petName })
            : t("report.phrase.ownerWhy.locked");
        case "outOfRange":
          return petName
            ? t("report.phrase.ownerWhy.outOfRangePet", {
                yd: yd ?? "?",
                pet: petName,
              })
            : t("report.phrase.ownerWhy.outOfRange", { yd: yd ?? "?" });
        case "rooted":
          return petName
            ? t("report.phrase.ownerWhy.rootedPet", {
                yd: yd ?? "?",
                pet: petName,
              })
            : t("report.phrase.ownerWhy.rooted", { yd: yd ?? "?" });
        default:
          return t("report.phrase.ownerWhy.unknown");
      }
    }
    case "teammates":
      return list(
        part.params.items.map((f) =>
          t("report.phrase.teammate", {
            who: f.pet ? pet(f.name, f.pet) : f.name,
            yd: f.yd,
          }),
        ),
      );
    case "refTop":
      return list(
        part.params.items.map((r) =>
          t("report.phrase.refTopItem", {
            response: RESPONSE_KEYS.has(r.response)
              ? t(`report.phrase.response.${r.response}` as MessageKey)
              : r.response,
            pct: r.pct,
          }),
        ),
      );
    case "leadCd":
      return withNoPress(part.params.spell, part.params.noPress);
    case "saveReach":
      return part.params.items
        .map(({ spell, reading }) => {
          const prefix = spell ? `${spell} — ` : "";
          switch (reading.kind) {
            case "copy":
              return prefix + t("report.phrase.reachCopy");
            case "redirect":
              return prefix + t("report.phrase.reachRedirect");
            case "area":
              return prefix + t("report.phrase.reachArea");
            case "samples": {
              const { total, outOfReach, blocked, missing } = reading;
              const notes = [];
              if (outOfReach)
                notes.push(
                  t("report.phrase.reachFar", { total, n: outOfReach }),
                );
              if (blocked)
                notes.push(
                  t("report.phrase.reachBlocked", { total, n: blocked }),
                );
              if (missing)
                notes.push(
                  t("report.phrase.reachMissing", { total, n: missing }),
                );
              return prefix + (lang === "zh" ? list(notes) : notes.join("; "));
            }
          }
        })
        .join(lang === "zh" ? "；" : "; ");
    case "names":
      return list(part.params.items);
    case "pet":
      return pet(part.params.owner, part.params.pet);
  }
}

/** `facts[key]` in the UI language: its part worded by `phraseText` when the
 * candidate carries one, else the English fact as it is (a round cached
 * before the parts existed). */
export function factText(
  facts: Readonly<Record<string, string | undefined>>,
  parts: Readonly<Partial<Record<string, PhrasePart>>> | undefined,
  key: string,
  lang: Language,
): string | undefined {
  const part = parts?.[key];
  return part ? phraseText(part, lang) : facts[key];
}
