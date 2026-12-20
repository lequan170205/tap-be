# Turns a vector-read page into per-system readings in the app's format.
import re
from vread import q_to_d, ev_len, EPS

STEP_TOL = 0.2

def time_len(t):
    # a mixed meter ("2/4+3/4") allows its longest measure
    ls = [int(m.group(1)) * 4 / int(m.group(2)) for m in (re.match(r'^(\d+)/(\d+)$', p) for p in (t or '').split('+')) if m]
    return max(ls) if ls else None


def build(P, carry_time=None):
    """Returns list of systems: dict(staves=[staff idx], read=..., heads=[...], bars=[...])."""
    S, sp = P['S'], P['sp']
    out = []
    hid = {}
    for i, h in enumerate(P['heads']):
        h['id'] = i + 1
    cur_time = carry_time
    for si, sysst in enumerate(P['systems']):
        top = P['S'][sysst[0]]
        x0 = min(S[k]['x0'] for k in sysst); x1 = max(S[k]['x1'] for k in sysst)
        bars = [b for b in P['BAR'].get(si, []) if not b['start']]
        bars.sort(key=lambda b: b['x'])
        cuts = [x0] + [b['x'] for b in bars] + [x1 + 1]
        infos = [P['staffinfo'][k] for k in sysst]
        # time signatures on the top staff of the system
        times = infos[0]['times']
        sys_time = None
        groups = [g for g in P['groups'] if g['staff'] in sysst]
        rests = [r for r in P['rests'] if r['staff'] in sysst]
        first_item = min([g['x'] for g in groups] + [r['x'] for r in rests] + [x1])
        mid_times = []
        for tx, t in times:
            if tx < first_item: sys_time = t
            else: mid_times.append((tx, t))
        if sys_time: cur_time = sys_time
        # volta brackets: "1." / "2." in Times above the top staff
        voltas = []
        for w in P['words']:
            if not w['font'].startswith('TimesNewRoman') and not w['font'].startswith('PlantinMT') and not w['font'].startswith('VNI-Times'): continue
            mm = re.match(r'^([1-4])\.?$', w['t'])
            if not mm: continue
            if not (top['top'] - 7 * sp <= w['y'] <= top['top'] + 0.2 * sp and x0 - sp <= w['x'] <= x1): continue
            # the bracket line: horizontal, above the number, starting left of it
            hl = [l for l in P['L'] if abs(l['y0'] - l['y1']) < 0.05 and abs(l['x1'] - l['x0']) > 2 * sp and w['y'] - 4 * sp < l['y0'] < w['y'] and min(l['x0'], l['x1']) <= w['x'] + 1.0 and max(l['x0'], l['x1']) > w['x'] + sp]
            if hl:
                l = min(hl, key=lambda l: abs(min(l['x0'], l['x1']) - w['x']))
                voltas.append(dict(n=int(mm.group(1)), xa=min(l['x0'], l['x1']), xb=max(l['x0'], l['x1'])))
            else:
                voltas.append(dict(n=int(mm.group(1)), xa=w['x'] - sp, xb=w['x'] + 4 * sp, guess=True))
        texts = []
        for w in P['words']:
            if re.search(r'(?i)^fine\.?$|^d\.\s?c\.?', w['t']) and top['top'] - 6 * sp <= w['y'] <= S[sysst[-1]]['bottom'] + 6 * sp and x0 <= w['x'] <= x1:
                texts.append(w)
        measures = []
        seg_list = []
        for i in range(len(cuts) - 1):
            a, b = cuts[i], cuts[i + 1]
            ins = lambda x: a < x < b
            gs = [g for g in groups if ins(g['x'])]
            rs = [r for r in rests if ins(r['x'])]
            if not gs and not rs: continue
            seg_list.append((i, a, b, gs, rs))
        for (i, a, b, gs, rs) in seg_list:
            startbar = bars[i - 1] if i - 1 >= 0 else None
            endbar = bars[i] if i < len(bars) else None
            m = {'staves': [], 'bars': {}}
            if startbar and startbar['repeatStart']: m['bars']['repeatStart'] = True
            if endbar and endbar['repeatEnd']: m['bars']['repeatEnd'] = True
            if endbar and not endbar['repeatEnd'] and not endbar['repeatStart']:
                if endbar['heavy']: m['bars']['end'] = 'final'
                elif endbar['double']: m['bars']['end'] = 'double'
            mid = (max(a, first_item - sp) + b) / 2
            for v in voltas:
                if v['xa'] - 0.5 * sp < mid < v['xb'] + 0.5 * sp and min(v['xb'], b) - max(v['xa'], a) > 0.3 * (b - max(a, first_item - sp)):
                    m['bars']['volta'] = v['n']
            for tx, t in mid_times:
                if a - sp < tx < b and tx < min([g['x'] for g in gs] + [r['x'] for r in rs] + [b]):
                    m['time'] = t; cur_time = t
            # a new key signature right after the barline that opens this measure
            first_x = min([g['x'] for g in gs] + [r['x'] for r in rs] + [b])
            keys = [next((key for (kx, key) in P.get('key_changes', {}).get(k, []) if a - 0.5 * sp <= kx < first_x), None) for k in sysst]
            if any(kk is not None for kk in keys): m['keys'] = keys
            for w in texts:
                if a - sp <= w['x'] <= b:
                    m['text'] = (m.get('text', '') + ' ' + w['t']).strip()
            # "ĐK:" (VNI "ÑK:") in the lyrics just before this measure's first note: the refrain starts here
            before = max([g['x'] for g in groups if g['x'] < first_x - 0.5 * sp] + [r['x'] for r in rests if r['x'] < first_x - 0.5 * sp] + [x0 - 8 * sp])
            if any(re.match(r'^[ÑĐ][Kk]\s*[:.]?(\s|$)', w['t']) and before < w['x'] <= first_x + sp and top['top'] < w['y'] < S[sysst[-1]]['bottom'] + 10 * sp for w in P['words']):
                m['refrain'] = True
            mlen = time_len(cur_time)
            for k in sysst:
                sg = [g for g in gs if g['staff'] == k]
                sr = [r for r in rs if r['staff'] == k]
                m['staves'].append(assemble(sg, sr, S[k], mlen))
            fit_rests(m)
            repair(m, mlen, sp)
            pad_lead(m, sp)
            measures.append(m)
        out.append(dict(staves=sysst, read=dict(staves=[{'clef': inf['clef'] or None, 'key': inf['key']} for inf in infos], time=sys_time, measures=measures), bars=bars, cur_time=cur_time))
    return out, cur_time


