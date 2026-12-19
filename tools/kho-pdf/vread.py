# Reads the music of one PDF page exactly from its vector content (Opus glyphs + drawings)
# into the app's omr/read structures (coordinates in PDF points; converted later).
import collections, re
import prims, staves as stv

HEADS = {('Std', 'œ'): ('f', 1.34), ('SpecialStd', 'e'): ('f', 1.0), ('Std', '˙'): ('h', 1.38),
         ('SpecialStd', 'E'): ('h', 1.03), ('Std', 'w'): ('w', 1.9), ('SpecialStd', '%'): ('w', 1.55)}
RESTS = {('Std', '‰'): 0.5, ('Std', 'Œ'): 1, ('Std', 'Ó'): 2, ('Std', '∑'): 'measure', ('Std', '≈'): 0.25}
FLAGS = {('Std', 'j'): (1, 'up'), ('Std', 'J'): (1, 'down'), ('Std', 'r'): (2, 'up'), ('Std', 'R'): (2, 'down')}
ACCS = {('Std', '#'): '#', ('Std', 'b'): 'b', ('Std', 'n'): 'n'}
CLEFS = {('Std', '&'): 'G', ('Std', '?'): 'F', ('SpecialStd', '‹'): 'G8'}
DIG = set('23468')
EPS = 1e-6
DEBUG = False

def q_to_d(q):
    for d, l in (('1', 4), ('2', 2), ('4', 1), ('8', .5), ('16', .25), ('32', .125), ('64', .0625)):
        if abs(q - l) < EPS: return {'d': d}
        if abs(q - l * 1.5) < EPS: return {'d': d, 'dot': 1}
        if abs(q - l * 1.75) < EPS: return {'d': d, 'dot': 2}
    return None

DUR = {'1': 4, '2': 2, '4': 1, '8': .5, '16': .25, '32': .125, '64': .0625}
def ev_len(e):
    q = DUR[e['d']]
    if e.get('dot') == 1: q *= 1.5
    elif e.get('dot') == 2: q *= 1.75
    if e.get('tup'): q *= e['tup'][1] / e['tup'][0]
    return q


