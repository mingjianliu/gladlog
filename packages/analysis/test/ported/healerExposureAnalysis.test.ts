/* eslint-disable @typescript-eslint/no-explicit-any */
import { CombatUnitReaction, CombatUnitSpec, LogEvent } from '@gladlog/parser-compat';

import * as drAnalysis from '../../src/utils/drAnalysis';
import {
  analyzeHealerExposureAtBurst,
  buildHealerCCReceivedEvents,
  controlNeedsUnitTarget,
  formatEnemyCCKitHeader,
  formatHealerCCReceivedForContext,
  formatHealerExposureEntries,
  healerInCombatFromMs,
} from '../../src/utils/healerExposureAnalysis';
import { makeAdvancedAction, makeAuraEvent, makeDamageEvent, makeSpellCastEvent, makeUnit } from './testHelpers';

const MATCH_START = 1_000_000;

// T211: `formatHealerExposureForContext` had no production caller and is
// gone; these tests read the two formatters the prompt builder calls.
const exposureLines = (x: Parameters<typeof formatHealerExposureEntries>[0]) => [
  ...formatEnemyCCKitHeader(x),
  ...formatHealerExposureEntries(x).map((e) => e.line),
];

describe('healerExposureAnalysis — exposure calculation', () => {
  it('returns empty when no burst windows provided', () => {
    const res = analyzeHealerExposureAtBurst(
      [],
      [],
      makeUnit('h'),
      { trinketUseTimes: [], ccInstances: [] } as any,
      [],
      '1505',
      MATCH_START,
    );
    expect(res).toHaveLength(0);
  });

  it('labels Safe when threats are beyond 40 yards (B26)', () => {
    const healer = makeUnit('h', {
      advancedActions: [makeAdvancedAction(MATCH_START, 0, 0)], // at (0,0)
    });
    (healer.advancedActions[0] as any).advancedActorId = 'h';
    const enemy = makeUnit('e', {
      spec: CombatUnitSpec.Mage_Frost,
      advancedActions: [makeAdvancedAction(MATCH_START, 50, 0)], // at (50,0) -> 50 yards
    });
    (enemy.advancedActions[0] as any).advancedActorId = 'e';
    const windows = [{ fromSeconds: 0, dangerLabel: 'High' }] as any;

    const res = analyzeHealerExposureAtBurst(
      windows,
      [enemy],
      healer,
      { trinketUseTimes: [], ccInstances: [] } as any,
      [],
      '1505',
      MATCH_START,
    );
    expect(res).toHaveLength(0); // No threats within range
  });

  it('skips when healer position is missing (B45)', () => {
    const healer = makeUnit('h', { advancedActions: [] });
    const windows = [{ fromSeconds: 0 }] as any;
    const res = analyzeHealerExposureAtBurst(
      windows,
      [],
      healer,
      { trinketUseTimes: [], ccInstances: [] } as any,
      [],
      '1505',
      MATCH_START,
    );
    expect(res).toHaveLength(0);
  });

  it('skips when enemy position is missing (B46)', () => {
    const healer = makeUnit('h', { advancedActions: [makeAdvancedAction(MATCH_START, 0, 0)] });
    (healer.advancedActions[0] as any).advancedActorId = 'h';
    const enemy = makeUnit('e', { advancedActions: [] });
    const windows = [{ fromSeconds: 0 }] as any;
    const res = analyzeHealerExposureAtBurst(
      windows,
      [enemy],
      healer,
      { trinketUseTimes: [], ccInstances: [] } as any,
      [],
      '1505',
      MATCH_START,
    );
    expect(res).toHaveLength(0);
  });

  it('labels Critical when healer has no trinket and Full DR threat is in LoS', () => {
    const healer = makeUnit('h', {
      advancedActions: [makeAdvancedAction(MATCH_START, 0, 0)],
    });
    (healer.advancedActions[0] as any).advancedActorId = 'h';
    const enemy = makeUnit('e', {
      name: 'Mage',
      spec: CombatUnitSpec.Mage_Frost,
      advancedActions: [makeAdvancedAction(MATCH_START, 10, 0)],
    });
    (enemy.advancedActions[0] as any).advancedActorId = 'e';
    const windows = [{ fromSeconds: 0, dangerLabel: 'High' }] as any;
    const healerCCSummary: any = {
      trinketType: 'Gladiator',
      trinketUseTimes: [0], // Used at t=0
      trinketCooldownSeconds: 120,
      ccInstances: [],
    };

    const res = analyzeHealerExposureAtBurst(windows, [enemy], healer, healerCCSummary, [], '1505', MATCH_START);
    expect(res[0].exposureLabel).toBe('Critical');
    expect(res[0].trinketState).toBe('on_cooldown');
  });

  it.each(['215769', '27827'])('施法者的救赎之魂 %s 只在形态内排除其控制威胁', (id) => {
    const at = (who: string, x: number) => [1, 2, 3].map((t) => ({
      ...makeAdvancedAction(MATCH_START + t * 1000, x, 0), advancedActorId: who,
    }));
    const healer = makeUnit('h', { advancedActions: at('h', 0) });
    const priest = makeUnit('p', {
      name: 'Priest', spec: CombatUnitSpec.Priest_Holy, advancedActions: at('p', 4),
      auraEvents: [
        makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, id, MATCH_START + 2000, 'p', 'p', 'BUFF'),
        makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, id, MATCH_START + 3000, 'p', 'p', 'BUFF'),
      ],
    });
    const mage = makeUnit('m', { name: 'Mage', spec: CombatUnitSpec.Mage_Frost, advancedActions: at('m', 5) });
    const combat = { startTime: MATCH_START, endTime: MATCH_START + 6000, units: { p: priest, h: healer, m: mage } } as any;
    const lines = [1, 2, 3].map((fromSeconds) => exposureLines(analyzeHealerExposureAtBurst(
      [{ fromSeconds, dangerLabel: 'High' }] as any, [priest, mage], healer,
      { trinketUseTimes: [], ccInstances: [] } as any, [], '1505', MATCH_START,
      [healer, priest, mage], combat,
    )).join(' '));
    expect(lines.map((line) => line.includes('Priest'))).toEqual([true, false, true]);
    expect(lines.every((line) => line.includes('Mage'))).toBe(true);
  });

  it('labels Exposed with Full DR threat formatting (B47)', () => {
    const healer = makeUnit('h', { advancedActions: [makeAdvancedAction(MATCH_START, 0, 0)] });
    (healer.advancedActions[0] as any).advancedActorId = 'h';
    const enemy = makeUnit('e', {
      name: 'Mage',
      spec: CombatUnitSpec.Mage_Frost,
      advancedActions: [makeAdvancedAction(MATCH_START, 10, 0)],
    });
    (enemy.advancedActions[0] as any).advancedActorId = 'e';
    const windows = [{ fromSeconds: 0, dangerLabel: 'High' }] as any;
    const healerCCSummary: any = {
      trinketType: 'Gladiator',
      trinketUseTimes: [], // Trinket available
      trinketCooldownSeconds: 120,
      ccInstances: [],
    };
    const res = analyzeHealerExposureAtBurst(windows, [enemy], healer, healerCCSummary, [], '1505', MATCH_START);
    expect(res[0].exposureLabel).toBe('Exposed');

    const lines = exposureLines(res);
    expect(lines.join('\n')).toContain('Full-DR CC in LoS; healer trinket up');
    expect(lines.join('\n')).not.toContain('sole CC counter');
  });

  it('handles passive trinkets (Relentless/Adaptation)', () => {
    const healer = makeUnit('h', { advancedActions: [makeAdvancedAction(MATCH_START, 0, 0)] });
    (healer.advancedActions[0] as any).advancedActorId = 'h';
    const enemy = makeUnit('e', {
      spec: CombatUnitSpec.Mage_Frost,
      advancedActions: [makeAdvancedAction(MATCH_START, 10, 0)],
    });
    (enemy.advancedActions[0] as any).advancedActorId = 'e';
    const windows = [{ fromSeconds: 0 }] as any;
    const summary: any = { trinketType: 'Relentless', ccInstances: [] };

    const res = analyzeHealerExposureAtBurst(windows, [enemy], healer, summary, [], '1505', MATCH_START);
    expect(res[0].trinketState).toBe('passive');
  });

  it('labels Pressured when only 50% DR threats in LoS and trinket available', () => {
    const healer = makeUnit('h', { advancedActions: [makeAdvancedAction(MATCH_START, 0, 0)] });
    (healer.advancedActions[0] as any).advancedActorId = 'h';
    const enemy = makeUnit('e', {
      name: 'Mage',
      spec: CombatUnitSpec.Mage_Frost,
      advancedActions: [makeAdvancedAction(MATCH_START, 10, 0)],
    });
    (enemy.advancedActions[0] as any).advancedActorId = 'e';
    const windows = [{ fromSeconds: 0 }] as any;
    const healerCCSummary: any = {
      trinketType: 'Gladiator',
      trinketUseTimes: [],
      trinketCooldownSeconds: 120,
      ccInstances: [
        // Recently Poly'd: ended 15 s before the window (fact6 F20: a gap of
        // exactly the reset window resets — `getDRLevel`, ≥)
        { atSeconds: -19, durationSeconds: 4, spellId: '118', drInfo: { category: 'Incapacitate' } },
      ],
    };

    const res = analyzeHealerExposureAtBurst(windows, [enemy], healer, healerCCSummary, [], '1505', MATCH_START);
    expect(res[0].exposureLabel).toBe('Pressured');
  });

  it('skips enemies who are currently in CC (B44)', () => {
    const healer = makeUnit('h', { advancedActions: [makeAdvancedAction(MATCH_START, 0, 0)] });
    (healer.advancedActions[0] as any).advancedActorId = 'h';
    const enemy = makeUnit('e', {
      spec: CombatUnitSpec.Mage_Frost,
      advancedActions: [makeAdvancedAction(MATCH_START, 10, 0)],
      auraEvents: [
        makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, '853', MATCH_START - 2000, 'h', 'e'), // HoJ applied
        makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, '853', MATCH_START - 1000, 'h', 'e'), // HoJ removed - enemy now free
      ],
    });
    (enemy.advancedActions[0] as any).advancedActorId = 'e';
    const windows = [{ fromSeconds: 0 }] as any;
    const res = analyzeHealerExposureAtBurst(
      windows,
      [enemy],
      healer,
      { trinketUseTimes: [], ccInstances: [] } as any,
      [],
      '1505',
      MATCH_START,
    );
    expect(res).toHaveLength(1); // Enemy is now free and threatens
  });

  it('uses observed CC history from other teammates (B49)', () => {
    const healer = makeUnit('h', { advancedActions: [makeAdvancedAction(MATCH_START, 0, 0)] });
    (healer.advancedActions[0] as any).advancedActorId = 'h';
    const enemy = makeUnit('e', {
      name: 'E1',
      spec: CombatUnitSpec.Warrior_Arms,
      advancedActions: [makeAdvancedAction(MATCH_START, 10, 0)],
    });
    (enemy.advancedActions[0] as any).advancedActorId = 'e';
    const windows = [{ fromSeconds: 0 }] as any;

    // Observed CC: Mage (enemy) cast Polymorph on a teammate
    const friendCCSummary: any = {
      ccInstances: [
        // keyed by the source PLAYER id (pets-summons F-PS3), not its name
        { sourceName: 'E1', sourceId: 'e', spellId: '118', spellName: 'Polymorph' }, // Incapacitate category
      ],
    };

    const res = analyzeHealerExposureAtBurst(
      windows,
      [enemy],
      healer,
      { trinketUseTimes: [], ccInstances: [] } as any,
      [friendCCSummary],
      '1505',
      MATCH_START,
    );
    expect(res[0].threats[0].ccSpellName).toBe('Polymorph');
    expect(res[0].threats[0].ccCategory).toBe('Incapacitate');
  });

  it('fact8 D25: every ready control that reaches is listed, not one per DR family', () => {
    const healer = makeUnit('h', { advancedActions: [makeAdvancedAction(MATCH_START, 0, 0)] });
    (healer.advancedActions[0] as any).advancedActorId = 'h';
    const enemy = makeUnit('e', {
      name: 'E1',
      spec: CombatUnitSpec.Warrior_Arms,
      advancedActions: [makeAdvancedAction(MATCH_START, 5, 0)],
    });
    (enemy.advancedActions[0] as any).advancedActorId = 'e';
    const res = analyzeHealerExposureAtBurst(
      [{ fromSeconds: 0 }] as any,
      [enemy],
      healer,
      { trinketUseTimes: [], ccInstances: [] } as any,
      [
        {
          ccInstances: [
            { sourceName: 'E1', sourceId: 'e', spellId: '132168', spellName: 'Shockwave' },
            { sourceName: 'E1', sourceId: 'e', spellId: '107570', spellName: 'Storm Bolt' },
          ],
        } as any,
      ],
      '1505',
      MATCH_START,
    );
    expect(res[0].threats.map((t) => t.ccSpellName)).toEqual(['Shockwave', 'Storm Bolt']);
    expect(res[0].threats.map((t) => t.ccCategory)).toEqual(['Stun', 'Stun']);
  });

  it('fact2: an enemy control on cooldown at the window is no threat; off cooldown it is', () => {
    const healer = makeUnit('h', {
      advancedActions: [makeAdvancedAction(MATCH_START + 6_000, 0, 0), makeAdvancedAction(MATCH_START + 62_000, 0, 0)],
    });
    for (const a of healer.advancedActions) (a as any).advancedActorId = 'h';
    const enemy = makeUnit('e', {
      name: 'E1',
      spec: CombatUnitSpec.Druid_Feral,
      info: { talents: [], pvpTalents: [] },
      // Mighty Bash (60 s) pressed at 0:02
      spellCastEvents: [makeSpellCastEvent('5211', MATCH_START + 2_000, 'x', 'X', 'e', 'E1')],
      advancedActions: [makeAdvancedAction(MATCH_START + 6_000, 5, 0), makeAdvancedAction(MATCH_START + 62_000, 5, 0)],
    });
    for (const a of enemy.advancedActions) (a as any).advancedActorId = 'e';
    const friendCCSummary: any = {
      ccInstances: [{ sourceName: 'E1', sourceId: 'e', spellId: '5211', spellName: 'Mighty Bash' }],
    };
    const run = (fromSeconds: number) =>
      analyzeHealerExposureAtBurst(
        [{ fromSeconds }] as any,
        [enemy],
        healer,
        { trinketUseTimes: [], ccInstances: [] } as any,
        [friendCCSummary],
        '1505',
        MATCH_START,
      );
    // 0:06 — four seconds into a 60 s cooldown
    expect(run(6).flatMap((r) => r.threats.map((t) => t.ccSpellName))).toEqual([]);
    // 1:02 — back
    expect(run(62).flatMap((r) => r.threats.map((t) => t.ccSpellName))).toEqual(['Mighty Bash']);
  });

  it('fact7 D63: a landing with no press row spends the control (Intimidation 24394, the press 474421 logged only later)', () => {
    const healer = makeUnit('h', {
      advancedActions: [makeAdvancedAction(MATCH_START + 12_000, 0, 0), makeAdvancedAction(MATCH_START + 69_000, 0, 0)],
      auraEvents: [
        {
          spellId: '24394',
          spellName: 'Intimidation',
          srcUnitId: 'e',
          destUnitId: 'h',
          auraType: 'DEBUFF',
          logLine: { event: LogEvent.SPELL_AURA_APPLIED, timestamp: MATCH_START + 8_041 },
        } as any,
      ],
    });
    for (const a of healer.advancedActions) (a as any).advancedActorId = 'h';
    const enemy = makeUnit('e', {
      name: 'E1',
      spec: CombatUnitSpec.Hunter_Marksmanship,
      info: { talents: [], pvpTalents: [] },
      spellCastEvents: [makeSpellCastEvent('474421', MATCH_START + 69_307, 'x', 'X', 'e', 'E1')],
      advancedActions: [makeAdvancedAction(MATCH_START + 12_000, 5, 0), makeAdvancedAction(MATCH_START + 69_000, 5, 0)],
    });
    for (const a of enemy.advancedActions) (a as any).advancedActorId = 'e';
    const friendCCSummary: any = {
      ccInstances: [{ sourceName: 'E1', sourceId: 'e', spellId: '24394', spellName: 'Intimidation' }],
    };
    const run = (fromSeconds: number) =>
      analyzeHealerExposureAtBurst(
        [{ fromSeconds }] as any,
        [enemy],
        healer,
        { trinketUseTimes: [], ccInstances: [] } as any,
        [friendCCSummary],
        '1505',
        MATCH_START,
        [healer, enemy],
      ).flatMap((r) => r.threats.map((t) => t.ccSpellName));
    expect(run(12)).toEqual([]);
    expect(run(69)).toEqual(['Intimidation']);
  });

  it('codex 01-1: a walker-in on Ring of Frost 8 s after the press is that press, not a new one', () => {
    const healer = makeUnit('h', {
      advancedActions: [makeAdvancedAction(MATCH_START + 12_000, 0, 0), makeAdvancedAction(MATCH_START + 46_000, 0, 0)],
      auraEvents: [
        {
          spellId: '82691',
          spellName: 'Ring of Frost',
          srcUnitId: 'e',
          destUnitId: 'h',
          auraType: 'DEBUFF',
          logLine: { event: LogEvent.SPELL_AURA_APPLIED, timestamp: MATCH_START + 8_000 },
        } as any,
      ],
    });
    for (const a of healer.advancedActions) (a as any).advancedActorId = 'h';
    const enemy = makeUnit('e', {
      name: 'E1',
      spec: CombatUnitSpec.Mage_Frost,
      info: { talents: [], pvpTalents: [] },
      spellCastEvents: [makeSpellCastEvent('113724', MATCH_START, 'x', 'X', 'e', 'E1')],
      advancedActions: [makeAdvancedAction(MATCH_START + 12_000, 5, 0), makeAdvancedAction(MATCH_START + 46_000, 5, 0)],
    });
    for (const a of enemy.advancedActions) (a as any).advancedActorId = 'e';
    const friendCCSummary: any = {
      ccInstances: [{ sourceName: 'E1', sourceId: 'e', spellId: '82691', spellName: 'Ring of Frost' }],
    };
    const run = (fromSeconds: number) =>
      analyzeHealerExposureAtBurst(
        [{ fromSeconds }] as any,
        [enemy],
        healer,
        { trinketUseTimes: [], ccInstances: [] } as any,
        [friendCCSummary],
        '1505',
        MATCH_START,
        [healer, enemy],
      ).flatMap((r) => r.threats.map((t) => t.ccSpellName));
    expect(run(12)).toEqual([]);
    expect(run(46)).toEqual(['Ring of Frost']);
  });

  it('fact7 D23: a press earlier in the window\'s own second is spent; one from the opening on is the control being thrown', () => {
    const run = (pressMs: number) => {
      const healer = makeUnit('h', {
        advancedActions: [makeAdvancedAction(MATCH_START + 23_000, 0, 0), makeAdvancedAction(MATCH_START + 24_000, 0, 0)],
      });
      for (const a of healer.advancedActions) (a as any).advancedActorId = 'h';
      const enemy = makeUnit('e', {
        name: 'E1',
        spec: CombatUnitSpec.Druid_Feral,
        info: { talents: [], pvpTalents: [] },
        spellCastEvents: [makeSpellCastEvent('5211', MATCH_START + pressMs, 'x', 'X', 'e', 'E1')],
        advancedActions: [makeAdvancedAction(MATCH_START + 23_000, 5, 0), makeAdvancedAction(MATCH_START + 24_000, 5, 0)],
      });
      for (const a of enemy.advancedActions) (a as any).advancedActorId = 'e';
      return analyzeHealerExposureAtBurst(
        [{ fromSeconds: 23.9 }] as any,
        [enemy],
        healer,
        { trinketUseTimes: [], ccInstances: [] } as any,
        [{ ccInstances: [{ sourceName: 'E1', sourceId: 'e', spellId: '5211', spellName: 'Mighty Bash' }] }] as any,
        '1505',
        MATCH_START,
      ).flatMap((r) => r.threats.map((t) => t.ccSpellName));
    };
    expect(run(23_041)).toEqual([]);
    expect(run(23_950)).toEqual(['Mighty Bash']);
  });

  it('fact2 605: a same-named variant is the same button (Hex 269352 pressed, Hex 51514 landed)', () => {
    const healer = makeUnit('h', {
      advancedActions: [makeAdvancedAction(MATCH_START + 4_000, 0, 0), makeAdvancedAction(MATCH_START + 40_000, 0, 0)],
    });
    for (const a of healer.advancedActions) (a as any).advancedActorId = 'h';
    const enemy = makeUnit('e', {
      name: 'E1',
      spec: CombatUnitSpec.Shaman_Elemental,
      info: { talents: [], pvpTalents: [] },
      spellCastEvents: [makeSpellCastEvent('269352', MATCH_START + 2_000, 'x', 'X', 'e', 'E1', 0, 'Hex')],
      advancedActions: [makeAdvancedAction(MATCH_START + 4_000, 5, 0), makeAdvancedAction(MATCH_START + 40_000, 5, 0)],
    });
    for (const a of enemy.advancedActions) (a as any).advancedActorId = 'e';
    const friendCCSummary: any = {
      ccInstances: [{ sourceName: 'E1', sourceId: 'e', spellId: '51514', spellName: 'Hex' }],
    };
    const run = (fromSeconds: number) =>
      analyzeHealerExposureAtBurst([{ fromSeconds }] as any, [enemy], healer, { trinketUseTimes: [], ccInstances: [] } as any, [friendCCSummary], '1505', MATCH_START)
        .flatMap((r) => r.threats.map((t) => t.ccSpellName));
    expect(run(4)).toEqual([]);
    expect(run(40)).toEqual(['Hex']);
  });

  it('handles null LoS result by assuming unblocked (B50)', () => {
    const healer = makeUnit('h', { advancedActions: [makeAdvancedAction(MATCH_START, 0, 0)] });
    (healer.advancedActions[0] as any).advancedActorId = 'h';
    const enemy = makeUnit('e', {
      spec: CombatUnitSpec.Mage_Frost,
      advancedActions: [makeAdvancedAction(MATCH_START, 10, 0)],
    });
    (enemy.advancedActions[0] as any).advancedActorId = 'e';
    const windows = [{ fromSeconds: 0 }] as any;
    // zone '999' returns null from hasLineOfSight
    const res = analyzeHealerExposureAtBurst(
      windows,
      [enemy],
      healer,
      { trinketUseTimes: [], ccInstances: [] } as any,
      [],
      '999',
      MATCH_START,
    );
    expect(res[0].threats[0].losBlocked).toBe(false);
  });
});

