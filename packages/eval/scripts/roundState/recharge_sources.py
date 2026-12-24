"""Regenerate the shared observed haste index from the pinned DB2 cache."""
import argparse
import csv
import json
import os
from pathlib import Path

HERE = Path(__file__).resolve().parent
DATA = HERE.parents[2] / 'analysis/src/data'
CACHE = Path(os.getenv('DATAGEN_CACHE', str(Path.home() / '.cache/gladlog-datagen')))
BUILD = "12.1.7.71319"
# SpellEffect rows. Restricted forms, scripted values, passive grants and
# unidentified modifiers remain visible as evidence gaps, never auto-priced.
LUST = {301625, 301627, 892377, 856, 21919, 68537, 708375, 1027169, 1179783}
FIXED = {26297, 266030, 449646, 391876, 407065}


def generate():
    observed = set(json.loads((DATA / 'observedSpellIdsGenerated.json').read_text()))
    inv = json.loads((DATA / 'talentEffectInventoryGenerated.json').read_text())
    assert inv['_meta']['build'] == BUILD
    observed.update(int(r['spellId']) for r in inv['rows'] if r['aura'] == 193)
    durations = json.loads((DATA / 'spellEffectGenerated.json').read_text())
    fixed, lust, candidates = {}, {}, set()
    with (CACHE / f'SpellEffect-{BUILD}.csv').open() as f:
        for r in csv.DictReader(f):
            spell, row = r['SpellID'], int(r['ID'])
            if int(r['DifficultyID']) or (int(spell) not in observed and row not in LUST):
                continue
            kind = int(r['EffectAura'])
            if kind == 193 or (kind == 189 and int(r['EffectMiscValue_0']) & 917504):
                candidates.add(int(spell))
            if kind != 193 or (row not in LUST and int(spell) not in FIXED):
                continue
            assert int(r['Effect']) == 6 and int(r['EffectMiscValue_0']) == 0
            assert all(int(r[f'EffectSpellClassMask_{i}']) == 0 for i in range(4))
            pct = float(r['EffectBasePointsF']) * float(r['PvpMultiplier'])
            assert pct > 0
            if durations.get(spell, {}).get('durationSeconds', 0) > 0:
                group = lust if row in LUST else fixed
                assert spell not in group
                group[spell] = [row, pct]
    assert set(map(int, fixed)) == FIXED
    # Reviewed single-stack self buffs. SimC buff_t uses attribute 436 to
    # retain residual duration, and 489 to disable refresh altogether.
    refresh = {'390692': '256', '407065': '70', '266030': '267', '391876': '103'}
    carry = []
    seen = set()
    with (CACHE / f'SpellMisc-{BUILD}.csv').open() as f:
        for r in csv.DictReader(f):
            spell = r['SpellID']
            if int(r['DifficultyID']) or spell not in refresh:
                continue
            assert spell not in seen and not int(r['Attributes_15']) & (1 << 9)
            seen.add(spell)
            if int(r['Attributes_13']) & (1 << 20):
                carry.append(spell)
    assert seen == refresh.keys() and carry == ['407065']
    return dict(build=BUILD, bloodlust=lust, fixed=fixed, refresh=refresh,
                carry=carry, candidates=sorted(candidates))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true')
    path = DATA / 'rechargeSources.json'
    data = generate()
    if parser.parse_args().check:
        if data != json.loads(path.read_text()):
            raise SystemExit('rechargeSources.json is stale')
    else:
        path.write_text(json.dumps(data, ensure_ascii=False) + '\n')
