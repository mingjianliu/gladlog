/**
 * Spell mechanic facts (GH #77 first version, user rulings 2026-09-24): the
 * official answers the "could this CC have peeled the attacker" check needs.
 * Everything comes from DB2; nothing here is hand-typed.
 *
 *   · mech         — the CC's mechanic (SpellMechanic id: 5 fleeing, 12 stunned,
 *                    14 incapacitated, 24 horrified, …). SpellCategories.Mechanic,
 *                    else the first non-zero SpellEffect.EffectMechanic
 *                    (Mortal Coil 6789 and Fear 5782 carry it on the effect),
 *                    else ONE EffectTriggerSpell hop, else the mechanic of the
 *                    corpus-observed spells sharing its English name when they
 *                    agree on exactly one. A cast id often carries no mechanic of its own and its
 *                    aura is applied by script, with no DB2 link at all (Storm
 *                    Bolt 107570 → 132169, Shockwave 46968 → 132168); the name
 *                    match is the same "same English name" rule GH #105 uses to
 *                    pair a cast with the aura it landed.
 *   · castMs       — base cast time, SpellMisc.CastingTimeIndex →
 *                    SpellCastTimes.Base. 0 = instant. User 2026-09-24
 *                    ("77只做顺发"): a cast-time CC completes only 59 % of the
 *                    time it is started (peelTruthProbe), so only instant CCs
 *                    are offered.
 *   · immuneMech   — mechanics this aura makes its carrier immune to, from
 *                    `EffectAura = 77` (MECHANIC_IMMUNITY), misc0 = mechanic.
 *                    Applying it also removes an existing effect of that
 *                    mechanic, which is how Berserker Rage breaks a fear. User
 *                    2026-09-24: "战士自己可以解恐 … dps自己的技能要算进去".
 *   · immuneMechMask — raw `EffectAura = 147` (MECHANIC_IMMUNITY_MASK) misc0.
 *                    Its bit order is NOT resolved: on the S2 archive (1 in 20
 *                    files) CCs landed inside Death's Advance 48265 (mask 1887)
 *                    whose mechanics both readings (1 << mech, 1 << (mech − 1))
 *                    call immune — fleeing ×7, disoriented ×3. The runtime
 *                    therefore treats a carrier of a masked aura as UNKNOWN and
 *                    stays silent, never as immune or not immune.
 *   · immuneAll    — `EffectAura = 39` (SCHOOL_IMMUNITY) with misc0 = 127: the
 *                    carrier is immune to every school (Ice Block, Divine
 *                    Shield).
 *   · locksCasting — the carrier cannot cast its other abilities while the aura
 *                    is up: `EffectAura = 60` (MOD_PACIFY_SILENCE) or 263
 *                    (DISABLE_CASTING_EXCEPT_ABILITIES). Ice Block, Dispersion,
 *                    Bladestorm — the probe once offered a Shockwave to a
 *                    Warrior who was inside Bladestorm.
 *   · silenceable  — `SpellCategories.PreventionType` has the silence bit (1):
 *                    the cast is one a silence — and so an interrupt's school
 *                    lockout — prevents. A successful cast of a silenceable
 *                    spell of a locked school is evidence that the lock was
 *                    over (kick-eaten's first-success cut, triage 2026-09-29
 *                    F-K7a / ruling A23). A spell with no SpellCategories row
 *                    (Shadowy Apparition 341263: 125 successes inside a Shadow
 *                    lock on 605 files) gets no flag, and no flag means "no
 *                    evidence", never "not lockable".
 *   · unsilenceable — the spell HAS a SpellCategories row and none of its
 *                    rows carries the silence bit: DB2 says a silence does
 *                    not prevent it (Stormstrike, Mortal Strike, Judgment,
 *                    Dream Breath). Separate from "no flag" on purpose: of
 *                    the casts that went out inside a silence aura on 605
 *                    files, 2,368 had such a row, 2 had the silence bit,
 *                    123 had no row (pet commands, proc rows) — work order
 *                    FT-R1011c follow-up, 2026-10-14.
 *   · pacifyOnly   — `PreventionType` is exactly the pacify bit (2), on
 *                    every row: Judgment, Blade of Justice, Final Verdict,
 *                    Rushing Wind Kick. A silence does not prevent the cast
 *                    (it is `unsilenceable` too) but an interrupt's school
 *                    lockout does — pipeline T46, 605 files, presses of a
 *                    spell of the locked school in the first half of the
 *                    lock (scan5/t46.ts): PreventionType 2 went out 0× and
 *                    was refused "not ready" 33× (whole lock 3 / 54), the
 *                    silence-bit control 7 / 1,371 (61 / 2,733); 6 (pacify +
 *                    no-actions: Gladiator's Badge, Voidblade) went out 4×
 *                    and was never refused (whole lock 10 / 0), so the bit
 *                    alone does not decide and 6 gets no flag. 4 alone
 *                    (Barkskin, Dispersion) 0 / 2 (0 / 9): too thin, no flag.
 *   · ctrlAura     — the loss-of-control aura types the spell's OWN effects
 *                    apply: `EffectAura` 5 (MOD_CONFUSE), 6 (MOD_CHARM), 7
 *                    (MOD_FEAR), 12 (MOD_STUN), and — pipeline T225 — 2
 *                    (MOD_POSSESS: Mind Control 605), 60
 *                    (MOD_PACIFY_SILENCE: every Hex), 177 (AOE_CHARM) and
 *                    298 (the only effect of Asphyxiate 221562; Time Stop
 *                    378441 carries it beside 39 / 118 / 399). `mech` is
 *                    the label of the
 *                    spell — an aura that takes no control carries it too
 *                    (Binding Shot's tether 117405: mechanic 12, a dummy
 *                    aura; Snowdrift's pulse 390171: mechanic 12, a periodic
 *                    damage aura) — so "does this aura itself take control"
 *                    is asked here (pipeline T177: of 1,779 auras the
 *                    mechanic called loss-of-control and no control line
 *                    printed, 1,656 were those two). How the list was
 *                    closed (T225, build 12.1.5.70391): of the observed
 *                    spells whose mechanic is a loss of control and that
 *                    carried none of the first four, the aura types were
 *                    read one by one — 60 ×8 (Hex), 2 ×1, 298 ×1 are
 *                    controls; 56 / 260 / 321 (Hex's transform rows), 226,
 *                    4, 3, 395 and Metamorphosis's own rows are not; 28
 *                    have no aura row at all (cast ids). 60 also sits on
 *                    auras a unit puts on ITSELF (Ice Block, Dispersion,
 *                    Burrow, Ice Cold, Rain from Above, Flying Serpent
 *                    Kick, Emerald Communion): the flag says what the aura
 *                    does to its holder, not who applied it. Silence 27,
 *                    pacify 25, root 26 and disarm 67 are not loss of
 *                    control and have no flag. Absence is "none of these
 *                    types", never "no control".
 *
 * Universe = observedSpellIdsGenerated.json (every id the corpus has seen), so
 * the table cannot be incomplete relative to what a log can contain. An id
 * gets an entry only when at least one field is known; `castMs` is written for
 * every id that has a SpellMisc row, because "instant" and "unknown" must stay
 * distinguishable (unknown never counts as instant).
 */
