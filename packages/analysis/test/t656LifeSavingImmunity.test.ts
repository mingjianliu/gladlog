import type { ICombatUnit } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import {
  hardCcLetsPress,
  stunLetsPress,
} from "../src/utils/cannotCastIntervals";
import { breakToolsFor } from "../src/utils/ccTargetState";
import {
  isLifeSavingImmunity,
  LIFE_SAVING_IMMUNITY_IDS,
  usableWhileStunned,
  usableWhileStunnedInJudgment,
} from "../src/utils/cooldowns";

// T656 (user ruling R214, 2026-12-09): the big life-saving immunities
// (Divine Shield, Ice Block, Aspect of the Turtle) never count as a way out
// of any control in a judgment line; the death readers and cc-avoidable keep
// the game's answer. Plus two fact fixes on ccTargetState's immunity route:
// Time Stop (an ALLY's stasis) is no breaker, and a hard control with no
// usable-while table lets no immunity be pressed.
const DIVINE_SHIELD = "642";
const ICE_BLOCK = "45438";
const TURTLE = "186265";
const ICEBOUND = "48792";
const TIME_STOP = "378441";
const BERSERKER_RAGE = "18499";
const BLINK = "1953";
const BOP = "1022";

const HOJ = "853"; // stun
const KIDNEY = "408"; // physical stun
const FEAR = "118699";

const STUN = 12;
const ROOT = 7;
const SILENCE = 9;
const INCAP = 14;
const POLYMORPH = 17;

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("T656 / R214 — the big life-saving immunities", () => {
  it("are exactly Divine Shield, Ice Block and Aspect of the Turtle", () => {
    expect([...LIFE_SAVING_IMMUNITY_IDS].sort()).toEqual(
      [DIVINE_SHIELD, ICE_BLOCK, TURTLE].sort(),
    );
    expect(isLifeSavingImmunity(ICEBOUND)).toBe(false);
  });

  it("the game lets Divine Shield / Ice Block through a stun; a judgment does not", () => {
    for (const id of [DIVINE_SHIELD, ICE_BLOCK]) {
      expect(usableWhileStunned(id), id).toBe(true);
      expect(usableWhileStunnedInJudgment(id), id).toBe(false);
    }
    // Icebound Fortitude stays a way through
    expect(usableWhileStunnedInJudgment(ICEBOUND)).toBe(true);
    // Blessing of Protection on oneself under a physical stun is untouched
    expect(usableWhileStunnedInJudgment(BOP, undefined, [KIDNEY])).toBe(true);
  });

  it("stunLetsPress: off by default, the game's answer for the death readers", () => {
    const iv = { spellId: HOJ, lockout: false };
    expect(stunLetsPress(iv, DIVINE_SHIELD, {})).toBe(false);
    expect(stunLetsPress(iv, ICE_BLOCK, { onSelf: true })).toBe(false);
    expect(stunLetsPress(iv, DIVINE_SHIELD, { lifeSavingCounts: true })).toBe(
      true,
    );
    expect(stunLetsPress(iv, ICEBOUND, {})).toBe(true);
  });

  it("hardCcLetsPress (the cheaper-defensive note under a fear): never one of them", () => {
    const iv = { spellId: FEAR, lockout: false };
    for (const id of [DIVINE_SHIELD, ICE_BLOCK, TURTLE])
      expect(hardCcLetsPress(iv, id), id).toBe(false);
  });
});

describe("T656 — ccTargetState breakToolsFor", () => {
  const target = (ids: string[]) =>
    ({
      id: "t",
      name: "t",
      spellCastEvents: ids.map((spellId) => ({ spellId })),
    }) as unknown as ICombatUnit;
  const kit = target([
    DIVINE_SHIELD,
    ICE_BLOCK,
    TURTLE,
    ICEBOUND,
    TIME_STOP,
    BERSERKER_RAGE,
    BLINK,
  ]);

  it("a stun: Icebound Fortitude and Blink break it, Divine Shield / Ice Block do not (R214)", () => {
    const tools = breakToolsFor(kit, STUN, true);
    expect(tools).toContain(ICEBOUND);
    expect(tools).toContain(BLINK);
    expect(tools).not.toContain(DIVINE_SHIELD);
    expect(tools).not.toContain(ICE_BLOCK);
  });

  it("a polymorph / incapacitate: no immunity is pressed through a hard control with no table (fact fix)", () => {
    expect(breakToolsFor(kit, POLYMORPH, true)).toEqual([]);
    // the designed breaker stays
    expect(breakToolsFor(kit, INCAP, true)).toEqual([BERSERKER_RAGE]);
  });

  it("a root: Time Stop (an ally's stasis) is no breaker (fact fix); the big three are not either (R214)", () => {
    const tools = breakToolsFor(kit, ROOT, false);
    expect(tools).toContain(BLINK);
    expect(tools).not.toContain(TIME_STOP);
    expect(tools).not.toContain(DIVINE_SHIELD);
    expect(tools).not.toContain(ICE_BLOCK);
  });

  it("a silence: Aspect of the Turtle's own mechanic immunity no longer counts (R214)", () => {
    expect(breakToolsFor(kit, SILENCE, false)).not.toContain(TURTLE);
  });
});
