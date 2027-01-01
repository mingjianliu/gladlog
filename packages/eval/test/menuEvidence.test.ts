import { renderEnemyCcDrTag } from "@gladlog/analysis/src/context/timelineSections/setup";
import { describe, expect, it } from "vitest";

import * as gates from "../src/quality/promptQualityCheck";

const roster = [
  '<unit id="1" name="Me" spec="Mage" role="log owner"/>',
  '<unit id="2" name="Other" spec="Paladin" role="enemy"/>',
];
const kick =
  "  - id=kick-eaten:1:10 type=kick-eaten t=10s units=Me/Other facts={t=10, interrupted=Heal, kick=Rebuke, source=Other, lockout=3.0";
const death = "0:14  [DEATH]   2(Paladin) died";
const silence = "0:11  [SILENCE]   1(Mage) ← Rebuke (by 2(Paladin)) | 2s";

describe("kick-eaten cross-line evidence", () => {
  it("keeps both sides' deaths through the outcome tail, bounded by the log end", () => {
    const run = (sec: number, end: number) =>
      gates.checkKickEatenLowInsideLockout([
        ...roster,
        "Game | Bracket: Rated Solo Shuffle | Result: Loss",
        death.replace("0:14", "0:11"),
        "0:" + sec + "  [DEATH]   1(Mage) died",
        "0:" + end + " [MATCH END] damp: 3%",
        kick +
          ", theirDeathUnit=Other, theirDeathT=11.9, ourDeathUnit=Me, ourDeathT=" +
          sec +
          "}",
      ]);
    expect(run(12, 12)).toEqual([]);
    expect(run(12, 11).join()).toContain("ourDeath");
    expect(run(18, 18).join()).toContain("ourDeath");
  });
  it.each(["our", "their"])(
    "checks %s death identity and second as a pair",
    (side) => {
      const check = gates.checkKickEatenLowInsideLockout;
      const unit = side === "our" ? "Me" : "Other";
      const event =
        side === "our" ? death.replace("2(Paladin)", "1(Mage)") : death;
      const row =
        kick + ", " + side + "DeathUnit=" + unit + ", " + side + "DeathT=14.7}";
      const run = (s: string) =>
        check([...roster, event, "0:16 [MATCH END] damp: 3%", s]);
      expect(run(row)).toEqual([]);
      for (const bad of [
        row.replace("14.7", "15"),
        row.replace(
          "Unit=" + unit,
          "Unit=" + (side === "our" ? "Other" : "Me"),
        ),
        kick + "}",
        row.replace(", " + side + "DeathT=14.7", ""),
      ]) {
        expect(run(bad).join()).toContain("Death");
        expect(run(bad.replace(" facts=", "  facts=")).join()).toMatch(
          /格式错误|Death/,
        );
      }
    },
  );
  it("checkKickEatenKickSilence checks the owner and the printed interval", () => {
    const run = (row: string, s = silence) =>
      gates.checkKickEatenKickSilence([...roster, s, row]);
    const ok = kick + ", kickSilence=2s}";
    expect(run(ok)).toEqual([]);
    expect(run(kick + "}").join()).toContain("no kickSilence");
    expect(run((kick + "}").replace("type=", "TYPE=")).join()).toContain(
      "格式错误",
    );
    expect(run(ok, silence.slice(5)).join()).toContain("格式错误");
    expect(run(ok.replace("Me/", "Other/")).join()).toContain("owner");
  });
});

const hoard =
  "  - id=cd-hoarded:1:1:10 type=cd-hoarded t=10s units=Me/Me facts={t=10, own=yes, crisisUnit=Me, ownerCc=Fear +0.0…+1.0s, ownerFreeS=2.0, attempted=pressed but rejected (not ready×1), attemptedAt=+2.4s, windowS=3.0}";
const movement =
  "    0:10–0:13 [Moderate burst] 1→2yd from Other — you moved 2 yd (span start→end), not all of it yourself: Death Grip pulled you at 0:11";
