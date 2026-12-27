/**
 * demonFormStartNote.ts — the words of the note `demonFormBegunBefore` puts on
 * a control logged IMMUNE, and their legend. The gate
 * (`promptQualityCheck.checkDemonFormStartNote`) imports the same builders,
 * so a line and its check cannot drift apart.
 *
 * The note never replaces a cause already on the line and is never written as
 * one: it stands after it as a sentence of its own (user ruling B,
 * 2026-12-26). Only where the line already weighs an aura against a DR
 * reading are the three listed as equals (wording ruled 2026-12-27).
 */
import type { DemonFormName } from "../../utils/demonFormStart";

const FORMS: readonly DemonFormName[] = ["Metamorphosis", "Void Metamorphosis"];
const began = (form: DemonFormName) => `brief immunity as ${form} began`;

/** An outcome with nothing standing beside it: no parenthesis, no aura. */
const BARE = /logged IMMUNE(?: — recast landed \+\d+\.\ds)?$/;
/** The outcome that names an aura beside a DR reading ("either X or DR: …"),
 * as it stands without the note. */
const EITHER =
  /^(.*logged IMMUNE); either (.+) or (DR: \S+ Immune)( — recast landed \+\d+\.\ds)?$/;
/** The same outcome when the form began as well: three readings, as equals. */
const LISTED =
  /^(.*logged IMMUNE)( — recast landed \+\d+\.\ds)?\. Possible explanations include (.+), (DR: \S+ Immune), and the brief immunity as (?:Void )?Metamorphosis began\.$/;

/** A finished `… logged IMMUNE…` line with the note behind it. Where the line
 * already weighs two readings, the three are listed as equals instead. */
export function withDemonFormNote(
  line: string,
  form: DemonFormName | undefined,
): string {
  if (!form) return line;
  const two = EITHER.exec(line);
  if (two)
    return `${two[1]}${two[4] ?? ""}. Possible explanations include ${two[2]}, ${two[3]}, and the ${began(form)}.`;
  return `${line}. The ${began(form)} may ${BARE.test(line) ? "" : "also "}explain this.`;
}

/** The same behind a cast line's `[IMMUNE …]` tag, where more tags follow. */
export function demonFormCastTag(
  form: DemonFormName | undefined,
  hasCause: boolean,
): string {
  return form
    ? ` [the ${began(form)} may ${hasCause ? "also " : ""}explain this]`
    : "";
}

export interface DemonFormNote {
  form: DemonFormName;
  /** the line as it stood without the note */
  rest: string;
  /** the line lists three readings (`Possible explanations include …`) */
  listed: boolean;
}

/** The note of a rendered timeline line, only when it is exactly what the two
 * builders above write; null otherwise. */
export function readDemonFormNote(line: string): DemonFormNote | null {
  const l = LISTED.exec(line);
  const unlisted = l && `${l[1]}; either ${l[3]} or ${l[4]}${l[2] ?? ""}`;
  for (const form of FORMS) {
    if (unlisted && withDemonFormNote(unlisted, form) === line)
      return { form, rest: unlisted, listed: true };
    for (const also of ["", "also "]) {
      const note = `. The ${began(form)} may ${also}explain this.`;
      const rest = line.slice(0, -note.length);
      if (
        line.endsWith(note) &&
        /logged IMMUNE/.test(rest) &&
        withDemonFormNote(rest, form) === line
      )
        return { form, rest, listed: false };
    }
    for (const hasCause of [false, true]) {
      const tag = demonFormCastTag(form, hasCause);
      const at = line.indexOf(tag);
      if (at < 0) continue;
      const own = /\[IMMUNE(?:: [^\]—]+)?( — [^\]]+)?\]$/.exec(
        line.slice(0, at),
      );
      if (own && !!own[1] === hasCause)
        return {
          form,
          rest: line.slice(0, at) + line.slice(at + tag.length),
          listed: false,
        };
    }
  }
  return null;
}

/** The line as it stood before the note; any other line unchanged. */
export const withoutDemonFormNote = (line: string): string =>
  readDemonFormNote(line)?.rest ?? line;

/** What a line that speaks of it at all holds — a legend line included. */
export const DEMON_FORM_NOTE_WORDS = "brief immunity as ";
const LIST_LEGEND = [
  "    `Possible explanations include …` lists every reading that stands beside that refusal, as equals: the log does not",
  "    say which of them it was. Never state any one as the cause.",
];

/**
 * Printed once, when a line of the timeline carries the note — naming only
 * the forms, and only the shapes, that these lines hold.
 */
export function demonFormNoteLegend(
  lines: readonly unknown[],
): readonly string[] {
  const notes = lines.flatMap((l) => {
    const n = typeof l === "string" ? readDemonFormNote(l) : null;
    return n ? [n] : [];
  });
  const forms = FORMS.filter((f) => notes.some((n) => n.form === f));
  if (forms.length === 0) return [];
  return [
    `  ${forms.map((f) => `\`the ${began(f)}\``).join(" / ")} = that Demon Hunter entered ${forms.join(" or ")} within about a second before`,
    "    the control was refused. It is a link in time; the log does not confirm the cause.",
    ...(forms.includes("Void Metamorphosis")
      ? [
          "    Void Metamorphosis is recognized from the aura changes: the log has no row for its press.",
        ]
      : []),
    ...(notes.some((n) => n.listed) ? LIST_LEGEND : []),
    "    Explanation only. Do not call that control avoidable or a mistake because of it, do not say anyone should",
    `    have stopped the cast, waited out ${forms.join(" or ")} or predicted it, and do not praise the Demon Hunter for a well-timed answer.`,
  ];
}