describe('healerExposureAnalysis — CC avoidance', () => {
  it('buildHealerCCReceivedEvents detects avoidance tools used/idle', () => {
    const healer = makeUnit('h', {
      spec: CombatUnitSpec.Priest_Discipline,
      spellCastEvents: [
        makeSpellCastEvent('586', MATCH_START + 10_000, 'h', 'Self', 'h', 'Priest'), // Fade success at 10s
      ],
    });
    const friend = makeUnit('f', {
      advancedActions: [
        makeAdvancedAction(MATCH_START + 50_000, 0, 0, 100, 50), // Friend at 50% HP
      ],
    });
    (friend.advancedActions[0] as any).advancedActorId = 'f';
    const ccSummary = {
      ccInstances: [{ atSeconds: 50, durationSeconds: 6, spellName: 'Fear', drInfo: { category: 'Disorient' } }],
    };

    const res = buildHealerCCReceivedEvents({ startTime: MATCH_START } as any, healer, [friend], ccSummary as any);
    expect(res).toHaveLength(1);
    expect(res[0].avoidanceToolsAvailable).toHaveLength(1);
    expect(res[0].avoidanceToolsAvailable[0].spellName).toBe('Fade');
    expect(res[0].avoidanceToolsAvailable[0].idleForSeconds).toBe(10); // 50s - (10s + 30s CD) = 10s
  });

  it('detects avoidance tool as available from time 0 when it has never been cast', () => {
    const healer = makeUnit('h', {
      spec: CombatUnitSpec.Priest_Discipline,
      spellCastEvents: [],
    });
    const friend = makeUnit('f', {
      advancedActions: [makeAdvancedAction(MATCH_START + 50_000, 0, 0, 100, 50)],
    });
    (friend.advancedActions[0] as any).advancedActorId = 'f';
    const ccSummary = {
      ccInstances: [{ atSeconds: 50, durationSeconds: 6, spellName: 'Fear', drInfo: { category: 'Disorient' } }],
    };

    const res = buildHealerCCReceivedEvents({ startTime: MATCH_START } as any, healer, [friend], ccSummary as any);
    expect(res).toHaveLength(1);
    expect(res[0].avoidanceToolsAvailable).toHaveLength(1);
    expect(res[0].avoidanceToolsAvailable[0].spellName).toBe('Fade');
    expect(res[0].avoidanceToolsAvailable[0].idleForSeconds).toBe(50);
  });

  it('skips events where no teammate is at low HP', () => {
    const healer = makeUnit('h', { spec: CombatUnitSpec.Priest_Discipline });
    const friend = makeUnit('f', { advancedActions: [makeAdvancedAction(MATCH_START, 0, 0, 100, 100)] });
    (friend.advancedActions[0] as any).advancedActorId = 'f';
    const ccSummary = { ccInstances: [{ atSeconds: 10, durationSeconds: 6, spellName: 'Fear' }] };
    const res = buildHealerCCReceivedEvents({ startTime: MATCH_START } as any, healer, [friend], ccSummary as any);
    expect(res).toHaveLength(0);
  });

  it('formats correctly when no avoidance tools available (B48)', () => {
    // avoidanceSurveyed: true —— 这一条测的是「已勘查、确实没有」。未勘查的
    // 分支(恢复德,§D2)由 test/healerAvoidance.test.ts 覆盖:那种情况下
    // 渲染层必须闭嘴,不能把表的覆盖缺口说成游戏事实。
    const ev: any = {
      atSeconds: 10,
      ccSpellName: 'Fear',
      durationSeconds: 6,
      avoidanceToolsAvailable: [],
      avoidanceSurveyed: true,
    };
    const res = formatHealerCCReceivedForContext([ev]);
    expect(res).toContain('no avoidance tools available');
  });
});