it.each([
  {
    name: "checkKickEatenCancelsCoverCastStopped",
    row: kick + ", yourCancels=1, baitedKicks=0}",
    context: [
      "0:09  [CAST STOPPED]   Fear — cast bar stopped after 0.5s; not kicked; no control, silence or knockback landed on you then",
    ],
    before: "yourCancels=1",
    after: "yourCancels=0",
    why: "yourCancels",
  },
  {
    name: "checkCdHoardedOwnerFree",
    row: hoard,
    context: [],
    before: "ownerFreeS=2",
    after: "ownerFreeS=4",
    why: "ownerFreeS",
  },
  {
    name: "checkCdHoardedAttemptInWindow",
    row: hoard,
    context: [],
    before: "+2.4",
    after: "+4.2",
    why: "attemptedAt",
  },
  {
    name: "checkStayedInForcedMove",
    row: movement,
    context: ["0:11  [GRIP]   1(Mage) ← Death Grip (by 2(Paladin))"],
    before: "at 0:11",
    after: "at 0:14",
    why: "outside the span",
  },
  {
    name: "checkBacklashDispelWasPressed",
    row: "  - id=backlash-dispel:1:11 type=backlash-dispel t=11s units=Me facts={t=11, target=Me, debuff=Haunt}",
    context: [
      "0:11  [CLEANSE]   1(Mage) dispelled Haunt off 1(Mage) (Cleanse)",
    ],
    before: "Haunt",
    after: "Fear",
    why: "驱散",
  },
] as const)(
  "$name preserves an alarm through layout changes",
  ({ name, row, context, before, after, why }) => {
    const run = (l: string) => gates[name]([...roster, ...context, l]);
    expect(run(row)).toEqual([]);
    const bad = row.replace(before, after);
    expect(run(bad).join()).toContain(why);
    const drift =
      bad === row ? row : bad.replace("type=", "type = ").replace("0:10–", "–");
    expect(run(drift).join()).toContain(name);
    expect(run(drift).join()).toContain("格式错误");
  },
);

describe("checkSyncWindowLockLength compares visible evidence for later locks", () => {
  const facts =
    "t=10, windowEndT=13, healer=Other, cc=Fear, dr=Full, durationS=3, readyCds=Avatar (yours), alsoHeldAt=14, alsoHeldSetupBy=14: you, ownerFollowUpCc=Hex +1.0s (2s), enteredNextLock=Avatar at 14 in the 14–16 lock (Hex), pressedAfter=Avatar +1.0s, endedBy=damage — breaking hit: Hit (you)";
  const run = (
    f: string,
    press = true,
    cast = "0:14  [YOU] [CD] Avatar",
    actor = "1(Mage)",
    marker = "",
  ) =>
    gates.checkSyncWindowLockLength([
      ...roster,
      "0:10  [CC ON ENEMY]  2(HPaladin) ← Fear (by 1(Mage))" +
        marker +
        " (3s) [DR: Disorient Full] | broken by " +
        actor +
        " Hit",
      "0:14  [CC ON ENEMY]  2(HPaladin) ← Hex (by 1(Mage)) (2s) [DR: Incapacitate Full]",
      ...(press ? cast.split("\n") : []),
      "  - id=missed-sync-window:2:1:10 type=missed-sync-window t=10s units=Other facts={" +
        f +
        "}",
    ]);
  it("reads the producer's charm marker without losing the duration", () => {
    const check = (x: string) => run(facts, true, undefined, undefined, x);
    expect(check(" [from its own team, while charmed]")).toEqual([]);
    expect(check(" [other]").join()).toContain("invalid enemy CC");
  });
  it("compares explicit summon owners and kinds, retaining the spell for opaque summon names", () => {
    const check = (who: string, spell = "Hit") =>
      run(
        facts.replace("Hit (you)", spell + " (" + who + ")"),
        true,
        undefined,
        "1(Mage)'s pet's",
      );
    expect(check("Critter")).toEqual([]);
    expect(check("Me's pet")).toEqual([]);
    for (const bad of ["Other's pet", "Me's totem", "Other", "you"])
      expect(check(bad).join()).toContain("endedBy");
    expect(check("Critter", "Miss").join()).toContain("endedBy");
  });
  it("checks the SUCCESS second, allowing a bounded bar that started inside the lock", () => {
    const check = (sec: number, printed = sec) =>
      run(
        facts
          .replaceAll("Avatar", "Arcane Surge")
          .replace(" at 14", " at " + sec)
          .replace(/, pressedAfter=.*?, endedBy/, ", endedBy"),
        true,
        "0:" + printed + "  [YOU] [CD] Arcane Surge",
      );
    expect(check(18)).toEqual([]);
    expect(check(18, 19).join()).toContain("enteredNextLock");
    expect(check(29).join()).toContain("enteredNextLock");
  });
  it("compares a cooldown's replacement even with a later base press", () => {
    const check = (sec: number) =>
      run(
        facts.replaceAll("Avatar", "The Hunt"),
        true,
        "0:" + sec + "  [YOU] [CD] Predator's Wake\n0:42  [YOU] [CD] The Hunt",
      );
    expect(check(14)).toEqual([]);
    expect(check(17).join()).toContain("enteredNextLock");
  });
  it("does not derive precise timings or non-use from missing rows", () => {
    expect(run(facts)).toEqual([]);
    expect(run(facts.replace("Avatar +1.0s", "Avatar +1.4s"))).toEqual([]);
    expect(run(facts, false)).toEqual([]);
  });
  it.each([
    ["alsoHeldAt", "alsoHeldAt=14", "alsoHeldAt=20"],
    ["alsoHeldSetupBy", "14: you", "14: you (Fear)"],
    ["ownerFollowUpCc", "Hex +1.0s", "Hex +3.0s"],
    ["enteredNextLock", "14–16", "14–26"],
    ["pressedAfter", "Avatar +1.0s", "Avatar +3.0s"],
    ["endedBy", "Hit (you)", "Hit (Other)"],
  ])("%s must agree with the timeline", (key, before, after) => {
    const bad = facts.replace(before, after);
    expect(
      run(
        key === "alsoHeldAt" ? bad.replace("14: you", "20: you") : bad,
      ).join(),
    ).toContain(key);
  });
});

