// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";

import {
  CHIP_INSET,
  GcdSwimlane,
  NOTE_MARK,
} from "../src/renderer/src/report/components/GcdSwimlane";
import { deriveReplay } from "../src/renderer/src/report/derive/replay";
import { loadRealMatchFixture } from "./fixtures/loadFixture";

// GH #255 M5, user ruling 2026-12-02: a death note is a small marker on the
// death line with its text on hover / focus; no cast block is covered.
describe("GCD 泳道死亡笔记：死亡线上的小标记，悬停/聚焦看全文(GH #255 M5)", () => {
  const m = loadRealMatchFixture();
  const rep = deriveReplay(m);
  const lane = rep.tracks[0]!.unitId;
  const tDeath = m.startTime + 40_000;
  const renderWith = () =>
    render(
      <GcdSwimlane
        source={m}
        tracks={rep.tracks}
        t={m.startTime}
        startTime={m.startTime}
        endTime={m.endTime}
        selUnits={Object.fromEntries(rep.tracks.map((tr) => [tr.unitId, true]))}
        onToggle={() => {}}
        playing={false}
        compact={false}
        notes={{
          [lane]: [
            { tMs: tDeath, kind: "missed", spellName: "Pain Suppression" },
            { tMs: tDeath, kind: "blocked", spellName: "Power Word: Barrier" },
            { tMs: tDeath + 30_000, kind: "unpressed", spellName: "Ice Block" },
          ],
        }}
      />,
    ).container;

  it("每个死亡时刻一个可聚焦按钮;无障碍名与浮层都带全文", () => {
    renderWith();
    const marks = screen.getAllByTestId("gcd-note-mark");
    expect(marks).toHaveLength(2); // two notes at one death share a marker
    const first = marks.find((b) =>
      b.getAttribute("aria-label")!.includes("Pain Suppression"),
    )!;
    expect(first.tagName).toBe("BUTTON");
    expect(first.getAttribute("aria-label")).toContain("Power Word: Barrier");
    expect(first.className).toContain("rpt-gcd-note-mark-blocked");
    const pop = document.getElementById(
      first.getAttribute("aria-describedby")!,
    )!;
    expect(pop.getAttribute("role")).toBe("tooltip");
    expect(pop.querySelectorAll("[data-testid=gcd-note]")).toHaveLength(2);
    first.focus();
    expect(document.activeElement).toBe(first);
    fireEvent.click(first); // no seek, no throw
  });

  it("WCAG 1.4.13:悬停或聚焦才显示，指针移到文字上仍显示,Esc 收起直到离开", () => {
    renderWith();
    const mark = screen.getAllByTestId("gcd-note-mark")[0]!;
    const holder = mark.parentElement!;
    const pop = document.getElementById(mark.getAttribute("aria-describedby")!)!;
    expect(pop.className).not.toContain("open");
    // hover the marker, then the text (both inside the holder)
    fireEvent.mouseEnter(holder);
    expect(pop.className).toContain("open");
    expect(mark.getAttribute("aria-expanded")).toBe("true");
    // flush under the dot: no gap to cross
    expect(pop.style.top).toBe(`${NOTE_MARK}px`);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(pop.className).not.toContain("open");
    fireEvent.mouseLeave(holder);
    fireEvent.mouseEnter(holder);
    expect(pop.className).toContain("open");
    fireEvent.mouseLeave(holder);
    expect(pop.className).not.toContain("open");
    // keyboard
    fireEvent.focus(mark);
    expect(pop.className).toContain("open");
    fireEvent.blur(mark);
    expect(pop.className).not.toContain("open");
  });

  it("几何：标记的横向范围止于施法块的起点(不覆盖任何施法块)", () => {
    const c = renderWith();
    expect(NOTE_MARK / 2).toBeLessThanOrEqual(CHIP_INSET);
    const holder = c.querySelector(".rpt-gcd-notes") as HTMLElement;
    const left = parseFloat(holder.style.left);
    const mark = holder.querySelector("button") as HTMLElement;
    const right = left + parseFloat(mark.style.width);
    const chip = c.querySelector(".rpt-gcd-act") as HTMLElement;
    expect(parseFloat(chip.style.left)).toBeGreaterThanOrEqual(right);
    expect(left).toBe(-NOTE_MARK / 2);
  });
});
