/**
 * demonFormStartNote.ts — the words of the note `demonFormBegunBefore` puts on
 * our control an enemy logged IMMUNE, and their legend. The gate
 * (`promptQualityCheck.checkDemonFormStartNote`) imports the same builders,
 * so a line and its check cannot drift apart.
 *
 * On an enemy the note never replaces a cause already on the line and is never
 * written as one: it stands after it as a sentence of its own (user ruling B,
 * 2026-12-26). On our own Demon Hunter's `[CC AVOIDED?]` it is the last item of
 * that line's `Possible explanations include …` (`ccAvoidedCauses`).
 */
import type { DemonFormName } from "../../utils/demonFormStart";
import { POSSIBLE_EXPLANATIONS_LEAD, possibleExplanations } from "./setup";

const FORMS: readonly DemonFormName[] = ["Metamorphosis", "Void Metamorphosis"];
const began = (form: DemonFormName) => `brief immunity as ${form} began`;
/** A finished `[CC NOT LANDED] … logged IMMUNE…` line with the note behind it. */
export function withDemonFormNote(
  line: string,
  form: DemonFormName | undefined,
): string {
  if (!form) return line;
  // nothing in parenthesis: no other cause stands on the line
  const also = line.endsWith("logged IMMUNE") ? "" : "also ";
  return `${line}. The ${began(form)} may ${also}explain this.`;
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

/** The form as an item of our own side's list. */
const atStartOf = (form: DemonFormName) =>
  `brief immunity at the start of ${form}`;

/** What stands behind the outcome of a `[CC AVOIDED?]` line: one cause in
 * parenthesis, several as an open list — and always the list, the form last,
 * when a demon form had just begun. */
export function ccAvoidedCauses(
  causes: readonly string[],
  form?: DemonFormName,
): string {
  if (form) return possibleExplanations([...causes, atStartOf(form)]);
  return causes.length === 1 ? ` (${causes[0]})` : possibleExplanations(causes);
}

/** A `[CC AVOIDED?] … logged IMMUNE` line in its parts: the avoidance credited
 * (whose causes are the form alone), the list, the recast. */
const OWN_LISTED =
  /^(.*\[CC AVOIDED\?\].* logged IMMUNE)(; [^;]+ (?:active|pressed \+\d+\.\ds))?(\. .*?)( — recast landed \+\d+\.\ds)?$/;

/** The form a `[CC AVOIDED?]` line lists, only when the line is exactly what
 * `ccAvoidedCauses` writes. */
function readOwnListed(line: string): DemonFormNote | null {
  const m = OWN_LISTED.exec(line);
  if (!m) return null;
  const [, head, credited = "", list, recast = ""] = m;
  for (const form of FORMS) {
    const items = list!
      .replace(`. ${POSSIBLE_EXPLANATIONS_LEAD} `, "")
      .replace(/(?:^|,? and )brief immunity at the start of [\w ]+$/, "");
    const causes = items === "" ? [] : items.split(", ");
    if (list === ccAvoidedCauses(causes, form) && !(credited && causes.length))
      return {
        form,
        own: true,
        rest: `${head}${credited}${ccAvoidedCauses(causes)}${recast}`,
      };
  }
  return null;
}

export interface DemonFormNote {
  form: DemonFormName;
  /** listed on our own side's `[CC AVOIDED?]` */
  own?: true;
  /** the line as it stood without the note */
  rest: string;
}

/** The note of a rendered timeline line, only when it is exactly what the
 * builders above write; null otherwise. */
export function readDemonFormNote(line: string): DemonFormNote | null {
  if (line.includes("[CC AVOIDED?]")) return readOwnListed(line);
  for (const form of FORMS) {
    for (const also of ["", "also "]) {
      const note = `. The ${began(form)} may ${also}explain this.`;
      const rest = line.slice(0, -note.length);
      if (
        line.endsWith(note) &&
        /\[CC NOT LANDED\].* — logged IMMUNE/.test(rest) &&
        withDemonFormNote(rest, form) === line
      )
        return { form, rest };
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
        };
    }
  }
  return null;
}

/** The line as it stood before the note; any other line unchanged. */
export const withoutDemonFormNote = (line: string): string =>
  readDemonFormNote(line)?.rest ?? line;

/** What a line that speaks of it at all holds, in this wording or another —
 * a legend line included. */
export const DEMON_FORM_NOTE_WORDS =
  /brief immunity (?:as|at the start of) (?:Void )?Metamorphosis/g;

/** Printed once, when a line of the timeline carries the note — naming only
 * the forms these lines hold. */
export function demonFormNoteLegend(
  lines: readonly unknown[],
): readonly string[] {
  const notes = lines.flatMap((l) => {
    const n = typeof l === "string" ? readDemonFormNote(l) : null;
    return n ? [n] : [];
  });
  const forms = FORMS.filter((f) => notes.some((n) => n.form === f));
  if (forms.length === 0) return [];
  const said = forms.flatMap((f) =>
    [false, true]
      .filter((own) => notes.some((n) => n.form === f && !!n.own === own))
      .map((own) => (own ? `\`${atStartOf(f)}\`` : `\`the ${began(f)}\``)),
  );
  return [
    `  ${said.join(" / ")} = that Demon Hunter entered ${forms.join(" or ")} within about a second before`,
    "    the control was refused. It is a link in time; the log does not confirm the cause.",
    ...(forms.includes("Void Metamorphosis")
      ? [
          "    Void Metamorphosis is recognized from the aura changes: the log has no row for its press.",
        ]
      : []),
    "    Explanation only. Do not call that control avoidable or a mistake because of it, do not say anyone should",
    `    have stopped the cast, waited out ${forms.join(" or ")} or predicted it, and do not praise the Demon Hunter for a well-timed answer.`,
  ];
}
