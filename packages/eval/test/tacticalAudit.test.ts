import type { CandidateEvent } from "@gladlog/analysis/src/analysis/types";
import { describe, expect, it } from "vitest";

import {
  type Action,
  auditTactics,
  type Evidence,
} from "../src/quality/tacticalAudit";

const action = (
  at: number,
  kind: string,
  id: string,
  name: string,
  src = "self",
  dst = "ally",
): Action => ({ at, line: at, kind: "SPELL_" + kind, id, name, src, dst });
const setup = (
  type: CandidateEvent["type"],
  facts: Record<string, string> = {},
  id = type + ":ally:10",
): CandidateEvent => ({ id, type, t: 10, unitNames: [], facts });
function audit(
  event: CandidateEvent,
  explanation: string,
  actions: Action[],
  input: Partial<Evidence> = {},
) {
  return auditTactics(
    {
      owner: "self",
      enemies: new Set(["enemy"]),
      actions,
      controls: [],
      forbidden: () => false,
      ...input,
    },
    [event],
    [
      {
        title: "Test",
        category: "test",
        explanation,
        severity: "low",
        eventIds: [event.id],
      },
    ],
  )[0];
}
const control = { from: 8000, to: 9500, id: "cc", blocks: () => true };
const failed = {
  ...action(9200, "CAST_FAILED", "d", "Wall"),
  controlRejected: true,
};
const death = setup("death", {}, "death:self:10");
const chain = setup("death-setup", {
  kind: "healer-locked",
  deathT: "12",
  chainFrom: "8.0",
  cc: "Fear",
});

