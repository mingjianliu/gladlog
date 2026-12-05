// @vitest-environment jsdom
// Branch review 85-tk-L3-T521-1 #1 (user ruling R161, pipeline T521): the
// replay's "watch the death" jumps to the header's own finish death — its
// unit, its instant — and is shown only when that unit has a track; it never
// picks a death of its own over the tracks.
import { fireEvent, render } from "@testing-library/react";

import { ReplayView } from "../src/renderer/src/report/components/ReplayView";
import { deriveReplay } from "../src/renderer/src/report/derive/replay";
import { loadRealMatchFixture } from "./fixtures/loadFixture";

const m = loadRealMatchFixture();
const tracks = deriveReplay(m).tracks;
const scrubValue = (c: HTMLElement) =>
  Number((c.querySelector(".rpt-replay-scrub") as HTMLInputElement).value);

describe("回放「看这次阵亡」跳到页头的终结阵亡", () => {
  it("终结单位有轨迹 → 显示按钮,点了跳到终结时刻前", () => {
    const tr = tracks[0]!;
    const tMs = m.startTime + 40_000;
    const { container, getByTestId } = render(
      <ReplayView source={m} finish={{ unitId: tr.unitId, tMs }} />,
    );
    fireEvent.click(getByTestId("replay-jump-death"));
    // DEATH_LEAD_MS before the finish, never another death's instant
    expect(scrubValue(container)).toBeLessThan(tMs);
    expect(scrubValue(container)).toBeGreaterThan(tMs - 10_000);
  });

  it("终结单位没有轨迹 → 不显示按钮(不改跳别的阵亡)", () => {
    const { queryByTestId } = render(
      <ReplayView
        source={m}
        finish={{ unitId: "Player-no-track", tMs: m.startTime + 40_000 }}
      />,
    );
    expect(queryByTestId("replay-jump-death")).toBeNull();
  });

  it("没有终结 → 不显示按钮", () => {
    const { queryByTestId } = render(<ReplayView source={m} />);
    expect(queryByTestId("replay-jump-death")).toBeNull();
  });
});