import fs from "fs-extra";

import { writeArtifact } from "./lib/emit";
import {
  assertColumns,
  fetchTable,
  parseCsv,
  resolveBuild,
} from "./lib/wagoCsv";

const AURA_MECHANIC_IMMUNITY = "77";
const AURA_MECHANIC_IMMUNITY_MASK = "147";
const AURA_SCHOOL_IMMUNITY = "39";
const AURA_MOD_PACIFY_SILENCE = "60";
const AURA_DISABLE_CASTING_EXCEPT_ABILITIES = "263";
/** MOD_POSSESS, MOD_CONFUSE, MOD_CHARM, MOD_FEAR, MOD_STUN,
 * MOD_PACIFY_SILENCE, AOE_CHARM, and 298 (Asphyxiate 221562, Time Stop) */
const CONTROL_AURA_TYPES = new Set([2, 5, 6, 7, 12, 60, 177, 298]);
const ALL_SCHOOLS = 127;
/** SpellCategories.PreventionType bit 1: the cast is prevented by silence. */
const PREVENTION_TYPE_SILENCE = 1;
/** SpellCategories.PreventionType bit 2: the cast is prevented by pacify. */
const PREVENTION_TYPE_PACIFY = 2;
/** SpellMechanic ids that take control away: charmed 1, disoriented 2,
 * fleeing 5, rooted 7, asleep 10, stunned 12, frozen 13, incapacitated 14,
 * polymorphed 17, banished 18, shackled 20, turned 23, horrified 24,
 * sapped 30. Knockback / slow / snare / silence / disarm are not. */