def assemble(groups, rests, s, mlen):
    # a whole-measure rest is all its voice has: the notes and the other rests are the other voice's
    mr = [r for r in rests if r['q'] == 'measure']
    if len(mr) == 1 and groups:
        r = mr[0]
        hy = [h['y'] for g in groups for h in g['heads']]
        v = r.get('voice') or ('U' if r['y'] < min(hy) else ('L' if r['y'] > max(hy) else None))
        if v:
            U, L = assemble_with(groups, [x for x in rests if x is not r], s, mlen, 'share')
            if len(U) == len(L) and all(a is b for a, b in zip(U, L)):
                e = {'r': True, '_x': r['gx'], '_m': True}
                e.update(q_to_d(mlen or sum(ev_len(x) for x in U) or 4) or {'d': '1'})
                return {'upper': [e], 'lower': U} if v == 'U' else {'upper': U, 'lower': [e]}
    best = None
    # a head shared by an up and a down stem: the bare stem may stand for the flagged one
    alt = []
    for g in groups:
        for o in groups:
            if g is not o and g['dir'] == 'up' and o['dir'] == 'down' and set(map(id, g['heads'])) & set(map(id, o['heads'])) and (g['q'], g['dot']) != (o['q'], o['dot']):
                alt.append((g, o))
    # notes sounding with a tuplet's notes in the other voice, printed without the number
    tcopy = []
    for g in groups:
        if g.get('tup'): continue
        for o in groups:
            if o.get('tup') and o is not g and abs(min(h['x0'] for h in o['heads']) - min(h['x0'] for h in g['heads'])) < 0.6 * s['sp']:
                tcopy.append((g, o['tup'])); break
    tries = [(p, None) for p in ('share', 'hints', 'dir')] + [(p, m) for m in ('eq', 'eqL') for p in ('share', 'hints', 'dir') if alt] + [(p, 'tup') for p in ('share', 'dir') if tcopy]
    saved = {id(g): (g['q'], g['dot'], g.get('tup')) for g in groups}
    # up and down stems that never stand together are one tune whose stems follow its pitch, unless
    # parting them by stem is what makes the measure fit (a voice whose first rests went unprinted)
    sx = lambda g: min(h['x0'] for h in g['heads'])
    ups = [g for g in groups if g['dir'] == 'up']; dns = [g for g in groups if g['dir'] == 'down']
    together = any(abs(sx(a) - sx(b)) < 2.0 * s['sp'] for a in ups for b in dns) or any(r.get('voice') for r in rests)
    for policy, mode in tries:
        for g in groups:
            g['q'], g['dot'], t_ = saved[id(g)]
            if t_: g['tup'] = t_
            else: g.pop('tup', None)
        if mode == 'tup':
            for g, t_ in tcopy: g['tup'] = list(t_)
        if mode in ('eq', 'eqL'):
            # the two stems of shared heads printed with different values: one of them is a slip
            for g, o in alt:
                pick = (min if mode == 'eq' else max)((g, o), key=lambda x: x['q'] * (1.5 if x['dot'] else 1))
                for x in (g, o): x['q'], x['dot'] = pick['q'], pick['dot']
        U, L = assemble_with(groups, rests, s, mlen, policy)
        tU = sum(ev_len(e) for e in U); tL = sum(ev_len(e) for e in L)
        if ups and dns and not together and policy != 'share' and not (mlen and max(tU, tL) <= mlen + EPS): continue
        if len(U) == 1 and U[0].get('r') and L and not all(e.get('r') for e in L): tU = tL
        if len(L) == 1 and L[0].get('r') and U and not all(e.get('r') for e in U): tL = tU
        bad = abs(tU - tL) + (max(0, max(tU, tL) - mlen) if mlen else 0)
        # a slip between the stems of shared heads is taken back only where the other value
        # fills the measure exactly: pickups and split measures are short anyway
        filled = bool(mlen) and abs(max(tU, tL) - mlen) < EPS
        if best is None or bad < best[0] - EPS: best = (bad, filled, U, L)
        elif mode in ('eq', 'eqL') and filled and not best[1] and abs(bad - best[0]) < EPS: best = (bad, filled, U, L)
        if bad < EPS and (filled or not alt): break
    for g in groups:
        g['q'], g['dot'], t_ = saved[id(g)]
        if t_: g['tup'] = t_
        else: g.pop('tup', None)
    _, _, U, L = best
    same = len(U) == len(L) and all(a is b for a, b in zip(U, L))
    return {'upper': U, 'lower': 'same' if same else L}


