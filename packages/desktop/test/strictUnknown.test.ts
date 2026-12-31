/**
 * An action stack that knows nothing changes nothing the product says under
 * `accuse`, and takes off whole cards or unproven buttons alone under `drop`
 * (`support/strictUnknown.ts`): on the rounds written line by line. The same
 * ruler runs over real logs in `scripts/strictUnknown.ts`.
 */
import {
  type ActionStackArm,
  setActionStack,
} from "@gladlog/analysis/src/actionWindows/enable";
import {
  registerStackProvider,
  stackProvider,
} from "@gladlog/analysis/src/utils/stackReadiness";

import { productSurface, storedRounds, type Surface } from "./support/productSurface";
import {
  knowsNothing,
  MADE_OF_MISTAKES,
  type Policy,
  strictViolations,
  tallied,
} from "./support/strictUnknown";
import { AFTER_1215, writtenRound } from "./support/writtenRounds";

const ARM: ActionStackArm = "D";
const ROUNDS = {
  "the shaman dies": writtenRound(AFTER_1215),
  "the paladin dies": writtenRound(AFTER_1215, "paladin"),
  "a Havoc": writtenRound(AFTER_1215, "shaman", "havoc"),
};

describe("行动栈什么都不知道时", () => {
  it.each(Object.entries(ROUNDS))("%s", async (_, rawText) => {
    const { source } = storedRounds(rawText)[0]!;
    let n = 0;
    const surface = async (policy: Policy | "off", madeOf?: Surface) => {
      const real = stackProvider();
      const back =
        policy === "off"
          ? setActionStack("off")
          : setActionStack(ARM, { unknown: policy });
      if (policy !== "off") registerStackProvider(knowsNothing(real));
      try {
        return await productSurface(
          { ...structuredClone(source), id: `${source.id}~${n++}` },
          {
            rawText,
            menus: !madeOf,
            want: (entry) =>
              madeOf
                ? MADE_OF_MISTAKES.test(entry)
                : !/^(inspector|actionReview|cold)/.test(entry),
            ...(madeOf && { mistakesOf: (lang) => madeOf[`mistakes.${lang}`] }),
          },
        );
      } finally {
        registerStackProvider(real);
        back();
      }
    };
    const off = await surface("off");
    const accuse = await surface("accuse");
    // (the ruler's own ground: there are cards that name such a button)
    const menus = Object.entries(accuse).filter(([k]) => k.startsWith("menu."));
    expect(JSON.stringify(menus)).toContain('"proven":false');
    expect(tallied(strictViolations(off, accuse, "accuse"))).toEqual([]);
    const demote = await surface("demote");
    expect(tallied(strictViolations(off, demote, "demote", accuse))).toEqual([]);
    const drop = await surface("drop");
    const left = await surface("off", drop);
    expect(
      tallied(strictViolations({ ...off, ...left }, drop, "drop", accuse)),
    ).toEqual([]);
  }, 60_000);
});

describe("尺子自己", () => {
  const button = (proven: boolean) => ({ holderId: "A", spellId: "1", name: "B", atS: 1, proven });
  const card = (id: string, proven: boolean, facts: Record<string, string> = {}) => ({
    id,
    type: "cd-waste",
    t: 1,
    unitNames: ["A"],
    facts,
    accused: [button(proven)],
  });
  const input = (...candidates: unknown[]): Surface => ({
    "coach.input.Player-1": { candidates },
  });
  const said = (off: Surface, on: Surface, policy: Policy, accuse: Surface = off) =>
    strictViolations(off, on, policy, accuse).map((v) => v.field ?? v.what);
  const [a, b] = [card("a", false), card("b", true)];

  it("照旧:一个字、一个次序都不许变;只有按钮身份不算", () => {
    expect(said(input(a, b), input({ ...a, accused: undefined }, b), "accuse")).toEqual([]);
    expect(said(input(a, b), input(b, a), "accuse")).toEqual(["order"]);
    expect(said(input(a), input(card("a", false, { x: "1" })), "accuse")).toEqual(["facts › x"]);
    expect(said(input(a), input({ ...a, readiness: "unverified" }), "accuse")).toEqual(["readiness"]);
    expect(said({ vulnerable: [{ toS: 141.14100000000002 }] }, { vulnerable: [{ toS: 141.141 }] }, "accuse")).toEqual(["toS"]);
  });
  it("撤卡:只许撤点了未证按钮的;多一张、改一个字都报", () => {
    expect(said(input(a, b), input(b), "drop")).toEqual([]);
    expect(said(input(a, b), input(a), "drop")).toEqual(["gone"]);
    expect(said(input(b), input(b, a), "drop")).toEqual(["new"]);
    expect(said(input(b), input(card("b", true, { x: "1" })), "drop")).toEqual(["facts › x"]);
  });
  it("页面自己的行:按行上带的按钮认", () => {
    const row = (proven: boolean) => ({ type: "p", tS: 3, unitName: "F", label: "x", accused: [button(proven)] });
    const page = (...rows: unknown[]): Surface => ({ "mistakes.zh": rows });
    expect(said(page(row(false)), page(), "drop")).toEqual([]);
    expect(said(page(row(true)), page(), "drop")).toEqual(["gone"]);
    const purges = (label: string, proven: boolean): Surface => ({
      "dispels.zh": { missedPurges: [{ tS: 3, label, accused: [button(proven)] }] },
    });
    const full = "驱散 X(击杀窗内)";
    expect(said(purges(full, false), purges("驱散 X", false), "drop")).toEqual([]);
    expect(said(purges(full, true), purges("驱散 X", true), "drop")).toEqual(["missedPurges › label"]);
    expect(said(purges(full, false), purges("驱散 Y", false), "drop")).toEqual(["missedPurges › label"]);
  });
  it("降级:该标的没标、不该标的标了,都报", () => {
    const marked = (c: object) => ({ ...c, readiness: "unverified" });
    expect(said(input(a, b), input(marked(a), b), "demote")).toEqual([]);
    expect(said(input(a, b), input(a, b), "demote")).toEqual(["readiness"]);
    expect(said(input(a, b), input(marked(a), marked(b)), "demote")).toEqual(["readiness"]);
  });
});