describe('healerExposureAnalysis — pillar proximity (F15 P2)', () => {
  it('carries a verified losBreak option when a pillar can block an exposed threat', () => {
    // Healer 1.5yd from the edge of Nagrand's north pillar (r=4 @-2044.5,6623.5)
    const healer = makeUnit('h', { advancedActions: [makeAdvancedAction(MATCH_START, -2050, 6623.5)] });
    (healer.advancedActions[0] as any).advancedActorId = 'h';
    const enemy = makeUnit('e', {
      name: 'Mage',
      spec: CombatUnitSpec.Mage_Frost,
      advancedActions: [makeAdvancedAction(MATCH_START, -2050, 6600)],
    });
    (enemy.advancedActions[0] as any).advancedActorId = 'e';
    const windows = [{ fromSeconds: 0, dangerLabel: 'High' }] as any;
    const healerCCSummary: any = {
      trinketType: 'Gladiator',
      trinketUseTimes: [],
      trinketCooldownSeconds: 120,
      ccInstances: [],
    };

    const res = analyzeHealerExposureAtBurst(windows, [enemy], healer, healerCCSummary, [], '1505', MATCH_START);
    expect(res).toHaveLength(1);
    expect(res[0].losBreak).not.toBeNull();
    expect(res[0].losBreak?.blocksEnemyName).toBe('Mage');
    expect(res[0].losBreak?.repositionYards).toBeGreaterThan(0);
    expect(res[0].losBreak?.repositionYards).toBeLessThan(25);
  });

  it('formatter renders the pillar hint on Critical/Exposed entries when a pillar is nearby', () => {
    const base: any = {
      atSeconds: 10,
      burstDangerLabel: 'High',
      trinketState: 'available',
      trinketAvailableAtSeconds: null,
      exposureLabel: 'Exposed',
      threats: [
        {
          enemySpec: 'Frost Mage',
          enemyName: 'M1',
          ccSpellName: 'Polymorph',
          ccCategory: 'Incapacitate',
          healerDRLevel: 'Full',
          losBlocked: false,
        },
      ],
    };
    const near = { ...base, losBreak: { repositionYards: 6.4, blocksEnemyName: 'M1' } };
    const far = { ...base, atSeconds: 20, losBreak: { repositionYards: 48, blocksEnemyName: 'M1' } };
    const unmapped = { ...base, atSeconds: 30, losBreak: null };

    const text = exposureLines([near, far, unmapped]).join('\n');
    expect(text).toContain('LoS break ~6.4yd away (pillar-blocks M1)');
    expect(text).not.toContain('~48yd');
    expect((text.match(/LoS break/g) ?? []).length).toBe(1);
  });

  it('reports the directional reposition distance, never the threat-blind obstacle-edge distance (F194)', () => {
    // Healer 1.5yd from the pillar edge — the OLD hint would say "nearest pillar ~1.5yd"
    // regardless of where the threat stands. The verified spot must sit BEHIND the pillar
    // relative to the mage, so the honest reposition distance is several times larger.
    const healer = makeUnit('h', { advancedActions: [makeAdvancedAction(MATCH_START, -2050, 6623.5)] });
    (healer.advancedActions[0] as any).advancedActorId = 'h';
    const enemy = makeUnit('e', {
      name: 'Mage',
      spec: CombatUnitSpec.Mage_Frost,
      advancedActions: [makeAdvancedAction(MATCH_START, -2050, 6600)],
    });
    (enemy.advancedActions[0] as any).advancedActorId = 'e';
    const windows = [{ fromSeconds: 0, dangerLabel: 'High' }] as any;
    const healerCCSummary: any = {
      trinketType: 'Gladiator',
      trinketUseTimes: [],
      trinketCooldownSeconds: 120,
      ccInstances: [],
    };

    const res = analyzeHealerExposureAtBurst(windows, [enemy], healer, healerCCSummary, [], '1505', MATCH_START);
    expect(res).toHaveLength(1);
    expect(res[0].losBreak).not.toBeNull();
    expect(res[0].losBreak?.repositionYards).toBeGreaterThan(3);
  });

  it('losBreak is null when the zone has no mapped geometry', () => {
    const healer = makeUnit('h', { advancedActions: [makeAdvancedAction(MATCH_START, -2050, 6623.5)] });
    (healer.advancedActions[0] as any).advancedActorId = 'h';
    const enemy = makeUnit('e', {
      name: 'Mage',
      spec: CombatUnitSpec.Mage_Frost,
      advancedActions: [makeAdvancedAction(MATCH_START, -2050, 6600)],
    });
    (enemy.advancedActions[0] as any).advancedActorId = 'e';
    const windows = [{ fromSeconds: 0, dangerLabel: 'High' }] as any;
    const healerCCSummary: any = {
      trinketType: 'Gladiator',
      trinketUseTimes: [],
      trinketCooldownSeconds: 120,
      ccInstances: [],
    };

    const res = analyzeHealerExposureAtBurst(windows, [enemy], healer, healerCCSummary, [], '999999', MATCH_START);
    expect(res).toHaveLength(1);
    expect(res[0].losBreak).toBeNull();
  });
});

