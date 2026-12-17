#!/usr/bin/env python3
"""Compare experimental defense lines with independent CSV decoding of raw rounds."""
import argparse
from collections import Counter, defaultdict
import csv
from dataclasses import dataclass
from functools import lru_cache
import gzip
import json
from pathlib import Path
import re

AMS = '410358'
AMS_LINE = re.compile(r'^(\d+:\d\d)\s+\[ENEMY DEF\]\s+(\d+)\([^)]*\).*?: Anti-Magic Shell → (\d+)\([^)]*\)')
WINDOW = re.compile(r'\[KILL WINDOW\]\s+(\d+:\d\d)–(\d+:\d\d) on .*?\(([^()]+)\):.*?\(defenseless (\d+:\d\d)–(\d+:\d\d)\)')
AMOUNT = re.compile(r'\babsorb(?:ed)? ([\d.]+)k\b')
DURATION = re.compile(r'\b([\d.]+)s\b')
CLOCK = re.compile(r'\S+ (\d+):(\d+):(\d+)\.(\d+)')
KINDS = {'SPELL_CAST_SUCCESS': 'cast', 'SPELL_AURA_APPLIED': 'applied',
         'SPELL_AURA_REFRESH': 'refresh', 'SPELL_AURA_REMOVED': 'removed',
         'SPELL_ABSORBED': 'absorb', 'UNIT_DIED': 'death', 'ARENA_MATCH_END': 'end'}


@dataclass(frozen=True)
class Row:
    t: int
    no: int
    kind: str
    source: str = ''
    target: str = ''
    spell: str = ''
    amount: int | None = None

    def json(self):
        return {'ms': self.t, 'line': self.no, 'kind': self.kind,
                'source': self.source, 'target': self.target,
                'spell': self.spell, 'amount': self.amount}


def msec(stamp):
    h, m, s, sub = CLOCK.match(stamp).groups()
    return (int(h) * 3600 + int(m) * 60 + int(s)) * 1000 + int((sub + '00')[:3])


def seconds(text):
    minute, second = text.split(':')
    return int(minute) * 60 + int(second)


def parse_number(text):
    return int(text) if re.fullmatch(r'-?\d+', text) else None


@lru_cache(maxsize=20)
def read_round(path, desired_round):
    rows = []
    bracket = None
    rd = 0
    opener = gzip.open if path.endswith('.gz') else open
    with opener(path, 'rt', encoding='utf-8', errors='replace') as handle:
        for number, line in enumerate(handle, 1):
            clock, sep, payload = line.partition('  ')
            if not sep or not CLOCK.match(clock):
                continue
            event = payload.partition(',')[0]
            if event == 'ARENA_MATCH_START':
                rd += 1
                if rd > desired_round:
                    break
                start = msec(clock)
                bracket = payload.split(',')[-2]
            if rd != desired_round or event not in KINDS:
                continue
            t = (msec(clock) - start + 43_200_000) % 86_400_000 - 43_200_000
            kind = KINDS[event]
            if kind == 'end':
                rows.append(Row(t, number, kind))
                continue
            fields = next(csv.reader([payload]))[1:]
            if len(fields) < 8:
                continue
            target = fields[4]
            if not target.startswith('Player-') and kind not in ('cast',):
                continue
            if kind == 'death':
                if len(fields) <= 8 or fields[8] != '1':
                    rows.append(Row(t, number, kind, fields[0], target))
                continue
            if kind == 'absorb':
                k = 8 if len(fields) == 18 else 11
                if len(fields) <= k + 7:
                    continue
                rows.append(Row(t, number, kind, fields[k], target, fields[k+4], parse_number(fields[k+7])))
            elif len(fields) >= 11:
                amount = parse_number(fields[12]) if len(fields) > 12 and fields[11] == 'BUFF' else None
                rows.append(Row(t, number, kind, fields[0], target, fields[8], amount))
    return bracket, sorted(rows, key=lambda row: (row.t, row.no))


def public_amount(text):
    value = AMOUNT.search(text)
    if not value:
        return None
    term = value[1]
    decimals = len(term.partition('.')[2])
    return float(term) * 1000, 500 * 10 ** (-decimals)


def close_enough(amount, printed):
    return printed is not None and abs(printed[0] - amount) <= printed[1]


def public_duration(text):
    duration = DURATION.search(text.partition('Anti-Magic Shell')[2].partition(' (target at')[0])
    return float(duration[1]) * 1000 if duration else None


