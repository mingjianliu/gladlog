/**
 * "back m:ss" on a press's line with the stack on: asked at the press's own
 * millisecond the button is still as it was before it, and every press read
 * as "reset, ready again" (1,100 lines of 26 rounds).
 */
import { setActionStack } from "@gladlog/analysis/src/actionWindows/enable";
import { parseRawStreams } from "@gladlog/analysis/src/utils/rawStreams";

import { productSurface, storedRounds } from "./support/productSurface";
import { AFTER_1215, writtenRound } from "./support/writtenRounds";

it("按下之后还在转的按钮,开栈时不说「又好了」,转好时刻和关栈一样或不说", async () => {
  const raw = writtenRound(AFTER_1215);
  const { source } = storedRounds(raw)[0]!;
  const lines = async (on: boolean) => {
    const back = on ? setActionStack("D", { unknown: "drop" }) : () => {};
    try {
      const s = await productSurface(
        { ...source, id: `${source.id}~${on}` },
        {
          rawText: raw,
          streams: (b, x) => parseRawStreams(raw, b, x, { roundLines: true }),
          want: (e) => e.startsWith("coach.prompt."),
        },
      );
      return Object.values(s)
        .flatMap((p) => String(p).split("\n"))
        .filter((l) => /\[(PRESS|KICK)\]/.test(l) && /^\d/.test(l));
    } finally {
      back();
    }
  };
  const off = await lines(false);
  const on = await lines(true);
  expect(off.some((l) => /back \d/.test(l))).toBe(true);
  expect(on).toHaveLength(off.length);
  for (const [i, l] of on.entries()) {
    const was = /back \d+:\d\d/.exec(off[i]!)?.[0];
    if (!was) continue;
    expect(l).not.toContain("ready again");
    const now = /back \d+:\d\d/.exec(l)?.[0];
    if (now) expect(now).toBe(was);
  }
}, 60_000);
