// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { SpellMessage } from "../src/renderer/src/report/components/ReportSpellIcon";
import { spellMessage } from "../src/renderer/src/report/derive/spellMessage";

vi.mock("../src/renderer/src/report/components/useIconDataUrl", () => ({
  useIconDataUrl: (icon?: string) => ({
    loading: false,
    dataUrl: icon ? "data:image/png;base64,fixture" : null,
  }),
}));

it.each(["zh", "en"] as const)(
  "renders only the spell slot as an accessible icon in %s",
  (lang) => {
    const name = lang === "zh" ? "变形术" : "Polymorph";
    const message = spellMessage(lang, "report.dispel.missedCleanse", {
      spell: { id: "118", name },
      target: name,
      s: 4,
      cd: "",
      locked: "",
      reach: "",
      dr: "",
    });
    const { container } = render(<SpellMessage parts={message.parts} />);
    expect(
      screen
        .getByRole("img", { name })
        .closest("[title]")
        ?.getAttribute("title"),
    ).toBe(name);
    expect(container.textContent).toContain(name);
    expect(container.textContent).toContain("4s");
    expect(message.label.split(name)).toHaveLength(3);
  fireEvent.error(screen.getByRole("img", { name }));
  expect(container.textContent).toBe(message.label);
  },
);

it("keeps the full visible name when the spell has no icon", () => {
  render(<SpellMessage parts={[{ id: "absent", name: "Unknown aura" }]} />);
  expect(screen.getByText("Unknown aura")).toBeTruthy();
  expect(screen.queryByRole("img")).toBeNull();
});