def assess_ams(before, after, pid, rows, end, end_row):
    opening = AMS_LINE.match(after)
    second, caster, target = seconds(opening[1]), pid.get(opening[2]), pid.get(opening[3])
    printed = public_amount(after)
    old_printed = public_amount(before)
    new_duration = public_duration(after)
    old_duration = public_duration(before)
    evidence = {'before': before, 'after': after, 'source': caster, 'target': target,
                'displaySecond': second, 'durationChanged': old_duration != new_duration}
    cohort = [e for e in rows if e.source == caster and e.target == target and e.spell == AMS]
    casts_here = [e for e in cohort if e.kind == 'cast' and e.t // 1000 == second]
    apps_here = [e for e in cohort if e.kind == 'applied' and e.t // 1000 == second]
    aura_only = '[no press logged]' in after
    anchors = apps_here if aura_only else casts_here or apps_here
    if not caster or not target or len(anchors) != 1:
        return {**evidence, 'amount': 'unmatched-opening', 'duration': 'unmatched-opening',
                'possibleOpenings': [e.json() for e in anchors]}
    anchor, = anchors
    next_press = next((e for e in cohort if e.kind == 'cast' and e.t > anchor.t + 50), None)
    upper = min(end, next_press.t - 1 if next_press else end)
    aura = next((e for e in cohort if e.kind == 'applied' and anchor.t - 50 <= e.t <= min(upper, anchor.t + 6000)), None)
    initial = aura.t if aura else anchor.t
    # The same copy can be restated after visibility loss. Its exact-source
    # REMOVED still closes that copy unless another targeted press intervenes.
    removal = next((e for e in cohort if e.kind == 'removed' and initial <= e.t <= upper), None)
    died = next((e for e in rows if e.kind == 'death' and e.target == target and initial <= e.t <= upper), None)
    if died and ('target died' in after or 'ended at their death' in after):
        upper = min(upper, died.t)
    if removal:
        upper = min(upper, removal.t)
    elif new_duration is not None:
        upper = min(upper, round(initial + new_duration + 50))
    hits = [e for e in cohort if e.kind == 'absorb' and e.amount and min(initial, anchor.t) <= e.t <= upper]
    same_press_late_hits = [e for e in cohort if e.kind == 'absorb' and e.amount and upper < e.t <= upper + 20]
    exact = sum(e.amount for e in hits)
    with_tail = exact + sum(e.amount for e in same_press_late_hits)
    if not aura and not hits:
        amount_verdict = 'missing-raw-aura-and-absorbs'
    elif printed is None:
        amount_verdict = 'amount-omitted-despite-raw-evidence' if exact >= 500 else 'no-amount-claimed'
    elif close_enough(exact, printed):
        amount_verdict = 'matches-raw'
    elif same_press_late_hits and close_enough(with_tail, printed):
        amount_verdict = 'matches-with-boundary-tail'
    elif not (removal or died):
        amount_verdict = 'uncertain-end-and-amount'
    else:
        amount_verdict = 'amount-differs-from-raw'
    duration_verdict = 'amount-only-line' if new_duration is None else 'end-unobserved'
    possible_ends = [e for e in (removal, died) if e and e.t <= end]
    if end_row and 'round ended' in after and end_row.t >= initial:
        possible_ends.append(end_row)
    if new_duration is not None and aura and possible_ends:
        # Aura, press and death teardown can differ by a few logged ms.
        durations = [e.t - start for e in possible_ends for start in (initial, anchor.t)]
        duration_verdict = 'matches-raw' if min(abs(d - new_duration) for d in durations) <= 55 else 'duration-differs-from-raw'
    before_amount = ('missing' if old_printed is None else 'matches-raw' if close_enough(exact, old_printed) else 'differs')
    return {**evidence, 'amount': amount_verdict, 'beforeAmount': before_amount,
            'duration': duration_verdict, 'rawAmount': exact,
            'printedAmount': printed[0] if printed else None, 'rawWindow': [min(initial, anchor.t), upper],
            'preVisibleAmount': sum(e.amount for e in hits if e.t < initial),
            'rows': [e.json() for e in [anchor, aura, *hits, removal, died, end_row if 'round ended' in after else None] if e],
            'nearRemovalRows': [e.json() for e in same_press_late_hits]}


def assess_shields(lives, rows, absolute_start):
    by_target = defaultdict(list)
    for row in rows:
        by_target[row.target].append(row)
    output = []
    for life in lives:
        evidence = life['evidence']
        target, caster, shield = life['holderId'], life['casterId'], life['spellId']
        carrier = evidence['carrierId']
        press, landed, relisted = (evidence[k] - absolute_start for k in ('pressMs', 'landedMs', 'relistedMs'))
        claimed_hits = {t - absolute_start for t in evidence['hits']}
        target_rows = by_target[target]
        press_rows = [e for e in target_rows if e.kind == 'cast' and e.source == caster and e.t == press]
        carrier_rows = [e for e in target_rows if e.source == caster and e.spell == carrier and landed <= e.t <= max(claimed_hits, default=relisted)]
        land_rows = [e for e in carrier_rows if e.kind in ('applied', 'refresh') and e.t == landed]
        relist_rows = [e for e in carrier_rows if e.kind == 'applied' and e.t == relisted]
        batch_size = sum(e.kind == 'applied' and abs(e.t - relisted) <= 5 for e in target_rows)
        hit_rows = [e for e in target_rows if e.kind == 'absorb' and e.source == caster and e.spell == shield and e.t in claimed_hits and e.amount]
        covered_hits = [e for e in hit_rows if any(s['fromMs'] <= absolute_start + e.t <= s['toMs'] for s in life['coverage'])]
        # The carrier schedules a pulse. Its removal can be logged a few ms
        # before the pulse's shield APPLIED, and cannot end that shield itself.
        shield_start = life['logged']['fromMs'] - absolute_start
        pulse = [e for e in target_rows if e.source == caster and e.spell == shield
                 and e.kind in ('applied', 'refresh') and e.t == shield_start]
        late_removals = [e for e in carrier_rows if e.kind == 'removed' and shield_start > e.t + 20]
        prior_closes = [e for e in target_rows if e.spell == carrier and e.kind == 'removed' and e.t >= press and e.t < landed and e.source == caster]
        if len(press_rows) != 1 or not land_rows or not relist_rows or batch_size < 6:
            verdict = 'link-incomplete'
        elif {e.t for e in covered_hits} != claimed_hits:
            verdict = 'claimed-hit-missing-or-not-covered'
        elif late_removals or prior_closes:
            verdict = 'intervening-carrier-removal'
        elif not claimed_hits:
            verdict = 'no-absorb-proof'
        else:
            verdict = 'raw-chain-supported'
        output.append({'via': evidence['via'], 'target': target, 'source': caster, 'shield': shield,
                       'carrier': carrier, 'pressMs': press, 'batchSize': batch_size, 'verdict': verdict,
                       'coverage': [[s['fromMs'] - absolute_start, s['toMs'] - absolute_start] for s in life['coverage']],
                       'hits': [e.json() for e in covered_hits],
                       'rows': [e.json() for e in [*press_rows, *land_rows, *relist_rows, *pulse, *prior_closes, *late_removals]]})
    return output


def assess_windows(before, after, checked_shields, names, rows):
    def spans(lines):
        out = []
        for line in lines:
            m = WINDOW.search(line)
            if m:
                lo, hi = seconds(m[4]), seconds(m[5])
                out.append((names.get(m[3]), lo, hi, seconds(m[1]), seconds(m[2]), line))
        return out

    old, new = spans(before), spans(after)
    def scan(windows):
        output = []
        for target, lo, hi, shown_lo, shown_hi, line in windows:
            corroborated = [e for l in checked_shields if l['target'] == target and l['verdict'] == 'raw-chain-supported'
                            for e in l['hits']]
            hits = [e for e in corroborated if lo * 1000 + 1000 <= e['ms'] < hi * 1000]
            boundary = [e for e in corroborated if e['ms'] // 1000 in (lo, hi)]
            totals = Counter()
            for e in rows:
                if (e.kind == 'absorb' and e.target == target and e.amount and
                    shown_lo * 1000 <= e.t < (shown_hi + 1) * 1000):
                    totals[e.spell] += e.amount
            output.append({'line': line, 'target': target, 'confirmedInteriorAbsorbs': hits,
                           'boundaryAbsorbs': boundary, 'rawAbsorbBySpellOnWholeDisplayedSeconds': totals})
        return output
    return {'before': scan(old), 'after': scan(new)}


def round_end(rows, bracket, text, names):
    log_end = next((e for e in reversed(rows) if e.kind == 'end'), None)
    eligible_deaths = [e for e in rows if e.kind == 'death' and e.target in names.values()]
    if bracket == 'Rated Solo Shuffle' and eligible_deaths:
        return eligible_deaths[0]
    rendered = re.search(r'^(\d+:\d\d)\s+\[MATCH END\].*nothing after this death is read', text, re.M)
    if rendered:
        same_second = [e for e in eligible_deaths if e.t // 1000 == seconds(rendered[1])]
        if len(same_second) == 1:
            return same_second[0]
    return log_end


def main():
    argp = argparse.ArgumentParser(description=__doc__)
    argp.add_argument('run', type=Path, help='Local experiment data directory')
    argp.add_argument('--directory', default='out')
    argp.add_argument('--output', default='defcheck.json')
    args = argp.parse_args()
    run = args.run.resolve()
    manifest = json.loads((run / 'manifest.json').read_text())
    league = {'viewsRead': 0, 'viewsDefenseChanged': 0, 'missingViews': [], 'errors': [], 'findings': []}
    dedupe = set()
    counters = defaultdict(Counter)
    for i, manifest_row in enumerate(manifest, 1):
        fname = run / args.directory / f'{i}.gz'
        if not fname.exists():
            league['missingViews'].append(i)
            continue
        try:
            with gzip.open(fname, 'rt') as f:
                data = json.load(f)
            league['viewsRead'] += 1
            if not data['audit']['defense']:
                continue
            league['viewsDefenseChanged'] += 1
            _, match, filename, rd, _, _ = manifest_row
            before, after = data['diff']['before'], data['diff']['after']
            bracket, rows = read_round(filename, rd)
            if bracket is None:
                raise ValueError(f'Cannot locate numbered round {rd} in raw log')
            names = {u['name']: u['id'] for u in data['players']}
            ids = {p: names.get(n) for p, n in re.findall(r'<unit id="(\d+)" name="([^"]+)"', data['text'])}
            end_row = round_end(rows, bracket, data['text'], names)
            end = end_row.t if end_row else rows[-1].t
            old_ams = {AMS_LINE.match(line).groups(): line for line in before if AMS_LINE.match(line)}
            new_ams = {AMS_LINE.match(line).groups(): line for line in after if AMS_LINE.match(line)}
            found = {'view': i, 'match': match, 'round': rd, 'ams': [], 'shields': [], 'windows': {}}
            for k, line in new_ams.items():
                item = assess_ams(old_ams.get(k, ''), line, ids, rows, end, end_row)
                key = (match, rd, item['source'], item['target'], item['displaySecond'])
                item['duplicateView'] = key in dedupe
                if key not in dedupe:
                    counters['amsAmount'][item['amount']] += 1
                    counters['amsDuration'][item['duration']] += 1
                    counters['amsOldAmount'][item.get('beforeAmount', 'unmatched')] += 1
                    counters['amsDurationChanged'][str(item['durationChanged']).lower()] += 1
                dedupe.add(key)
                found['ams'].append(item)
            if old_ams.keys() - new_ams.keys():
                found['amsRemoved'] = [old_ams[k] for k in sorted(old_ams.keys() - new_ams.keys())]
                counters['amsRemoved']['views'] += 1
            found['shields'] = assess_shields(data['audit']['shield'], rows, data['start'])
            for item in found['shields']:
                key = (match, rd, item['source'], item['target'], item['shield'], item['pressMs'], str(item['hits']))
                if key not in dedupe:
                    counters['shieldEvidence'][item['verdict']] += 1
                dedupe.add(key)
            found['windows'] = assess_windows(before, after, found['shields'], names, rows)
            for arm, windows in found['windows'].items():
                for w in windows:
                    counters['windowViews'][f'{arm}-with-interior-hit' if w['confirmedInteriorAbsorbs'] else f'{arm}-boundary-hit-only' if w['boundaryAbsorbs'] else f'{arm}-no-proven-hit'] += 1
            league['findings'].append(found)
        except (EOFError, OSError, ValueError, KeyError, IndexError) as exc:
            league['errors'].append([i, str(exc)])
    league['summary'] = counters
    dest = run / args.output
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix('.tmp')
    tmp.write_text(json.dumps(league, indent=2, ensure_ascii=False) + '\n')
    tmp.replace(dest)
    print(json.dumps({k: v for k, v in league.items() if k not in ('missingViews', 'findings')}, indent=2, ensure_ascii=False))


if __name__ == '__main__':
    main()