const makeThreat = (over: Record<string, unknown> = {}): any => ({
  enemySpec: 'Frost Mage',
  enemyName: 'M1',
  ccSpellName: 'Polymorph',
  ccCategory: 'Incapacitate',
  healerDRLevel: 'Full',
  losBlocked: false,
  ...over,
});

const makeExposure = (over: Record<string, unknown> = {}): any => ({
  atSeconds: 10,
  burstDangerLabel: 'High',
  trinketState: 'available',
  trinketAvailableAtSeconds: null,
  exposureLabel: 'Exposed',
  losBreak: null,
  threats: [makeThreat()],
  ...over,
});

describe('healerExposureAnalysis — enemy CC kit header', () => {
  it('returns [] for empty input', () => {
    expect(formatEnemyCCKitHeader([])).toEqual([]);
  });

  it('unions and dedupes per-enemy spells across all windows (incl. pillar-blocked), in first-appearance order', () => {
    const exposures = [
      makeExposure({
        threats: [
          makeThreat({
            enemyName: 'E1',
            enemySpec: 'Preservation Evoker',
            ccSpellName: 'Sleep Walk',
            ccCategory: 'Disorient',
          }),
          // Pillar-blocked threats still belong to the match-level kit union
          makeThreat({
            enemyName: 'E2',
            enemySpec: 'Feral Druid',
            ccSpellName: 'Rake',
            ccCategory: 'Stun',
            losBlocked: true,
          }),
        ],
      }),
      makeExposure({
        atSeconds: 40,
        threats: [
          // duplicate of window 1 — must not repeat in the kit
          makeThreat({
            enemyName: 'E1',
            enemySpec: 'Preservation Evoker',
            ccSpellName: 'Sleep Walk',
            ccCategory: 'Disorient',
          }),
          makeThreat({
            enemyName: 'E1',
            enemySpec: 'Preservation Evoker',
            ccSpellName: 'Terror of the Skies',
            ccCategory: 'Stun',
          }),
          makeThreat({
            enemyName: 'E2',
            enemySpec: 'Feral Druid',
            ccSpellName: 'Incapacitating Roar',
            ccCategory: 'Disorient',
          }),
        ],
      }),
    ];
    const header = formatEnemyCCKitHeader(exposures);
    expect(header).toEqual([
      'ENEMY CC KIT (threats to you): Preservation Evoker (E1): Sleep Walk [Disorient], Terror of the Skies [Stun]; Feral Druid (E2): Rake [Stun], Incapacitating Roar [Disorient]',
    ]);
  });
});

