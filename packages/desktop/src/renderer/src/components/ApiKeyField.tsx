import { useState } from "react";

import { useT } from "../i18n/LangProvider";

/** One row of the settings grid: an API key that is set, replaced or cleared,
 * never shown. */
export function ApiKeyField({
  name,
  isSet,
  unset,
  saveAria,
  onSave,
}: {
  name: string;
  isSet: boolean;
  /** What to say while there is no key. */
  unset: string;
  saveAria: string;
  /** null = clear it. */
  onSave: (key: string | null) => void;
}) {
  const { t } = useT();
  const [input, setInput] = useState("");
  return (
    <>
      <span className="settings-k">{name}</span>
      <span className="settings-key-cell">
        {isSet ? (
          <span className="settings-pill-ok">{t("settings.key.set")}</span>
        ) : (
          <span className="settings-v">{unset}</span>
        )}
        <input
          type="password"
          aria-label={name}
          placeholder={isSet ? t("settings.key.replacePlaceholder") : "sk-…"}
          value={input}
          onChange={(e) => setInput(e.target.value)}
        />
      </span>
      <span className="settings-actions">
        <button
          aria-label={saveAria}
          disabled={!input.trim()}
          onClick={() => {
            onSave(input.trim());
            setInput("");
          }}
        >
          {t("common.save")}
        </button>
        {isSet && (
          <button className="settings-danger" onClick={() => onSave(null)}>
            {t("settings.key.clear")}
          </button>
        )}
      </span>
    </>
  );
}