it("checks the opener's printed DR tier only and counts omitted tiers", () => {
  const row =
    "  - id=missed-sync-window:2:1:10 type=missed-sync-window t=10s units=Other facts={t=10, windowEndT=15, healer=Other, cc=Fear→Hex, dr=Half, durationS=5, readyCds=Avatar (yours)}";
  const start = "0:10  [CC ON ENEMY]  2(HPaladin) ← Fear (by 1(Mage)) (3s)";
  const second =
    "0:13  [CC ON ENEMY]  2(HPaladin) ← Hex (by 1(Mage)) (2s) [DR: Incapacitate Full]";
  const check = gates.checkSyncWindowLockLength;
  const tag = renderEnemyCcDrTag("Disorient", "Half");
  expect(check([...roster, row, start + tag, second])).toEqual([]);
  expect(
    check([
      ...roster,
      row.replace("dr=Half", "dr=Full"),
      start + tag,
      second,
    ]).join(),
  ).toContain("dr=");
  const counts: unknown[] = [];
  expect(
    check([...roster, row, start, second], (c) => counts.push(c.unjudged)),
  ).toEqual([]);
  expect(counts).toEqual([{ "opening control has no printed DR tier": 1 }]);
  expect(
    check([
      ...roster,
      row.replace("durationS=5", "durationS=9"),
      start,
      second,
    ]).join(),
  ).toContain("durationS");
});

it("checks whole-round timing and preserves an explicit anonymous owner only", () => {
  const row =
    "  - id=cd-waste:1:2 type=cd-waste t=whole-round units= facts={spell=Ice Block, unit=}";
  const owner = roster[0]!.replace('name="Me"', 'name=""');
  const run = gates.checkCdWasteReadScope;
  expect(run([owner, row])).toEqual([]);
  expect(run([owner, row.replace("whole-round", "0.0s")]).join()).toContain(
    "invalid t",
  );
  expect(run([row]).join()).toContain("unit missing");
  expect(
    run([owner, roster[1]!.replace("enemy", "log owner"), row]).join(),
  ).toContain("ambiguous");
  expect(run([owner.replace('name=""', ""), row]).join()).toContain("格式错误");
});