def read_page(doc, pno, warn=None):
    warn = warn if warn is not None else []
    pg = doc[pno - 1]
    G = prims.glyphs(pg)
    L, F, C = prims.drawings(pg)
    S = stv.find_staves(L)
    if not S:
        return None
    for i, s in enumerate(S):
        s['i'] = i; s['top'] = s['lines'][0]; s['bottom'] = s['lines'][4]
    sp = sorted(s['sp'] for s in S)[len(S) // 2]

    def staff_of(y, x=None, margin=6.5):
        best, bd = None, 1e9
        for s in S:
            if x is not None and not (s['x0'] - 3 * sp <= x <= s['x1'] + 2 * sp): continue
            if y < s['top']: d = s['top'] - y
            elif y > s['bottom']: d = y - s['bottom']
            else: d = 0
            if d < bd: best, bd = s, d
        if best is None or bd > margin * best['sp']: return None
        return best

    # ---- vertical lines: stems (thin) and barlines (spanning a staff)
    V = [l for l in L if abs(l['x1'] - l['x0']) < 0.06 and abs(l['y1'] - l['y0']) > 0.8 * sp]
    for v in V:
        v['ya'], v['yb'] = min(v['y0'], v['y1']), max(v['y0'], v['y1']); v['x'] = (v['x0'] + v['x1']) / 2
    bars, stems = [], []
    for v in V:
        spans = [s for s in S if v['ya'] <= s['top'] + 0.3 and v['yb'] >= s['bottom'] - 0.3 and s['x0'] - 1 <= v['x'] <= s['x1'] + 1]
        if spans and v['w'] >= 0.45:
            bars.append(dict(x=v['x'], w=v['w'], ya=v['ya'], yb=v['yb'], staves=[s['i'] for s in spans]))
        elif spans and v['w'] < 0.45 and abs(v['x'] - spans[0]['x0']) < 1.5:
            bars.append(dict(x=v['x'], w=v['w'], ya=v['ya'], yb=v['yb'], staves=[s['i'] for s in spans], start=True))
        elif v['w'] < 0.45 and v['yb'] - v['ya'] < 11 * sp:
            stems.append(v)
    # two voices on one chord can each draw a stem on the same line: one stem
    stems.sort(key=lambda v: (round(v['x'], 1), v['ya']))
    ms = []
    for v in stems:
        o = next((o for o in ms[-6:] if abs(o['x'] - v['x']) < 0.15 and v['ya'] <= o['yb'] + 0.2 * sp and v['yb'] >= o['ya'] - 0.2 * sp), None)
        if o: o['ya'] = min(o['ya'], v['ya']); o['yb'] = max(o['yb'], v['yb'])
        else: ms.append(dict(v))
    stems = ms
    # filled thin vertical rectangles = thick barlines
    for f in F:
        w, h = f['x1'] - f['x0'], f['y1'] - f['y0']
        if w < 0.6 * sp and h > 3 * sp and w > 0.2:
            spans = [s for s in S if f['y0'] <= s['top'] + 0.3 and f['y1'] >= s['bottom'] - 0.3 and s['x0'] - 1 <= f['x0'] <= s['x1'] + 1]
            if spans: bars.append(dict(x=(f['x0'] + f['x1']) / 2, w=w, ya=f['y0'], yb=f['y1'], staves=[s['i'] for s in spans]))

    # ---- glyphs
    heads, rests, flags, accs, dots, clefs, digits, tupnums, glyph_bars, small = [], [], [], [], [], [], [], [], [], []
    texts = []
    for g in G:
        f = g['font']
        if not f.startswith('Opus'):
            t = g['c']
            texts.append(g)
            continue
        if f == 'OpusChordsStd': continue
        k = (f[4:], g['c']); rel = g['size'] / sp
        if k in HEADS:
            kind, wd = HEADS[k]
            if rel < 3.2:
                small.append(g); continue
            s = staff_of(g['y'], g['x'])
            if not s: continue
            x0 = g['x']; x1 = g['x'] + wd * s['sp'] * rel / 3.98
            heads.append(dict(x0=x0, x1=x1, x=(x0 + x1) / 2, y=g['y'], kind=kind, staff=s['i'], glyph=k))
        elif k in RESTS and rel >= 3.2:
            s = staff_of(g['y'], g['x'])
            if s: rests.append(dict(x=(g['x0'] + g['x1']) / 2, gx=g['x'], y=g['y'], q=RESTS[k], staff=s['i'], x1=g['x1']))
        elif k in FLAGS:
            flags.append(dict(x=g['x'], y=g['y'], n=FLAGS[k][0], dir=FLAGS[k][1], small=rel < 3.2))
        elif k in ACCS and rel >= 3.2:
            accs.append(dict(x=g['x'], x1=g['x1'], y=g['y'], a=ACCS[k]))
        elif k == ('Std', '.') and rel >= 3.2:
            dots.append(dict(x=g['x'], y=g['y']))
        elif k in CLEFS and rel >= 3.2:
            clefs.append(dict(x=g['x'], y=g['y'], c=CLEFS[k]))
        elif k[0] == 'Std' and (g['c'] in DIG or g['c'] in 'cC') and rel >= 3.2:
            s = staff_of(g['y'], g['x'])
            if g['c'].isdigit() and s and (g['y'] < s['top'] - 0.3 * s['sp'] or g['y'] > s['bottom'] + 2.0 * s['sp']):
                tupnums.append(dict(x=(g['x0'] + g['x1']) / 2, y=g['y'], n=int(g['c'])))
            else:
                digits.append(dict(x=g['x'], y=g['y'], c=g['c']))
        elif k[0] == 'TextStd' and g['c'].isdigit():
            tupnums.append(dict(x=(g['x0'] + g['x1']) / 2, y=g['y'], n=int(g['c'])))
        elif k in (('SpecialStd', 'î'), ('SpecialStd', 'ì'), ('SpecialStd', 'í')):
            s = staff_of(g['y'], g['x'])
            if s: glyph_bars.append(dict(x=g['x'], c=g['c'], staff=s['i'], y=g['y']))

    # two voices on one pitch can print two identical heads: keep one
    hd = []
    for h in sorted(heads, key=lambda h: (h['staff'], h['x0'], h['y'])):
        if any(o['staff'] == h['staff'] and o['kind'] == h['kind'] and abs(o['x0'] - h['x0']) < 0.3 * sp and abs(o['y'] - h['y']) < 0.1 * sp for o in hd[-4:]):
            continue
        hd.append(h)
    heads = hd

    # key signatures: a chain of accidentals right after the clef (or the staff start)
    key_accs = set()
    for s in S:
        cl = [c for c in clefs if staff_of(c['y'], c['x']) is s and c['x'] < s['x0'] + 4 * s['sp']]
        start = (cl[0]['x'] + 2.0 * s['sp']) if cl else s['x0'] + 0.3 * s['sp']
        cand = sorted([(a['x'], ai) for ai, a in enumerate(accs) if s['top'] - 2 * s['sp'] <= a['y'] <= s['bottom'] + 1.0 * s['sp'] and a['x'] >= start - 0.5 * s['sp']])
        last = start
        chain = []
        for x, ai in cand:
            if x - last > (2.2 if not chain else 1.6) * s['sp']: break
            chain.append(ai); last = x
        kinds = {accs[ai]['a'] for ai in chain}
        if len(kinds) == 1 and kinds != {'n'}:
            s['keyacc'] = chain; key_accs.update(chain)
        else: s['keyacc'] = []

    # bar glyphs: find their real extents through the staff
    for gb in glyph_bars:
        s = S[gb['staff']]
        bars.append(dict(x=gb['x'] + 0.5, w=1.0, ya=s['top'], yb=s['bottom'], staves=[s['i']], glyph=gb['c']))

    # ---- systems: staves joined by a vertical line spanning both
    parent = list(range(len(S)))
    def find(a):
        while parent[a] != a: parent[a] = parent[parent[a]]; a = parent[a]
        return a
    for b in bars:
        for a, c in zip(b['staves'], b['staves'][1:]): parent[find(a)] = find(c)
    for v in V:  # a thin system-start line or bracket joining staves
        sp_ = [s for s in S if v['ya'] <= s['top'] + 0.3 and v['yb'] >= s['bottom'] - 0.3 and abs(v['x'] - s['x0']) < 3]
        for a, c in zip(sp_, sp_[1:]): parent[find(a['i'])] = find(c['i'])
    groups = collections.defaultdict(list)
    for s in S: groups[find(s['i'])].append(s['i'])
    systems = sorted((sorted(g) for g in groups.values()), key=lambda g: (S[g[0]]['top'], S[g[0]]['x0']))
    sys_of = {}
    for si, g in enumerate(systems):
        for k in g: sys_of[k] = si

    # ---- barlines per system (merge lines close together)
    sysbars = collections.defaultdict(list)
    for b in bars:
        si = sys_of[b['staves'][0]]
        sysbars[si].append(b)
    BAR = {}
    for si, bl in sysbars.items():
        bl.sort(key=lambda b: b['x'])
        merged = []
        for b in bl:
            if merged and b['x'] - merged[-1]['xb'] < 1.2 * sp:
                m = merged[-1]; m['parts'].append(b); m['xb'] = max(m['xb'], b['x'] + b['w'] / 2); m['xa'] = min(m['xa'], b['x'] - b['w'] / 2)
            else:
                merged.append(dict(parts=[b], xa=b['x'] - b['w'] / 2, xb=b['x'] + b['w'] / 2))
        x0s = min(S[k]['x0'] for k in systems[si])
        out = []
        for m in merged:
            m['x'] = (m['xa'] + m['xb']) / 2
            thick = max(p['w'] for p in m['parts'])
            m['heavy'] = thick > 1.0 or any(p.get('glyph') for p in m['parts'])
            m['double'] = len(m['parts']) >= 2
            m['start'] = m['x'] - x0s < 1.5 and not m['heavy'] and not m['double']
            out.append(m)
        BAR[si] = out

    # repeat dots: '.' glyphs in spaces 2 and 3 right next to a barline
    used_dots = set()
    for si, bl in BAR.items():
        top = S[systems[si][0]]
        for m in bl:
            m['repeatStart'] = m['repeatEnd'] = False
            for k in systems[si]:
                s = S[k]
                mid = (s['top'] + s['bottom']) / 2
                # a pair of dots, one each side of the middle line, at the same x
                cand = [(di, d) for di, d in enumerate(dots) if abs(abs(d['y'] - mid) - 0.5 * s['sp']) <= 0.25 * s['sp']]
                for di, d in cand:
                    if d['y'] > mid: continue
                    mate = next((dj for dj, e in cand if e['y'] > mid and abs(e['x'] - d['x']) < 0.3 * s['sp']), None)
                    if mate is None: continue
                    if 0 < d['x'] - m['xb'] < 1.6 * s['sp']: m['repeatStart'] = True; used_dots.update((di, mate))
                    elif 0 < m['xa'] - d['x'] < 2.0 * s['sp']: m['repeatEnd'] = True; used_dots.update((di, mate))

    # ---- grace notes: small heads take their stems / flags with them
    def near_small(v):
        return any(abs(v['x'] - g['x']) < 3 and v['ya'] - 3 < g['y'] < v['yb'] + 3 for g in small)
    stems = [v for v in stems if not near_small(v)]

    # ---- stems to heads
    for h in heads: h['stems'] = []
    for st in stems:
        st['heads'] = []
        cand = []
        for h in heads:
            s = S[h['staff']]
            tol = 0.3 * s['sp']
            if not (st['ya'] - 0.6 * s['sp'] <= h['y'] <= st['yb'] + 0.6 * s['sp']): continue
            if abs(st['x'] - h['x0']) < tol or abs(st['x'] - h['x1']) < tol:
                cand.append(h)
        if not cand: continue
        # the base of the stem is a little inside the last head: the end with a head next to it
        upE = [h for h in cand if abs(h['y'] - st['yb']) < 0.45 * sp]
        dnE = [h for h in cand if abs(h['y'] - st['ya']) < 0.45 * sp]
        if upE and not dnE: d = 'up'
        elif dnE and not upE: d = 'down'
        elif upE and dnE:
            ru = sum(1 for h in upE if abs(st['x'] - h['x1']) < 0.3 * sp); rd = sum(1 for h in dnE if abs(st['x'] - h['x0']) < 0.3 * sp)
            d = 'up' if ru >= rd else 'down'
        else:
            hy = [h['y'] for h in cand]
            d = 'up' if max(hy) - st['ya'] > st['yb'] - min(hy) else 'down'
        st['dir'] = d
        if d == 'up':
            st['tip'] = st['ya']
            hs_ = [h for h in cand if st['ya'] + 1.2 * sp <= h['y'] <= st['yb'] + 0.45 * sp]
            normal = [h for h in hs_ if abs(st['x'] - h['x1']) < 0.25 * sp]
        else:
            st['tip'] = st['yb']
            hs_ = [h for h in cand if st['ya'] - 0.45 * sp <= h['y'] <= st['yb'] - 1.2 * sp]
            normal = [h for h in hs_ if abs(st['x'] - h['x0']) < 0.25 * sp]
        st['heads'] = normal; st['_other'] = [h for h in hs_ if h not in normal]
        for h in normal: h['_normal'] = True
    # a head on the other side of a stem, with no stem of its own: a second or unison in the chord
    for st in stems:
        if not st.get('heads') and not st.get('_other'): continue
        st['heads'] = st['heads'] + [h for h in st.get('_other', []) if not h.get('_normal') and any(abs(h['y'] - k['y']) < 0.7 * sp for k in st['heads'])]
        for h in st['heads']: h['stems'].append(st)
    stems = [st for st in stems if st.get('heads')]

    # ---- beams: filled polygons joining stem tips
    beams = []
    for f in F:
        w, h = f['x1'] - f['x0'], f['y1'] - f['y0']
        if w < 0.5 * sp or len(f['pts']) < 4: continue
        pts = f['pts']
        xl = min(p[0] for p in pts); xr = max(p[0] for p in pts)
        left = [p[1] for p in pts if abs(p[0] - xl) < 0.05]; right = [p[1] for p in pts if abs(p[0] - xr) < 0.05]
        if not left or not right: continue
        th = max(left) - min(left)
        if not (0.25 * sp < th < 0.8 * sp): continue
        beams.append(dict(xl=xl, xr=xr, yl=(max(left) + min(left)) / 2, yr=(max(right) + min(right)) / 2, th=th))
    def beam_y(b, x):
        if b['xr'] - b['xl'] < 1e-6: return b['yl']
        return b['yl'] + (b['yr'] - b['yl']) * (x - b['xl']) / (b['xr'] - b['xl'])
    for st in stems:
        n = 0; st['beamed'] = []
        for bi, b in enumerate(beams):
            if not (b['xl'] - 0.4 <= st['x'] <= b['xr'] + 0.4): continue
            by = beam_y(b, st['x'])
            # beams sit at the tip, the next ones further along the stem toward the heads
            if st['dir'] == 'up':
                ok = st['tip'] - 0.6 * sp <= by <= st['tip'] + 3.2 * sp and by < min(h['y'] for h in st['heads']) - 0.8 * sp
            else:
                ok = st['tip'] - 3.2 * sp <= by <= st['tip'] + 0.6 * sp and by > max(h['y'] for h in st['heads']) + 0.8 * sp
            if ok: n += 1; st['beamed'].append(bi)
        st['beams'] = n
        st['flags'] = 0
    for fl in flags:
        if fl['small']: continue
        best, bd = None, 1e9
        for st in stems:
            d = abs(st['x'] - fl['x']) + abs(st['tip'] - fl['y'])
            if abs(st['x'] - fl['x']) < 1.0 and abs(st['tip'] - fl['y']) < 1.5 * sp and d < bd: best, bd = st, d
        if best is not None: best['flags'] = max(best['flags'], fl['n'])
        else: warn.append(f'p{pno}: flag without stem at {fl["x"]:.1f},{fl["y"]:.1f}')

    # ---- dots: augmentation dots right of heads
    for h in heads: h['dots'] = 0
    for di, d in enumerate(dots):
        if di in used_dots: continue
        best, bd = None, 1e9
        for h in heads:
            s = S[h['staff']]
            dx = d['x'] - h['x1']; dy = d['y'] - h['y']
            if -0.1 * s['sp'] < dx < 2.6 * s['sp'] and abs(dy) < 0.75 * s['sp']:
                eff = min(abs(dy), abs(abs(dy) - 0.5 * s['sp']))
                sc = dx + 4 * eff + (0.1 * s['sp'] if dy > 0.05 * s['sp'] else 0)
                if sc < bd: best, bd = h, sc
        for r in rests:
            s = S[r['staff']]
            dx = d['x'] - r['x1']; dy = d['y'] - r['y']
            if -0.4 * s['sp'] < dx < 1.5 * s['sp'] and abs(dy) < 1.2 * s['sp']:
                sc = max(dx, 0) + 2 * abs(dy)
                if sc < bd: best, bd = r, sc
        if best is not None:
            best.setdefault('dotxy', []).append((d['x'], d['y']))
    for r in rests:
        if r.get('dotxy'): r['dot'] = 1
    # a second dot on the same height right after the first makes a double dot
    for h in heads:
        ds = h.get('dotxy', [])
        if not ds: continue
        h['dots'] = 1
        for i in range(len(ds)):
            for j in range(len(ds)):
                if i != j and abs(ds[i][1] - ds[j][1]) < 0.2 * sp and 0.3 * sp < ds[j][0] - ds[i][0] < 1.3 * sp:
                    h['dots'] = 2

    # ---- accidentals: left of a head at the same height
    for h in heads: h['acc'] = None
    acc_used = set()
    for ai, a in enumerate(accs):
        if ai in key_accs: continue
        best, bd = None, 1e9
        for h in heads:
            s = S[h['staff']]
            dx = h['x0'] - a['x1']; dy = abs(h['y'] - a['y'])
            if -0.3 * s['sp'] < dx < 3.5 * s['sp'] and dy < 0.3 * s['sp']:
                if dx < bd: best, bd = h, dx
        if best is not None:
            # another head between them?
            if best['acc'] is None: best['acc'] = a['a']
            acc_used.add(ai)

    # ---- per staff: clef, key, time
    staffinfo = {}
    for s in S:
        cl = [c for c in clefs if staff_of(c['y'], c['x']) is s]
        cl.sort(key=lambda c: c['x'])
        clef = None
        if cl and cl[0]['x'] < s['x0'] + 4 * s['sp']: clef = cl[0]['c']
        mid = (s['top'] + s['bottom']) / 2
        first_x = min([h['x0'] for h in heads if h['staff'] == s['i']] + [r['gx'] for r in rests if r['staff'] == s['i']] + [s['x1']])
        ks = [accs[ai] for ai in s['keyacc']]
        key = 0
        if ks:
            sh = sum(1 for a in ks if a['a'] == '#'); fl = sum(1 for a in ks if a['a'] == 'b')
            key = sh if sh >= fl else -fl
        # time signature digits (top and bottom of the staff, same x)
        ds = [d for d in digits if s['top'] - 0.2 * s['sp'] <= d['y'] <= s['bottom'] + 0.5 * s['sp'] and s['x0'] <= d['x'] <= s['x1']]
        times = []
        for d in ds:
            if d['c'] in 'cC':
                times.append((d['x'], '4/4' if d['c'] == 'c' else '2/2')); continue
            if d['y'] < mid:
                bot = [e for e in ds if e is not d and abs(e['x'] - d['x']) < 1.2 and e['y'] > mid]
                if bot: times.append((d['x'], f"{d['c']}/{bot[0]['c']}"))
        staffinfo[s['i']] = dict(clef=clef, key=key, times=sorted(times))

    # ---- note groups (a stem with its heads) and stemless heads
    groups = []
    for st in stems:
        hs = sorted(st['heads'], key=lambda h: h['y'])
        kinds = {h['kind'] for h in hs}
        if 'h' in kinds: q = 2.0
        else:
            n = max(st['beams'], st['flags'])
            q = 1.0 / (2 ** n)
        dots_ = max(h['dots'] for h in hs)
        groups.append(dict(heads=hs, dir=st['dir'], x=st['x'], staff=hs[0]['staff'], q=q, dot=dots_, stem=st))
    for h in heads:
        if not h['stems']:
            q = 4.0 if h['kind'] == 'w' else (2.0 if h['kind'] == 'h' else 1.0)
            if h['kind'] == 'f': warn.append(f'p{pno}: filled head without stem at {h["x"]:.1f},{h["y"]:.1f}')
            groups.append(dict(heads=[h], dir='none', x=h['x'], staff=h['staff'], q=q, dot=h['dots'], stem=None))
    # merge stemless heads at the same x into one group (whole-note chords)
    gs2 = []
    for g in sorted(groups, key=lambda g: (g['staff'], g['x'])):
        if g['dir'] == 'none' and gs2 and gs2[-1]['dir'] == 'none' and gs2[-1]['staff'] == g['staff'] and abs(gs2[-1]['x'] - g['x']) < 0.8 * sp and gs2[-1]['q'] == g['q']:
            gs2[-1]['heads'] = sorted(gs2[-1]['heads'] + g['heads'], key=lambda h: h['y'])
        else: gs2.append(g)
    groups = gs2

    # ---- rests moved up or down belong to the upper or lower voice
    for r in rests:
        s = S[r['staff']]
        mid = (s['top'] + s['bottom']) / 2
        off = (r['y'] - mid) / s['sp']
        r['voice'] = None
        if off <= -0.9: r['voice'] = 'U'
        elif off >= 0.9: r['voice'] = 'L'
        # a rest under a beam belongs to the other voice
        for bi in range(len(beams)):
            sts = [st for st in stems if bi in st['beamed'] and st['heads'][0]['staff'] == r['staff']]
            if len(sts) < 2: continue
            xa = min(st['x'] for st in sts); xb = max(st['x'] for st in sts)
            if xa + 0.3 * sp < r['gx'] < xb - 0.3 * sp:
                r['voice'] = 'L' if sts[0]['dir'] == 'up' else 'U'

    # ---- tuplets: a number with a bracket, or over/under a beam
    HL = [l for l in L if abs(l['y0'] - l['y1']) < 0.05 and abs(l['x1'] - l['x0']) > 0.5 * sp]
    def units(sub, n=None):
        qs = [(x['q'] if x['q'] != 'measure' else 4) for x in sub]
        tot = sum(q * (1.5 if x.get('dot') else 1) for q, x in zip(qs, sub))
        if n is not None:
            for base in sorted(set(qs) | {2 * q for q in qs}):
                if abs(tot / base - n) < EPS: return n
        return tot / min(qs)
    def mark(sub, n):
        for x in sub: x['tup'] = [n, 2 if n == 3 else (4 if n in (5, 6, 7) else 3)]
    for t in tupnums:
        s = staff_of(t['y'], t['x'], margin=8)
        if not s: continue
        n = t['n']; cy = t['y'] - 0.45 * sp
        span = None
        # a bracket: lines either side of the number at its height
        lefts = [l for l in HL if abs(l['y0'] - cy) < 1.0 * sp and -2.5 * sp < t['x'] - max(l['x0'], l['x1']) < 2.5 * sp and max(l['x0'], l['x1']) < t['x']]
        rights = [l for l in HL if abs(l['y0'] - cy) < 1.0 * sp and -2.5 * sp < min(l['x0'], l['x1']) - t['x'] < 2.5 * sp and min(l['x0'], l['x1']) > t['x']]
        if lefts and rights:
            span = (min(min(l['x0'], l['x1']) for l in lefts), max(max(l['x0'], l['x1']) for l in rights))
        # the bracket's end hooks: short vertical strokes at the number's height
        hooks = [v for v in V if v['yb'] - v['ya'] < 1.8 * sp and (abs(v['ya'] - cy) < 1.6 * sp or abs(v['yb'] - cy) < 1.6 * sp)]
        hl = [v for v in hooks if 0.5 * sp < t['x'] - v['x'] < 8 * sp]; hr = [v for v in hooks if 0.5 * sp < v['x'] - t['x'] < 8 * sp]
        if hl and hr:
            span = (max(v['x'] for v in hl), min(v['x'] for v in hr))
        members = None
        if span is None:
            # the beam nearest the number
            onstaff = {bi for g in groups if g['staff'] == s['i'] and g['stem'] is not None for bi in g['stem']['beamed']}
            bb = [(abs(beam_y(b, t['x']) - t['y']), bi) for bi, b in enumerate(beams) if bi in onstaff and b['xl'] - 1 <= t['x'] <= b['xr'] + 1 and abs(beam_y(b, t['x']) - t['y']) < 9 * sp]
            if bb:
                bi = min(bb)[1]
                members = [g for g in groups if g['staff'] == s['i'] and g['stem'] is not None and bi in g['stem']['beamed']]
                if members:
                    span = (min(g['stem']['x'] for g in members), max(g['stem']['x'] for g in members))
        if span is None:
            span = (t['x'] - 2.5 * sp, t['x'] + 2.5 * sp)
        xa, xb = span[0] - 0.6 * sp, span[1] + 0.6 * sp
        def inside(x): return xa <= x <= xb
        pool = members if members is not None else [g for g in groups if g['staff'] == s['i'] and inside(g['stem']['x'] if g['stem'] else g['x'])]
        rpool = [r for r in rests if r['staff'] == s['i'] and inside(r['gx'])] if members is None else []
        done = False
        # per voice: stems up, stems down; a part that adds up to the number is one tuplet
        for want in (('up', 'none'), ('down', 'none'), ('up', 'down', 'none')):
            sub = sorted([g for g in pool if g['dir'] in want and not g.get('tup')], key=lambda g: g['x'])
            subr = [r for r in rpool if not r.get('tup')]
            if not sub: continue
            cands = [sub, sorted(sub + subr, key=lambda g: g.get('x', 0))]
            hit = None
            for c in cands:
                if abs(units(c, n) - n) < EPS: hit = c; break
            if hit is None and members is not None:
                # a rest next to the beamed notes can open or close the tuplet
                x0g = min(h['x0'] for h in sub[0]['heads']); x1g = max(h['x1'] for h in sub[-1]['heads'])
                def clear(a, b): return not any(g['staff'] == s['i'] and a < g['x'] < b for g in groups)
                near = sorted([r for r in rests if r['staff'] == s['i'] and not r.get('tup') and ((0 < x0g - r['gx'] < 5 * sp and clear(r['gx'], x0g)) or (0 < r['gx'] - x1g < 5 * sp and clear(x1g, r['gx'])))], key=lambda r: r['gx'])
                for r in near:
                    c = sorted(sub + [r], key=lambda g: g.get('gx', g['x']))
                    if abs(units(c, n) - n) < EPS: hit = c; break
            if hit is None:
                # several tuplets under one beam: the run of notes nearest the number
                win = None
                for i in range(len(sub)):
                    for j in range(i, len(sub)):
                        w = sub[i:j + 1]
                        if abs(units(w, n) - n) < EPS:
                            c = abs((w[0]['x'] + w[-1]['x']) / 2 - t['x'])
                            if c < 3.5 * sp and (win is None or c < win[0]): win = (c, w)
                hit = win[1] if win else None
            if hit:
                mark(hit, n); done = True
                if len(want) == 3: break
        if not done: warn.append(f'p{pno}: tuplet {n} not placed at {t["x"]:.1f},{t["y"]:.1f}' + (f' span={span} members={len(members) if members is not None else None} pool={[(round(g["x"],1), g["dir"], g["q"]) for g in pool]}' if DEBUG else ''))

    # ---- ties: curves from a head to a head of the same pitch, or to the end of the line
    def curve_ends(c):
        segs = c['segs']
        a = segs[0][0]; b = segs[0][-1]
        if not c['filled'] and len(segs) > 1: b = segs[-1][-1]
        if c['filled']:
            # outline: first half goes a->b, the rest comes back
            pts = [p for sg in segs for p in sg]
            xs = [p[0] for p in pts]
            ia = xs.index(min(xs)); ib = xs.index(max(xs))
            a, b = pts[ia], pts[ib]
        return a, b
    for h in heads: h['tie'] = False
    ties = []
    for c in C:
        a, b = curve_ends(c)
        if a[0] > b[0]: a, b = b, a
        if b[0] - a[0] < 0.8 * sp: continue
        if abs(a[1] - b[1]) > 0.9 * sp: continue
        if c['y1'] - c['y0'] > 2.5 * sp: continue
        # head at the start
        hs = [h for h in heads if -1.0 * sp < a[0] - h['x'] < 2.6 * sp and abs(a[1] - h['y']) < 1.3 * sp]
        if not hs: continue
        best = None
        def hdir(h):
            return h['stems'][0]['dir'] if h['stems'] else 'none'
        for h in hs:
            same = [g for g in heads if g is not h and g['staff'] == h['staff'] and abs(g['y'] - h['y']) < 0.2 * sp and -2.0 * sp < g['x'] - b[0] < 1.2 * sp and g['x'] > h['x'] + 0.5 * sp]
            same = [g for g in same if not any(o['staff'] == h['staff'] and h['x'] + 0.6 * sp < o['x'] < g['x'] - 0.6 * sp and (hdir(o) == hdir(h) or 'none' in (hdir(o), hdir(h))) for o in heads)]
            if same:
                best = (h, min(same, key=lambda g: g['x'])); break
        if best:
            best[0]['tie'] = True; ties.append((best[0], best[1]))
        else:
            # tie running to the end of the system
            for h in hs:
                s = S[h['staff']]
                if b[0] > s['x1'] - 2.5 * sp and not any(g['staff'] == h['staff'] and g['x'] > h['x'] + 0.5 * sp for g in heads if abs(g['y'] - h['y']) < 4 * sp):
                    h['tie'] = True; break

    # ---- text: Fine, D.C., volta numbers
    words = []
    for b in pg.get_text('dict')['blocks']:
        for l in b.get('lines', []):
            for sp_ in l['spans']:
                t = sp_['text'].strip()
                if not t: continue
                words.append(dict(t=t, font=sp_['font'], x=sp_['bbox'][0], y=sp_['bbox'][3], x1=sp_['bbox'][2]))
    return dict(pno=pno, sp=sp, S=S, systems=systems, BAR=BAR, heads=heads, rests=rests, groups=groups, staffinfo=staffinfo,
                words=words, L=L, beams=beams, W=pg.rect.width, H=pg.rect.height, warn=warn, small=small)
