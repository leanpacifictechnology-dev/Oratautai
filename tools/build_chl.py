#!/usr/bin/env python3
"""Download NOAA VIIRS chlorophyll (gap-filled DINEOF, near real-time, 9 km, daily) around an island.
Output data/chl_<id>.json: {date, lats, lons, chl (latest day), avg (mean of the last days)} in mg/m^3.
Usage: build_chl.py <id> <S> <W> <N> <E>"""
import json, subprocess, sys, time
rid, S, W, N, E = sys.argv[1], *map(float, sys.argv[2:6])
SRC = [
    ('https://polarwatch.noaa.gov/erddap/griddap', 'nesdisVHNnoaaSNPPnoaa20NRTchlaGapfilledDaily'),
    ('https://coastwatch.pfeg.noaa.gov/erddap/griddap', 'nesdisVHNnoaaSNPPnoaa20NRTchlaGapfilledDaily'),
    ('https://oceanwatch.pifsc.noaa.gov/erddap/griddap', 'noaa_snpp_chla_daily'),
    ('https://oceanwatch.pifsc.noaa.gov/erddap/griddap', 'noaa_snpp_noaa20_chla_daily'),
    ('https://polarwatch.noaa.gov/erddap/griddap', 'nesdisVHNchlaDaily'),
    ('https://coastwatch.pfeg.noaa.gov/erddap/griddap', 'nesdisVHNchlaDaily'),
    ('https://coastwatch.noaa.gov/erddap/griddap', 'noaacwNPPN20VIIRSDINEOFDaily'),
]
def get(url):
    r = subprocess.run(['curl', '-sSL', '--retry', '2', '--retry-delay', '5', '--max-time', '150', '-A', 'OraTautai/1.0 (+https://orotautai.com)',
                        '-w', '\n%{http_code}', url], capture_output=True, text=True)
    body, _, code = r.stdout.rpartition('\n')
    if code != '200': raise RuntimeError(f'HTTP {code} {body[:160]!r} {r.stderr[:80]}')
    return json.loads(body)
def fetch_all():
    got = []
    for host, ds in SRC:
        done = False
        for la in (f'({N}):1:({S})', f'({S}):1:({N})'):
            for alt in ('%5B(0.0)%5D', ''):  # some datasets have an altitude axis
                if done: break
                url = f'{host}/{ds}.json?chlor_a%5B(last-4):1:(last)%5D{alt}%5B{la}%5D%5B({W}):1:({E})%5D'
                try:
                    j = get(url); c = j['table']['columnNames']; last = max(r[c.index('time')] for r in j['table']['rows'])
                    print('ok', ds, last[:10]); got.append((last, ds, j)); done = True
                except Exception as e:
                    print('failed', ds, str(e)[:140])
    if not got: raise SystemExit('chlorophyll unavailable')
    got.sort(key=lambda x: x[0])
    print('using', got[-1][1], got[-1][0][:10])
    return got[-1][2]
j = fetch_all()
cols = j['table']['columnNames']; rows = j['table']['rows']
it, ila, ilo, iv = cols.index('time'), cols.index('latitude'), cols.index('longitude'), cols.index('chlor_a')
times = sorted({r[it] for r in rows}); lats = sorted({round(r[ila], 4) for r in rows}, reverse=True); lons = sorted({round(r[ilo], 4) for r in rows})
LI = {v: i for i, v in enumerate(lats)}; LO = {v: i for i, v in enumerate(lons)}
grid = {t: [None] * (len(lats) * len(lons)) for t in times}
for r in rows:
    v = r[iv]
    if v is not None and v > 0: grid[r[it]][LI[round(r[ila], 4)] * len(lons) + LO[round(r[ilo], 4)]] = round(v, 4)
import datetime
age = (datetime.datetime.utcnow() - datetime.datetime.strptime(times[-1][:10], '%Y-%m-%d')).days
if age > 10: raise SystemExit(f'newest chlorophyll is {age} days old: not publishing it')
last = [None] * (len(lats) * len(lons))
for t in times:  # newest value per cell over the last days (fills cloud gaps)
    for k, v in enumerate(grid[t]):
        if v is not None: last[k] = v
avg = []
for k in range(len(lats) * len(lons)):
    vs = [grid[t][k] for t in times if grid[t][k] is not None]
    avg.append(round(sum(vs) / len(vs), 4) if vs else None)
out = {'v': 1, 'id': rid, 'date': times[-1][:10], 'days': len(times), 'src': 'NOAA CoastWatch VIIRS chlorophyll (DINEOF gap-filled)',
       'lats': lats, 'lons': lons, 'chl': last, 'avg': avg}
with open(f'data/chl_{rid}.json', 'w') as f: json.dump(out, f, separators=(',', ':'))
vals = [v for v in last if v is not None]
print(f'data/chl_{rid}.json: {times[-1][:10]} grid {len(lats)}x{len(lons)} cells {len(vals)} min {min(vals):.3f} max {max(vals):.3f}')