describe('healerExposureAnalysis — compact per-window entries', () => {
  it('emits exactly one single line per window, tagged and timestamp-free', () => {
    const entries = formatHealerExposureEntries([makeExposure(), makeExposure({ atSeconds: 40 })]);
    expect(entries).toHaveLength(2);
    expect(entries[0].atSeconds).toBe(10);
    expect(entries[1].atSeconds).toBe(40);
    for (const e of entries) {
      expect(e.line.startsWith('[HEALER EXPOSURE]   ')).toBe(true);
      expect(e.line).not.toContain('\n');
    }
  });

  it('uses spec-only refs when specs are unique among threatening enemies', () => {
    const entries = formatHealerExposureEntries([
      makeExposure({
        threats: [
          makeThreat({ enemyName: 'M1', enemySpec: 'Frost Mage' }),
          makeThreat({
            enemyName: 'W1',
            enemySpec: 'Arms Warrior',
            ccSpellName: 'Intimidating Shout',
            ccCategory: 'Disorient',
            losBlocked: true,
          }),
        ],
      }),
    ]);
    expect(entries[0].line).toContain('IN LoS: Frost Mage: Polymorph Full DR');
    expect(entries[0].line).toContain('| Pillar-blocked: Arms Warrior');
    expect(entries[0].line).not.toContain('(M1)');
    expect(entries[0].line).not.toContain('(W1)');
  });

  it('uses Spec (Name) refs for enemies sharing a spec (even across windows)', () => {
    const entries = formatHealerExposureEntries([
      makeExposure({ threats: [makeThreat({ enemyName: 'M1', enemySpec: 'Frost Mage' })] }),
      makeExposure({
        atSeconds: 40,
        threats: [
          makeThreat({
            enemyName: 'M2',
            enemySpec: 'Frost Mage',
            ccSpellName: 'Ring of Frost',
            ccCategory: 'Disorient',
          }),
        ],
      }),
    ]);
    expect(entries[0].line).toContain('IN LoS: Frost Mage (M1): Polymorph Full DR');
    expect(entries[1].line).toContain('IN LoS: Frost Mage (M2): Ring of Frost Full DR');
  });

  it('groups multiple spells of the same enemy under one ref with per-spell DR', () => {
    const entries = formatHealerExposureEntries([
      makeExposure({
        threats: [
          makeThreat({
            enemyName: 'M1',
            enemySpec: 'Frost Mage',
            ccSpellName: 'Polymorph',
            ccCategory: 'Incapacitate',
            healerDRLevel: 'Full',
          }),
          makeThreat({
            enemyName: 'M1',
            enemySpec: 'Frost Mage',
            ccSpellName: 'Ring of Frost',
            ccCategory: 'Disorient',
            healerDRLevel: '50%',
          }),
        ],
      }),
    ]);
    expect(entries[0].line).toContain('IN LoS: Frost Mage: Polymorph Full DR, Ring of Frost 50% DR');
  });

  it('omits the Pillar-blocked and verdict segments when they do not apply', () => {
    // Pressured (50% DR only, trinket ready) → no verdict; no blocked threats → no Pillar-blocked
    const entries = formatHealerExposureEntries([
      makeExposure({ exposureLabel: 'Pressured', threats: [makeThreat({ healerDRLevel: '50%' })] }),
    ]);
    expect(entries[0].line).not.toContain('Pillar-blocked');
    expect(entries[0].line).not.toContain('→');
  });

  it('carries the Critical verdict and trinket CD state on a single line', () => {
    const entries = formatHealerExposureEntries([
      makeExposure({ exposureLabel: 'Critical', trinketState: 'on_cooldown', trinketAvailableAtSeconds: 40 }),
    ]);
    expect(entries[0].line).toContain('healer trinket on CD (back 0:40)');
    expect(entries[0].line).toContain('exposure: Full DR, trinket on CD');
    expect(entries[0].line).not.toContain('⚠');
    expect(entries[0].line).not.toContain('CRITICAL');
    expect(entries[0].line).toContain('| → healer has no trinket available while Full-DR CC is in LoS');
  });
});

describe('healerExposureAnalysis — formatting', () => {
  it('the kit header is stated once and each window is one line', () => {
    const exposure = makeExposure({
      trinketState: 'on_cooldown',
      trinketAvailableAtSeconds: 40,
      exposureLabel: 'Critical',
      threats: [
        makeThreat({ enemySpec: 'Frost Mage', enemyName: 'M1' }),
        makeThreat({
          enemySpec: 'Arms Warrior',
          enemyName: 'W1',
          ccSpellName: 'Intimidating Shout',
          ccCategory: 'Disorient',
          losBlocked: true,
        }),
      ],
    });
    const lines = exposureLines([exposure]);
    const text = lines.join('\n');
    // Kit is stated once, with full Spec (Name) references
    expect(lines[0]).toBe(
      'ENEMY CC KIT (threats to you): Frost Mage (M1): Polymorph [Incapacitate]; Arms Warrior (W1): Intimidating Shout [Disorient]',
    );
    expect(text).toContain('exposure: Full DR, trinket on CD');
    expect(text).not.toContain('⚠');
    expect(text).not.toContain('CRITICAL');
    expect(text).toContain('healer trinket on CD (back 0:40)');
    // Per-window line is compact: spec-only refs, no per-window kit re-enumeration
    const windowLines = lines.filter((l) => l.startsWith('[HEALER EXPOSURE]'));
    expect(windowLines).toHaveLength(1);
    expect(windowLines[0]).toContain('IN LoS: Frost Mage: Polymorph Full DR');
    expect(windowLines[0]).toContain('| Pillar-blocked: Arms Warrior');
    expect(windowLines[0]).toContain('| → healer has no trinket available while Full-DR CC is in LoS');
  });

  it('formatHealerCCReceivedForContext produces brief summary', () => {
    const ev: any = {
      atSeconds: 10,
      ccSpellName: 'Fear',
      durationSeconds: 6,
      avoidanceToolsAvailable: [{ spellName: 'Fade', idleForSeconds: 5 }],
    };
    const res = formatHealerCCReceivedForContext([ev]);
    expect(res).toContain('Fear (6s)');
    expect(res).toContain('Fade available 5s prior');
  });

  it('handles unknown enemy spec fallback in primary CC selection', () => {
    const healer = makeUnit('h', {
      advancedActions: [makeAdvancedAction(MATCH_START, 0, 0)],
    });
    (healer.advancedActions[0] as any).advancedActorId = 'h';
    const enemy = makeUnit('e', {
      spec: 9999 as any,
      advancedActions: [makeAdvancedAction(MATCH_START, 10, 0)],
    });
    (enemy.advancedActions[0] as any).advancedActorId = 'e';
    const windows = [{ fromSeconds: 0, dangerLabel: 'High' }] as any;

    const res = analyzeHealerExposureAtBurst(
      windows,
      [enemy],
      healer,
      { trinketUseTimes: [], ccInstances: [] } as any,
      [],
      '1505',
      MATCH_START,
    );
    expect(res).toHaveLength(0);
  });

  it('triggers Safe label in computeExposureLabel when threats are in LoS but at 25% DR', () => {
    const healer = makeUnit('h', {
      advancedActions: [makeAdvancedAction(MATCH_START, 0, 0)],
    });
    (healer.advancedActions[0] as any).advancedActorId = 'h';
    const enemy = makeUnit('e', {
      spec: CombatUnitSpec.Mage_Frost,
      advancedActions: [makeAdvancedAction(MATCH_START, 10, 0)],
    });
    (enemy.advancedActions[0] as any).advancedActorId = 'e';
    const windows = [{ fromSeconds: 0, dangerLabel: 'High' }] as any;

    const spy = vi.spyOn(drAnalysis, 'getDRLevelAtTime').mockReturnValue('25%' as any);

    const res = analyzeHealerExposureAtBurst(
      windows,
      [enemy],
      healer,
      { trinketUseTimes: [], ccInstances: [] } as any,
      [],
      '1505',
      MATCH_START,
    );

    spy.mockRestore();

    expect(res).toHaveLength(1);
    expect(res[0].exposureLabel).toBe('Safe');
  });

  it('computes availableSince from previous cooldown cast time', () => {
    const healer = makeUnit('h', {
      spec: CombatUnitSpec.Priest_Discipline,
      spellCastEvents: [makeSpellCastEvent('586', MATCH_START + 5000, 'h', 'h', 'h', 'h', 0, 'Fade')],
      advancedActions: [makeAdvancedAction(MATCH_START + 40000, 0, 0)],
    });
    const act = healer.advancedActions[0] as any;
    act.advancedActorCurrentHp = 100000;
    act.advancedActorMaxHp = 200000;

    const friends = [healer];
    const ccSummary = {
      ccInstances: [
        {
          atSeconds: 40,
          durationSeconds: 6,
          spellId: '118',
          spellName: 'Polymorph',
          drInfo: { category: 'Incapacitate', level: 'Full', sequenceIndex: 0 },
        },
      ],
    } as any;

    const events = buildHealerCCReceivedEvents({ startTime: MATCH_START } as any, healer, friends, ccSummary);

    expect(events).toHaveLength(1);
    expect(events[0].avoidanceToolsAvailable).toHaveLength(1);
    expect(events[0].avoidanceToolsAvailable[0].spellName).toBe('Fade');
    expect(events[0].avoidanceToolsAvailable[0].idleForSeconds).toBeCloseTo(5);
  });
});

