'use strict';
/* Hotel – měsíční příjmy hotelů, proměnlivé a pevné výdaje, čistý zisk a statistiky. */

const API_CANDIDATES = ['../api/hotel', '../api/hotel/', '/api/hotel', '/api/hotel/'];
let API = API_CANDIDATES[0];
let apiResolved = false;
const LS = { data: 'hotel.data.v1', pwd: 'lyvus.os.pwd' };
const MONTHS = ['leden', 'únor', 'březen', 'duben', 'květen', 'červen', 'červenec', 'srpen', 'září', 'říjen', 'listopad', 'prosinec'];

const DEFAULT_HOTELS = ['Bílkova', 'Elišky', 'Kozí/E4', 'Maiselova', 'Žitná', 'Školská', 'Nerudova', 'Residence', 'Perlová'];
const DEFAULT_OFF = ['Perlová'];   // hotely, které se nezapočítávají do obratu (jako šedý sloupec v tabulce)
const DEFAULT_ITEMS = [
  { id: 'uklid', name: 'Úklid', kind: 'var' },
  { id: 'pradelna', name: 'Prádelna', kind: 'var' },
  { id: 'klice', name: 'Klíče', kind: 'var' },
  { id: 'dan', name: 'Daň', kind: 'var' },
  { id: 'ostatni', name: 'Jiné', kind: 'var' },
  { id: 'najem', name: 'Nájem', kind: 'fix', def: 0 },
  { id: 'energie', name: 'Energie', kind: 'fix', def: 0 },
  { id: 'channel', name: 'Channel', kind: 'fix', def: 0 },
];
const SEED_URL = 'data/hotel-seed.json';

/* ================= Pomocné ================= */
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nf = new Intl.NumberFormat('cs-CZ', { maximumFractionDigits: 2 });
const nf0 = new Intl.NumberFormat('cs-CZ', { maximumFractionDigits: 0 });
const fmtKc = (n) => `${nf.format(Math.round((n || 0) * 100) / 100)} Kč`;
const fmtN = (n) => (n === null || n === undefined || n === '' ? '' : nf.format(Math.round(n * 100) / 100));
const uid = () => 'x' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const ym = (y, m) => y * 100 + m;
const ymY = (k) => Math.floor(k / 100);
const ymM = (k) => k % 100;
const ymLabel = (k) => `${ymM(k)}/${ymY(k)}`;
const ymLong = (k) => `${MONTHS[ymM(k) - 1]} ${ymY(k)}`;
function ymAdd(k, d) {
  let y = ymY(k), m = ymM(k) + d;
  while (m > 12) { m -= 12; y++; }
  while (m < 1) { m += 12; y--; }
  return ym(y, m);
}
const pad2 = (n) => String(n).padStart(2, '0');
const pctTxt = (p) => (p === null || !isFinite(p) ? '–' : `${p >= 0 ? '▲ +' : '▼ '}${p.toFixed(1).replace('.', ',')} %`);
const pct1 = (p) => (p === null || !isFinite(p) ? '–' : `${p.toFixed(1).replace('.', ',')} %`);
const pctOf = (a, b) => (b ? (a / b) * 100 : null);
const change = (now, prev) => (prev ? ((now - prev) / Math.abs(prev)) * 100 : null);
const updown = (p) => (p === null || !isFinite(p) ? '' : p >= 0 ? 'kpi-up' : 'kpi-down');
const signCls = (v) => (v < 0 ? 'neg' : '');
function nowYm() { const d = new Date(); return ym(d.getFullYear(), d.getMonth() + 1); }
function lsGet(k, f) { try { const v = localStorage.getItem(k); return v == null ? f : JSON.parse(v); } catch { return f; } }
function lsSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } }
function parseAmount(s) {
  let t = String(s ?? '').replace(/[\s  ]/g, '').replace(/kč|czk/gi, '');
  if (!t || t === '-') return null;
  if (t.includes(',') && t.includes('.')) t = t.lastIndexOf(',') > t.lastIndexOf('.') ? t.replace(/\./g, '').replace(',', '.') : t.replace(/,/g, '');
  else t = t.replace(',', '.');
  const n = Number(t);
  return isFinite(n) ? n : NaN;
}
const sumObj = (o) => Object.values(o || {}).reduce((t, v) => t + (Number(v) || 0), 0);

/* ================= Stav ================= */
const state = {
  months: {},          // { '202611': { inc: { B: 120000 }, exp: { uklid: 15000 }, note: '' } }
  hotels: DEFAULT_HOTELS.slice(),
  hotelOff: DEFAULT_OFF.slice(),
  items: DEFAULT_ITEMS.map((x) => ({ ...x })),
  updatedAt: null,
  mode: 'server',
  pwd: localStorage.getItem(LS.pwd) || '',
  from: null, to: null, preset: 'default',
  tab: 'dash',
  statsMode: 'period', statsHotel: '', statsItem: '', statsMonth: null,
};

/* ================= Výpočty ================= */
const rec = (k) => state.months[String(k)];
const hasData = (k) => !!rec(k);
const isOn = (h) => !state.hotelOff.includes(h);
const onHotels = () => state.hotels.filter(isOn);
const incOf = (k, hotel) => { const r = rec(k); if (!r) return 0; return hotel ? Number(r.inc?.[hotel]) || 0 : onHotels().reduce((t, h) => t + (Number(r.inc?.[h]) || 0), 0); };
const expOf = (k, item) => { const r = rec(k); if (!r) return 0; return item ? Number(r.exp?.[item]) || 0 : state.items.reduce((t, it) => t + (Number(r.exp?.[it.id]) || 0), 0); };
const expKind = (k, kind) => state.items.filter((it) => it.kind === kind).reduce((t, it) => t + expOf(k, it.id), 0);
const profitOf = (k) => incOf(k) - expOf(k);
function range(a, b) { const out = []; for (let k = a; k <= b && out.length < 600; k = ymAdd(k, 1)) out.push(k); return out; }
const sumOver = (a, b, f) => range(a, b).reduce((t, k) => t + f(k), 0);
const monthKeys = () => Object.keys(state.months).map(Number).sort((a, b) => a - b);
/** Poslední uzavřený měsíc: má zadané příjmy i výdaje (rozepsaný měsíc jen s příjmy se přeskočí). */
function lastDataMonth() {
  const n = nowYm();
  const ks = monthKeys().filter((k) => k <= n);
  const done = ks.filter((k) => Object.keys(rec(k).exp || {}).length && Object.keys(rec(k).inc || {}).length);
  const list = done.length ? done : ks;
  return list.length ? list[list.length - 1] : null;
}

/** Předvyplněná hodnota pevného výdaje: poslední uložená před daným měsícem, jinak výchozí částka. */
function fixedPrefill(k, item) {
  const ks = monthKeys().filter((x) => x < k).reverse();
  for (const x of ks) { const v = rec(x)?.exp?.[item.id]; if (v !== undefined && v !== null) return Number(v); }
  return item.def ? Number(item.def) : null;
}