describe("review leads only", () => {
  it("checks target eligibility immediately before control, not the caster at death", () => {
    const rows = [
      action(6000, "AURA_APPLIED", "25771", "Forbearance", "ally"),
      action(8000, "AURA_APPLIED", "cc", "Stun", "enemy", "self"),
    ];
    const test = (who: string) =>
      audit(chain, "Press Blessing of Protection before the stun.", rows, {
        controls: [control],
        forbidden: (id, dst, t) => id === "1022" && dst === who && t === 7999,
      });
    expect(test("ally").signals[0].lane).toBe("eligibility");
    expect(test("self").status).toBe("unassessed");
  });
  it("requires consumption of the instant effect and honors negation", () => {
    const rows = [
      action(5100, "CAST_SUCCESS", "8936", "Regrowth"),
      action(5101, "AURA_REMOVED", "69369", "Proc", "self", "self"),
    ];
    const text = "Stand still for instant Regrowth.";
    expect(audit(chain, text, rows).signals[0].reason).toBe("instant-movement");
    expect(audit(chain, text, rows.slice(0, 1)).signals).toEqual([]);
    expect(audit(chain, "Don't " + text, rows).signals).toEqual([]);
  });
  it("checks both ends of observed protection against the actual incoming cast", () => {
    const test = (off: number) =>
      audit(chain, "Use Fade when he starts casting Fear.", [
        action(1000, "AURA_APPLIED", "408558", "Phase", "self", "self"),
        action(off, "AURA_REMOVED", "408558", "Phase", "self", "self"),
        action(8800, "CAST_START", "5782", "Fear", "enemy"),
        action(10000, "AURA_APPLIED", "118699", "Fear", "enemy", "self"),
      ]);
    expect(test(2000).signals[0].lane).toBe("window");
    expect(test(2400).signals).toEqual([]);
  });
  it("scans forward from a healing gap, excludes a refusal at its end", () => {
    const test = (at: number) =>
      audit(
        setup("healing-gap", { durationS: "1" }),
        "Free of CC",
        [{ ...failed, at }],
        { controls: [{ ...control, to: 12000 }] },
      );
    expect(test(10057).signals[0].reason).toBe("control-crosses-start");
    expect(test(11000).signals).toEqual([]);
  });
  it("requires the same player's matching attempt, release and actual success", () => {
    const test = (src: string, id: string, blocks = true) =>
      audit(
        death,
        "Use Wall as soon as you're free.",
        [failed, action(9650, "CAST_SUCCESS", id, "Wall", src)],
        { controls: [{ ...control, blocks: () => blocks }] },
      );
    expect(test("self", "d").signals[0].lane).toBe("response");
    expect(test("ally", "d").signals).toEqual([]);
    expect(test("self", "other").signals).toEqual([]);
    expect(test("self", "d", false).signals).toEqual([]);
  });
  it("does not backdate a cue or include the release boundary", () => {
    const test = (at: number) =>
      audit(
        setup("cd-waste", { spell: "Wall" }, "cd-waste:self:d"),
        "Use Wall when Burst starts, before the stun.",
        [action(at, "CAST_SUCCESS", "b", "Burst", "enemy"), failed],
        { controls: [control] },
      );
    expect(test(9000).signals[0].lane).toBe("knowledge");
    expect(test(9500).signals).toEqual([]);
    expect(test(7999).signals).toEqual([]);
  });
  it("checks when Mind Control started, not just when it landed", () => {
    const test = (at: number) =>
      audit(chain, "Before you fly, check for charm.", [
        action(5000, "CAST_SUCCESS", "f", "Deep Breath"),
        action(at, "CAST_START", "605", "Mind Control", "enemy"),
        action(7000, "AURA_APPLIED", "605", "Mind Control", "enemy", "healer"),
        action(7100, "AURA_APPLIED", "372245", "Terror", "self", "healer"),
      ]);
    expect(test(5600).signals[0].lane).toBe("knowledge");
    expect(test(4900).signals).toEqual([]);
  });
  it("requires returned damage and does not flag an explicit reflection", () => {
    const test = (dst: string, extra = "") =>
      audit(setup("death"), "Kick Ray of Frost. " + extra, [
        {
          ...action(8500, "MISSED", "ray", "Ray of Frost", "enemy"),
          miss: "REFLECT",
        },
        action(8900, "PERIODIC_DAMAGE", "ray", "Ray of Frost", "enemy", dst),
      ]);
    expect(test("enemy").signals[0].lane).toBe("effect");
    expect(test("ally").signals).toEqual([]);
    expect(test("enemy", "Unless reflected.").signals).toEqual([]);
  });
  it("distinguishes locking a channel from losing just one tick", () => {
    const test = (text: string) =>
      audit(
        setup("kick-eaten", {
          phase: "channel",
          lockout: "3",
          lockedSchool: "Nature",
        }),
        text,
        [action(10000, "INTERRUPT", "i", "Kick", "enemy", "self")],
      );
    expect(
      test("It costs a tick instead of the school.").signals[0].reason,
    ).toBe("channel-still-locked");
    expect(test("A kick still locks Nature.").signals).toEqual([]);
  });
  it("keeps secondary heals distinct from primary cast selection", () => {
    const test = (dst: string) =>
      audit(setup("death"), "After their Shield you cast Heal, then ran.", [
        action(6000, "CAST_SUCCESS", "h", "Heal", "self", dst),
        action(6500, "CAST_SUCCESS", "s", "Shield", "ally"),
        action(7000, "HEAL", "h", "Heal"),
      ]);
    expect(test("other").signals[0].reason).toBe(
      "secondary-heal-not-targeted-press",
    );
    expect(test("ally").signals).toEqual([]);
  });
  it("checks cast time without denying overlap", () => {
    const enteredNextLock = "Volley at 8 in the 10–12 lock (Hex)";
    const test = (at: number) =>
      audit(setup("missed-sync-window", { enteredNextLock }), enteredNextLock, [
        action(at, "CAST_SUCCESS", "s", "Volley"),
      ]);
    expect(test(8999).signals[0].reason).toBe("activation-before-window");
    expect(test(10000).signals).toEqual([]);
  });
  it("does not silently accept ambiguous or missing citations", () => {
    const c = {
      owner: "self",
      enemies: new Set<string>(),
      actions: [],
      controls: [],
      forbidden: () => false,
    };
    expect(() => auditTactics(c, [death, death], [])).toThrow("Ambiguous");
    expect(() =>
      auditTactics(
        c,
        [],
        [
          {
            eventIds: ["absent"],
            title: "",
            explanation: "",
            severity: "low",
            category: "",
          },
        ],
      ),
    ).toThrow("Missing");
  });
});

