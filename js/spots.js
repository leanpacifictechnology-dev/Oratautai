/* Ora Tautai: fish finder.
 * Scores the water all around the island for the chosen fish, using structure (FADs, the wahoo wall,
 * drop-offs), the water (temperature breaks, current edges, water temperature), moving current and the
 * user's own catch history. It picks the best spots and the best times of day (bite windows, tide,
 * moon feeding periods, moon phase, pressure trend, warming or cooling water).
 * Pure functions: no DOM, no network. Uses IF (core.js). */
(function (root) {
  'use strict';
  const IF = root.IF;
  const H = 3600000, M = 60000;

  /** Weights per target fish. Structure parts add to 1:
   *  fad = on the FAD; halo = the ring 1-5 km beyond a FAD (where the bigger fish usually are);
   *  line = the same distance from land as the FADs, all round the island; deep = 1000-3000 m water;
   *  wall = the wahoo depth band; slope = steep drop-offs. edge = share of the water score from breaks and edges. */
  const PROFILES = {
    all:    { name: 'Trolling (pelagics)', fad: 0.25, halo: 0.20, line: 0.15, deep: 0.15, wall: 0.15, slope: 0.10, sst: [24.5, 28.5], edge: 0.55 },
    wahoo:  { name: 'Wahoo',         fad: 0.10, halo: 0.10, line: 0.15, deep: 0.05, wall: 0.45, slope: 0.15, sst: [24.5, 27.5], edge: 0.45 },
    tuna:   { name: 'Tuna',          fad: 0.35, halo: 0.25, line: 0.15, deep: 0.10, wall: 0.05, slope: 0.10, sst: [25.0, 28.5], edge: 0.65 },
    mahi:   { name: 'Mahi mahi',     fad: 0.45, halo: 0.20, line: 0.15, deep: 0.10, wall: 0.00, slope: 0.10, sst: [25.0, 28.5], edge: 0.70 },
    marlin: { name: 'Marlin',        fad: 0.10, halo: 0.25, line: 0.15, deep: 0.25, wall: 0.05, slope: 0.20, sst: [25.5, 29.5], edge: 0.60 },
    sail:   { name: 'Sailfish',      fad: 0.15, halo: 0.25, line: 0.15, deep: 0.15, wall: 0.10, slope: 0.20, sst: [25.0, 28.5], edge: 0.60 }
  };
  /** Which profile a logged species belongs to. */
  function speciesKey(name) {
    const s = String(name || '').toLowerCase();
    if (/wahoo|paara|pāra/.test(s)) return 'wahoo';
    if (/mahi|dorado|dolphin/.test(s)) return 'mahi';
    if (/tuna|\bahi\b|albacore|skipjack|bonito|yellowfin|bigeye|kahi/.test(s)) return 'tuna';
    if (/sail/.test(s)) return 'sail';
    if (/marlin|spearfish|swordfish/.test(s)) return 'marlin';
    return 'other';
  }
  const clamp01 = v => Math.max(0, Math.min(1, v));
  const MOON4 = ph => ph < 0.125 || ph >= 0.875 ? 'New moon' : ph < 0.375 ? 'Waxing (first quarter)' : ph < 0.625 ? 'Full moon' : 'Waning (last quarter)';
  const tideState = h => h && h.sea != null ? (h.rate > 0.02 ? 'Rising tide' : h.rate < -0.02 ? 'Falling tide' : 'Slack tide') : null;

  // ------------------------------------------------------------------ times
  const avgSst = d => { const v = d.hours.map(h => h.sst).filter(x => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
  /** Water warming or cooling against the day before (°C). */
  function sstTrend(days, day) {
    const i = days.indexOf(day); if (i <= 0) return null;
    const a = avgSst(days[i - 1]), b = avgSst(day);
    return a == null || b == null ? null : b - a;
  }
  /** Fish score for one hour (0-100): bite window, tide, feeding period, moon, pressure trend, water trend.
   *  Wind and swell are left out on purpose: this is about the fish, not comfort. */
  function fishHour(h, trend) {
    const base = ((h.bite || 0) + (h.tide || 0) + (h.sol || 0) + (h.moon || 0)) / 70 * 85;
    let pr = 0, prTxt = null;
    if (h.pTrend != null) {
      const p = h.pTrend;
      if (p <= -2.5) { pr = -4; prTxt = 'Pressure dropping fast (weather change): the bite can shut down'; }
      else if (p <= -0.5) { pr = 8; prTxt = 'Pressure falling slowly: fish often feed hard ahead of a change'; }
      else if (p < 0.5) { pr = 4; prTxt = 'Pressure steady: settled fish'; }
      else if (p >= 1.5) { pr = -6; prTxt = 'Pressure rising fast: often a slow bite'; }
    }
    let wt = 0, wtTxt = null;
    if (trend != null) {
      if (trend >= 0.1) { wt = 5; wtTxt = `Water warming (+${trend.toFixed(2)} °C on yesterday)`; }
      else if (trend <= -0.1) { wt = -5; wtTxt = `Water cooling (${trend.toFixed(2)} °C on yesterday): fish can go quiet`; }
    }
    return { score: Math.max(0, Math.min(100, Math.round(base + pr + wt))), prTxt, wtTxt };
  }
  /** The two best 2-hour fishing windows of a day, with reasons. */
  function bestTimes(days, day) {
    const trend = sstTrend(days, day), a = day.astro;
    const lo = a.sunrise != null ? a.sunrise - 90 * M : day.date + 4 * H, hi = a.sunset != null ? a.sunset + 60 * M : day.date + 20 * H;
    const hs = day.hours.filter(h => h.t >= lo && h.t <= hi);
    const sc = hs.map(h => fishHour(h, trend));
    const cand = [];
    for (let i = 0; i < hs.length - 1; i++) cand.push({ i, start: hs[i].t, end: hs[i].t + 2 * H, score: Math.round((sc[i].score + sc[i + 1].score) / 2) });
    cand.sort((x, y) => y.score - x.score);
    const pick = [];
    cand.forEach(c => { if (pick.length < 2 && pick.every(p => Math.abs(p.start - c.start) >= 3 * H)) pick.push(c); });
    pick.sort((x, y) => x.start - y.start);
    return pick.map(c => {
      const h = hs[c.i], mid = c.start + H, why = [];
      if (a.sunrise != null && mid >= a.sunrise - 45 * M && mid <= a.sunrise + 150 * M) why.push('Dawn bite window');
      else if (a.sunset != null && mid >= a.sunset - 150 * M && mid <= a.sunset + 45 * M) why.push('Dusk bite window');
      const maj = (a.majors || []).find(t => t && Math.abs(mid - t) <= 90 * M), min = (a.minors || []).find(t => t && Math.abs(mid - t) <= 60 * M);
      if (maj) why.push(`Major moon feeding period ${IF.hhmm(maj)}`); else if (min) why.push(`Minor moon feeding period ${IF.hhmm(min)}`);
      const ts = tideState(h); if (ts && ts !== 'Slack tide') why.push(ts + ': water moving');
      else if (ts) why.push('Slack tide: slower');
      const f = fishHour(h, trend);
      if (f.prTxt) why.push(f.prTxt);
      if (f.wtTxt) why.push(f.wtTxt);
      if (a.phase != null) why.push('Moon: ' + MOON4(a.phase).toLowerCase());
      return { start: c.start, end: c.end, score: c.score, why, hour: h };
    });
  }

  // ------------------------------------------------------------------ places
  /** Water temperature, edge and current at a point from the ~9 km ocean grid (inverse-distance blend). */
  function waterAt(oc, lat, lon) {
    if (!oc || !oc.cells || !oc.cells.length) return null;
    let w = 0, sst = 0, sw = 0, edge = 0, tg = 0, spd = 0, n = 0;
    for (const c of oc.cells) {
      const d = IF.distM(lat, lon, c.lat, c.lon);
      if (d > 13000) continue;
      const k = 1 / Math.max(500, d) ** 2;
      w += k; edge += k * (c.score || 0); tg += k * (c.tg || 0); spd += k * (c.spd || 0); n++;
      if (c.sst != null) { sst += k * c.sst; sw += k; }
    }
    if (!n) return null;
    return { sst: sw ? sst / sw : null, edge: edge / w, tg: tg / w, spd: spd / w };
  }
  function nearestLabel(labels, lat, lon) {
    let best = null;
    (labels || []).forEach(l => {
      if (!/town|village|harbour/.test(l.k)) return;
      const d = IF.distM(lat, lon, l.lat, l.lon);
      if (!best || d < best.d) best = { d, l };
    });
    return best;
  }

  /** Chlorophyll at a point (newest value, nearest cell within ~10 km) and how it ranks in the area (0-1, log scale), plus fronts. */
  function chlPrep(g) {
    if (!g || !g.lats || !g.chl) return null;
    const v = g.chl.filter(x => x != null && x > 0).map(x => Math.log10(x));
    if (v.length < 4) return null;
    const lo = Math.min(...v), hi = Math.max(...v);
    return { g, lo, hi, span: Math.max(0.05, hi - lo) };
  }
  function chlAt(c, lat, lon) {
    if (!c) return null;
    const g = c.g, nl = g.lons.length;
    let bi = 0, bj = 0, bd = 1e9;
    g.lats.forEach((la, i) => { const d = Math.abs(la - lat); if (d < bd) { bd = d; bi = i; } });
    if (bd > 0.1) return null;
    bd = 1e9; g.lons.forEach((lo, j) => { const d = Math.abs(lo - lon); if (d < bd) { bd = d; bj = j; } });
    if (bd > 0.1) return null;
    const v = g.chl[bi * nl + bj]; if (v == null || v <= 0) return null;
    const rel = clamp01((Math.log10(v) - c.lo) / c.span);
    // front: biggest jump to a neighbouring cell, in log units
    let fr = 0;
    [[1, 0], [-1, 0], [0, 1], [0, -1]].forEach(([a, b]) => {
      const i = bi + a, j = bj + b; if (i < 0 || j < 0 || i >= g.lats.length || j >= nl) return;
      const w = g.chl[i * nl + j]; if (w != null && w > 0) fr = Math.max(fr, Math.abs(Math.log10(w) - Math.log10(v)));
    });
    return { v, rel, front: clamp01(fr / Math.max(0.04, c.span * 0.5)) };
  }
  /** Where the current meets the island: the up-current side (water pushed up) and the eddies behind it. */
  function islandEffect(r, lat, lon, depth, h) {
    if (!h || h.cur == null || h.curDir == null || h.cur < 0.25) return null;
    const dc = IF.distM(r.clat, r.clon, lat, lon), pb = IF.bearingFrom(r.clat, r.clon, lat, lon);
    const str = Math.min(1, h.cur / 0.6), from = (h.curDir + 180) % 360;
    const up = IF.angleDiff(pb, from), down = IF.angleDiff(pb, h.curDir);
    let v = 0, kind = null;
    if (up <= 60 && depth != null && depth >= 100 && depth <= 1500) { v = (1 - up / 60) * str; kind = 'up'; }
    if (down <= 55 && dc >= 7000 && dc <= 16000) {
      // eddies roll off both sides behind the island, strongest 20-45 degrees off the wake line
      const off = down >= 15 && down <= 45 ? 1 : down < 15 ? 0.6 : 1 - (down - 45) / 10;
      const w = off * str * (dc <= 12000 ? 1 : 1 - (dc - 12000) / 4000);
      if (w > v) { v = w; kind = 'wake'; }
    }
    return v > 0 ? { v: clamp01(v), kind, kn: h.cur, dir: from } : null;
  }

  /**
   * Finds the best spots for one time.
   * o = { r, day, days, t, bathy, ocean (IF.oceanAt result), marks, catches: [{lat, lon, t, species, moon, tide, time, sst}],
   *       strikes: [{lat, lon}], settings, target, labels }
   */
  function findSpots(o) {
    const r = o.r, s = o.settings, P = PROFILES[o.target] || PROFILES.all;
    const wMin = s.wahooMin || 300, wMax = s.wahooMax || 400;
    const fads = (o.marks || []).filter(m => m.type === 'fad' && m.lat != null);
    const wantKey = o.target && o.target !== 'all' ? o.target : null;
    const cs = (o.catches || []).filter(c => c.lat != null && (!wantKey || speciesKey(c.species) === wantKey));
    const hourNow = o.day.hours.find(h => h.t === Math.floor(o.t / H) * H) || o.day.hours[0];
    const now = { moon: o.day.astro && o.day.astro.phase != null ? MOON4(o.day.astro.phase) : null, tide: tideState(hourNow), time: o.timeBucket || null };

    // personal water temperature range from the user's own fish (3 or more)
    const ss = cs.map(c => c.sst).filter(x => x != null).sort((a, b) => a - b);
    const personal = ss.length >= 3;
    const range = personal ? [ss[Math.floor(ss.length * 0.2)] - 0.4, ss[Math.ceil(ss.length * 0.8) - 1] + 0.4] : P.sst;

    // candidate points: ~1 km grid over open water; FADs always included
    const pts = [];
    const step = 0.01;
    if (o.bathy) {
      for (let lat = r.latMax - step / 2; lat > r.latMin; lat -= step)
        for (let lon = r.lonMin + step / 2; lon < r.lonMax; lon += step) pts.push([lat, lon]);
    } else if (o.ocean) o.ocean.cells.forEach(c => pts.push([c.lat, c.lon]));
    fads.forEach(f => pts.push([f.lat, f.lon]));

    const dKm = 0.009; // about 1 km in latitude
    const chl = chlPrep(o.chl);
    const seen = (o.sightings || []).filter(x => x.lat != null);
    const res = [];
    for (const [lat, lon] of pts) {
      const depth = o.bathy ? IF.depthAt(o.bathy, lat, lon) : null;
      if (o.bathy && (depth == null || depth < 60)) continue; // land, lagoon, reef top
      // structure
      // FADs: on the FAD, the big-fish ring beyond it, and the same distance offshore all round the island
      const dc = IF.distM(lat, lon, r.clat, r.clon);
      let fad = 0, fadM = null, fadD = null, halo = 0, haloM = null, haloD = null, line = 0, lineM = null;
      fads.forEach(f => {
        const d = IF.distM(lat, lon, f.lat, f.lon), fc = IF.distM(f.lat, f.lon, r.clat, r.clon);
        const v = Math.exp(-((d / 800) ** 2));
        if (v > fad) { fad = v; fadM = f; fadD = d; }
        let hv = d < 1000 ? 0 : d < 2000 ? (d - 1000) / 1000 : d <= 4500 ? 1 : Math.max(0, 1 - (d - 4500) / 2000);
        if (dc < fc) hv *= 0.6; // beyond the FAD (further from land) is best
        if (hv > halo) { halo = hv; haloM = f; haloD = d; }
        const lv = Math.exp(-(((dc - fc) / 1500) ** 2));
        if (lv > line) { line = lv; lineM = f; }
      });
      let wall = 0, slope = 0, slopeV = 0;
      if (depth != null) {
        wall = depth >= wMin && depth <= wMax ? 1 : clamp01(1 - Math.min(Math.abs(depth - wMin), Math.abs(depth - wMax)) / 150);
        const nb = [[dKm, 0], [-dKm, 0], [0, dKm / Math.cos(lat * Math.PI / 180)], [0, -dKm / Math.cos(lat * Math.PI / 180)]]
          .map(([a, b]) => IF.depthAt(o.bathy, lat + a, lon + b)).filter(x => x != null);
        slopeV = nb.length ? Math.max(...nb.map(x => Math.abs(x - depth))) : 0; // m per km
        slope = clamp01(slopeV / 250);
      }
      const hasDepth = depth != null;
      // game fish water out to the 3000 m line
      const deep = !hasDepth ? 0 : depth < 300 ? 0 : depth < 1000 ? (depth - 300) / 700 : depth <= 3000 ? 1 : Math.max(0, 1 - (depth - 3000) / 600);
      const structure = hasDepth
        ? P.fad * fad + P.halo * halo + P.line * line + P.deep * deep + P.wall * wall + P.slope * slope
        : (P.fad * fad + P.halo * halo + P.line * line) / Math.max(0.01, P.fad + P.halo + P.line);
      // water
      const wa = waterAt(o.ocean, lat, lon);
      const sst = wa && wa.sst != null ? wa.sst : (hourNow && hourNow.sst != null ? hourNow.sst : null);
      let sstFit = null;
      if (sst != null) { const out = sst < range[0] ? range[0] - sst : sst > range[1] ? sst - range[1] : 0; sstFit = clamp01(1 - out / 1.2); }
      const edge = wa ? clamp01(wa.edge) : null;
      const water = edge != null && sstFit != null ? P.edge * edge + (1 - P.edge) * sstFit : edge != null ? edge : sstFit;
      // moving water
      const spd = wa ? wa.spd : (hourNow ? hourNow.cur : null);
      const cur = spd == null ? null : spd < 0.15 ? 0.3 : spd <= 1.6 ? 1 : 0.7;
      // the user's own history here, weighted by how alike the conditions were
      let hist = null, near = 0, alike = 0;
      if (cs.length || (o.strikes || []).length) {
        let sum = 0;
        cs.forEach(c => {
          const d = IF.distM(lat, lon, c.lat, c.lon); if (d > 6000) return;
          const k = Math.exp(-((d / 2000) ** 2));
          let sim = 0.4, hits = 0;
          if (now.moon && c.moon === now.moon) { sim += 0.15; hits++; }
          if (now.tide && c.tide === now.tide) { sim += 0.15; hits++; }
          if (now.time && c.time === now.time) { sim += 0.15; hits++; }
          if (sst != null && c.sst != null && Math.abs(c.sst - sst) <= 0.5) { sim += 0.15; hits++; }
          const age = (Date.now() - (c.real || c.t)) / (365 * 24 * H);
          sum += k * sim * (age > 1 ? 0.6 : 1);
          if (d <= 2000) { near++; if (hits >= 2) alike++; }
        });
        (o.strikes || []).forEach(k => { if (k.lat == null) return; const d = IF.distM(lat, lon, k.lat, k.lon); if (d <= 6000) sum += 0.3 * Math.exp(-((d / 2000) ** 2)); });
        hist = 1 - Math.exp(-1.2 * sum);
      }
      // bait signs: plankton-rich water, your bird and bait sightings, the island current effect
      const ch = chlAt(chl, lat, lon), isl = islandEffect(r, lat, lon, depth, hourNow);
      let sight = 0, sightN = 0, sightAge = null;
      seen.forEach(x => {
        const d = IF.distM(lat, lon, x.lat, x.lon); if (d > 5000) return;
        const k = Math.exp(-((d / 1800) ** 2));
        // fresh sightings count most; older ones still show where bait tends to turn up
        const fresh = x.ageH <= 24 ? Math.exp(-x.ageH / 8) : 0.25 * Math.exp(-x.ageH / (24 * 30));
        sight += k * fresh;
        if (d <= 2500) { sightN++; if (sightAge == null || x.ageH < sightAge) sightAge = x.ageH; }
      });
      sight = 1 - Math.exp(-1.5 * sight);
      const chlV = ch ? 0.6 * ch.rel + 0.4 * ch.front : null;
      const baitParts = [[0.35, chlV], [0.35, isl ? isl.v : (hourNow && hourNow.cur != null ? 0 : null)], [0.6, seen.length ? sight : null]].filter(p => p[1] != null);
      const bw = baitParts.reduce((a, p) => a + p[0], 0);
      const bait = bw ? Math.min(1, baitParts.reduce((a, p) => a + p[0] * p[1], 0) / Math.min(bw, 0.7)) : null;
      // blend (missing parts drop out and the rest are re-weighted)
      const parts = [[0.35, structure], [0.25, water], [0.20, hist], [0.15, bait], [0.05, cur]].filter(p => p[1] != null);
      const wsum = parts.reduce((a, p) => a + p[0], 0);
      const total = wsum ? parts.reduce((a, p) => a + p[0] * p[1], 0) / wsum : 0;
      res.push({ lat, lon, depth, ch, isl, sightN, sightAge, bait, dc, halo, haloM, haloD, line, lineM, deep, fad, fadM, fadD, wall, slope, slopeV, sst, sstFit, edge, tg: wa ? wa.tg : null, spd, hist, near, alike, score: Math.round(100 * total) });
    }
    res.sort((a, b) => b.score - a.score);
    const spots = [];
    for (const p of res) {
      if (spots.length >= 3) break;
      if (spots.some(q => IF.distM(p.lat, p.lon, q.lat, q.lon) < 3500)) continue;
      // at most two of the three spots round the same FAD, so there is always a real alternative
      const tie = p.fad > 0.6 && p.fadM ? p.fadM.id || p.fadM.name : p.halo >= 0.7 && p.haloM ? p.haloM.id || p.haloM.name : null;
      if (tie && spots.filter(q => q.tie === tie).length >= 2) continue;
      p.tie = tie;
      spots.push(p);
    }
    spots.forEach((p, i) => {
      p.n = i + 1;
      const why = [], against = [];
      if (p.fad > 0.5 && p.fadM) why.push(p.fadD < 150 ? `Right on ${p.fadM.name}: FADs hold bait and fish` : `${Math.round(p.fadD)} m from ${p.fadM.name}`);
      if (p.halo >= 0.7 && p.haloM) why.push(`Big-fish zone: ${(p.haloD / 1000).toFixed(1)} km beyond ${p.haloM.name}`);
      if (p.line >= 0.7 && p.fad < 0.5 && p.lineM) why.push(`Same distance offshore as ${p.lineM.name} (${(p.dc / 1000).toFixed(1)} km from the island centre)`);
      if (p.deep >= 0.8 && p.depth != null && p.wall < 0.8) why.push(`Deep water, about ${Math.round(p.depth)} m: bigger fish range out to the 3000 m line`);
      if (p.wall >= 0.8 && p.depth != null) why.push(`On the ${wMin}–${wMax} m wahoo wall (about ${Math.round(p.depth)} m)`);
      if (p.slope >= 0.6) why.push(`Steep drop-off: about ${Math.round(p.slopeV)} m per km`);
      if (p.edge != null && p.edge >= 0.45) why.push(p.tg != null && p.tg * 10 >= 0.15 ? `Temperature break about ${(p.tg * 10).toFixed(1)} °C per 10 km: bait gathers along it` : 'Current edge: bait gathers where currents meet');
      if (p.sst != null) {
        if (p.sstFit >= 0.9) why.push(`Water ${p.sst.toFixed(1)} °C: ${personal ? 'in the range of your own catches' : 'good for pelagics'}`);
        else if (p.sstFit < 0.6) against.push(`Water ${p.sst.toFixed(1)} °C: ${p.sst < range[0] ? 'on the cool side' : 'on the warm side'}${personal ? ' for your catches' : ''}`);
      }
      if (p.near) why.push(`${p.near} of your catch${p.near > 1 ? 'es' : ''} within 2 km${p.alike ? ` (${p.alike} on days like this)` : ''}`);
      if (p.sightN) why.push(`Birds or bait seen here ${p.sightAge < 1 ? 'in the last hour' : p.sightAge < 24 ? Math.round(p.sightAge) + ' h ago' : Math.round(p.sightAge / 24) + ' days ago'}${p.sightN > 1 ? ` (${p.sightN} sightings)` : ''}`);
      if (p.isl && p.isl.v >= 0.5) why.push(p.isl.kind === 'up'
        ? `Current (${p.isl.kn.toFixed(1)} kn from the ${IF.compass(p.isl.dir)}) runs into the island here: water is pushed up and bait gathers`
        : 'Eddy behind the island, down-current: bait collects in the slower water');
      if (p.ch && (p.ch.rel >= 0.65 || p.ch.front >= 0.6)) why.push(p.ch.front >= 0.6
        ? `Edge of plankton-rich water (chlorophyll ${p.ch.v.toFixed(2)} mg/m³): bait works along it`
        : `Plankton-rich water (chlorophyll ${p.ch.v.toFixed(2)} mg/m³): food for bait`);
      if (p.spd != null && p.spd >= 0.2 && p.spd <= 1.6) why.push(`Current ${p.spd.toFixed(1)} kn: moving water`);
      else if (p.spd != null && p.spd < 0.15) against.push('Very little current');
      p.why = why; p.against = against;
      if (p.fad > 0.6 && p.fadM) p.name = p.fadM.name;
      else if (p.halo >= 0.7 && p.haloM) p.name = `Off ${p.haloM.name.replace(/ FAD$/i, ' FAD')}, ${(p.haloD / 1000).toFixed(1)} km ${IF.compass(IF.bearingFrom(p.haloM.lat, p.haloM.lon, p.lat, p.lon))}`;
      else {
        const nl = nearestLabel(o.labels, p.lat, p.lon);
        const what = p.wall >= 0.8 ? 'Wahoo wall' : p.slope >= 0.6 ? 'Drop-off' : p.edge != null && p.edge >= 0.45 ? 'Current edge' : p.line >= 0.7 ? 'FAD line' : p.deep >= 0.8 ? 'Deep water' : 'Open water';
        p.name = nl ? `${what}, ${(nl.d / 1000).toFixed(1)} km ${IF.compass(IF.bearingFrom(nl.l.lat, nl.l.lon, p.lat, p.lon))} of ${nl.l.n.replace(/ (Harbour|Port)$/, '')}` : what;
      }
    });
    return { spots, profile: P, personal, range, hasOcean: !!o.ocean, hasDepth: !!o.bathy, hasChl: !!chl, sightingsUsed: seen.length, catchesUsed: cs.length };
  }

  root.OTS = { PROFILES, speciesKey, bestTimes, findSpots, fishHour, MOON4, chlPrep, chlAt, islandEffect };
})(typeof window !== 'undefined' ? window : globalThis);