/* ================= Server / uložení ================= */
async function apiFetch(url, method, body) {
  return fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json', 'x-app-password': encodeURIComponent(state.pwd) },
    body: body ? JSON.stringify(body) : undefined,
  });
}
async function api(method, body) {
  if (apiResolved) return apiFetch(API, method, body);
  let last = null, lastErr = null;
  for (const url of API_CANDIDATES) {
    try {
      const r = await apiFetch(url, method, body);
      if ((r.headers.get('content-type') || '').includes('json')) { API = url; apiResolved = true; return r; }
      last = last || r;
    } catch (e) { lastErr = e; }
  }
  if (last) return last;
  throw lastErr || new Error('API nedostupné');
}
function applyData(j) {
  state.months = j.months && typeof j.months === 'object' ? j.months : {};
  state.hotels = Array.isArray(j.hotels) && j.hotels.length ? j.hotels : DEFAULT_HOTELS.slice();
  state.items = Array.isArray(j.items) && j.items.length ? j.items : DEFAULT_ITEMS.map((x) => ({ ...x }));
  state.hotelOff = Array.isArray(j.hotelOff) ? j.hotelOff : (Array.isArray(j.hotels) ? [] : DEFAULT_OFF.slice());
  state.updatedAt = j.updatedAt || null;
}
async function load() {
  let r;
  try { r = await api('GET'); } catch { return startLocal('Server není dostupný.'); }
  const isJson = (r.headers.get('content-type') || '').includes('json');
  if (r.status === 401) return showLogin(state.pwd ? 'bad' : '');
  if (r.status === 503 && isJson) {
    const j = await r.json().catch(() => ({}));
    return startLocal(`Server není nastaven – chybí: ${(j.missing || []).join(', ')}.`);
  }
  if (!r.ok || !isJson) return startLocal(`API není k dispozici (HTTP ${r.status}).`);
  applyData(await r.json());
  state.mode = 'server';
  showApp();
}
function startLocal(reason) {
  state.mode = 'local';
  applyData(lsGet(LS.data, {}));
  showApp(`<strong>Lokální režim:</strong> data se ukládají jen v tomto prohlížeči. ${esc(reason)}`);
}
const snapshot = () => JSON.parse(JSON.stringify({ months: state.months, hotels: state.hotels, hotelOff: state.hotelOff, items: state.items }));
/** Změna dat: fn dostane kopii {months, hotels, items} a vrátí novou; při souběžné změně se použije znovu. */
async function commit(fn) {
  if (state.mode === 'local') {
    const next = fn(snapshot());
    Object.assign(state, next);
    lsSet(LS.data, next);
    return true;
  }
  try {
    for (let i = 0; i < 3; i++) {
      const next = fn(snapshot());
      const r = await api('PUT', { ...next, baseUpdatedAt: state.updatedAt });
      if (r.status === 409) { applyData(await (await api('GET')).json()); continue; }
      if (r.status === 401) { showLogin('bad'); return false; }
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).message || r.status);
      Object.assign(state, next);
      state.updatedAt = (await r.json()).updatedAt;
      return true;
    }
    throw new Error('data se opakovaně měnila, zkuste to znovu');
  } catch (e) {
    toast('Uložení se nezdařilo: ' + e.message, true);
    return false;
  }
}

/* ================= Obrazovky ================= */
// Heslo se zadává při vstupu do Lyvus OS.
function showLogin(msg) {
  try { localStorage.removeItem(LS.pwd); } catch { /* ignore */ }
  location.replace('../?next=hotel/' + (msg ? '&err=1' : ''));
}
function showApp(bannerHtml) {
  $('#app').hidden = false;
  const b = $('#modeBadge');
  b.textContent = state.mode === 'server' ? 'Uloženo v cloudu' : 'Lokální režim';
  b.className = 'mode' + (state.mode === 'local' ? ' local' : '');
  $('#logoutBtn').hidden = state.mode === 'local';
  $('#banner').hidden = !bannerHtml;
  $('#banner').innerHTML = bannerHtml || '';
  applyPreset(state.preset);
}

/* ================= Období ================= */
function applyPreset(p) {
  const n = nowYm(), y = ymY(n);
  state.preset = p;
  if (p === 'default') { state.from = ym(ymM(n) <= 5 ? y - 1 : y, 1); state.to = ym(y, 12); }
  else if (p === 'year') { state.from = ym(y, 1); state.to = ym(y, 12); }
  else if (p === 'lastyear') { state.from = ym(y - 1, 1); state.to = ym(y - 1, 12); }
  else if (p === 'last12') { state.from = ymAdd(n, -11); state.to = n; }
  else {
    const ks = monthKeys();
    state.from = ks.length ? ks[0] : ym(y, 1);
    state.to = ks.length ? Math.max(ks[ks.length - 1], ym(y, 1)) : ym(y, 12);
  }
  syncPeriodInputs();
  render();
}
function syncPeriodInputs() {
  $('#fromM').value = ymM(state.from); $('#fromY').value = ymY(state.from);
  $('#toM').value = ymM(state.to); $('#toY').value = ymY(state.to);
  document.querySelectorAll('[data-preset]').forEach((b) => b.classList.toggle('on', b.dataset.preset === state.preset));
}
function readPeriodInputs() {
  const f = ym(+$('#fromY').value || ymY(state.from), +$('#fromM').value);
  const t = ym(+$('#toY').value || ymY(state.to), +$('#toM').value);
  state.from = Math.min(f, t); state.to = Math.max(f, t);
  state.preset = 'custom';
  syncPeriodInputs();
  render();
}
const periodMonths = () => range(state.from, state.to);
const periodTxt = () => `${ymLabel(state.from)} – ${ymLabel(state.to)}`;

/* ================= Vykreslení ================= */
function render() {
  renderKpis();
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('on', t.dataset.tab === state.tab));
  if (state.tab === 'stats') renderStatsView();
  else if (state.tab === 'settings') renderSettings();
  else renderDash();
}

/* Tři přehledy nahoře – čistý zisk, vždy podle dnešního data */
function renderKpis() {
  const n = nowYm(), y = ymY(n);
  const ytd = sumOver(ym(y, 1), n, profitOf);
  const l12 = ymAdd(n, -11);
  const last12 = sumOver(l12, n, profitOf);
  const L = lastDataMonth();
  let tile3 = ['–', 'Poslední měsíc vs. stejný měsíc loni · zatím bez dat', ''];
  if (L) {
    const cur = profitOf(L), prev = profitOf(ymAdd(L, -12));
    const ch = hasData(ymAdd(L, -12)) ? change(cur, prev) : null;
    tile3 = [pctTxt(ch), `${ymLong(L)} vs. ${ymLong(ymAdd(L, -12))} · ${fmtKc(cur)} / ${hasData(ymAdd(L, -12)) ? fmtKc(prev) : 'bez dat'}`, updown(ch)];
  }
  const tiles = [
    [fmtKc(ytd), `Čistý zisk od začátku roku · 1–${ymM(n)}/${y}`, ytd < 0 ? 'kpi-down' : 'good'],
    [fmtKc(last12), `Čistý zisk za posledních 12 měsíců · ${ymLabel(l12)} – ${ymLabel(n)}`, last12 < 0 ? 'kpi-down' : ''],
    tile3,
  ];
  $('#stats').innerHTML = tiles.map(([v, l, c]) =>
    `<div class="stat ${c === 'good' ? 'good' : ''}" style="cursor:default"><span class="n ${c && c !== 'good' ? c : ''}">${v}</span><span class="l">${esc(l)}</span></div>`).join('');
}