def assemble_with(groups, rests, s, mlen, policy):
    sp = s['sp']
    items = []
    for g in groups:
        # where the chord stands: a second inside it puts one head on the far side of the stem,
        # left of a down stem (the others start at the stem) or right of an up stem
        g['ox'] = max(h['x0'] for h in g['heads']) if g['dir'] == 'down' else min(h['x0'] for h in g['heads'])
        items.append(('g', g['ox'], g))
    for r in rests:
        items.append(('r', r['gx'], r))
    items.sort(key=lambda t: t[1])
    slots = []
    for it in items:
        sl = slots[-1] if slots else None
        if sl is not None:
            dirs = {o[2]['dir'] for o in sl['items'] if o[0] == 'g'}
            tol = 0.5 * sp
            if it[0] == 'g':
                # heads a second apart or in unison are pushed sideways
                close = any(o[0] == 'g' and min(abs(h['y'] - k['y']) for h in it[2]['heads'] for k in o[2]['heads']) <= 0.55 * sp for o in sl['items'])
                # ...but only by a note of the other voice: two stems the same way are two notes in a row
                same_way = it[2]['dir'] in ('up', 'down') and any(o[0] == 'g' and o[2]['dir'] == it[2]['dir'] for o in sl['items'])
                if close and not same_way: tol = 2.0 * sp
                elif it[2]['dir'] == 'none' and 'none' in dirs: tol = 0.5 * sp
            if it[0] == 'r' or any(o[0] == 'r' for o in sl['items']): tol = 1.2 * sp
            # a rest that ends before a note's head begins comes before it, not with it
            ahead = it[0] == 'g' and all(o[0] == 'r' for o in sl['items']) and max(o[2]['x1'] for o in sl['items']) < it[2]['ox'] + 0.25 * sp
            if abs(it[1] - sl['x']) <= tol and not ahead:
                sl['items'].append(it); continue
        slots.append(dict(x=it[1], items=[it]))
    U, L = [], []
    tU = tL = 0.0
    hints = policy in ('hints', 'dir')
    bydir = policy == 'dir'

    def ev(hs, g):
        e = {'n': [h['id'] for h in sorted(hs, key=lambda h: h['y'])], '_x': min(h['x0'] for h in hs)}
        d = q_to_d(g['q'] * (1.5 if g['dot'] == 1 else (1.75 if g['dot'] == 2 else 1)))
        e.update(d or {'d': '4'})
        if g.get('tup'): e['tup'] = list(g['tup'])
        acc = {str(h['id']): h['acc'] for h in hs if h['acc']}
        if acc: e['acc'] = acc
        if any(h['tie'] for h in hs): e['tie'] = True
        return e

    def rest_ev(r):
        q = r['q']
        if q == 'measure': q = mlen or 4
        elif r.get('dot'): q *= 1.5
        d = q_to_d(q) or {'d': '1'}
        e = {'r': True, '_x': r['gx']}; e.update(d)
        if r.get('tup'): e['tup'] = list(r['tup'])
        if r['q'] == 'measure': e['_m'] = True
        return e

    def push(which, e):
        nonlocal tU, tL
        if which in ('U', 'both'): U.append(e); tU += ev_len(e)
        if which in ('L', 'both'): L.append(e); tL += ev_len(e)

    for sl in slots:
        gs = [o[2] for o in sl['items'] if o[0] == 'g']
        rs = [o[2] for o in sl['items'] if o[0] == 'r']
        ups = [g for g in gs if g['dir'] == 'up']; dns = [g for g in gs if g['dir'] == 'down']; nos = [g for g in gs if g['dir'] == 'none']
        if hints:
            rU = [r for r in rs if r.get('voice') == 'U']; rL = [r for r in rs if r.get('voice') == 'L']; rN = [r for r in rs if not r.get('voice')]
        else:
            rU, rL, rN = [], [], list(rs)
        if ups and dns:
            gu = max(ups, key=lambda g: len(g['heads'])); gd = max(dns, key=lambda g: len(g['heads']))
            uh = [h for g in ups for h in g['heads']]; dh = [h for g in dns for h in g['heads']]
            for g in nos:
                for h in g['heads']:
                    (uh if h['y'] < (min(x['y'] for x in uh) + max(x['y'] for x in dh)) / 2 else dh).append(h)
            uh = list({id(h): h for h in uh}.values()); dh = list({id(h): h for h in dh}.values())
            # a rest just before notes of both voices is a beat of its own, not one of theirs
            for r in [r for r in rN if r['gx'] < min(gu['ox'], gd['ox']) - 0.3 * sp]:
                rN.remove(r)
                push('both' if abs(tU - tL) < EPS else ('U' if tU < tL else 'L'), rest_ev(r))
            same_head = len(uh) == 1 and len(dh) == 1 and uh[0] is dh[0]
            if same_head and gu['q'] == gd['q'] and gu['dot'] == gd['dot'] and abs(tU - tL) < EPS:
                push('both', ev(uh, gu))
            else:
                push('U', ev(uh, gu)); push('L', ev(dh, gd))
            for r in rU: push('U', rest_ev(r))
            for r in rL: push('L', rest_ev(r))
            continue
        if gs:
            hs = sorted({id(h): h for g in gs for h in g['heads']}.values(), key=lambda h: h['y'])
            g = max(gs, key=lambda g: (g['dir'] != 'none', len(g['heads'])))
            if len(gs) > 1 and len(hs) >= 2 and len({(gg['q'], gg['dot']) for gg in gs}) > 1:
                gt = min(gs, key=lambda gg: min(h['y'] for h in gg['heads'])); gb = max(gs, key=lambda gg: max(h['y'] for h in gg['heads']))
                push('U', ev(gt['heads'], gt)); push('L', ev(gb['heads'], gb)); continue
            if rU or rL:
                which = 'L' if rU else 'U'
                push(which, ev(hs, g))
                for r in rU: push('U', rest_ev(r))
                for r in rL: push('L', rest_ev(r))
                continue
            if bydir and g['dir'] in ('up', 'down') and not (len(hs) >= 2 and abs(tU - tL) < EPS and not rs):
                push('U' if g['dir'] == 'up' else 'L', ev(hs, g))
                for r in rN: push('L' if g['dir'] == 'up' else 'U', rest_ev(r))
                continue
            if len(hs) >= 2:
                # a chord on one stem with the voices level is both voices' notes, while the upper one has room
                # (not while the upper voice's last note is still held over notes the lower one has moved on to)
                full = bool(mlen) and tU > mlen - EPS and bool(U) and bool(L) and U[-1] is not L[-1] and L[-1]['_x'] > U[-1]['_x'] + 0.5 * sp
                if abs(tU - tL) < EPS and not full:
                    push('U', ev(hs[:-1], g)); push('L', ev(hs[-1:], g))
                else:
                    push('L' if tU > tL or full else 'U', ev(hs, g))
                continue
            if rN:
                r = rN[0]
                note_up = g['dir'] == 'up' or (g['dir'] == 'none' and hs[0]['y'] < r['y'])
                push('U' if note_up else 'L', ev(hs, g))
                push('L' if note_up else 'U', rest_ev(r))
                continue
            if abs(tU - tL) < EPS: push('both', ev(hs, g))
            elif tU > tL: push('L', ev(hs, g))
            else: push('U', ev(hs, g))
            continue
        # rests only
        for r in rU: push('U', rest_ev(r))
        for r in rL: push('L', rest_ev(r))
        if rN:
            if len(rN) >= 2:
                rN.sort(key=lambda r: r['y'])
                push('U', rest_ev(rN[0])); push('L', rest_ev(rN[-1]))
            elif rU and not rL: push('L', rest_ev(rN[0]))
            elif rL and not rU: push('U', rest_ev(rN[0]))
            elif rU and rL: pass
            elif abs(tU - tL) < EPS: push('both', rest_ev(rN[0]))
            elif tU > tL: push('L', rest_ev(rN[0]))
            else: push('U', rest_ev(rN[0]))
    return U, L


