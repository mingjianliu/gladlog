const icon = (d: string) =>
  function Icon() {
    return (
      <svg
        viewBox="0 0 16 16"
        width="16"
        height="16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
      >
        <path d={d} />
      </svg>
    );
  };

export const SpeechIcon = icon("M2.5 3.5h11v7.5H7.5L4.5 13.5V11h-2z");
export const ListIcon = icon("M2.5 4h11M2.5 8h11M2.5 12h7");
export const NewIcon = icon("M8 3v10M3 8h10");
export const ExpandIcon = icon(
  "M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5 9 7M2.5 13.5 7 9",
);
export const DockIcon = icon("M2.5 3h11v10h-11zM9.5 3v10");
export const CloseIcon = icon("M4 4l8 8M12 4l-8 8");
export const TrashIcon = icon(
  "M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5",
);