/* ----- Přehled: měsíční obrat / náklady / zisk + obraty hotelů ----- */
function renderDash() {
  const months = periodMonths();
  if (!monthKeys().length) {
    $('#view').innerHTML = `<div class="empty"><p>Zatím žádná data.</p>
      <p><button type="button" class="btn primary" id="seedBtn">Načíst data z tabulky Hotel příjmy</button></p>
      <p class="muted small">52 měsíců 7/2022 – 10/2026, 9 hotelů a 8 položek výdajů. Nebo začněte čistě: <button type="button" class="btn sm" data-open="${lastFull()}">+ Zadat měsíc</button></p></div>`;
    $('#hint').textContent = '';
    return;
  }
  let tInc = 0, tExp = 0, tVar = 0, tFix = 0;
  const rows = months.map((k) => {
    const inc = incOf(k), exp = expOf(k), pr = inc - exp, v = expKind(k, 'var'), f = expKind(k, 'fix');
    tInc += inc; tExp += exp; tVar += v; tFix += f;
    const has = hasData(k);
    return `<tr class="mrow ${has ? '' : 'empty-row'}" data-open="${k}" title="Kliknutím otevřete ${ymLong(k)}">
      <td>${ymLabel(k)} <span class="muted">${MONTHS[ymM(k) - 1]}</span></td>
      <td class="num">${has ? fmtN(inc) : ''}</td>
      <td class="num muted">${has ? fmtN(v) : ''}</td>
      <td class="num muted">${has ? fmtN(f) : ''}</td>
      <td class="num">${has ? fmtN(exp) : ''}</td>
      <td class="num strong ${signCls(pr)}">${has ? fmtN(pr) : '<span class="muted small">zadat</span>'}</td>
      <td class="num muted">${has && inc ? pct1(pctOf(pr, inc)) : ''}</td></tr>`;
  }).join('');
  const tPr = tInc - tExp;
  const table = `<div class="table-wrap"><table class="htable">
    <thead><tr><th>Měsíc</th><th class="num">Obrat</th><th class="num">Proměnlivé</th><th class="num">Pevné</th><th class="num">Náklady celkem</th><th class="num">Čistý zisk</th><th class="num">Marže</th></tr></thead>
    <tbody>${rows}</tbody>
    <tfoot><tr><td>Celkem</td><td class="num">${fmtN(tInc)}</td><td class="num">${fmtN(tVar)}</td><td class="num">${fmtN(tFix)}</td><td class="num">${fmtN(tExp)}</td><td class="num ${signCls(tPr)}">${fmtN(tPr)}</td><td class="num">${tInc ? pct1(pctOf(tPr, tInc)) : ''}</td></tr></tfoot>
  </table></div>`;

  const chart = combo(months.map((k) => ({ k, inc: incOf(k), exp: expOf(k), pr: profitOf(k), has: hasData(k) })));

  // Obraty hotelů
  const hTot = Object.fromEntries(state.hotels.map((h) => [h, 0]));
  const hRows = months.filter(hasData).map((k) => {
    let rt = 0;
    const cells = state.hotels.map((h) => { const v = incOf(k, h); hTot[h] += v; if (isOn(h)) rt += v; return `<td class="num ${isOn(h) ? '' : 'off'}"><button type="button" class="cellbtn" data-open="${k}">${v ? fmtN(v) : '–'}</button></td>`; }).join('');
    return `<tr><td>${ymLabel(k)}</td>${cells}<td class="num strong">${fmtN(rt)}</td></tr>`;
  }).join('');
  const hSum = onHotels().reduce((a, h) => a + hTot[h], 0);
  const hTable = `<div class="table-wrap"><table class="htable matrix">
    <thead><tr><th>Měsíc</th>${state.hotels.map((h) => `<th class="num ${isOn(h) ? '' : 'off'}" ${isOn(h) ? '' : 'title="Nezapočítává se do obratu (nastavíte v ⚙ Hotely a výdaje)"'}>${esc(h)}</th>`).join('')}<th class="num">Celkem</th></tr></thead>
    <tbody>${hRows || `<tr><td colspan="${state.hotels.length + 2}" class="muted">Ve vybraném období nejsou data.</td></tr>`}</tbody>
    <tfoot><tr><td>Celkem</td>${state.hotels.map((h) => `<td class="num ${isOn(h) ? '' : 'off'}">${fmtN(hTot[h])}</td>`).join('')}<td class="num">${fmtN(hSum)}</td></tr>
    <tr class="share"><td>Podíl</td>${state.hotels.map((h) => `<td class="num ${isOn(h) ? '' : 'off'}">${isOn(h) && hSum ? pct1(pctOf(hTot[h], hSum)) : isOn(h) ? '' : 'mimo'}</td>`).join('')}<td class="num">100 %</td></tr></tfoot>
  </table></div>`;

  $('#view').innerHTML = `
    <div class="chart-card"><h3>Měsíční obrat, náklady a čistý zisk · ${periodTxt()}</h3>${chart}</div>
    ${table}
    <div class="chart-card"><h3>Obraty jednotlivých hotelů · ${periodTxt()}</h3>${hbars(onHotels().map((h) => ({ label: h, v: hTot[h] })).sort((a, b) => b.v - a.v), hSum)}${state.hotelOff.length ? `<p class="muted small">Do obratu se nezapočítává: ${esc(state.hotelOff.join(', '))} (v tabulce šedě).</p>` : ''}</div>
    ${hTable}`;
  $('#hint').textContent = 'Kliknutím na měsíc v tabulce ho otevřete k doplnění nebo opravě. Najetím na graf uvidíte čísla.';
}
const lastFull = () => ymAdd(nowYm(), -1);

/* ================= Grafy ================= */
function niceStep(v) { if (v <= 0) return 1; const e = Math.pow(10, Math.floor(Math.log10(v))); const f = v / e; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * e; }
/** Osa s „kulatými“ hodnotami; vrací {hi, lo, step}. */
function scale(minV, maxV) {
  minV = Math.min(minV, 0); maxV = Math.max(maxV, 0);
  if (minV === maxV) maxV = 1;
  const step = niceStep((maxV - minV) / 4);
  return { hi: Math.ceil(maxV / step) * step, lo: Math.floor(minV / step) * step, step };
}
const kTxt = (v) => (Math.abs(v) >= 1e6 ? nf.format(v / 1e6) + ' mil.' : Math.abs(v) >= 1e3 ? nf0.format(v / 1e3) + ' tis.' : nf0.format(v));