describe('healerExposureAnalysis — the healer must be a target (T305)', () => {
  // one enemy 5 yd away whose kit (seen on a teammate) is `spellId`; window at 0:06
  const setup = (
    spellId: string,
    spellName: string,
    healerOver: Record<string, unknown> = {},
    hid = 'h',
    enemyOver: Record<string, unknown> = {},
  ) => {
    const healer = makeUnit(hid, {
      advancedActions: [makeAdvancedAction(MATCH_START + 6_000, 0, 0)],
      ...healerOver,
    });
    for (const a of healer.advancedActions) (a as any).advancedActorId = hid;
    const enemy = makeUnit('e', {
      name: 'E1',
      spec: CombatUnitSpec.Rogue_Subtlety,
      reaction: CombatUnitReaction.Hostile,
      info: { talents: [], pvpTalents: [] },
      advancedActions: [makeAdvancedAction(MATCH_START + 6_000, 5, 0)],
      ...enemyOver,
    });
    for (const a of enemy.advancedActions) (a as any).advancedActorId = 'e';
    const friendCCSummary: any = { ccInstances: [{ sourceName: 'E1', sourceId: 'e', spellId, spellName }] };
    const units = [healer, enemy];
    const combat = { startTime: MATCH_START, endTime: MATCH_START + 60_000, units: { [hid]: healer, e: enemy } } as any;
    return () =>
      analyzeHealerExposureAtBurst(
        [{ fromSeconds: 6 }] as any,
        [enemy],
        healer,
        { trinketUseTimes: [], ccInstances: [] } as any,
        [friendCCSummary],
        '1505',
        MATCH_START,
        units,
        combat,
      ).flatMap((r) => r.threats.map((t) => t.ccSpellName));
  };
  const prowl = (ms: number) => makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, '5215', MATCH_START + ms, 'h', 'h', 'BUFF');

  it('5376e795 r1 0:02: no control threatens a healer in Prowl', () => {
    expect(setup('5211', 'Mighty Bash')()).toEqual(['Mighty Bash']);
    expect(setup('5211', 'Mighty Bash', { auraEvents: [prowl(1_000)] })()).toEqual([]);
  });

  it('codex T305-1 #1, 310e5c6d r5 0:08: a control centred on its caster (Blinding Light) still lands on a healer in Prowl', () => {
    expect(setup('105421', 'Blinding Light', { auraEvents: [prowl(1_000)] })()).toEqual(['Blinding Light']);
  });

  it('codex T305-1b #2/#3: a control read by its stun aura is judged by its cast (Shockwave 132168 → 46968 cone); a ground control (Freezing Trap) lands under Prowl; Storm Bolt does not', () => {
    expect(setup('132168', 'Shockwave', { auraEvents: [prowl(1_000)] })()).toEqual(['Shockwave']);
    expect(setup('3355', 'Freezing Trap', { auraEvents: [prowl(1_000)] })()).toEqual(['Freezing Trap']);
    // Hammer of Justice (10 yd, no radius) needs its target
    expect(setup('853', 'Hammer of Justice', { auraEvents: [prowl(1_000)] })()).toEqual([]);
  });

  it('codex T305-1c #3, d9aa790f r2 0:09: a tether (Binding Shot) lands on a healer in Prowl; controlNeedsUnitTarget by the official targeting', () => {
    expect(setup('117526', 'Binding Shot', { auraEvents: [prowl(1_000)] })()).toEqual(['Binding Shot']);
    expect(controlNeedsUnitTarget('853')).toBe(true); // Hammer of Justice, aimed (6)
    expect(controlNeedsUnitTarget('33786')).toBe(true); // Cyclone, aimed (6)
    expect(controlNeedsUnitTarget('109248')).toBe(false); // Binding Shot, placed (138 / 87)
    expect(controlNeedsUnitTarget('372245')).toBe(false); // Terror of the Skies ← Deep Breath, a path
    expect(controlNeedsUnitTarget('132168')).toBe(false); // Shockwave stun ← 46968, a cone (104)
    expect(controlNeedsUnitTarget('3355')).toBe(false); // Freezing Trap (ground)
    expect(controlNeedsUnitTarget('132169')).toBe(false); // Storm Bolt ← 107570, 53/16: the area around the target too
    expect(controlNeedsUnitTarget('5246')).toBe(false); // Intimidating Shout: the units around flee too (codex T305-1e #1)
    expect(controlNeedsUnitTarget('1234195')).toBe(false); // Void Nova 53/16 (codex T305-1e #2)
    expect(controlNeedsUnitTarget('377048')).toBe(false); // Absolute Zero ← Frostwyrm's Fury (codex T305-1e #3)
    expect(controlNeedsUnitTarget('605')).toBe(true); // Mind Control
    expect(controlNeedsUnitTarget('24394')).toBe(true); // Intimidation's stun ← 19577 / 474421, the pet's target
    expect(controlNeedsUnitTarget('255723')).toBe(false); // Bull Rush stun ← 255654, a charge (codex T305-1d #1)
    expect(controlNeedsUnitTarget('999999999')).toBe(false); // no targeting row
  });

  it('codex T305-1b #1, 2c207b38 r5 2:35: a Mind Controlled healer (flags read as a pet) is exposed to nothing', () => {
    const charmedRow = (ms: number, flags: number) => ({
      ...makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, '1', MATCH_START + ms, 'e', 'Player-h'),
      destUnitFlags: flags,
    });
    const run = (rows: any[]) => {
      const go = setup('5211', 'Mighty Bash', { auraEvents: rows }, 'Player-h');
      return go();
    };
    // 0x1148: hostile, player-controlled pet; 0x511: a friendly player
    expect(run([charmedRow(4_000, 0x1148), charmedRow(8_000, 0x511)])).toEqual([]);
    expect(run([charmedRow(4_000, 0x1148), charmedRow(5_000, 0x511)])).toEqual(['Mighty Bash']);
    // codex T305-1h #2: the first ordinary row in the window's own ms — its own again
    expect(run([charmedRow(4_000, 0x1148), charmedRow(6_000, 0x511)])).toEqual(['Mighty Bash']);
  });

  it('codex T305-1h #1, e7264a66 r4: a hide whose REMOVED was lost is over once a hostile cast was aimed at the healer', () => {
    const meld = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, '58984', MATCH_START + 1_000, 'h', 'h', 'BUFF');
    const cheap = makeSpellCastEvent('1833', MATCH_START + 3_000, 'h', 'H', 'e', 'E1');
    expect(setup('853', 'Hammer of Justice', { auraEvents: [meld] })()).toEqual([]);
    expect(
      setup('853', 'Hammer of Justice', { auraEvents: [meld] }, 'h', { spellCastEvents: [cheap] })(),
    ).toEqual(['Hammer of Justice']);
    // …aimed inside its first half second (in flight): still hidden
    const early = makeSpellCastEvent('1833', MATCH_START + 1_200, 'h', 'H', 'e', 'E1');
    expect(
      setup('853', 'Hammer of Justice', { auraEvents: [meld] }, 'h', { spellCastEvents: [early] })(),
    ).toEqual([]);
  });

  it('codex T305-1i #1, 49643222 r2: a Mind Control removal still flagged controlled ends the charm; another aura removed then does not', () => {
    const row = (e: LogEvent, id: string, ms: number, flags: number) => ({
      ...makeAuraEvent(e, id, MATCH_START + ms, 'e', 'Player-h'),
      destUnitFlags: flags,
    });
    const run = (rows: any[]) => setup('5211', 'Mighty Bash', { auraEvents: rows }, 'Player-h')();
    const open = row(LogEvent.SPELL_AURA_APPLIED, '1', 4_000, 0x1148);
    const free = row(LogEvent.SPELL_AURA_APPLIED, '1', 8_000, 0x511);
    expect(run([open, row(LogEvent.SPELL_AURA_REMOVED, '605', 5_000, 0x1148), free])).toEqual(['Mighty Bash']);
    expect(run([open, row(LogEvent.SPELL_AURA_REMOVED, '774', 5_000, 0x1148), free])).toEqual([]);
  });

  it('codex T305-1i #2 #3: a hide is over at a swing past its settle, and at a press aimed at the healer in the window ms', () => {
    const meld = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, '58984', MATCH_START + 4_000, 'h', 'h', 'BUFF');
    const swing = (ms: number) => {
      const d = makeDamageEvent(MATCH_START + ms, 100, 'h');
      d.logLine.event = LogEvent.SWING_DAMAGE;
      d.srcUnitId = 'e';
      return d;
    };
    expect(setup('853', 'Hammer of Justice', { auraEvents: [meld] })()).toEqual([]);
    // #2 800 ms in: past HIDE_SETTLE_MS, short of the old 500 + 1,000
    expect(setup('853', 'Hammer of Justice', { auraEvents: [meld], damageIn: [swing(4_800)] })()).toEqual([
      'Hammer of Justice',
    ]);
    expect(setup('853', 'Hammer of Justice', { auraEvents: [meld], damageIn: [swing(4_300)] })()).toEqual([]);
    // #3 a press aimed at the healer in the window's own ms
    const fear = makeSpellCastEvent('5782', MATCH_START + 6_000, 'h', 'H', 'e', 'E1');
    expect(
      setup('853', 'Hammer of Justice', { auraEvents: [meld] }, 'h', { spellCastEvents: [fear] })(),
    ).toEqual(['Hammer of Justice']);
  });

  it('codex T305-1j #1, 2c207b38 r1 2:32.500: a Mind Control removal that is the first controlled row ends the charm', () => {
    const row = (e: LogEvent, id: string, ms: number, flags: number) => ({
      ...makeAuraEvent(e, id, MATCH_START + ms, 'e', 'Player-h'),
      destUnitFlags: flags,
    });
    const run = (rows: any[]) => setup('5211', 'Mighty Bash', { auraEvents: rows }, 'Player-h')();
    const free = row(LogEvent.SPELL_AURA_APPLIED, '1', 8_000, 0x511);
    expect(run([row(LogEvent.SPELL_AURA_REMOVED, '605', 4_000, 0x1148), free])).toEqual(['Mighty Bash']);
    expect(run([row(LogEvent.SPELL_AURA_REMOVED, '774', 4_000, 0x1148), free])).toEqual([]);
  });

  it('codex T305-1j #2, 374b434a r1 0:13.728 / 310e5c6d r4 0:07.485: a hide removed in the window ms is over', () => {
    const rows = (id: string, removeMs: number) => [
      makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, id, MATCH_START + 1_000, 'h', 'h', 'BUFF'),
      makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, id, MATCH_START + removeMs, 'h', 'h', 'BUFF'),
    ];
    for (const id of ['414664', '5215']) {
      // Mass Invisibility (the interval path), Prowl (the stealth run)
      expect(setup('853', 'Hammer of Justice', { auraEvents: rows(id, 6_001) })()).toEqual([]);
      expect(setup('853', 'Hammer of Justice', { auraEvents: rows(id, 6_000) })()).toEqual(['Hammer of Justice']);
    }
  });

  it('codex T305-1i #4, 50b433c2 r5 0:49.601: a Cyclone removed in the window ms no longer shields', () => {
    const cyc = setup('853', 'Hammer of Justice', {
      auraEvents: [
        makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, '33786', MATCH_START + 3_000, 'x', 'h'),
        makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, '33786', MATCH_START + 6_000, 'x', 'h'),
      ],
    });
    expect(cyc()).toEqual(['Hammer of Justice']);
  });

  it('codex T305-1 #2, 18e3feae r1 0:30: a Cycloned healer is exposed to nothing; its Cyclone removed, it is', () => {
    const cyc = (removeMs: number) =>
      setup('5211', 'Mighty Bash', {
        auraEvents: [
          makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, '33786', MATCH_START + 5_000, 'x', 'h'),
          makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, '33786', MATCH_START + removeMs, 'x', 'h'),
        ],
      })();
    expect(cyc(9_000)).toEqual([]);
    expect(cyc(5_500)).toEqual(['Mighty Bash']);
    // and a caster-centred control does not land in it either
    expect(
      setup('105421', 'Blinding Light', {
        auraEvents: [makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, '33786', MATCH_START + 5_000, 'x', 'h')],
      })(),
    ).toEqual([]);
  });

  it('Prowl is over at the healer\'s first own press, or at its logged REMOVED', () => {
    const pressed = setup('5211', 'Mighty Bash', {
      auraEvents: [prowl(1_000)],
      spellCastEvents: [makeSpellCastEvent('774', MATCH_START + 4_000, 'h', 'H', 'h', 'H')],
    });
    expect(pressed()).toEqual(['Mighty Bash']);
    const removed = setup('5211', 'Mighty Bash', {
      auraEvents: [prowl(1_000), makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, '5215', MATCH_START + 5_000, 'h', 'h', 'BUFF')],
    });
    expect(removed()).toEqual(['Mighty Bash']);
  });

  it('an untargetable aura (Mass Invisibility) up at the window: no threat; removed before it: listed', () => {
    const mi = (removeMs: number) =>
      setup('5211', 'Mighty Bash', {
        auraEvents: [
          makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, '414664', MATCH_START + 5_000, 'm', 'h', 'BUFF'),
          makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, '414664', MATCH_START + removeMs, 'm', 'h', 'BUFF'),
        ],
      })();
    expect(mi(9_000)).toEqual([]);
    expect(mi(5_500)).toEqual(['Mighty Bash']);
  });

  it('codex T305-1g: a fresh hide is no shield; Spectral Sight sees through; an aura of the window ms is its outcome; Phase Shift beats Mass Invisibility', () => {
    const meld = (ms: number) => makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, '58984', MATCH_START + ms, 'h', 'h', 'BUFF');
    // #1 Shadowmeld 0.2 s before the window: Hammer still lands; 1 s before: dropped
    expect(setup('853', 'Hammer of Justice', { auraEvents: [meld(5_800)] })()).toEqual(['Hammer of Justice']);
    expect(setup('853', 'Hammer of Justice', { auraEvents: [meld(5_000)] })()).toEqual([]);
    // #1 an enemy under Spectral Sight aims at a Prowling healer
    const sight = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, '188501', MATCH_START + 2_000, 'e', 'e', 'BUFF');
    expect(setup('853', 'Hammer of Justice', { auraEvents: [prowl(1_000)] }, 'h', { auraEvents: [sight] })()).toEqual([
      'Hammer of Justice',
    ]);
    // #2 a Cyclone applied in the window's own ms: still listed
    const cyc = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, '33786', MATCH_START + 6_000, 'e', 'h', 'DEBUFF');
    expect(setup('853', 'Hammer of Justice', { auraEvents: [cyc] })()).toEqual(['Hammer of Justice']);
    // #3 Phase Shift inside a Mass Invisibility: nothing lands
    const ev = (e: LogEvent, id: string, ms: number) => makeAuraEvent(e, id, MATCH_START + ms, 'm', 'h', 'BUFF');
    expect(
      setup('3355', 'Freezing Trap', {
        auraEvents: [
          ev(LogEvent.SPELL_AURA_APPLIED, '414664', 4_000),
          ev(LogEvent.SPELL_AURA_APPLIED, '408558', 5_500),
          ev(LogEvent.SPELL_AURA_REMOVED, '408558', 6_500),
          ev(LogEvent.SPELL_AURA_REMOVED, '414664', 9_000),
        ],
      })(),
    ).toEqual([]);
  });

  it('codex T305-1f #1: Mass Invisibility hides, it does not immune — a ground control (Freezing Trap) still lands; Phase Shift drops it', () => {
    const under = (aura: string, spellId: string, name: string) =>
      setup(spellId, name, {
        auraEvents: [
          makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, aura, MATCH_START + 5_000, 'm', 'h', 'BUFF'),
          makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, aura, MATCH_START + 9_000, 'm', 'h', 'BUFF'),
        ],
      })();
    expect(under('414664', '3355', 'Freezing Trap')).toEqual(['Freezing Trap']);
    expect(under('414664', '853', 'Hammer of Justice')).toEqual([]);
    expect(under('408558', '3355', 'Freezing Trap')).toEqual([]);
  });

  it('Sap (out-of-combat targets only) is no threat once the healer traded a blow with the enemy team (user ruling 2026-11-27)', () => {
    const hit = (ms: number, src: string) => ({ ...makeDamageEvent(MATCH_START + ms, 1000, 'h'), srcUnitId: src });
    // never touched: listed
    expect(setup('6770', 'Sap')()).toEqual(['Sap']);
    // hit by the rogue at 0:03: in combat, Sap gone
    expect(setup('6770', 'Sap', { damageIn: [hit(3_000, 'e')] })()).toEqual([]);
    // the first blow comes after the window: still listed
    expect(setup('6770', 'Sap', { damageIn: [hit(8_000, 'e')] })()).toEqual(['Sap']);
    // its own heal is no interaction
    expect(
      setup('6770', 'Sap', { spellCastEvents: [makeSpellCastEvent('774', MATCH_START + 3_000, 'h', 'H', 'h', 'H')] })(),
    ).toEqual(['Sap']);
    // a hit from a unit outside the enemy team is none either
    expect(setup('6770', 'Sap', { damageIn: [hit(3_000, 'x')] })()).toEqual(['Sap']);
    // the in-combat read leaves other controls alone
    expect(setup('5211', 'Mighty Bash', { damageIn: [hit(3_000, 'e')] })()).toEqual(['Mighty Bash']);
  });

  it('T312, 7686e97d r5 1:33: 灰烬觉醒的昏迷只对恶魔 / 亡灵生效,人形治疗不列;巫妖之躯期间才列', () => {
    const lich = (event: LogEvent, ms: number) => makeAuraEvent(event, '49039', MATCH_START + ms, 'h', 'h', 'BUFF');
    // a Humanoid healer: no threat
    expect(setup('255941', 'Wake of Ashes')()).toEqual([]);
    // Undead while Lichborne is up at the window (0:06)
    expect(
      setup('255941', 'Wake of Ashes', { auraEvents: [lich(LogEvent.SPELL_AURA_APPLIED, 2_000)] })(),
    ).toEqual(['Wake of Ashes']);
    // Lichborne gone before the window: a Humanoid again
    expect(
      setup('255941', 'Wake of Ashes', {
        auraEvents: [lich(LogEvent.SPELL_AURA_APPLIED, 2_000), lich(LogEvent.SPELL_AURA_REMOVED, 5_000)],
      })(),
    ).toEqual([]);
    // a Beast (Cat Form) is neither
    expect(
      setup('255941', 'Wake of Ashes', {
        auraEvents: [makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, '768', MATCH_START + 2_000, 'h', 'h', 'BUFF')],
      })(),
    ).toEqual([]);
    // a control with no restriction is untouched by the form
    expect(
      setup('5211', 'Mighty Bash', { auraEvents: [lich(LogEvent.SPELL_AURA_APPLIED, 2_000)] })(),
    ).toEqual(['Mighty Bash']);
  });

  it('healerInCombatFromMs: a hit on or from an enemy or its summon, the earliest; Infinity without one', () => {
    const healer = makeUnit('h', {
      damageIn: [{ ...makeDamageEvent(MATCH_START + 7_000, 10, 'h'), srcUnitId: 'e' }],
      damageOut: [{ ...makeDamageEvent(MATCH_START + 5_000, 10, 'pet'), srcUnitId: 'h' }],
    });
    const enemy = { id: 'e' };
    const pet = { id: 'pet', ownerId: 'e' };
    expect(healerInCombatFromMs(healer, [enemy], [pet])).toBe(MATCH_START + 5_000);
    expect(healerInCombatFromMs(healer, [enemy], [])).toBe(MATCH_START + 7_000);
    expect(healerInCombatFromMs(makeUnit('h'), [enemy], [pet])).toBe(Infinity);
  });
});