const LOSS_OF_CONTROL_MECHANICS = new Set([
  1, 2, 5, 7, 10, 12, 13, 14, 17, 18, 20, 23, 24, 30,
]);

interface Entry {
  mech?: number;
  /** where `mech` came from when it is not the spell's own DB2 mechanic:
   * its EffectTriggerSpell's ("trigger"), or the unique mechanic of its
   * same-named spells ("name"). Absent: the spell's own row (T448: Solar
   * Beam 78675 carries its triggered interrupt 97547's mechanic 26). */
  mechVia?: "trigger" | "name";
  castMs?: number;
  immuneMech?: number[];
  immuneMechMask?: number;
  immuneAll?: true;
  locksCasting?: true;
  silenceable?: true;
  unsilenceable?: true;
  pacifyOnly?: true;
  weaponRequired?: true;
  ctrlAura?: number[];
}

async function main() {
  const build = await resolveBuild(process.argv[2]);
  const cacheDir = process.env.DATAGEN_CACHE ?? undefined;
  const observed = new Set(
    (
      JSON.parse(
        fs.readFileSync(
          new URL(
            "../../src/data/observedSpellIdsGenerated.json",
            import.meta.url,
          ).pathname,
          "utf8",
        ),
      ) as number[]
    ).map(String),
  );
  const misc = parseCsv(await fetchTable("SpellMisc", build, cacheDir));
  const castTimes = parseCsv(
    await fetchTable("SpellCastTimes", build, cacheDir),
  );
  const cats = parseCsv(await fetchTable("SpellCategories", build, cacheDir));
  const eff = parseCsv(await fetchTable("SpellEffect", build, cacheDir));
  const equipped = parseCsv(
    await fetchTable("SpellEquippedItems", build, cacheDir),
  );
  assertColumns(
    equipped.header,
    ["SpellID", "EquippedItemClass"],
    "SpellEquippedItems",
  );
  assertColumns(
    misc.header,
    ["SpellID", "CastingTimeIndex", "DifficultyID"],
    "SpellMisc",
  );
  assertColumns(castTimes.header, ["ID", "Base"], "SpellCastTimes");
  assertColumns(
    cats.header,
    ["SpellID", "Mechanic", "PreventionType", "DifficultyID"],
    "SpellCategories",
  );
  assertColumns(
    eff.header,
    [
      "SpellID",
      "EffectAura",
      "EffectMechanic",
      "EffectMiscValue_0",
      "EffectTriggerSpell",
      "DifficultyID",
    ],
    "SpellEffect",
  );

  const baseMs = new Map(castTimes.rows.map((r) => [r.ID, Number(r.Base)]));
  const out: Record<string, Entry> = {};
  const entry = (id: string): Entry => (out[id] ??= {});

  for (const r of misc.rows) {
    if (r.DifficultyID !== "0" || !observed.has(r.SpellID)) continue;
    const ms = baseMs.get(r.CastingTimeIndex);
    if (ms !== undefined && entry(r.SpellID).castMs === undefined)
      entry(r.SpellID).castMs = ms;
  }
  const hasCategoriesRow = new Set<string>();
  /** every PreventionType value the spell's rows carry */
  const preventionTypes = new Map<string, Set<number>>();
  const categoryMech = new Set<string>();
  for (const r of cats.rows) {
    if (r.DifficultyID !== "0" || !observed.has(r.SpellID)) continue;
    hasCategoriesRow.add(r.SpellID);
    const m = Number(r.Mechanic);
    if (m > 0) {
      entry(r.SpellID).mech = m;
      categoryMech.add(r.SpellID);
    }
    if ((Number(r.PreventionType) & PREVENTION_TYPE_SILENCE) !== 0)
      entry(r.SpellID).silenceable = true;
    preventionTypes.set(
      r.SpellID,
      (preventionTypes.get(r.SpellID) ?? new Set()).add(
        Number(r.PreventionType),
      ),
    );
  }
  // a SpellCategories row with no silence bit is DB2 saying a silence does
  // NOT prevent the cast — the positive "no" that a missing row is not
  for (const id of hasCategoriesRow)
    if (!out[id]?.silenceable) entry(id).unsilenceable = true;
  // …and a row whose PreventionType is the pacify bit and nothing else is
  // one an interrupt's school lockout prevents all the same (T46)
  for (const [id, types] of preventionTypes)
    if (types.size === 1 && types.has(PREVENTION_TYPE_PACIFY))
      entry(id).pacifyOnly = true;
  // SpellEquippedItems.EquippedItemClass 2 (weapon): the cast needs a weapon,
  // which a disarm takes away — work order 2026-10-14d Part 2 (preview):
  // 605 files, casts inside a disarm aura: weapon-requiring 0 / 163,906,
  // the rest 3,335 / 589,625
  for (const r of equipped.rows)
    if (observed.has(r.SpellID) && r.EquippedItemClass === "2")
      entry(r.SpellID).weaponRequired = true;
  for (const r of eff.rows) {
    if (r.DifficultyID !== "0" || !observed.has(r.SpellID)) continue;
    const e = entry(r.SpellID);
    const mech = Number(r.EffectMechanic);
    // the control's own effect names the CC's mechanic: a loss-of-control
    // one wins over another effect's (corpusFactScan trinketOutOf, 82-4
    // 0:25: Axe Toss 89766 — effect 0 interrupt 26, effect 1 the stun aura,
    // 12 — read as an interrupt, so no stun-breaker could end it). A
    // SpellCategories mechanic stays authoritative.
    if (
      mech > 0 &&
      (e.mech === undefined ||
        (!categoryMech.has(r.SpellID) &&
          !LOSS_OF_CONTROL_MECHANICS.has(e.mech) &&
          LOSS_OF_CONTROL_MECHANICS.has(mech)))
    )
      e.mech = mech;
    const auraType = Number(r.EffectAura);
    if (CONTROL_AURA_TYPES.has(auraType))
      e.ctrlAura = [...new Set([...(e.ctrlAura ?? []), auraType])].sort(
        (a, b) => a - b,
      );
    const misc0 = Number(r.EffectMiscValue_0);
    switch (r.EffectAura) {
      case AURA_MECHANIC_IMMUNITY:
        if (misc0 > 0) {
          e.immuneMech = [...new Set([...(e.immuneMech ?? []), misc0])].sort(
            (a, b) => a - b,
          );
        }
        break;
      case AURA_MECHANIC_IMMUNITY_MASK:
        if (misc0 > 0) e.immuneMechMask = (e.immuneMechMask ?? 0) | misc0;
        break;
      case AURA_SCHOOL_IMMUNITY:
        if (misc0 === ALL_SCHOOLS) e.immuneAll = true;
        break;
      case AURA_MOD_PACIFY_SILENCE:
      case AURA_DISABLE_CASTING_EXCEPT_ABILITIES:
        e.locksCasting = true;
        break;
    }
  }
  // One EffectTriggerSpell hop for mechanic-less cast ids (Storm Bolt
  // 107570 → 132169). Mechanics of ANY spell, observed or not, are eligible
  // as the hop target.
  const mechAny = new Map<string, number>();
  for (const r of cats.rows)
    if (r.DifficultyID === "0" && Number(r.Mechanic) > 0)
      mechAny.set(r.SpellID, Number(r.Mechanic));
  for (const r of eff.rows)
    if (
      r.DifficultyID === "0" &&
      Number(r.EffectMechanic) > 0 &&
      !mechAny.has(r.SpellID)
    )
      mechAny.set(r.SpellID, Number(r.EffectMechanic));
  for (const r of eff.rows) {
    if (r.DifficultyID !== "0" || !observed.has(r.SpellID)) continue;
    const e = out[r.SpellID];
    const trig = r.EffectTriggerSpell;
    if (!trig || trig === "0" || (e && e.mech !== undefined)) continue;
    const m = mechAny.get(trig);
    if (m !== undefined) {
      entry(r.SpellID).mech = m;
      entry(r.SpellID).mechVia = "trigger";
    }
  }
  // Name fallback: the unique mechanic among same-named spells.
  const names = parseCsv(await fetchTable("SpellName", build, cacheDir));
  assertColumns(names.header, ["ID", "Name_lang"], "SpellName");
  const nameOf = new Map(names.rows.map((r) => [r.ID, r.Name_lang]));
  const mechsByName = new Map<string, Set<number>>();
  // Only same-named spells the corpus has seen — DB2 is full of NPC
  // abilities that share a player spell's name — and only loss-of-control
  // mechanics: Shockwave 46968 shares its name with the knockback 441668
  // (mechanic 6) as well as its stun 132168.
  for (const [id, m] of mechAny) {
    if (!observed.has(id) || !LOSS_OF_CONTROL_MECHANICS.has(m)) continue;
    const n = nameOf.get(id);
    if (!n) continue;
    const set = mechsByName.get(n) ?? new Set<number>();
    set.add(m);
    mechsByName.set(n, set);
  }
  for (const id of observed) {
    if (out[id]?.mech !== undefined) continue;
    const n = nameOf.get(id);
    const set = n ? mechsByName.get(n) : undefined;
    if (set && set.size === 1) {
      entry(id).mech = [...set][0]!;
      entry(id).mechVia = "name";
    }
  }
  for (const id of Object.keys(out))
    if (Object.keys(out[id]!).length === 0) delete out[id];

  // Positive and negative controls, asserted before anything is written.
  const expect = (cond: boolean, what: string) => {
    if (!cond) throw new Error(`genSpellMechanics control failed: ${what}`);
  };
  expect(out["853"]?.mech === 12, "Hammer of Justice 853 is a stun (12)");
  expect(out["853"]?.castMs === 0, "Hammer of Justice is instant");
  expect(out["8122"]?.mech === 5, "Psychic Scream 8122 is fleeing (5)");
  expect(
    out["6789"]?.mech === 24,
    "Mortal Coil 6789 is horrified (24, effect-level)",
  );
  expect(out["118"]?.castMs === 1700, "Polymorph 118 has a 1.7 s cast");
  expect(
    out["107570"]?.mech === 12,
    "Storm Bolt cast 107570 resolves its stun through its same-named aura",
  );
  expect(out["46968"]?.mech === 12, "Shockwave cast 46968 resolves to stun");
  expect(
    out["89766"]?.mech === 12,
    "Axe Toss 89766 is a stun (12), not its interrupt effect's 26",
  );
  expect(
    !!out["18499"]?.immuneMech?.includes(5),
    "Berserker Rage 18499 grants fear (5) immunity",
  );
  expect(
    !out["18499"]?.immuneMech?.includes(12),
    "Berserker Rage does NOT grant stun immunity",
  );
  expect(
    !!out["59752"]?.immuneMech?.includes(12),
    "Will to Survive 59752 grants stun immunity",
  );
  expect(!!out["45438"]?.immuneAll, "Ice Block 45438 is immune to all schools");
  expect(!!out["45438"]?.locksCasting, "Ice Block locks casting");
  expect(!!out["227847"]?.locksCasting, "Bladestorm 227847 locks casting");
  expect(!out["853"]?.immuneMech, "Hammer of Justice grants no immunity");
  expect(!out["18499"]?.locksCasting, "Berserker Rage does not lock casting");
  expect(!!out["61295"]?.silenceable, "Riptide 61295 is prevented by silence");
  expect(!!out["118"]?.silenceable, "Polymorph 118 is prevented by silence");
  expect(
    !out["6552"]?.silenceable,
    "Pummel 6552 is a physical ability (pacify, not silence)",
  );
  expect(
    !out["341263"]?.silenceable,
    "Shadowy Apparition 341263 has no SpellCategories row",
  );
  expect(
    !!out["20271"]?.pacifyOnly && !!out["184575"]?.pacifyOnly,
    "Judgment 20271 and Blade of Justice 184575 are pacify-only (PreventionType 2)",
  );
  expect(
    !!out["117526"]?.ctrlAura?.includes(12) && !out["117405"]?.ctrlAura,
    "Binding Shot: the stun 117526 is a stun aura, the tether 117405 is not",
  );
  expect(
    !!out["389831"]?.ctrlAura?.includes(12) && !out["390171"]?.ctrlAura,
    "Snowdrift: the stun 389831 is a stun aura, the pulse 390171 is not",
  );
  expect(
    !!out["51514"]?.ctrlAura?.includes(60) &&
      !!out["605"]?.ctrlAura?.includes(2) &&
      !!out["221562"]?.ctrlAura?.includes(298),
    "Hex 51514 is a pacify-silence aura, Mind Control 605 a possess aura, Asphyxiate 221562 an aura of type 298",
  );
  expect(
    !out["15487"]?.ctrlAura && !out["339"]?.ctrlAura,
    "Silence 15487 and Entangling Roots 339 are not control auras",
  );
  expect(
    !!out["358861"]?.ctrlAura?.includes(7),
    "Cascading Horrors 358861 is a fear aura",
  );
  expect(
    !out["345228"]?.pacifyOnly && !out["22812"]?.pacifyOnly,
    "Gladiator's Badge 345228 (6) and Barkskin 22812 (4) are not pacify-only",
  );

  const outPath = new URL(
    "../../src/data/spellMechanicsGenerated.json",
    import.meta.url,
  ).pathname;
  const sorted = Object.fromEntries(
    Object.entries(out).sort((a, b) => Number(a[0]) - Number(b[0])),
  );
  writeArtifact(
    outPath,
    JSON.stringify({ build, spells: sorted }, null, 1) + "\n",
  );
  const count = (f: (e: Entry) => boolean) =>
    Object.values(out).filter(f).length;
  console.log(
    `spellMechanicsGenerated.json (build ${build}): ${Object.keys(out).length} ids — ` +
      `mech ${count((e) => e.mech !== undefined)}, instant ${count((e) => e.castMs === 0)}, ` +
      `immuneMech ${count((e) => !!e.immuneMech)}, mask ${count((e) => e.immuneMechMask !== undefined)}, ` +
      `immuneAll ${count((e) => !!e.immuneAll)}, locksCasting ${count((e) => !!e.locksCasting)}, ` +
      `silenceable ${count((e) => !!e.silenceable)}, unsilenceable ${count((e) => !!e.unsilenceable)}, ` +
      `pacifyOnly ${count((e) => !!e.pacifyOnly)}, ctrlAura ${count((e) => !!e.ctrlAura)}`,
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
