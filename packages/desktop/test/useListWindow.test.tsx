// @vitest-environment jsdom
import { act, render } from "@testing-library/react";
import { useRef } from "react";

import { useListWindow } from "../src/renderer/src/components/useListWindow";

// jsdom does no layout: the scroller's height / scroll position and each
// row's height are stubbed per test.
let viewport = 0;
let rowHeight: (key: string) => number = () => 0;

function List({ keys, overscan = 0 }: { keys: string[]; overscan?: number }) {
  const ref = useRef<HTMLUListElement | null>(null);
  const w = useListWindow(
    ref,
    keys,
    (i) => (keys[i]!.startsWith("g") ? 20 : 50),
    overscan,
  );
  return (
    <ul
      data-testid="l"
      ref={(el) => {
        ref.current = el;
        if (el)
          Object.defineProperty(el, "clientHeight", {
            configurable: true,
            get: () => viewport,
          });
      }}
      style={{ paddingTop: w.padTop, paddingBottom: w.padBottom }}
    >
      {keys.slice(w.start, w.end).map((k) => (
        <li
          key={k}
          data-vkey={k}
          ref={(el) => {
            if (el)
              el.getBoundingClientRect = () =>
                ({ height: rowHeight(k) }) as DOMRect;
          }}
        >
          {k}
        </li>
      ))}
    </ul>
  );
}

const keysOf = (n: number) =>
  Array.from({ length: n }, (_, i) => (i % 10 === 0 ? `g${i}` : `r${i}`));
const shown = (ul: HTMLElement) =>
  Array.from(ul.querySelectorAll("li")).map((li) => li.textContent);
const pad = (ul: HTMLElement) => [
  parseFloat(ul.style.paddingTop),
  parseFloat(ul.style.paddingBottom),
];
const scrollTo = async (ul: HTMLElement, top: number) => {
  ul.scrollTop = top;
  await act(async () => {
    ul.dispatchEvent(new Event("scroll"));
    await new Promise((r) => setTimeout(r, 40));
  });
};
// total estimated height of keysOf(n): every 10th is a 20px header, the rest 50px
const total = (n: number) =>
  keysOf(n).reduce((s, k) => s + (k.startsWith("g") ? 20 : 50), 0);

beforeEach(() => {
  viewport = 0;
  rowHeight = () => 0;
});

describe("useListWindow (T575)", () => {
  it("renders every entry while the scroller has never had a height (jsdom, hidden page)", () => {
    const { getByTestId } = render(<List keys={keysOf(200)} />);
    expect(shown(getByTestId("l"))).toHaveLength(200);
    expect(pad(getByTestId("l"))).toEqual([0, 0]);
  });

  it("with a height, renders only the rows in view; padding keeps the whole list's height", async () => {
    viewport = 300;
    const { getByTestId } = render(<List keys={keysOf(1100)} />);
    const ul = getByTestId("l");
    // 0..300px: g0 (0-20), r1..r6 (20-320) → 7 entries
    expect(shown(ul)).toEqual(["g0", "r1", "r2", "r3", "r4", "r5", "r6"]);
    const [top, bottom] = pad(ul);
    expect(top).toBe(0);
    expect(top! + bottom! + 20 + 6 * 50).toBe(total(1100));

    // 10 rows down: g0 + r1..r9 = 470px, g10 470-490, r11 490-540 ...
    await scrollTo(ul, 480);
    expect(shown(ul)[0]).toBe("g10");
    expect(pad(ul)[0]).toBe(470);
    const rendered = shown(ul).reduce(
      (s, k) => s + (k!.startsWith("g") ? 20 : 50),
      0,
    );
    expect(pad(ul)[0]! + rendered + pad(ul)[1]!).toBe(total(1100));

    // the end of the list
    await scrollTo(ul, total(1100) - 300);
    expect(shown(ul).at(-1)).toBe("r1099");
    expect(pad(ul)[1]).toBe(0);
  });

  it("overscan renders the margin above and below", async () => {
    viewport = 100;
    const { getByTestId } = render(<List keys={keysOf(1100)} overscan={100} />);
    const ul = getByTestId("l");
    await scrollTo(ul, 1000);
    // view 1000-1100, with overscan 900-1200
    const start = pad(ul)[0]!;
    expect(start).toBeLessThanOrEqual(900);
    expect(
      start + shown(ul).reduce((s, k) => s + (k!.startsWith("g") ? 20 : 50), 0),
    ).toBeGreaterThanOrEqual(1200);
  });

  it("measured heights replace the estimates", async () => {
    viewport = 300;
    rowHeight = (k) => (k.startsWith("g") ? 20 : 100);
    const { getByTestId } = render(<List keys={keysOf(1100)} />);
    const ul = getByTestId("l");
    await act(async () => {
      await new Promise((r) => setTimeout(r, 40));
    });
    // measured r1..r6 at 100px: g0 + r1..r3 fill 0-320
    expect(shown(ul)).toEqual(["g0", "r1", "r2", "r3"]);
    // the first commit (before the scroller was read) rendered and measured
    // every entry, so the padding below counts every row at 100px
    const measuredTotal = keysOf(1100).reduce(
      (sum, k) => sum + (k.startsWith("g") ? 20 : 100),
      0,
    );
    expect(pad(ul)[1]).toBe(measuredTotal - (20 + 3 * 100));
  });

  it("a hidden scroller (height 0 after having one) keeps the last window", async () => {
    viewport = 300;
    const { getByTestId } = render(<List keys={keysOf(1100)} />);
    const ul = getByTestId("l");
    await scrollTo(ul, 480);
    const before = shown(ul);
    viewport = 0;
    await scrollTo(ul, 0);
    expect(shown(ul)).toEqual(before);
  });

  it("a shorter key list (a filter) clamps the window to the new end", async () => {
    viewport = 300;
    const { getByTestId, rerender } = render(<List keys={keysOf(1100)} />);
    const ul = getByTestId("l");
    await scrollTo(ul, 20_000);
    // the browser clamps scrollTop when the content shrinks (jsdom does not)
    ul.scrollTop = total(30) - viewport;
    rerender(<List keys={keysOf(30)} />);
    expect(shown(ul).at(-1)).toBe("r29");
    expect(pad(ul)[1]).toBe(0);
  });
});
