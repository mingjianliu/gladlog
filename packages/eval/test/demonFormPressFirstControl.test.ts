/**
 * One press refused in two parts, a non-control first (full415 round 1, 0:17:
 * Binding Shot's tether 117405, then its stun 117526): the gate backs the cast
 * line's demon-form note with the row the producer reads it from. Built by
 * hand; no player data.
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import {
  demonFormCastTag,
  demonFormNoteLegend,
} from "@gladlog/analysis/src/context/timelineSections/demonFormStartNote";
import {
  CombatUnitReaction,
  CombatUnitSpec,
  CombatUnitType,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { demonFormRefusals } from "../src/quality/demonFormRefusals";
import { checkDemonFormStartNote } from "../src/quality/promptQualityCheck";

beforeAll(async () => {
  await ensureAnalysisData();
});

const T0 = 1_800_000_000_000;
const [TETHER, STUN, SHOT] = ["117405", "117526", "109248"];
type Refused = [id: string, ms: number, dest?: string];

const between = (src: string, dest: string) => ({
  srcUnitId: src,
  srcUnitName: src,
  destUnitId: dest,
  destUnitName: dest,
});
const row = (event: LogEvent, ms: number, lineIndex: number) => ({
  timestamp: T0 + ms,
  logLine: { event, timestamp: T0 + ms, lineIndex, parameters: [] },
});

function refusals(formMs: number, parts: Refused[]) {
  const unit = (id: string, more: object) => ({
    id,
    name: id,
    type: CombatUnitType.Player,
    reaction: id.startsWith("P")
      ? CombatUnitReaction.Friendly
      : CombatUnitReaction.Hostile,
    spec: CombatUnitSpec.DemonHunter_Devourer,
    auraEvents: [],
    spellCastEvents: [],
    damageOut: [],
    healOut: [],
    missesOut: [],
    ...more,
  });
  const form = (["1225789", "1217607"] as const).map((spellId, i) => ({
    ...between("E5", "E5"),
    ...row(
      i ? LogEvent.SPELL_AURA_APPLIED : LogEvent.SPELL_AURA_REMOVED,
      formMs,
      10 + i,
    ),
    spellId,
    spellName: "x",
    auraType: "BUFF",
  }));
  const units = [
    unit("P1", {
      spec: CombatUnitSpec.Hunter_Survival,
      spellCastEvents: [
        {
          ...between("P1", ""),
          ...row(LogEvent.SPELL_CAST_SUCCESS, 17_400, 20),
          spellId: SHOT,
          spellName: "Binding Shot",
        },
      ],
      missesOut: parts.map(([spellId, ms, dest = "E5"], i) => ({
        ...between("P1", dest),
        ...row(LogEvent.SPELL_MISSED, ms, 30 + i),
        spellId,
        spellName: "Binding Shot",
        missType: "IMMUNE",
      })),
    }),
    unit("E5", { auraEvents: form }),
    unit("E6", {}),
  ];
  return demonFormRefusals({
    startTime: T0,
    endTime: T0 + 60_000,
    units: Object.fromEntries(units.map((u) => [u.id, u])),
  } as never);
}

const ROSTER = [
  '  <unit id="1" name="P1" spec="Survival Hunter" role="log owner">',
  '  <unit id="5" name="E5" spec="Devourer Demon Hunter" role="enemy">',
  '  <unit id="6" name="E6" spec="Devourer Demon Hunter" role="enemy">',
];
const TAG = demonFormCastTag("Void Metamorphosis", false);
const line = (at: string, to = "5(DDHunter)") =>
  `${at}  [YOU] [CC]   Binding Shot [IMMUNE: ${to}]${TAG}`;
const failures = (l: string[], formMs: number, parts: Refused[]) =>
  checkDemonFormStartNote(
    [...ROSTER, ...demonFormNoteLegend(l), ...l],
    refusals(formMs, parts),
  );

describe("施法行的说明由它后面那条控制作证", () => {
  const both: Refused[] = [
    [TETHER!, 17_511],
    [STUN!, 17_717],
  ];

  it("牵引在前、昏迷在后:成立,只证明一行", () => {
    expect(failures([line("0:17")], 17_335, both)).toEqual([]);
    expect(failures([line("0:17"), line("0:17")], 17_335, both)).toHaveLength(
      1,
    );
    expect(failures([line("0:18")], 17_335, both)).toHaveLength(1);
  });

  it("没有控制、控制已满 1000 毫秒、在别的目标、或自己有一行:不成立", () => {
    for (const [formMs, parts] of [
      [17_335, [[TETHER!, 17_511]]],
      [16_717, both],
      [
        17_335,
        [
          [TETHER!, 17_511],
          [STUN!, 17_717, "E6"],
        ],
      ],
      [
        17_600,
        [
          [TETHER!, 17_900],
          [STUN!, 18_100],
        ],
      ],
    ] as Array<[number, Refused[]]>)
      expect(
        failures([line("0:17")], formMs, parts),
        JSON.stringify([formMs, parts]),
      ).toHaveLength(1);
  });

  it("第一条本身是控制:后一条不能替它作证", () => {
    const stuns: Refused[] = [
      [STUN!, 17_511],
      [STUN!, 17_717],
    ];
    expect(failures([line("0:17")], 17_335, stuns)).toEqual([]);
    expect(failures([line("0:17")], 17_600, stuns)).toHaveLength(1);
  });
});
