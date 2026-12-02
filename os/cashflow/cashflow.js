'use strict';
/* Cash flow – záznamy (měsíc, subjekt, částka) a součty podle subjektů, měsíců a období. */

// Více možných adres API (přímo na projektu i za přesměrováním /os); první funkční se zapamatuje.
const API_CANDIDATES = ['../api/cashflow/', '../api/cashflow', '/api/cashflow/', '/api/cashflow'];
let API = API_CANDIDATES[0];
let apiResolved = false;
const LS = { data: 'cashflow.data.v1', pwd: 'lyvus.os.pwd' };
const MONTHS = ['leden', 'únor', 'březen', 'duben', 'květen', 'červen', 'červenec', 'srpen', 'září', 'říjen', 'listopad', 'prosinec'];

/* ================= Pomocné ================= */
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nf = new Intl.NumberFormat('cs-CZ', { maximumFractionDigits: 2 });
const fmt = (n) => (n ? nf.format(Math.round(n * 100) / 100) : '');
const fmtKc = (n) => `${nf.format(Math.round((n || 0) * 100) / 100)} Kč`;
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const ym = (y, m) => y * 100 + m;                              // 2025-01 → 202501
const ymY = (k) => Math.floor(k / 100);
const ymM = (k) => k % 100;
const ymLabel = (k) => `${ymM(k)}/${ymY(k)}`;                  // 1/2025 – jako ve vaší tabulce
function ymAdd(k, d) {
  let y = ymY(k), m = ymM(k) + d;
  while (m > 12) { m -= 12; y++; }
  while (m < 1) { m += 12; y--; }
  return ym(y, m);
}
const pad2 = (n) => String(n).padStart(2, '0');
function fmtDT(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return isNaN(d) ? '' : `${pad2(d.getDate())}.${pad2(d.getMonth() + 1)}.${d.getFullYear()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
const pctTxt = (p) => (p === null || !isFinite(p) ? '–' : `${p >= 0 ? '▲ +' : '▼ '}${p.toFixed(1).replace('.', ',')} %`);
const pctOf = (a, b) => (b ? (a / b) * 100 : null);
const change = (now, prev) => (prev ? ((now - prev) / Math.abs(prev)) * 100 : null);
function sumRange(a, b, subj) {
  return state.entries.reduce((t, e) => (e.ym >= a && e.ym <= b && (!subj || e.subjekt === subj) ? t + e.castka : t), 0);
}
function cellEntries(k, subj) {
  return state.entries.filter((e) => e.ym === k && e.subjekt === subj)
    .sort((a, b) => String(a.vytvoreno || '').localeCompare(String(b.vytvoreno || '')));
}
function nowYm() { const d = new Date(); return ym(d.getFullYear(), d.getMonth() + 1); }
function lsGet(k, f) { try { const v = localStorage.getItem(k); return v == null ? f : JSON.parse(v); } catch { return f; } }
function lsSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } }

/** „16 000“, „335 693,00“, „-1 200 Kč“ → číslo; prázdné / nečíselné → null */
function parseAmount(s) {
  let t = String(s ?? '').replace(/[\s  ]/g, '').replace(/kč|czk/gi, '');
  if (!t || t === '-') return null;
  if (t.includes(',') && t.includes('.')) t = t.lastIndexOf(',') > t.lastIndexOf('.') ? t.replace(/\./g, '').replace(',', '.') : t.replace(/,/g, '');
  else t = t.replace(',', '.');
  const n = Number(t);
  return isFinite(n) ? n : null;
}
/** „1/2025“, „01.2025“, „2025-01“, „1-2025“ → 202501; jinak null */
function parseYm(s) {
  const t = String(s ?? '').trim();
  let m = t.match(/^(\d{1,2})\s*[/.\-]\s*(\d{4})$/);
  if (m && +m[1] >= 1 && +m[1] <= 12) return ym(+m[2], +m[1]);
  m = t.match(/^(\d{4})\s*[/.\-]\s*(\d{1,2})$/);
  if (m && +m[2] >= 1 && +m[2] <= 12) return ym(+m[1], +m[2]);
  return null;
}

/* ================= Stav ================= */
const state = {
  entries: [],      // { id, ym, subjekt, castka, poznamka }
  subjects: [],     // pořadí sloupců (jako ve vaší tabulce)
  subjectInfo: {},  // { AL: { nazev: 'Celý název' } }
  updatedAt: null,
  mode: 'server',
  pwd: localStorage.getItem(LS.pwd) || localStorage.getItem('cashflow.pwd') || '',
  from: null, to: null, preset: 'default',
  search: '',
  tab: 'matrix',
  subtotals: 'year',
  sort: { subjects: { key: 'total', dir: 'desc' }, entries: { key: 'ym', dir: 'desc' } },
  editingId: null,
  statsMode: 'period', statsSubject: '', statsMonth: null,
};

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
      const isJson = (r.headers.get('content-type') || '').includes('json');
      if (isJson) { API = url; apiResolved = true; return r; }
      last = last || r;
    } catch (e) { lastErr = e; }
  }
  if (last) return last;
  throw lastErr || new Error('API nedostupné');
}

async function load() {
  let r;
  try { r = await api('GET'); } catch { return startLocal('Server není dostupný.'); }
  const isJson = (r.headers.get('content-type') || '').includes('json');
  if (r.status === 401) return showLogin(state.pwd ? 'Nesprávné heslo.' : '');
  if (r.status === 503 && isJson) {
    const j = await r.json().catch(() => ({}));
    return startLocal(`Server není nastaven – chybí: ${(j.missing || []).join(', ')}. Viz README.`);
  }
  if (!r.ok || !isJson) return startLocal(`API není k dispozici (HTTP ${r.status}). Zkontrolujte, že je na GitHubu složka api a projekt na Vercelu má Preset Other.`);
  const j = await r.json();
  state.entries = j.entries || [];
  state.subjects = j.subjects || [];
  state.subjectInfo = j.subjectInfo || {};
  state.updatedAt = j.updatedAt || null;
  state.mode = 'server';
  showApp();
}

function startLocal(reason) {
  state.mode = 'local';
  const d = lsGet(LS.data, { entries: [], subjects: [], subjectInfo: {} });
  state.entries = d.entries || [];
  state.subjects = d.subjects || [];
  state.subjectInfo = d.subjectInfo || {};
  showApp(`<strong>Lokální režim:</strong> data se ukládají jen v tomto prohlížeči. ${esc(reason)}`);
}

/** Změna dat: fn dostane kopii {entries, subjects} a vrátí novou. Při souběžné změně se použije znovu na aktuální data. */
async function commit(fn) {
  const snap = () => JSON.parse(JSON.stringify({ entries: state.entries, subjects: state.subjects, subjectInfo: state.subjectInfo }));
  if (state.mode === 'local') {
    const next = fn(snap());
    Object.assign(state, next);
    lsSet(LS.data, next);
    return true;
  }
  try {
    for (let i = 0; i < 3; i++) {
      const next = fn(snap());
      const r = await api('PUT', { ...next, baseUpdatedAt: state.updatedAt });
      if (r.status === 409) {
        const g = await api('GET'); const j = await g.json();
        state.entries = j.entries || []; state.subjects = j.subjects || []; state.subjectInfo = j.subjectInfo || {}; state.updatedAt = j.updatedAt;
        continue;
      }
      if (r.status === 401) { showLogin('Přihlášení vypršelo.'); return false; }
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

/** Doplní nové subjekty na konec pořadí. */
function withSubjects(d) {
  const set = new Set(d.subjects);
  d.entries.forEach((e) => { if (!set.has(e.subjekt)) { set.add(e.subjekt); d.subjects.push(e.subjekt); } });
  d.subjectInfo = d.subjectInfo || {};
  return d;
}

/* ================= Obrazovky ================= */
// Heslo se zadává při vstupu do Lyvus OS – bez platného hesla zpět na přihlášení OS.
function showLogin(msg) {
  try { localStorage.removeItem(LS.pwd); localStorage.removeItem('cashflow.pwd'); } catch { /* ignore */ }
  location.replace('../?next=cashflow/' + (msg ? '&err=1' : ''));
}

function showApp(bannerHtml) {
  $('#loginScreen').hidden = true;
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
function dataRange() {
  if (!state.entries.length) { const n = nowYm(); return [ym(ymY(n), 1), ym(ymY(n), 12)]; }
  let a = Infinity, b = -Infinity;
  state.entries.forEach((e) => { a = Math.min(a, e.ym); b = Math.max(b, e.ym); });
  return [a, b];
}

function applyPreset(p) {
  const n = nowYm();
  const y = ymY(n);
  state.preset = p;
  // Výchozí: aktuální rok; v lednu až květnu i celý minulý rok
  if (p === 'default') { state.from = ym(ymM(n) <= 5 ? y - 1 : y, 1); state.to = ym(y, 12); }
  else if (p === 'year') { state.from = ym(y, 1); state.to = ym(y, 12); }
  else if (p === 'lastyear') { state.from = ym(y - 1, 1); state.to = ym(y - 1, 12); }
  else if (p === 'last12') { state.from = ymAdd(n, -11); state.to = n; }
  else { [state.from, state.to] = dataRange(); }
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
  state.from = Math.min(f, t);
  state.to = Math.max(f, t);
  state.preset = 'custom';
  syncPeriodInputs();
  render();
}

function monthsInRange() {
  const out = [];
  for (let k = state.from; k <= state.to && out.length < 600; k = ymAdd(k, 1)) out.push(k);
  return out;
}

function filtered() {
  const q = state.search.trim().toLowerCase();
  return state.entries.filter((e) => e.ym >= state.from && e.ym <= state.to && (!q || e.subjekt.toLowerCase().includes(q) || subjName(e.subjekt).toLowerCase().includes(q)));
}

/* ================= Vykreslení ================= */
function render() {
  const list = filtered();
  renderStats();
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('on', t.dataset.tab === state.tab));
  $('#subtotalWrap').hidden = state.tab !== 'matrix' && state.tab !== 'months';
  const view = $('#view');
  if (!state.entries.length && state.tab !== 'admin') {
    view.innerHTML = `<div class="empty">
      <p>Zatím žádná data.</p>
      <p><button type="button" class="btn primary" id="seedBtn">Načíst data z C-Out.xlsx</button></p>
      <p class="muted small">217 částek, 23 subjektů, 12/2024 – 11/2026. Případně vložte tabulku přes <strong>Vložit z tabulky</strong> nebo přidejte <strong>+ Nový záznam</strong>.</p>
    </div>`;
    $('#hint').textContent = '';
    return;
  }
  if (state.tab === 'matrix') renderMatrix(list);
  else if (state.tab === 'subjects') renderSubjects(list);
  else if (state.tab === 'months') renderMonths(list);
  else if (state.tab === 'stats') renderStatsView();
  else if (state.tab === 'admin') renderSubjectAdmin();
  else renderEntries(list);
}

/* Čtyři přehledy nahoře – vždy podle dnešního data, nezávisle na zvoleném období */
function renderStats() {
  const n = nowYm(), y = ymY(n), m = ymM(n);
  const d = new Date();
  const today = `${pad2(d.getDate())}.${pad2(d.getMonth() + 1)}.${d.getFullYear()}`;
  const ytd = sumRange(ym(y, 1), n);
  const l12from = ymAdd(n, -11);
  const last12 = sumRange(l12from, n);
  const prevYtd = sumRange(ym(y - 1, 1), ym(y - 1, m));
  const ch = change(ytd, prevYtd);
  // přehled za vybraný měsíc (výchozí aktuální), šipkami ‹ › se přepíná
  const km = state.kpiMonth || n;
  const mSum = sumRange(km, km), mPrev = sumRange(ymAdd(km, -12), ymAdd(km, -12));
  const mCh = change(mSum, mPrev);
  const MES = ['leden', 'únor', 'březen', 'duben', 'květen', 'červen', 'červenec', 'srpen', 'září', 'říjen', 'listopad', 'prosinec'];
  const monthTile = `<div class="stat month-tile" style="cursor:default">
    <span class="mt-nav"><button type="button" class="mt-btn" data-km="-1" aria-label="Předchozí měsíc">‹</button><b>${MES[ymM(km) - 1]} ${ymY(km)}</b><button type="button" class="mt-btn" data-km="1" aria-label="Další měsíc">›</button></span>
    <span class="n">${fmtKc(mSum)}</span>
    <span class="l">${mSum ? `Za měsíc · vs ${ymLabel(ymAdd(km, -12))} (${fmtKc(mPrev)}) <b class="${mCh === null ? '' : mCh >= 0 ? 'kpi-up' : 'kpi-down'}">${pctTxt(mCh)}</b>` : `Zatím bez částek · ${ymLabel(ymAdd(km, -12))} bylo ${fmtKc(mPrev)}`}${km !== n ? ' · <button type="button" class="link-btn" data-km="0">zpět na aktuální</button>' : ''}</span></div>`;
  const tiles = [
    [fmtKc(ytd), `Od začátku roku · 01.01.${y} – ${today}`, 'good'],
    [fmtKc(last12), `Posledních 12 měsíců · ${ymLabel(l12from)} – ${ymLabel(n)}`, ''],
    [fmtKc(last12 / 12), 'Průměr měsíčně · posledních 12 měsíců', ''],
    [pctTxt(ch), `Oproti loňsku · 1–${m}/${y} vs 1–${m}/${y - 1} (${fmtKc(prevYtd)})`, ch === null ? '' : ch >= 0 ? 'up' : 'down'],
  ];
  $('#stats').innerHTML = monthTile + tiles.map(([v, l, c]) =>
    `<div class="stat ${c === 'good' ? 'good' : ''}" style="cursor:default"><span class="n ${c === 'up' ? 'kpi-up' : c === 'down' ? 'kpi-down' : ''}">${v}</span><span class="l">${l}</span></div>`).join('');
}
document.getElementById('stats').addEventListener('click', (e) => {
  const b = e.target.closest('[data-km]');
  if (!b) return;
  const d = +b.dataset.km;
  state.kpiMonth = d === 0 ? null : ymAdd(state.kpiMonth || nowYm(), d);
  renderStats();
});

const subjName = () => '';          // subjekt má jen jeden název
const subjLabel = (code) => code;

/** Sloupce tabulky: všechny subjekty v uloženém pořadí (i bez částky), filtrované hledáním. */
function matrixSubjects(list) {
  const q = state.search.trim().toLowerCase();
  const all = [...state.subjects];
  list.forEach((e) => { if (!all.includes(e.subjekt)) all.push(e.subjekt); });
  return all.filter((x) => !q || x.toLowerCase().includes(q) || subjName(x).toLowerCase().includes(q));
}

function subjectOrder(list) {
  const present = new Set(list.map((e) => e.subjekt));
  const ordered = state.subjects.filter((s) => present.has(s));
  [...present].sort((a, b) => a.localeCompare(b, 'cs')).forEach((s) => { if (!ordered.includes(s)) ordered.push(s); });
  return ordered;
}

function groupKey(k) {
  if (state.subtotals === 'year') return String(ymY(k));
  if (state.subtotals === 'quarter') return `Q${Math.ceil(ymM(k) / 3)}/${ymY(k)}`;
  return null;
}

/* Tabulka měsíce × subjekty (jako ve vaší Google tabulce) */
function renderMatrix(list) {
  const subs = matrixSubjects(list);
  const cell = {}, count = {};
  list.forEach((e) => {
    const k = `${e.ym}|${e.subjekt}`;
    cell[k] = (cell[k] || 0) + e.castka;
    count[k] = (count[k] || 0) + 1;
  });
  const months = monthsInRange();
  const colTot = Object.fromEntries(subs.map((s) => [s, 0]));
  let grand = 0, cumul = 0;
  let grp = null, grpTot = Object.fromEntries(subs.map((s) => [s, 0])), grpSum = 0;
  const rows = [];
  const subtotalRow = (label) => `<tr class="total"><td>${esc(label)}</td>${subs.map((s) => `<td class="amt">${fmt(grpTot[s])}</td>`).join('')}<td class="amt">${fmt(grpSum)}</td><td></td></tr>`;

  months.forEach((k, i) => {
    const g = groupKey(k);
    if (grp !== null && g !== grp) { rows.push(subtotalRow(`Součet ${grp}`)); subs.forEach((s) => { grpTot[s] = 0; }); grpSum = 0; }
    grp = g;
    let rowSum = 0;
    const tds = subs.map((s) => {
      const key = `${k}|${s}`;
      const v = cell[key] || 0;
      rowSum += v; colTot[s] += v; grpTot[s] += v;
      return `<td class="amt cellbtn${v ? '' : ' zero'}" data-ym="${k}" data-s="${esc(s)}" title="${esc(s)} · ${ymLabel(k)}${count[key] > 1 ? ` · ${count[key]} záznamy` : ''}">${v ? fmt(v) : '·'}</td>`;
    }).join('');
    grpSum += rowSum; grand += rowSum; cumul += rowSum;
    rows.push(`<tr><td><strong>${ymLabel(k)}</strong></td>${tds}<td class="amt rowtot">${fmt(rowSum)}</td><td class="amt muted">${fmt(cumul)}</td></tr>`);
    if (i === months.length - 1 && grp !== null) rows.push(subtotalRow(`Součet ${grp}`));
  });

  $('#view').innerHTML = `<table class="matrix"><thead><tr><th>Měsíc</th>${subs.map((s) => `<th class="amt" title="${esc(subjLabel(s))}">${esc(s)}</th>`).join('')}<th class="amt rowtot">Celkem</th><th class="amt">Kumulativně</th></tr></thead>
    <tbody>${rows.join('')}
      <tr class="total"><td>Celkem za období</td>${subs.map((s) => `<td class="amt">${fmt(colTot[s])}</td>`).join('')}<td class="amt">${fmt(grand)}</td><td></td></tr>
    </tbody></table>`;
  $('#hint').textContent = 'Kliknutím na buňku zadáte nebo upravíte částku pro daný měsíc a subjekt.';
}

/* Součet podle subjektů */
function renderSubjects(list) {
  const agg = {};
  list.forEach((e) => {
    const a = agg[e.subjekt] || (agg[e.subjekt] = { subjekt: e.subjekt, total: 0, count: 0, months: new Set() });
    a.total += e.castka; a.count++; a.months.add(e.ym);
  });
  const rows = Object.values(agg).map((a) => ({ ...a, avg: a.total / a.months.size }));
  const grand = rows.reduce((s, r) => s + r.total, 0);
  const { key, dir } = state.sort.subjects;
  const m = dir === 'asc' ? 1 : -1;
  rows.sort((a, b) => (key === 'subjekt' ? a.subjekt.localeCompare(b.subjekt, 'cs') : a[key] - b[key]) * m);
  const max = Math.max(...rows.map((r) => Math.abs(r.total)), 1);
  const th = (k, l, cls = '') => `<th class="${cls}" data-sort-s="${k}">${l}${key === k ? `<span class="arrow">${dir === 'asc' ? '▲' : '▼'}</span>` : ''}</th>`;
  $('#view').innerHTML = `<table><thead><tr>${th('subjekt', 'Subjekt')}${th('total', 'Součet', 'amt')}<th class="amt">Podíl</th>${th('avg', 'Průměr / měsíc', 'amt')}${th('count', 'Záznamů', 'amt')}<th>Graf</th></tr></thead><tbody>
    ${rows.map((r) => `<tr class="subjrow" data-subj="${esc(r.subjekt)}"><td><strong>${esc(r.subjekt)}</strong></td><td class="amt">${fmt(r.total)}</td>
      <td class="amt muted">${grand ? ((r.total / grand) * 100).toFixed(1).replace('.', ',') + ' %' : ''}</td><td class="amt">${fmt(r.avg)}</td><td class="amt">${r.count}</td>
      <td class="bar-cell"><div class="bar solo"><span class="${r.total < 0 ? 'n' : 'p'}" style="width:${(Math.abs(r.total) / max) * 100}%"></span></div></td></tr>`).join('')}
    <tr class="total"><td>Celkem</td><td class="amt">${fmt(grand)}</td><td class="amt">100 %</td><td></td><td class="amt">${list.length}</td><td></td></tr>
  </tbody></table>`;
  $('#hint').textContent = 'Kliknutím na subjekt zobrazíte jeho záznamy.';
}

/* Součet podle měsíců */
function renderMonths(list) {
  const by = {};
  list.forEach((e) => { by[e.ym] = (by[e.ym] || 0) + e.castka; });
  const months = monthsInRange();
  const max = Math.max(...months.map((k) => Math.abs(by[k] || 0)), 1);
  let cumul = 0, grp = null, grpSum = 0, grand = 0;
  const rows = [];
  months.forEach((k, i) => {
    const g = groupKey(k);
    if (grp !== null && g !== grp) { rows.push(`<tr class="total"><td>Součet ${esc(grp)}</td><td class="amt">${fmt(grpSum)}</td><td></td><td></td></tr>`); grpSum = 0; }
    grp = g;
    const v = by[k] || 0;
    cumul += v; grpSum += v; grand += v;
    rows.push(`<tr><td><strong>${ymLabel(k)}</strong> <span class="muted">${MONTHS[ymM(k) - 1]}</span></td><td class="amt">${fmt(v)}</td><td class="amt muted">${fmt(cumul)}</td>
      <td class="bar-cell"><div class="bar solo"><span class="${v < 0 ? 'n' : 'p'}" style="width:${(Math.abs(v) / max) * 100}%"></span></div></td></tr>`);
    if (i === months.length - 1 && grp !== null) rows.push(`<tr class="total"><td>Součet ${esc(grp)}</td><td class="amt">${fmt(grpSum)}</td><td></td><td></td></tr>`);
  });
  $('#view').innerHTML = `<table><thead><tr><th>Měsíc</th><th class="amt">Součet</th><th class="amt">Kumulativně</th><th>Graf</th></tr></thead><tbody>${rows.join('')}
    <tr class="total"><td>Celkem za období</td><td class="amt">${fmt(grand)}</td><td></td><td></td></tr></tbody></table>`;
  $('#hint').textContent = '';
}

/* Seznam záznamů */
function renderEntries(list) {
  const { key, dir } = state.sort.entries;
  const m = dir === 'asc' ? 1 : -1;
  const rows = [...list].sort((a, b) => {
    const va = a[key], vb = b[key];
    if (typeof va === 'string') return String(va).localeCompare(String(vb), 'cs') * m;
    return ((va || 0) - (vb || 0)) * m || a.subjekt.localeCompare(b.subjekt, 'cs');
  });
  const th = (k, l, cls = '') => `<th class="${cls}" data-sort-e="${k}">${l}${key === k ? `<span class="arrow">${dir === 'asc' ? '▲' : '▼'}</span>` : ''}</th>`;
  const total = list.reduce((s, e) => s + e.castka, 0);
  $('#view').innerHTML = `<table><thead><tr>${th('ym', 'Měsíc')}${th('subjekt', 'Subjekt')}${th('castka', 'Částka', 'amt')}${th('poznamka', 'Poznámka')}</tr></thead><tbody>
    ${rows.map((e) => `<tr data-id="${esc(e.id)}"><td>${ymLabel(e.ym)}</td><td><strong>${esc(e.subjekt)}</strong></td><td class="amt ${e.castka < 0 ? 'neg' : ''}">${fmt(e.castka) || '0'}</td><td class="muted">${esc(e.poznamka || '')}</td></tr>`).join('')}
    <tr class="total"><td>Celkem</td><td>${rows.length} záznamů</td><td class="amt">${fmt(total)}</td><td></td></tr>
  </tbody></table>`;
  $('#hint').textContent = 'Kliknutím na řádek záznam upravíte.';
}

/* ================= Formulář záznamu ================= */
const eForm = $('#entryForm');
const eDlg = $('#entryDlg');

function fillSubjectList() {
  $('#subjectList').innerHTML = matrixSubjects([]).map((s) => `<option value="${esc(s)}" label="${esc(subjName(s))}">`).join('');
}

/** Otevře dialog. Bez entry = přidání nové částky (sčítá se k ostatním v daném měsíci a subjektu). */
function openEntry(entry, preset) {
  fillSubjectList();
  const k = entry ? entry.ym : (preset && preset.ym) || Math.min(nowYm(), state.to);
  eForm.m.value = ymM(k);
  eForm.y.value = ymY(k);
  eForm.subjekt.value = entry ? entry.subjekt : (preset && preset.subjekt) || '';
  setEditing(entry || null);
  eDlg.showModal();
  (eForm.subjekt.value ? eForm.castka : eForm.subjekt).focus();
}

function setEditing(entry) {
  state.editingId = entry ? entry.id : null;
  if (entry) {
    eForm.m.value = ymM(entry.ym); eForm.y.value = ymY(entry.ym); eForm.subjekt.value = entry.subjekt;
    eForm.castka.value = String(entry.castka).replace('.', ',');
    eForm.poznamka.value = entry.poznamka || '';
  } else {
    eForm.castka.value = '';
    eForm.poznamka.value = '';
  }
  $('#entryLegend').textContent = entry ? 'Upravit částku' : 'Přidat částku';
  $('#entrySubmit').textContent = entry ? 'Uložit změnu' : 'Přidat';
  $('#cancelEditBtn').hidden = !entry;
  $('#deleteBtn').hidden = !entry;
  $('#saveNextBtn').hidden = true;
  renderHistory();
}

function currentCell() {
  const subj = eForm.subjekt.value.trim();
  const y = +eForm.y.value, m = +eForm.m.value;
  return subj && y && m ? { k: ym(y, m), subj } : null;
}

function renderHistory() {
  const box = $('#historyBox');
  const c = currentCell();
  const list = c ? cellEntries(c.k, c.subj) : [];
  $('#entryTitle').textContent = c ? `${c.subj} · ${ymLabel(c.k)}` : 'Nový záznam';
  if (!c || !list.length) {
    box.hidden = !c;
    box.innerHTML = c ? `<h3>${esc(c.subj)} · ${ymLabel(c.k)}</h3><span class="muted">Zatím bez částky. Zadejte první částku níže.</span>` : '';
    return;
  }
  let run = 0;
  const rows = list.map((x) => {
    run += x.castka;
    return `<tr class="${x.id === state.editingId ? 'editing' : ''}"><td class="amt">${x.castka >= 0 ? '+' : ''}${fmt(x.castka) || '0'}</td>
      <td class="amt muted">= ${fmt(run) || '0'}</td><td class="muted">${fmtDT(x.vytvoreno) || '—'}</td><td class="muted">${esc(x.poznamka || '')}</td>
      <td style="text-align:right"><button type="button" data-hedit="${esc(x.id)}" title="Upravit">✎</button><button type="button" data-hdel="${esc(x.id)}" title="Smazat">✕</button></td></tr>`;
  }).join('');
  box.hidden = false;
  box.innerHTML = `<h3>Historie: ${esc(c.subj)} · ${ymLabel(c.k)}</h3><table>${rows}
    <tr class="hsum"><td class="amt">${fmt(run) || '0'}</td><td colspan="4">celkem (${list.length}× zadáno)</td></tr></table>`;
}

async function saveEntry() {
  const castka = parseAmount(eForm.castka.value);
  const subjekt = eForm.subjekt.value.trim();
  if (!subjekt) { eForm.subjekt.focus(); return; }
  if (castka === null) { toast('Zadejte částku (např. 16 000).', true); eForm.castka.focus(); return; }
  const rec = { ym: ym(+eForm.y.value, +eForm.m.value), subjekt, castka, poznamka: eForm.poznamka.value.trim() };
  const id = state.editingId;
  const ok = await commit((d) => {
    if (id) d.entries = d.entries.map((e) => (e.id === id ? { ...e, ...rec, upraveno: new Date().toISOString() } : e));
    else d.entries.push({ id: uid(), ...rec, vytvoreno: new Date().toISOString() });
    return withSubjects(d);
  });
  if (!ok) return;
  render();
  const total = cellEntries(rec.ym, subjekt).reduce((t, e) => t + e.castka, 0);
  toast(id ? 'Změna uložena' : `Přidáno – ${subjekt} ${ymLabel(rec.ym)} celkem ${fmtKc(total)}`);
  setEditing(null);            // dialog zůstane otevřený pro další částku
  fillSubjectList();
  eForm.castka.focus();
}

async function deleteEntry(id) {
  if (!id || !confirm('Opravdu smazat tuto částku?')) return;
  if (await commit((d) => { d.entries = d.entries.filter((e) => e.id !== id); return withSubjects(d); })) {
    render();
    if (state.editingId === id) setEditing(null); else renderHistory();
    toast('Smazáno');
  }
}

eForm.addEventListener('submit', (e) => { e.preventDefault(); saveEntry(); });
$('#deleteBtn').addEventListener('click', () => deleteEntry(state.editingId));
$('#cancelEditBtn').addEventListener('click', () => setEditing(null));
['m', 'y'].forEach((n) => eForm[n].addEventListener('change', renderHistory));
eForm.subjekt.addEventListener('input', renderHistory);
$('#historyBox').addEventListener('click', (e) => {
  const ed = e.target.closest('[data-hedit]');
  if (ed) { const en = state.entries.find((x) => x.id === ed.dataset.hedit); if (en) setEditing(en); return; }
  const del = e.target.closest('[data-hdel]');
  if (del) deleteEntry(del.dataset.hdel);
});
eDlg.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) eDlg.close(); });

/* ================= Tooltip s historií částek ================= */
const tip = $('#tip');
function showTip(html, ev) { tip.innerHTML = html; tip.hidden = false; moveTip(ev); }
function moveTip(ev) {
  if (tip.hidden) return;
  const pad = 14, w = tip.offsetWidth, h = tip.offsetHeight;
  let x = ev.clientX + pad, y = ev.clientY + pad;
  if (x + w > innerWidth - 8) x = ev.clientX - w - pad;
  if (y + h > innerHeight - 8) y = ev.clientY - h - pad;
  tip.style.left = x + 'px'; tip.style.top = y + 'px';
}
function cellTipHtml(k, subj) {
  const list = cellEntries(k, subj);
  if (!list.length) return `<div class="t-head">${esc(subj)} · ${ymLabel(k)}</div><span class="muted">Bez částky – kliknutím přidáte.</span>`;
  let run = 0;
  const rows = list.map((x) => { run += x.castka; return `<tr><td class="amt">${x.castka >= 0 ? '+' : ''}${fmt(x.castka) || '0'}</td><td class="muted">${fmtDT(x.vytvoreno) || 'import'}</td><td class="muted">${esc(x.poznamka || '')}</td></tr>`; }).join('');
  return `<div class="t-head">${esc(subj)} · ${ymLabel(k)}</div><table>${rows}<tr class="t-sum"><td class="amt">${fmt(run)}</td><td colspan="2">celkem (${list.length}×)</td></tr></table>`;
}
$('#view').addEventListener('mouseover', (e) => {
  const c = e.target.closest('.cellbtn');
  if (c) { showTip(cellTipHtml(+c.dataset.ym, c.dataset.s), e); return; }
  const v = e.target.closest('[data-tip]');
  if (v) { showTip(v.dataset.tip, e); return; }
  tip.hidden = true;
});
$('#view').addEventListener('mousemove', moveTip);
$('#view').addEventListener('mouseleave', () => { tip.hidden = true; });

/* ================= Statistiky ================= */
function hbars(rows, total) {
  if (!rows.length) return '<p class="muted">Žádná data.</p>';
  const max = Math.max(...rows.map((r) => Math.abs(r.v)), 1);
  return `<div class="hbars">${rows.map((r) => `<span class="lbl">${esc(r.label)}</span>
    <span class="track"><span class="fill" style="display:block;width:${(Math.abs(r.v) / max) * 100}%"></span></span>
    <span class="val">${fmtKc(r.v)}</span><span class="pct">${total ? (pctOf(r.v, total)).toFixed(1).replace('.', ',') + ' %' : ''}</span>`).join('')}</div>`;
}

/** Sloupcový graf po měsících (volitelně se šedým loňským srovnáním). */
function vbars(points, opts = {}) {
  if (!points.length) return '<p class="muted">Žádná data.</p>';
  const W = 1000, H = 260, L = 64, R = 10, T = 12, B = 34;
  const hasPrev = points.some((p) => p.prev);
  const max = Math.max(...points.map((p) => Math.max(Math.abs(p.v), Math.abs(p.prev || 0))), 1);
  const nice = (() => { const e = Math.pow(10, Math.floor(Math.log10(max))); const f = max / e; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * e; })();
  const iw = W - L - R, ih = H - T - B, slot = iw / points.length;
  const bw = Math.max(2, Math.min(42, slot * (hasPrev ? 0.36 : 0.62)));
  const y = (v) => T + ih - (Math.abs(v) / nice) * ih;
  const every = Math.ceil(points.length / 18);
  let g = '';
  for (let i = 0; i <= 4; i++) {
    const v = (nice / 4) * i, yy = y(v);
    g += `<line class="gl" x1="${L}" x2="${W - R}" y1="${yy}" y2="${yy}"/><text class="ax" x="${L - 8}" y="${yy + 4}" text-anchor="end">${nf.format(v)}</text>`;
  }
  points.forEach((p, i) => {
    const cx = L + slot * i + slot / 2;
    const tipHtml = esc(`<div class="t-head">${p.label}</div>${fmtKc(p.v)}${opts.total ? ` · ${pctOf(p.v, opts.total).toFixed(1).replace('.', ',')} % z celku` : ''}${hasPrev ? `<br><span class="muted">o rok dříve: ${fmtKc(p.prev || 0)} (${pctTxt(change(p.v, p.prev || 0))})</span>` : ''}`);
    const bx = hasPrev ? cx + 1 : cx - bw / 2;
    g += `<g data-tip="${tipHtml}">`;
    if (hasPrev) g += `<rect class="vb prev" x="${cx - bw - 1}" y="${y(p.prev || 0)}" width="${bw}" height="${Math.max(0, T + ih - y(p.prev || 0))}" rx="3"/>`;
    g += `<rect class="vb" x="${bx}" y="${y(p.v)}" width="${bw}" height="${Math.max(0, T + ih - y(p.v))}" rx="3"/>`;
    g += `<rect class="hit" x="${L + slot * i}" y="${T}" width="${slot}" height="${ih}"/></g>`;
    if (i % every === 0) g += `<text class="ax" x="${cx}" y="${H - 12}" text-anchor="middle">${p.short || p.label}</text>`;
  });
  const legend = hasPrev ? `<div class="vlegend"><span><i style="background:var(--accent)"></i>${esc(opts.curLabel || 'letos')}</span><span><i style="background:rgba(255,255,255,.18)"></i>${esc(opts.prevLabel || 'loni')}</span></div>` : '';
  return `<svg class="vchart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(opts.title || 'graf')}">${g}</svg>${legend}`;
}

function kpis(items) {
  return `<div class="stats-kpis">${items.map(([v, l, c]) => `<div class="k"><b class="${c || ''}">${v}</b><span>${l}</span></div>`).join('')}</div>`;
}
const updown = (p) => (p === null ? '' : p >= 0 ? 'kpi-up' : 'kpi-down');

function renderStatsView() {
  const allSubs = subjectOrder(state.entries);
  const monthsWithData = [...new Set(state.entries.map((e) => e.ym))].sort((a, b) => b - a);
  if (!state.statsSubject || !allSubs.includes(state.statsSubject)) state.statsSubject = allSubs[0] || '';
  if (!state.statsMonth || !monthsWithData.includes(state.statsMonth)) state.statsMonth = monthsWithData.find((k) => k <= nowYm()) || monthsWithData[0];
  const mode = state.statsMode;
  const ctl = `<div class="stats-ctl">
    <span class="muted">Statistika:</span>
    <select id="stMode">
      <option value="period" ${mode === 'period' ? 'selected' : ''}>za období (${ymLabel(state.from)} – ${ymLabel(state.to)})</option>
      <option value="subject" ${mode === 'subject' ? 'selected' : ''}>jednoho subjektu</option>
      <option value="month" ${mode === 'month' ? 'selected' : ''}>jednoho měsíce</option>
    </select>
    ${mode === 'subject' ? `<select id="stSubject">${allSubs.map((x) => `<option value="${esc(x)}" ${x === state.statsSubject ? 'selected' : ''}>${esc(subjLabel(x))}</option>`).join('')}</select>` : ''}
    ${mode === 'month' ? `<select id="stMonth">${monthsWithData.map((k) => `<option value="${k}" ${k === state.statsMonth ? 'selected' : ''}>${ymLabel(k)} – ${MONTHS[ymM(k) - 1]}</option>`).join('')}</select>` : ''}
    ${mode !== 'month' ? '<span class="muted small">Období změníte nahoře.</span>' : ''}
  </div>`;
  let body = '';
  const months = monthsInRange();
  const shift = (k) => ymAdd(k, -12);

  if (mode === 'period') {
    const list = filtered();
    const total = list.reduce((t, e) => t + e.castka, 0);
    const prevTotal = sumRange(shift(state.from), shift(state.to));
    const byM = {}; list.forEach((e) => { byM[e.ym] = (byM[e.ym] || 0) + e.castka; });
    const byS = {}; list.forEach((e) => { byS[e.subjekt] = (byS[e.subjekt] || 0) + e.castka; });
    const mVals = months.map((k) => [k, byM[k] || 0]);
    const nonZero = mVals.filter(([, v]) => v);
    const best = nonZero.slice().sort((a, b) => b[1] - a[1])[0];
    const worst = nonZero.slice().sort((a, b) => a[1] - b[1])[0];
    const ch = change(total, prevTotal);
    body = kpis([
      [fmtKc(total), `Celkem ${ymLabel(state.from)} – ${ymLabel(state.to)}`],
      [fmtKc(months.length ? total / months.length : 0), `Průměr na měsíc (${months.length} měs.)`],
      [pctTxt(ch), `Proti stejnému období loni (${fmtKc(prevTotal)})`, updown(ch)],
      [best ? ymLabel(best[0]) : '–', best ? `Nejsilnější měsíc · ${fmtKc(best[1])}` : 'Nejsilnější měsíc'],
      [worst ? ymLabel(worst[0]) : '–', worst ? `Nejslabší měsíc s pohybem · ${fmtKc(worst[1])}` : 'Nejslabší měsíc'],
      [String(Object.keys(byS).length), 'Subjektů s částkou'],
    ]) +
    `<div class="chart-card"><h3>Podíl měsíců na celku</h3>${vbars(mVals.map(([k, v]) => ({ label: `${ymLabel(k)} – ${MONTHS[ymM(k) - 1]}`, short: ymLabel(k), v })), { total, title: 'Podíl měsíců' })}</div>` +
    `<div class="chart-card"><h3>Podíl subjektů na celku</h3>${hbars(Object.entries(byS).map(([code, v]) => ({ label: subjLabel(code), v })).sort((a, b) => b.v - a.v), total)}</div>`;
  } else if (mode === 'subject') {
    const subj = state.statsSubject;
    const list = state.entries.filter((e) => e.subjekt === subj && e.ym >= state.from && e.ym <= state.to);
    const total = list.reduce((t, e) => t + e.castka, 0);
    const all = sumRange(state.from, state.to);
    const prevTotal = sumRange(shift(state.from), shift(state.to), subj);
    const byM = {}; list.forEach((e) => { byM[e.ym] = (byM[e.ym] || 0) + e.castka; });
    const active = Object.keys(byM).length;
    const best = Object.entries(byM).sort((a, b) => b[1] - a[1])[0];
    const ch = change(total, prevTotal);
    const share = pctOf(total, all);
    body = kpis([
      [fmtKc(total), `${esc(subj)} celkem ${ymLabel(state.from)} – ${ymLabel(state.to)}`],
      [share === null ? '–' : share.toFixed(1).replace('.', ',') + ' %', `Podíl na celku (${fmtKc(all)})`],
      [fmtKc(months.length ? total / months.length : 0), 'Průměr na měsíc'],
      [`${active} / ${months.length}`, 'Měsíců s částkou'],
      [best ? ymLabel(+best[0]) : '–', best ? `Nejvyšší měsíc · ${fmtKc(best[1])}` : 'Nejvyšší měsíc'],
      [pctTxt(ch), `Proti stejnému období loni (${fmtKc(prevTotal)})`, updown(ch)],
    ]) +
    `<div class="chart-card"><h3>${esc(subj)} po měsících – vybrané období vs. o rok dříve</h3>${vbars(months.map((k) => ({ label: `${ymLabel(k)} – ${MONTHS[ymM(k) - 1]}`, short: ymLabel(k), v: byM[k] || 0, prev: sumRange(shift(k), shift(k), subj) })), { total, title: subj, curLabel: 'vybrané období', prevLabel: 'o rok dříve' })}</div>`;
  } else {
    const k = state.statsMonth;
    const list = state.entries.filter((e) => e.ym === k);
    const total = list.reduce((t, e) => t + e.castka, 0);
    const prevM = sumRange(ymAdd(k, -1), ymAdd(k, -1));
    const lastY = sumRange(shift(k), shift(k));
    const byS = {}; list.forEach((e) => { byS[e.subjekt] = (byS[e.subjekt] || 0) + e.castka; });
    const top = Object.entries(byS).sort((a, b) => b[1] - a[1])[0];
    body = kpis([
      [fmtKc(total), `Celkem ${ymLabel(k)} – ${MONTHS[ymM(k) - 1]}`],
      [pctTxt(change(total, prevM)), `Proti ${ymLabel(ymAdd(k, -1))} (${fmtKc(prevM)})`, updown(change(total, prevM))],
      [pctTxt(change(total, lastY)), `Proti ${ymLabel(shift(k))} (${fmtKc(lastY)})`, updown(change(total, lastY))],
      [String(Object.keys(byS).length), 'Subjektů s částkou'],
      [top ? esc(top[0]) : '–', top ? `Největší subjekt · ${fmtKc(top[1])}` : 'Největší subjekt'],
    ]) +
    `<div class="chart-card"><h3>Podíl subjektů v měsíci ${ymLabel(k)}</h3>${hbars(Object.entries(byS).map(([code, v]) => ({ label: subjLabel(code), v })).sort((a, b) => b.v - a.v), total)}</div>`;
  }
  $('#view').innerHTML = ctl + body;
  $('#hint').textContent = 'Najetím myší na sloupec grafu zobrazíte částku, podíl a srovnání s loňskem.';
  const m = $('#stMode'); if (m) m.onchange = () => { state.statsMode = m.value; render(); };
  const ss = $('#stSubject'); if (ss) ss.onchange = () => { state.statsSubject = ss.value; render(); };
  const sm = $('#stMonth'); if (sm) sm.onchange = () => { state.statsMonth = +sm.value; render(); };
}


/* ================= Správa subjektů ================= */
function renderSubjectAdmin() {
  const stats = {};
  state.entries.forEach((e) => { const s = stats[e.subjekt] || (stats[e.subjekt] = { n: 0, sum: 0 }); s.n++; s.sum += e.castka; });
  const subs = matrixSubjects([]);
  const rows = subs.map((code, i) => `<tr>
      <td style="white-space:nowrap"><span class="col-move">
        <button type="button" data-smove="-1" data-code="${esc(code)}" ${i === 0 ? 'disabled' : ''} title="Posunout doleva">▲</button>
        <button type="button" data-smove="1" data-code="${esc(code)}" ${i === subs.length - 1 ? 'disabled' : ''} title="Posunout doprava">▼</button></span></td>
      <td><input class="s-code" data-code="${esc(code)}" value="${esc(code)}"></td>
      <td class="amt">${stats[code] ? stats[code].n : 0}</td>
      <td class="amt">${stats[code] ? fmt(stats[code].sum) : ''}</td>
      <td style="text-align:right"><button type="button" class="btn small danger" data-sdel="${esc(code)}">Smazat</button></td>
    </tr>`).join('');
  $('#view').innerHTML = `<div class="stats-ctl">
      <strong>Nový subjekt:</strong>
      <input id="newCode" placeholder="Název subjektu, např. AL nebo Alza" style="width:320px">
      <button type="button" class="btn primary" id="addSubj">+ Přidat subjekt</button>
    </div>
    <table><thead><tr><th style="width:90px">Pořadí</th><th>Subjekt</th><th class="amt">Záznamů</th><th class="amt">Součet celkem</th><th></th></tr></thead>
    <tbody>${rows || '<tr><td colspan="5" class="empty">Zatím žádné subjekty.</td></tr>'}</tbody></table>`;
  $('#hint').textContent = 'Název uložíte Enterem nebo kliknutím mimo pole – změní se ve všech záznamech. Zadáte-li název jiného existujícího subjektu, oba se sloučí. Šipky určují pořadí sloupců v tabulce.';
}

async function addSubject() {
  const code = $('#newCode').value.trim();
  if (!code) { $('#newCode').focus(); return; }
  if (state.subjects.includes(code)) { toast(`Subjekt ${code} už existuje.`, true); return; }
  if (await commit((d) => { d.subjects.push(code); return d; })) {
    render(); toast(`Subjekt ${code} přidán`);
  }
}

async function renameSubject(oldCode, input) {
  const code = input.value.trim();
  if (!code || code === oldCode) { input.value = oldCode; return; }
  const exists = state.subjects.includes(code) || state.entries.some((e) => e.subjekt === code);
  if (exists && !confirm(`Subjekt „${code}“ už existuje. Sloučit „${oldCode}“ do „${code}“? Všechny záznamy se převedou pod „${code}“ a částky se sečtou.`)) { input.value = oldCode; return; }
  const ok = await commit((d) => {
    d.entries = d.entries.map((e) => (e.subjekt === oldCode ? { ...e, subjekt: code } : e));
    d.subjectInfo = d.subjectInfo || {};
    if (exists) d.subjects = d.subjects.filter((x) => x !== oldCode);
    else d.subjects = d.subjects.map((x) => (x === oldCode ? code : x));
    if (d.subjectInfo[oldCode]) { if (!d.subjectInfo[code] || !d.subjectInfo[code].nazev) d.subjectInfo[code] = d.subjectInfo[oldCode]; delete d.subjectInfo[oldCode]; }
    return withSubjects(d);
  });
  if (ok) { render(); toast(exists ? `${oldCode} sloučen do ${code}` : `${oldCode} přejmenován na ${code}`); } else input.value = oldCode;
}

async function moveSubject(code, dir) {
  const ok = await commit((d) => {
    matrixSubjects([]).forEach((x) => { if (!d.subjects.includes(x)) d.subjects.push(x); });
    const i = d.subjects.indexOf(code), j = i + dir;
    if (i >= 0 && j >= 0 && j < d.subjects.length) [d.subjects[i], d.subjects[j]] = [d.subjects[j], d.subjects[i]];
    return d;
  });
  if (ok) render();
}

async function deleteSubject(code) {
  const list = state.entries.filter((e) => e.subjekt === code);
  const sum = list.reduce((t, e) => t + e.castka, 0);
  const msg = list.length ? `Smazat subjekt ${code} a všech jeho ${list.length} záznamů (celkem ${fmtKc(sum)})? Tuto akci nelze vrátit.` : `Smazat subjekt ${code}?`;
  if (!confirm(msg)) return;
  if (await commit((d) => { d.entries = d.entries.filter((e) => e.subjekt !== code); d.subjects = d.subjects.filter((x) => x !== code); if (d.subjectInfo) delete d.subjectInfo[code]; return d; })) {
    render(); toast(`Subjekt ${code} smazán`);
  }
}

$('#view').addEventListener('change', (e) => {
  const c = e.target.closest('.s-code'); if (c) renameSubject(c.dataset.code, c);
});
$('#view').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.id === 'newCode') addSubject();
  if (e.key === 'Enter' && e.target.matches('.s-code')) e.target.blur();
});

/* ================= Výchozí data (C-Out.xlsx) ================= */
async function loadSeed(btn) {
  btn.disabled = true;
  btn.textContent = 'Načítám…';
  try {
    const r = await fetch('data/c-out.json');
    if (!r.ok) throw new Error('soubor s daty nenalezen');
    const j = await r.json();
    const ok = await commit(() => withSubjects({ entries: j.entries, subjects: j.subjects || [], subjectInfo: j.subjectInfo || {} }));
    if (ok) { state.tab = 'matrix'; applyPreset('default'); toast(`Načteno ${j.entries.length} částek z C-Out.xlsx`); }
  } catch (err) {
    toast('Načtení selhalo: ' + err.message, true);
    btn.disabled = false;
    btn.textContent = 'Načíst data z C-Out.xlsx';
  }
}

/* ================= Import z tabulky ================= */
/**
 * Široký formát (jako Google tabulka): řádek s „Month / From“ a subjekty, pak řádky „1/2025 | 16 000 | …“.
 * Dlouhý formát: „měsíc ; subjekt ; částka“ na řádek.
 */
function parseImport(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n').filter((l) => l.trim());
  const split = (l) => (l.includes('\t') ? l.split('\t') : l.split(/;/));
  const rows = lines.map(split);
  const skipCol = /^(celkem|total|suma|součet|soucet|sum)$/i;
  const out = [];
  for (let h = 0; h < rows.length - 1; h++) {
    const header = rows[h];
    if (parseYm(header[0])) continue;
    const dataRows = rows.slice(h + 1).filter((r) => parseYm(r[0]));
    const subjCols = header.map((c, i) => ({ i, name: String(c || '').trim() })).filter((c) => c.i > 0 && c.name && !skipCol.test(c.name));
    if (dataRows.length && subjCols.length >= 2) {
      dataRows.forEach((r) => {
        const k = parseYm(r[0]);
        subjCols.forEach(({ i, name }) => {
          const v = parseAmount(r[i]);
          if (v) out.push({ ym: k, subjekt: name, castka: v });
        });
      });
      return { entries: out, subjects: subjCols.map((c) => c.name), format: 'tabulka měsíce × subjekty' };
    }
  }
  rows.forEach((r) => {
    const k = parseYm(r[0]);
    const v = parseAmount(r[2]);
    if (k && r[1] && String(r[1]).trim() && v !== null) out.push({ ym: k, subjekt: String(r[1]).trim(), castka: v, poznamka: String(r[3] || '').trim() });
  });
  const subjects = [...new Set(out.map((e) => e.subjekt))];
  return { entries: out, subjects, format: 'seznam měsíc ; subjekt ; částka' };
}

let parsedImport = null;
function previewImport() {
  parsedImport = parseImport($('#importText').value);
  const p = parsedImport;
  const box = $('#importPreview');
  if (!$('#importText').value.trim()) { box.hidden = true; $('#importGo').disabled = true; return; }
  box.hidden = false;
  if (!p.entries.length) {
    box.innerHTML = '<span class="neg">V textu jsem nenašel žádné hodnoty. Zkopírujte tabulku i s řádkem názvů subjektů (Month / From, AL, BA…).</span>';
    $('#importGo').disabled = true;
    return;
  }
  const yms = p.entries.map((e) => e.ym);
  const total = p.entries.reduce((s, e) => s + e.castka, 0);
  const usedSet = new Set(p.entries.map((e) => e.subjekt));
  const used = p.subjects.filter((x) => usedSet.has(x));
  box.innerHTML = `Rozpoznáno: <strong>${p.format}</strong><br>
    <strong>${p.entries.length}</strong> hodnot · <strong>${used.length}</strong> subjektů s hodnotami (${used.map(esc).join(', ')})<br>
    Období ${ymLabel(Math.min(...yms))} – ${ymLabel(Math.max(...yms))} · součet <strong>${fmtKc(total)}</strong>`;
  $('#importGo').disabled = false;
}
$('#importText').addEventListener('input', previewImport);
$('#importBtn').addEventListener('click', () => { $('#importText').value = ''; previewImport(); $('#importDlg').showModal(); $('#importText').focus(); });
$('#importDlg').addEventListener('click', (e) => { if (e.target.closest('[data-close]')) $('#importDlg').close(); });
$('#importForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!parsedImport || !parsedImport.entries.length) return;
  const mode = $('#importMode').value;
  if (mode === 'replace' && !confirm('Opravdu nahradit všechna stávající data?')) return;
  const at = new Date().toISOString();
  const incoming = parsedImport.entries.map((x) => ({ id: uid(), poznamka: 'import z tabulky', vytvoreno: at, ...x }));
  const ok = await commit((d) => {
    if (mode === 'replace') { d.entries = incoming; d.subjects = [...parsedImport.subjects]; }
    else if (mode === 'append') { d.entries.push(...incoming); }
    else {
      const keys = new Set(incoming.map((x) => `${x.ym}|${x.subjekt}`));
      d.entries = d.entries.filter((x) => !keys.has(`${x.ym}|${x.subjekt}`)).concat(incoming);
    }
    parsedImport.subjects.forEach((s) => { if (!d.subjects.includes(s)) d.subjects.push(s); });
    return withSubjects(d);
  });
  if (!ok) return;
  $('#importDlg').close();
  state.tab = 'matrix';
  applyPreset('default');
  toast(`Importováno ${incoming.length} hodnot`);
});

/* ================= Export / záloha ================= */
function download(name, content, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([content], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const csvCell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
const csvNum = (n) => (n ? String(Math.round(n * 100) / 100).replace('.', ',') : '');

function exportMatrix() {
  const list = filtered();
  const subs = subjectOrder(list);
  const cell = {};
  list.forEach((e) => { const k = `${e.ym}|${e.subjekt}`; cell[k] = (cell[k] || 0) + e.castka; });
  const lines = [['Month / From', ...subs, 'CELKEM'].map(csvCell).join(';')];
  monthsInRange().forEach((k) => {
    const vals = subs.map((s) => cell[`${k}|${s}`] || 0);
    lines.push([csvCell(ymLabel(k)), ...vals.map(csvNum), csvNum(vals.reduce((a, b) => a + b, 0))].join(';'));
  });
  download(`cashflow-tabulka-${ymLabel(state.from).replace('/', '-')}_${ymLabel(state.to).replace('/', '-')}.csv`, '﻿' + lines.join('\r\n'), 'text/csv;charset=utf-8');
}
function exportList() {
  const lines = [['Měsíc', 'Subjekt', 'Částka', 'Poznámka'].map(csvCell).join(';')];
  filtered().sort((a, b) => a.ym - b.ym).forEach((e) => lines.push([csvCell(ymLabel(e.ym)), csvCell(e.subjekt), csvNum(e.castka) || '0', csvCell(e.poznamka)].join(';')));
  download('cashflow-zaznamy.csv', '﻿' + lines.join('\r\n'), 'text/csv;charset=utf-8');
}

/* ================= Toast ================= */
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
function initPeriodSelects() {
  const opts = MONTHS.map((n, i) => `<option value="${i + 1}">${i + 1} – ${n}</option>`).join('');
  $('#fromM').innerHTML = opts; $('#toM').innerHTML = opts; eForm.m.innerHTML = opts;
}
initPeriodSelects();

$('#loginForm').addEventListener('submit', (e) => {
  e.preventDefault();
  state.pwd = $('#loginPwd').value;
  localStorage.setItem(LS.pwd, state.pwd);
  load();
});
['#fromM', '#fromY', '#toM', '#toY'].forEach((s) => $(s).addEventListener('change', readPeriodInputs));
document.querySelectorAll('[data-preset]').forEach((b) => b.addEventListener('click', () => applyPreset(b.dataset.preset)));
$('#search').addEventListener('input', (e) => { state.search = e.target.value; render(); });
$('#tabs').addEventListener('click', (e) => { const t = e.target.closest('[data-tab]'); if (t) { state.tab = t.dataset.tab; render(); } });
$('#subtotals').addEventListener('change', (e) => { state.subtotals = e.target.value; render(); });
$('#addBtn').addEventListener('click', () => openEntry(null));
$('#statsBtn').addEventListener('click', () => { state.tab = 'stats'; render(); });

$('#view').addEventListener('click', (e) => {
  if (e.target.id === 'addSubj') { addSubject(); return; }
  if (e.target.id === 'seedBtn') { loadSeed(e.target); return; }
  const mv = e.target.closest('[data-smove]'); if (mv) { moveSubject(mv.dataset.code, +mv.dataset.smove); return; }
  const sd = e.target.closest('[data-sdel]'); if (sd) { deleteSubject(sd.dataset.sdel); return; }
  const c = e.target.closest('.cellbtn');
  if (c) { tip.hidden = true; openEntry(null, { ym: +c.dataset.ym, subjekt: c.dataset.s }); return; }
  const sr = e.target.closest('.subjrow');
  if (sr) { state.tab = 'entries'; state.search = sr.dataset.subj; $('#search').value = sr.dataset.subj; render(); return; }
  const row = e.target.closest('tr[data-id]');
  if (row) { const en = state.entries.find((x) => x.id === row.dataset.id); if (en) openEntry(en); return; }
  const ss = e.target.closest('[data-sort-s]');
  if (ss) { const k = ss.dataset.sortS; const cur = state.sort.subjects; state.sort.subjects = { key: k, dir: cur.key === k && cur.dir === 'desc' ? 'asc' : (k === 'subjekt' ? 'asc' : 'desc') }; render(); return; }
  const se = e.target.closest('[data-sort-e]');
  if (se) { const k = se.dataset.sortE; const cur = state.sort.entries; state.sort.entries = { key: k, dir: cur.key === k && cur.dir === 'asc' ? 'desc' : 'asc' }; render(); }
});

$('#moreBtn').addEventListener('click', (e) => { e.stopPropagation(); $('#moreMenu').hidden = !$('#moreMenu').hidden; });
document.addEventListener('click', (e) => { if (!e.target.closest('.dropdown')) $('#moreMenu').hidden = true; });
$('#moreMenu').addEventListener('click', (e) => {
  const act = e.target.dataset.act;
  if (!act) return;
  $('#moreMenu').hidden = true;
  if (act === 'csvMatrix') exportMatrix();
  if (act === 'csvList') exportList();
  if (act === 'backup') download(`cashflow-zaloha-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify({ entries: state.entries, subjects: state.subjects, subjectInfo: state.subjectInfo }, null, 2), 'application/json');
  if (act === 'restore') $('#restoreFile').click();
  if (act === 'logout') { localStorage.removeItem(LS.pwd); localStorage.removeItem('cashflow.pwd'); location.href = '../'; }
});
$('#restoreFile').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    const j = JSON.parse(await f.text());
    if (!Array.isArray(j.entries)) throw new Error('Soubor neobsahuje záznamy.');
    if (!confirm(`Obnovit ${j.entries.length} záznamů ze zálohy? Současná data budou nahrazena.`)) return;
    if (await commit(() => withSubjects({ entries: j.entries, subjects: j.subjects || [], subjectInfo: j.subjectInfo || {} }))) { applyPreset('default'); toast('Záloha obnovena'); }
  } catch (err) { toast('Obnovení selhalo: ' + err.message, true); }
});

load();