def fit_rests(m):
    """A lone rest in a voice (a whole-measure rest) takes the length of the other voices."""
    lines = []
    for st in m['staves']:
        lines.append(st['upper'])
        if st['lower'] != 'same': lines.append(st['lower'])
    tot = lambda l: sum(ev_len(e) for e in l)
    music = [tot(l) for l in lines if not any(e.get('_m') for e in l) and any(not e.get('r') for e in l)]
    if not music:
        for l in lines:
            for e in l: e.pop('_m', None)
        return
    target = max(music)
    for l in lines:
        ms = [e for e in l if e.get('_m')]
        if ms and len(l) > 1:
            rest = target - sum(ev_len(e) for e in l if not e.get('_m'))
            d = q_to_d(rest) if rest > EPS else None
            for e in ms:
                for k in ('d', 'dot'): e.pop(k, None)
                if d: e.update(d)
            if not d:
                l[:] = [e for e in l if not e.get('_m')]
            for e in l: e.pop('_m', None)
            continue
        for e in l: e.pop('_m', None)
        if len(l) == 1 and l[0].get('r') and abs(tot(l) - target) > EPS:
            d = q_to_d(target)
            if d:
                for k in ('d', 'dot'): l[0].pop(k, None)
                l[0].update(d)


def repair(m, mlen, sp=4.0):
    """A voice longer than the measure because of a printing slip: a dot too many, or a
    note after a dotted one printed one value too long. Also a dot printed beside the
    other voice's head where the two voices' notes stand together."""
    if not mlen: return
    lines = []
    for k, st in enumerate(m['staves']):
        lines.append((k, st['upper']))
        if st['lower'] != 'same': lines.append((k, st['lower']))
    tot = lambda l: sum(ev_len(e) for e in l)
    # the note of the other voice on this staff standing with e, undotted, whose dot would make that voice whole
    def partner(k, l, e, need):
        for k2, l2 in lines:
            if k2 != k or l2 is l or abs(mlen - tot(l2) - need) > EPS: continue
            for f in l2:
                if not f.get('r') and not f.get('dot') and not f.get('tup') and '_x' in f and '_x' in e and abs(f['_x'] - e['_x']) < 1.5 * sp and abs(ev_len(f) / 2 - need) < EPS:
                    return f
        return None
    fine = {id(e) for _, l in lines if tot(l) <= mlen + EPS for e in l}
    for k, l in lines:
        over = tot(l) - mlen
        if over < EPS: continue
        if any(id(e) in fine for e in l if not e.get('r')): continue
        done = False
        # one voice a dot too long, the other one short by what that dot would add to its note there: the dot is the other's
        for e in l:
            if e.get('dot') != 1 or abs(ev_len(e) / 3 - over) > EPS: continue
            f = None
            for k2, l2 in lines:
                if k2 == k and l2 is not l and mlen - tot(l2) > EPS:
                    f = partner(k, l, e, mlen - tot(l2))
                    if f: break
            if f:
                del e['dot']; f['dot'] = 1; done = True; break
        if done: continue
        # dotted X then X: the second is X/2
        for i in range(len(l) - 1):
            a, b = l[i], l[i + 1]
            if a.get('dot') == 1 and not b.get('dot') and a['d'] == b['d'] and not a.get('tup') and not b.get('tup'):
                half = {'1': '2', '2': '4', '4': '8', '8': '16', '16': '32'}.get(b['d'])
                if half and abs(ev_len(b) / 2 - over) < EPS:
                    b['d'] = half; done = True; break
        if done: continue
        for e in l:
            if e.get('dot') == 1 and abs(ev_len(e) / 3 - over) < EPS:
                del e['dot']; done = True; break
    # one dot printed for both voices' notes standing together (a unison): the short voice's note has it too
    for k, l in lines:
        short = mlen - tot(l)
        if short < EPS or not any(k2 == k and l2 is not l and abs(tot(l2) - mlen) < EPS for k2, l2 in lines): continue
        for f in l:
            if f.get('r') or f.get('dot') or f.get('tup') or '_x' not in f or abs(ev_len(f) / 2 - short) > EPS: continue
            # (a unison's two heads stand side by side, a head's width apart)
            if any(k2 == k and l2 is not l and any(e.get('dot') == 1 and '_x' in e and abs(e['_x'] - f['_x']) < 2.0 * sp for e in l2) for k2, l2 in lines):
                f['dot'] = 1; break