/** Obrat a náklady jako sloupce, čistý zisk jako čára. */
function combo(points) {
  if (!points.length) return '<p class="muted">Žádná data.</p>';
  const W = 1000, H = 290, L = 70, R = 12, T = 14, B = 34;
  const vals = points.flatMap((p) => [p.inc, p.exp, p.pr]);
  const { hi, lo, step } = scale(Math.min(...vals), Math.max(...vals));
  const iw = W - L - R, ih = H - T - B, slot = iw / points.length;
  const bw = Math.max(2, Math.min(26, slot * 0.32));
  const y = (v) => T + ((hi - v) / (hi - lo)) * ih;
  const y0 = y(0);
  const every = Math.ceil(points.length / 16);
  let g = '';
  for (let v = lo; v <= hi + step / 2; v += step) {
    const yy = y(v);
    g += `<line class="gl" x1="${L}" x2="${W - R}" y1="${yy}" y2="${yy}"/><text class="ax" x="${L - 8}" y="${yy + 4}" text-anchor="end">${kTxt(v)}</text>`;
  }
  if (lo < 0) g += `<line class="zero" x1="${L}" x2="${W - R}" y1="${y0}" y2="${y0}"/>`;
  const line = [];
  points.forEach((p, i) => {
    const cx = L + slot * i + slot / 2;
    const tipHtml = esc(`<div class="t-head">${ymLong(p.k)}</div>${p.has ? `Obrat: <b>${fmtKc(p.inc)}</b><br>Náklady: <b>${fmtKc(p.exp)}</b><br>Čistý zisk: <b>${fmtKc(p.pr)}</b>${p.inc ? ` (${pct1(pctOf(p.pr, p.inc))})` : ''}` : '<span class="muted">bez dat – kliknutím zadáte</span>'}`);
    g += `<g data-tip="${tipHtml}" data-open="${p.k}" style="cursor:pointer">`;
    if (p.has) {
      g += `<rect class="vb inc" x="${cx - bw - 1}" y="${Math.min(y(p.inc), y0)}" width="${bw}" height="${Math.abs(y0 - y(p.inc))}" rx="3"/>`;
      g += `<rect class="vb exp" x="${cx + 1}" y="${Math.min(y(p.exp), y0)}" width="${bw}" height="${Math.abs(y0 - y(p.exp))}" rx="3"/>`;
      line.push([cx, y(p.pr), p.pr]);
    }
    g += `<rect class="hit" x="${L + slot * i}" y="${T}" width="${slot}" height="${ih}"/></g>`;
    if (i % every === 0) g += `<text class="ax" x="${cx}" y="${H - 12}" text-anchor="middle">${ymLabel(p.k)}</text>`;
  });
  if (line.length > 1) g += `<polyline class="pline" points="${line.map(([a, b]) => `${a},${b}`).join(' ')}"/>`;
  line.forEach(([a, b, v]) => { g += `<circle class="pdot ${v < 0 ? 'neg' : ''}" cx="${a}" cy="${b}" r="5"/>`; });
  return `<svg class="vchart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Obrat, náklady a čistý zisk po měsících">${g}</svg>
    <div class="vlegend"><span><i class="lg-inc"></i>Obrat</span><span><i class="lg-exp"></i>Náklady</span><span><i class="lg-pr"></i>Čistý zisk</span></div>`;
}

/** Sloupce po měsících (umí záporné hodnoty), volitelně šedé srovnání s loňskem. */
function bars(points, opts = {}) {
  if (!points.length) return '<p class="muted">Žádná data.</p>';
  const W = 1000, H = 260, L = 70, R = 10, T = 12, B = 34;
  const hasPrev = points.some((p) => p.prev !== undefined && p.prev !== null);
  const vals = points.flatMap((p) => [p.v, p.prev || 0]);
  const { hi, lo, step } = scale(Math.min(...vals), Math.max(...vals));
  const iw = W - L - R, ih = H - T - B, slot = iw / points.length;
  const bw = Math.max(2, Math.min(40, slot * (hasPrev ? 0.36 : 0.6)));
  const y = (v) => T + ((hi - v) / (hi - lo)) * ih;
  const y0 = y(0);
  const every = Math.ceil(points.length / 16);
  let g = '';
  for (let v = lo; v <= hi + step / 2; v += step) {
    const yy = y(v);
    g += `<line class="gl" x1="${L}" x2="${W - R}" y1="${yy}" y2="${yy}"/><text class="ax" x="${L - 8}" y="${yy + 4}" text-anchor="end">${kTxt(v)}</text>`;
  }
  if (lo < 0) g += `<line class="zero" x1="${L}" x2="${W - R}" y1="${y0}" y2="${y0}"/>`;
  points.forEach((p, i) => {
    const cx = L + slot * i + slot / 2;
    const tipHtml = esc(`<div class="t-head">${p.label}</div>${fmtKc(p.v)}${hasPrev ? `<br><span class="muted">o rok dříve: ${fmtKc(p.prev || 0)} (${pctTxt(change(p.v, p.prev || 0))})</span>` : ''}`);
    g += `<g data-tip="${tipHtml}">`;
    if (hasPrev) g += `<rect class="vb prev" x="${cx - bw - 1}" y="${Math.min(y(p.prev || 0), y0)}" width="${bw}" height="${Math.abs(y0 - y(p.prev || 0))}" rx="3"/>`;
    g += `<rect class="vb ${p.v < 0 ? 'negbar' : ''}" x="${hasPrev ? cx + 1 : cx - bw / 2}" y="${Math.min(y(p.v), y0)}" width="${bw}" height="${Math.abs(y0 - y(p.v))}" rx="3"/>`;
    g += `<rect class="hit" x="${L + slot * i}" y="${T}" width="${slot}" height="${ih}"/></g>`;
    if (i % every === 0) g += `<text class="ax" x="${cx}" y="${H - 12}" text-anchor="middle">${p.short || p.label}</text>`;
  });
  const legend = hasPrev ? `<div class="vlegend"><span><i style="background:var(--accent)"></i>${esc(opts.curLabel || 'vybrané období')}</span><span><i style="background:rgba(255,255,255,.18)"></i>${esc(opts.prevLabel || 'o rok dříve')}</span></div>` : '';
  return `<svg class="vchart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(opts.title || 'graf')}">${g}</svg>${legend}`;
}

function hbars(rows, total) {
  rows = rows.filter((r) => r.v);
  if (!rows.length) return '<p class="muted">Žádná data.</p>';
  const max = Math.max(...rows.map((r) => Math.abs(r.v)), 1);
  return `<div class="hbars">${rows.map((r) => `<span class="lbl">${esc(r.label)}</span>
    <span class="track"><span class="fill" style="display:block;width:${(Math.abs(r.v) / max) * 100}%"></span></span>
    <span class="val">${fmtKc(r.v)}</span><span class="pct">${total ? pct1(pctOf(r.v, total)) : ''}</span>`).join('')}</div>`;
}
function kpis(items) {
  return `<div class="stats-kpis">${items.map(([v, l, c]) => `<div class="k"><b class="${c || ''}">${v}</b><span>${l}</span></div>`).join('')}</div>`;
}

