import collections
def find_staves(lines):
    hs = [l for l in lines if abs(l['y1'] - l['y0']) < 0.05 and abs(l['x1'] - l['x0']) > 15 and l['w'] < 0.55]
    rows = collections.defaultdict(list)
    for l in hs:
        rows[round((l['y0'] + l['y1']) / 2, 1)].append((min(l['x0'], l['x1']), max(l['x0'], l['x1'])))
    # merge rows that are within 0.15
    ys = sorted(rows)
    merged = []
    for y in ys:
        if merged and y - merged[-1][0] < 0.15:
            merged[-1][1].extend(rows[y])
        else:
            merged.append([y, list(rows[y])])
    # each row -> segments merged by x
    R = []
    for y, segs in merged:
        segs.sort()
        cur = None; out = []
        for a, b in segs:
            if cur and a <= cur[1] + 1.0: cur[1] = max(cur[1], b)
            else:
                if cur: out.append(cur)
                cur = [a, b]
        out.append(cur)
        for a, b in out:
            if b - a > 40: R.append(dict(y=y, x0=a, x1=b))
    R.sort(key=lambda r: (r['y'], r['x0']))
    staves = []
    used = set()
    for i, r in enumerate(R):
        if i in used: continue
        grp = [i]
        for j in range(i + 1, len(R)):
            if j in used: continue
            q = R[j]; last = R[grp[-1]]
            if abs(q['x0'] - r['x0']) > 2 or abs(q['x1'] - r['x1']) > 2: continue
            d = q['y'] - last['y']
            if len(grp) == 1:
                if 2.5 < d < 6: grp.append(j)
                elif d >= 6: break
            else:
                sp = R[grp[1]]['y'] - R[grp[0]]['y']
                if abs(d - sp) < 0.25: grp.append(j)
                elif d > sp + 0.25: break
            if len(grp) == 5: break
        if len(grp) == 5:
            used.update(grp)
            ys5 = [R[k]['y'] for k in grp]
            staves.append(dict(lines=ys5, x0=r['x0'], x1=r['x1'], sp=(ys5[4] - ys5[0]) / 4))
    staves.sort(key=lambda s: (s['lines'][0], s['x0']))
    return staves
