(() => {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const ITER = 600000;
  const KEY_STORE = 'trip.key.v1';
  const VIEWS = ['plan', 'map', 'eat', 'travel', 'info'];
  let D = null;           // decrypted data
  let tripToday = null;   // key of today's day page while the trip is on, else null
  let currentDay = null;  // selected day key, e.g. "24"
  let currentView = null;
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* private mode */ } },
    del(k) { try { localStorage.removeItem(k); } catch (e) { /* ignore */ } },
  };

  /* ================= vault ================= */
  const b64d = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  const b64e = u => btoa(String.fromCharCode(...u));
  const norm = p => p.toLowerCase().replace(/[^a-z0-9]/g, '');

  async function derive(pass, salt) {
    const km = await crypto.subtle.importKey('raw', new TextEncoder().encode(pass), 'PBKDF2', false, ['deriveBits']);
    return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ITER }, km, 512));
  }
  async function openVault(raw, bits) {
    const iv = raw.slice(16, 32), mac = raw.slice(raw.length - 32), ct = raw.slice(32, raw.length - 32);
    const macKey = await crypto.subtle.importKey('raw', bits.slice(32), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
    const ok = await crypto.subtle.verify('HMAC', macKey, mac, raw.slice(16, raw.length - 32));
    if (!ok) throw new Error('bad passcode');
    const encKey = await crypto.subtle.importKey('raw', bits.slice(0, 32), 'AES-CBC', false, ['decrypt']);
    const pt = await crypto.subtle.decrypt({ name: 'AES-CBC', iv }, encKey, ct);
    return JSON.parse(new TextDecoder().decode(pt));
  }

  async function start() {
    snow.init();
    const raw = b64d($('#vault').textContent.trim());
    const form = $('#lock-form'), input = $('#lock-input'), msg = $('#lock-msg'), btn = $('#lock-btn');
    if (!window.crypto || !crypto.subtle) { msg.textContent = 'This browser cannot open the guide. Try Safari or Chrome.'; return; }

    const tryPass = async pass => {
      const bits = await derive(norm(pass), raw.slice(0, 16));
      const payload = await openVault(raw, bits);
      store.set(KEY_STORE, b64e(bits));
      return payload;
    };

    // 1. passcode in the link (#k=...). Also handled when the link is opened in a tab that already shows the page.
    const LINK = /^#k=([^&]+)(?:&v=(.+))?$/;
    const fromLink = async () => {
      const m = location.hash.match(LINK);
      if (!m) return false;
      history.replaceState(null, '', location.pathname + location.search + (m[2] ? '#' + m[2] : ''));
      if (D) { route(); return true; }
      try { boot(await tryPass(decodeURIComponent(m[1]))); return true; }
      catch (e) { msg.textContent = 'That link\u2019s passcode didn\u2019t work.'; return false; }
    };
    window.addEventListener('hashchange', ev => { if (LINK.test(location.hash)) { ev.stopImmediatePropagation(); fromLink(); } });
    if (await fromLink()) return;
    // 2. remembered key
    const saved = store.get(KEY_STORE, null);
    if (saved) {
      try { return boot(await openVault(raw, b64d(saved))); } catch (e) { store.del(KEY_STORE); }
    }
    // 3. ask
    form.addEventListener('submit', async ev => {
      ev.preventDefault();
      if (!input.value.trim()) return;
      btn.disabled = true; msg.textContent = 'Opening\u2026';
      try { boot(await tryPass(input.value)); }
      catch (e) {
        msg.textContent = 'That passcode didn\u2019t work. Try again.';
        form.classList.remove('shake'); void form.offsetWidth; form.classList.add('shake');
        btn.disabled = false; input.select();
      }
    });
    setTimeout(() => input.focus({ preventScroll: true }), 300);
  }

  /* ================= boot ================= */
  function boot(payload) {
    D = payload.data;
    const app = $('#app');
    app.innerHTML = payload.html;
    document.title = D.title || 'Our trip';
    $('#lock').remove();
    document.body.classList.remove('locked');
    app.hidden = false; $('#tabs').hidden = false;

    initDays(); initChecks(); initEat(); initActions(); res.init();
    updateNow(); setInterval(updateNow, 30000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) { updateNow(); weather.load(); } });
    window.addEventListener('hashchange', route);
    route(true);
    weather.load();
    if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
  }

  /* ================= time ================= */
  function londonNow() {
    const q = new URLSearchParams(location.search).get('now'); // preview: ?now=2026-12-25T11:30
    if (q && /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(q)) return { date: q.slice(0, 10), mins: +q.slice(11, 13) * 60 + +q.slice(14, 16) };
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date());
    const o = {}; parts.forEach(p => { o[p.type] = p.value; });
    return { date: `${o.year}-${o.month}-${o.day}`, mins: (+o.hour % 24) * 60 + +o.minute };
  }
  const toMins = t => +t.slice(0, 2) * 60 + +t.slice(3, 5);
  const dayDiff = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5);

  /* ================= routing ================= */
  function route(first) {
    const [v, arg] = location.hash.replace(/^#/, '').split('/');
    const view = VIEWS.includes(v) ? v : 'plan';
    const changed = view !== currentView;
    currentView = view;
    $$('.view').forEach(s => s.classList.toggle('active', s.dataset.view === view));
    $$('#tabs a').forEach(a => a.classList.toggle('on', a.dataset.tab === view));
    if (view === 'plan') {
      if (arg) selectDay(arg, false);
      else if (first !== true && tripToday) selectDay(tripToday, false); // the Today tab always means today
      dayMap.show(currentDay);
    }
    if (view === 'eat' && arg) selectCity(arg);
    if (view === 'map') mapView.show(arg || currentDay);
    if (first !== true) {
      const bar = $('#daybar');
      const dayTop = tripToday || !bar ? 0 : bar.offsetTop;
      if (view === 'plan' && arg) window.scrollTo(0, dayTop);
      else if (changed) window.scrollTo(0, 0);
    }
  }

  /* ================= days ================= */
  function todayKey() {
    const now = londonNow();
    const d = D.days.find(x => x.date === now.date);
    return d ? d.key : null;
  }
  function initDays() {
    $$('#daychips .chip').forEach(c => c.addEventListener('click', () => selectDay(c.dataset.day, true)));
    tripToday = todayKey();
    applyTripMode();
    selectDay(tripToday || D.days[0].key, false);
  }
  /* While the trip is on, the first screen is today's page rather than the cover. */
  function applyTripMode() {
    document.body.classList.toggle('in-trip', !!tripToday);
    const tab = $('#tabs a[data-tab="plan"] span'); if (tab) tab.textContent = tripToday ? 'Today' : 'Plan';
    const now = $('#now'), bar = $('#daybar'), sec = $('.plan-sec');
    if (now && bar && sec) { if (tripToday) bar.after(now); else sec.before(now); }
    if (tripToday) {
      const i = D.days.findIndex(d => d.key === tripToday), d = D.days[i];
      const k = $('#tb-k'), t = $('#tb-t');
      if (k) k.textContent = `Day ${i + 1} of ${D.days.length} \u00b7 ${d.where}`;
      if (t) t.textContent = d.label;
    }
  }
  function selectDay(key, user) {
    if (!D.days.some(d => d.key === key)) return;
    currentDay = key;
    $$('#daychips .chip').forEach(c => {
      const on = c.dataset.day === key;
      c.classList.toggle('on', on);
      if (on) c.scrollIntoView({ inline: 'center', block: 'nearest', behavior: user ? 'smooth' : 'auto' });
    });
    $$('.day').forEach(p => p.classList.toggle('on', p.dataset.day === key));
    if (user) {
      history.replaceState(null, '', '#plan/' + key);
      const bar = $('#daybar');
      if (tripToday) window.scrollTo({ top: 0, behavior: 'auto' });
      else if (bar && window.scrollY > bar.offsetTop) window.scrollTo({ top: bar.offsetTop, behavior: 'auto' });
    }
    updateNow();
    dayMap.show(key);
  }

  /* ================= now / next ================= */
  function updateNow() {
    if (!D) return;
    const box = $('#now'); if (!box) return;
    const now = londonNow();
    const first = D.days[0], last = D.days[D.days.length - 1];
    const tk = todayKey();
    if (tk !== tripToday) { tripToday = tk; applyTripMode(); if (tk) { selectDay(tk, false); return; } } // midnight rolled over
    box.hidden = !!tripToday && currentDay !== tripToday;
    $$('#daychips .chip').forEach(c => c.classList.toggle('today', D.days.some(d => d.key === c.dataset.day && d.date === now.date)));
    $$('.stop').forEach(s => s.classList.remove('is-now', 'is-past'));

    if (now.date < first.date) {
      const n = dayDiff(now.date, first.date);
      const minsLeft = n * 1440 + toMins(first.stops[0].t) - now.mins;
      const d = Math.floor(minsLeft / 1440), h = Math.floor((minsLeft % 1440) / 60), m = minsLeft % 60;
      box.innerHTML = `<div class="now-k">Countdown</div><div class="now-t">${esc(D.countdownTitle || 'Wheels down in')}</div>
        <div class="count"><div><b>${d}</b><span>${d === 1 ? 'day' : 'days'}</span></div><div><b>${h}</b><span>hours</span></div><div><b>${m}</b><span>min</span></div></div>
        <div class="now-n">${esc(D.countdownNote || '')}</div>`;
      return;
    }
    if (now.date > last.date) {
      box.innerHTML = `<div class="now-k">All done</div><div class="now-t">${esc(D.afterTitle || 'Home again')}</div><div class="now-n">${esc(D.afterNote || '')}</div>`;
      return;
    }
    const day = D.days.find(d => d.date === now.date);
    let cur = null, next = null;
    day.stops.forEach(s => { if (toMins(s.t) <= now.mins) cur = s; else if (!next) next = s; });
    day.stops.forEach(s => {
      const el = document.getElementById(s.id); if (!el) return;
      if (cur && s === cur) el.classList.add('is-now');
      else if (toMins(s.t) < now.mins) el.classList.add('is-past');
    });
    const idx = D.days.indexOf(day) + 1;
    const nextTxt = next ? `Next at <b>${next.t}</b>: ${esc(next.title)}` : 'That\u2019s the last stop today.';
    box.innerHTML = `<div class="now-k">Day ${idx} of ${D.days.length} \u00b7 ${esc(day.label)}</div>
      <div class="now-t">${cur ? esc(cur.title) : 'Good morning'}</div>
      <div class="now-n">${nextTxt}</div>
      <div class="row" style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap">
        <button class="btn sm" data-goto="plan/${day.key}" data-jump="${cur ? cur.id : (next ? next.id : '')}">Jump to it</button>
        <button class="btn sm ghost" data-goto="map/${day.key}">Today on the map</button></div>`;
  }
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  /* ================= weather ================= */
  const WMO = {
    0: ['\u2600\ufe0f', 'Clear'], 1: ['\ud83c\udf24\ufe0f', 'Mostly clear'], 2: ['\u26c5', 'Partly cloudy'], 3: ['\u2601\ufe0f', 'Cloudy'],
    45: ['\ud83c\udf2b\ufe0f', 'Fog'], 48: ['\ud83c\udf2b\ufe0f', 'Freezing fog'],
    51: ['\ud83c\udf26\ufe0f', 'Light drizzle'], 53: ['\ud83c\udf26\ufe0f', 'Drizzle'], 55: ['\ud83c\udf27\ufe0f', 'Heavy drizzle'],
    56: ['\ud83c\udf27\ufe0f', 'Freezing drizzle'], 57: ['\ud83c\udf27\ufe0f', 'Freezing drizzle'],
    61: ['\ud83c\udf27\ufe0f', 'Light rain'], 63: ['\ud83c\udf27\ufe0f', 'Rain'], 65: ['\ud83c\udf27\ufe0f', 'Heavy rain'],
    66: ['\ud83c\udf27\ufe0f', 'Freezing rain'], 67: ['\ud83c\udf27\ufe0f', 'Freezing rain'],
    71: ['\ud83c\udf28\ufe0f', 'Light snow'], 73: ['\ud83c\udf28\ufe0f', 'Snow'], 75: ['\u2744\ufe0f', 'Heavy snow'], 77: ['\ud83c\udf28\ufe0f', 'Snow grains'],
    80: ['\ud83c\udf26\ufe0f', 'Showers'], 81: ['\ud83c\udf27\ufe0f', 'Showers'], 82: ['\u26c8\ufe0f', 'Heavy showers'],
    85: ['\ud83c\udf28\ufe0f', 'Snow showers'], 86: ['\u2744\ufe0f', 'Heavy snow showers'],
    95: ['\u26c8\ufe0f', 'Thunderstorm'], 96: ['\u26c8\ufe0f', 'Thunderstorm'], 99: ['\u26c8\ufe0f', 'Thunderstorm'],
  };
  const wmo = c => WMO[c] || ['\u2601\ufe0f', 'Cloudy'];
  const weather = {
    HOURS: [8, 10, 12, 14, 16, 19],
    async load() {
      if (!D || !D.wx) return;
      const cached = store.get('trip.wx', null);
      if (cached) this.render(cached);
      if (cached && Date.now() - cached.ts < 40 * 60 * 1000) return;
      const keys = Object.keys(D.wx.places);
      const lat = keys.map(k => D.wx.places[k].lat).join(','), lon = keys.map(k => D.wx.places[k].lon).join(',');
      const url = 'https://api.open-meteo.com/v1/forecast?latitude=' + lat + '&longitude=' + lon +
        '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum,wind_gusts_10m_max' +
        '&hourly=temperature_2m,precipitation_probability,weather_code&timezone=Europe%2FLondon' +
        '&start_date=' + D.days[0].date + '&end_date=' + D.days[D.days.length - 1].date;
      try {
        const r = await fetch(url); if (!r.ok) throw new Error('wx ' + r.status);
        let j = await r.json(); if (!Array.isArray(j)) j = [j];
        const out = { ts: Date.now(), places: {} };
        keys.forEach((k, i) => { out.places[k] = { daily: j[i].daily, hourly: j[i].hourly }; });
        store.set('trip.wx', out);
        this.render(out);
      } catch (e) { /* keep the baked-in or cached forecast */ }
    },
    render(w) {
      const stamp = new Date(w.ts).toLocaleString('en-GB', { timeZone: 'Europe/London', weekday: 'short', hour: '2-digit', minute: '2-digit' });
      $$('.wx[data-date]').forEach(el => {
        const p = w.places[el.dataset.place]; if (!p || !p.daily) return;
        const i = p.daily.time.indexOf(el.dataset.date); if (i < 0 || p.daily.temperature_2m_max[i] == null) return;
        const [ic, label] = wmo(p.daily.weather_code[i]);
        const gust = Math.round(p.daily.wind_gusts_10m_max[i]), pop = p.daily.precipitation_probability_max[i], mm = p.daily.precipitation_sum[i];
        const bits = [];
        if (pop != null) bits.push((mm >= 0.2 ? 'Rain/snow ' : 'Chance of rain ') + pop + '%' + (mm >= 0.5 ? ' \u00b7 ' + mm.toFixed(1) + ' mm' : ''));
        bits.push('Gusts ' + gust + ' km/h');
        let hours = '';
        this.HOURS.forEach(h => {
          const hi = p.hourly.time.indexOf(el.dataset.date + 'T' + String(h).padStart(2, '0') + ':00');
          if (hi < 0 || p.hourly.temperature_2m[hi] == null) return;
          const hp = p.hourly.precipitation_probability[hi];
          hours += `<div><span>${h}:00</span><i>${wmo(p.hourly.weather_code[hi])[0]}</i><b>${Math.round(p.hourly.temperature_2m[hi])}\u00b0</b><span class="${hp >= 50 ? 'rain' : ''}">${hp == null ? '' : hp + '%'}</span></div>`;
        });
        el.innerHTML = `<div class="wx-main"><div class="wx-ic">${ic}</div>
          <div class="wx-d"><b>${esc(D.wx.places[el.dataset.place].name)} \u00b7 ${label}</b><span>${bits.join(' \u00b7 ')}</span></div>
          <div class="wx-t">${Math.round(p.daily.temperature_2m_max[i])}\u00b0<small> / ${Math.round(p.daily.temperature_2m_min[i])}\u00b0</small></div></div>
          ${hours ? '<div class="wx-hours">' + hours + '</div>' : ''}
          <div class="wx-foot">Live forecast \u00b7 updated ${stamp}${el.dataset.sun ? ' \u00b7 ' + esc(el.dataset.sun) : ''}</div>`;
        const chip = $(`#daychips .chip[data-day="${el.dataset.daykey}"] i`);
        if (chip && el.dataset.primary) chip.textContent = ic;
      });
    },
  };

  /* ================= checklists ================= */
  function initChecks() {
    const state = store.get('trip.checks', {});
    const paint = () => $$('.progress[data-for]').forEach(bar => {
      const boxes = $$(`.checks[data-list="${bar.dataset.for}"] input[data-key]`);
      const done = boxes.filter(b => b.checked).length;
      bar.firstElementChild.style.width = (boxes.length ? 100 * done / boxes.length : 0) + '%';
      const lbl = $(`[data-count="${bar.dataset.for}"]`); if (lbl) lbl.textContent = `${done} of ${boxes.length} done`;
    });
    $$('.checks input[data-key]').forEach(b => {
      b.checked = !!state[b.dataset.key];
      b.addEventListener('change', () => {
        state[b.dataset.key] = b.checked; store.set('trip.checks', state);
        $$('.checks input[data-key]').forEach(o => { if (o.dataset.key === b.dataset.key) o.checked = b.checked; });
        paint();
      });
    });
    paint();
  }


  /* ================= reservation details =================
     Confirmation numbers and screenshots, kept on this device only. Both are encrypted with a key
     taken from the passcode, so "Lock this phone" hides them too. Nothing here is ever uploaded. */
  const res = {
    key: null, db: null, text: {}, counts: {}, urls: [],
    async init() {
      const boxes = $$('.res[data-res]');
      if (!boxes.length) return;
      try {
        const bits = b64d(store.get(KEY_STORE, ''));
        const seed = new Uint8Array([...bits, ...new TextEncoder().encode('trip-res-v1')]);
        this.key = await crypto.subtle.importKey('raw', await crypto.subtle.digest('SHA-256', seed), 'AES-GCM', false, ['encrypt', 'decrypt']);
        const saved = store.get('trip.res.v1', null);
        if (saved) this.text = JSON.parse(new TextDecoder().decode(await this.dec(b64d(saved.iv), b64d(saved.ct))));
      } catch (e) { this.text = {}; }
      try { this.db = await this.open(); await this.count(); } catch (e) { this.db = null; }
      boxes.forEach(b => this.build(b));
      this.viewer();
    },
    enc(buf) { const iv = crypto.getRandomValues(new Uint8Array(12)); return crypto.subtle.encrypt({ name: 'AES-GCM', iv }, this.key, buf).then(ct => ({ iv, ct })); },
    dec(iv, ct) { return crypto.subtle.decrypt({ name: 'AES-GCM', iv }, this.key, ct); },
    async saveText() {
      if (!this.key) return;
      const { iv, ct } = await this.enc(new TextEncoder().encode(JSON.stringify(this.text)));
      store.set('trip.res.v1', { iv: b64e(iv), ct: b64e(new Uint8Array(ct)) });
    },
    open() {
      return new Promise((ok, no) => {
        const r = indexedDB.open('trip-res', 1);
        r.onupgradeneeded = () => r.result.createObjectStore('shots', { keyPath: 'id', autoIncrement: true }).createIndex('key', 'key');
        r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
      });
    },
    tx(mode, fn) {
      return new Promise((ok, no) => {
        const t = this.db.transaction('shots', mode), out = fn(t.objectStore('shots'));
        t.oncomplete = () => ok(out && out.result); t.onerror = () => no(t.error);
      });
    },
    count() {
      return new Promise(ok => {
        const counts = {}, cur = this.db.transaction('shots').objectStore('shots').index('key').openKeyCursor();
        cur.onsuccess = () => { const c = cur.result; if (c) { counts[c.key] = (counts[c.key] || 0) + 1; c.continue(); } else { this.counts = counts; ok(); } };
        cur.onerror = () => ok();
      });
    },
    summary(k) {
      const t = this.text[k] || {}, n = this.counts[k] || 0, bits = [];
      if (t.code) bits.push('Ref ' + t.code);
      if (n) bits.push(n + (n === 1 ? ' screenshot' : ' screenshots'));
      if (!bits.length && t.note) bits.push('Note saved');
      return bits.length ? '\u2713 ' + bits.join(' \u00b7 ') : '\uff0b Confirmation number or screenshot';
    },
    build(box) {
      const k = box.dataset.res, t = this.text[k] || {};
      box.innerHTML = `<button type="button" class="res-toggle"></button>
        <div class="res-body" hidden>
          <div class="res-f"><span>Confirmation number</span><input type="text" class="res-code" autocomplete="off" autocapitalize="characters" spellcheck="false" inputmode="text"></div>
          <div class="res-f"><span>Note</span><input type="text" class="res-note" autocomplete="off" placeholder="Name on the booking, seats, what to show"></div>
          <div class="res-shots"></div>
          <div class="res-row"><button type="button" class="btn sm ghost res-add">Add screenshot</button><button type="button" class="btn sm ghost res-copy">Copy number</button>
            <input type="file" class="res-file" accept="image/*" multiple hidden></div>
          <p class="res-msg">Saved on this phone only, locked with your passcode. Not uploaded anywhere.</p>
        </div>`;
      const tog = $('.res-toggle', box), body = $('.res-body', box), code = $('.res-code', box), note = $('.res-note', box), file = $('.res-file', box);
      code.value = t.code || ''; note.value = t.note || '';
      tog.textContent = this.summary(k); tog.classList.toggle('has', tog.textContent[0] === '\u2713');
      tog.addEventListener('click', () => { body.hidden = !body.hidden; if (!body.hidden) this.shots(box); });
      const save = () => {
        this.text[k] = { code: code.value.trim(), note: note.value.trim() };
        if (!this.text[k].code && !this.text[k].note) delete this.text[k];
        this.saveText(); this.sync(k, box);
      };
      code.addEventListener('input', save); note.addEventListener('input', save);
      $('.res-copy', box).addEventListener('click', ev => {
        if (!code.value.trim() || !navigator.clipboard) return;
        navigator.clipboard.writeText(code.value.trim()).then(() => { ev.target.textContent = 'Copied'; setTimeout(() => { ev.target.textContent = 'Copy number'; }, 1500); });
      });
      const add = $('.res-add', box);
      if (!this.db || !this.key) { add.disabled = true; add.textContent = 'Screenshots not available in this browser'; }
      add.addEventListener('click', () => file.click());
      file.addEventListener('change', async () => {
        const msg = $('.res-msg', box);
        for (const f of [...file.files]) {
          try { await this.addShot(k, f); } catch (e) { msg.textContent = 'That image could not be saved.'; }
        }
        file.value = ''; await this.count(); this.sync(k); this.shots(box);
      });
    },
    // Refresh every copy of this booking (the day page and the Info page show the same one).
    sync(k, from) {
      $$(`.res[data-res="${k}"]`).forEach(b => {
        const tog = $('.res-toggle', b); tog.textContent = this.summary(k); tog.classList.toggle('has', tog.textContent[0] === '\u2713');
        if (b === from) return;
        const t = this.text[k] || {};
        $('.res-code', b).value = t.code || ''; $('.res-note', b).value = t.note || '';
        if (!$('.res-body', b).hidden) this.shots(b);
      });
    },
    async shrink(f) {
      const img = await new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = URL.createObjectURL(f); });
      const max = 2000, sc = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas'); c.width = Math.round(img.naturalWidth * sc); c.height = Math.round(img.naturalHeight * sc);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(img.src);
      return new Promise(ok => c.toBlob(ok, 'image/jpeg', 0.86));
    },
    async addShot(k, f) {
      const blob = await this.shrink(f);
      const { iv, ct } = await this.enc(await blob.arrayBuffer());
      await this.tx('readwrite', st => st.add({ key: k, iv, ct, t: Date.now() }));
    },
    async shots(box) {
      const k = box.dataset.res, wrap = $('.res-shots', box);
      if (!this.db) { wrap.innerHTML = ''; return; }
      const rows = (await this.tx('readonly', st => st.index('key').getAll(k))) || [];
      wrap.innerHTML = '';
      for (const r of rows) {
        try {
          const url = URL.createObjectURL(new Blob([await this.dec(r.iv, r.ct)], { type: 'image/jpeg' }));
          this.urls.push(url);
          const b = document.createElement('button');
          b.type = 'button'; b.className = 'res-thumb'; b.innerHTML = `<img alt="Saved screenshot" src="${url}">`;
          b.addEventListener('click', () => this.show(url, r.id, k));
          wrap.appendChild(b);
        } catch (e) { /* written with another passcode */ }
      }
    },
    viewer() {
      const v = document.createElement('div');
      v.id = 'shotview'; v.hidden = true;
      v.innerHTML = '<img alt="Screenshot"><div class="sv-bar"><button type="button" class="btn sm" data-sv="close">Close</button><button type="button" class="btn sm ghost" data-sv="del">Delete</button></div>';
      document.body.appendChild(v);
      v.addEventListener('click', async ev => {
        const a = ev.target.closest('[data-sv]');
        if (a && a.dataset.sv === 'del') {
          if (a.dataset.sure) { await this.tx('readwrite', st => st.delete(this.cur.id)); await this.count(); this.sync(this.cur.k); $$(`.res[data-res="${this.cur.k}"]`).forEach(b => { if (!$('.res-body', b).hidden) this.shots(b); }); v.hidden = true; }
          else { a.dataset.sure = '1'; a.textContent = 'Tap again to delete'; }
          return;
        }
        if (a || ev.target === v) v.hidden = true;
      });
    },
    show(url, id, k) {
      const v = $('#shotview'); this.cur = { id, k };
      $('img', v).src = url; const d = $('[data-sv="del"]', v); d.textContent = 'Delete'; delete d.dataset.sure; v.hidden = false;
    },
  };

  /* ================= eat ================= */
  function initEat() {
    $$('#eatchips .chip').forEach(c => c.addEventListener('click', () => { selectCity(c.dataset.city); history.replaceState(null, '', '#eat/' + c.dataset.city); }));
    const now = londonNow();
    const today = D.days.find(d => d.date === now.date);
    selectCity(today ? today.foodCity : D.days[0].foodCity);
  }
  function selectCity(city) {
    if (!$(`.eat-city[data-city="${city}"]`)) return;
    $$('#eatchips .chip').forEach(c => c.classList.toggle('on', c.dataset.city === city));
    $$('.eat-city').forEach(p => p.classList.toggle('on', p.dataset.city === city));
  }

  /* ================= actions ================= */
  function initActions() {
    document.addEventListener('click', ev => {
      const go = ev.target.closest('[data-goto]');
      if (go) {
        ev.preventDefault();
        const target = '#' + go.dataset.goto;
        if (location.hash === target) route(); else location.hash = target;
        const jump = go.dataset.jump;
        if (jump) setTimeout(() => { const el = document.getElementById(jump); if (el) el.scrollIntoView({ block: 'center', behavior: 'smooth' }); }, 120);
        return;
      }
      const act = ev.target.closest('[data-action]');
      if (!act) return;
      const a = act.dataset.action;
      if (a === 'lock') { store.del(KEY_STORE); location.replace(location.pathname); }
      if (a === 'snow') { snow.toggle(); paintSnow(); }
      if (a === 'share') {
        const url = location.origin + location.pathname;
        if (navigator.share) navigator.share({ title: document.title, url }).catch(() => {});
        else if (navigator.clipboard) navigator.clipboard.writeText(url).then(() => { act.textContent = 'Link copied'; });
      }
      if (a === 'locate') mapView.locate();
    });
    paintSnow();
    $$('#tabs a').forEach(a => a.addEventListener('click', () => {
      if (location.hash === '#' + a.dataset.tab || (a.dataset.tab === 'plan' && !location.hash)) { route(); window.scrollTo(0, 0); }
    }));
  }
  function paintSnow() {
    $$('[data-action="snow"]').forEach(b => {
      if (b.dataset.icon) b.classList.toggle('off', !snow.on);
      else b.textContent = snow.on ? '\u2744\ufe0f Snow on' : '\u2744\ufe0f Snow off';
    });
  }

  /* ================= map ================= */
  const mapView = {
    map: null, layer: null, me: null, key: null,
    show(key) {
      if (!window.L) { setTimeout(() => this.show(key), 300); return; }
      if (!this.map) {
        this.map = L.map('map', { zoomControl: true, attributionControl: true, zoomSnap: 0.25 });
        L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
          maxZoom: 19, referrerPolicy: 'origin',
          attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
        }).addTo(this.map);
        this.layer = L.layerGroup().addTo(this.map);
        $$('#mapchips .chip').forEach(c => c.addEventListener('click', () => { this.draw(c.dataset.mapday); history.replaceState(null, '', '#map/' + c.dataset.mapday); }));
      }
      setTimeout(() => { this.map.invalidateSize(); this.draw(key && D.map.sets[key] ? key : (this.key || D.days[0].key)); }, 60);
    },
    icon(cls, label) { return L.divIcon({ className: '', html: `<div class="pin ${cls}"><span>${label}</span></div>`, iconSize: [30, 30], iconAnchor: [15, 30], popupAnchor: [0, -28] }); },
    draw(key) {
      const set = D.map.sets[key]; if (!set) return;
      this.key = key;
      $$('#mapchips .chip').forEach(c => { const on = c.dataset.mapday === key; c.classList.toggle('on', on); if (on) c.scrollIntoView({ inline: 'center', block: 'nearest' }); });
      this.layer.clearLayers();
      const pts = [];
      set.points.forEach(p => {
        const m = L.marker([p.lat, p.lng], { icon: this.icon(p.cls, p.label), title: p.name });
        const dir = 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(p.q || (p.lat + ',' + p.lng));
        m.bindPopup(`<b>${esc(p.name)}</b>${p.sub ? '<br>' + esc(p.sub) : ''}<br><a href="${dir}" target="_blank" rel="noopener">Directions \u2192</a>`);
        m.addTo(this.layer); pts.push([p.lat, p.lng]);
      });
      if (set.line && set.line.length > 1) L.polyline(set.line, { color: set.color || '#b3202e', weight: 3, opacity: 0.75, dashArray: '2 8', lineCap: 'round' }).addTo(this.layer);
      if (pts.length) this.map.fitBounds(L.latLngBounds(pts), { paddingTopLeft: [26, 58], paddingBottomRight: [26, 26], maxZoom: 16, animate: false });
      const note = $('#mapnote'); if (note) note.textContent = set.note || '';
    },
    locate() {
      if (!this.map || !navigator.geolocation) return;
      navigator.geolocation.getCurrentPosition(pos => {
        const ll = [pos.coords.latitude, pos.coords.longitude];
        if (this.me) this.me.setLatLng(ll);
        else this.me = L.marker(ll, { icon: L.divIcon({ className: '', html: '<div class="me"></div>', iconSize: [16, 16], iconAnchor: [8, 8] }), interactive: false }).addTo(this.map);
        this.map.setView(ll, Math.max(this.map.getZoom(), 15));
      }, () => {}, { enableHighAccuracy: true, timeout: 8000 });
    },
  };

  /* ================= day-page map ================= */
  const dayMap = {
    maps: {},
    show(key) {
      if (!D || currentView !== 'plan') return;
      if (!window.L) { setTimeout(() => this.show(key), 400); return; }
      const el = $(`.daymap[data-daymap="${key}"]`), set = D.map.sets[key];
      if (!el || !set || !set.points.length) { if (el) el.parentElement.hidden = true; return; }
      let m = this.maps[key];
      if (!m) {
        m = this.maps[key] = L.map(el, { zoomControl: false, dragging: false, touchZoom: false, scrollWheelZoom: false, doubleClickZoom: false, boxZoom: false, keyboard: false, zoomSnap: 0.25 });
        L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, referrerPolicy: 'origin', attribution: '&copy; OpenStreetMap' }).addTo(m);
        set.points.forEach(p => L.marker([p.lat, p.lng], { icon: mapView.icon(p.cls, p.label), interactive: false, keyboard: false }).addTo(m));
        if (set.line && set.line.length > 1) L.polyline(set.line, { color: set.color || '#b3202e', weight: 3, opacity: 0.75, dashArray: '2 8', lineCap: 'round', interactive: false }).addTo(m);
        el.addEventListener('click', () => { location.hash = 'map/' + key; });
      }
      setTimeout(() => {
        m.invalidateSize();
        m.fitBounds(L.latLngBounds(set.points.map(p => [p.lat, p.lng])), { paddingTopLeft: [22, 40], paddingBottomRight: [22, 16], maxZoom: 16, animate: false });
      }, 80);
    },
  };

  /* ================= snow ================= */
  const snow = {
    on: false, raf: 0, flakes: [], cv: null, ctx: null,
    init() {
      this.cv = $('#snow'); if (!this.cv) return;
      this.ctx = this.cv.getContext('2d');
      const reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
      this.on = !reduce && store.get('trip.snow', true);
      window.addEventListener('resize', () => this.size());
      document.addEventListener('visibilitychange', () => { if (document.hidden) cancelAnimationFrame(this.raf); else if (this.on) this.loop(); });
      this.size(); if (this.on) this.loop();
    },
    size() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      this.w = innerWidth; this.h = innerHeight;
      this.cv.width = this.w * dpr; this.cv.height = this.h * dpr;
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const n = Math.min(90, Math.round(this.w * this.h / 9000));
      this.flakes = Array.from({ length: n }, () => this.make(true));
    },
    make(any) { return { x: Math.random() * this.w, y: any ? Math.random() * this.h : -6, r: 0.8 + Math.random() * 2.2, v: 0.35 + Math.random() * 0.9, d: Math.random() * 6.28, o: 0.35 + Math.random() * 0.55 }; },
    loop() {
      cancelAnimationFrame(this.raf);
      const step = () => {
        const c = this.ctx; c.clearRect(0, 0, this.w, this.h); c.fillStyle = '#fff';
        for (const f of this.flakes) {
          f.y += f.v; f.d += 0.012; f.x += Math.sin(f.d) * 0.35;
          if (f.y > this.h + 6) Object.assign(f, this.make(false));
          c.globalAlpha = f.o; c.beginPath(); c.arc(f.x, f.y, f.r, 0, 6.2832); c.fill();
        }
        this.raf = requestAnimationFrame(step);
      };
      this.raf = requestAnimationFrame(step);
    },
    toggle() {
      this.on = !this.on; store.set('trip.snow', this.on);
      if (this.on) this.loop(); else { cancelAnimationFrame(this.raf); this.ctx.clearRect(0, 0, this.w, this.h); }
    },
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