/* ================= Statistiky ================= */
function renderStatsView() {
  const months = periodMonths();
  const withData = monthKeys().slice().reverse();
  if (!state.statsHotel || !state.hotels.includes(state.statsHotel)) state.statsHotel = state.hotels[0] || '';
  if (!state.statsItem || !state.items.some((i) => i.id === state.statsItem)) state.statsItem = state.items[0]?.id || '';
  if (!state.statsMonth || !withData.includes(state.statsMonth)) state.statsMonth = withData.find((k) => k <= nowYm()) || withData[0] || null;
  const mode = state.statsMode;
  const sel = (v, cur) => (v === cur ? 'selected' : '');
  const ctl = `<div class="stats-ctl">
    <span class="muted">Statistika:</span>
    <select id="stMode">
      <option value="period" ${sel('period', mode)}>celý provoz za období (${periodTxt()})</option>
      <option value="hotel" ${sel('hotel', mode)}>jeden hotel</option>
      <option value="expense" ${sel('expense', mode)}>výdaje</option>
      <option value="month" ${sel('month', mode)}>jeden měsíc</option>
    </select>
    ${mode === 'hotel' ? `<select id="stHotel">${state.hotels.map((h) => `<option ${sel(h, state.statsHotel)}>${esc(h)}</option>`).join('')}</select>` : ''}
    ${mode === 'expense' ? `<select id="stItem"><option value="__all" ${sel('__all', state.statsItem)}>všechny výdaje</option>${state.items.map((i) => `<option value="${esc(i.id)}" ${sel(i.id, state.statsItem)}>${esc(i.name)}</option>`).join('')}</select>` : ''}
    ${mode === 'month' ? `<select id="stMonth">${withData.map((k) => `<option value="${k}" ${k === state.statsMonth ? 'selected' : ''}>${ymLabel(k)} – ${MONTHS[ymM(k) - 1]}</option>`).join('')}</select>` : ''}
    ${mode !== 'month' ? '<span class="muted small">Období změníte nahoře.</span>' : ''}
  </div>`;
  const shift = (k) => ymAdd(k, -12);
  const P = (f) => months.reduce((t, k) => t + f(k), 0);
  const Pprev = (f) => months.reduce((t, k) => t + f(shift(k)), 0);
  const lbl = (k) => `${ymLabel(k)} – ${MONTHS[ymM(k) - 1]}`;
  let body = '';

  if (!monthKeys().length) body = '<p class="muted">Zatím žádná data.</p>';
  else if (mode === 'period') {
    const inc = P((k) => incOf(k)), exp = P((k) => expOf(k)), pr = inc - exp;
    const prPrev = Pprev(profitOf), incPrev = Pprev((k) => incOf(k));
    const act = months.filter(hasData);
    const best = act.slice().sort((a, b) => profitOf(b) - profitOf(a))[0];
    const worst = act.slice().sort((a, b) => profitOf(a) - profitOf(b))[0];
    const items = state.items.map((it) => ({ label: it.name + (it.kind === 'fix' ? ' (pevný)' : ''), v: P((k) => expOf(k, it.id)) })).sort((a, b) => b.v - a.v);
    const hotels = onHotels().map((h) => ({ label: h, v: P((k) => incOf(k, h)) })).sort((a, b) => b.v - a.v);
    body = kpis([
      [fmtKc(inc), `Obrat ${periodTxt()}`],
      [fmtKc(exp), `Náklady · z toho pevné ${fmtKc(P((k) => expKind(k, 'fix')))}`],
      [fmtKc(pr), 'Čistý zisk', pr < 0 ? 'kpi-down' : 'kpi-up'],
      [pct1(pctOf(pr, inc)), 'Marže (zisk / obrat)'],
      [fmtKc(act.length ? pr / act.length : 0), `Průměrný zisk na měsíc (${act.length} měs. s daty)`],
      [pctTxt(change(pr, prPrev)), `Zisk proti stejnému období loni (${fmtKc(prPrev)})`, updown(change(pr, prPrev))],
      [pctTxt(change(inc, incPrev)), `Obrat proti stejnému období loni (${fmtKc(incPrev)})`, updown(change(inc, incPrev))],
      [best ? ymLabel(best) : '–', best ? `Nejlepší měsíc · zisk ${fmtKc(profitOf(best))}` : 'Nejlepší měsíc'],
      [worst ? ymLabel(worst) : '–', worst ? `Nejslabší měsíc · zisk ${fmtKc(profitOf(worst))}` : 'Nejslabší měsíc'],
    ]) +
    `<div class="chart-card"><h3>Čistý zisk po měsících – vybrané období vs. o rok dříve</h3>${bars(months.map((k) => ({ label: lbl(k), short: ymLabel(k), v: profitOf(k), prev: profitOf(shift(k)) })), { title: 'Čistý zisk' })}</div>` +
    `<div class="chart-card"><h3>Obrat po měsících – vybrané období vs. o rok dříve</h3>${bars(months.map((k) => ({ label: lbl(k), short: ymLabel(k), v: incOf(k), prev: incOf(shift(k)) })), { title: 'Obrat' })}</div>` +
    `<div class="chart-grid"><div class="chart-card"><h3>Podíl hotelů na obratu</h3>${hbars(hotels, inc)}</div>` +
    `<div class="chart-card"><h3>Struktura nákladů</h3>${hbars(items, exp)}</div></div>`;
  } else if (mode === 'hotel') {
    const h = state.statsHotel;
    const tot = P((k) => incOf(k, h)), all = P((k) => incOf(k)), prev = Pprev((k) => incOf(k, h));
    const act = months.filter((k) => incOf(k, h));
    const best = act.slice().sort((a, b) => incOf(b, h) - incOf(a, h))[0];
    body = kpis([
      [fmtKc(tot), `Obrat hotelu ${esc(h)} · ${periodTxt()}`],
      [isOn(h) ? pct1(pctOf(tot, all)) : 'mimo', isOn(h) ? `Podíl na celkovém obratu (${fmtKc(all)})` : 'Nezapočítává se do obratu'],
      [fmtKc(act.length ? tot / act.length : 0), `Průměr na měsíc (${act.length} měs. s obratem)`],
      [best ? ymLabel(best) : '–', best ? `Nejsilnější měsíc · ${fmtKc(incOf(best, h))}` : 'Nejsilnější měsíc'],
      [pctTxt(change(tot, prev)), `Proti stejnému období loni (${fmtKc(prev)})`, updown(change(tot, prev))],
    ]) +
    `<div class="chart-card"><h3>Obrat hotelu ${esc(h)} po měsících – vs. o rok dříve</h3>${bars(months.map((k) => ({ label: lbl(k), short: ymLabel(k), v: incOf(k, h), prev: incOf(shift(k), h) })), { title: h })}</div>` +
    `<div class="chart-card"><h3>Pořadí hotelů podle obratu · ${periodTxt()}</h3>${hbars(onHotels().map((x) => ({ label: x, v: P((k) => incOf(k, x)) })).sort((a, b) => b.v - a.v), all)}</div>`;
  } else if (mode === 'expense') {
    const id = state.statsItem;
    const f = id === '__all' ? (k) => expOf(k) : (k) => expOf(k, id);
    const name = id === '__all' ? 'Všechny výdaje' : state.items.find((i) => i.id === id)?.name || id;
    const tot = P(f), all = P((k) => expOf(k)), inc = P((k) => incOf(k)), prev = Pprev(f);
    const act = months.filter(hasData);
    body = kpis([
      [fmtKc(tot), `${esc(name)} · ${periodTxt()}`],
      [pct1(pctOf(tot, all)), `Podíl na všech nákladech (${fmtKc(all)})`],
      [pct1(pctOf(tot, inc)), 'Podíl na obratu'],
      [fmtKc(act.length ? tot / act.length : 0), `Průměr na měsíc (${act.length} měs. s daty)`],
      [pctTxt(change(tot, prev)), `Proti stejnému období loni (${fmtKc(prev)})`, change(tot, prev) === null ? '' : change(tot, prev) <= 0 ? 'kpi-up' : 'kpi-down'],
    ]) +
    `<div class="chart-card"><h3>${esc(name)} po měsících – vs. o rok dříve</h3>${bars(months.map((k) => ({ label: lbl(k), short: ymLabel(k), v: f(k), prev: f(shift(k)) })), { title: name })}</div>` +
    `<div class="chart-grid"><div class="chart-card"><h3>Proměnlivé výdaje</h3>${hbars(state.items.filter((i) => i.kind === 'var').map((i) => ({ label: i.name, v: P((k) => expOf(k, i.id)) })).sort((a, b) => b.v - a.v), all)}</div>` +
    `<div class="chart-card"><h3>Pevné výdaje</h3>${hbars(state.items.filter((i) => i.kind === 'fix').map((i) => ({ label: i.name, v: P((k) => expOf(k, i.id)) })).sort((a, b) => b.v - a.v), all)}</div></div>`;
  } else {
    const k = state.statsMonth;
    if (!k) body = '<p class="muted">Zatím žádná data.</p>';
    else {
      const inc = incOf(k), exp = expOf(k), pr = inc - exp;
      const pm = ymAdd(k, -1), py = shift(k);
      body = kpis([
        [fmtKc(inc), `Obrat · ${ymLong(k)}`],
        [fmtKc(exp), `Náklady · proměnlivé ${fmtKc(expKind(k, 'var'))}, pevné ${fmtKc(expKind(k, 'fix'))}`],
        [fmtKc(pr), `Čistý zisk · marže ${pct1(pctOf(pr, inc))}`, pr < 0 ? 'kpi-down' : 'kpi-up'],
        [pctTxt(hasData(pm) ? change(pr, profitOf(pm)) : null), `Zisk proti ${ymLabel(pm)} (${hasData(pm) ? fmtKc(profitOf(pm)) : 'bez dat'})`, updown(hasData(pm) ? change(pr, profitOf(pm)) : null)],
        [pctTxt(hasData(py) ? change(pr, profitOf(py)) : null), `Zisk proti ${ymLabel(py)} (${hasData(py) ? fmtKc(profitOf(py)) : 'bez dat'})`, updown(hasData(py) ? change(pr, profitOf(py)) : null)],
      ]) +
      `<div class="chart-grid"><div class="chart-card"><h3>Příjmy hotelů · ${ymLong(k)}</h3>${hbars(onHotels().map((h) => ({ label: h, v: incOf(k, h) })).sort((a, b) => b.v - a.v), inc)}</div>` +
      `<div class="chart-card"><h3>Výdaje · ${ymLong(k)}</h3>${hbars(state.items.map((i) => ({ label: i.name, v: expOf(k, i.id) })).sort((a, b) => b.v - a.v), exp)}</div></div>` +
      (rec(k)?.note ? `<p class="muted">Poznámka: ${esc(rec(k).note)}</p>` : '');
    }
  }
  $('#view').innerHTML = ctl + body;
  $('#hint').textContent = 'Najetím na sloupec grafu uvidíte částku a srovnání s loňskem.';
  const m = $('#stMode'); if (m) m.onchange = () => { state.statsMode = m.value; render(); };
  const sh = $('#stHotel'); if (sh) sh.onchange = () => { state.statsHotel = sh.value; render(); };
  const si = $('#stItem'); if (si) si.onchange = () => { state.statsItem = si.value; render(); };
  const sm = $('#stMonth'); if (sm) sm.onchange = () => { state.statsMonth = +sm.value; render(); };
}

