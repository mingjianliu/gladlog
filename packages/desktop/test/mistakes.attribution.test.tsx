// @vitest-environment jsdom
/**
 * Whose mistake a row is (user rulings 2026-12-31, nos. 19 and 20): one
 * function decides it (`mistakeAttribution`), and the card's counts, the
 * "No findings for you" sentence, the KPI chip and the export all read it.
 */
import { type CandidateEvent, ensureAnalysisData } from "@gladlog/analysis";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { KpiChips } from "../src/renderer/src/report/components/KpiChips";
import { MistakesCard } from "../src/renderer/src/report/components/MistakesCard";
import { buildReportMarkdown } from "../src/renderer/src/report/derive/exportReport";
import {
  deriveMistakesUncached,
  type Mistake,
  mistakeActors,
  mistakeAttribution,
} from "../src/renderer/src/report/derive/mistakes";
import * as reportCandidates from "../src/renderer/src/report/derive/reportCandidates";
import { deriveVideoMoments } from "../src/renderer/src/report/derive/videoMoments";
import { loadRealMatchFixture } from "./fixtures/loadFixture";

const source = loadRealMatchFixture();
const friends = Object.values(source.units).filter(
  (u) => u.info && u.reaction === "Friendly",
);
const ME = "Player3-Test";
const [MATE, THIRD] = friends.map((u) => u.name).filter((n) => n !== ME) as [
  string,
  string,
];
const EMPTY = "你本人未检出失误。";

type Row = { for: string; type: string; on?: string; t?: number } & Record<
  string,
  unknown
>;
/** The rows each friendly's pass yields; every other source stays silent. */
const rows = (...list: Row[]): Mistake[] => {
  vi.spyOn(reportCandidates, "reportCandidates").mockImplementation(
    (_s, ownerId) => {
      const name = friends.find((f) => f.id === ownerId)!.name;
      return list
        .filter((r) => r.for === name)
        .map((r, i) => ({
          id: `${r.type}:${r.shared ?? ownerId}:${i}`,
          type: r.type,
          t: r.t ?? 60,
          unitNames: [r.on ?? "Foe"],
          spellId: r.spellId ?? "1",
          facts: { t: "60", ...(r.facts as object) },
          ...(r.able
            ? {
                factParts: {
                  teammates: {
                    kind: "teammates",
                    params: {
                      items: (r.able as string[]).map((n) => ({
                        name: n,
                        yd: "9",
                      })),
                    },
                  },
                },
              }
            : {}),
        })) as unknown as CandidateEvent[];
    },
  );
  const types = new Set(list.map((r) => r.type));
  return deriveMistakesUncached(source, null, "zh", null).filter((m) =>
    types.has(m.type),
  );
};
const heads = (list: Mistake[]) =>
  list.map((m) => [mistakeActors(m), m.isOwner ? "本人区" : "队友区"]);
const page = (mistakes: Mistake[]) => {
  const c = render(<MistakesCard mistakes={mistakes} />).container;
  const text = () => c.textContent ?? "";
  return { c, text };
};

