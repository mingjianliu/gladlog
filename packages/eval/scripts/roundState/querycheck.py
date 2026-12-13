#!/usr/bin/env python3
"""Audit the real query entry point against saved frames, without reparsing logs."""
import argparse
from collections import Counter
from concurrent.futures import ProcessPoolExecutor
import gzip
import json
import math
from pathlib import Path
import subprocess
import sys

from query import query


def audit(item):
    root, view = item
    with gzip.open(root / 'out' / f'{view}.gz', 'rt') as source:
        data = json.load(source)
    players = data['players']
    frames = data['frames']
    checks = Counter(views=1)
    issues = []

    def require(condition, label, example=None):
        checks[label + 'Checks'] += 1
        if not condition:
            checks[label + 'Errors'] += 1
            issues.append({'rule': label, 'example': example})

    require(all(f['t'] == i / 2 and len(f['units']) == len(players)
                for i, f in enumerate(frames)), 'frameGrid')
    idx = view % len(frames)
    # Deliberately seek near the right edge of a bin, where a nearest-frame
    # implementation could read future events. Rotate the selected player.
    first_death = min((event['t'] for event in data['deaths']), default=None)
    now = frames[idx]['t'] + 0.499
    if first_death is not None:
        now = min(now, first_death)
    slot = view % len(players) + 1
    expected = frames[idx]['units'][slot - 1]
    live = query(root, view, now, slot, None, 'live')
    review = query(root, view, now, slot, None, 'review')
    require(live['t'] <= now and live['t'] == frames[idx]['t'], 'floorSeek', [now, live['t']])
    require(live['player'] == players[slot - 1] and live['roster'] == players and live['state'] == expected,
            'playerSelection', slot)
    require(live['mode'] == 'live' and 'roundReview' not in live and live['lineOfSight'] == 'unknown', 'liveIsolation')
    retrospective = dict(requestedSecond=now, sampledSecond=frames[idx]['t'],
                         lastSampleSecond=frames[-1]['t'], firstDeathSecond=first_death,
                         notes=data['notes'], deaths=data['deaths'], candidates=data['candidates'],
                         differences=data['diff'], evidence={k: data['audit'][k] for k in ('cc', 'cd', 'shield')})
    require(review.get('roundReview') == retrospective and review['mode'] == 'review', 'reviewEvidence')
    require(review['state'] == live['state'] and review['t'] == live['t'], 'sameStoredSnapshot')
    if expected['pos'] is not None:
        ax, ay = expected['pos']
        distances = {p['id']: round(math.hypot(ax - u['pos'][0], ay - u['pos'][1]), 2)
                     for p, u in zip(players, frames[idx]['units'])
                     if u['pos'] is not None and p['id'] != players[slot - 1]['id']}
        require(live.get('sampleDistances') == distances, 'sampleDistance')
    else:
        require('sampleDistances' not in live, 'missingPosition')

    original = expected['cooldowns']
    skill = '__absent_querycheck_skill__'
    if original and view % 3 != 0:
        chosen = original[view % len(original)]
        skill = chosen['id'] if view % 3 == 1 else chosen['name'].swapcase()[:max(1, len(chosen['name']) // 2)]
    wanted = [c for c in original if c['id'] == skill or skill.casefold() in c['name'].casefold()]
    result = query(root, view, now, slot, skill, 'live')
    require(result['state']['cooldowns'] == wanted and (result.get('readiness') == 'unknown') == (not wanted), 'skillFilter', skill)

    # Inspect every saved live frame for future event claims. Modeled recharge
    # and lock ends are predictions, so only observational anchors are checked.
    future = []
    for frame in frames:
        at = data['start'] + round(frame['t'] * 1000)
        for player, unit in zip(players, frame['units']):
            checks['liveUnitFrames'] += 1
            source_ms = unit.get('sampleMs')
            if source_ms is not None and source_ms > at:
                future.append((frame['t'], player['id'], 'sampleMs', source_ms - at))
            for group, field in (('controls', 'from'), ('effects', 'from'), ('cooldowns', 'pressMs')):
                for e in unit[group]:
                    stamp = e.get(field)
                    if stamp is not None and stamp > at:
                        future.append((frame['t'], player['id'], group, stamp - at))
                    if group == 'controls' and e.get('to') is not None:
                        future.append((frame['t'], player['id'], 'control-observed-end', e['to'] - at))
    require(not future, 'liveNoFutureObservation', future[:10])
    checks['liveFutureObservationCount'] += len(future)

    invalid = (frames[-1]['t'] + 0.5, 1) if view % 2 == 0 else (0, len(players) + 1)
    try:
        query(root, view, *invalid, None, 'live')
    except ValueError:
        checks['outOfBoundsRejected'] += 1
    else:
        issues.append({'rule': 'out-of-bounds-accepted', 'example': invalid})
        checks['outOfBoundsAccepted'] += 1
    # A fractional death is a known replay cutoff even when the last saved
    # half-second bin extends farther. Report this API behavior separately.
    if first_death is not None:
        upper = frames[-1]['t'] + 0.5
        if first_death < upper:
            for mode in ('live', 'review'):
                checks['postDeathFractionQueries'] += 1
                second = (first_death + upper) / 2
                try:
                    tail = query(root, view, second, slot, None, mode)
                except ValueError:
                    checks['postDeathFractionRejected'] += 1
                else:
                    checks['postDeathFractionClampedToLastFrame'] += 1
                    issues.append({'rule': 'after-recorded-first-death-served',
                                   'example': [mode, first_death, second, tail['t']]})
    return view, checks, issues, [f'查询核对 · 请求 {now:.3f} 秒，返回 {live["t"]:.1f} 秒与第 {slot} 位 {live["player"]["spec"]}。',
                                  '查询模式 · 实时与复盘读取同一已存帧，复盘额外附回合的死亡、对账与证据。']


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('run', type=Path)
    ap.add_argument('--workers', type=int, default=4)
    args = ap.parse_args()
    manifest = json.loads((args.run / 'manifest.json').read_text())
    items = [(args.run, i) for i in range(1, len(manifest) + 1)]
    summary = Counter()
    details = {}
    views = {}
    with ProcessPoolExecutor(max_workers=args.workers) as pool:
        for view, counts, issues, notes in pool.map(audit, items, chunksize=4):
            summary.update(counts)
            views[view] = notes
            if issues:
                details[view] = issues
    try:
        query(args.run, 1, 0, 1, None, 'not-a-mode')
    except ValueError:
        direct_rejected = True
    else:
        direct_rejected = False
    cli = subprocess.run([sys.executable, str(Path(__file__).with_name('query.py')), str(args.run), '1', '0', '1',
                          '--mode', 'not-a-mode'], capture_output=True, text=True, check=False)
    checks = {'directFunctionRejectsUnknownMode': direct_rejected,
              'cliRejectsUnknownMode': cli.returncode == 2 and 'invalid choice' in cli.stderr}
    folder = args.run / 'components'
    folder.mkdir(exist_ok=True)
    (folder / 'querycheck.json').write_text(json.dumps({'summary': summary, 'apiValidation': checks, 'views': views,
                                                       'observations': details}, ensure_ascii=False, indent=2) + '\n')
    print(json.dumps({'summary': summary, 'apiValidation': checks}, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