/* ================= Nastavení: hotely a položky výdajů ================= */
function renderSettings() {
  const used = (fn) => Object.values(state.months).some(fn);
  const hRows = state.hotels.map((h, i) => `<tr>
    <td><input class="inl" value="${esc(h)}" data-hren="${i}" aria-label="Označení hotelu"></td>
    <td><label class="check small"><input type="checkbox" data-hon="${i}" ${isOn(h) ? 'checked' : ''}> do obratu</label></td>
    <td class="muted small">${used((r) => r.inc && r.inc[h]) ? 'má data' : ''}</td>
    <td class="acts"><button class="btn sm" data-hmove="${i}" data-d="-1" title="Nahoru">▲</button><button class="btn sm" data-hmove="${i}" data-d="1" title="Dolů">▼</button><button class="btn sm danger" data-hdel="${i}" title="Smazat">×</button></td></tr>`).join('');
  const iRows = state.items.map((it, i) => `<tr>
    <td><input class="inl" value="${esc(it.name)}" data-iren="${i}" aria-label="Název výdaje"></td>
    <td><select data-ikind="${i}"><option value="var" ${it.kind === 'var' ? 'selected' : ''}>proměnlivý</option><option value="fix" ${it.kind === 'fix' ? 'selected' : ''}>pevný</option></select></td>
    <td>${it.kind === 'fix' ? `<input class="inl num" inputmode="decimal" value="${esc(fmtN(it.def || ''))}" data-idef="${i}" placeholder="výchozí Kč" title="Použije se, dokud v žádném měsíci není zadaná částka">` : '<span class="muted small">zadává se každý měsíc</span>'}</td>
    <td class="nowrap"><select data-ipay="${i}" title="Den platby – zobrazí se v Nadcházejících událostech na domovské stránce OS"><option value="">—</option>${Array.from({ length: 31 }, (_, d) => `<option value="${d + 1}" ${String(it.payDay) === String(d + 1) ? 'selected' : ''}>${d + 1}.</option>`).join('')}<option value="last" ${it.payDay === 'last' ? 'selected' : ''}>posl.</option></select>
      ${it.payDay ? `<select data-ilag="${i}" title="Za který měsíc se platí"><option value="1" ${it.payLag !== 0 ? 'selected' : ''}>za minulý měsíc</option><option value="0" ${it.payLag === 0 ? 'selected' : ''}>za tento měsíc</option></select>` : ''}</td>
    <td class="acts"><button class="btn sm" data-imove="${i}" data-d="-1">▲</button><button class="btn sm" data-imove="${i}" data-d="1">▼</button><button class="btn sm danger" data-idel="${i}">×</button></td></tr>`).join('');
  $('#view').innerHTML = `<div class="chart-grid">
    <div class="chart-card"><h3>Hotely (příjmy)</h3>
      <table class="htable admin"><tbody>${hRows}</tbody></table>
      <div class="addrow"><input id="newHotel" placeholder="nový hotel, např. K"><button class="btn" id="addHotel" type="button">+ Přidat hotel</button></div>
    </div>
    <div class="chart-card"><h3>Položky výdajů</h3>
      <table class="htable admin"><thead><tr><th>Název</th><th>Typ</th><th>Výchozí částka</th><th>Platí se dne</th><th></th></tr></thead><tbody>${iRows}</tbody></table>
      <div class="addrow"><input id="newItem" placeholder="nový výdaj, např. Opravy"><select id="newItemKind"><option value="var">proměnlivý</option><option value="fix">pevný</option></select><button class="btn" id="addItem" type="button">+ Přidat výdaj</button></div>
    </div></div>`;
  $('#hint').textContent = 'Změny se ukládají hned. Přejmenování hotelu převede i jeho uložené částky. Pevné výdaje se v dalším měsíci předvyplní poslední zadanou částkou. Když výdaji nastavíte „Platí se dne“, objeví se s částkou zadaného měsíce v Nadcházejících událostech na domovské stránce OS.';
}

async function settingsChange(e) {
  const t = e.target;
  if (t.dataset.hren !== undefined) {
    const i = +t.dataset.hren, old = state.hotels[i], nu = t.value.trim();
    if (!nu || nu === old) { t.value = old; return; }
    if (state.hotels.includes(nu)) { toast('Takový hotel už existuje.', true); t.value = old; return; }
    if (await commit((d) => { d.hotels[i] = nu; d.hotelOff = d.hotelOff.map((x) => (x === old ? nu : x)); Object.values(d.months).forEach((r) => { if (r.inc && old in r.inc) { r.inc[nu] = r.inc[old]; delete r.inc[old]; } }); return d; })) toast('Hotel přejmenován');
    render();
  } else if (t.dataset.hon !== undefined) {
    const h = state.hotels[+t.dataset.hon], on = t.checked;
    if (await commit((d) => { d.hotelOff = d.hotelOff.filter((x) => x !== h); if (!on) d.hotelOff.push(h); return d; })) toast(on ? `${h} se počítá do obratu` : `${h} se nezapočítává do obratu`);
    render();
  } else if (t.dataset.iren !== undefined) {
    const i = +t.dataset.iren, nu = t.value.trim();
    if (!nu) { t.value = state.items[i].name; return; }
    if (await commit((d) => { d.items[i].name = nu; return d; })) toast('Uloženo');
  } else if (t.dataset.ikind !== undefined) {
    const i = +t.dataset.ikind;
    if (await commit((d) => { d.items[i].kind = t.value; return d; })) toast('Uloženo');
    render();
  } else if (t.dataset.ipay !== undefined) {
    const i = +t.dataset.ipay, v = t.value === 'last' ? 'last' : (t.value ? Number(t.value) : null);
    if (await commit((d) => { if (v) { d.items[i].payDay = v; if (d.items[i].payLag === undefined) d.items[i].payLag = 1; } else { delete d.items[i].payDay; delete d.items[i].payLag; } return d; })) toast(v ? 'Den platby uložen' : 'Den platby zrušen');
    render();
  } else if (t.dataset.ilag !== undefined) {
    const i = +t.dataset.ilag;
    if (await commit((d) => { d.items[i].payLag = Number(t.value); return d; })) toast('Uloženo');
  } else if (t.dataset.idef !== undefined) {
    const i = +t.dataset.idef, v = parseAmount(t.value);
    if (Number.isNaN(v)) { toast('Neplatná částka.', true); return; }
    if (await commit((d) => { d.items[i].def = v || 0; return d; })) toast('Uloženo');
  }
}