beforeAll(() => ensureAnalysisData());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("失误算谁的", () => {
  it.each([
    "kick-priority-missed",
    "backlash-dispel",
    "backlash-dispel-window",
  ])(
    "%s:行首是该动手的人,录制者的进本人区,队友动在录制者身上的不算录制者的",
    (type) => {
      expect(heads(rows({ for: ME, type, on: MATE }))).toEqual([
        [[ME], "本人区"],
      ]);
      vi.restoreAllMocks();
      expect(heads(rows({ for: MATE, type, on: ME }))).toEqual([
        [[MATE], "队友区"],
      ]);
    },
  );

  it("队友能踢的治疗没人踢:行首是能踢的那几个,从来不进本人区", () => {
    const type = "kick-priority-team";
    expect(heads(rows({ for: ME, type, able: [MATE, THIRD] }))).toEqual([
      [[MATE, THIRD], "队友区"],
    ]);
    vi.restoreAllMocks();
    // a teammate's version that lists the recorder among those who could
    expect(heads(rows({ for: MATE, type, able: [ME] }))).toEqual([
      [[ME], "队友区"],
    ]);
  });

  it("唯一能踢的是录制者、本人区已有同一次读条的卡:队友区那张去掉;差一样就留", () => {
    const own: Row = { for: ME, type: "kick-priority-missed" };
    const team: Row = { for: MATE, type: "kick-priority-team", able: [ME] };
    const teamRows = (...list: Row[]) => {
      const n = rows(...list).filter(
        (m) => m.type === "kick-priority-team",
      ).length;
      vi.restoreAllMocks();
      return n;
    };
    expect(teamRows(own, team)).toBe(0);
    // two teammates who could not kick: both versions say the same
    expect(teamRows(own, team, { ...team, for: THIRD })).toBe(0);
    expect(teamRows(team)).toBe(1); // no row of the recorder's
    expect(teamRows({ ...own, t: 61 }, team)).toBe(1); // another cast
    expect(teamRows({ ...own, on: "Foe2" }, team)).toBe(1); // another healer
    expect(teamRows({ ...own, spellId: "2" }, team)).toBe(1); // another spell
    expect(teamRows({ ...own, for: THIRD }, team)).toBe(1); // a teammate's row
    expect(teamRows(own, { ...team, able: [ME, THIRD] })).toBe(1); // not alone
    expect(teamRows(own, { ...team, able: [THIRD] })).toBe(1);
  });

  it("锁死未起爆:行首仍是被锁的治疗;点到录制者的技能才进本人区", () => {
    const type = "missed-sync-window";
    const at = (who: string, readyCds: string) =>
      heads(rows({ for: who, type, facts: { readyCds } }))[0];
    expect(at(ME, "Volley (yours)")).toEqual([["Foe"], "本人区"]);
    vi.restoreAllMocks();
    expect(at(ME, `Zenith (${MATE}'s)、Volley (yours)`)).toEqual([
      ["Foe"],
      "本人区",
    ]);
    vi.restoreAllMocks();
    expect(at(ME, `Zenith (${MATE}'s)`)).toEqual([["Foe"], "队友区"]);
    vi.restoreAllMocks();
    expect(at(MATE, "Zenith (yours)")).toEqual([["Foe"], "队友区"]);
    vi.restoreAllMocks();
    expect(at(MATE, `Volley (${ME}'s)`)).toEqual([["Foe"], "本人区"]);
  });

  it("其余卡型、打断、漏剥离照旧", () => {
    const friend = (name: string) => friends.find((f) => f.name === name)!;
    const meId = friend(ME).id;
    const c = (unitNames: string[], who: string) =>
      mistakeAttribution(
        {
          source: "candidate",
          id: `cd-waste:${friend(who).id}:1`,
          type: "cd-waste",
          unitNames,
          facts: {},
          derivedFor: friend(who),
        },
        friends,
        meId,
      );
    expect(c([ME], ME)).toEqual({ actors: [ME], isOwner: true });
    expect(c([MATE], MATE)).toEqual({ actors: [MATE], isOwner: false });
    expect(c([], MATE)).toEqual({ actors: [MATE], isOwner: false });
    const kick = (who: string, recorder?: string) =>
      mistakeAttribution(
        { source: "kick", kicker: friend(who) },
        friends,
        recorder,
      );
    expect(kick(ME, meId)).toEqual({ actors: [ME], isOwner: true });
    expect(
      mistakeAttribution({ source: "dispel", enemy: "Foe" }, friends, meId),
    ).toEqual({ actors: ["Foe"], isOwner: true });
    // the log does not say who recorded it: nobody's row is the recorder's
    expect(kick(MATE).isOwner).toBe(false);
    expect(
      mistakeAttribution({ source: "dispel", enemy: "Foe" }, friends, undefined)
        .isOwner,
    ).toBe(false);
  });
});

describe("页面只读这一个归属", () => {
  const MINE: Row = { for: ME, type: "kick-priority-missed" };
  const THEIRS: Row = {
    for: ME,
    type: "kick-priority-team",
    able: [MATE, THIRD],
  };

  it("「你本人未检出失误」当且仅当本人区为空", () => {
    const cases: [Row[], own: number, mates: number][] = [
      [[MINE], 1, 0],
      [[THEIRS], 0, 1],
      // the recorder's row folded into a teammate's moment still counts
      [[THEIRS, MINE], 1, 1],
      [[THEIRS, { ...MINE, for: MATE }], 0, 1],
      [
        [
          { ...MINE, t: 60 },
          { ...MINE, t: 90 },
        ],
        2,
        0,
      ],
    ];
    for (const [list, own, mates] of cases) {
      const mistakes = rows(...list);
      const { text } = page(mistakes);
      expect(text()).toContain(`全部 ${own}`);
      expect(text().includes(EMPTY)).toBe(own === 0);
      expect(text().includes("队友 ")).toBe(mates > 0);
      if (mates) expect(text()).toContain(`队友 ${mates} 个时刻`);
      cleanup();
      const kpi = render(
        <KpiChips
          mistakes={mistakes}
          bands={[]}
          kickRows={[]}
          dispelDash={
            {
              totals: { friendlyDeliberate: 0, friendlyPassive: 0 },
            } as never
          }
        />,
      ).container.querySelector(".rpt-kpi")!.textContent!;
      expect(kpi).toMatch(new RegExp(`(^|\\D)${own}(\\D|$)`));
      cleanup();
      vi.restoreAllMocks();
    }
  });

  it("行首几个名字都写出来:卡片、导出、录像标注一致", () => {
    const mistakes = rows(THEIRS);
    const names = [MATE, THIRD].map((n) => n.split("-")[0]).join("、");
    const { c, text } = page(mistakes);
    fireEvent.click(c.querySelector("[data-testid=mistakes-toggle-mates]")!);
    expect(text()).toContain(`${names} · 队友能踢的治疗没人踢`);
    expect(buildReportMarkdown(source, undefined, "zh")).toContain(
      `${names} · 队友能踢的治疗没人踢`,
    );
    expect(
      deriveVideoMoments(source, [], "zh", mistakes)
        .filter((m) => m.kind === "mistake")
        .map((m) => m.label),
    ).toEqual([`队友能踢的治疗没人踢 · ${names}`]);
  });
});
