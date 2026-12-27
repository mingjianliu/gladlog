/**
 * demonFormStartNote.ts — the words of the note `demonFormBegunBefore` puts on
 * a control logged IMMUNE, and their legend. The gate
 * (`promptQualityCheck.checkDemonFormStartNote`) imports the same builders,
 * so a line and its check cannot drift apart.
 *
 * The note never replaces a cause already on the line and is never written as
 * one: it stands after it as a sentence of its own (user ruling B,
 * 2026-12-26). Only where the line already lists its possible explanations
 * (an aura and a DR reading, `[CC AVOIDED?]`) does the form join that list as
 * one more item (wording ruled 2026-12-27).
 */
import type { DemonFormName } from "../../utils/demonFormStart";

const FORMS: readonly DemonFormName[] = ["Metamorphosis", "Void Metamorphosis"];
const began = (form: DemonFormName) => `brief immunity as ${form} began`;
/** the same as an item of a list */
const atStart = (form: DemonFormName) =>
  `brief immunity at the start of ${form}`;

/** An outcome with nothing standing beside it: no parenthesis, no aura. */
const BARE = /logged IMMUNE(?: — recast landed \+\d+\.\ds)?$/;
const LIST_HEAD =
  "(.*logged IMMUNE(?: — recast landed \\+\\d+\\.\\ds)?\\. Possible explanations include )";
/** The outcome that lists an aura and a DR reading, without the note. */
const LISTS_TWO = new RegExp(`^${LIST_HEAD}(.+) and (DR: \\S+ Immune)\\.$`);
/** The same list with the form's immunity as its last item. */
const LISTS_FORM = new RegExp(
  `^${LIST_HEAD}(.+), (DR: \\S+ Immune), and brief immunity at the start of (?:Void )?Metamorphosis\\.$`,
);

/** A finished `… logged IMMUNE…` line with the note behind it. A line that
 * already lists its possible explanations takes it as one more item. */
export function withDemonFormNote(
  line: string,
  form: DemonFormName | undefined,
): string {
  if (!form) return line;
  const two = LISTS_TWO.exec(line);
  if (two) return `${two[1]}${two[2]}, ${two[3]}, and ${atStart(form)}.`;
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
  /** the note is an item of the line's `Possible explanations include …` */
  listed: boolean;
}

/** The note of a rendered timeline line, only when it is exactly what the two
 * builders above write; null otherwise. */
export function readDemonFormNote(line: string): DemonFormNote | null {
  const l = LISTS_FORM.exec(line);
  const unlisted = l && `${l[1]}${l[2]} and ${l[3]}.`;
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
export const DEMON_FORM_NOTE_WORDS =
  /brief immunity (?:as|at the start of) (?:Void )?Metamorphosis/g;
const LIST_LEGEND = [
  "    `Possible explanations include …` lists every reading that stands beside that refusal, as equals: the log does not",
  "    say which of them it was. Never state any one as the cause.",
];

/**
 * Printed once, when a line of the timeline carries the note — naming only
 * the forms, and quoting only the wordings, that these lines hold.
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
  const said = forms.flatMap((f) => [
    ...(notes.some((n) => n.form === f && !n.listed)
      ? [`\`the ${began(f)}\``]
      : []),
    ...(notes.some((n) => n.form === f && n.listed)
      ? [`\`${atStart(f)}\``]
      : []),
  ]);
  return [
    `  ${said.join(" / ")} = that Demon Hunter entered ${forms.join(" or ")} within about a second before`,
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
