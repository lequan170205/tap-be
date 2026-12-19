# Primitive extraction from one PDF page: Opus glyphs, lines, fills, curves.
import pymupdf as fitz

import os
# the book's PDF (not kept in the repository): set KHO_PDF to its path
PDF = os.environ.get('KHO_PDF', 'TuyenTapThanhCa_LAUDATO_SI.pdf')

def glyphs(pg):
    out = []
    for b in pg.get_text('rawdict')['blocks']:
        for l in b.get('lines', []):
            for s in l['spans']:
                f = s['font']
                for c in s['chars']:
                    if c['c'] == ' ':
                        continue
                    x0, y0, x1, y1 = c['bbox']
                    out.append(dict(font=f, c=c['c'], size=s['size'], x=c['origin'][0], y=c['origin'][1],
                                    x0=x0, x1=x1, y0=y0, y1=y1))
    # the same glyph printed twice on the same spot counts once
    seen = set(); res = []
    for g in out:
        if g['font'].startswith('Opus'):
            k = (g['font'], g['c'], round(g['x'] * 5), round(g['y'] * 5))
            if k in seen: continue
            seen.add(k)
        res.append(g)
    return res

def drawings(pg):
    lines, fills, curves = [], [], []
    for d in pg.get_drawings():
        t = d['type']; w = d.get('width') or 0
        items = d['items']
        kinds = [i[0] for i in items]
        if 's' in t and kinds and set(kinds) == {'l'}:
            for i in items:
                p, q = i[1], i[2]
                lines.append(dict(x0=p.x, y0=p.y, x1=q.x, y1=q.y, w=w))
        if 'f' in t and d.get('fill') is not None:
            r = d['rect']
            if set(kinds) <= {'l', 're', 'qu'}:
                pts = []
                for i in items:
                    if i[0] == 'l': pts += [i[1], i[2]]
                    elif i[0] == 're': rr = i[1]; pts += [fitz.Point(rr.x0, rr.y0), fitz.Point(rr.x1, rr.y0), fitz.Point(rr.x1, rr.y1), fitz.Point(rr.x0, rr.y1)]
                    elif i[0] == 'qu': q = i[1]; pts += [q.ul, q.ur, q.lr, q.ll]
                fills.append(dict(x0=r.x0, y0=r.y0, x1=r.x1, y1=r.y1, pts=[(p.x, p.y) for p in pts], fill=d.get('fill')))
        if 'c' in kinds:
            ps = []
            for i in items:
                if i[0] == 'c': ps.append([(p.x, p.y) for p in i[1:5]])
                elif i[0] == 'l': ps.append([(i[1].x, i[1].y), (i[2].x, i[2].y)])
            r = d['rect']
            curves.append(dict(x0=r.x0, y0=r.y0, x1=r.x1, y1=r.y1, segs=ps, filled='f' in t))
        if 's' in t and 're' in kinds:
            for i in items:
                if i[0] == 're':
                    rr = i[1]
                    if rr.width < 0.4 * rr.height:   # an outlined thin vertical rectangle drawn as a line
                        lines.append(dict(x0=(rr.x0 + rr.x1) / 2, y0=rr.y0, x1=(rr.x0 + rr.x1) / 2, y1=rr.y1, w=max(w, rr.width)))
    return lines, fills, curves
