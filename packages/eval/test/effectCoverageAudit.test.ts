import { expect, it } from "vitest";

import { extraEffectWitnesses } from "../scripts/roundState/effectCoverageAudit";

const start = Date.UTC(2026, 11, 14, 12);
const targets = new Set(["target"]);
function aura(
  ms: number,
  event: string,
  spell: string,
  rest: string,
  actor = "caster",
) {
  return `12/14/2026 ${new Date(start + ms).toISOString().slice(11, 23)}+0  SPELL_${event},${actor},"",0x0,0x0,target,"",0x0,0x0,${spell},"",0x1,${rest}`;
}
const check = (raw: string[]) =>
  extraEffectWitnesses(raw, start, start + 30_000, targets);

it("reads raw aura kind and extra dispel id separately from the dispeller", () => {
  expect(
    check([
      aura(1000, "AURA_APPLIED", "102342", "BUFF"),
      aura(2000, "DISPEL", "370665", '102342,"Ironbark",0x8,BUFF', "dispeller"),
    ]),
  ).toEqual([
    {
      lane: "defense",
      kind: "dispel",
      line: 1,
      ms: start + 2000,
      id: "102342",
      target: "target",
      sources: ["caster"],
      expected: false,
    },
  ]);
});

it("abstains on more than one control source or another same-ms transition", () => {
  const a = aura(1000, "AURA_APPLIED", "118", "DEBUFF");
  const b = aura(1200, "AURA_APPLIED", "118", "DEBUFF", "caster2");
  const c = aura(
    2000,
    "AURA_BROKEN_SPELL",
    "118",
    '3044,"damage",0x1,DEBUFF',
    "breaker",
  );
  expect(check([a, b, c])[0]).toMatchObject({
    expected: null,
    why: "caster-not-unique",
  });
  expect(
    check([a, c, aura(2000, "AURA_APPLIED", "118", "DEBUFF")])[0],
  ).toMatchObject({
    expected: null,
    why: "another-same-ms-transition",
  });
});

it("checks a retained dose at its timestamp and never assumes a zero dose closed the aura", () => {
  expect(
    check([
      aura(1000, "AURA_APPLIED_DOSE", "102342", "BUFF,2"),
      aura(2000, "AURA_REMOVED_DOSE", "102342", "BUFF,1"),
      aura(2001, "AURA_REMOVED_DOSE", "102342", "BUFF,0"),
    ]).map(({ kind, expected }) => [kind, expected]),
  ).toEqual([
    ["retained-dose", true],
    ["retained-dose", true],
    ["dose-without-count", null],
  ]);
});

it("credits a same-ms close to the named removal in either line order", () => {
  const broken = aura(
    2000,
    "AURA_BROKEN_SPELL",
    "118",
    '3044,"Damage",0x1,DEBUFF',
    "breaker",
  );
  const removed = aura(2000, "AURA_REMOVED", "118", "DEBUFF", "caster2");
  const apply = aura(1000, "AURA_APPLIED", "118", "DEBUFF", "caster2");
  for (const [ends, closeLine] of [
    [[broken, removed], 2],
    [[removed, broken], 1],
  ] as const) {
    expect(
      check([apply, ...ends]).find((row) => row.kind === "broken"),
    ).toMatchObject({
      expected: false,
      sources: ["caster2"],
      closeLine,
    });
  }
  expect(
    check([
      apply,
      removed,
      broken,
      aura(2000, "AURA_APPLIED", "118", "DEBUFF", "caster2"),
    ]).find((row) => row.kind === "broken"),
  ).toMatchObject({ expected: null, why: "another-same-ms-transition" });
});

it("checks delayed damage breaks at the named removal boundary once", () => {
  const result = check([
    aura(1000, "AURA_APPLIED", "122", "DEBUFF"),
    aura(
      1800,
      "AURA_BROKEN_SPELL",
      "122",
      '3044,"Damage",0x1,DEBUFF',
      "breaker",
    ),
    aura(
      1900,
      "AURA_BROKEN_SPELL",
      "122",
      '3044,"Damage",0x1,DEBUFF',
      "breaker",
    ),
    aura(2150, "AURA_REMOVED", "122", "DEBUFF"),
  ]);
  expect(result).toEqual([
    {
      lane: "control",
      kind: "broken-tail",
      line: 1,
      closeLine: 3,
      ms: start + 2149,
      target: "target",
      id: "122",
      sources: ["caster"],
      expected: true,
    },
  ]);
});