it("does not tie a separate inventory sentence to an unspecified external", () => {
  const rows = [
    action(6000, "AURA_APPLIED", "25771", "Forbearance", "ally"),
    action(8000, "AURA_APPLIED", "cc", "Stun", "enemy", "self"),
  ];
  const check = (s: string) =>
    audit(chain, s, rows, { controls: [control], forbidden: () => true });
  expect(
    check(
      "Blessing of Protection was blocked. Use an external before the stun.",
    ).signals,
  ).toEqual([]);
  expect(
    check("Don't use Blessing of Protection before the stun.").signals,
  ).toEqual([]);
  expect(
    check("If you can't, press an external first: Blessing of Protection.")
      .signals,
  ).toHaveLength(1);
});
it("treats inventory-only windows as missing evidence, not a contradiction", () => {
  const r = audit(
    setup("cd-waste"),
    "You were interrupted in both crises.",
    [],
  );
  expect(r.missingAnchors).toEqual(["crisis-windows"]);
  expect(r.status).toBe("unassessed");
});
it("separates a triggered heal from the claimed global", () => {
  const test = (rows: Action[]) =>
    audit(
      setup("external-unused", {}, "external-unused:self:ally:10"),
      "You spent your globals on Spark.",
      rows,
    );
  const heal = action(9500, "HEAL", "1", "Spark");
  expect(test([heal]).signals[0].reason).toBe("heal-without-press");
  expect(
    test([action(9400, "CAST_SUCCESS", "1", "Spark"), heal]).signals,
  ).toEqual([]);
});
it("checks that the refusal happened before rather than after the crisis", () => {
  const e = setup("cd-hoarded", { readyCds: "防御技能" });
  e.factParts = { readyCds: { kind: "names", params: { items: ["Wall"] } } };
  const test = (at: number) =>
    audit(e, "The later attempt ran into control.", [{ ...failed, at }], {
      controls: [{ ...control, to: 11000 }],
    });
  expect(test(9200).signals[0].reason).toBe("attempts-before-crisis");
  expect(test(10100).signals).toEqual([]);
});
it("does not move observed burst earlier than the player's action", () => {
  const test = (at: number) =>
    audit(
      death,
      "You pressed Power into Burst. Save Power for after their go.",
      [
        action(8000, "CAST_SUCCESS", "p", "Power"),
        action(at, "CAST_SUCCESS", "b", "Burst", "enemy"),
      ],
    );
  expect(test(9000).signals[0].reason).toBe("offense-before-cue");
  expect(test(7000).signals).toEqual([]);
});

it("uses the producer's floored tenth, retaining both blocked options", () => {
  const rows = [
    action(6000, "AURA_APPLIED", "25771", "Forbearance", "ally"),
    action(8099, "AURA_APPLIED", "cc", "Stun", "enemy", "self"),
  ];
  const result = audit(
    chain,
    "Use Blessing of Protection or Lay on Hands before the stun.",
    rows,
    {
      controls: [{ ...control, from: 8099 }],
      forbidden: (_id, dst, t) => dst === "ally" && t === 8098,
    },
  );
  expect(result.signals).toHaveLength(2);
});
it("does not conflate partial spell names or attribute another player's refusal", () => {
  const e = setup("cd-hoarded", { readyCds: "Wall" });
  e.factParts = { readyCds: { kind: "names", params: { items: ["Greater Wall", "Ward"] } } };
  expect(
    audit(
      e,
      "The later attempt ran into control.",
      [failed, { ...failed, name: "Ward", src: "ally" }],
      { controls: [control] },
    ).signals,
  ).toEqual([]);
});

it("retains the same control and success evidence even if the phrasing is unsupported", () => {
  const rows = [failed, action(9650, "CAST_SUCCESS", "d", "Wall")];
  const review = audit(death, "Use Wall as soon as you are free.", rows, {
    controls: [control],
  });
  const neutral = audit(death, "Wall was used.", rows, { controls: [control] });
  expect(review.signals).toHaveLength(1);
  expect(neutral.status).toBe("unassessed");
  expect(neutral.observations).toEqual(review.observations);
  expect(neutral.observations[0].witnesses).toEqual(rows);
});