async function settingsClick(e) {
  const t = e.target.closest('button');
  if (!t) return;
  if (t.id === 'addHotel') {
    const v = $('#newHotel').value.trim();
    if (!v) return;
    if (state.hotels.includes(v)) { toast('Takový hotel už existuje.', true); return; }
    if (await commit((d) => { d.hotels.push(v); return d; })) toast('Hotel přidán');
    render();
  } else if (t.id === 'addItem') {
    const v = $('#newItem').value.trim();
    if (!v) return;
    const kind = $('#newItemKind').value;
    if (await commit((d) => { d.items.push({ id: uid(), name: v, kind, ...(kind === 'fix' ? { def: 0 } : {}) }); return d; })) toast('Výdaj přidán');
    render();
  } else if (t.dataset.hmove !== undefined || t.dataset.imove !== undefined) {
    const key = t.dataset.hmove !== undefined ? 'hotels' : 'items';
    const i = +(t.dataset.hmove ?? t.dataset.imove), j = i + +t.dataset.d;
    if (j < 0 || j >= state[key].length) return;
    if (await commit((d) => { [d[key][i], d[key][j]] = [d[key][j], d[key][i]]; return d; })) render();
  } else if (t.dataset.hdel !== undefined) {
    const i = +t.dataset.hdel, h = state.hotels[i];
    const has = Object.values(state.months).some((r) => r.inc && r.inc[h]);
    if (!confirm(`Smazat hotel ${h}?${has ? ' Smažou se i jeho uložené příjmy ve všech měsících.' : ''}`)) return;
    if (await commit((d) => { d.hotels.splice(i, 1); d.hotelOff = d.hotelOff.filter((x) => x !== h); Object.values(d.months).forEach((r) => { if (r.inc) delete r.inc[h]; }); return d; })) toast('Hotel smazán');
    render();
  } else if (t.dataset.idel !== undefined) {
    const i = +t.dataset.idel, it = state.items[i];
    const has = Object.values(state.months).some((r) => r.exp && r.exp[it.id]);
    if (!confirm(`Smazat výdaj „${it.name}“?${has ? ' Smažou se i jeho uložené částky ve všech měsících.' : ''}`)) return;
    if (await commit((d) => { d.items.splice(i, 1); Object.values(d.months).forEach((r) => { if (r.exp) delete r.exp[it.id]; }); return d; })) toast('Výdaj smazán');
    render();
  }
}

/* ================= Načtení dat z tabulky Hotel příjmy ================= */
async function loadSeed(btn) {
  const hasAny = Object.keys(state.months).length;
  if (hasAny && !confirm('Načíst data z tabulky Hotel příjmy (7/2022 – 10/2026)? Stejné měsíce se přepíšou, ostatní zůstanou.')) return;
  if (btn) btn.disabled = true;
  try {
    const r = await fetch(SEED_URL, { cache: 'no-store' });
    if (!r.ok) throw new Error('soubor s daty nenalezen');
    const j = await r.json();
    const ok = await commit((d) => {
      Object.assign(d.months, j.months);
      j.hotels.forEach((h) => { if (!d.hotels.includes(h)) d.hotels.push(h); });
      d.hotelOff = Array.from(new Set([...(d.hotelOff || []), ...(j.hotelOff || [])]));
      j.items.forEach((it) => { if (!d.items.some((x) => x.id === it.id)) d.items.push(it); else Object.assign(d.items.find((x) => x.id === it.id), { name: it.name, kind: it.kind }); });
      return d;
    });
    if (ok) { toast(`Načteno ${Object.keys(j.months).length} měsíců`); applyPreset('default'); }
  } catch (e) { toast('Načtení selhalo: ' + e.message, true); }
  if (btn) btn.disabled = false;
}

/* ================= Zadání měsíce ================= */
const dlg = $('#monthDlg');
const mf = $('#monthForm');
let dlgYm = null;

function fieldHtml(key, label, val, extra = '') {
  return `<label class="hfield">${esc(label)}<input data-key="${esc(key)}" inputmode="decimal" autocomplete="off" value="${esc(val === null || val === undefined ? '' : fmtN(val))}" placeholder="0" ${extra}></label>`;
}

function fillMonth(k) {
  dlgYm = k;
  mf.m.value = ymM(k); mf.y.value = ymY(k);
  const r = rec(k);
  $('#monthInfo').innerHTML = r
    ? `Upravujete uložený měsíc <strong>${ymLong(k)}</strong>. Přepište čísla a dejte <strong>Uložit</strong>.`
    : `Nový měsíc <strong>${ymLong(k)}</strong>. Pevné výdaje jsou předvyplněné, vyplňte příjmy a proměnlivé výdaje.`;
  $('#incGrid').innerHTML = state.hotels.map((h) => fieldHtml('inc:' + h, isOn(h) ? h : `${h} (mimo obrat)`, r?.inc?.[h])).join('');
  $('#varGrid').innerHTML = state.items.filter((i) => i.kind === 'var').map((i) => fieldHtml('exp:' + i.id, i.name, r?.exp?.[i.id])).join('') || '<p class="muted small">Žádné položky – přidáte je v Nastavení.</p>';
  $('#fixGrid').innerHTML = state.items.filter((i) => i.kind === 'fix').map((i) => {
    const saved = r?.exp?.[i.id];
    const val = r ? saved : fixedPrefill(k, i);
    return fieldHtml('exp:' + i.id, i.name, val, !r && val !== null ? 'data-prefill="1"' : '');
  }).join('') || '<p class="muted small">Žádné pevné výdaje – přidáte je v Nastavení.</p>';
  mf.note.value = r?.note || '';
  $('#clearMonthBtn').hidden = !r;
  recalc();
}

function readFields() {
  const out = { inc: {}, exp: {} }, bad = [];
  dlg.querySelectorAll('input[data-key]').forEach((el) => {
    const v = parseAmount(el.value);
    el.classList.toggle('invalid', Number.isNaN(v));
    if (Number.isNaN(v)) { bad.push(el); return; }
    if (v === null) return;
    const [kind, key] = el.dataset.key.split(/:(.*)/s);
    out[kind][key] = v;
  });
  return { ...out, bad };
}

function recalc() {
  const { inc, exp } = readFields();
  const varIds = new Set(state.items.filter((i) => i.kind === 'var').map((i) => i.id));
  const ti = Object.entries(inc).reduce((t, [h, v]) => t + (isOn(h) ? v : 0), 0), te = sumObj(exp);
  const tv = Object.entries(exp).reduce((t, [id, v]) => t + (varIds.has(id) ? v : 0), 0);
  $('#sumInc').textContent = fmtKc(ti);
  $('#sumVar').textContent = fmtKc(tv);
  $('#sumFix').textContent = fmtKc(te - tv);
  $('#totInc').textContent = fmtKc(ti);
  $('#totExp').textContent = fmtKc(te);
  const p = $('#totProfit');
  p.textContent = fmtKc(ti - te);
  p.className = ti - te < 0 ? 'neg' : '';
}