def rests_for(q):
    """Rests filling q quarter notes, longest first."""
    out = []
    for l in (4, 3, 2, 1.5, 1, 0.75, 0.5, 0.375, 0.25, 0.125):
        while q >= l - EPS:
            d = q_to_d(l)
            out.append(dict({'r': True}, **d)); q -= l
    return out if q < EPS else None


def pad_lead(m, sp):
    """A voice that starts late, or stops for a while, because its rests were left unprinted: put
    them back, where each of its notes lines up with the same moment in a voice that is complete."""
    lines = []
    for st in m['staves']:
        lines.append(st['upper'])
        if st['lower'] != 'same': lines.append(st['lower'])
    tot = lambda l: sum(ev_len(e) for e in l)
    M = max((tot(l) for l in lines), default=0)
    refs = [l for l in lines if abs(tot(l) - M) < EPS and all('_x' in e for e in l)]
    if not refs: return
    for l in lines:
        miss = M - tot(l)
        if miss < EPS or not l or any('_x' not in e for e in l): continue
        for ref in refs:
            # the moments of the complete voice, by where they stand
            on, t = [], 0
            for e in ref:
                on.append((e['_x'], t)); t += ev_len(e)
            when, t, ok = [], 0, True
            for e in l:
                c = [u for x, u in on if abs(x - e['_x']) < 1.2 * sp and u > t - EPS]
                if not c: ok = False; break
                when.append(c[0]); t = c[0] + ev_len(e)
            if not ok or abs(t - M) > EPS: continue
            out, t = [], 0
            for e, u in zip(l, when):
                if u - t > EPS:
                    rs = rests_for(u - t)
                    if not rs: ok = False; break
                    out += rs
                out.append(e); t = u + ev_len(e)
            if ok:
                l[:] = out
                break