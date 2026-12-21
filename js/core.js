/* Ora Tautai - core logic (no DOM). Works in the browser and in Node for tests.
 *
 * Time convention: "local ms" = region wall-clock time stored as if it were UTC.
 * e.g. 05:00 in Rarotonga -> Date.UTC(y,m,d,5,0). Real UTC ms = localMs - offsetSec*1000.
 * Format local ms with getUTC* functions. This keeps times right even if the
 * phone is set to another time zone.
 */
(function (root) {
  'use strict';
  const SunCalc = root.SunCalc || (typeof require !== 'undefined' ? require('../vendor/suncalc.js') : null);

  const REGIONS = [
    {
      id: 'rarotonga', name: 'Rarotonga', tz: 'Pacific/Rarotonga', offset: -36000,
      // known FADs, added to everyone's map once (they can edit or delete them)
      fads: [{ id: 'fad-raro-rarotongan', name: 'Rarotongan FAD', lat: -21.28, lon: -159.86 }],
      clat: -21.235, clon: -159.778,          // island centre (sun/moon + leeward maths)
      mlat: -21.18, mlon: -159.84,            // offshore point for sea temp, current, swell, tide
      latMin: -21.40, latMax: -21.06, lonMin: -160.00, lonMax: -159.56,  // depth-map box
      zoom: 12, windy: 'https://www.windy.com/-21.23/-159.81/12'
    }
    // Add more islands here later (Aitutaki etc.) - FADs are plotted per island in the app.
  ];

  const DEFAULT_SETTINGS = {
    regionId: 'rarotonga', wahooMin: 300, wahooMax: 400, defaultRadius: 500,
    trollMin: 12, trollMax: 14, alerts: true, beep: true, onlineMap: true, omKey: '',
    layers: { edges: false, arrows: false, sst: false, depth: true }
  };

  const SPECIES = ['Wahoo', 'Yellowfin tuna', 'Skipjack tuna', 'Mahi mahi', 'Blue marlin',
    'Sailfish', 'Barracuda', 'Trevally', 'Rainbow runner', 'Other'];

  // ------------------------------------------------------------------ time
  const H = 3600000, D = 86400000;
  const pad = n => String(n).padStart(2, '0');
  const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const MO = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  function parseLocal(s) { // "2026-12-17T05:00" -> local ms
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(s);
    return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  }
  const nowLocal = off => Date.now() + off * 1000;
  const dayStart = ms => Math.floor(ms / D) * D;
  const toReal = (ms, off) => ms - off * 1000;
  const fromReal = (ms, off) => ms + off * 1000;
  const hhmm = ms => ms == null ? '--:--' : pad(new Date(ms).getUTCHours()) + ':' + pad(new Date(ms).getUTCMinutes());
  const wday = ms => WD[new Date(ms).getUTCDay()];
  const dayLabel = ms => { const d = new Date(ms); return WD[d.getUTCDay()] + ' ' + d.getUTCDate() + ' ' + MO[d.getUTCMonth()]; };
  const dateTimeLabel = ms => { const d = new Date(ms); return d.getUTCDate() + ' ' + MO[d.getUTCMonth()] + ' ' + d.getUTCFullYear() + ' ' + hhmm(ms); };
  const fmtDur = ms => { const m = Math.max(0, Math.round(ms / 60000)); return Math.floor(m / 60) + ':' + pad(m % 60); };

  const C16 = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
  const C8 = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  const norm = d => ((d % 360) + 360) % 360;
  const compass = d => d == null ? '-' : C16[Math.floor((norm(d) + 11.25) / 22.5) % 16];
  const compass8 = d => d == null ? '-' : C8[Math.floor((norm(d) + 22.5) / 45) % 8];

  // ------------------------------------------------------------- astronomy
  const RAD = Math.PI / 180;
  function moonPhaseName(p) {
    if (p < 0.03 || p > 0.97) return 'New moon';
    if (p < 0.22) return 'Waxing crescent';
    if (p < 0.28) return 'First quarter';
    if (p < 0.47) return 'Waxing gibbous';
    if (p < 0.53) return 'Full moon';
    if (p < 0.72) return 'Waning gibbous';
    if (p < 0.78) return 'Last quarter';
    return 'Waning crescent';
  }

  /** day = local ms of midnight. Scans in 5-minute steps. Returns local ms times. */
  function dayAstro(day, lat, lon, off) {
    const step = 5, n = 24 * 60 / step;
    const sun = [], moon = [];
    for (let i = 0; i <= n; i++) {
      const real = new Date(toReal(day + i * step * 60000, off));
      sun.push(SunCalc.getPosition(real, lat, lon).altitude);
      moon.push(SunCalc.getMoonPosition(real, lat, lon).altitude);
    }
    const at = idx => Math.round(day + idx * step * 60000);
    const rise = (a, h0) => { for (let i = 1; i <= n; i++) if (a[i - 1] < h0 && a[i] >= h0) return at(i - 1 + (h0 - a[i - 1]) / (a[i] - a[i - 1])); return null; };
    const fall = (a, h0) => { for (let i = 1; i <= n; i++) if (a[i - 1] >= h0 && a[i] < h0) return at(i - 1 + (a[i - 1] - h0) / (a[i - 1] - a[i])); return null; };
    const peak = (a, hi) => {
      for (let i = 1; i < n; i++) {
        if (hi ? (a[i] >= a[i - 1] && a[i] > a[i + 1]) : (a[i] <= a[i - 1] && a[i] < a[i + 1])) return at(i);
      }
      return null;
    };
    const ill = SunCalc.getMoonIllumination(new Date(toReal(day + 12 * H, off)));
    const r = {
      sunrise: rise(sun, -0.833 * RAD), sunset: fall(sun, -0.833 * RAD),
      moonrise: rise(moon, 0.133 * RAD), moonset: fall(moon, 0.133 * RAD),
      overhead: peak(moon, true), underfoot: peak(moon, false),
      phase: ill.phase, illum: ill.fraction
    };
    r.phaseName = moonPhaseName(r.phase);
    r.majors = [r.overhead, r.underfoot].filter(x => x != null);
    r.minors = [r.moonrise, r.moonset].filter(x => x != null);
    return r;
  }

  // ------------------------------------------------------------------ tides
  function tideRates(h) {
    return h.map((cur, i) => {
      const p = i > 0 ? h[i - 1] : null, nx = i < h.length - 1 ? h[i + 1] : null;
      if (p != null && nx != null) return (nx - p) / 2;
      if (cur != null && nx != null) return nx - cur;
      if (cur != null && p != null) return cur - p;
      return 0;
    });
  }
  function findTides(t, h) {
    const out = [];
    for (let i = 1; i < Math.min(t.length, h.length) - 1; i++) {
      const a = h[i - 1], b = h[i], c = h[i + 1];
      if (a == null || b == null || c == null) continue;
      const high = b >= a && b > c, low = b <= a && b < c;
      if (!high && !low) continue;
      const den = a - 2 * b + c;
      let off = Math.abs(den) < 1e-9 ? 0 : 0.5 * (a - c) / den;
      off = Math.max(-1, Math.min(1, off));
      out.push({ time: t[i] + Math.round(off * 60) * 60000, height: b - 0.25 * (a - c) * off, high });
    }
    return out;
  }

  // ------------------------------------------------------------ conditions
  function knotsFactor(unit) {
    const u = String(unit || 'km/h').toLowerCase();
    if (u.includes('kn') || u.includes('kt')) return 1;
    if (u.includes('m/s')) return 1.943844;
    if (u.includes('mph')) return 0.868976;
    return 1 / 1.852;
  }

  function forecastUrl(r, s, past, future) {
    const key = (s.omKey || '').trim();
    const host = key ? 'https://customer-api.open-meteo.com' : 'https://api.open-meteo.com';
    const q = new URLSearchParams({
      latitude: r.clat, longitude: r.clon,
      hourly: 'wind_speed_10m,wind_direction_10m,wind_gusts_10m,cloud_cover,precipitation,precipitation_probability,pressure_msl,uv_index,temperature_2m',
      wind_speed_unit: 'kn', timezone: r.tz, past_days: past, forecast_days: future + 1
    });
    if (key) q.set('apikey', key);
    return host + '/v1/forecast?' + q;
  }
  function marineUrl(r, s, past, future) {
    const key = (s.omKey || '').trim();
    const host = key ? 'https://customer-marine-api.open-meteo.com' : 'https://marine-api.open-meteo.com';
    const q = new URLSearchParams({
      latitude: r.mlat, longitude: r.mlon,
      hourly: 'wave_height,swell_wave_height,swell_wave_period,swell_wave_direction,ocean_current_velocity,ocean_current_direction,sea_surface_temperature,sea_level_height_msl',
      timezone: r.tz, past_days: past, forecast_days: future + 1, cell_selection: 'sea'
    });
    if (key) q.set('apikey', key);
    return host + '/v1/marine?' + q;
  }

  /** Builds day objects from the two Open-Meteo JSON responses. */
  function buildDays(r, f, m) {
    const off = (f.utc_offset_seconds != null) ? f.utc_offset_seconds : r.offset;
    const fh = f.hourly || {}, mh = (m && m.hourly) || {}, mu = (m && m.hourly_units) || {};
    const col = (h, k) => (h[k] || []).map(v => v == null ? null : +v);
    const ft = (fh.time || []), mt = (mh.time || []);
    const mi = new Map(mt.map((s, i) => [s, i]));
    const W = col(fh, 'wind_speed_10m'), WD_ = col(fh, 'wind_direction_10m'), G = col(fh, 'wind_gusts_10m'),
      CL = col(fh, 'cloud_cover'), RN = col(fh, 'precipitation'), RP = col(fh, 'precipitation_probability'),
      PR = col(fh, 'pressure_msl'), UV = col(fh, 'uv_index'), TA = col(fh, 'temperature_2m');
    const WV = col(mh, 'wave_height'), SW = col(mh, 'swell_wave_height'), SP = col(mh, 'swell_wave_period'),
      SD = col(mh, 'swell_wave_direction'), CU = col(mh, 'ocean_current_velocity'), CD = col(mh, 'ocean_current_direction'),
      SST = col(mh, 'sea_surface_temperature'), SL = col(mh, 'sea_level_height_msl');
    const cf = knotsFactor(mu.ocean_current_velocity);
    const rates = tideRates(SL);
    const tides = findTides(mt.map(parseLocal), SL);
    const at = (a, i) => (i == null || i < 0 || i >= a.length) ? null : a[i];

    const hours = ft.map((s, i) => {
      const j = mi.get(s);
      const cu = at(CU, j);
      return {
        t: parseLocal(s), wind: at(W, i), windDir: at(WD_, i), gust: at(G, i), cloud: at(CL, i), rain: at(RN, i),
        wave: at(WV, j), swell: at(SW, j), swellP: at(SP, j), swellDir: at(SD, j),
        cur: cu == null ? null : cu * cf, curDir: at(CD, j), sst: at(SST, j), sea: at(SL, j),
        rate: j == null ? 0 : rates[j], score: 0,
        rainP: at(RP, i), press: at(PR, i), uv: at(UV, i), air: at(TA, i),
        pTrend: (at(PR, i) != null && at(PR, i - 3) != null) ? at(PR, i) - at(PR, i - 3) : null
      };
    });
    const today = dayStart(nowLocal(off));
    const byDay = new Map();
    hours.forEach(h => { const d = dayStart(h.t); if (!byDay.has(d)) byDay.set(d, []); byDay.get(d).push(h); });
    const days = [...byDay.keys()].sort((a, b) => a - b).map(d => {
      const day = {
        date: d, hours: byDay.get(d), astro: dayAstro(d, r.clat, r.clon, off),
        tides: tides.filter(t => dayStart(t.time) === d), rel: Math.round((d - today) / D)
      };
      scoreDay(day);
      return day;
    });
    const ranges = days.map(d => tideRange(d)).filter(v => v != null);
    const maxRange = ranges.length ? Math.max(...ranges) : null;
    days.forEach(d => { d.range = tideRange(d); d.strength = (d.range != null && maxRange) ? d.range / maxRange : null; });
    return { days, offset: off, tides };
  }

  // --------------------------------------------------------------- scoring
  function scoreHour(h, day, maxRate) {
    const a = day.astro, mid = h.t + 30 * 60000, d0 = dayStart(mid);
    let bite = 0;
    const dawn = a.sunrise != null ? a.sunrise - 30 * 60000 : null;
    const nine = d0 + 9 * H, four = d0 + 16 * H;
    const dusk = a.sunset != null ? a.sunset + 20 * 60000 : d0 + 18.5 * H;
    if (dawn != null && mid >= dawn && mid < nine) bite = 30;
    else if (mid >= four && mid < dusk) bite = 25;
    else if (a.sunrise != null && a.sunset != null && mid > a.sunrise && mid < a.sunset) bite = 10;

    const tide = maxRate < 0.01 ? 10 : Math.round(20 * Math.abs(h.rate) / maxRate);

    let sol = 0;
    a.majors.forEach(t => { if (Math.abs(mid - t) <= 75 * 60000) sol = 15; });
    if (!sol) a.minors.forEach(t => { if (Math.abs(mid - t) <= 45 * 60000) sol = 8; });

    const p = a.phase, dist = Math.min(p, 1 - p, Math.abs(p - 0.5));
    const moon = dist < 0.1 ? 5 : (dist < 0.15 ? 2 : 0);

    let w = 0;
    const ws = h.wind || 0;
    if (ws > 25) w = -40; else if (ws > 18) w = -25; else if (ws > 12) w = -10;
    if ((h.gust || 0) > 30) w -= 10;
    const sw = h.swell != null ? h.swell : (h.wave || 0);
    if (sw > 3.5) w -= 25; else if (sw > 2.5) w -= 10;

    let pr = 0;
    if (h.pTrend != null) { if (h.pTrend <= -1) pr = 5; else if (h.pTrend >= 2) pr = -5; }
    w += pr;
    Object.assign(h, { bite, tide, sol, moon, wx: w, pr });
    h.score = Math.max(0, Math.min(100, Math.round((bite + tide + sol + moon) / 70 * 100) + w));
  }

  function scoreDay(day) {
    const maxRate = day.hours.reduce((p, h) => Math.max(p, Math.abs(h.rate)), 0);
    day.hours.forEach(h => scoreHour(h, day, maxRate));
    let best = -1, avg = -1;
    for (let i = 0; i < day.hours.length - 1; i++) {
      const v = (day.hours[i].score + day.hours[i + 1].score) / 2;
      if (v > avg) { avg = v; best = i; }
    }
    day.score = best >= 0 ? Math.round(avg) : 0;
    day.bestStart = best >= 0 ? day.hours[best].t : null;
    day.bestEnd = best >= 0 ? day.hours[best].t + 2 * H : null;
  }

  const scoreColor = s => s >= 75 ? '#1b8e3e' : s >= 60 ? '#5fa83a' : s >= 45 ? '#d99a00' : s >= 30 ? '#e2681a' : '#c62828';
  const scoreLabel = s => s >= 75 ? 'Excellent' : s >= 60 ? 'Good' : s >= 45 ? 'Fair' : s >= 30 ? 'Poor' : 'Bad';

  function bearingFrom(lat0, lon0, lat, lon) {
    const dx = (lon - lon0) * Math.cos(lat0 * RAD), dy = lat - lat0;
    return norm(Math.atan2(dx, dy) / RAD);
  }
  const angleDiff = (a, b) => { const d = norm(a - b); return d > 180 ? 360 - d : d; };

  /** Ronnie's rule: wind decides the leeward side -> FAD priority + wahoo side. */
  function recommend(day, marks, r, s) {
    let h = day.bestStart != null ? day.hours.find(x => x.t === day.bestStart) : null;
    if (!h) h = day.hours[Math.min(7, day.hours.length - 1)];
    if (!h || h.windDir == null || h.wind == null) return { lines: [{ t: 'No wind data for this day.' }], ranked: [], side: null, lee: null, hour: h || null, light: true };
    const lee = norm(h.windDir + 180), side = compass8(lee), lines = [];
    const ranked = marks.filter(m => m.type === 'fad').map(m => {
      const b = bearingFrom(r.clat, r.clon, m.lat, m.lon);
      return { m, b, fit: Math.cos(angleDiff(b, lee) * RAD) };
    }).sort((a, b) => b.fit - a.fit);
    lines.push({ t: `Wind ${Math.round(h.wind)} kn from ${compass(h.windDir)} at ${hhmm(h.t)}. The leeward (sheltered) side is ${side}.` });
    if (h.wind > 18) lines.push({ t: 'Strong wind: stay on the sheltered side or stay in.', warn: true });
    if (h.wind < 8) lines.push({ t: 'Light wind: all sides are fishable. Pick the FAD with bird and surface action.' });
    if (!ranked.length) lines.push({ t: 'Add your FADs (long-press the map, or Settings → Add by coordinates) to get FAD picks.' });
    ranked.slice(0, 2).forEach((p, i) => lines.push({ t: `${i ? '2nd' : '1st'} pick: ${p.m.name} (${compass8(p.b)} side)`, strong: !i }));
    lines.push({ t: `Wahoo: troll ${s.trollMin}–${s.trollMax} kn along the ${s.wahooMin}–${s.wahooMax} m wall on the ${side} side, with a wire trace.` });
    lines.push({ t: 'Any FAD can fire regardless. Check birds and surface activity on arrival.' });
    return { lines, ranked, side, lee, hour: h, light: h.wind < 8 };
  }

  // ----------------------------------------------------------- coordinates
  /** "-21.2057", "21.2057 S", "21 12.345 S", "21°12.345'S", "21 12 20.7 S". */
  function parseCoord(input, isLat, regionValue) {
    const s = String(input || '').trim().toUpperCase();
    if (!s) return null;
    const hasHemi = /[NSEW]/.test(s);
    let neg = s.startsWith('-') || /[SW]/.test(s);
    if (!hasHemi && !s.startsWith('-') && regionValue < 0) neg = true;
    const nums = (s.match(/\d+(?:\.\d+)?/g) || []).map(Number);
    if (!nums.length) return null;
    let v = nums[0] + (nums[1] || 0) / 60 + (nums[2] || 0) / 3600;
    if (neg) v = -v;
    if (isLat ? Math.abs(v) > 90 : Math.abs(v) > 180) return null;
    return v;
  }
  const fmtLat = v => Math.abs(v).toFixed(5) + (v < 0 ? ' S' : ' N');
  const fmtLon = v => Math.abs(v).toFixed(5) + (v < 0 ? ' W' : ' E');
  // chartplotter style: 21° 11.234' S
  const ddm = (v, pos, neg) => { const a = Math.abs(v); let d = Math.floor(a), m = (a - d) * 60; if (m >= 59.9995) { d++; m = 0; } return `${d}° ${m.toFixed(3).padStart(6, '0')}′ ${v < 0 ? neg : pos}`; };
  const fmtDDM = (lat, lon) => ddm(lat, 'N', 'S') + '  ' + ddm(lon, 'E', 'W');
  function distM(lat1, lon1, lat2, lon2) {
    const p1 = lat1 * RAD, p2 = lat2 * RAD, dp = (lat2 - lat1) * RAD, dl = (lon2 - lon1) * RAD;
    const a = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
    return 6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }
  function bearingTo(lat1, lon1, lat2, lon2) {
    const p1 = lat1 * RAD, p2 = lat2 * RAD, dl = (lon2 - lon1) * RAD;
    const y = Math.sin(dl) * Math.cos(p2), x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
    return norm(Math.atan2(y, x) / RAD);
  }

  // ------------------------------------------------------------ bathymetry
  /** Accepts ERDDAP griddap .json ({table:{columnNames,rows}}) or our compact {lats,lons,z}. */
  function parseBathy(json) {
    if (json && json.lats && json.lons && json.z) return json;
    const t = json.table, names = t.columnNames;
    const iLat = names.indexOf('latitude'), iLon = names.indexOf('longitude'), iZ = names.indexOf('z');
    const rd = v => Math.round(v * 1e6) / 1e6;
    const latS = new Set(), lonS = new Set();
    t.rows.forEach(row => { latS.add(rd(row[iLat])); lonS.add(rd(row[iLon])); });
    const lats = [...latS].sort((a, b) => b - a), lons = [...lonS].sort((a, b) => a - b);
    const li = new Map(lats.map((v, i) => [v, i])), oi = new Map(lons.map((v, i) => [v, i]));
    const z = new Array(lats.length * lons.length).fill(null);
    t.rows.forEach(row => { if (row[iZ] != null) z[li.get(rd(row[iLat])) * lons.length + oi.get(rd(row[iLon]))] = Math.round(row[iZ]); });
    return { lats, lons, z };
  }
  function bathyGeom(b) {
    const rows = b.lats.length, cols = b.lons.length;
    const dLat = (b.lats[0] - b.lats[rows - 1]) / (rows - 1), dLon = (b.lons[cols - 1] - b.lons[0]) / (cols - 1);
    return {
      rows, cols, dLat, dLon,
      north: b.lats[0] + dLat / 2, south: b.lats[rows - 1] - dLat / 2,
      west: b.lons[0] - dLon / 2, east: b.lons[cols - 1] + dLon / 2
    };
  }
  /** Water depth in m (positive). Negative = land. null outside the grid. */
  function depthAt(b, lat, lon) {
    const g = bathyGeom(b);
    const fr = (b.lats[0] - lat) / g.dLat, fc = (lon - b.lons[0]) / g.dLon;
    if (fr < 0 || fc < 0 || fr > g.rows - 1 || fc > g.cols - 1) return null;
    const r0 = Math.floor(fr), c0 = Math.floor(fc), r1 = Math.min(r0 + 1, g.rows - 1), c1 = Math.min(c0 + 1, g.cols - 1);
    const tr = fr - r0, tc = fc - c0, v = (r, c) => b.z[r * g.cols + c];
    const A = v(r0, c0), B = v(r0, c1), C = v(r1, c0), Dd = v(r1, c1);
    if (A == null || B == null || C == null || Dd == null) return null;
    return -((A * (1 - tc) + B * tc) * (1 - tr) + (C * (1 - tc) + Dd * tc) * tr);
  }
  function depthColor(z, inBand, hot) {
    if (z == null) return null;
    if (z >= 0) return '#d9cba0';
    if (inBand) return hot === true ? '#22e05a' : hot === false ? '#b98a5e' : '#ff8c00';
    const d = -z;
    if (d < 30) return '#a8e6e1';
    if (d < 150) return '#7cc6e0';
    if (d < 300) return '#5aaed6';
    if (d < 600) return '#3b8cc4';
    if (d < 1200) return '#2a6ca8';
    if (d < 2000) return '#1e5189';
    return '#15396a';
  }

  /** Depth contour lines from the depth grid (marching squares, joined into lines and smoothed).
   *  Returns [{ level, lines: [[[lat, lon], ...], ...] }]. Depths in m (positive). */
  function contours(b, levels) {
    const g = bathyGeom(b), R_ = g.rows, C_ = g.cols;
    const dep = (r, c) => { const v = b.z[r * C_ + c]; return v == null ? null : -v; };
    const pt = (r, c) => [b.lats[0] - r * g.dLat, b.lons[0] + c * g.dLon];
    const out = [];
    levels.forEach(L0 => {
      // edge key -> interpolated point; segments as pairs of edge keys
      const segs = [], pts = new Map();
      const ept = (r0, c0, r1, c1, a, bb) => {
        const k = r0 + ',' + c0 + ',' + r1 + ',' + c1;
        if (!pts.has(k)) {
          const t = (L0 - a) / (bb - a), p0 = pt(r0, c0), p1 = pt(r1, c1);
          pts.set(k, [p0[0] + (p1[0] - p0[0]) * t, p0[1] + (p1[1] - p0[1]) * t]);
        }
        return k;
      };
      for (let r = 0; r < R_ - 1; r++) for (let c = 0; c < C_ - 1; c++) {
        const a = dep(r, c), bq = dep(r, c + 1), cq = dep(r + 1, c + 1), d = dep(r + 1, c);
        if (a == null || bq == null || cq == null || d == null) continue;
        const idx = (a > L0 ? 8 : 0) | (bq > L0 ? 4 : 0) | (cq > L0 ? 2 : 0) | (d > L0 ? 1 : 0);
        if (idx === 0 || idx === 15) continue;
        const T = () => ept(r, c, r, c + 1, a, bq), Rr = () => ept(r, c + 1, r + 1, c + 1, bq, cq),
          B = () => ept(r + 1, c, r + 1, c + 1, d, cq), Lf = () => ept(r, c, r + 1, c, a, d);
        const ctr = (a + bq + cq + d) / 4 > L0;
        switch (idx) {
          case 1: case 14: segs.push([Lf(), B()]); break;
          case 2: case 13: segs.push([B(), Rr()]); break;
          case 3: case 12: segs.push([Lf(), Rr()]); break;
          case 4: case 11: segs.push([T(), Rr()]); break;
          case 6: case 9: segs.push([T(), B()]); break;
          case 7: case 8: segs.push([Lf(), T()]); break;
          case 5: if (ctr) { segs.push([Lf(), T()]); segs.push([B(), Rr()]); } else { segs.push([Lf(), B()]); segs.push([T(), Rr()]); } break;
          case 10: if (ctr) { segs.push([T(), Rr()]); segs.push([Lf(), B()]); } else { segs.push([Lf(), T()]); segs.push([B(), Rr()]); } break;
        }
      }
      // join segments into lines
      const adj = new Map(), used = new Array(segs.length).fill(false);
      segs.forEach((s, i) => s.forEach(k => { if (!adj.has(k)) adj.set(k, []); adj.get(k).push(i); }));
      const lines = [];
      const walk = (start, i0) => {
        const keys = [start]; let cur = start, si = i0;
        while (si != null) {
          used[si] = true;
          const s = segs[si], nxt = s[0] === cur ? s[1] : s[0];
          keys.push(nxt); cur = nxt;
          si = (adj.get(cur) || []).find(j => !used[j]);
        }
        return keys;
      };
      // open lines first (start at ends), then closed loops
      adj.forEach((list, k) => { if (list.length === 1 && !used[list[0]]) lines.push(walk(k, list[0])); });
      segs.forEach((s, i) => { if (!used[i]) lines.push(walk(s[0], i)); });
      const smooth = (p, closed) => { // Chaikin, 2 passes
        for (let n = 0; n < 2 && p.length > 2; n++) {
          const q = closed ? [] : [p[0]];
          const m = closed ? p.length - 1 : p.length - 1;
          for (let i = 0; i < m; i++) {
            const A = p[i], Bp = p[i + 1];
            q.push([A[0] * 0.75 + Bp[0] * 0.25, A[1] * 0.75 + Bp[1] * 0.25], [A[0] * 0.25 + Bp[0] * 0.75, A[1] * 0.25 + Bp[1] * 0.75]);
          }
          if (closed) q.push(q[0]); else q.push(p[p.length - 1]);
          p = q;
        }
        return p;
      };
      out.push({
        level: L0, lines: lines.filter(k => k.length >= 3).map(k => {
          const p = k.map(x => pts.get(x)), closed = k[0] === k[k.length - 1];
          return smooth(p, closed).map(v => [Math.round(v[0] * 1e5) / 1e5, Math.round(v[1] * 1e5) / 1e5]);
        })
      });
    });
    return out;
  }
  /** Cell is "wahoo wall" if the depth range to its neighbours crosses the band. */
  function bandMask(b, lo, hi) {
    const g = bathyGeom(b), out = new Array(g.rows * g.cols).fill(false);
    for (let r = 0; r < g.rows; r++) for (let c = 0; c < g.cols; c++) {
      const v = b.z[r * g.cols + c];
      if (v == null || v >= 0) continue;
      let mn = -v, mx = -v;
      [[0, 1], [0, -1], [1, 0], [-1, 0]].forEach(([dr, dc]) => {
        const rr = r + dr, cc = c + dc;
        if (rr < 0 || cc < 0 || rr >= g.rows || cc >= g.cols) return;
        const n = b.z[rr * g.cols + cc];
        if (n == null || n >= 0) return;
        const midD = -(v + n) / 2;
        mn = Math.min(mn, midD); mx = Math.max(mx, midD);
      });
      out[r * g.cols + c] = mn <= hi && mx >= lo;
    }
    return out;
  }

  // ------------------------------------------------------------- extras
  function tideRange(d) {
    const v = d.hours.map(h => h.sea).filter(x => x != null);
    return v.length > 6 ? Math.max(...v) - Math.min(...v) : null;
  }
  function strengthLabel(s) {
    if (s == null) return '–';
    return s >= 0.85 ? 'Spring tides: strong water movement' : s >= 0.6 ? 'Medium tides' : 'Neap tides: weak water movement';
  }
  /** 0..3 fish, like an activity scale */
  const activity = score => score >= 75 ? 3 : score >= 60 ? 2 : score >= 45 ? 1 : 0;
  const activityLabel = a => ['Low', 'Average', 'High', 'Very high'][a];

  /** Status of the tide at local time t using the global list of turns. */
  function tideStatus(tides, t) {
    const next = tides.find(x => x.time > t);
    const prev = [...tides].reverse().find(x => x.time <= t);
    if (!next) return null;
    return { rising: next.high, next, prev, mins: Math.round((next.time - t) / 60000) };
  }

  function pressureNote(trend) {
    if (trend == null) return null;
    if (trend <= -1.5) return { t: 'Falling fast', n: 'Weather change coming. Fish often feed hard before it, but watch the sea.' };
    if (trend <= -0.5) return { t: 'Falling', n: 'Usually a good bite as the pressure drops.' };
    if (trend >= 1.5) return { t: 'Rising fast', n: 'After a front the bite is often slow. Fish deeper and slower.' };
    if (trend >= 0.5) return { t: 'Rising', n: 'The bite usually picks up as it settles.' };
    return { t: 'Steady', n: 'Stable conditions. Fish follow the tide and the bite windows.' };
  }

  function uvNote(uv) {
    if (uv == null) return '–';
    const v = Math.round(uv);
    if (v >= 11) return v + ' Extreme: cover up fully, shade and hat, sunscreen every hour';
    if (v >= 8) return v + ' Very high: long sleeves, hat, sunglasses and sunscreen';
    if (v >= 6) return v + ' High: hat and sunscreen, shade in the middle of the day';
    if (v >= 3) return v + ' Moderate: sunscreen';
    return v + ' Low';
  }

  /** Moon age in days and the next new / first quarter / full / last quarter (real ms). */
  function moonInfo(realMs) {
    const SYN = 29.530588;
    const ph = SunCalc.getMoonIllumination(new Date(realMs)).phase;
    const targets = [{ p: 0, n: 'New moon' }, { p: 0.25, n: 'First quarter' }, { p: 0.5, n: 'Full moon' }, { p: 0.75, n: 'Last quarter' }];
    const out = [];
    let prev = ph;
    for (let k = 1; k <= 31 * 24 && out.length < 4; k++) {
      const t = realMs + k * H, cur = SunCalc.getMoonIllumination(new Date(t)).phase;
      targets.forEach(tg => {
        if (out.some(o => o.n === tg.n)) return;
        const crossed = tg.p === 0 ? (cur < prev) : (prev < tg.p && cur >= tg.p);
        if (crossed) {
          // refine to the minute
          let lo = t - H, hi = t;
          const f = x => { const v = SunCalc.getMoonIllumination(new Date(x)).phase; return tg.p === 0 ? (v < 0.5) : (v >= tg.p); };
          for (let i = 0; i < 12; i++) { const mid = (lo + hi) / 2; if (f(mid)) hi = mid; else lo = mid; }
          out.push({ n: tg.n, real: hi });
        }
      });
      prev = cur;
    }
    out.sort((a, b) => a.real - b.real);
    return { age: ph * SYN, phase: ph, next: out };
  }

  // ---------------------------------------------------- ocean grid (current edges)
  const OCEAN_STEP = 0.083; // ~9 km, the resolution of the ocean model
  function oceanGrid(r) {
    const pad = 0.35, pts = [];
    const la0 = r.latMin - pad, la1 = r.latMax + pad, lo0 = r.lonMin - pad, lo1 = r.lonMax + pad;
    const rows = Math.round((la1 - la0) / OCEAN_STEP) + 1, cols = Math.round((lo1 - lo0) / OCEAN_STEP) + 1;
    for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) pts.push({ i, j, lat: +(la1 - i * OCEAN_STEP).toFixed(4), lon: +(lo0 + j * OCEAN_STEP).toFixed(4) });
    return { rows, cols, pts, step: OCEAN_STEP };
  }
  function oceanUrl(r, s, g) {
    const key = (s.omKey || '').trim();
    const host = key ? 'https://customer-marine-api.open-meteo.com' : 'https://marine-api.open-meteo.com';
    const q = new URLSearchParams({
      latitude: g.pts.map(p => p.lat).join(','), longitude: g.pts.map(p => p.lon).join(','),
      hourly: 'ocean_current_velocity,ocean_current_direction,sea_surface_temperature',
      timezone: r.tz, past_days: 1, forecast_days: 6, cell_selection: 'sea'
    });
    if (key) q.set('apikey', key);
    return host + '/v1/marine?' + q;
  }
  /** Turns the multi-location response into a grid of hourly series. */
  function parseOcean(g, json) {
    const arr = Array.isArray(json) ? json : [json];
    const units = (arr[0] && arr[0].hourly_units) || {};
    const kf = knotsFactor(units.ocean_current_velocity);
    const times = ((arr[0] && arr[0].hourly && arr[0].hourly.time) || []).map(parseLocal);
    const cells = g.pts.map((p, k) => {
      const o = arr[k]; if (!o || !o.hourly) return null;
      // the model snaps land points to the nearest sea cell: drop points that moved far (on land / duplicates)
      if (o.latitude != null && distM(p.lat, p.lon, o.latitude, o.longitude) > 7000) return null;
      const h = o.hourly;
      return { lat: p.lat, lon: p.lon, spd: (h.ocean_current_velocity || []).map(v => v == null ? null : v * kf), dir: h.ocean_current_direction || [], sst: h.sea_surface_temperature || [] };
    });
    return { g, times, cells, fetched: Date.now() };
  }
  /** Edge score per cell at one hour: temperature break + converging / shearing current. */
  function oceanAt(oc, t) {
    const { g, times, cells } = oc;
    let k = times.findIndex(x => x >= t - 30 * 60000); if (k < 0) k = times.length - 1;
    const R = Math.PI / 180, at = (i, j) => (i < 0 || j < 0 || i >= g.rows || j >= g.cols) ? null : cells[i * g.cols + j];
    const val = (c, f) => { if (!c) return null; const sp = c.spd[k], d = c.dir[k]; if (f === 'sst') return c.sst[k]; if (sp == null || d == null) return null; return f === 'u' ? sp * Math.sin(d * R) : sp * Math.cos(d * R); };
    const out = [];
    const dy = g.step * 111;
    for (let i = 0; i < g.rows; i++) for (let j = 0; j < g.cols; j++) {
      const c = at(i, j); if (!c || c.spd[k] == null) continue;
      const dx = g.step * 111 * Math.cos(c.lat * R);
      const d = (f, di, dj, dist) => { const a = val(at(i + di, j + dj), f), b = val(at(i - di, j - dj), f); return (a == null || b == null) ? 0 : (a - b) / (2 * dist); };
      // rows go north -> south, so d/dy uses (i-1) - (i+1)
      const dudx = d('u', 0, 1, dx), dvdy = d('v', -1, 0, dy), dvdx = d('v', 0, 1, dx), dudy = d('u', -1, 0, dy);
      const dTdx = d('sst', 0, 1, dx), dTdy = d('sst', -1, 0, dy);
      out.push({ lat: c.lat, lon: c.lon, spd: c.spd[k], dir: c.dir[k], sst: c.sst[k],
        conv: -(dudx + dvdy), shear: Math.abs(dvdx - dudy), tg: Math.hypot(dTdx, dTdy) });
    }
    const p90 = (arr) => { const v = arr.filter(x => x > 0).sort((a, b) => a - b); return v.length ? v[Math.floor(v.length * 0.9)] || v[v.length - 1] : 1; };
    const nT = p90(out.map(o => o.tg)), nC = p90(out.map(o => o.conv)), nS = p90(out.map(o => o.shear));
    const sst = out.map(o => o.sst).filter(v => v != null);
    out.forEach(o => {
      o.score = Math.min(1, 0.45 * Math.min(1.5, o.tg / nT) + 0.35 * Math.min(1.5, Math.max(0, o.conv) / nC) + 0.2 * Math.min(1.5, o.shear / nS)) ;
    });
    return { cells: out, hourT: times[k], sstMin: sst.length ? Math.min(...sst) : null, sstMax: sst.length ? Math.max(...sst) : null, step: g.step };
  }

  // -------------------------------------------------------------- catches
  function csv(catches) {
    const esc = s => '"' + String(s == null ? '' : s).replace(/"/g, '""') + '"';
    const head = 'time,species,weight_kg,lure,lat,lon,score,wind,tide,moon,sea_temp,current,swell,depth,notes';
    return [head].concat(catches.map(c => {
      const k = c.cond || {};
      return [dateTimeLabel(c.t), esc(c.species), c.kg == null ? '' : c.kg, esc(c.lure),
        c.lat == null ? '' : c.lat.toFixed(5), c.lon == null ? '' : c.lon.toFixed(5),
        k.Score || '', esc(k.Wind), esc(k.Tide), esc(k.Moon), esc(k['Sea temp']), esc(k.Current), esc(k.Swell), esc(k.Depth), esc(c.notes)].join(',');
    })).join('\n');
  }

  const API = {
    REGIONS, DEFAULT_SETTINGS, SPECIES, H, D,
    parseLocal, nowLocal, dayStart, toReal, fromReal, hhmm, wday, dayLabel, dateTimeLabel, fmtDur, compass, compass8, norm,
    dayAstro, moonPhaseName, tideRates, findTides, knotsFactor, forecastUrl, marineUrl, buildDays,
    scoreDay, scoreColor, scoreLabel, recommend, parseCoord, fmtLat, fmtLon, fmtDDM, distM, bearingTo,
    parseBathy, bathyGeom, depthAt, depthColor, bandMask, contours, csv,
    oceanGrid, oceanUrl, parseOcean, oceanAt, bearingFrom, angleDiff, tideRange, strengthLabel, activity, activityLabel, tideStatus, pressureNote, uvNote, moonInfo
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  else root.IF = API;
})(typeof window !== 'undefined' ? window : globalThis);