describe('healerExposureAnalysis — Capacitor Totem by its press (T356)', () => {
  // user ruling 2026-11-29: with the 192058 press in hand the totem can go
  // down anywhere in its 40 yd range, so its stun threatens within the 40 yd
  // bound; a totem already down is read by its own 8 yd (21 with close-in)
  const run = (
    enemyX: number,
    opts: { withCombat?: boolean; pressedAtS?: number; windowS?: number; resto?: boolean; boltsFromS?: number } = {},
  ) => {
    const W = opts.windowS ?? 20;
    const healer = makeUnit('h', { advancedActions: [makeAdvancedAction(MATCH_START + W * 1000, 0, 0)] });
    for (const a of healer.advancedActions) (a as any).advancedActorId = 'h';
    const shaman = makeUnit('e', {
      name: 'E1',
      spec: opts.resto ? CombatUnitSpec.Shaman_Restoration : CombatUnitSpec.Shaman_Elemental,
      reaction: CombatUnitReaction.Hostile,
      info: opts.resto
        ? { teamId: '1', specId: '264', talents: [], pvpTalents: ['1217092'] } // Storm Conduit
        : { teamId: '1', specId: '262', talents: [], pvpTalents: [] },
      advancedActions: [makeAdvancedAction(MATCH_START + W * 1000, enemyX, 0)],
      spellCastEvents: [
        ...(opts.pressedAtS === undefined
          ? []
          : [makeSpellCastEvent('192058', MATCH_START + opts.pressedAtS * 1000, 'e', 'E1', 'e', 'E1')]),
        // Lightning Bolts, 2 s apart (Storm Conduit takes seconds off the press)
        ...(opts.boltsFromS === undefined
          ? []
          : Array.from({ length: 5 }, (_, k) =>
              makeSpellCastEvent('188196', MATCH_START + (opts.boltsFromS! + 2 * k) * 1000, 'h', 'H', 'e', 'E1'),
            )),
      ],
    } as any);
    for (const a of shaman.advancedActions) (a as any).advancedActorId = 'e';
    const friendCCSummary: any = {
      ccInstances: [{ sourceName: 'E1', sourceId: 'e', spellId: '118905', spellName: 'Capacitor Totem' }],
    };
    const units = [healer, shaman];
    const combat = { startTime: MATCH_START, endTime: MATCH_START + 120_000, units: { h: healer, e: shaman } } as any;
    return analyzeHealerExposureAtBurst(
      [{ fromSeconds: W }] as any,
      [shaman],
      healer,
      { trinketUseTimes: [], ccInstances: [] } as any,
      [friendCCSummary],
      '1505',
      MATCH_START,
      units,
      opts.withCombat === false ? undefined : combat,
    ).flatMap((r) => r.threats.map((t) => t.ccSpellName));
  };

  it('按键在手:30 码外的萨满也列出电能图腾;45 码超出 40 码上限不列', () => {
    expect(run(30)).toEqual(['Capacitor Totem']);
    expect(run(45)).toEqual([]);
  });

  it('近处照旧:15 码内按键在不在手都列', () => {
    expect(run(15)).toEqual(['Capacitor Totem']);
  });

  it('读不到冷却账本(没有对局对象)时只按图腾自己的 21 码', () => {
    expect(run(30, { withCombat: false })).toEqual([]);
    expect(run(15, { withCombat: false })).toEqual(['Capacitor Totem']);
  });

  it('按键刚按过(60 秒冷却内)不列,远近都一样', () => {
    expect(run(30, { pressedAtS: 10 })).toEqual([]);
    expect(run(15, { pressedAtS: 10 })).toEqual([]);
  });

  it('codex 85-tk-L8-T356-1 #1:风暴导管把冷却减到窗口前时,按账本算按键在手,照样列出', () => {
    // pressed at 10 s (60 s), five bolts from 20 s: the ledger has it back
    // before 55 s, the unreduced cooldown not until 70 s
    expect(run(30, { resto: true, pressedAtS: 10, boltsFromS: 20, windowS: 55 })).toEqual(['Capacitor Totem']);
    // without the bolts it is still down at 55 s
    expect(run(30, { resto: true, pressedAtS: 10, windowS: 55 })).toEqual([]);
  });

  it('账本按打印秒读:冷却 1:10.0 转好,1:09.6 的窗口(打印 1:09)还不算在手', () => {
    // 605 39-2 r2: back at 1:59.06, read ready at 1:58.67 through the
    // ledger's 0.5 s slack, and listed at 1:58 (controlListedWhileSpent)
    expect(run(30, { pressedAtS: 10, windowS: 69.6 })).toEqual([]);
    expect(run(15, { pressedAtS: 10, windowS: 69.6 })).toEqual([]);
    expect(run(30, { pressedAtS: 10, windowS: 70.2 })).toEqual(['Capacitor Totem']);
  });
});
