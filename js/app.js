/* Ora Tautai - web app UI. Plain JS, no build step. */
{
  'use strict';
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // ------------------------------------------------------------ simulation
  // ?sim=1 = pretend boat (fake GPS) for practice on land; its trips, strikes and catches are kept apart and wiped on exit
  const qsim = new URLSearchParams(location.search).get('sim');
  try {
    if (qsim === '1') sessionStorage.setItem('ot_sim', '1');
    if (qsim === '0') {
      sessionStorage.removeItem('ot_sim');
      Object.keys(localStorage).filter(k => k.startsWith('sim_')).forEach(k => localStorage.removeItem(k));
    }
  } catch (e) { /* ignore */ }
  let SIM = false; try { SIM = sessionStorage.getItem('ot_sim') === '1'; } catch (e) { /* ignore */ }
  if (qsim != null) history.replaceState(null, '', location.pathname);
  const SIMKEYS = ['if_trips', 'if_catches', 'if_strikes'];
  const sk = k => SIM && SIMKEYS.includes(k) ? 'sim_' + k : k;

  // --------------------------------------------------------------- storage
  const ls = {
    get(k, d) { try { const v = localStorage.getItem(sk(k)); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(sk(k), JSON.stringify(v)); return true; } catch (e) { return false; } },
    del(k) { try { localStorage.removeItem(k); } catch (e) { /* ignore */ } }
  };
  // IndexedDB for trip tracks (can be large)
  const idb = (() => {
    let dbp = null;
    const open = () => dbp || (dbp = new Promise((res, rej) => {
      const r = indexedDB.open('ora-tautai', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    }));
    const tx = (mode, fn) => open().then(db => new Promise((res, rej) => {
      const t = db.transaction('kv', mode), st = t.objectStore('kv'), q = fn(st);
      t.oncomplete = () => res(q && q.result); t.onerror = () => rej(t.error);
    }));
    return {
      get: k => tx('readonly', s => s.get((SIM ? 'sim_' : '') + k)).catch(() => null),
      set: (k, v) => tx('readwrite', s => s.put(v, (SIM ? 'sim_' : '') + k)).catch(() => null),
      del: k => tx('readwrite', s => s.delete((SIM ? 'sim_' : '') + k)).catch(() => null)
    };
  })();

  // ------------------------------------------------------------------ state
  const S = {
    settings: Object.assign({}, IF.DEFAULT_SETTINGS, ls.get('if_settings', {})),
    marks: ls.get('if_marks', []),
    catches: ls.get('if_catches', []),
    strikes: ls.get('if_strikes', []),
    trips: ls.get('if_trips', []),
    cond: null, condWarn: null, condErr: null, loading: false, fetchedAt: null,
    bathy: null, bathyUrl: null, bathyErr: null, bathyLoading: false,
    sel: null, view: 'cond', logTab: 'catches', allHours: false,
    gps: { on: false, pos: null, err: null, watch: null },
    trip: null, viewTrip: null, zones: new Set(), depth: null, follow: true,
    wl: null, audio: null, installEvt: null
  };
  const R = () => IF.REGIONS.find(r => r.id === S.settings.regionId) || IF.REGIONS[0];
  const off = () => (S.cond ? S.cond.offset : R().offset);
  const now = () => IF.nowLocal(off());
  const myMarks = () => S.marks.filter(m => m.regionId === R().id);
  const myCatches = () => S.catches.filter(c => c.regionId === R().id);
  const myTrips = () => S.trips.filter(t => t.regionId === R().id);
  const saveSettings = () => ls.set('if_settings', S.settings);
  const saveMarks = () => ls.set('if_marks', S.marks);
  // add the region's known FADs once; a deleted one stays deleted
  (function seedFads() {
    const done = new Set(ls.get('if_seeded', []));
    let changed = false;
    IF.REGIONS.forEach(r => (r.fads || []).forEach(f => {
      if (done.has(f.id)) return;
      done.add(f.id);
      if (S.marks.some(m => m.regionId === r.id && IF.distM(m.lat, m.lon, f.lat, f.lon) < 300)) return;
      S.marks.push({ id: f.id, regionId: r.id, type: 'fad', name: f.name, lat: f.lat, lon: f.lon, radius: S.settings.defaultRadius || 500, notes: '' });
      changed = true;
    }));
    ls.set('if_seeded', [...done]);
    if (changed) saveMarks();
  })();
  const saveCatches = () => ls.set('if_catches', S.catches);
  const saveStrikes = () => ls.set('if_strikes', S.strikes);
  const saveTrips = () => ls.set('if_trips', S.trips);
  const newId = p => p + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

  // ------------------------------------------------------------------ toast
  let toastT = null;
  function toast(msg, good) {
    const t = $('toast');
    t.textContent = msg; t.className = 'toast show' + (good ? ' good' : '');
    clearTimeout(toastT); toastT = setTimeout(() => { t.className = 'toast'; }, 4500);
  }

  window.OT_toast = toast;
  window.OT_data = {
    get: k => (k === 'marks' ? S.marks : S.catches),
    set: (k, arr) => { if (k === 'marks') { S.marks = arr; saveMarks(); } else { S.catches = arr.sort((a, b) => b.t - a.t); saveCatches(); } refreshAll(); }
  };
  const pro = () => OTA.isPro();

  // ------------------------------------------------------------- navigation
  function show(v) {
    S.view = v;
    document.querySelectorAll('.view').forEach(el => el.classList.toggle('active', el.id === 'view-' + v));
    document.querySelectorAll('#nav button').forEach(b => b.classList.toggle('on', b.dataset.v === v));
    if (v === 'map') { initMap(); setTimeout(() => map && map.invalidateSize(), 50); renderMap(); }
    if (v === 'log') renderLog();
    if (v === 'set') renderSettings();
    if (v === 'cond') renderCond();
    if (v === 'acct') OTA.renderAccount();
  }
  document.querySelectorAll('#nav button').forEach(b => b.addEventListener('click', () => show(b.dataset.v)));

  // ------------------------------------------------------------- conditions
  async function loadConditions() {
    if (S.loading) return;
    S.loading = true; $('refreshBtn').textContent = '…';
    const key = 'if_cond_' + R().id;
    let f = null, m = null;
    S.condWarn = null; S.condErr = null;
    try {
      const [fr, mr] = await Promise.all([
        fetch(IF.forecastUrl(R(), S.settings, 5, 5)),
        fetch(IF.marineUrl(R(), S.settings, 5, 5)).catch(() => null)
      ]);
      if (!fr.ok) throw new Error('weather ' + fr.status);
      f = await fr.json();
      m = (mr && mr.ok) ? await mr.json() : null;
      if (!m) S.condWarn = 'Marine data (sea temp, current, swell, tide) not available right now.';
      S.fetchedAt = Date.now();
      ls.set(key, { at: S.fetchedAt, f, m });
    } catch (e) {
      const c = ls.get(key, null);
      if (c) {
        f = c.f; m = c.m; S.fetchedAt = c.at;
        S.condWarn = 'No connection. Showing data saved ' + new Date(c.at).toLocaleString();
      } else {
        S.condErr = 'Could not load conditions. Check your internet connection and tap ↻.';
      }
    }
    if (f) {
      try { S.cond = IF.buildDays(R(), f, m); } catch (e) { S.condErr = 'Could not read the conditions data (' + e.message + ').'; }
    }
    S.loading = false; $('refreshBtn').textContent = '↻';
    renderCond();
    if (map) renderMap();
  }

  function selDay() {
    if (!S.cond) return null;
    const days = S.cond.days;
    return days.find(d => d.date === S.sel) || days.find(d => d.rel === 0) || days[0];
  }

  function renderCond() {
    const banner = $('condBanner');
    banner.classList.toggle('hidden', !S.condWarn);
    banner.textContent = S.condWarn || '';
    if (!S.cond) {
      $('dayStrip').innerHTML = '';
      $('dayDetail').innerHTML = S.condErr
        ? `<div class="card center"><p>${esc(S.condErr)}</p><button class="btn" id="retry">Try again</button></div>`
        : '<p class="muted center pad">Loading conditions…</p>';
      const rb = $('retry'); if (rb) rb.onclick = loadConditions;
      return;
    }
    const day = selDay();
    $('dayStrip').innerHTML = S.cond.days.map(d => {
      const tag = d.rel === 0 ? 'Today' : d.rel < 0 ? 'Past' : '+' + d.rel;
      const locked = d.rel !== 0 && !pro();
      return `<button class="day${d.rel < 0 ? ' past' : ''}${d === day ? ' sel' : ''}" data-d="${d.date}" role="tab">
        <small>${tag}</small><b>${IF.wday(d.date)} ${new Date(d.date).getUTCDate()}</b>
        ${locked ? '<span class="dot lock">🔒</span>' : `<span class="dot" style="background:${IF.scoreColor(d.score)}">${d.score}</span>`}</button>`;
    }).join('');
    $('dayStrip').querySelectorAll('.day').forEach(b => b.onclick = () => { S.sel = +b.dataset.d; renderCond(); });
    const selEl = $('dayStrip').querySelector('.sel');
    if (selEl && !S._stripScrolled) { selEl.scrollIntoView({ inline: 'center', block: 'nearest' }); S._stripScrolled = true; }
    if (day.rel !== 0 && !pro()) {
      $('dayDetail').innerHTML = `<div class="card locked center"><div class="lockic">🔒</div><h2>${IF.dayLabel(day.date)} is a Pro feature</h2>
        <p>See the fishing score, best times, tides and where to go for the next 5 days, and look back over the last 5.</p>
        <button class="btn big" id="unlockDays">${OTA.state.user ? 'Upgrade to Pro' : 'Start ' + (OT_CONFIG.trialDays || 14) + '-day free trial'}</button>
        <button class="ghost" id="backToday">Back to today</button></div>`;
      $('unlockDays').onclick = () => OTA.requirePro('The 5-day forecast');
      $('backToday').onclick = () => { S.sel = null; renderCond(); };
      return;
    }
    $('dayDetail').innerHTML = fishCardHtml(day) + dayHtml(day);
    bindFishCard(day);
    const tg = $('toggleHrs'); if (tg) tg.onclick = () => { S.allHours = !S.allHours; renderCond(); };
  }

  // Tide curve + sunrise/sunset + solunar bands + fish activity per hour (SVG)
  function tideChart(d, n, isToday) {
    const W = 640, H = 330, x0 = 44, x1 = 628, yT = 46, yB = 214, fy = 236;
    const X = t => x0 + (t - d.date) / IF.D * (x1 - x0);
    const a = d.astro, sea = d.hours.map(h => h.sea), vals = sea.filter(v => v != null);
    let s = `<svg class="tchart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Tide and fish activity chart">`;
    // night / day
    s += `<rect x="${x0}" y="${yT}" width="${x1 - x0}" height="${fy + 62 - yT}" fill="#d9dee2"/>`;
    if (a.sunrise != null && a.sunset != null) s += `<rect x="${X(a.sunrise)}" y="${yT}" width="${X(a.sunset) - X(a.sunrise)}" height="${fy + 62 - yT}" fill="#cfe9f6"/>`;
    // solunar bands
    a.majors.forEach(t => { s += `<rect x="${X(t - IF.H)}" y="${yT}" width="${X(t + IF.H) - X(t - IF.H)}" height="${fy + 62 - yT}" fill="#ffd54a" opacity=".38"/>`; });
    a.minors.forEach(t => { s += `<rect x="${X(t - IF.H / 2)}" y="${yT}" width="${X(t + IF.H / 2) - X(t - IF.H / 2)}" height="${fy + 62 - yT}" fill="#ffd54a" opacity=".2"/>`; });
    // tide curve
    if (vals.length > 2) {
      let lo = Math.min(...vals), hi = Math.max(...vals); const pad = Math.max(0.08, (hi - lo) * 0.25); lo -= pad; hi += pad;
      const Y = v => yB - (v - lo) / (hi - lo) * (yB - yT - 20);
      // y grid labels
      const step = (hi - lo) > 1.2 ? 0.5 : 0.25;
      for (let g = Math.ceil(lo / step) * step; g <= hi; g += step) {
        s += `<line x1="${x0}" x2="${x1}" y1="${Y(g)}" y2="${Y(g)}" stroke="#ffffff" stroke-width="1"/><text x="${x0 - 6}" y="${Y(g) + 4}" text-anchor="end" class="ax">${g.toFixed(step < 0.5 ? 2 : 1)}</text>`;
      }
      const pts = d.hours.map((h, i) => h.sea == null ? null : [X(h.t), Y(h.sea)]).filter(Boolean);
      // smooth with a Catmull-Rom spline
      let path = `M${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;
      for (let i = 0; i < pts.length - 1; i++) {
        const p0 = pts[i - 1] || pts[i], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] || p2;
        const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6], c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
        path += ` C${c1[0].toFixed(1)} ${c1[1].toFixed(1)} ${c2[0].toFixed(1)} ${c2[1].toFixed(1)} ${p2[0].toFixed(1)} ${p2[1].toFixed(1)}`;
      }
      s += `<path d="${path}" fill="none" stroke="#1aa3e0" stroke-width="3.5"/>`;
      d.tides.forEach(t => {
        const x = X(t.time), y = Y(t.height), col = t.high ? '#1f7fc0' : '#d03a3a';
        s += `<circle cx="${x}" cy="${y}" r="6" fill="${col}" stroke="#fff" stroke-width="2"/>`;
        s += `<text x="${Math.min(x1 - 30, Math.max(x0 + 30, x))}" y="${t.high ? y - 12 : y + 22}" text-anchor="middle" class="tl" fill="${col}">${IF.hhmm(t.time)}</text>`;
      });
    } else {
      s += `<text x="${(x0 + x1) / 2}" y="${(yT + yB) / 2}" text-anchor="middle" class="tl" fill="#5b6b76">No tide data</text>`;
    }
    // sunrise / sunset markers
    [[a.sunrise, '↑'], [a.sunset, '↓']].forEach(([t, arw]) => {
      if (t == null) return;
      const x = X(t);
      s += `<line x1="${x}" x2="${x}" y1="${yT - 4}" y2="${fy + 62}" stroke="#e0a100" stroke-width="1.5" stroke-dasharray="4 3"/>`;
      s += `<circle cx="${x}" cy="${yT - 18}" r="7" fill="#f4b400"/><text x="${x}" y="${yT - 30}" text-anchor="middle" class="st">${arw} ${IF.hhmm(t)}</text>`;
    });
    // fish activity per hour
    const fish = (cx, cy) => `<path transform="translate(${cx - 10} ${cy - 6}) scale(1.12)" d="M0 5 Q6 -1 13 5 Q6 11 0 5 Z M12 5 L18 0 L18 10 Z" fill="#5d8fb1"/>`;
    const hw = (x1 - x0) / 24;
    d.hours.forEach(h => {
      const lv = IF.activity(h.score), cx = X(h.t) + hw / 2;
      if (!lv) { s += `<text x="${cx}" y="${fy + 54}" text-anchor="middle" class="ax">-</text>`; return; }
      for (let k = 0; k < lv; k++) s += fish(cx, fy + 50 - k * 17);
    });
    // now line
    if (isToday) { const x = X(n); s += `<line x1="${x}" x2="${x}" y1="${yT}" y2="${fy + 62}" stroke="#16a34a" stroke-width="2.5"/>`; }
    // x axis
    for (let hh = 0; hh <= 24; hh += 2) s += `<text x="${x0 + hh / 24 * (x1 - x0)}" y="${H - 4}" text-anchor="middle" class="ax">${hh}h</text>`;
    s += `<text x="4" y="${yT - 4}" class="ax">m</text></svg>`;
    return s;
  }

  // Big, simple "best fishing times" panel (solunar major/minor periods)
  function solunarCard(d, n, isToday) {
    const a = d.astro, M = 60000;
    const items = [];
    if (a.underfoot != null) items.push({ t: a.underfoot, major: true, name: 'Moon underfoot', sub: 'moon down, under the earth' });
    if (a.overhead != null) items.push({ t: a.overhead, major: true, name: 'Moon overhead', sub: 'moon up, highest in the sky' });
    if (a.moonrise != null) items.push({ t: a.moonrise, major: false, name: 'Moonrise', sub: 'moon coming up' });
    if (a.moonset != null) items.push({ t: a.moonset, major: false, name: 'Moonset', sub: 'moon going down' });
    const fishSvg = col => `<svg viewBox="0 0 26 14" class="fsh"><g transform="translate(26 0) scale(-1 1)"><path d="M1 7 Q9 -1 19 7 Q9 15 1 7 Z M18 7 L25 1 L25 13 Z" fill="${col}"/><circle cx="6" cy="6" r="1.3" fill="#fff"/></g></svg>`;
    const dial = (st, en, col, done) => {
      const R = 22, C = 28, ang = t => ((t - d.date) / IF.D) * 2 * Math.PI - Math.PI / 2;
      const p = t => [C + R * Math.cos(ang(t)), C + R * Math.sin(ang(t))];
      const [x1, y1] = p(st), [x2, y2] = p(en), large = (en - st) > IF.D / 2 ? 1 : 0;
      return `<svg viewBox="0 0 56 56" class="dial${done ? ' done' : ''}"><circle cx="${C}" cy="${C}" r="${R}" fill="none" stroke="${col}33" stroke-width="7"/>
        <path d="M${x1.toFixed(1)} ${y1.toFixed(1)} A${R} ${R} 0 ${large} 1 ${x2.toFixed(1)} ${y2.toFixed(1)}" fill="none" stroke="${col}" stroke-width="7" stroke-linecap="round"/>
        <circle cx="${C}" cy="${C}" r="13" fill="${col}"/></svg>`;
    };
    const near = (st, en, t) => t != null && t >= st - 30 * M && t <= en + 30 * M;
    const card = it => {
      const half = it.major ? 60 : 30, st = it.t - half * M, en = it.t + half * M;
      const sunrise = near(st, en, a.sunrise), sunset = near(st, en, a.sunset);
      const boost = sunrise || sunset;
      const fish = Math.min(3, (it.major ? 3 : 2) + (boost && !it.major ? 1 : 0));
      const col = boost ? '#16a34a' : it.major ? '#f59e0b' : '#f59e0b';
      const label = boost ? 'EXCELLENT' : it.major ? 'VERY HIGH ACTIVITY' : 'HIGH ACTIVITY';
      let status = '';
      const done = isToday && n > en;
      if (isToday) {
        if (n >= st && n <= en) status = '<span class="sol-now">ON NOW</span>';
        else if (n < st) { const m = Math.round((st - n) / M); status = `<span class="sol-in">in ${m >= 60 ? Math.floor(m / 60) + ' h ' : ''}${m % 60} min</span>`; }
        else status = '<span class="sol-past">finished</span>';
      }
      return `<div class="sol-item${done ? ' done' : ''}">${dial(st, en, col, done)}
        <div class="sol-txt"><div class="sol-lvl" style="color:${col}">${label} <span class="fishes">${[0, 1, 2].map(i => fishSvg(i < fish ? col : '#c9d3da')).join('')}</span></div>
        <div class="sol-time">${IF.hhmm(st)} to ${IF.hhmm(en)} ${status}</div>
        <div class="sol-name"><b>${it.name}</b> <span>(${it.sub})</span></div>
        ${boost ? `<div class="sol-note">This lines up with <b>${sunrise ? 'sunrise' : 'sunset'}</b>, when the fish are already feeding. An excellent time to have lines in the water.</div>` : ''}</div></div>`;
    };
    const maj = items.filter(i => i.major).sort((x, y) => x.t - y.t), min = items.filter(i => !i.major).sort((x, y) => x.t - y.t);
    return `<div class="card sol"><h2 class="sol-h">Best fishing times ${isToday ? 'today' : IF.dayLabel(d.date)}</h2>
      <div class="sol-cols"><div><h3>MAJOR PERIODS <small>2 hours, strongest</small></h3>${maj.map(card).join('') || '<p class="muted">None this day</p>'}</div>
      <div><h3>MINOR PERIODS <small>1 hour</small></h3>${min.map(card).join('') || '<p class="muted">None this day</p>'}</div></div></div>`;
  }

  function dayHtml(d) {
    const n = now(), a = d.astro, rec = IF.recommend(d, myMarks(), R(), S.settings);
    let note = '';
    if (d.rel < 0) note = 'Past day: model hindcast data, useful for trends and for comparing with your catch log.';
    if (d.rel >= 4) note = `Day +${d.rel} forecast is a rough guide only. Check again closer to the day.`;
    const isToday = IF.dayStart(n) === d.date;
    const nowPct = ((n - d.date) / IF.D) * 100;

    const chart = tideChart(d, n, isToday);
    const allTides = (S.cond && S.cond.tides) || [];
    const ts = isToday ? IF.tideStatus(allTides, n) : null;
    const mi = IF.moonInfo(IF.toReal(isToday ? n : d.date + 12 * IF.H, off()));
    const daylight = d.hours.filter(h => h.t >= (a.sunrise || 0) - IF.H && h.t <= (a.sunset || 0));
    const pick = (arr, f) => arr.map(f).filter(v => v != null);
    const sstAll = pick(d.hours, h => h.sst);
    const sstAvg = sstAll.length ? sstAll.reduce((x, y) => x + y, 0) / sstAll.length : null;
    const d3 = S.cond.days.find(x => x.date === d.date - 3 * IF.D);
    const sst3 = d3 ? pick(d3.hours, h => h.sst) : [];
    const sstAvg3 = sst3.length ? sst3.reduce((x, y) => x + y, 0) / sst3.length : null;
    const nowH = isToday ? d.hours.find(h => new Date(h.t).getUTCHours() === new Date(n).getUTCHours()) : d.hours.find(h => h.t === d.bestStart);
    const pn = nowH ? IF.pressureNote(nowH.pTrend) : null;
    const uvMax = Math.max(...pick(d.hours, h => h.uv), -1);
    const rainMax = Math.max(...pick(daylight, h => h.rainP), -1);
    const airs = pick(daylight, h => h.air);
    const actNames = ['Low', 'Average', 'High', 'Very high'];
    const dayAct = IF.activity(d.score);
    const fmtCount = ms => { const days = Math.floor(ms / IF.D), hrs = Math.round((ms % IF.D) / IF.H); return days ? `${days} d ${hrs} h` : `${hrs} h`; };
    const per = (arr, mins) => arr.length ? arr.map(t => IF.hhmm(t - mins * 60000) + '–' + IF.hhmm(t + mins * 60000)).join(', ') : '–';
    const hrs = S.allHours ? d.hours : d.hours.filter(h => { const hr = new Date(h.t).getUTCHours(); return hr >= 4 && hr <= 20; });
    const arrow = deg => deg == null ? '' : `<span class="arr" style="transform:rotate(${deg}deg)">↑</span>`;
    const nowHour = IF.dayStart(n) === d.date ? new Date(n).getUTCHours() : -1;
    const rows = hrs.map(h => {
      const tideI = h.rate > 0.02 ? '↗' : h.rate < -0.02 ? '↘' : '–';
      return `<tr class="${new Date(h.t).getUTCHours() === nowHour ? 'nowrow' : ''}">
        <td>${IF.hhmm(h.t)}</td><td><span class="pill" style="background:${IF.scoreColor(h.score)}">${h.score}</span></td>
        <td>${h.wind == null ? '–' : arrow(IF.norm(h.windDir + 180)) + Math.round(h.wind) + (h.gust != null ? '/' + Math.round(h.gust) : '') + ' ' + IF.compass(h.windDir)}</td>
        <td>${h.swell == null ? '–' : h.swell.toFixed(1) + 'm' + (h.swellP ? ' ' + Math.round(h.swellP) + 's' : '')}</td>
        <td>${h.cur == null ? '–' : arrow(h.curDir) + h.cur.toFixed(1)}</td>
        <td>${h.sst == null ? '–' : h.sst.toFixed(1) + '°'}</td><td>${tideI}</td></tr>`;
    }).join('');

    return `
    <div class="card hero">
      <div class="bigscore" style="background:${IF.scoreColor(d.score)}">${d.score}</div>
      <div><h1>${IF.dayLabel(d.date)}</h1><p>${IF.scoreLabel(d.score)} fishing day</p>
      ${d.bestStart != null ? `<p class="best">Best window ${IF.hhmm(d.bestStart)}–${IF.hhmm(d.bestEnd)}</p>` : ''}</div>
    </div>
    ${note ? `<p class="note">${note}</p>` : ''}
    ${solunarCard(d, n, isToday)}
    <div class="card where"><h2>Where to go</h2><ul>
      ${rec.lines.map(l => `<li class="${l.warn ? 'warn' : ''}">${l.strong ? '<b>' + esc(l.t) + '</b>' : esc(l.t)}</li>`).join('')}
    </ul><a class="linkbtn" href="${R().windy}" target="_blank" rel="noopener">Confirm the wind on Windy →</a></div>
    <div class="card"><h2>Tides &amp; fish activity</h2>
      ${ts ? `<p class="tstat"><b>${ts.rising ? '▲ Rising' : '▼ Falling'}</b> · ${ts.next.high ? 'high' : 'low'} tide in ${Math.floor(ts.mins / 60)} h ${ts.mins % 60} min (${IF.hhmm(ts.next.time)}, ${ts.next.height >= 0 ? '+' : ''}${ts.next.height.toFixed(2)} m)</p>` : ''}
      ${chart}
      <div class="legend"><span><i class="lg day"></i>Daylight</span><span><i class="lg major"></i>Major period</span><span><i class="lg minor"></i>Minor period</span><span>🐟 = fish activity</span></div>
      <div class="kv" style="margin-top:8px">
        <span>Tide turns</span><span>${d.tides.length ? d.tides.map(t => `${t.high ? 'High' : 'Low'} ${IF.hhmm(t.time)}`).join(' · ') : '–'}</span>
        <span>Tide range</span><span>${d.range != null ? d.range.toFixed(2) + ' m' : '–'}</span>
        <span>Tide strength</span><span>${IF.strengthLabel(d.strength)}</span>
        <span>Fish activity</span><span>${actNames[dayAct]} (best ${IF.hhmm(d.bestStart)}–${IF.hhmm(d.bestEnd)})</span></div>
      <p class="muted small">Fish activity combines the bite windows, moving water, the moon periods and the weather. More fish on the chart means a better hour.</p></div>
    <div class="card"><h2>Moon &amp; solunar periods</h2><div class="kv">
      <span>Moon</span><span>${a.phaseName}, ${Math.round(a.illum * 100)}% lit, ${mi.age.toFixed(1)} days old</span>
      <span>Moonrise / set</span><span>${IF.hhmm(a.moonrise)} / ${IF.hhmm(a.moonset)}</span>
      <span>Moon overhead</span><span>${IF.hhmm(a.overhead)}${a.underfoot != null ? ' · underfoot ' + IF.hhmm(a.underfoot) : ''}</span>
      <span>Major periods (2 h)</span><span>${per(a.majors, 60)}</span>
      <span>Minor periods (1 h)</span><span>${per(a.minors, 30)}</span>
      ${mi.next.map(x => `<span>${x.n}</span><span>${IF.dateTimeLabel(IF.fromReal(x.real, off()))} <span class="muted">(in ${fmtCount(x.real - IF.toReal(n, off()))})</span></span>`).join('')}
      </div><p class="muted small">Major periods (moon overhead or underfoot) are usually the strongest bites. Around new and full moon, spring tides push the most water.</p></div>
    <div class="card"><h2>Weather &amp; water</h2><div class="kv">
      <span>Sunrise / sunset</span><span>${IF.hhmm(a.sunrise)} / ${IF.hhmm(a.sunset)}</span>
      <span>Air pressure</span><span>${nowH && nowH.press != null ? Math.round(nowH.press) + ' hPa' + (pn ? ' · ' + pn.t : '') : '–'}</span>
      ${pn ? `<span></span><span class="muted" style="font-weight:400">${pn.n}</span>` : ''}
      <span>Sea temperature</span><span>${sstAvg != null ? sstAvg.toFixed(1) + ' °C' : '–'}${sstAvg != null && sstAvg3 != null ? ` (${sstAvg - sstAvg3 >= 0 ? '+' : ''}${(sstAvg - sstAvg3).toFixed(1)} °C vs 3 days before)` : ''}</span>
      <span>Air temperature</span><span>${airs.length ? Math.round(Math.min(...airs)) + '–' + Math.round(Math.max(...airs)) + ' °C' : '–'}</span>
      <span>Rain chance</span><span>${rainMax >= 0 ? Math.round(rainMax) + '% (daylight max)' : '–'}</span>
      <span>UV index (max)</span><span>${uvMax >= 0 ? IF.uvNote(uvMax) : '–'}</span>
      </div></div>
    <div class="card"><div class="rowbtn"><h2>Hour by hour</h2><button class="ghost" id="toggleHrs">${S.allHours ? '04–20 only' : 'All 24 h'}</button></div>
      <table class="hrs"><thead><tr><th>Time</th><th>Score</th><th>Wind kn</th><th>Swell</th><th>Current kn</th><th>SST</th><th>Tide</th></tr></thead>
      <tbody>${rows}</tbody></table>
      <p class="muted small">Wind arrow shows where the wind blows to, and the gust follows the slash. The current arrow shows which way the water flows.</p></div>
    <p class="foot">Updated ${S.fetchedAt ? new Date(S.fetchedAt).toLocaleString() : '–'} · Weather & marine data: Open-Meteo.com (CC BY 4.0)</p>`;
  }

  // ---------------------------------------------------------------- depth map
  function erddapUrl(lat0, lat1) {
    const r = R(), q = v => '(' + v.toFixed(4) + ')';
    return 'https://coastwatch.pfeg.noaa.gov/erddap/griddap/srtm15plus.json?z%5B' + q(lat0) + ':1:' + q(lat1) + '%5D%5B' + q(r.lonMin) + ':1:' + q(r.lonMax) + '%5D';
  }
  async function loadBathy(force) {
    const key = 'if_bathy_' + R().id;
    if (!force) {
      const c = ls.get(key, null);
      if (c) { S.bathy = c; renderBathy(); return; }
    }
    S.bathyLoading = true; S.bathyErr = null; renderHud(); if (S.view === 'set') renderSettings();
    const r = R();
    const urls = ['data/bathy_' + r.id + '.json', erddapUrl(r.latMin, r.latMax), erddapUrl(r.latMax, r.latMin)];
    for (const u of urls) {
      try {
        const res = await fetch(u, { cache: 'no-store' });
        if (!res.ok) continue;
        const b = IF.parseBathy(await res.json());
        if (b.lats.length > 2 && b.lons.length > 2) {
          S.bathy = b; ls.set(key, b); S.bathyLoading = false; renderBathy();
          if (S.view === 'set') renderSettings();
          return;
        }
      } catch (e) { /* try next */ }
    }
    S.bathyLoading = false;
    S.bathyErr = 'Depth map could not be downloaded. You need internet the first time.';
    renderHud(); if (S.view === 'set') renderSettings();
  }
  /** The plan for the day selected (same day as the Conditions tab). */
  function plan() {
    const d = selDay(); if (!d) return null;
    const pl = { d, rec: IF.recommend(d, myMarks(), R(), S.settings), fish: null, focus: null };
    if (OTA.isPro()) {
      pl.fish = fishFinder(d);
      const top = pl.fish && pl.fish.spots[0];
      if (top) pl.focus = IF.bearingFrom(R().clat, R().clon, top.lat, top.lon);
    }
    return pl;
  }
  const SECTOR = 55; // degrees either side of the leeward bearing
  function renderBathy() {
    const b = S.bathy; if (!b) return;
    const pl = OTA.isPro() && trollOn() ? plan() : null, lee = pl ? (pl.focus != null ? pl.focus : pl.rec.lee) : null, light = !pl || (pl.focus == null && pl.rec.light);
    const r = R();
    const g = IF.bathyGeom(b), px = 1; // 1 px per cell; the map smooths it when zoomed
    const cv = document.createElement('canvas'); cv.width = g.cols * px; cv.height = g.rows * px;
    const cx = cv.getContext('2d'), band = IF.bandMask(b, S.settings.wahooMin, S.settings.wahooMax);
    for (let r = 0; r < g.rows; r++) for (let c = 0; c < g.cols; c++) {
      const i = r * g.cols + c;
      let hot;
      if (band[i] && lee != null) hot = light ? true : IF.angleDiff(IF.bearingFrom(R().clat, R().clon, b.lats[r], b.lons[c]), lee) <= SECTOR;
      if (S.settings.onlineMap && b.z[i] != null && b.z[i] >= 0) continue; // show the real island from the street map
      const col = S.chart && b.z[i] != null && b.z[i] >= 0 ? '#a8e6e1' : IF.depthColor(b.z[i], band[i], hot); // the offline chart draws the real coast
      if (!col) continue;
      const dep = b.z[i] == null ? 0 : -b.z[i];
      cx.globalAlpha = (band[i] || dep <= 600) ? 1 : Math.max(0, 1 - (dep - 600) / 1400); // fades away by ~2000 m
      if (cx.globalAlpha <= 0.02) continue;
      cx.fillStyle = col; cx.fillRect(c * px, r * px, px, px);
    }
    S.bathyUrl = cv.toDataURL('image/png');
    if (map) drawBathyLayer();
    if (S.gps.pos) S.depth = IF.depthAt(b, S.gps.pos.lat, S.gps.pos.lon);
    renderHud();
  }

  // --------------------------------------------------------------------- map
  let planLayer = null, planDayShown = null, oceanLayer = null;
  let contourLayer = null, ctrLabels = null, contourCache = null;
  let navLayer = null;
  let map = null, tiles = null, bathyLayer = null, markLayer = null, catchLayer = null, tripLine = null, viewLine = null, boat = null;
  const MCOL = { fad: '#d62828', mark: '#7b2cbf', hotspot: '#1b8e3e' };
  function initMap() {
    if (map) return;
    const r = R();
    map = L.map('map', { zoomControl: false, attributionControl: false, minZoom: 8, maxZoom: 17 }).setView([r.clat, r.clon], r.zoom);
    oceanLayer = L.layerGroup().addTo(map);
    planLayer = L.layerGroup().addTo(map);
    tiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 17 });
    if (S.settings.onlineMap) tiles.addTo(map);
    tiles.on('tileerror', () => { tileFails++; if (tileFails === 3) drawChart(); });
    markLayer = L.layerGroup().addTo(map);
    catchLayer = L.layerGroup().addTo(map);
    tripLine = L.polyline([], { color: '#ffd400', weight: 4 }).addTo(map);
    viewLine = L.polyline([], { color: '#9b1fe8', weight: 4 }).addTo(map);
    map.on('dragstart', () => { S.follow = false; });
    navLayer = L.layerGroup().addTo(map);
    // press and hold anywhere = point card (position, depth, distance, Go to, Measure)
    map.on('contextmenu', e => { if (e.originalEvent && e.originalEvent.preventDefault) e.originalEvent.preventDefault(); pointCard(e.latlng.lat, e.latlng.lng); });
    map.on('click', e => { if (S.measure) { S.measure.push([e.latlng.lat, e.latlng.lng]); drawNav(); } });
    drawBathyLayer();
    drawChart();
  }
  function drawBathyLayer() {
    if (!map) return;
    if (bathyLayer) { map.removeLayer(bathyLayer); bathyLayer = null; }
    if (!S.bathy || !S.bathyUrl) return;
    const g = IF.bathyGeom(S.bathy);
    bathyLayer = L.imageOverlay(S.bathyUrl, [[g.south, g.west], [g.north, g.east]], { opacity: S.settings.onlineMap ? 0.55 : 1 }).addTo(map);
    bathyLayer.bringToBack(); if (tiles && map.hasLayer(tiles)) tiles.bringToBack();
    drawContours();
  }
  // ------------------------------------------------ offline chart (OpenStreetMap)
  // Coastline, reef, roads and harbours drawn on the phone, so the map still works out of mobile range.
  let chartLayer = null, chartLbl = null, chartRnd = null, tileFails = 0;
  async function loadChart() {
    const key = 'chart_' + R().id, c = await idb.get(key);
    if (c && c.land) S.chart = c;
    try {
      const res = await fetch('data/chart_' + R().id + '.json', { cache: 'no-cache' });
      if (res.ok) {
        const j = await res.json();
        if (j && j.land && j.land.length) { S.chart = j; if (!c || c.built !== j.built) await idb.set(key, j); }
      }
    } catch (e) { /* offline: keep the saved copy */ }
    if (S.bathy) renderBathy();
    drawChart();
    if (S.view === 'set') renderSettings();
  }
  const chartMode = () => !!(S.chart && (!S.settings.onlineMap || !navigator.onLine || tileFails >= 3));
  function drawChart() {
    if (!map) return;
    if (!map.getPane('chart')) {
      const a = map.createPane('chart'); a.style.zIndex = 450; a.style.pointerEvents = 'none';
      const b = map.createPane('chartLbl'); b.style.zIndex = 460; b.style.pointerEvents = 'none';
      chartRnd = L.canvas({ pane: 'chart', padding: 0.3 });
      chartLayer = L.layerGroup().addTo(map); chartLbl = L.layerGroup().addTo(map);
      map.on('zoomend', drawChartLabels);
    }
    chartLayer.clearLayers(); chartLbl.clearLayers();
    if (!chartMode()) return;
    const c = S.chart, o = { pane: 'chart', renderer: chartRnd, interactive: false };
    const add = (fn, pts, st) => fn(pts, Object.assign({}, o, st)).addTo(chartLayer);
    (c.reef || []).forEach(r => add(L.polyline, r, { color: '#ffffff', weight: 2.2, opacity: 0.85, dashArray: '2 5' }));
    (c.land || []).forEach(r => add(r.closed ? L.polygon : L.polyline, r.c, { color: '#7a6640', weight: 1.4, fillColor: '#efe4c4', fillOpacity: 1 }));
    (c.runway || []).forEach(r => add(L.polyline, r, { color: '#9ca3af', weight: 5 }));
    (c.roads || []).slice().sort((a, b) => b.k - a.k).forEach(r => add(L.polyline, r.c,
      r.k === 1 ? { color: '#d97706', weight: 2.4 } : r.k === 2 ? { color: '#a8a29e', weight: 1.4 } : { color: '#c8bfae', weight: 0.9 }));
    drawChartLabels();
  }
  function drawChartLabels() {
    if (!chartLbl) return;
    chartLbl.clearLayers();
    if (!chartMode()) return;
    const z = map.getZoom(), show = { harbour: 12, town: 11, village: 12, suburb: 14 }, prio = { town: 0, harbour: 1, village: 2, suburb: 3 }, placed = [];
    (S.chart.labels || []).filter(l => show[l.k] != null && z >= show[l.k]).sort((a, b) => prio[a.k] - prio[b.k]).filter(l => {
      const pt = map.latLngToContainerPoint([l.lat, l.lon]); // skip labels that would sit on top of another
      if (placed.some(q => Math.abs(q.x - pt.x) < 90 && Math.abs(q.y - pt.y) < 18)) return false;
      placed.push(pt); return true;
    }).forEach(l => L.marker([l.lat, l.lon], {
      pane: 'chartLbl', interactive: false,
      icon: L.divIcon({ className: '', iconSize: [140, 16], iconAnchor: [70, 8], html: `<div class="chlbl ${l.k}">${l.k === 'harbour' ? '⚓ ' : ''}${esc(l.n)}</div>` })
    }).addTo(chartLbl));
  }
  window.addEventListener('online', () => { tileFails = 0; drawChart(); });
  window.addEventListener('offline', drawChart);

  // ------------------------------------------------ ready for offline (Settings card)
  function offlineRows() {
    const ok = (b, t) => `<span class="offok ${b ? 'y' : 'n'}">${b ? '✓' : '✗'}</span><span>${t}</span>`;
    const condAge = S.fetchedAt ? Date.now() - S.fetchedAt : null;
    const rows = [
      ok(!!(navigator.serviceWorker && navigator.serviceWorker.controller), '<b>App</b> saved on this phone'),
      ok(!!S.chart, `<b>Offline chart</b>: coast, reef, harbours, roads${S.chart ? ' (' + esc(S.chart.built) + ')' : ''}`),
      ok(!!S.bathy, '<b>Depth map</b> and depth lines'),
      ok(condAge != null && condAge < 12 * IF.H, `<b>Forecast, tides and moon</b>${S.fetchedAt ? ': updated ' + new Date(S.fetchedAt).toLocaleString() : ''}`)
    ];
    if (pro()) rows.push(ok(!!(S.ocean && Date.now() - S.ocean.fetched < 12 * IF.H), `<b>Currents and water temperature</b>${S.ocean ? ': updated ' + new Date(S.ocean.fetched).toLocaleString() : ''}`));
    if (pro()) rows.push(ok(chlFresh(S.chl), `<b>Satellite chlorophyll</b>${S.chl ? ': ' + esc(S.chl.date) : ': not available right now'}`));
    rows.push(`<span class="offok i">i</span><span><b>Street map</b>: <span id="offTiles">checking…</span></span>`);
    return rows.map(r => `<div class="offrow">${r}</div>`).join('');
  }
  async function countTiles() {
    const el = $('offTiles'); if (!el) return;
    try { const c = await caches.open('if-tiles'); const n = (await c.keys()).length; el.textContent = n + ' map pieces you have viewed are saved. The offline chart covers the rest.'; }
    catch (e) { el.textContent = 'the offline chart is used when the street map can\'t load.'; }
  }
  async function getReadyOffline() {
    const b = $('sOffline'); if (b) { b.disabled = true; b.textContent = 'Saving…'; }
    await Promise.all([loadConditions(), loadBathy(true), loadChart(), pro() ? loadOcean(true) : null, pro() ? loadChl(true) : null].map(p => Promise.resolve(p).catch(() => null)));
    if (S.view === 'set') renderSettings();
    toast(navigator.onLine ? 'Saved for offline. The app will work out of mobile range.' : 'No internet right now. Using what is already saved.', navigator.onLine);
  }

  // ------------------------------------------------- depth contour lines
  const depthOn = () => (S.settings.layers || {}).depth !== false;
  const trollOn = () => (S.settings.layers || {}).troll !== false;
  const CONTOURS = [50, 100, 200, 300, 400, 500, 750, 1000, 1500, 2000, 3000];
  function drawContours() {
    if (!map) return;
    if (!contourLayer) {
      contourLayer = L.layerGroup().addTo(map);
      ctrLabels = L.layerGroup().addTo(map);
      map.on('zoomend', placeContourLabels);
    }
    contourLayer.clearLayers(); ctrLabels.clearLayers();
    if (!S.bathy || !depthOn()) return;
    const s = S.settings, levels = [...new Set(CONTOURS.concat([s.wahooMin, s.wahooMax]))].sort((a, b) => a - b);
    const key = levels.join(',') + '|' + S.bathy.lats.length + 'x' + S.bathy.lons.length + '|' + S.bathy.z[0];
    if (!contourCache || contourCache.key !== key) contourCache = { key, data: IF.contours(S.bathy, levels) };
    contourCache.data.forEach(({ level, lines }) => {
      const wahoo = level === s.wahooMin || level === s.wahooMax, major = level % 500 === 0 || level === 100;
      const style = wahoo ? { color: '#ff7a00', weight: 2.6, opacity: 0.95 }
        : { color: '#ffffff', weight: major ? 1.6 : 1, opacity: major ? 0.85 : 0.6, dashArray: level < 100 ? '4 4' : null };
      lines.forEach(ln => {
        L.polyline(ln, Object.assign({ interactive: false, smoothFactor: 1 }, style)).addTo(contourLayer);
      });
    });    placeContourLabels();
  }
  /** Depth numbers on the lines, spaced out on screen so they never pile up. Wahoo lines get first pick. */
  function placeContourLabels() {
    if (!ctrLabels) return;
    ctrLabels.clearLayers();
    if (!contourCache || !depthOn() || !S.bathy || map.getZoom() < 11) return;
    const s = S.settings, placed = [], GAP_X = 52, GAP_Y = 20, EVERY = 260; // px
    const order = contourCache.data.slice().sort((A, B) => {
      const w = l => (l === s.wahooMin || l === s.wahooMax) ? 0 : (l % 500 === 0 || l === 100) ? 1 : 2;
      return w(A.level) - w(B.level) || A.level - B.level;
    });
    order.forEach(({ level, lines }) => {
      const wahoo = level === s.wahooMin || level === s.wahooMax;
      lines.forEach(ln => {
        let run = EVERY / 2, prev = null;
        for (let i = 0; i < ln.length; i++) {
          const q = map.latLngToContainerPoint(ln[i]);
          if (prev) run += Math.hypot(q.x - prev.x, q.y - prev.y);
          prev = q;
          if (run < EVERY) continue;
          if (placed.some(o => Math.abs(o.x - q.x) < GAP_X && Math.abs(o.y - q.y) < GAP_Y)) continue;
          placed.push(q); run = 0;
          L.marker(ln[i], { interactive: false, keyboard: false, icon: L.divIcon({ className: 'ctrlbl' + (wahoo ? ' w' : ''), iconSize: [44, 16], iconAnchor: [22, 8], html: level + ' m' }) }).addTo(ctrLabels);
        }
      });
    });
  }
  // red FAD float (buoy) icon
  // small red flag for FADs
  const BUOY = '<svg viewBox="0 0 20 24" width="20" height="24"><ellipse cx="5" cy="22.5" rx="4" ry="1.2" fill="#0004"/><line x1="5" y1="2" x2="5" y2="22.5" stroke="#111" stroke-width="2" stroke-linecap="round"/><path d="M6 2.5 L18 6.5 L6 10.5 Z" fill="#dc2626" stroke="#fff" stroke-width="1.2" stroke-linejoin="round"/></svg>';
  function renderMap() {
    if (!map) return;
    markLayer.clearLayers();
    const pl = plan();
    const rank = new Map(); if (pl && pro()) pl.rec.ranked.forEach((p, i) => rank.set(p.m.id, i + 1));
    const LY = S.settings.layers || {}, names = !!LY.names;
    myMarks().forEach(m => {
      const col = MCOL[m.type] || '#333', inZ = S.zones.has(m.id), fad = m.type === 'fad';
      // zone circle only with names on, or while the boat is inside it
      if (names || inZ) L.circle([m.lat, m.lon], { radius: m.radius, color: fad ? '#dc2626' : col, weight: 2, fillColor: fad ? '#dc2626' : col, fillOpacity: inZ ? 0.35 : 0.1, interactive: false }).addTo(markLayer);
      const badge = names && rank.has(m.id) ? `<b class="rank r${rank.get(m.id)}">${rank.get(m.id)}</b>` : '';
      const icon = fad ? `<div class="buoy">${BUOY}${badge}</div>` : `<div class="mkdot">${badge || `<i style="background:${col}"></i>`}</div>`;
      L.marker([m.lat, m.lon], { icon: L.divIcon({ className: '', iconSize: fad ? [20, 24] : [30, 34], iconAnchor: fad ? [5, 23] : [15, 28], html: icon }) })
        .on('click', () => markDialog(m)).addTo(markLayer);
      if (names) L.marker([m.lat, m.lon], { interactive: false, icon: L.divIcon({ className: '', iconSize: [140, 18], iconAnchor: [70, -8], html: `<div class="mkname">${esc(m.name)}</div>` }) }).addTo(markLayer);
    });
    catchLayer.clearLayers();
    // catches: this trip and the trip being viewed; the rest only with "Past catches" on
    myCatches().filter(c => c.lat != null && (LY.catches || (S.trip && c.tripId === S.trip.id) || (S.viewTrip && c.tripId === S.viewTrip.id))).forEach(c => {
      L.marker([c.lat, c.lon], { icon: L.divIcon({ className: '', iconSize: [24, 24], html: '<div class="fishmk">🐟</div>' }) })
        .on('click', () => toast(`${c.species}${c.kg ? ' ' + c.kg + ' kg' : ''} · ${IF.dateTimeLabel(c.t)}`)).addTo(catchLayer);
    });
    // strikes: this trip, the trip being viewed, and the last 30 days
    const since = now() - 30 * 24 * IF.H;
    const pastOn = !!(S.settings.layers || {}).strikes;
    S.strikes.filter(k => k.regionId === R().id && ((pastOn && k.t >= since) || (S.trip && k.tripId === S.trip.id) || (S.viewTrip && k.tripId === S.viewTrip.id))).forEach(k => {
      const cur = S.trip && k.tripId === S.trip.id;
      L.marker([k.lat, k.lon], { icon: L.divIcon({ className: '', iconSize: [30, 30], iconAnchor: [15, 15], html: `<div class="strikemk${cur ? ' cur' : ''}">⚡</div>` }) })
        .on('click', () => strikeDialog(k)).addTo(catchLayer);
    });
    tripLine.setLatLngs(S.trip ? S.trip.pts.map(p => [p[0], p[1]]) : []);
    viewLine.setLatLngs(S.viewTrip && S.viewTrip.pts ? S.viewTrip.pts.map(p => [p[0], p[1]]) : []);
    updateBoat();
    renderHud();
    $('btnStrike').classList.toggle('hidden', !S.trip);
    $('btnStrike').textContent = pro() ? '⚡ STRIKE' : '⚡ STRIKE 🔒';
    const tb = $('btnTrip');
    tb.textContent = S.trip ? '■ Stop trip' : '▶ Start trip';
    tb.classList.toggle('rec', !!S.trip);
    drawPlan(pl);
    drawOcean();
    drawMob();
    drawBait();
    drawChl();
    document.querySelector('#nav [data-v=map]').classList.toggle('rec', !!S.trip);
  }
  function updateBoat() {
    if (!map) return;
    const p = S.gps.pos;
    if (!p) { if (boat) { map.removeLayer(boat); boat = null; } return; }
    const html = `<div class="boat" style="transform:rotate(${p.hdg || 0}deg)"><div></div></div>`;
    const icon = L.divIcon({ className: '', iconSize: [40, 40], iconAnchor: [20, 20], html });
    if (!boat) boat = L.marker([p.lat, p.lon], { icon, zIndexOffset: 1000, interactive: false }).addTo(map);
    else { boat.setLatLng([p.lat, p.lon]); boat.setIcon(icon); }
    if (S.follow && S.view === 'map') map.panTo([p.lat, p.lon], { animate: false });
  }
  // ------------------------------------------------- current edges layer
  const layersOn = () => { const L_ = S.settings.layers || {}; return L_.edges || L_.arrows || L_.sst; };
  async function loadOcean(force) {
    const key = 'if_ocean_' + R().id;
    if (!force && S.ocean && Date.now() - S.ocean.fetched < 3 * IF.H) return;
    if (!force && !S.ocean) {
      const c = ls.get(key, null);
      if (c && Date.now() - c.fetched < 3 * IF.H) { S.ocean = IF.parseOcean(c.g, c.raw); S.ocean.fetched = c.fetched; drawOcean(); return; }
    }
    if (S.oceanLoading) return;
    S.oceanLoading = true; S.oceanErr = null; drawOcean();
    const g = IF.oceanGrid(R());
    try {
      const res = await fetch(IF.oceanUrl(R(), S.settings, g));
      if (!res.ok) throw new Error('status ' + res.status);
      const raw = await res.json();
      S.ocean = IF.parseOcean(g, raw);
      if (!ls.set(key, { g, raw, fetched: S.ocean.fetched })) ls.del(key);
    } catch (e) {
      const c = ls.get(key, null);
      if (c) { S.ocean = IF.parseOcean(c.g, c.raw); S.ocean.fetched = c.fetched; S.oceanErr = 'No connection: showing data from ' + new Date(c.fetched).toLocaleString(); }
      else S.oceanErr = 'Could not load current data. You need internet the first time.';
    }
    S.oceanLoading = false; drawOcean();
    spotsCache = null;
    if (OTA.isPro()) { renderBathy(); if (S.view === 'map' && map) drawPlan(plan()); if (S.view === 'cond') renderCond(); }
  }
  function oceanHour() {
    const d = selDay(); if (!d) return now();
    const pl = plan();
    if (d.rel === 0) return IF.dayStart(now()) === d.date ? Math.floor(now() / IF.H) * IF.H : d.date + 12 * IF.H;
    return pl && pl.rec.hour ? pl.rec.hour.t : d.date + 12 * IF.H;
  }
  function drawOcean() {
    if (!map) return;
    oceanLayer.clearLayers();
    const lg = $('oceanLegend'), Ls = S.settings.layers || {};
    // Troll on = also show the offshore troll lines (current edges, temperature breaks)
    const TL = trollOn() && OTA.isPro();
    $('btnLayers').classList.toggle('on', !!layersOn());
    $('btnKey').classList.toggle('hidden', !layersOn() && !TL);
    if (!layersOn() && !TL) { lg.classList.add('hidden'); return; }
    lg.classList.remove('hidden');
    if (!S.ocean) { lg.className = 'oclegend'; lg.innerHTML = `${S.oceanLoading ? 'Loading currents…' : esc(S.oceanErr || 'Loading currents…')}`; if (!S.oceanLoading) loadOcean(); return; }
    const o = IF.oceanAt(S.ocean, oceanHour()), half = o.step / 2;
    const sstCol = v => {
      if (v == null || o.sstMin == null) return null;
      const f = o.sstMax - o.sstMin < 0.05 ? 0.5 : (v - o.sstMin) / (o.sstMax - o.sstMin);
      const stops = [[0, [37, 99, 235]], [0.5, [34, 197, 194]], [1, [239, 68, 68]]];
      const a = f < 0.5 ? stops[0] : stops[1], b = f < 0.5 ? stops[1] : stops[2], tt = f < 0.5 ? f / 0.5 : (f - 0.5) / 0.5;
      return `rgb(${a[1].map((x, i) => Math.round(x + (b[1][i] - x) * tt)).join(',')})`;
    };
    // smooth shaded overlays: one pixel per grid cell, the map blends them when it scales up
    const g = S.ocean.g, byKey = new Map(o.cells.map(c => [c.lat.toFixed(4) + ',' + c.lon.toFixed(4), c]));
    // ocean values on grid indices, for smooth interpolation
    const SCg = [], STg = [];
    g.pts.forEach(p => { const c = byKey.get(p.lat.toFixed(4) + ',' + p.lon.toFixed(4)); SCg.push(c ? c.score : null); STg.push(c && c.sst != null ? c.sst : null); });
    const top = g.pts[0].lat + half, left = g.pts[0].lon - half, spanLa = g.rows * g.step, spanLo = g.cols * g.step;
    const interp = (arr, lat, lon) => {
      const fi = (g.pts[0].lat - lat) / g.step, fj = (lon - g.pts[0].lon) / g.step;
      const i0 = Math.floor(fi), j0 = Math.floor(fj), ti = fi - i0, tj = fj - j0;
      let sum = 0, wsum = 0;
      [[0, 0, (1 - ti) * (1 - tj)], [0, 1, (1 - ti) * tj], [1, 0, ti * (1 - tj)], [1, 1, ti * tj]].forEach(([a, b, w]) => {
        const ii = i0 + a, jj = j0 + b; if (ii < 0 || jj < 0 || ii >= g.rows || jj >= g.cols) return;
        const v = arr[ii * g.cols + jj]; if (v == null || w <= 0) return; sum += v * w; wsum += w;
      });
      return wsum > 0.15 ? sum / wsum : null;
    };
    // open ocean only: from the reef edge outwards (deeper than REEF m); land and lagoon stay clear
    const REEF = 30;
    const offshore = (lat, lon) => { if (!S.bathy) return true; const d = IF.depthAt(S.bathy, lat, lon); return d == null || d >= REEF; };
    const overlay = (fn) => {
      const K = 10, W = g.cols * K, H = g.rows * K;
      const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
      const cx = cv.getContext('2d'), img = cx.createImageData(W, H);
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const lat = top - (y + 0.5) / H * spanLa, lon = left + (x + 0.5) / W * spanLo;
        if (!offshore(lat, lon)) continue;
        const rgba = fn({ score: interp(SCg, lat, lon), sst: interp(STg, lat, lon) }); if (!rgba) continue;
        const edge = Math.min(x, y, W - 1 - x, H - 1 - y) / (K * 2.5); // fade over the outer ~2.5 grid cells
        if (edge < 1) rgba[3] = Math.round(rgba[3] * Math.max(0, edge));
        img.data.set(rgba, (y * W + x) * 4);
      }
      cx.putImageData(img, 0, 0);
      L.imageOverlay(cv.toDataURL(), [[top - spanLa, left], [top, left + spanLo]], { opacity: 1, interactive: false, className: 'smooth' }).addTo(oceanLayer);
    };
    // Lines along the CENTRE of a band of high values (ridge cells joined into smooth lines), clipped to open ocean
    const ridgeLines = (val, thr) => {
      const sc = (i, j) => { if (i < 0 || j < 0 || i >= g.rows || j >= g.cols) return -1; const p = g.pts[i * g.cols + j]; const c = byKey.get(p.lat.toFixed(4) + ',' + p.lon.toFixed(4)); const v = c ? val(c) : null; return v == null ? -1 : v; };
      const ridge = new Set();
      for (let i = 0; i < g.rows; i++) for (let j = 0; j < g.cols; j++) {
        const v = sc(i, j); if (v < thr) continue;
        if ((v >= sc(i, j - 1) && v >= sc(i, j + 1)) || (v >= sc(i - 1, j) && v >= sc(i + 1, j))) ridge.add(i * g.cols + j);
      }
      const nb = k => { const i = Math.floor(k / g.cols), j = k % g.cols, out = [];
        for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) { if (!di && !dj) continue; const ii = i + di, jj = j + dj; if (ii >= 0 && jj >= 0 && ii < g.rows && jj < g.cols && ridge.has(ii * g.cols + jj)) out.push(ii * g.cols + jj); }
        return out; };
      const seen = new Set(), chains = [];
      const walk = start => { const ch = [start]; seen.add(start); let cur = start;
        for (;;) { const nx = nb(cur).filter(k => !seen.has(k)); if (!nx.length) break;
          // prefer the neighbour that keeps the line straight
          const prev = ch.length > 1 ? ch[ch.length - 2] : null;
          nx.sort((a, b) => (prev == null ? 0 : (Math.abs(2 * cur - prev - a) - Math.abs(2 * cur - prev - b))));
          cur = nx[0]; seen.add(cur); ch.push(cur); }
        return ch; };
      [...ridge].sort((a, b) => nb(a).length - nb(b).length).forEach(k => { if (!seen.has(k)) { const c1 = walk(k); chains.push(c1); } });
      const ll = k => { const p = g.pts[k]; return [p.lat, p.lon]; };
      const smooth = pts => { for (let n = 0; n < 2 && pts.length > 2; n++) { const q = [pts[0]]; for (let a = 0; a < pts.length - 1; a++) { const A = pts[a], B = pts[a + 1]; q.push([A[0] * .75 + B[0] * .25, A[1] * .75 + B[1] * .25], [A[0] * .25 + B[0] * .75, A[1] * .25 + B[1] * .75]); } q.push(pts[pts.length - 1]); pts = q; } return pts; };
      const pieces = [];
      chains.filter(c => c.length >= 3).forEach(c => {
        let cur = [];
        smooth(c.map(ll)).forEach(p => { if (offshore(p[0], p[1])) cur.push(p); else { if (cur.length > 1) pieces.push(cur); cur = []; } });
        if (cur.length > 1) pieces.push(cur);
      });
      return pieces;
    };
    if (Ls.sst) overlay(c => {
      if (c.sst == null || o.sstMin == null) return null;
      const f = o.sstMax - o.sstMin < 0.05 ? 0.5 : (c.sst - o.sstMin) / (o.sstMax - o.sstMin);
      const A = [37, 99, 235], B = [34, 197, 194], C = [239, 68, 68];
      const [x, y, t] = f < 0.5 ? [A, B, f / 0.5] : [B, C, (f - 0.5) / 0.5];
      return [0, 1, 2].map(i => Math.round(x[i] + (y[i] - x[i]) * t)).concat([120]);
    });
    S.tempBreak = false;
    if ((Ls.sst || TL) && o.sstMin != null && o.sstMax - o.sstMin >= 0.1) {
      // temperature lines (isotherms) with °C labels
      if (Ls.sst) {
      const lats = [], lons = [];
      for (let i = 0; i < g.rows; i++) lats.push(g.pts[i * g.cols].lat);
      for (let j = 0; j < g.cols; j++) lons.push(g.pts[j].lon);
      const span = o.sstMax - o.sstMin, step = span > 2.5 ? 0.5 : span > 1.2 ? 0.25 : span > 0.5 ? 0.2 : 0.1;
      const levels = []; for (let v = Math.ceil(o.sstMin / step) * step; v < o.sstMax; v += step) levels.push(+v.toFixed(2));
      const z = STg.map(v => v == null ? null : -Math.round(v * 1000));
      const placedT = [];
      IF.contours({ lats, lons, z }, levels.map(v => Math.round(v * 1000))).forEach(({ level, lines }) => {
        lines.forEach(ln => {
          const segs = []; let cur = [];
          ln.forEach(p => { if (offshore(p[0], p[1])) cur.push(p); else { if (cur.length > 1) segs.push(cur); cur = []; } });
          if (cur.length > 1) segs.push(cur);
          segs.forEach(sg => {
            L.polyline(sg, { color: '#ffffff', weight: 1, opacity: 0.65, interactive: false }).addTo(oceanLayer);
            const m = sg[Math.floor(sg.length / 2)];
            if (placedT.every(q => IF.distM(q[0], q[1], m[0], m[1]) > 12000)) {
              placedT.push(m);
              L.marker(m, { interactive: false, icon: L.divIcon({ className: '', iconSize: [50, 16], iconAnchor: [25, 8], html: `<div class="ctl">${(level / 1000).toFixed(step < 0.2 ? 2 : 1)}°</div>` }) }).addTo(oceanLayer);
            }
          });
        });
      });
      }
      // temperature breaks: where the water temperature changes fastest -> green dashed troll line
      const tgs = o.cells.map(c => c.tg).filter(v => v > 0).sort((a, b) => a - b);
      // only a real break counts: at least about 0.2 °C change per 10 km
      const nT = Math.max(0.04, tgs.length ? tgs[Math.floor(tgs.length * 0.9)] || tgs[tgs.length - 1] : 0);
      S.tempBreak = false;
      {
        const brk = ridgeLines(c => Math.min(1, c.tg / nT), 0.5);
        S.tempBreak = brk.length > 0;
        brk.forEach(ln => {
          L.polyline(ln, { color: '#ffffff', weight: 8, opacity: 0.7, dashArray: '12 10', interactive: false }).addTo(oceanLayer);
          L.polyline(ln, { color: '#16a34a', weight: 5, opacity: 1, dashArray: '12 10', interactive: false }).addTo(oceanLayer);
        });
        const top = o.cells.filter(c => offshore(c.lat, c.lon)).sort((a, b) => b.tg - a.tg)[0];
        if (top && brk.length) {
          let best = null, bd = 9000; brk.forEach(ln => ln.forEach(p => { const d = IF.distM(top.lat, top.lon, p[0], p[1]); if (d < bd) { bd = d; best = p; } }));
          if (best) {
            const lo = interp(STg, best[0] - 0.03, best[1]), hi = interp(STg, best[0] + 0.03, best[1]);
            const txt = lo != null && hi != null ? `${Math.min(lo, hi).toFixed(1)}–${Math.max(lo, hi).toFixed(1)} °C` : '';
            L.marker(best, { icon: L.divIcon({ className: '', iconSize: [116, 28], iconAnchor: [58, 14], html: '<div class="trollpin">🌡 Temp break</div>' }) })
              .on('click', () => toast(`Temperature break${txt ? ': ' + txt : ''}. Bait and predators often hold along it, so troll the green dashed line.`, true)).addTo(oceanLayer);
          }
        }
      }
    }
    if (Ls.edges || TL) {
      if (Ls.edges) overlay(c => (c.score == null || c.score < 0.45) ? null : [217, 70, 239, Math.round(60 + 190 * Math.min(1, (c.score - 0.45) / 0.45))]);
      const pieces = ridgeLines(c => c.score, 0.45);
      pieces.forEach(ln => {
        L.polyline(ln, { color: '#ffffff', weight: 8, opacity: 0.75, dashArray: '1 12', lineCap: 'round', interactive: false }).addTo(oceanLayer);
        L.polyline(ln, { color: '#16a34a', weight: 6, opacity: 1, dashArray: '1 12', lineCap: 'round', interactive: false }).addTo(oceanLayer);
      });
      const picks = [];
      o.cells.slice().sort((a, b) => b.score - a.score).forEach(c => {
        if (picks.length < 3 && c.score >= 0.7 && offshore(c.lat, c.lon) && picks.every(p => IF.distM(p.lat, p.lon, c.lat, c.lon) > 15000)) picks.push(c);
      });
      // put each label on the nearest point of a green troll line
      const snap = c => { let best = [c.lat, c.lon], bd = 8000; pieces.forEach(ln => ln.forEach(p => { const d = IF.distM(c.lat, c.lon, p[0], p[1]); if (d < bd) { bd = d; best = p; } })); return best; };
      picks.forEach((c, i) => {
        const at = snap(c);
        const html = i === 0 ? '<div class="trollpin">🎣 Troll edge</div>' : `<div class="edgelbl">${i + 1}</div>`;
        L.marker(at, { icon: L.divIcon({ className: '', iconSize: i === 0 ? [104, 28] : [28, 28], iconAnchor: i === 0 ? [52, 14] : [14, 14], html }) })
          .on('click', () => toast(`Current edge ${i + 1}: ${c.spd.toFixed(1)} kn to the ${IF.compass(c.dir)}${c.sst != null ? ', water ' + c.sst.toFixed(1) + ' °C' : ''}`)).addTo(oceanLayer);
      });
    }
    if (Ls.arrows) o.cells.forEach(c => {
      if (c.spd == null || c.dir == null || !offshore(c.lat, c.lon)) return;
      const len = Math.max(14, Math.min(38, 14 + c.spd * 30)), col = c.spd >= 0.8 ? '#7c2d12' : c.spd >= 0.4 ? '#9a3412' : '#475569';
      L.marker([c.lat, c.lon], { interactive: false, icon: L.divIcon({ className: '', iconSize: [40, 40], iconAnchor: [20, 20],
        html: `<svg viewBox="-20 -20 40 40" width="40" height="40" style="transform:rotate(${c.dir}deg)"><line x1="0" y1="${len / 2}" x2="0" y2="${-len / 2 + 5}" stroke="${col}" stroke-width="3"/><path d="M-5 ${-len / 2 + 7} L0 ${-len / 2} L5 ${-len / 2 + 7} Z" fill="${col}"/></svg>` }) }).addTo(oceanLayer);
    });
    if (!S.keyOpen) { lg.className = 'oclegend hidden'; return; }
    lg.className = 'oclegend';
    lg.innerHTML = `<div class="prow"><b>Ocean ${IF.dayLabel(IF.dayStart(o.hourT))} ${IF.hhmm(o.hourT)}</b><button class="hidebtn" id="kHide" aria-label="Hide">✕</button></div>
      ${Ls.edges ? '<div><i class="lgsw" style="background:#d946ef"></i> Current edges: currents meeting or water temperature changing.</div>' : ''}${Ls.edges || TL ? '<div><b style="color:#16a34a;letter-spacing:2px">• • • •</b> Green dotted line: troll along the current edge. "🎣 Troll edge" is the strongest one; look for bait and birds.</div>' : ''}
      ${trollOn() && OTA.isPro() ? '<div><i class="lgsw" style="background:#22e05a"></i> 🎣 Troll zone: the best stretch of the wahoo wall today.</div>' : ''}
      ${Ls.arrows ? '<div>➤ Current direction. A longer, darker arrow means a stronger current.</div>' : ''}
      ${Ls.sst && o.sstMin != null ? `<div><i class="lgsw" style="background:linear-gradient(90deg,#2563eb,#22c5c2,#ef4444)"></i> Water ${o.sstMin.toFixed(1)}–${o.sstMax.toFixed(1)} °C</div>` : ''}
      ${Ls.sst ? '<div>White lines = water temperature in °C.</div>' : ''}
      ${Ls.sst || TL ? `<div><b style="color:#16a34a">— — —</b> Green dashed line = temperature break: troll along it.</div>${S.tempBreak ? '' : '<div><b>No temperature break today</b>: the water is even across the area.</div>'}` : ''}
      <div class="muted">Model forecast on a ~9 km grid. Small rips off the reef won't show.${S.oceanErr ? ' ' + esc(S.oceanErr) : ''}</div>`;
    $('kHide').onclick = () => { S.keyOpen = false; drawOcean(); };
  }
  function layersDialog() {
    const Ls = S.settings.layers || (S.settings.layers = { edges: false, arrows: false, sst: false, depth: true });
    openDlg(`<h2>Map layers</h2>
      <label class="toggle big"><span><b>🎣 Troll zone</b><br><span class="muted small">Green troll lines at the best spots (tap one to see why), the wahoo wall nearest the best spot in green, plus troll lines along current edges along current edges and temperature breaks.</span></span><input type="checkbox" id="lyTroll" ${trollOn() ? 'checked' : ''}></label>
      <label class="toggle big"><span><b>Birds &amp; bait</b><br><span class="muted small">Your bird and bait sightings from the last 3 days. Mark them with the bird button or by pressing and holding the map.</span></span><input type="checkbox" id="lyBait" ${baitOn() ? 'checked' : ''}></label>
      <label class="toggle big"><span><b>Names &amp; zones</b><br><span class="muted small">Show the names and strike-zone circles of your FADs and marks. Off = icons only; tap an icon to see it.</span></span><input type="checkbox" id="lyNames" ${(S.settings.layers || {}).names ? 'checked' : ''}></label>
      <label class="toggle big"><span><b>🐟 Past catches</b><br><span class="muted small">Every catch with a position. This trip's catches always show.</span></span><input type="checkbox" id="lyCatches" ${(S.settings.layers || {}).catches ? 'checked' : ''}></label>
      <label class="toggle big"><span><b>⚡ Past strikes</b><br><span class="muted small">Strikes from the last 30 days, to show where the bites cluster. This trip's strikes always show.</span></span><input type="checkbox" id="lyStrikes" ${(S.settings.layers || {}).strikes ? 'checked' : ''}></label>
      <label class="toggle big"><span><b>Depth lines</b><br><span class="muted small">Contour lines with the depth in metres. Your wahoo wall (${S.settings.wahooMin} and ${S.settings.wahooMax} m) is orange.</span></span><input type="checkbox" id="lyDepth" ${depthOn() ? 'checked' : ''}></label>
      <p class="muted small">Ocean currents and water temperature from the forecast model, for the day and time shown on the map plan.</p>
      <label class="toggle big"><span><b>Current edges</b><br><span class="muted small">Where currents meet or the water temperature changes. Fish gather here.</span></span><input type="checkbox" id="lyEdges" ${Ls.edges ? 'checked' : ''}></label>
      <label class="toggle big"><span><b>Current arrows</b><br><span class="muted small">Which way the water is flowing, and how fast.</span></span><input type="checkbox" id="lyArrows" ${Ls.arrows ? 'checked' : ''}></label>
      <label class="toggle big"><span><b>Water temperature</b><br><span class="muted small">Blue is cooler water, red is warmer.</span></span><input type="checkbox" id="lySst" ${Ls.sst ? 'checked' : ''}></label>
      <label class="toggle big"><span><b>Chlorophyll (bait water)</b><br><span class="muted small">Satellite plankton map${S.chl ? ' for ' + esc(S.chl.date) : ''}. Greener water feeds bait; its edges are worth a look.</span></span><input type="checkbox" id="lyChl" ${chlOn() ? 'checked' : ''}></label>
      <div class="dlgacts"><button type="button" class="btn alt" id="lyRefresh">Refresh data</button><button type="button" class="btn" id="lyOk">Done</button></div>`, () => {
      const apply = () => {
        const want = { edges: $('lyEdges').checked, arrows: $('lyArrows').checked, sst: $('lySst').checked, depth: $('lyDepth').checked, strikes: $('lyStrikes').checked, names: $('lyNames').checked, catches: $('lyCatches').checked };
        want.troll = $('lyTroll').checked;
        if ($('lyBait').checked !== baitOn()) { S.settings.layers = Object.assign({}, S.settings.layers, { bait: $('lyBait').checked }); saveSettings(); drawBait(); }
        if ($('lyChl').checked !== chlOn()) {
          if ($('lyChl').checked && !OTA.isPro()) { closeDlg(); OTA.requirePro('Chlorophyll'); return; }
          S.settings.layers = Object.assign({}, S.settings.layers, { chl: $('lyChl').checked }); saveSettings(); drawChl();
          if ($('lyChl').checked && !S.chl) { loadChl(true); toast('Getting the satellite chlorophyll…'); }
        }
        if (!!want.strikes !== !!Ls.strikes || !!want.names !== !!Ls.names || !!want.catches !== !!Ls.catches) {
          S.settings.layers = Object.assign({}, S.settings.layers, { strikes: want.strikes, names: want.names, catches: want.catches }); saveSettings(); renderMap();
        }
        if (want.depth !== depthOn()) { S.settings.layers = Object.assign({}, S.settings.layers, { depth: want.depth }); saveSettings(); drawContours(); }
        if (want.troll !== trollOn()) {
          if (want.troll && !OTA.isPro()) { closeDlg(); OTA.requirePro('The troll zone'); return; }
          S.settings.layers = Object.assign({}, S.settings.layers, { troll: want.troll }); saveSettings(); planDayShown = null; renderMap();
        }
        if ((want.edges || want.arrows || want.sst) && !OTA.isPro()) { closeDlg(); OTA.requirePro('Current edges'); return; }
        const was = layersOn();
        S.settings.layers = Object.assign({}, S.settings.layers, want); saveSettings(); drawOcean();
        if (!was && layersOn() && map && map.getZoom() > 10) { S.follow = false; map.setView([R().clat, R().clon], 10); }
      };
      ['lyTroll', 'lyBait', 'lyChl', 'lyNames', 'lyCatches', 'lyStrikes', 'lyEdges', 'lyArrows', 'lySst', 'lyDepth'].forEach(id => { $(id).onchange = apply; });
      $('lyRefresh').onclick = () => { loadOcean(true); closeDlg(); };
      $('lyOk').onclick = closeDlg;
    });
  }

  function drawPlan(pl) {
    if (!map) return;
    planLayer.clearLayers();
    const card = $('planCard');
    if (!pl) { card.innerHTML = '<b>Loading conditions…</b>'; return; }
    if (!pro()) {
      if (planDayShown !== 'free') { planDayShown = 'free'; renderBathy(); }
      $('btnPlan').innerHTML = '<span class="ic">🔒</span><span class="cp">Plan</span>';
      S.trollPt = null;
      if (!S.planOpen) { card.className = 'plancard hidden'; return; }
      card.className = 'plancard';
      card.innerHTML = `<div class="prow"><b>🔒 Today's map plan</b><button class="hidebtn" id="pHide" aria-label="Hide">✕</button></div><div class="prow2 small">Green troll zone, ranked FADs and zone alerts come with Pro.</div>
        <button class="btn" id="pUnlock" style="margin-top:6px;width:100%">${OTA.state.user ? 'Upgrade to Pro' : 'Try Pro free'}</button>`;
      $('pUnlock').onclick = () => OTA.requirePro('The map plan');
      $('pHide').onclick = () => { S.planOpen = false; drawPlan(plan()); };
      return;
    }
    const { d, rec } = pl, h = rec.hour, r = R(), ff = pl.fish, focus = pl.focus != null ? pl.focus : rec.lee;
    if (planDayShown !== d.date + '|' + focus) { planDayShown = d.date + '|' + focus; renderBathy(); }
    if (!S.ocean && !S.oceanLoading && !S.oceanErr && navigator.onLine) loadOcean();
    // "Troll here" label on the leeward wall
    if (S.bathy && focus != null && (pl.focus != null || !rec.light)) {
      const b = S.bathy, g = IF.bathyGeom(b), band = IF.bandMask(b, S.settings.wahooMin, S.settings.wahooMax);
      let la = 0, lo = 0, n = 0;
      for (let i = 0; i < g.rows; i++) for (let j = 0; j < g.cols; j++) {
        if (!band[i * g.cols + j]) continue;
        if (IF.angleDiff(IF.bearingFrom(r.clat, r.clon, b.lats[i], b.lons[j]), focus) <= 12) { la += b.lats[i]; lo += b.lons[j]; n++; }
      }
      S.trollPt = n ? [la / n, lo / n] : null;
    } else S.trollPt = null;
    S.trollText = pl.focus != null ? `Troll the wall towards spot 1 (${IF.compass8(pl.focus)} side)` : rec.light ? 'Light wind: troll any side of the wall' : `Troll the ${rec.side} wall`;
    const arrow = (deg, cls) => deg == null ? '' : `<span class="parr ${cls}" style="transform:rotate(${deg}deg)">➤</span>`;
    const tag = d.rel === 0 ? 'Today' : d.rel < 0 ? `${-d.rel} d ago` : d.rel === 1 ? 'Tomorrow' : `+${d.rel} d`;
    const top = rec.ranked.slice(0, 3).map((p, i) => `<b class="rank r${i + 1}">${i + 1}</b>${esc(p.m.name.replace(/ FAD$/i, ''))}`).join(' ');
    $('btnPlan').innerHTML = `<span class="ic"><span class="pdot" style="background:${IF.scoreColor(d.score)}">${d.score}</span></span><span class="cp">Plan</span>`;
    if (trollOn() && S.trollPt && !(ff && ff.spots.length)) {
      L.marker(S.trollPt, { icon: L.divIcon({ className: '', iconSize: [108, 28], iconAnchor: [54, 14], html: '<div class="trollpin">🎣 Troll here</div>' }) })
        .on('click', () => toast((S.trollText || 'Troll the wall') + ` at ${S.settings.trollMin}–${S.settings.trollMax} kn, with a wire trace.`, true)).addTo(planLayer);
    }
    drawSpots(ff);
    if (!S.planOpen) { card.className = 'plancard hidden'; return; }
    card.className = 'plancard';
    card.innerHTML = `<div class="prow"><button id="pPrev" aria-label="Previous day">‹</button><b id="pTitle">${tag} · ${IF.dayLabel(d.date)}</b><button id="pNext" aria-label="Next day">›</button><button class="hidebtn" id="pHide" aria-label="Hide">✕</button></div>
      <div class="prow2"><span class="pdot" style="background:${IF.scoreColor(d.score)}">${d.score}</span> Best ${IF.hhmm(d.bestStart)}–${IF.hhmm(d.bestEnd)}</div>
      ${h ? `<div class="prow2">Wind ${arrow(h.windDir != null ? IF.norm(h.windDir + 180) - 90 : null, 'w')} ${h.wind != null ? Math.round(h.wind) + ' kn ' + IF.compass(h.windDir) : '–'} · Current ${arrow(h.curDir != null ? h.curDir - 90 : null, 'c')} ${h.cur != null ? h.cur.toFixed(1) + ' kn' : '–'}</div>` : ''}
      ${ff ? spotsHtml(ff, 'pspots') : `<div class="prow2"><i class="gsw"></i>${rec.light ? 'Light wind: troll any side of the wall' : `Troll the <b>${rec.side}</b> wall (green)`}</div>
      ${top ? `<div class="prow2">FADs: ${top}</div>` : ''}`}`;
    if (ff) bindSpotList(card, ff);
    // just opened from "Show spots": keep the pins in view while the data finishes loading
    if (ff && S.fitSpotsUntil > Date.now() && spotsCache && S.fitKey !== spotsCache.key) { S.fitKey = spotsCache.key; setTimeout(() => fitSpots(ff), 60); }
    const days = S.cond ? S.cond.days : [];
    const idx = days.indexOf(d);
    $('pHide').onclick = () => { S.planOpen = false; drawPlan(plan()); };
    $('pPrev').disabled = idx <= 0; $('pNext').disabled = idx < 0 || idx >= days.length - 1;
    $('pPrev').onclick = () => { if (idx > 0) { S.sel = days[idx - 1].date; renderMap(); } };
    $('pNext').onclick = () => { if (idx < days.length - 1) { S.sel = days[idx + 1].date; renderMap(); } };
  }

  function renderHud() {
    const el = $('hud'); if (!el) return;
    const p = S.gps.pos, s = S.settings;
    let h = '';
    if (!S.gps.on) {
      h = `<button class="chip" id="hudGps">◎ GPS off: tap to turn on</button>`;
    } else if (!p) {
      h = `<div class="hudcard">Waiting for GPS fix…</div>`;
    } else {
      const ok = p.kn >= s.trollMin && p.kn <= s.trollMax;
      const zones = [...S.zones].map(zoneName);
      const dep = S.depth == null ? 'Depth –' : (S.depth < 0 ? 'Land' : '~' + Math.round(S.depth) + ' m');
      if (!S.hudOpen) {
        h = `<button class="chip hudpill${zones.length ? ' in' : ''}" id="hudPill"><b class="spd${ok ? ' ok' : ''}">${p.kn.toFixed(1)} kn</b><span>${dep}</span>${zones.length ? '<i>IN ZONE</i>' : ''}${S.trip ? '<span class="rec">● ' + IF.fmtDur(Date.now() - S.trip.startReal) + '</span>' : ''}</button>`;
      } else
      h = `<div class="hudcard" id="hudCard"><div class="hudrow"><b class="spd${ok ? ' ok' : ''}">${p.kn.toFixed(1)} kn</b>
        <b>${p.hdg == null ? '–' : Math.round(p.hdg) + '° ' + IF.compass(p.hdg)}</b><b style="margin-left:auto;color:#1e5189">${dep}</b></div>
        <div class="zone${zones.length ? ' in' : ''}">${zones.length ? 'IN ZONE: ' + esc(zones.join(' · ')) : 'Not in a strike zone'}</div>
        ${ok ? '<div class="small" style="color:#1b8e3e;font-weight:700">Wahoo trolling speed</div>' : ''}
        ${S.trip ? `<div class="small">Trip ${IF.fmtDur(Date.now() - S.trip.startReal)} · ${(S.trip.dist / 1852).toFixed(1)} nm · max ${S.trip.max.toFixed(1)} kn</div>` : ''}
        ${p.acc > 30 ? `<div class="small" style="color:#e2681a">Weak GPS fix (±${Math.round(p.acc)} m)</div>` : ''}</div>`;
    }
    if (S.nav) {
      const ni = navInfo();
      let body;
      if (!ni) body = 'Waiting for GPS…';
      else {
        const st = ni.steer == null ? '' : Math.abs(ni.steer) < 10 ? '<b class="ok">▲ on course</b>' : ni.steer < 0 ? `<b class="warn">◀ ${Math.round(-ni.steer)}°</b>` : `<b class="warn">${Math.round(ni.steer)}° ▶</b>`;
        const eta = ni.eta == null ? '' : ni.eta < 60 ? Math.round(ni.eta) + ' min' : Math.floor(ni.eta / 60) + ' h ' + Math.round(ni.eta % 60) + ' min';
        body = `<b>${fmtNm(ni.d)}</b><span>${Math.round(ni.b)}°</span>${eta ? '<span>' + eta + '</span>' : ''}${st}`;
      }
      h += `<button class="chip navpill${S.nav.arrived ? ' arr' : ''}" id="hudNav">🧭 ${body}</button>`;
    }
    if (S.measure) h += `<button class="chip navpill meas" id="hudMeas">📏 ${S.measure.length > 1 ? '<b>' + fmtNm(S.measureTot || 0) + '</b>' + (S.measure.length > 2 ? '<span>' + (S.measure.length - 1) + ' legs</span>' : '') : 'Tap the map'} <span class="x">✕</span></button>`;
    if (S.gps.err) h += `<div class="hudwarn">${esc(S.gps.err)}</div>`;
    if (!S.bathy) h += `<div class="hudwarn">${S.bathyLoading ? 'Downloading depth map…' : esc(S.bathyErr || 'Depth map not downloaded yet.')} ${S.bathyLoading ? '' : '<button class="btn alt" id="hudBathy">Download</button>'}</div>`;
    if (S.viewTrip) h += `<div class="hudwarn" style="background:#efe3ff">Showing trip ${IF.dateTimeLabel(S.viewTrip.start)} · ${(S.viewTrip.dist / 1852).toFixed(1)} nm <button class="btn alt" id="hudClose">Hide</button></div>`;
    el.innerHTML = mobHud() + h;
    bindMobHud();
    const hn = $('hudNav'); if (hn) hn.onclick = () => {
      const n = S.nav;
      openDlg(`<h2>🧭 Going to</h2><p><b>${esc(n.name)}</b></p><p class="muted small">${IF.fmtDDM(n.lat, n.lon)}</p>
        <div class="dlgacts"><button type="button" class="btn alt" id="nvShow">Show on map</button><button type="button" class="btn red" id="nvStop">Stop navigating</button></div>`, () => {
        $('nvStop').onclick = () => { closeDlg(); stopNav(); };
        $('nvShow').onclick = () => { closeDlg(); S.follow = false; const p = S.gps.pos; if (p) map.fitBounds([[p.lat, p.lon], [n.lat, n.lon]], { padding: [60, 60], maxZoom: 15 }); else map.setView([n.lat, n.lon], 14); };
      });
    };
    const hm = $('hudMeas'); if (hm) hm.onclick = () => { S.measure = null; drawNav(); };
    const hp = $('hudPill'); if (hp) hp.onclick = () => { S.hudOpen = true; renderHud(); };
    const hcd = $('hudCard'); if (hcd) hcd.onclick = () => { S.hudOpen = false; renderHud(); };
    const hg = $('hudGps'); if (hg) hg.onclick = () => { S.follow = true; startGps(); };
    const hb = $('hudBathy'); if (hb) hb.onclick = () => loadBathy(true);
    const hc = $('hudClose'); if (hc) hc.onclick = () => { S.viewTrip = null; renderMap(); };
  }

  // --------------------------------------------------------------------- GPS
  async function keepAwake() {
    try { if ('wakeLock' in navigator && !S.wl) { S.wl = await navigator.wakeLock.request('screen'); S.wl.addEventListener('release', () => { S.wl = null; }); } } catch (e) { /* ignore */ }
  }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && S.gps.on) keepAwake(); });

  function unlockAudio() {
    try { if (!S.audio) S.audio = new (window.AudioContext || window.webkitAudioContext)(); if (S.audio.state === 'suspended') S.audio.resume(); } catch (e) { /* ignore */ }
  }
  function beep(times) {
    if (!S.settings.beep || !S.audio) return;
    try {
      for (let i = 0; i < times; i++) {
        const o = S.audio.createOscillator(), g = S.audio.createGain(), t0 = S.audio.currentTime + i * 0.35;
        o.frequency.value = 1150; o.type = 'square'; g.gain.setValueAtTime(0.25, t0); g.gain.setValueAtTime(0, t0 + 0.22);
        o.connect(g); g.connect(S.audio.destination); o.start(t0); o.stop(t0 + 0.25);
      }
    } catch (e) { /* ignore */ }
  }

  function startGps() {
    unlockAudio();
    if (S.gps.on) return;
    if (SIM) { S.gps.err = null; S.gps.watch = simStart(); S.gps.on = true; renderHud(); return; }
    if (!('geolocation' in navigator)) { S.gps.err = 'This phone/browser has no GPS access.'; renderHud(); return; }
    S.gps.err = null;
    S.gps.watch = navigator.geolocation.watchPosition(onPos, e => {
      S.gps.err = e.code === 1 ? 'Location permission denied. Allow location for this site in Chrome settings.' : 'GPS: ' + e.message;
      renderHud();
    }, { enableHighAccuracy: true, maximumAge: 1000, timeout: 30000 });
    S.gps.on = true; keepAwake(); renderHud();
  }
  function stopGps() {
    if (S.trip) stopTrip();
    if (S.gps.watch != null) { if (SIM) clearInterval(S.gps.watch); else navigator.geolocation.clearWatch(S.gps.watch); }
    S.gps = { on: false, pos: null, err: null, watch: null }; S.zones = new Set();
    try { if (S.wl) S.wl.release(); } catch (e) { /* ignore */ }
    renderMap();
  }
  // pretend boat: leaves Avarua, then trolls a loop along the wahoo wall at about 7 kn (moves 8x faster than real time)
  function simRoute() {
    const r = R(), pts = [[-21.2005, -159.7860], [-21.188, -159.786]];
    const mid = (S.settings.wahooMin + S.settings.wahooMax) / 2;
    for (let b = 0; b <= 360; b += 10) {
      let lat = r.clat, lon = r.clon, hit = null;
      for (let d = 2000; d <= 15000; d += 100) {
        const la = r.clat + d * Math.cos(b * Math.PI / 180) / 111320, lo = r.clon + d * Math.sin(b * Math.PI / 180) / (111320 * Math.cos(r.clat * Math.PI / 180));
        const z = S.bathy ? IF.depthAt(S.bathy, la, lo) : null;
        lat = la; lon = lo;
        if (z != null ? z >= mid : d >= 6500) { hit = [la, lo]; break; }
      }
      pts.push(hit || [lat, lon]);
    }
    const s = pts.findIndex((q, i) => i > 1 && q[0] > -21.2) ; // start the loop on the north side, near the harbour
    return pts.slice(0, 2).concat(pts.slice(Math.max(2, s)), pts.slice(2, Math.max(2, s)));
  }
  function simStart() {
    const route = simRoute(), kn = 7, step = kn / 1.943844 * 8;
    let i = 0, lat = route[0][0], lon = route[0][1];
    const tick = () => {
      let left = step;
      while (left > 0) {
        const nx = route[(i + 1) % route.length], d = IF.distM(lat, lon, nx[0], nx[1]);
        if (d <= left) { lat = nx[0]; lon = nx[1]; left -= d; i = (i + 1) % route.length; if (i === 0) i = 1; }
        else { lat += (nx[0] - lat) * left / d; lon += (nx[1] - lon) * left / d; left = 0; }
      }
      const nx = route[(i + 1) % route.length];
      const sway = Math.sin(Date.now() / 7000) * 0.6;
      onPos({ coords: { latitude: lat, longitude: lon, accuracy: 6, speed: (kn + sway) / 1.943844, heading: IF.bearingTo(lat, lon, nx[0], nx[1]) }, timestamp: Date.now() });
    };
    tick();
    return setInterval(tick, 1000);
  }
  function onPos(p) {
    const c = p.coords, prev = S.gps.pos, t = p.timestamp || Date.now();
    let mps = (c.speed != null && !isNaN(c.speed)) ? c.speed : null;
    let hdg = (c.heading != null && !isNaN(c.heading)) ? c.heading : null;
    if (prev) {
      const d = IF.distM(prev.lat, prev.lon, c.latitude, c.longitude), dt = (t - prev.t) / 1000;
      if ((mps == null || (mps === 0 && d > 15)) && dt >= 1) mps = d / dt;
      if (mps != null && mps * 1.943844 > 60) mps = prev.kn / 1.943844; // ignore GPS jumps
      if (hdg == null) hdg = d > 4 ? IF.bearingTo(prev.lat, prev.lon, c.latitude, c.longitude) : prev.hdg;
    }
    S.gps.pos = { lat: c.latitude, lon: c.longitude, acc: c.accuracy, kn: (mps || 0) * 1.943844, hdg, t };
    S.gps.err = null;
    S.depth = S.bathy ? IF.depthAt(S.bathy, c.latitude, c.longitude) : null;
    const tr = S.trip;
    if (tr && c.accuracy <= 50) {
      const last = tr.pts[tr.pts.length - 1];
      if (!last || IF.distM(last[0], last[1], c.latitude, c.longitude) >= 8) {
        if (last) tr.dist += IF.distM(last[0], last[1], c.latitude, c.longitude);
        const kn = S.gps.pos.kn;
        tr.pts.push([+c.latitude.toFixed(6), +c.longitude.toFixed(6), t, +kn.toFixed(1)]);
        if (kn > tr.max && kn < 60) tr.max = kn;
        if (Date.now() - (tr.savedAt || 0) > 30000) { tr.savedAt = Date.now(); idb.set('current_trip', tr); }
        if (tripLine) tripLine.addLatLng([c.latitude, c.longitude]);
      }
    }
    mobOnFix(S.gps.pos);
    checkZones();
    updateBoat();
    if (S.mob) drawMob();
    if (S.nav) { checkArrive(); drawNav(); } else renderHud();
  }
  function zoneName(id) {
    if (id === '__wahoo__') return `Wahoo wall ${S.settings.wahooMin}–${S.settings.wahooMax} m`;
    const m = S.marks.find(x => x.id === id);
    return m ? m.name : 'Zone';
  }
  function checkZones() {
    const p = S.gps.pos; if (!p) return;
    const inside = new Set();
    myMarks().forEach(m => { if (IF.distM(p.lat, p.lon, m.lat, m.lon) <= m.radius) inside.add(m.id); });
    const d = S.depth, s = S.settings;
    if (d != null) {
      const inB = d >= s.wahooMin && d <= s.wahooMax, near = d >= s.wahooMin - 25 && d <= s.wahooMax + 25;
      if (inB || (S.zones.has('__wahoo__') && near)) inside.add('__wahoo__');
    }
    const entered = [...inside].filter(z => !S.zones.has(z)), left = [...S.zones].filter(z => !inside.has(z));
    const changed = entered.length || left.length;
    S.zones = inside;
    entered.forEach(z => alertZone('IN ZONE: ' + zoneName(z), true));
    left.forEach(z => alertZone('Left ' + zoneName(z), false));
    if (changed && map) renderMap();
  }
  function alertZone(msg, strong) {
    if (!S.settings.alerts || !pro()) return;
    try { navigator.vibrate && navigator.vibrate(strong ? [600, 250, 600, 250, 600] : [300]); } catch (e) { /* ignore */ }
    beep(strong ? 3 : 1);
    toast(msg, strong);
  }

  // ------------------------------------------- point card, Go to, Measure
  const NM = 1852;
  const fmtNm = m => m < 185 ? Math.round(m) + ' m' : (m / NM).toFixed(m < 10 * NM ? 2 : 1) + ' nm';
  function fromBoat(lat, lon) {
    const p = S.gps.pos; if (!p) return null;
    return { d: IF.distM(p.lat, p.lon, lat, lon), b: IF.bearingTo(p.lat, p.lon, lat, lon) };
  }
  function pointCard(lat, lon, name) {
    if (!map) return;
    const z = S.bathy ? IF.depthAt(S.bathy, lat, lon) : null;
    const dep = z == null ? '' : z < 0 ? 'Land' : '~' + Math.round(z) + ' m deep';
    const fb = fromBoat(lat, lon);
    const html = `<div class="ptcard">${name ? `<b>${esc(name)}</b>` : ''}
      <div class="ptpos">${IF.fmtDDM(lat, lon)}</div>
      <div class="muted small">${lat.toFixed(5)}, ${lon.toFixed(5)}${dep ? ' · ' + dep : ''}</div>
      ${fb ? `<div class="ptfrom">${fmtNm(fb.d)} at ${Math.round(fb.b)}° ${IF.compass(fb.b)} from the boat</div>` : ''}
      <div class="ptbtns"><button type="button" class="btn" data-a="go">🧭 Go to${pro() ? '' : ' 🔒'}</button><button type="button" class="btn alt" data-a="save">⚑ Save</button>
      <button type="button" class="btn alt" data-a="meas">📏 Measure${pro() ? '' : ' 🔒'}</button><button type="button" class="btn alt" data-a="copy">Copy</button>
      <button type="button" class="btn alt" data-a="bait">${BIRD_SVG} Birds / bait here</button></div></div>`;
    const pop = L.popup({ closeButton: true, autoPan: true, maxWidth: 300, className: 'ptpop' }).setLatLng([lat, lon]).setContent(html).openOn(map);
    const el = pop.getElement(); if (!el) return;
    el.querySelectorAll('[data-a]').forEach(b => b.onclick = ev => {
      ev.stopPropagation(); map.closePopup();
      const a = b.dataset.a;
      if (a === 'go') startNav(lat, lon, name);
      if (a === 'save') markDialog(null, lat, lon, 'hotspot');
      if (a === 'meas' && !OTA.requirePro('Go to & Measure')) return;
      if (a === 'meas') { S.measure = [[lat, lon]]; drawNav(); toast('📏 Tap points on the map', true); }
      if (a === 'bait') addBait(lat, lon);
      if (a === 'copy') copyText(`${IF.fmtDDM(lat, lon)}  (${lat.toFixed(5)}, ${lon.toFixed(5)})`, 'Position copied');
    });
  }
  function startNav(lat, lon, name) {
    if (!OTA.requirePro('Go to & Measure')) return;
    S.nav = { lat, lon, name: name || IF.fmtDDM(lat, lon), arrived: false };
    S.hudOpen = false;
    if (!S.gps.on) { S.follow = true; startGps(); }
    drawNav(); renderHud();
    toast('🧭 Going to ' + (name || 'the point') + '. Tap the bar at the top to stop.', true);
  }
  function stopNav() { S.nav = null; drawNav(); renderHud(); }
  function navInfo() {
    const n = S.nav, p = S.gps.pos; if (!n || !p) return null;
    const d = IF.distM(p.lat, p.lon, n.lat, n.lon), b = IF.bearingTo(p.lat, p.lon, n.lat, n.lon);
    let steer = null;
    if (p.hdg != null && p.kn > 1) { steer = ((b - p.hdg + 540) % 360) - 180; }
    const eta = p.kn > 1 ? d / (p.kn * NM) * 60 : null; // minutes
    return { d, b, steer, eta };
  }
  function checkArrive() {
    const n = S.nav, ni = navInfo(); if (!n || !ni) return;
    if (!n.arrived && ni.d <= 100) {
      n.arrived = true;
      try { navigator.vibrate && navigator.vibrate([500, 200, 500, 200, 500]); } catch (e) { /* ignore */ }
      if (S.settings.beep) beep(3);
      toast('🧭 Arrived: ' + n.name, true);
    } else if (n.arrived && ni.d > 300) n.arrived = false;
  }
  function drawNav() {
    if (!navLayer) return;
    navLayer.clearLayers();
    const n = S.nav, p = S.gps.pos;
    if (n) {
      L.marker([n.lat, n.lon], { interactive: false, icon: L.divIcon({ className: '', iconSize: [28, 28], iconAnchor: [14, 14], html: '<div class="navtgt"></div>' }) }).addTo(navLayer);
      if (p) {
        L.polyline([[p.lat, p.lon], [n.lat, n.lon]], { color: '#fff', weight: 7, opacity: 0.8, interactive: false }).addTo(navLayer);
        L.polyline([[p.lat, p.lon], [n.lat, n.lon]], { color: '#c026d3', weight: 4, dashArray: '10 8', interactive: false }).addTo(navLayer);
      }
    }
    const m = S.measure;
    if (m && m.length) {
      m.forEach(q => L.circleMarker(q, { radius: 6, color: '#fff', weight: 2, fillColor: '#111827', fillOpacity: 1, interactive: false }).addTo(navLayer));
      let tot = 0;
      for (let i = 1; i < m.length; i++) {
        const a = m[i - 1], b = m[i], d = IF.distM(a[0], a[1], b[0], b[1]); tot += d;
        L.polyline([a, b], { color: '#fff', weight: 6, opacity: 0.85, interactive: false }).addTo(navLayer);
        L.polyline([a, b], { color: '#111827', weight: 3, interactive: false }).addTo(navLayer);
        L.marker([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], { interactive: false, icon: L.divIcon({ className: '', iconSize: [110, 20], iconAnchor: [55, 10], html: `<div class="measlbl">${fmtNm(d)} · ${Math.round(IF.bearingTo(a[0], a[1], b[0], b[1]))}°</div>` }) }).addTo(navLayer);
      }
      S.measureTot = tot;
    }
    renderHud();
  }

  // ---------------------------------------------------------- man overboard
  // Free for everyone (safety). One press marks the spot, sounds the alarm and steers you back.
  S.mob = ls.get('if_mob', null);
  let mobLayer = null, mobTimer = null;
  const saveMob = () => { if (S.mob) ls.set('if_mob', S.mob); else ls.del('if_mob'); };
  const movePt = (lat, lon, brg, m) => {
    const d = m / 6371000, b = brg * Math.PI / 180, la = lat * Math.PI / 180, lo = lon * Math.PI / 180;
    const la2 = Math.asin(Math.sin(la) * Math.cos(d) + Math.cos(la) * Math.sin(d) * Math.cos(b));
    const lo2 = lo + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(la), Math.cos(d) - Math.sin(la) * Math.sin(la2));
    return [la2 * 180 / Math.PI, lo2 * 180 / Math.PI];
  };
  function mobAlarm() {
    try { navigator.vibrate && navigator.vibrate([900, 300, 900, 300, 900, 300, 900]); } catch (e) { /* ignore */ }
    unlockAudio();
    try {
      for (let i = 0; i < 8; i++) {
        const o = S.audio.createOscillator(), g = S.audio.createGain(), t0 = S.audio.currentTime + i * 0.5;
        o.type = 'square'; o.frequency.setValueAtTime(i % 2 ? 880 : 1320, t0);
        g.gain.setValueAtTime(0.3, t0); g.gain.setValueAtTime(0, t0 + 0.42);
        o.connect(g); g.connect(S.audio.destination); o.start(t0); o.stop(t0 + 0.45);
      }
    } catch (e) { /* ignore */ }
  }
  /** Where the person has probably drifted to, using the model current for this hour (null if unknown). */
  function mobDrift() {
    const m = S.mob; if (!m || m.lat == null || !S.cond) return null;
    const hr = Math.floor(now() / IF.H) * IF.H;
    const h = S.cond.days.flatMap(d => d.hours).find(x => x.t === hr);
    if (!h || h.cur == null || h.curDir == null || h.cur < 0.05) return null;
    const mins = (Date.now() - m.t) / 60000, dist = h.cur * NM * mins / 60;
    const [lat, lon] = movePt(m.lat, m.lon, h.curDir, dist);
    return { lat, lon, kn: h.cur, dir: h.curDir, dist };
  }
  function pressMob() {
    unlockAudio();
    if (S.mob) { show('map'); mobFit(); return; }
    let p = S.gps.pos && Date.now() - S.gps.pos.t < 30000 ? S.gps.pos : null;
    const last = S.trip && S.trip.pts[S.trip.pts.length - 1];
    if (!p && last && Date.now() - last[2] < 120000) p = { lat: last[0], lon: last[1], acc: null };
    S.mob = p ? { t: Date.now(), lat: +p.lat.toFixed(6), lon: +p.lon.toFixed(6), acc: p.acc != null ? Math.round(p.acc) : null }
      : { t: Date.now(), lat: null, lon: null, pending: true };
    saveMob();
    if (!S.gps.on) startGps();
    mobAlarm();
    show('map'); mobStart(); mobFit();
    if (!p) toast('MAN OVERBOARD: waiting for GPS. The first fix will be marked.', true);
  }
  function mobStart() {
    clearInterval(mobTimer);
    if (S.mob) mobTimer = setInterval(() => { if (S.view === 'map') renderHud(); }, 5000);
    drawMob(); renderHud();
  }
  function mobFit() {
    const m = S.mob, p = S.gps.pos; if (!map || !m || m.lat == null) return;
    S.follow = false;
    if (p) map.fitBounds([[p.lat, p.lon], [m.lat, m.lon]], { padding: [90, 90], maxZoom: 17 });
    else map.setView([m.lat, m.lon], 16);
  }
  function mobOnFix(p) {
    if (!S.mob || !S.mob.pending) return;
    S.mob = { t: S.mob.t, lat: +p.lat.toFixed(6), lon: +p.lon.toFixed(6), acc: Math.round(p.acc || 0), late: Math.round((Date.now() - S.mob.t) / 1000) };
    saveMob(); drawMob(); mobFit();
  }
  function mobInfo() {
    const m = S.mob, p = S.gps.pos; if (!m || m.lat == null || !p) return null;
    const d = IF.distM(p.lat, p.lon, m.lat, m.lon), b = IF.bearingTo(p.lat, p.lon, m.lat, m.lon);
    const steer = p.hdg != null && p.kn > 1 ? ((b - p.hdg + 540) % 360) - 180 : null;
    return { d, b, steer };
  }
  function mobHud() {
    const m = S.mob; if (!m) return '';
    const ago = IF.fmtDur(Date.now() - m.t), mi = mobInfo(), dr = mobDrift();
    let main;
    if (m.lat == null) main = '<div class="mobrow">Waiting for GPS fix…</div>';
    else if (!mi) main = `<div class="mobrow">Turn GPS on to steer back</div>`;
    else {
      const st = mi.steer == null ? '' : Math.abs(mi.steer) < 10 ? '<b>▲ on course</b>' : mi.steer < 0 ? `<b>◀ ${Math.round(-mi.steer)}°</b>` : `<b>${Math.round(mi.steer)}° ▶</b>`;
      main = mi.d < 20 ? '<div class="mobrow"><b class="big">At the MOB position</b></div>'
        : `<div class="mobrow"><b class="big">${fmtNm(mi.d)}</b><b>${Math.round(mi.b)}° ${IF.compass(mi.b)}</b>${st}</div>`;
    }
    return `<div class="mobcard" id="mobCard"><div class="mobh">MAN OVERBOARD <span>${ago} ago</span></div>${main}
      ${m.lat != null ? `<div class="mobpos">${IF.fmtDDM(m.lat, m.lon)}${m.late ? ` <i>(marked ${m.late} s late)</i>` : ''}</div>` : ''}
      ${dr ? `<div class="mobdrift">Current ${dr.kn.toFixed(1)} kn to ${IF.compass(dr.dir)}: look about ${fmtNm(dr.dist)} ${IF.compass(dr.dir)} of the mark</div>` : ''}
      <div class="mobbtns"><button type="button" id="mobRadio">Radio call</button><button type="button" id="mobShow">Show</button><button type="button" id="mobClear">Clear</button></div></div>`;
  }
  function bindMobHud() {
    const r = $('mobRadio'); if (!r) return;
    r.onclick = mobRadio;
    $('mobShow').onclick = mobFit;
    $('mobClear').onclick = () => openDlg(`<h2>Clear man overboard?</h2><p>Only clear it once the person is back on board, or if MOB was pressed by mistake.</p>
      <div class="dlgacts"><button type="button" class="btn alt" id="mcNo">Keep MOB on</button><button type="button" class="btn red" id="mcYes">Clear MOB</button></div>`, () => {
      $('mcNo').onclick = closeDlg;
      $('mcYes').onclick = () => { closeDlg(); S.mob = null; saveMob(); clearInterval(mobTimer); drawMob(); renderHud(); toast('MOB cleared'); };
    });
  }
  function mobRadio() {
    const m = S.mob;
    const pos = m && m.lat != null ? IF.fmtDDM(m.lat, m.lon).replace(/\s{2,}/, ', ') : '(waiting for GPS)';
    const txt = `MAYDAY, MAYDAY, MAYDAY. This is [boat name], [boat name], [boat name]. MAYDAY [boat name]. Man overboard. Position ${pos} at ${IF.hhmm(IF.fromReal(m.t, off()))} local time. [Number] people on board. Requesting immediate assistance. Over.`;
    openDlg(`<h2>Radio call: VHF channel 16</h2>
      <p class="muted small">If you can't get the person back quickly, call on channel 16 and read this out. Use your boat's name.</p>
      <div class="mobtxt">${esc(txt)}</div>
      <div class="dlgacts"><button type="button" class="btn alt" id="mrCopy">Copy</button><button type="button" class="btn" id="mrOk">Close</button></div>`, () => {
      $('mrOk').onclick = closeDlg;
      $('mrCopy').onclick = () => copyText(txt, 'Radio call copied');
    });
  }
  function drawMob() {
    if (!map) return;
    if (!mobLayer) mobLayer = L.layerGroup().addTo(map);
    mobLayer.clearLayers();
    const m = S.mob, p = S.gps.pos;
    $('btnMob').classList.toggle('on', !!m);
    if (!m || m.lat == null) return;
    const dr = mobDrift();
    if (dr) {
      L.polyline([[m.lat, m.lon], [dr.lat, dr.lon]], { color: '#dc2626', weight: 2, dashArray: '4 6', interactive: false }).addTo(mobLayer);
      L.marker([dr.lat, dr.lon], { interactive: false, icon: L.divIcon({ className: '', iconSize: [22, 22], iconAnchor: [11, 11], html: '<div class="mobdr"></div>' }) }).addTo(mobLayer);
    }
    if (p) {
      L.polyline([[p.lat, p.lon], [m.lat, m.lon]], { color: '#fff', weight: 8, opacity: 0.85, interactive: false }).addTo(mobLayer);
      L.polyline([[p.lat, p.lon], [m.lat, m.lon]], { color: '#dc2626', weight: 4, interactive: false }).addTo(mobLayer);
    }
    L.marker([m.lat, m.lon], { zIndexOffset: 2000, icon: L.divIcon({ className: '', iconSize: [44, 44], iconAnchor: [22, 22], html: '<div class="mobmk"><span>MOB</span></div>' }) })
      .on('click', mobFit).addTo(mobLayer);
  }

  // ----------------------------------------------------------------- strikes
  function logStrike() {
    if (!S.trip) return;
    if (!OTA.requirePro('The STRIKE button')) return;
    let p = S.gps.pos && Date.now() - S.gps.pos.t < 60000 ? S.gps.pos : null;
    const last = S.trip.pts[S.trip.pts.length - 1];
    if (!p && last && Date.now() - last[2] < 120000) p = { lat: last[0], lon: last[1], kn: last[3] || 0, hdg: null };
    if (!p) { toast('No GPS position yet. Wait for the GPS, then press Strike again.', true); return; }
    const t = now(), n = S.strikes.filter(k => k.tripId === S.trip.id).length + 1;
    const k = { id: newId('strike'), regionId: R().id, tripId: S.trip.id, n, t, lat: +p.lat.toFixed(6), lon: +p.lon.toFixed(6),
      kn: p.kn != null ? +p.kn.toFixed(1) : null, hdg: p.hdg != null ? Math.round(p.hdg) : null,
      depth: S.bathy ? IF.depthAt(S.bathy, p.lat, p.lon) : null };
    try { k.cond = snapshot(t); } catch (e) { /* ignore */ }
    S.strikes.unshift(k); saveStrikes();
    try { navigator.vibrate && navigator.vibrate([120, 80, 120]); } catch (e) { /* ignore */ }
    toast(`⚡ Strike ${n} saved`, true);
    renderMap();
  }
  function strikeDialog(k) {
    const d = k.depth != null ? Math.round(k.depth) + ' m deep' : '';
    openDlg(`<h2>⚡ Strike ${k.n || ''}</h2>
      <p>${IF.dateTimeLabel(k.t)}${k.kn != null ? ' · ' + k.kn.toFixed(1) + ' kn' : ''}${k.hdg != null ? ' heading ' + IF.compass(k.hdg) : ''}${d ? ' · ' + d : ''}</p>
      <p class="muted small">${k.lat.toFixed(5)}, ${k.lon.toFixed(5)}</p>
      <div class="dlgacts"><button type="button" class="btn alt" id="kDel">Delete</button><button type="button" class="btn alt" id="kMark">Save as spot</button><button type="button" class="btn alt" id="kGo">🧭 Go to</button><button type="button" class="btn" id="kFish">🐟 Log the fish</button></div>`, () => {
      $('kGo').onclick = () => { closeDlg(); startNav(k.lat, k.lon, 'Strike ' + (k.n || '')); };
      $('kFish').onclick = () => { closeDlg(); catchDialog(k); };
      $('kMark').onclick = () => { closeDlg(); markDialog(null, k.lat, k.lon, 'hotspot'); };
      $('kDel').onclick = () => { closeDlg(); confirmDlg('Delete this strike?', () => { S.strikes = S.strikes.filter(x => x.id !== k.id); saveStrikes(); renderMap(); }); };
    });
  }

  // ------------------------------------------------------------------- trips
  function startTrip() {
    startGps();
    S.trip = { id: newId('trip'), regionId: R().id, start: now(), startReal: Date.now(), dist: 0, max: 0, pts: [] };
    S.viewTrip = null; S.follow = true;
    if (S.gps.pos) S.trip.pts.push([S.gps.pos.lat, S.gps.pos.lon, Date.now(), S.gps.pos.kn]);
    renderMap(); toast('Trip started. Keep the app open on screen.', true);
  }
  async function stopTrip() {
    const t = S.trip; if (!t) return;
    S.trip = null;
    await finishTrip(t);
    renderMap();
  }
  async function finishTrip(t) {
    t.end = IF.fromReal(t.pts.length ? t.pts[t.pts.length - 1][2] : Date.now(), off());
    if (t.pts.length >= 2) {
      await idb.set('trip_' + t.id, t.pts);
      S.trips.unshift({ id: t.id, regionId: t.regionId, start: t.start, end: t.end, dist: t.dist, max: t.max, n: t.pts.length });
      saveTrips();
      toast(`Trip saved: ${(t.dist / 1852).toFixed(1)} nm`, true);
    }
    await idb.del('current_trip');
  }
  async function viewTrip(id) {
    const t = S.trips.find(x => x.id === id); if (!t) return;
    const pts = await idb.get('trip_' + id);
    S.viewTrip = Object.assign({}, t, { pts: pts || [] });
    S.follow = false; show('map');
    if (S.viewTrip.pts.length > 1) map.fitBounds(S.viewTrip.pts.map(p => [p[0], p[1]]), { padding: [30, 30] });
  }

  // ------------------------------------------------------------------ dialog
  const dlg = $('dlg'), dform = $('dlgForm');
  dform.addEventListener('submit', e => e.preventDefault());
  function openDlg(html, bind) {
    dform.innerHTML = html;
    bind(dform);
    if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
  }
  const closeDlg = () => { try { dlg.close(); } catch (e) { dlg.removeAttribute('open'); } };

  function markDialog(m, lat, lon, type) {
    const r = R();
    let t = m ? m.type : (type || 'fad');
    openDlg(`<h2>${m ? 'Edit ' + esc(m.name) : 'Add a FAD or mark'}</h2>
      <div class="seg" id="mt">${['fad', 'mark', 'hotspot'].map(x => `<button type="button" data-t="${x}" class="${x === t ? 'on' : ''}">${{ fad: 'FAD', mark: 'Mark', hotspot: 'Hotspot' }[x]}</button>`).join('')}</div>
      <label class="f">Name</label><input type="text" id="mName" value="${esc(m ? m.name : '')}" placeholder="e.g. Panama FAD">
      <label class="f">Latitude</label><input type="text" id="mLat" value="${m ? m.lat.toFixed(5) : lat != null ? lat.toFixed(5) : ''}" placeholder="21 10.800 S  or  -21.18000">
      <label class="f">Longitude</label><input type="text" id="mLon" value="${m ? m.lon.toFixed(5) : lon != null ? lon.toFixed(5) : ''}" placeholder="159 51.000 W  or  -159.85000">
      <label class="f">Strike-zone radius (m)</label><input type="number" id="mRad" value="${Math.round(m ? m.radius : S.settings.defaultRadius)}" inputmode="numeric">
      <label class="f">Notes</label><input type="text" id="mNotes" value="${esc(m ? m.notes : '')}">
      <div class="err" id="mErr"></div>
      <div class="dlgacts">${m ? '<button type="button" class="btn red" id="mDel">Delete</button><button type="button" class="btn alt" id="mGo">🧭 Go to</button>' : ''}
        <button type="button" class="btn alt" id="mCancel">Cancel</button><button type="button" class="btn" id="mSave">Save</button></div>`, f => {
      f.querySelectorAll('#mt button').forEach(b => b.onclick = () => { t = b.dataset.t; f.querySelectorAll('#mt button').forEach(x => x.classList.toggle('on', x === b)); });
      $('mCancel').onclick = closeDlg;
      if (m) $('mGo').onclick = () => { closeDlg(); startNav(m.lat, m.lon, m.name); };
      if (m) $('mDel').onclick = () => {
        S.marks = S.marks.filter(x => x.id !== m.id); S.zones.delete(m.id); saveMarks(); OTA.pushItem('marks', m, true); closeDlg(); refreshAll(); toast(m.name + ' deleted');
      };
      $('mSave').onclick = () => {
        const la = IF.parseCoord($('mLat').value, true, r.clat), lo = IF.parseCoord($('mLon').value, false, r.clon);
        if (la == null || lo == null) { $('mErr').textContent = 'Check the latitude and longitude.'; return; }
        const rad = parseFloat($('mRad').value);
        const rec = {
          id: m ? m.id : newId('mark'), regionId: m ? m.regionId : r.id, type: t,
          name: $('mName').value.trim() || { fad: 'FAD', mark: 'Mark', hotspot: 'Hotspot' }[t],
          lat: la, lon: lo, radius: (rad >= 20 ? rad : S.settings.defaultRadius), notes: $('mNotes').value.trim()
        };
        const i = S.marks.findIndex(x => x.id === rec.id);
        if (i >= 0) S.marks[i] = rec; else S.marks.push(rec);
        saveMarks(); OTA.pushItem('marks', rec); closeDlg(); refreshAll(); toast(rec.name + ' saved', true);
      };
    });
  }

  function snapshot(t) {
    const out = {};
    if (S.cond) {
      const d = S.cond.days.find(x => x.date === IF.dayStart(t));
      const h = d && d.hours.find(x => new Date(x.t).getUTCHours() === new Date(t).getUTCHours());
      if (h) {
        out.Score = String(h.score);
        if (h.wind != null) out.Wind = Math.round(h.wind) + ' kn ' + IF.compass(h.windDir);
        out.Tide = (h.rate > 0.02 ? 'Rising' : h.rate < -0.02 ? 'Falling' : 'Slack') + ' (' + h.rate.toFixed(2) + ' m/h)';
        if (h.sst != null) out['Sea temp'] = h.sst.toFixed(1) + ' °C';
        if (h.cur != null) out.Current = h.cur.toFixed(1) + ' kn ' + IF.compass(h.curDir);
        if (h.swell != null) out.Swell = h.swell.toFixed(1) + ' m';
      }
    }
    const ill = SunCalc.getMoonIllumination(new Date(IF.toReal(t, off())));
    out.Moon = IF.moonPhaseName(ill.phase) + ' ' + Math.round(ill.fraction * 100) + '%';
    if (S.depth != null && S.gps.pos) out.Depth = '~' + Math.round(S.depth) + ' m';
    return out;
  }

  // Full conditions report saved with a catch: the hour before, the hour of, the hour after; sun, moon, tides
  function catchReport(t) {
    if (!S.cond) return null;
    const d = S.cond.days.find(x => x.date === IF.dayStart(t)); if (!d) return null;
    const H = 3600000, h0 = Math.floor(t / H) * H;
    const all = S.cond.days.flatMap(x => x.hours);
    const pick = ['t', 'wind', 'windDir', 'gust', 'press', 'pTrend', 'cloud', 'rain', 'air', 'wave', 'swell', 'swellDir', 'swellP', 'sst', 'cur', 'curDir', 'sea', 'rate', 'score'];
    const hours = [h0 - H, h0, h0 + H].map(x => all.find(h => h.t === x)).filter(Boolean)
      .map(h => Object.fromEntries(pick.filter(k => h[k] != null).map(k => [k, typeof h[k] === 'number' ? +h[k].toFixed(3) : h[k]])));
    if (!hours.length) return null;
    const a = d.astro || {};
    let mi = null; try { mi = IF.moonInfo(IF.toReal(t, off())); } catch (e) { /* ignore */ }
    const near = (S.cond.tides || []).filter(x => Math.abs(x.time - t) <= 14 * H);
    return { v: 1, hours, tides: near.map(x => ({ t: x.time, h: +x.height.toFixed(2), high: x.high })),
      astro: { sunrise: a.sunrise, sunset: a.sunset, moonrise: a.moonrise, moonset: a.moonset, majors: a.majors, minors: a.minors, illum: a.illum, phaseName: a.phaseName },
      moonNext: mi && mi.next ? mi.next.slice(0, 2).map(x => ({ n: x.n, t: IF.fromReal(x.real, off()) })) : null };
  }
  // Plain-language reasons the fish were there, from a saved report
  function biteNotes(c) {
    const r = c.rep, t = c.t, out = []; if (!r) return out;
    const a = r.astro || {}, hm = x => IF.hhmm(x), M = 60000;
    if (a.sunrise && Math.abs(t - a.sunrise) <= 100 * M) out.push(`<b>Dawn bite</b>: sunrise was ${hm(a.sunrise)}.`);
    else if (a.sunset && Math.abs(t - a.sunset) <= 100 * M) out.push(`<b>Dusk bite</b>: sunset was ${hm(a.sunset)}.`);
    const tides = (r.tides || []).slice().sort((x, y) => x.t - y.t);
    const prev = tides.filter(x => x.t <= t).pop(), next = tides.find(x => x.t > t);
    if (prev) out.push(`<b>Tide</b>: ${prev.high ? 'high' : 'low'} tide about ${hm(prev.t)}, so the fish came on the <b>${prev.high ? 'falling' : 'rising'} tide</b>${next ? ` (next ${next.high ? 'high' : 'low'} ${hm(next.t)})` : ''}.`);
    const maj = (a.majors || []).filter(Boolean), mnr = (a.minors || []).filter(Boolean);
    const inMaj = maj.find(x => Math.abs(t - x) <= 75 * M), inMin = mnr.find(x => Math.abs(t - x) <= 45 * M);
    const rng = (x, w) => `${hm(x - w * M)}–${hm(x + w * M)}`;
    if (inMaj) out.push(`<b>Moon</b>: right in the <b>major</b> feeding period (${rng(inMaj, 75)}).`);
    else if (inMin) out.push(`<b>Moon</b>: in a <b>minor</b> feeding period (${rng(inMin, 45)}).`);
    else if (maj.length) { const nm = maj.slice().sort((x, y) => Math.abs(t - x) - Math.abs(t - y))[0]; out.push(`<b>Moon</b>: the major feeding period was ${rng(nm, 75)}, ${nm > t ? 'just after' : 'before'} the bite.`); }
    if (a.illum != null) {
      const nx = (r.moonNext || []).find(x => /Full|New/.test(x.n));
      const days = nx ? Math.round((nx.t - t) / 86400000) : null;
      out.push(`${a.phaseName || 'Moon'}, ${Math.round(a.illum * 100)}% lit${nx && days >= 0 && days <= 7 ? `, ${days === 0 ? 'the day of' : days + ' days before'} the ${nx.n.toLowerCase()}` : ''}.`);
    }
    const h = (r.hours || []).find(x => x.t === Math.floor(t / 3600000) * 3600000) || r.hours[1] || r.hours[0];
    if (h && h.wind != null && c.lat != null) {
      const g = R(), side = IF.bearingTo(g.clat, g.clon, c.lat, c.lon), lee = (h.windDir + 180) % 360, dd = IF.angleDiff(side, lee);
      const sideName = IF.compass(side);
      if (dd <= 60) out.push(`<b>Lee side</b>: a ${Math.round(h.wind)} kn ${IF.compass(h.windDir)} wind put this ${sideName} spot in the shelter of the island.`);
      else if (dd >= 120) out.push(`<b>Windward side</b>: this ${sideName} spot faced the ${Math.round(h.wind)} kn ${IF.compass(h.windDir)} wind.`);
    }
    if (h && h.pTrend != null && Math.abs(h.pTrend) >= 1) out.push(`Pressure was <b>${h.pTrend < 0 ? 'falling' : 'rising'}</b> (${h.pTrend > 0 ? '+' : ''}${h.pTrend.toFixed(1)} hPa in 3 h).`);
    const ss = (r.hours || []).map(x => x.sst).filter(x => x != null);
    if (ss.length > 1) { const dv = Math.max(...ss) - Math.min(...ss); out.push(dv < 0.15 ? `Water temperature steady at ${ss[0].toFixed(1)} °C.` : `Water temperature moving: ${Math.min(...ss).toFixed(1)}–${Math.max(...ss).toFixed(1)} °C.`); }
    return out;
  }
  function catchReportDialog(c) {
    if (!OTA.requirePro('Catch conditions reports')) return;
    const r = c.rep, rows = [];
    let table = '';
    if (r && r.hours && r.hours.length) {
      const hs = r.hours, cell = f => hs.map(h => `<td>${f(h)}</td>`).join('');
      const v = (x, f) => x == null ? '–' : f(x);
      rows.push(['Wind', cell(h => v(h.wind, w => `${Math.round(w)} kn ${IF.compass(h.windDir)}`))]);
      rows.push(['Gusts', cell(h => v(h.gust, g => Math.round(g) + ' kn'))]);
      rows.push(['Pressure', cell(h => v(h.press, p => p.toFixed(1)))]);
      rows.push(['Cloud', cell(h => v(h.cloud, x => Math.round(x) + '%') + (h.rain ? ' 🌧' : ''))]);
      rows.push(['Waves', cell(h => v(h.wave, w => w.toFixed(1) + ' m'))]);
      rows.push(['Swell', cell(h => v(h.swell, w => `${w.toFixed(1)} m ${h.swellDir != null ? IF.compass(h.swellDir) : ''}${h.swellP ? ' ' + Math.round(h.swellP) + ' s' : ''}`))]);
      rows.push(['Water', cell(h => v(h.sst, x => x.toFixed(1) + ' °C'))]);
      rows.push(['Current', cell(h => v(h.cur, x => `${x.toFixed(1)} kn → ${IF.compass(h.curDir)}`))]);
      rows.push(['Tide', cell(h => v(h.sea != null ? h.rate : null, x => x > 0.02 ? 'rising' : x < -0.02 ? 'falling' : 'slack'))]);
      table = `<table class="reptab"><tr><th></th>${hs.map(h => `<th>${IF.hhmm(h.t)}</th>`).join('')}</tr>${rows.filter(([, tds]) => tds.replace(/<td>–<\/td>/g, '').length).map(([k, tds]) => `<tr><th>${k}</th>${tds}</tr>`).join('')}</table>`;
    }
    const notes = biteNotes(c);
    const same = S.catches.filter(x => x.t === c.t && x.species === c.species && x.where === c.where).length;
    openDlg(`<h2>🐟 ${same > 1 ? same + ' × ' : ''}${esc(c.species)}${c.kg ? ' · ' + c.kg + ' kg' + (same > 1 ? ' each' : '') : ''}</h2>
      <p>${IF.dateTimeLabel(c.t)}${c.where ? ' · <b>' + esc(c.where) + '</b>' : ''}</p>
      ${c.lat != null ? `<p class="muted small">${IF.fmtDDM(c.lat, c.lon)}</p>` : ''}
      ${c.lure ? `<p>Lure: ${esc(c.lure)}</p>` : ''}${c.notes ? `<p>Notes: ${esc(c.notes)}</p>` : ''}
      ${notes.length ? `<h3 class="rephd">Why the fish were there</h3><ul class="repnotes">${notes.map(n => `<li>${n}</li>`).join('')}</ul>` : ''}
      ${table ? `<h3 class="rephd">Conditions</h3>${table}<p class="muted small">Forecast-model data for around Rarotonga, not measured on the boat.</p>`
        : `<h3 class="rephd">Conditions</h3>${Object.entries(c.cond || {}).map(([k, x]) => `<div>${esc(k)}: <b>${esc(x)}</b></div>`).join('') || '<p class="muted">No conditions saved.</p>'}`}
      <div class="dlgacts">${c.lat != null ? '<button type="button" class="btn alt" id="rGo">🧭 Go to</button>' : ''}<button type="button" class="btn" id="rClose">Close</button></div>`, () => {
      $('rClose').onclick = closeDlg;
      if (c.lat != null) $('rGo').onclick = () => { closeDlg(); show('map'); startNav(c.lat, c.lon, c.where || c.species); };
    });
  }

  function catchDialog(at) {
    if (at && !at.lat) at = null; // called from a button click
    let sp = IF.SPECIES[0];
    const hasGps = !!(at || S.gps.pos);
    const lures = [...new Set(S.catches.map(c => c.lure).filter(Boolean))].slice(0, 20);
    openDlg(`<h2>Log a catch</h2>
      <div class="seg" id="cs">${IF.SPECIES.map((x, i) => `<button type="button" data-s="${esc(x)}" class="${i ? '' : 'on'}">${esc(x)}</button>`).join('')}</div>
      <div class="row2"><div><label class="f">How many</label><input type="number" id="cN" value="1" min="1" max="50" inputmode="numeric"></div>
      <div><label class="f">Weight each (kg)</label><input type="number" id="cKg" inputmode="decimal" step="0.1" placeholder="optional"></div></div>
      <label class="f">When</label><input type="datetime-local" id="cWhen" value="${new Date(at ? at.t : now()).toISOString().slice(0, 16)}">
      <label class="f">Where</label><select id="cWhere">
        ${at ? '<option value="strike" selected>The strike position</option>' : ''}
        ${!at && S.gps.pos ? '<option value="gps" selected>Here (GPS now)</option>' : ''}
        ${myMarks().map(m => `<option value="m:${esc(m.id)}">${esc(m.name)}</option>`).join('')}
        <option value="none" ${!at && !S.gps.pos ? 'selected' : ''}>Not recorded</option></select>
      <label class="f">Lure / bait</label><input type="text" id="cLure" list="lureList" placeholder="e.g. blue & silver skirt">
      <datalist id="lureList">${lures.map(l => `<option value="${esc(l)}">`).join('')}</datalist>
      <label class="f">Notes</label><input type="text" id="cNotes" placeholder="birds, speed, depth…">
      <div class="dlgacts"><button type="button" class="btn alt" id="cCancel">Cancel</button><button type="button" class="btn" id="cSave">Save catch</button></div>`, f => {
      f.querySelectorAll('#cs button').forEach(b => b.onclick = () => { sp = b.dataset.s; f.querySelectorAll('#cs button').forEach(x => x.classList.toggle('on', x === b)); });
      $('cCancel').onclick = closeDlg;
      $('cSave').onclick = () => {
        const w = $('cWhen').value, tw = w ? Date.parse(w + ':00Z') : NaN;
        const t = isNaN(tw) ? (at ? at.t : now()) : tw;
        const wh = $('cWhere').value;
        let g = null, where = '';
        if (wh === 'strike' && at) g = at;
        else if (wh === 'gps' && S.gps.pos) g = S.gps.pos;
        else if (wh.startsWith('m:')) { const m = S.marks.find(x => x.id === wh.slice(2)); if (m) { g = m; where = m.name; } }
        const kg = parseFloat($('cKg').value), n = Math.max(1, Math.min(50, parseInt($('cN').value, 10) || 1));
        const inTrip = S.trip && t >= S.trip.start;
        const cond = snapshot(t), rep = catchReport(t);
        for (let i = 0; i < n; i++) {
          S.catches.unshift({
            id: newId('catch'), regionId: R().id, species: sp, kg: isNaN(kg) ? null : kg,
            lure: $('cLure').value.trim(), notes: $('cNotes').value.trim(), t, where: where || undefined,
            lat: g ? g.lat : null, lon: g ? g.lon : null, tripId: at ? at.tripId : inTrip ? S.trip.id : null, strikeId: at ? at.id : undefined, cond, rep: rep || undefined
          });
          if (!SIM) OTA.pushItem('catches', S.catches[0]);
        }
        saveCatches(); closeDlg(); refreshAll(); toast(`${n > 1 ? n + ' × ' : ''}${sp} logged`, true);
      };
    });
  }

  // ---------------------------------------------------------- catch insights
  // Looks across the catch log for what the fish had in common (time, tide, moon, water, spot, lure).
  const MOON4 = ph => ph < 0.125 || ph >= 0.875 ? 'New moon' : ph < 0.375 ? 'Waxing (first quarter)' : ph < 0.625 ? 'Full moon' : 'Waning (last quarter)';
  function catchFacts(c) {
    const f = {}, r = R(), real = IF.toReal(c.t, off()), M = 60000;
    f.species = c.species;
    // spot: the named mark, else the nearest mark within 2 km, else open water
    let spot = c.where || null;
    if (!spot && c.lat != null) {
      let best = null;
      myMarks().forEach(m => { const d = IF.distM(c.lat, c.lon, m.lat, m.lon); if (d <= 2000 && (!best || d < best.d)) best = { d, n: m.name }; });
      spot = best ? 'Near ' + best.n : 'Open water';
    }
    f.spot = spot;
    // time of day from the real sunrise / sunset that day
    try {
      const tm = SunCalc.getTimes(new Date(real), r.clat, r.clon);
      const sr = IF.fromReal(tm.sunrise.getTime(), off()), ss = IF.fromReal(tm.sunset.getTime(), off());
      const hr = new Date(c.t).getUTCHours();
      f.time = c.t >= sr - 60 * M && c.t <= sr + 120 * M ? 'Dawn'
        : c.t >= ss - 120 * M && c.t <= ss + 60 * M ? 'Dusk'
        : c.t < sr - 60 * M || c.t > ss + 60 * M ? 'Night'
        : hr < 11 ? 'Morning' : hr < 14 ? 'Midday (11:00–14:00)' : 'Afternoon';
    } catch (e) { /* ignore */ }
    try { f.moon = MOON4(SunCalc.getMoonIllumination(new Date(real)).phase); } catch (e) { /* ignore */ }
    const rep = c.rep, h = rep && rep.hours ? (rep.hours.find(x => x.t === Math.floor(c.t / IF.H) * IF.H) || rep.hours[1] || rep.hours[0]) : null;
    // tide
    if (h && h.rate != null && h.sea != null) f.tide = h.rate > 0.02 ? 'Rising tide' : h.rate < -0.02 ? 'Falling tide' : 'Slack tide';
    else if (c.cond && c.cond.Tide) f.tide = c.cond.Tide.split(' ')[0] + ' tide';
    // solunar
    const a = rep && rep.astro;
    if (a && (a.majors || a.minors)) {
      const inMaj = (a.majors || []).some(x => x && Math.abs(c.t - x) <= 75 * M), inMin = (a.minors || []).some(x => x && Math.abs(c.t - x) <= 45 * M);
      f.solunar = inMaj ? 'Major feeding period' : inMin ? 'Minor feeding period' : 'Outside feeding periods';
    }
    // water temperature, in half-degree steps
    let sst = h && h.sst != null ? h.sst : null;
    if (sst == null && c.cond && c.cond['Sea temp']) sst = parseFloat(c.cond['Sea temp']);
    if (sst != null && !isNaN(sst)) { const lo = Math.floor(sst * 2) / 2; f.water = lo.toFixed(1) + '–' + (lo + 0.5).toFixed(1) + ' °C'; f.sst = sst; }
    // lee or windward side of the island
    if (h && h.wind != null && h.windDir != null && c.lat != null && h.wind >= 5) {
      const dd = IF.angleDiff(IF.bearingTo(r.clat, r.clon, c.lat, c.lon), (h.windDir + 180) % 360);
      f.side = dd <= 60 ? 'Lee side (sheltered)' : dd >= 120 ? 'Windward side' : 'Side-on to the wind';
    }
    if (c.lure) f.lure = c.lure.trim().toLowerCase().replace(/^./, x => x.toUpperCase());
    if (c.strikeId) { const k = S.strikes.find(x => x.id === c.strikeId); if (k && k.kn != null) f.speed = Math.floor(k.kn) + '–' + (Math.floor(k.kn) + 1) + ' kn'; }
    return f;
  }
  const FACTORS = [
    ['time', 'Time of day'], ['tide', 'Tide'], ['moon', 'Moon'], ['solunar', 'Moon feeding periods'],
    ['water', 'Water temperature'], ['side', 'Side of the island'], ['spot', 'Spots'], ['lure', 'Lures'], ['speed', 'Trolling speed at the strike']
  ];
  function tally(facts, k) {
    const m = new Map(); let n = 0;
    facts.forEach(f => { if (f[k]) { m.set(f[k], (m.get(f[k]) || 0) + 1); n++; } });
    return { n, rows: [...m.entries()].sort((a, b) => b[1] - a[1]) };
  }
  /** Today against the user's best: moon, tide at dawn and dusk, water temperature. */
  function todayMatch(best) {
    if (!S.cond) return [];
    const d = S.cond.days.find(x => x.rel === 0); if (!d) return [];
    const out = [], r = R(), M = 60000;
    if (best.moon) { const tm = MOON4(SunCalc.getMoonIllumination(new Date(IF.toReal(d.date + 12 * IF.H, off()))).phase); out.push([tm === best.moon, 'Moon', tm]); }
    if (best.tide) {
      try {
        const tm = SunCalc.getTimes(new Date(IF.toReal(d.date + 12 * IF.H, off())), r.clat, r.clon);
        const at = x => { const h = d.hours.find(q => q.t === Math.floor(x / IF.H) * IF.H); return h && h.sea != null ? (h.rate > 0.02 ? 'Rising tide' : h.rate < -0.02 ? 'Falling tide' : 'Slack tide') : null; };
        const dawn = at(IF.fromReal(tm.sunrise.getTime(), off()) + 30 * M), dusk = at(IF.fromReal(tm.sunset.getTime(), off()) - 60 * M);
        if (dawn) out.push([dawn === best.tide, 'Dawn', dawn.toLowerCase()]);
        if (dusk) out.push([dusk === best.tide, 'Dusk', dusk.toLowerCase()]);
      } catch (e) { /* ignore */ }
    }
    if (best.water) {
      const ss = d.hours.map(h => h.sst).filter(x => x != null);
      if (ss.length) {
        const av = ss.reduce((a, b) => a + b, 0) / ss.length, lo = Math.floor(av * 2) / 2, w = lo.toFixed(1) + '–' + (lo + 0.5).toFixed(1) + ' °C';
        out.push([w === best.water, 'Water', av.toFixed(1) + ' °C']);
      }
    }
    return out;
  }
  function renderInsights(el) {
    if (!pro()) {
      el.innerHTML = `<div class="card locked center"><div class="lockic">🔒</div><h2>Catch insights is a Pro feature</h2>
        <p>See what your fish had in common: time of day, tide, moon, water temperature, spot and lure. Then see how today matches your best days.</p>
        <button class="btn big" id="insUp">${OTA.state.user ? 'Upgrade to Pro' : 'Start ' + (OT_CONFIG.trialDays || 14) + '-day free trial'}</button></div>`;
      $('insUp').onclick = () => OTA.requirePro('Catch insights');
      return;
    }
    const all = myCatches(), spp = [...new Set(all.map(c => c.species))];
    if (S.insSp && !spp.includes(S.insSp)) S.insSp = null;
    const cs = S.insSp ? all.filter(c => c.species === S.insSp) : all;
    if (all.length < 3) {
      el.innerHTML = `<div class="card center"><h2>Catch insights</h2><p class="muted">Log at least 3 fish to see what they have in common. You have ${all.length} so far.</p>
        <p class="muted small">Log each fish as soon as you can. Then the app can save the tide, moon, wind and water temperature for that moment.</p></div>`;
      return;
    }
    const facts = cs.map(catchFacts);
    const kg = cs.reduce((a, c) => a + (c.kg || 0), 0), days = new Set(cs.map(c => IF.dayStart(c.t))).size;
    const big = cs.filter(c => c.kg).sort((a, b) => b.kg - a.kg)[0];
    const best = {}, cards = [];
    FACTORS.forEach(([k, label]) => {
      const t = tally(facts, k); if (!t.n) return;
      if (t.rows[0][1] >= 2 && (t.rows.length === 1 || t.rows[0][1] > t.rows[1][1])) best[k] = t.rows[0][0];
      const max = t.rows[0][1];
      cards.push(`<div class="card ins"><h2>${label}</h2>${t.rows.slice(0, 5).map(([v, n]) => `<div class="insrow${best[k] === v ? ' top' : ''}">
        <span class="insl">${esc(v)}</span><span class="insbar"><i style="width:${Math.max(4, Math.round(n / max * 100))}%"></i></span><span class="insn">${n}</span></div>`).join('')}
        ${k === 'time' ? '<p class="muted small">Dawn: first light to 2 h after sunrise. Dusk: 2 h before sunset to dark.</p>' : ''}
        ${t.n < cs.length ? `<p class="muted small">${cs.length - t.n} of ${cs.length} fish have no ${label.toLowerCase()} saved.</p>` : ''}</div>`);
    });
    const order = ['time', 'tide', 'moon', 'water', 'spot', 'lure'];
    const sumLbl = { time: x => x, tide: x => x, moon: x => x, water: x => x + ' water', spot: x => x, lure: x => 'Lure: ' + x };
    const summary = order.filter(k => best[k]).map(k => `<li>${esc(sumLbl[k](best[k]))}</li>`).join('');
    const tm = todayMatch(best);
    const hits = tm.filter(x => x[0]).length;
    el.innerHTML = `<div class="chips insf"><button class="${S.insSp ? '' : 'on'}" data-sp="">All fish</button>${spp.map(s => `<button class="${S.insSp === s ? 'on' : ''}" data-sp="${esc(s)}">${esc(s)}</button>`).join('')}</div>
      <div class="card"><h2>${esc(S.insSp || 'All fish')}</h2><div class="insstats">
        <div><b>${cs.length}</b><span>fish</span></div><div><b>${days}</b><span>days with fish</span></div>
        <div><b>${kg ? Math.round(kg) : '–'}</b><span>kg total</span></div><div><b>${big ? big.kg : '–'}</b><span>kg biggest</span></div></div>
        ${summary ? `<h3 class="rephd">Most of your fish came at</h3><ul class="repnotes">${summary}</ul>` : '<p class="muted small">No clear pattern yet. It shows up as you log more fish.</p>'}
        ${cs.length < 10 ? '<p class="muted small">Early days: patterns firm up after about 10 fish.</p>' : ''}</div>
      ${tm.length ? `<div class="card"><h2>Today vs your best days</h2><p class="small"><b>${hits} of ${tm.length}</b> match what worked before.</p>
        ${tm.map(([ok, k, v]) => `<div class="insmatch ${ok ? 'ok' : 'no'}"><b>${ok ? '✓' : '✗'}</b> ${k}: ${esc(v)}${ok ? '' : ` <span class="muted">(best: ${esc(k === 'Water' ? best.water : k === 'Moon' ? best.moon : best.tide.toLowerCase())})</span>`}</div>`).join('')}</div>` : ''}
      ${cards.join('')}
      <p class="muted small center pad">Based on your own catch log and model data (tides, water temperature, wind). Patterns from a few fish can be chance.</p>`;
    el.querySelectorAll('[data-sp]').forEach(b => b.onclick = () => { S.insSp = b.dataset.sp || null; renderLog(); });
  }

  // ------------------------------------------------ birds & bait sightings
  // One tap marks birds working or bait on the sounder; the spot picks learn from them.
  const BIRD_SVG = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 10.5c2.6-3 5.6-3 9 1 3.4-4 6.4-4 9-1"/><path d="M4 18c2.6 1 5.2 1 8 0s5.4-1 8 0"/></svg>';
  S.bait = ls.get('if_bait', []);
  let baitLayer = null;
  const baitOn = () => (S.settings.layers || {}).bait !== false;
  const saveBait = () => ls.set('if_bait', S.bait.slice(0, 500));
  function addBait(lat, lon) {
    const it = { id: 'b' + Date.now().toString(36), regionId: R().id, t: Date.now(), lat: +lat.toFixed(5), lon: +lon.toFixed(5) };
    S.bait.unshift(it); saveBait();
    spotsCache = null; drawBait();
    if (S.view === 'map' && map) drawPlan(plan());
    toast('Birds / bait marked. The best spots now take it into account.', true);
  }
  function pressBait() {
    const p = S.gps.pos && Date.now() - S.gps.pos.t < 60000 ? S.gps.pos : null;
    if (p) { addBait(p.lat, p.lon); return; }
    if (!S.gps.on) startGps();
    toast('Waiting for GPS. Tap again once your position shows, or press and hold the map to mark a spot.', true);
  }
  const baitInputs = () => S.bait.filter(b => b.regionId === R().id).map(b => ({ lat: b.lat, lon: b.lon, ageH: (Date.now() - b.t) / IF.H }));
  function drawBait() {
    if (!map) return;
    if (!baitLayer) baitLayer = L.layerGroup().addTo(map);
    baitLayer.clearLayers();
    if (!baitOn()) return;
    S.bait.filter(b => b.regionId === R().id && Date.now() - b.t < 3 * 24 * IF.H).forEach(b => {
      const age = (Date.now() - b.t) / IF.H;
      L.marker([b.lat, b.lon], { opacity: age < 6 ? 1 : age < 24 ? 0.7 : 0.45,
        icon: L.divIcon({ className: '', iconSize: [30, 30], iconAnchor: [15, 15], html: `<div class="baitmk">${BIRD_SVG}</div>` }) })
        .on('click', () => baitDialog(b)).addTo(baitLayer);
    });
  }
  function baitDialog(b) {
    openDlg(`<h2>Birds / bait</h2><p>Seen ${IF.fmtDur(Date.now() - b.t)} ago</p><p class="muted small">${IF.fmtDDM(b.lat, b.lon)}</p>
      <div class="dlgacts"><button type="button" class="btn alt" id="bDel">Delete</button><button type="button" class="btn" id="bOk">Close</button></div>`, () => {
      $('bOk').onclick = closeDlg;
      $('bDel').onclick = () => { S.bait = S.bait.filter(x => x.id !== b.id); saveBait(); spotsCache = null; closeDlg(); drawBait(); if (map) drawPlan(plan()); };
    });
  }

  // ------------------------------------------------ chlorophyll (plankton = bait water)
  // NOAA VIIRS satellite chlorophyll, gap-filled, 9 km, daily. From the site's daily copy, else straight from NOAA.
  let chlLayer = null;
  const chlOn = () => !!(S.settings.layers || {}).chl;
  const chlFresh = x => !!(x && x.date && Date.now() - Date.parse(x.date) < 10 * 24 * IF.H && x.lats && x.chl);
  async function fetchChlNoaa() {
    const r = R(), S_ = (r.latMin - 0.35).toFixed(2), N_ = (r.latMax + 0.35).toFixed(2), W_ = (r.lonMin - 0.35).toFixed(2), E_ = (r.lonMax + 0.35).toFixed(2);
    const base = 'https://coastwatch.pfeg.noaa.gov/erddap/griddap/nesdisVHNnoaaSNPPnoaa20NRTchlaGapfilledDaily.json?chlor_a';
    for (const la of [`(${N_}):1:(${S_})`, `(${S_}):1:(${N_})`]) {
      const ctl = new AbortController(), tm = setTimeout(() => ctl.abort(), 30000);
      try {
        const res = await fetch(`${base}%5B(last-4):1:(last)%5D%5B(0.0)%5D%5B${la}%5D%5B(${W_}):1:(${E_})%5D`, { signal: ctl.signal });
        clearTimeout(tm); if (!res.ok) continue;
        const j = await res.json(), c = j.table.columnNames, rows = j.table.rows;
        const it = c.indexOf('time'), ila = c.indexOf('latitude'), ilo = c.indexOf('longitude'), iv = c.indexOf('chlor_a');
        const times = [...new Set(rows.map(x => x[it]))].sort();
        const lats = [...new Set(rows.map(x => +x[ila].toFixed(4)))].sort((a, b) => b - a), lons = [...new Set(rows.map(x => +x[ilo].toFixed(4)))].sort((a, b) => a - b);
        const chl = new Array(lats.length * lons.length).fill(null);
        rows.slice().sort((a, b) => a[it] < b[it] ? -1 : 1).forEach(x => { // newest value per cell fills cloud gaps
          if (x[iv] != null && x[iv] > 0) chl[lats.indexOf(+x[ila].toFixed(4)) * lons.length + lons.indexOf(+x[ilo].toFixed(4))] = +x[iv].toFixed(4);
        });
        return { v: 1, id: r.id, date: times[times.length - 1].slice(0, 10), lats, lons, chl, src: 'NOAA CoastWatch VIIRS chlorophyll (DINEOF gap-filled)' };
      } catch (e) { clearTimeout(tm); }
    }
    return null;
  }
  async function loadChl(force) {
    const key = 'chl_' + R().id, c = await idb.get(key);
    if (chlFresh(c)) S.chl = c;
    if (!force && c && c.fetchedDay === IF.dayStart(now())) { chlDone(); return; }
    let got = null;
    try { const res = await fetch('data/chl_' + R().id + '.json', { cache: 'no-cache' }); if (res.ok) { const j = await res.json(); if (chlFresh(j)) got = j; } } catch (e) { /* offline */ }
    if ((!got || (S.chl && got.date < S.chl.date)) && navigator.onLine) { const n = await fetchChlNoaa().catch(() => null); if (chlFresh(n) && (!got || n.date > got.date)) got = n; }
    if (got) { got.fetchedDay = IF.dayStart(now()); S.chl = got; try { await idb.set(key, got); } catch (e) { /* ignore */ } }
    chlDone();
  }
  function chlDone() { spotsCache = null; drawChl(); if (map && S.view === 'map' && OTA.isPro()) drawPlan(plan()); if (S.view === 'set') renderSettings(); }
  function drawChl() {
    if (!map) return;
    if (!chlLayer) chlLayer = L.layerGroup().addTo(map);
    chlLayer.clearLayers();
    if (!chlOn() || !OTA.isPro() || !S.chl) return;
    const c = OTS.chlPrep(S.chl); if (!c) return;
    const g = S.chl, dLa = Math.abs(g.lats[0] - (g.lats[1] || g.lats[0] - 0.083)) / 2, dLo = Math.abs((g.lons[1] || g.lons[0] + 0.083) - g.lons[0]) / 2;
    g.lats.forEach((la, i) => g.lons.forEach((lo, j) => {
      const v = g.chl[i * g.lons.length + j]; if (v == null) return;
      const f = Math.max(0, Math.min(1, (Math.log10(v) - c.lo) / c.span));
      const col = `rgb(${Math.round(37 + (22 - 37) * f)},${Math.round(99 + (163 - 99) * f)},${Math.round(235 + (74 - 235) * f)})`;
      L.rectangle([[la - dLa, lo - dLo], [la + dLa, lo + dLo]], { stroke: false, fillColor: col, fillOpacity: 0.18 + 0.32 * f, interactive: false }).addTo(chlLayer);
    }));
  }

  // ---------------------------------------------------------- fish finder
  // Puts the best spots on the map for the chosen fish, with the best times (js/spots.js does the scoring).
  let spotsCache = null;
  function catchInputs() {
    return myCatches().filter(c => c.lat != null).map(c => {
      const f = catchFacts(c);
      return { lat: c.lat, lon: c.lon, t: c.t, real: IF.toReal(c.t, off()), species: c.species, moon: f.moon || null, tide: f.tide || null, time: f.time || null, sst: f.sst != null ? f.sst : null };
    });
  }
  function fishFinder(d) {
    if (!d || !S.cond || !window.OTS) return null;
    const times = OTS.bestTimes(S.cond.days, d);
    let w = d.rel === 0 ? times.find(x => x.end > now()) || null : null;
    if (!w) w = times.slice().sort((a, b) => b.score - a.score)[0] || null;
    const t = w ? w.start + IF.H : d.date + 7 * IF.H;
    const target = 'all'; // general trolling for pelagics: every catch counts, no species choice
    const key = [d.date, t, target, S.bathy ? S.bathy.z.length : 0, S.ocean ? S.ocean.fetched : 0, S.catches.length, S.marks.length, S.strikes.length,
      S.settings.wahooMin, S.settings.wahooMax, S.chart ? 1 : 0, S.chl ? S.chl.date : 0, S.bait.length, Math.floor(Date.now() / (30 * 60000))].join('|');
    if (spotsCache && spotsCache.key === key) return spotsCache.v;
    const res = OTS.findSpots({
      r: R(), day: d, days: S.cond.days, t, bathy: S.bathy, ocean: S.ocean ? IF.oceanAt(S.ocean, t) : null,
      marks: myMarks(), catches: catchInputs(), strikes: S.strikes.filter(k => !k.regionId || k.regionId === R().id),
      settings: S.settings, target, labels: S.chart ? S.chart.labels : [], timeBucket: catchFacts({ t }).time || null,
      chl: chlFresh(S.chl) ? S.chl : null, sightings: baitInputs()
    });
    const v = Object.assign(res, { times, w, t, target });
    spotsCache = { key, v };
    return v;
  }
  const RANK = ['Best troll area', 'Good troll area', 'Also good'];
  const spotTag = n => `<i class="gsw r${n}"></i>`;
  function spotSheet(p, ff) {
    const w = ff.w, fromMe = S.gps.pos ? ` · ${fmtNm(IF.distM(S.gps.pos.lat, S.gps.pos.lon, p.lat, p.lon))} ${IF.compass(IF.bearingTo(S.gps.pos.lat, S.gps.pos.lon, p.lat, p.lon))} of you` : '';
    openDlg(`<h2>${spotTag(p.n)} ${esc(p.name)}</h2>
      <p><b>${RANK[p.n - 1]} today</b> · ${IF.scoreLabel(p.score)}${w ? `<br>Best time <b>${IF.hhmm(w.start)}–${IF.hhmm(w.end)}</b>` : ''}</p>
      <h3 class="rephd">Why here</h3><ul class="repnotes">${p.why.map(x => `<li>${esc(x)}</li>`).join('') || '<li>Best of the water around the island right now</li>'}</ul>
      ${p.against.length ? `<ul class="repnotes against">${p.against.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
      <h3 class="rephd">How to fish it</h3><p class="small">${esc(trollArea(p).how)}</p>
      ${w ? `<h3 class="rephd">Why then</h3><ul class="repnotes">${w.why.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
      <p class="muted small">${IF.fmtDDM(p.lat, p.lon)}${p.depth != null ? ` · about ${Math.round(p.depth)} m deep` : ''}${fromMe}</p>
      <div class="dlgacts"><button type="button" class="btn alt" id="spCopy">Copy position</button><button type="button" class="btn" id="spGo">🧭 Go to</button></div>
      <button type="button" class="ghost" id="spClose">Close</button>`, () => {
      $('spClose').onclick = closeDlg;
      $('spCopy').onclick = () => copyText(IF.fmtDDM(p.lat, p.lon), 'Position copied');
      $('spGo').onclick = () => { closeDlg(); show('map'); startNav(p.lat, p.lon, p.name); };
    });
  }
  /** Zoom the map so all the spots sit above the plan card. */
  function fitSpots(ff) {
    if (!map || !ff || !ff.spots.length) return;
    S.follow = false;
    const ll = ff.spots.map(p => [p.lat, p.lon]);
    if (S.gps.pos) ll.push([S.gps.pos.lat, S.gps.pos.lon]);
    // the clear area: below the top bar, above the plan card, left of the button column
    const box = map.getContainer().getBoundingClientRect(), card = $('planCard');
    const top = 110, left = 30, right = box.width - 80;
    const cardTop = S.planOpen && card && !card.classList.contains('hidden') ? card.getBoundingClientRect().top - box.top : box.height - 150;
    const bottom = Math.max(top + 120, cardTop - 30);
    const bounds = L.latLngBounds(ll), size = map.getSize();
    const z = Math.min(13, map.getBoundsZoom(bounds, false, L.point(size.x - (right - left), size.y - (bottom - top))));
    const c = map.project(bounds.getCenter(), z), target = L.point((left + right) / 2, (top + bottom) / 2);
    map.setView(map.unproject(c.add(size.divideBy(2)).subtract(target), z), z, { animate: false });
  }
  /** The troll area for a spot: size and how to work it depend on what makes the spot good. */
  function trollArea(p) {
    const st = S.settings, kn = `${st.trollMin}–${st.trollMax} kn`;
    if (p.fad > 0.6) return { r: 1200, how: `Troll the loop round the FAD, about 500 m out, at 6–8 kn for tuna and mahi mahi (${kn} for wahoo). Work the up-current side first.` };
    if (p.wall >= 0.8) return { r: 2000, how: `Troll along the wall, keeping in 300–400 m of water, at ${kn} with a wire trace.` };
    if (p.halo >= 0.7) return { r: 2500, how: 'Troll along the line and up to 1 km either side of it at 6–9 kn, with bigger lures. The bigger fish usually sit out here, beyond the FAD.' };
    if (p.edge != null && p.edge >= 0.45) return { r: 2200, how: 'Troll along the edge at 6–9 kn, crossing it back and forth. Watch for birds, weed lines and colour changes.' };
    return { r: 2000, how: 'Troll along the line and up to 1 km either side of it at 6–9 kn. Watch for birds and bait on the sounder.' };
  }
  /** The troll line for a spot: a loop round a FAD, or a line along the wall / at the same distance offshore. */
  function trollPath(p) {
    const r = R(), st = S.settings;
    if (p.fad > 0.6 && p.fadM) { const pts = []; for (let a = 0; a <= 360; a += 10) pts.push(movePt(p.fadM.lat, p.fadM.lon, a, 500)); return pts; }
    const dc = IF.distM(r.clat, r.clon, p.lat, p.lon), b0 = IF.bearingFrom(r.clat, r.clon, p.lat, p.lon);
    const onWall = p.wall >= 0.8 && S.bathy, mid = ((st.wahooMin || 300) + (st.wahooMax || 400)) / 2;
    const half = (onWall ? 2500 : 2000) / dc * 180 / Math.PI, pts = [];
    for (let k = -12; k <= 12; k++) {
      const b = b0 + half * k / 12;
      let q = movePt(r.clat, r.clon, b, dc);
      if (onWall) { // follow the wall: along this bearing, find the water closest to the middle of the wahoo band
        let best = null;
        for (let d = dc - 1500; d <= dc + 1500; d += 100) {
          const c = movePt(r.clat, r.clon, b, d), z = IF.depthAt(S.bathy, c[0], c[1]);
          if (z != null && z > 60 && (!best || Math.abs(z - mid) < best.e)) best = { e: Math.abs(z - mid), c };
        }
        if (best && best.e < 120) q = best.c; else continue;
      }
      if (S.bathy) { const z = IF.depthAt(S.bathy, q[0], q[1]); if (z != null && z < 60) continue; }
      pts.push(q);
    }
    return pts.length > 1 ? pts : null;
  }
  function drawSpots(ff) {
    if (!ff || !trollOn()) return;
    ff.spots.forEach(p => {
      const ln = trollPath(p); if (!ln) return;
      // same look as the other troll lines: green dashes on a white edge
      L.polyline(ln, { color: '#ffffff', weight: 8, opacity: 0.7, dashArray: '12 10', interactive: false }).addTo(planLayer);
      L.polyline(ln, { color: '#16a34a', weight: 5, opacity: 1, dashArray: '12 10', interactive: false }).addTo(planLayer);
      L.polyline(ln, { color: '#000', weight: 22, opacity: 0 }).on('click', () => spotSheet(p, ff)).addTo(planLayer); // easy to tap
    });
  }
  function spotsHtml(ff, cls) {
    if (!ff) return '';
    const times = ff.times.map(x => `<span class="ptime${x === ff.w ? ' on' : ''}">${IF.hhmm(x.start)}–${IF.hhmm(x.end)}</span>`).join(' and ');
    const list = ff.spots.map(p => `<button type="button" class="pspot" data-n="${p.n}">${spotTag(p.n)}<span>${esc(p.name)}</span><em>${RANK[p.n - 1]}</em></button>`).join('');
    const gaps = [];
    if (!ff.hasDepth) gaps.push('depth map');
    if (!ff.hasOcean) gaps.push('currents and water temperature');
    if (!ff.hasChl && S.chlTried) gaps.push('satellite chlorophyll');
    return `<div class="${cls}"><div class="prow2">Best times: ${times || '–'}</div>${list || '<div class="prow2 muted">No spots yet: waiting for data.</div>'}
      ${gaps.length ? `<div class="prow2 muted small">Still loading: ${gaps.join(', ')}. Spots get sharper once they are in.</div>` : ''}
      ${!ff.catchesUsed ? '<div class="prow2 muted small">Log your catches with GPS and the spots learn from them.</div>' : ''}</div>`;
  }
  function bindSpotList(root, ff) {
    root.querySelectorAll('.pspot').forEach(b => b.onclick = () => {
      const p = ff.spots[+b.dataset.n - 1]; if (!p) return;
      if (S.view !== 'map') show('map');
      fitSpots(ff);
      spotSheet(p, ff);
    });
  }
  /** "Where and when to fish" card at the top of the Conditions day page. */
  function fishCardHtml(d) {
    if (!pro()) return '';
    const ff = fishFinder(d); if (!ff) return '';
    return `<div class="card fishcard"><h2>Where and when to troll</h2>${spotsHtml(ff, 'fcbody')}
      <button type="button" class="btn alt" id="cShowMap">Show spots on the map</button></div>`;
  }
  function bindFishCard(d) {
    if (!$('cShowMap')) return;
    const ff = fishFinder(d); if (ff) bindSpotList($('dayDetail'), ff);
    $('cShowMap').onclick = () => { S.planOpen = true; S.fitSpotsUntil = Date.now() + 20000; S.fitKey = null; show('map'); };
  }

  // -------------------------------------------------------------- log view
  function renderLog() {
    $('tabCatches').classList.toggle('on', S.logTab === 'catches');
    $('tabTrips').classList.toggle('on', S.logTab === 'trips');
    $('tabIns').classList.toggle('on', S.logTab === 'ins');
    $('tabCatches').textContent = `Catches (${myCatches().length})`;
    $('tabTrips').textContent = `Trips (${myTrips().length})`;
    const el = $('logList');
    if (S.logTab === 'ins') { renderInsights(el); return; }
    if (S.logTab === 'catches') {
      const cs = myCatches();
      el.innerHTML = cs.length ? cs.map(c => `<div class="item"><h3>🐟 ${esc(c.species)}${c.kg ? ' · ' + c.kg + ' kg' : ''}</h3>
        <p>${IF.dateTimeLabel(c.t)}${c.where ? ' · ' + esc(c.where) : ''}${c.lure ? ' · ' + esc(c.lure) : ''}</p>
        <div class="acts"><button class="ghost" data-rep="${c.id}">Conditions report${pro() ? '' : ' 🔒'}</button><button class="ghost danger" data-del="${c.id}">Delete</button></div></div>`).join('')
        : '<p class="muted center pad">No catches yet. Log every fish. The app saves the time, spot, tide, moon, wind and sea temperature, so over time you can see what really works.</p>';
      el.querySelectorAll('[data-rep]').forEach(b => b.onclick = () => { const c = S.catches.find(x => x.id === b.dataset.rep); if (c) catchReportDialog(c); });
      el.querySelectorAll('[data-del]').forEach(b => b.onclick = () => confirmDlg('Delete this catch?', () => {
        OTA.pushItem('catches', { id: b.dataset.del }, true);
        S.catches = S.catches.filter(x => x.id !== b.dataset.del); saveCatches(); refreshAll();
      }));
    } else {
      const ts = myTrips();
      el.innerHTML = ts.length ? ts.map(t => {
        const n = S.catches.filter(c => c.tripId === t.id).length, ns = S.strikes.filter(k => k.tripId === t.id).length;
        return `<div class="item"><h3>${IF.dateTimeLabel(t.start)}</h3>
        <p>${IF.fmtDur(t.end - t.start)} h · ${(t.dist / 1852).toFixed(1)} nm · max ${t.max.toFixed(1)} kn · ${ns} strikes · ${n} fish</p>
        <div class="acts"><button class="ghost" data-view="${t.id}">Show on map</button><button class="ghost danger" data-del="${t.id}">Delete</button></div></div>`;
      }).join('') : '<p class="muted center pad">No trips yet. Press ▶ Start trip on the Map tab when you leave the harbour.</p>';
      el.querySelectorAll('[data-view]').forEach(b => b.onclick = () => viewTrip(b.dataset.view));
      el.querySelectorAll('[data-del]').forEach(b => b.onclick = () => confirmDlg('Delete this trip track?', () => {
        S.trips = S.trips.filter(x => x.id !== b.dataset.del); saveTrips(); idb.del('trip_' + b.dataset.del); refreshAll();
      }));
    }
  }
  function confirmDlg(q, yes, yesLabel) {
    openDlg(`<h2>${esc(q)}</h2><div class="dlgacts"><button type="button" class="btn alt" id="qNo">Cancel</button><button type="button" class="btn red" id="qYes">${esc(yesLabel || 'Delete')}</button></div>`, () => {
      $('qNo').onclick = closeDlg; $('qYes').onclick = () => { closeDlg(); yes(); };
    });
  }
  async function copyText(txt, msg) {
    try { await navigator.clipboard.writeText(txt); toast(msg, true); }
    catch (e) {
      openDlg(`<h2>Copy this</h2><textarea id="cpy" rows="10">${esc(txt)}</textarea><div class="dlgacts"><button type="button" class="btn" id="cpyOk">Done</button></div>`, () => {
        $('cpyOk').onclick = closeDlg; setTimeout(() => $('cpy').select(), 50);
      });
    }
  }
  $('tabCatches').onclick = () => { S.logTab = 'catches'; renderLog(); };
  $('tabTrips').onclick = () => { S.logTab = 'trips'; renderLog(); };
  $('tabIns').onclick = () => { S.logTab = 'ins'; renderLog(); };
  $('btnCsv').onclick = () => copyText(IF.csv(myCatches()), 'Catches copied. Paste them into Excel or an email.');
  $('btnCatchLog').onclick = catchDialog;

  // --------------------------------------------------------------- settings
  function renderSettings() {
    const s = S.settings, ms = myMarks();
    const b = S.bathy ? IF.bathyGeom(S.bathy) : null;
    $('settings').innerHTML = `
    ${S.installEvt ? `<div class="card"><h2>Install the app</h2><p>Put Ora Tautai on your home screen so it opens full screen, like any other app.</p><button class="btn" id="sInstall">Install Ora Tautai</button></div>` : ''}
    <div class="card set"><h2>Ready for offline</h2><p class="muted small">Out of mobile range the app runs on what is saved on this phone. Tap this at home on Wi-Fi before each trip.</p>
      ${offlineRows()}<button class="btn" id="sOffline">Get ready for offline</button></div>
    <div class="card set"><div class="rowbtn"><h2>FADs &amp; marks (${ms.length})</h2><button class="btn" id="sAdd">+ Add by coordinates</button></div>
      <p class="muted small">Type the positions from your chartplotter, or long-press on the map.</p>
      ${ms.map(m => `<div class="mrow"><div><b>${esc(m.name)}</b><br>${{ fad: 'FAD', mark: 'Mark', hotspot: 'Hotspot' }[m.type]} · ${IF.fmtLat(m.lat)}, ${IF.fmtLon(m.lon)} · ${Math.round(m.radius)} m</div><button class="ghost" data-edit="${m.id}">Edit</button></div>`).join('') || '<p class="muted">No marks yet.</p>'}
      <div class="dlgacts"><button class="btn alt" id="sShare">Share marks</button><button class="btn alt" id="sImport">Import marks</button></div></div>
    <div class="card set"><h2>Strike zones</h2>
      <label class="f">Wahoo wall depth (m)</label><div class="range2"><input type="number" id="sWMin" value="${s.wahooMin}"> to <input type="number" id="sWMax" value="${s.wahooMax}"></div>
      <label class="f">Trolling speed target (kn)</label><div class="range2"><input type="number" id="sTMin" value="${s.trollMin}"> to <input type="number" id="sTMax" value="${s.trollMax}"></div>
      <label class="f">Default FAD / mark zone radius (m)</label><input type="number" id="sRad" value="${s.defaultRadius}">
      <label class="toggle">Zone alerts (vibrate + banner)<input type="checkbox" id="sAlerts" ${s.alerts ? 'checked' : ''}></label>
      <label class="toggle">Alert beep<input type="checkbox" id="sBeep" ${s.beep ? 'checked' : ''}></label>
      <label class="toggle">Online street map under the depth chart<input type="checkbox" id="sOnline" ${s.onlineMap ? 'checked' : ''}></label>
      <p class="muted small">With the street map off, or no internet, the app draws its own offline chart of the coast, reef and harbours.</p>
      ${S.gps.on ? '<button class="btn alt" id="sGpsOff">Turn GPS off</button>' : ''}</div>
    <div class="card set"><h2>Data</h2>
      <div class="mrow"><div><b>Conditions</b><br>${S.fetchedAt ? 'Updated ' + new Date(S.fetchedAt).toLocaleString() : 'Not loaded'}</div><button class="ghost" id="sRefresh">Refresh</button></div>
      <div class="mrow"><div><b>Depth map</b><br>${S.bathyLoading ? 'Downloading…' : b ? `Saved on phone (${b.rows}×${b.cols} grid)` : esc(S.bathyErr || 'Not downloaded')}</div><button class="ghost" id="sBathy">Download again</button></div>
      <div class="mrow"><div><b>Backup</b><br>Marks, catches and settings</div><button class="ghost" id="sBackup">Copy backup</button></div>
      <label class="f">Open-Meteo API key (only needed once the app is sold)</label><input type="password" id="sKey" value="${esc(s.omKey)}" placeholder="Leave empty for personal / charter use" autocomplete="off"></div>
    <div class="card center"><img src="icons/badge.png" alt="Ora Tautai" style="width:180px;height:180px"><p class="muted small">Ora Tautai 0.1 · Lean Fibertech<br>
      Weather, swell, currents, sea temperature and tide model: Open-Meteo.com (CC BY 4.0) and its model providers.
      Depth: NOAA SRTM15+ via ERDDAP. Street map: © OpenStreetMap contributors.<br>
      <b>Depths and tides are approximate. Not for navigation.</b> Always use your chartplotter and check Windy before heading out.</p></div>`;
    const num = (id, k) => { $(id).onchange = () => { const v = parseFloat($(id).value); if (!isNaN(v)) { s[k] = v; saveSettings(); if (k.startsWith('wahoo')) renderBathy(); refreshAll(); } }; };
    num('sWMin', 'wahooMin'); num('sWMax', 'wahooMax'); num('sTMin', 'trollMin'); num('sTMax', 'trollMax'); num('sRad', 'defaultRadius');
    $('sAlerts').onchange = e => { s.alerts = e.target.checked; saveSettings(); };
    $('sBeep').onchange = e => { s.beep = e.target.checked; saveSettings(); unlockAudio(); };
    $('sOnline').onchange = e => {
      s.onlineMap = e.target.checked; saveSettings(); renderBathy();
      if (map) { if (s.onlineMap) tiles.addTo(map); else map.removeLayer(tiles); drawBathyLayer(); drawChart(); }
    };
    $('sKey').onchange = e => { s.omKey = e.target.value.trim(); saveSettings(); loadConditions(); };
    $('sAdd').onclick = () => markDialog(null);
    $('sOffline').onclick = getReadyOffline; countTiles();
    $('settings').querySelectorAll('[data-edit]').forEach(x => x.onclick = () => markDialog(S.marks.find(m => m.id === x.dataset.edit)));
    $('sShare').onclick = () => copyText(JSON.stringify({ islandFisherMarks: ms }), 'Marks copied. Send them to your crew, who can use Import marks.');
    $('sImport').onclick = importDialog;
    $('sRefresh').onclick = loadConditions;
    $('sBathy').onclick = () => loadBathy(true);
    $('sBackup').onclick = () => copyText(JSON.stringify({ islandFisherBackup: 1, settings: S.settings, marks: S.marks, catches: S.catches, trips: S.trips }), 'Backup copied. Paste it into an email to yourself.');
    if ($('sGpsOff')) $('sGpsOff').onclick = () => { stopGps(); renderSettings(); };
    if ($('sInstall')) $('sInstall').onclick = async () => { const e = S.installEvt; S.installEvt = null; e.prompt(); await e.userChoice; renderSettings(); };
  }
  function importDialog() {
    openDlg(`<h2>Import marks or a backup</h2><p class="muted small">Paste what a crew member shared, or your backup.</p>
      <textarea id="impTxt" rows="8"></textarea><div class="err" id="impErr"></div>
      <div class="dlgacts"><button type="button" class="btn alt" id="impNo">Cancel</button><button type="button" class="btn" id="impOk">Import</button></div>`, () => {
      $('impNo').onclick = closeDlg;
      $('impOk').onclick = () => {
        try {
          const j = JSON.parse($('impTxt').value);
          const marks = j.islandFisherMarks || j.marks || [];
          let added = 0;
          marks.forEach(m => {
            if (typeof m.lat !== 'number' || typeof m.lon !== 'number') return;
            if (S.marks.some(x => x.id === m.id || (Math.abs(x.lat - m.lat) < 1e-5 && Math.abs(x.lon - m.lon) < 1e-5))) return;
            S.marks.push(Object.assign({ regionId: R().id, type: 'mark', radius: S.settings.defaultRadius, notes: '' }, m)); added++;
          });
          if (j.islandFisherBackup) {
            (j.catches || []).forEach(c => { if (!S.catches.some(x => x.id === c.id)) S.catches.push(c); });
            (j.trips || []).forEach(t => { if (!S.trips.some(x => x.id === t.id)) S.trips.push(t); });
            S.catches.sort((a, b) => b.t - a.t); saveCatches(); saveTrips();
          }
          saveMarks(); closeDlg(); refreshAll(); toast(added + ' marks imported', true);
        } catch (e) { $('impErr').textContent = 'That text could not be read. Paste the whole thing.'; }
      };
    });
  }

  function refreshAll() {
    if (S.view === 'cond') renderCond();
    if (S.view === 'log') renderLog();
    if (S.view === 'set') renderSettings();
    if (map) renderMap();
  }

  // ----------------------------------------------------------------- buttons
  $('btnStrike').onclick = logStrike;
  $('btnMob').onclick = pressMob;
  $('btnBait').innerHTML = BIRD_SVG; $('btnBait').onclick = pressBait;
  $('btnTrip').onclick = () => { if (S.trip) confirmDlg('Stop this trip and save it?', stopTrip, 'Stop trip'); else startTrip(); };
  $('btnCenter').onclick = () => {
    S.follow = true; startGps();
    if (S.gps.pos) map.setView([S.gps.pos.lat, S.gps.pos.lon], Math.max(map.getZoom(), 14));
    else toast('Getting your GPS position…');
  };
  $('btnMark').onclick = () => {
    if (!S.gps.pos) { toast('No GPS position yet. You can also long-press the map to add a mark.'); return; }
    markDialog(null, S.gps.pos.lat, S.gps.pos.lon, 'hotspot');
  };
  $('btnCatchMap').onclick = catchDialog;
  $('btnLayers').onclick = layersDialog;
  $('btnPlan').onclick = () => { S.planOpen = !S.planOpen; S.keyOpen = false; renderMap(); };
  $('btnKey').onclick = () => { S.keyOpen = !S.keyOpen; S.planOpen = false; renderMap(); };

  $('refreshBtn').onclick = loadConditions;
  $('windyBtn').href = R().windy;
  $('regionName').textContent = R().name;

  window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); S.installEvt = e; if (S.view === 'set') renderSettings(); });

  // ------------------------------------------------------- splash / sign-in gate
  // Hand-drawn line icons for the splash page (one stroke style, no emoji)
  const gi = body => `<svg class="gico" viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  const GI = {
    // sun rising over the swell, with a hook for "when to fish"
    when: gi('<path d="M8 30h32"/><path d="M15 30a9 9 0 0 1 18 0"/><path d="M24 12v4M12.5 17.5l2.8 2.8M35.5 17.5l-2.8 2.8M7 24h3M38 24h3"/><path d="M6 37c3 0 3-2 6-2s3 2 6 2 3-2 6-2 3 2 6 2 3-2 6-2 3 2 6 2"/>'),
    // chart pin over a contour line, "where to fish"
    where: gi('<path d="M24 31s-9-8.2-9-15a9 9 0 0 1 18 0c0 6.8-9 15-9 15z"/><circle cx="24" cy="16" r="3.2"/><path d="M6 36c4-3 8-3 12 0s8 3 12 0 8-3 12 0"/><path d="M10 42c3-2 6-2 9 0s6 2 9 0 6-2 9 0"/>'),
    // fish crossing a target ring, "stay on the fish"
    fish: gi('<circle cx="24" cy="24" r="16"/><path d="M24 4v6M24 38v6M4 24h6M38 24h6"/><path d="M14 24c3-4.5 7-6.5 11-6.5 3.2 0 5.8 2.3 7 6.5-1.2 4.2-3.8 6.5-7 6.5-4 0-8-2-11-6.5z"/><path d="M14 24l-3.5-3.5M14 24l-3.5 3.5"/><circle cx="28" cy="22.5" r=".9" fill="currentColor"/>')
  };
  function gate(on, st) {
    let g = $('gate');
    document.body.classList.toggle('gated', !!on);
    if (!on) { if (g) g.remove(); return; }
    if (!g) { g = document.createElement('div'); g.id = 'gate'; document.body.appendChild(g); }
    const waiting = !st.ready, needProfile = st.ready && st.user && !st.profile;
    g.innerHTML = `<div class="gate-in">
      <img src="icons/logo-stacked.png?v=2" alt="Ora Tautai" class="gate-logo">
      <p class="gate-tag">Fish Smarter, ${esc(R().name)}</p>
      <ul class="gate-list">
        <li>${GI.when}<div><b>Know when</b><span>Daily fishing score, bite times, tides and moon</span></div></li>
        <li>${GI.where}<div><b>Know where</b><span>Troll lines on current edges, temperature breaks and the wahoo wall</span></div></li>
        <li>${GI.fish}<div><b>Stay on the fish</b><span>Live GPS, strike-zone alerts, one-tap strikes and a catch log</span></div></li>
      </ul>
      ${waiting ? '<p class="gate-wait">Loading…</p>' : needProfile ? `<button class="btn big" id="gFinish">Finish creating your account</button><button class="ghost" id="gOut">Log out</button>` : `
      <button class="btn google big" id="gGoogle"><svg class="gicon" viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.1H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.6-.4-3.9z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2c-2 1.5-4.5 2.4-7.2 2.4-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.1H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.6-.4-3.9z"/></svg> Continue with Google</button>
      <button class="btn alt big" id="gSignup">Sign up with my mobile number</button>
      <button class="ghost" id="gLogin">Already registered? Log in with mobile</button>`}
      ${st.error ? `<p class="err">${esc(st.error)}</p>` : ''}
      <p class="gate-legal"><a href="legal/terms.html" target="_blank">Terms</a> · <a href="legal/privacy.html" target="_blank">Privacy</a> · Lean Fibertech Ltd</p>
    </div>`;
    const b = id => g.querySelector('#' + id);
    if (b('gGoogle')) b('gGoogle').onclick = () => OTA.googleSignIn();
    if (b('gSignup')) b('gSignup').onclick = () => OTA.showPhone('signup');
    if (b('gLogin')) b('gLogin').onclick = () => OTA.showPhone('login');
    if (b('gFinish')) b('gFinish').onclick = () => OTA.showProfile();
    if (b('gOut')) b('gOut').onclick = () => OTA.logout();
  }

  // ------------------------------------------------------------------ start
  async function start() {
    try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) { /* ignore */ }
    // recover a trip that was running when the app was closed
    if (SIM) {
      const bar = document.createElement('div'); bar.className = 'demobar simbar';
      bar.innerHTML = 'SIMULATION · pretend boat · not saved <a href="?sim=0">Exit</a>';
      document.body.appendChild(bar); document.body.classList.add('demo');
      setTimeout(() => toast('Simulation: press ▶ Start trip on the Map. A pretend boat will troll around the island.', true), 800);
    }
    const cur = await idb.get('current_trip');
    if (cur && cur.pts && cur.pts.length) { await finishTrip(cur); }
    $('acctBtn').onclick = () => show('acct');
    // Everything below the splash page needs a signed-in, registered user
    let booted = false;
    const boot = () => {
      if (booted) return; booted = true;
      renderCond();
      loadConditions();
      loadBathy(false);
      loadChart();
      loadChl().finally(() => { S.chlTried = true; });
      if (S.mob) { startGps(); mobStart(); }
      setInterval(() => { if (S.view === 'cond' && S.cond) renderCond(); }, 5 * 60000);
    };
    OTA.onChange(st => {
      const locked = OTA.enabled && (!st.ready || !st.user || !st.profile);
      gate(locked, st);
      if (locked) return;
      boot();
      if (S.view === 'acct') OTA.renderAccount();
      refreshAll(); if (S.bathy) renderBathy();
    });
    if (OTA.enabled) gate(true, { ready: false });
    OTA.init();
    if ('serviceWorker' in navigator && location.protocol === 'https:') {
      navigator.serviceWorker.register('sw.js').then(reg => {
        // check for a new version each time the app is opened or brought back
        document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => { }); });
      }).catch(() => { /* ignore */ });
      // when a new version takes over, reload once so the new screens appear
      let reloaded = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (reloaded || S.trip) return; reloaded = true; location.reload();
      });
    }
  }
  start();
}
