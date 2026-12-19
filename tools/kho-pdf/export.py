# Writes one reading per song of the book, in the app's page format, from the PDF's vector music.
import sys, json, os, collections, copy; sys.path.insert(0, os.path.dirname(__file__))
import pymupdf as fitz, prims, vread, vsys

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'public', 'kho', 'laudato-si')
OUT = os.path.join(ROOT, 'bai')
IDX = os.path.join(ROOT, 'index.json')
K = 300 / 72
IMG_W, IMG_H = 1749, 2481

doc = fitz.open(prims.PDF)
idx = json.load(open(IDX))
pcache = {}
def page(p):
    if p not in pcache:
        try: pcache[p] = vread.read_page(doc, p, [])
        except Exception as e:
            print('page', p, 'failed', e); pcache[p] = None
    return pcache[p]

r1 = lambda v: round(v, 1)

def clean_ev(e):
    e = {k: v for k, v in e.items() if not k.startswith('_')}
    return e

def export_segment(P, systems, y0, y1):
    """systems: the vsys output for the systems of this segment."""
    top = round(y0 * IMG_H); H = max(1, round(y1 * IMG_H) - top)
    X = lambda x: r1(x * K); Y = lambda y: r1(y * K - top)
    S = P['S']
    stmap = {}
    staves, osys = [], []
    for sy in systems:
        row = []
        for k in sy['staves']:
            s = S[k]
            stmap[k] = len(staves); row.append(len(staves))
            staves.append(dict(lines=[Y(v) for v in s['lines']], thick=2, x0=X(s['x0']), x1=X(s['x1']), top=Y(s['top']), bottom=Y(s['bottom'])))
        osys.append(row)
    sysof = {k: si for si, row in enumerate(systems) for k in row['staves']}
    heads, hid = [], {}
    for h in P['heads']:
        if h['staff'] not in stmap: continue
        s = S[h['staff']]
        step = round((s['bottom'] - h['y']) / (s['sp'] / 2))
        dirs = {st['dir'] for st in h['stems']}
        stem = 'up' if dirs == {'up'} else ('down' if dirs == {'down'} else ('none' if not dirs else 'both'))
        nid = len(heads) + 1; hid[h['id']] = nid
        heads.append(dict(id=nid, x=X(h['x']), y=Y(h['y']), x0=X(h['x0']), x1=X(h['x1']), staff=stmap[h['staff']], step=step,
                          system=sysof[h['staff']], kind='filled' if h['kind'] == 'f' else 'hollow', stem=stem, dot=bool(h['dots'])))
    barlines = []
    for si, sy in enumerate(systems):
        st0 = S[sy['staves'][0]]; stN = S[sy['staves'][-1]]
        for b in sy['bars']:
            kind = ('heavy-double' if b['heavy'] else 'double') if b['double'] else ('heavy' if b['heavy'] else 'single')
            barlines.append(dict(system=si, x=X(b['x']), a=X(b['xa']), b=X(b['xb']), kind=kind, repeatEnd=bool(b['repeatEnd']), repeatStart=bool(b['repeatStart'])))
    read = []
    used = set()
    for sy in systems:
        r = copy.deepcopy(sy['read'])
        for m in r['measures']:
            for st in m['staves']:
                for w in ('upper', 'lower'):
                    if not isinstance(st[w], list): continue
                    evs = []
                    for e in st[w]:
                        e = clean_ev(e)
                        if 'n' in e:
                            e['n'] = [hid[i] for i in e['n']]; used.update(e['n'])
                            if 'acc' in e: e['acc'] = {str(hid[int(i)]): a for i, a in e['acc'].items()}
                        evs.append(e)
                    st[w] = evs
            if not m['bars']: del m['bars']
        if not r['time']: del r['time']
        read.append(r)
    ignored = [h['id'] for h in heads if h['id'] not in used]
    omr = dict(W=IMG_W, H=H, sp=r1(P['sp'] * K), staves=staves, systems=osys, heads=heads, barlines=barlines)
    return dict(omr=omr, read=read, ignored=ignored)


def song_check(pages):
    bad = 0; tot = 0
    t = None
    for pg in pages:
        for r in pg['read']:
            if r.get('time'): t = r['time']
            for m in r['measures']:
                if m.get('time'): t = m['time']
                tot += 1
                lens = []
                for st in m['staves']:
                    lens.append(sum(vread.ev_len(e) for e in st['upper']))
                    if st['lower'] != 'same': lens.append(sum(vread.ev_len(e) for e in st['lower']))
                exp = vsys.time_len(t)
                if max(lens) - min(lens) > 1e-6 or (exp and max(lens) > exp + 1e-6): bad += 1
    return bad, tot


def main(only=None):
    os.makedirs(OUT, exist_ok=True)
    stats = collections.Counter(); size = 0; miss = []
    for s in idx['songs']:
        if only and s['i'] not in only: continue
        t = None; pages = []; ok = True
        for si_, seg in enumerate(s['s']):
            p = seg[0]; y0 = seg[1] if len(seg) > 1 else 0.0; y1 = seg[2] if len(seg) > 2 else 1.0
            P = page(p)
            if P is None or not P['heads']: ok = False; break
            systems, _ = vsys.build(P, t)
            Hpt = P['H']
            sel = []
            for sy in systems:
                yc = (P['S'][sy['staves'][0]]['top'] + P['S'][sy['staves'][-1]]['bottom']) / 2
                if y0 * Hpt <= yc <= y1 * Hpt: sel.append(sy)
            if not sel: continue
            for sy in sel:
                r = sy['read']
                if r['time']: t = r['time']
                for m in r['measures']:
                    if m.get('time'): t = m['time']
            pg = export_segment(P, sel, y0, y1)
            pg['seg'] = si_
            pages.append(pg)
        if not ok or not pages:
            miss.append(s['i']); stats['fallback'] += 1
            fn = f'{OUT}/{s["i"]}.json'
            if os.path.exists(fn): os.remove(fn)
            continue
        bad, tot = song_check(pages)
        stats['measures'] += tot; stats['bad'] += bad; stats['songs'] += 1
        if not bad: stats['clean'] += 1
        js = json.dumps(dict(v=1, pages=pages), ensure_ascii=False, separators=(',', ':'))
        with open(f'{OUT}/{s["i"]}.json', 'w') as f: f.write(js)
        size += len(js)
    print(stats, 'size MB', round(size / 1e6, 1), 'fallback', miss)

if __name__ == '__main__':
    main(set(int(a) for a in sys.argv[1:]) or None)