function openMonth(k) {
  fillMonth(k || lastFull());
  if (!dlg.open) dlg.showModal();
  const first = dlg.querySelector('#incGrid input');
  if (first && matchMedia('(pointer: fine)').matches) first.focus();
}

async function saveMonth() {
  const { inc, exp, bad } = readFields();
  if (bad.length) { toast('Některá čísla nejsou platná – jsou označená červeně.', true); bad[0].focus(); return; }
  const k = ym(+mf.y.value, +mf.m.value);
  const note = mf.note.value.trim();
  const empty = !Object.keys(inc).length && !Object.keys(exp).length && !note;
  if (empty) { toast('Není co uložit – vyplňte aspoň jednu částku.', true); return; }
  if (k !== dlgYm && rec(k) && !confirm(`${ymLong(k)} už má uložená data. Přepsat?`)) return;
  const ok = await commit((d) => { d.months[String(k)] = { inc, exp, ...(note ? { note } : {}) }; return d; });
  if (ok) { toast(`${ymLong(k)} uložen`); dlg.close(); render(); }
}

async function clearMonth() {
  const k = dlgYm;
  if (!rec(k) || !confirm(`Smazat všechny částky za ${ymLong(k)}?`)) return;
  if (await commit((d) => { delete d.months[String(k)]; return d; })) { toast('Měsíc smazán'); dlg.close(); render(); }
}

dlg.addEventListener('input', (e) => { if (e.target.dataset.key) { e.target.removeAttribute('data-prefill'); recalc(); } });
dlg.addEventListener('focusout', (e) => {
  const el = e.target;
  if (!el.dataset || !el.dataset.key) return;
  const v = parseAmount(el.value);
  if (v !== null && !Number.isNaN(v)) el.value = fmtN(v);
});
dlg.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) dlg.close(); });
mf.addEventListener('submit', (e) => { e.preventDefault(); saveMonth(); });
mf.m.addEventListener('change', () => fillMonth(ym(+mf.y.value, +mf.m.value)));
mf.y.addEventListener('change', () => fillMonth(ym(+mf.y.value, +mf.m.value)));
$('#clearMonthBtn').addEventListener('click', clearMonth);

/* ================= Tooltip ================= */
const tip = $('#tip');
function moveTip(ev) {
  if (tip.hidden) return;
  const pad = 14, w = tip.offsetWidth, h = tip.offsetHeight;
  let x = ev.clientX + pad, y = ev.clientY + pad;
  if (x + w > innerWidth - 8) x = ev.clientX - w - pad;
  if (y + h > innerHeight - 8) y = ev.clientY - h - pad;
  tip.style.left = x + 'px'; tip.style.top = y + 'px';
}
$('#view').addEventListener('mouseover', (e) => {
  const v = e.target.closest('[data-tip]');
  if (v) { tip.innerHTML = v.dataset.tip; tip.hidden = false; moveTip(e); return; }
  tip.hidden = true;
});
$('#view').addEventListener('mousemove', moveTip);
$('#view').addEventListener('mouseleave', () => { tip.hidden = true; });

/* ================= Export / záloha / toast ================= */
function download(name, content, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([content], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const csvCell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
const csvNum = (n) => (n ? String(Math.round(n * 100) / 100).replace('.', ',') : '');
function exportCsv() {
  const head = ['Měsíc', ...state.hotels, 'Příjmy celkem', ...state.items.map((i) => i.name), 'Výdaje celkem', 'Čistý zisk', 'Poznámka'];
  const rows = periodMonths().filter(hasData).map((k) => [ymLabel(k), ...state.hotels.map((h) => csvNum(incOf(k, h))), csvNum(incOf(k)),
    ...state.items.map((i) => csvNum(expOf(k, i.id))), csvNum(expOf(k)), csvNum(profitOf(k)), rec(k)?.note || '']);
  download(`hotel-${ymLabel(state.from).replace('/', '-')}_${ymLabel(state.to).replace('/', '-')}.csv`,
    '﻿' + [head, ...rows].map((r) => r.map(csvCell).join(';')).join('\r\n'), 'text/csv;charset=utf-8');
}
let tt;
function toast(msg, err) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast' + (err ? ' err' : '');
  t.hidden = false;
  clearTimeout(tt);
  tt = setTimeout(() => { t.hidden = true; }, err ? 6000 : 2200);
}

/* ================= Události ================= */
(function initSelects() {
  const opts = MONTHS.map((n, i) => `<option value="${i + 1}">${i + 1} – ${n}</option>`).join('');
  $('#fromM').innerHTML = opts; $('#toM').innerHTML = opts; mf.m.innerHTML = opts;
})();
['#fromM', '#fromY', '#toM', '#toY'].forEach((s) => $(s).addEventListener('change', readPeriodInputs));
document.querySelectorAll('[data-preset]').forEach((b) => b.addEventListener('click', () => applyPreset(b.dataset.preset)));
$('#tabs').addEventListener('click', (e) => { const t = e.target.closest('[data-tab]'); if (t) { state.tab = t.dataset.tab; render(); } });
document.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => { state.tab = b.dataset.go; render(); }));
$('#addBtn').addEventListener('click', () => openMonth(null));
$('#view').addEventListener('click', (e) => {
  if (e.target.id === 'seedBtn') { loadSeed(e.target); return; }
  if (state.tab === 'settings') { settingsClick(e); return; }
  const o = e.target.closest('[data-open]');
  if (o) { tip.hidden = true; openMonth(+o.dataset.open); }
});
$('#view').addEventListener('change', (e) => { if (state.tab === 'settings') settingsChange(e); });
$('#view').addEventListener('keydown', (e) => { if (state.tab === 'settings' && e.key === 'Enter' && e.target.matches('input')) { e.preventDefault(); e.target.blur(); } });

$('#moreBtn').addEventListener('click', (e) => { e.stopPropagation(); $('#moreMenu').hidden = !$('#moreMenu').hidden; });
document.addEventListener('click', (e) => { if (!e.target.closest('.dropdown')) $('#moreMenu').hidden = true; });
$('#moreMenu').addEventListener('click', (e) => {
  const act = e.target.dataset.act;
  if (!act) return;
  $('#moreMenu').hidden = true;
  if (act === 'settings') { state.tab = 'settings'; render(); }
  if (act === 'csv') exportCsv();
  if (act === 'seed') loadSeed();
  if (act === 'backup') download(`hotel-zaloha-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(snapshot(), null, 2), 'application/json');
  if (act === 'restore') $('#restoreFile').click();
  if (act === 'logout') { if (window.lyvusLogout) window.lyvusLogout(); else location.href = '../'; }
});
$('#restoreFile').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    const j = JSON.parse(await f.text());
    if (!j.months || typeof j.months !== 'object') throw new Error('Soubor neobsahuje měsíce.');
    if (!confirm(`Obnovit ${Object.keys(j.months).length} měsíců ze zálohy? Současná data budou nahrazena.`)) return;
    if (await commit(() => ({ months: j.months, hotels: j.hotels || state.hotels, hotelOff: j.hotelOff || [], items: j.items || state.items }))) { render(); toast('Záloha obnovena'); }
  } catch (err) { toast('Obnovení selhalo: ' + err.message, true); }
});

load();
