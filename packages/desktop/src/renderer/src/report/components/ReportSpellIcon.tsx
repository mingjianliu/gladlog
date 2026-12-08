import { englishNameIndex, SPELL_ICONS_GENERATED } from "@gladlog/analysis";

import type { ReportSpell, SpellMessagePart } from "../derive/spellMessage";
import { SpellIcon } from "./SpellIcon";

export function ReportSpellIcon({ id, name }: ReportSpell) {
  // Older kick records carry names alone. Only use a reverse lookup when
  // all matching IDs agree on the artwork.
  let icon = id ? SPELL_ICONS_GENERATED[id] : undefined;
  if (!id && name) {
    const matches = englishNameIndex()?.get(name);
    if (matches?.length) {
      const firstIcon = SPELL_ICONS_GENERATED[matches[0]!];
      if (
        matches.every(
          (candidate) => SPELL_ICONS_GENERATED[candidate] === firstIcon,
        )
      )
        icon = firstIcon;
    }
  }
  return (
    <span className="rpt-inline-spell" title={name}>
      <SpellIcon icon={icon} label={name} size={18} fullNameFallback />
    </span>
  );
}

export function SpellMessage({ parts }: { parts: SpellMessagePart[] }) {
  return (
    <>
      {parts.map((part, i) =>
        typeof part === "string" ? part : <ReportSpellIcon key={i} {...part} />,
      )}
    </>
  );
}
