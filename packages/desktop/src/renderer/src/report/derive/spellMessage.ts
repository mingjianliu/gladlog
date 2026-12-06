import {
  type Language,
  type MessageKey,
  translate,
} from "../../../../shared/i18n";

export interface ReportSpell {
  id?: string;
  name: string;
}
export type SpellMessagePart = string | ReportSpell;

/** Keep spell parameters distinct from player names and other text in a
 * translated row, even when their visible names happen to match. */
export function spellMessage(
  lang: Language,
  key: MessageKey,
  params: Record<string, string | number | ReportSpell>,
) {
  const template = translate(lang, key);
  const parts = template.split(/(\{\w+\})/).map((token): SpellMessagePart => {
    const value = token.startsWith("{")
      ? params[token.slice(1, -1)]
      : undefined;
    return typeof value === "object" ? value : String(value ?? token);
  });
  return {
    parts,
    label: parts.map((p) => (typeof p === "string" ? p : p.name)).join(""),
  };
}
