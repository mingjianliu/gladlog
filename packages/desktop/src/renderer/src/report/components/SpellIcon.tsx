import { useState } from "react";

import { useIconDataUrl } from "./useIconDataUrl";

interface SpellIconProps {
  icon?: string;
  label: string;
  size?: number;
  fullNameFallback?: boolean;
}

export function SpellIcon({
  icon,
  label,
  size = 16,
  fullNameFallback = false,
}: SpellIconProps) {
  const { dataUrl, loading } = useIconDataUrl(icon);

  const [brokenUrl, setBrokenUrl] = useState<string>();
  const fallbackChar = label ? label.charAt(0).toUpperCase() : "";
  const style = {
    width: size,
    height: size,
  };

  if (icon && !loading && dataUrl && brokenUrl !== dataUrl) {
    return (
      <img
        src={dataUrl}
        alt={label}
        onError={fullNameFallback ? () => setBrokenUrl(dataUrl) : undefined}
        className="rpt-spellicon"
        style={style}
      />
    );
  }

  if (fullNameFallback) return <span>{label}</span>;

  return (
    <span className="rpt-spellicon-fallback" style={style}>
      {fallbackChar}
    </span>
  );
}
