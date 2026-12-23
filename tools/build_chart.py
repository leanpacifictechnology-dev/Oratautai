#!/usr/bin/env python3
"""Build the offline chart for an island from OpenStreetMap (Overpass API).
Output: data/chart_<id>.json with land rings, reef, roads, runway and place labels.
Data (c) OpenStreetMap contributors, ODbL.  Usage: build_chart.py <id> <S> <W> <N> <E>"""
import json, sys, time, urllib.parse, urllib.request

rid, S, W, N, E = sys.argv[1], *map(float, sys.argv[2:6])
BB = f'{S},{W},{N},{E}'
Q = f"""[out:json][timeout:120];
(
  way["natural"="coastline"]({BB});
  way["natural"="reef"]({BB});
  relation["natural"="reef"]({BB});
  way["highway"~"^(trunk|primary|secondary|tertiary|unclassified|residential)$"]({BB});
  way["aeroway"="runway"]({BB});
  node["place"~"^(town|village|suburb|hamlet|islet)$"]({BB});
  nwr["harbour"]({BB});
  nwr["leisure"="marina"]({BB});
  nwr["landuse"="harbour"]({BB});
);
out geom;"""
HOSTS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter', 'https://overpass.private.coffee/api/interpreter']

def fetch():
    body = urllib.parse.urlencode({'data': Q}).encode()
    for attempt in range(3):
        for h in HOSTS:
            try:
                req = urllib.request.Request(h, data=body, headers={'User-Agent': 'OraTautai-chart/1.0 (+https://orotautai.com)'})
                with urllib.request.urlopen(req, timeout=180) as r:
                    j = json.load(r)
                print('fetched from', h, len(j.get('elements', [])), 'elements')
                return j
            except Exception as e:
                print('failed', h, e)
        time.sleep(20)
    raise SystemExit('Overpass unavailable')

r5 = lambda v: round(v, 5)
pts = lambda g: [[r5(p['lat']), r5(p['lon'])] for p in g]

def join_ways(ways):
    """Join coastline ways end to end into rings (or open lines where the box cuts them)."""
    segs = [(w['nodes'], pts(w['geometry'])) for w in ways if w.get('geometry')]
    out = []
    while segs:
        ids, coords = segs.pop(0)
        ids, coords = list(ids), list(coords)
        grown = True
        while grown and ids[0] != ids[-1]:
            grown = False
            for i, (j2, c2) in enumerate(segs):
                if j2[0] == ids[-1]:
                    ids += j2[1:]; coords += c2[1:]
                elif j2[-1] == ids[0]:
                    ids = j2[:-1] + ids; coords = c2[:-1] + coords
                elif j2[-1] == ids[-1]:
                    ids += j2[::-1][1:]; coords += c2[::-1][1:]
                elif j2[0] == ids[0]:
                    ids = j2[::-1][:-1] + ids; coords = c2[::-1][:-1] + coords
                else:
                    continue
                segs.pop(i); grown = True; break
        out.append({'closed': ids[0] == ids[-1], 'c': coords})
    return out

def simplify(c, tol=0.00004):
    """Douglas-Peucker in degrees (about 4 m), keeps file small."""
    if len(c) < 3: return c
    def rec(a, b):
        (y1, x1), (y2, x2) = c[a], c[b]; dmax, idx = 0, None
        dx, dy = x2 - x1, y2 - y1; L = (dx * dx + dy * dy) or 1e-18
        for i in range(a + 1, b):
            y, x = c[i]; t = max(0, min(1, ((x - x1) * dx + (y - y1) * dy) / L))
            d = ((x - x1 - t * dx) ** 2 + (y - y1 - t * dy) ** 2) ** .5
            if d > dmax: dmax, idx = d, i
        return rec(a, idx)[:-1] + rec(idx, b) if dmax > tol else [c[a], c[b]]
    return rec(0, len(c) - 1)

j = fetch()
els = j.get('elements', [])
coast = [e for e in els if e['type'] == 'way' and e.get('tags', {}).get('natural') == 'coastline']
land = [{'closed': x['closed'], 'c': simplify(x['c'])} for x in join_ways(coast)]
reef = []
for e in els:
    t = e.get('tags', {})
    if t.get('natural') != 'reef': continue
    if e['type'] == 'way' and e.get('geometry'): reef.append(simplify(pts(e['geometry'])))
    if e['type'] == 'relation':
        for m in e.get('members', []):
            if m.get('geometry'): reef.append(simplify(pts(m['geometry'])))
RK = {'trunk': 1, 'primary': 1, 'secondary': 2, 'tertiary': 2, 'unclassified': 3, 'residential': 3}
roads = [{'k': RK[e['tags']['highway']], 'c': simplify(pts(e['geometry']))} for e in els
         if e['type'] == 'way' and e.get('tags', {}).get('highway') in RK and e.get('geometry')]
runway = [simplify(pts(e['geometry'])) for e in els if e['type'] == 'way' and e.get('tags', {}).get('aeroway') == 'runway' and e.get('geometry')]
labels, seen = [], set()
def centre(e):
    if e['type'] == 'node': return e['lat'], e['lon']
    b = e.get('bounds')
    if b: return (b['minlat'] + b['maxlat']) / 2, (b['minlon'] + b['maxlon']) / 2
    g = e.get('geometry') or []
    return (sum(p['lat'] for p in g) / len(g), sum(p['lon'] for p in g) / len(g)) if g else (None, None)
for e in els:
    t = e.get('tags', {}); name = t.get('name:en') or t.get('name')
    if not name: continue
    kind = 'harbour' if (t.get('harbour') or t.get('leisure') == 'marina' or t.get('landuse') == 'harbour') else t.get('place')
    if not kind or (name, kind) in seen: continue
    lat, lon = centre(e)
    if lat is None: continue
    seen.add((name, kind)); labels.append({'n': name, 'k': kind, 'lat': r5(lat), 'lon': r5(lon)})

out = {'v': 1, 'id': rid, 'built': time.strftime('%Y-%m-%d'), 'src': '© OpenStreetMap contributors (ODbL)',
       'land': land, 'reef': reef, 'roads': roads, 'runway': runway, 'labels': labels}
path = f'data/chart_{rid}.json'
with open(path, 'w') as f: json.dump(out, f, separators=(',', ':'))
print(f'{path}: land {len(land)} rings ({sum(x["closed"] for x in land)} closed, {sum(len(x["c"]) for x in land)} pts), reef {len(reef)}, roads {len(roads)}, runway {len(runway)}, labels {len(labels)}')
print('labels:', ', '.join(f"{l['n']} ({l['k']})" for l in labels))
if not land or not any(x['closed'] for x in land): raise SystemExit('No closed coastline found')
