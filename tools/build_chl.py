#!/usr/bin/env python3
"""Download NOAA VIIRS chlorophyll (gap-filled DINEOF, near real-time, 9 km, daily) around an island.
Output data/chl_<id>.json: {date, lats, lons, chl (latest day), avg (mean of the last days)} in mg/m^3.
Usage: build_chl.py <id> <S> <W> <N> <E>"""
import json, sys, time, urllib.request
rid, S, W, N, E = sys.argv[1], *map(float, sys.argv[2:6])
SRC = [
    ('https://coastwatch.pfeg.noaa.gov/erddap/griddap', 'nesdisVHNnoaaSNPPnoaa20NRTchlaGapfilledDaily'),
    ('https://coastwatch.noaa.gov/erddap/griddap', 'noaacwNPPN20VIIRSDINEOFDaily'),
    ('https://coastwatch.pfeg.noaa.gov/erddap/griddap', 'nesdisVHNnoaaSNPPnoaa20chlaGapfilledDaily'),
]
def get(url):
    req = urllib.request.Request(url, headers={'User-Agent': 'OraTautai/1.0 (+https://orotautai.com)'})
    with urllib.request.urlopen(req, timeout=150) as r: return json.load(r)
def fetch():
    for host, ds in SRC:
        for la in (f'({N}):1:({S})', f'({S}):1:({N})'):
            for alt in ('[(0.0)]', ''):
                url = f'{host}/{ds}.json?chlor_a%5B(last-4):1:(last)%5D{alt.replace("[", "%5B").replace("]", "%5D")}%5B{la}%5D%5B({W}):1:({E})%5D'
                try:
                    j = get(url); print('ok', ds, url[:140]); return j
                except Exception as e:
                    print('failed', ds, str(e)[:120])
    raise SystemExit('chlorophyll unavailable')
j = fetch()
cols = j['table']['columnNames']; rows = j['table']['rows']
it, ila, ilo, iv = cols.index('time'), cols.index('latitude'), cols.index('longitude'), cols.index('chlor_a')
times = sorted({r[it] for r in rows}); lats = sorted({round(r[ila], 4) for r in rows}, reverse=True); lons = sorted({round(r[ilo], 4) for r in rows})
LI = {v: i for i, v in enumerate(lats)}; LO = {v: i for i, v in enumerate(lons)}
grid = {t: [None] * (len(lats) * len(lons)) for t in times}
for r in rows:
    v = r[iv]
    if v is not None and v > 0: grid[r[it]][LI[round(r[ila], 4)] * len(lons) + LO[round(r[ilo], 4)]] = round(v, 4)
last = grid[times[-1]]
avg = []
for k in range(len(lats) * len(lons)):
    vs = [grid[t][k] for t in times if grid[t][k] is not None]
    avg.append(round(sum(vs) / len(vs), 4) if vs else None)
out = {'v': 1, 'id': rid, 'date': times[-1][:10], 'days': len(times), 'src': 'NOAA CoastWatch VIIRS chlorophyll (DINEOF gap-filled)',
       'lats': lats, 'lons': lons, 'chl': last, 'avg': avg}
with open(f'data/chl_{rid}.json', 'w') as f: json.dump(out, f, separators=(',', ':'))
vals = [v for v in last if v is not None]
print(f'data/chl_{rid}.json: {times[-1][:10]} grid {len(lats)}x{len(lons)} cells {len(vals)} min {min(vals):.3f} max {max(vals):.3f}')
