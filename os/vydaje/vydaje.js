'use strict';
/* Výdaje – přehled pravidelných plateb: trvalé příkazy, pojištění, investice, splátky. */

const S = window.LyvusSchedule;
const API_CANDIDATES = ['../api/vydaje', '../api/vydaje/', '/api/vydaje', '/api/vydaje/'];
let API = API_CANDIDATES[0];
let apiResolved = false;
const LS = { data: 'vydaje.data.v1', pwd: 'lyvus.os.pwd' };
const SEED_URL = 'data/vydaje-seed.json';
const MONTHS = ['leden', 'únor', 'březen', 'duben', 'květen', 'červen', 'červenec', 'srpen', 'září', 'říjen', 'listopad', 'prosinec'];
const GROUPS = { trvaly: 'Trvalé příkazy', pojisteni: 'Pojištění', investice: 'Investice', splatka: 'Splátky', jine: 'Ostatní' };
const NO_COMPANY = '__none';

/* ---------- pomocné ---------- */
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nf = new Intl.NumberFormat('cs-CZ', { maximumFractionDigits: 2 });
const nf0 = new Intl.NumberFormat('cs-CZ', { maximumFractionDigits: 0 });
const fmtKc = (n) => `${nf.format(Math.round((n || 0) * 100) / 100)} Kč`;
const fmtN = (n) => nf.format(Math.round((n || 0) * 100) / 100);
const uid = () => 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const DNY = ['ne', 'po', 'út', 'st', 'čt', 'pá', 'so'];
function parseAmount(s) {
  let t = String(s ?? '').replace(/[\s  ]/g, '').replace(/kč|czk/gi, '');
  if (!t) return null;
  if (t.includes(',') && t.includes('.')) t = t.lastIndexOf(',') > t.lastIndexOf('.') ? t.replace(/\./g, '').replace(',', '.') : t.replace(/,/g, '');
  else t = t.replace(',', '.');
  const n = Number(t);
  return isFinite(n) ? n : NaN;
}
function lsGet(k, f) { try { const v = localStorage.getItem(k); return v == null ? f : JSON.parse(v); } catch { return f; } }
function lsSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } }
const WDAYS_ACC = ['neděli', 'pondělí', 'úterý', 'středu', 'čtvrtek', 'pátek', 'sobotu'];
const dayTxt = (p) => (p.freq === 'w' ? `každou ${WDAYS_ACC[Number(p.weekday) || 0]}`.replace('každou pondělí', 'každé pondělí').replace('každou úterý', 'každé úterý').replace('každou čtvrtek', 'každý čtvrtek').replace('každou pátek', 'každý pátek') : p.freq === 'once' ? (p.date ? p.date.split('-').reverse().map(Number).join('. ') : '') : p.day === 'last' ? 'posl. den' : `${p.day}.`);
const freqTxt = (p) => {
  const f = S.FREQ[p.freq] || '';
  if (p.freq === 'y') return `${f} (${MONTHS[(Number(p.month) || 1) - 1]})`;
  if (p.freq === 'q' || p.freq === 'h') return `${f} (od ${MONTHS[(Number(p.month) || 1) - 1]})`;
  return f;
};

/* ---------- stav ---------- */
const now = new Date();
const state = {
  payments: [], updatedAt: null, mode: 'server',
  pwd: localStorage.getItem(LS.pwd) || '',
  year: now.getFullYear(), company: '', group: '', tab: 'list',
};
const visible = () => state.payments.filter((p) =>
  (!state.company || (state.company === NO_COMPANY ? !p.company : p.company === state.company)) &&
  (!state.group || p.group === state.group));
const active = (list) => list.filter((p) => p.active !== false);
/** Průměr na měsíc za příštích 12 měsíců (respektuje začátek a konec platby). */
function avg12(p) {
  let t = 0, y = now.getFullYear(), m = now.getMonth() + 1;
  for (let i = 0; i < 12; i++) { t += S.amountIn(p, y, m); m++; if (m > 12) { m = 1; y++; } }
  return t / 12;
}

/* ---------- server ---------- */
async function apiFetch(url, method, body) {
  return fetch(url, { method, cache: 'no-store', headers: { 'Content-Type': 'application/json', 'x-app-password': encodeURIComponent(state.pwd) }, body: body ? JSON.stringify(body) : undefined });
}
async function api(method, body) {
  if (apiResolved) return apiFetch(API, method, body);
  let last = null, err = null;
  for (const url of API_CANDIDATES) {
    try {
      const r = await apiFetch(url, method, body);
      if ((r.headers.get('content-type') || '').includes('json')) { API = url; apiResolved = true; return r; }
      last = last || r;
    } catch (e) { err = e; }
  }
  if (last) return last;
  throw err || new Error('API nedostupné');
}
async function load() {
  let r;
  try { r = await api('GET'); } catch { return startLocal('Server není dostupný.'); }
  const isJson = (r.headers.get('content-type') || '').includes('json');
  if (r.status === 401) return showLogin(state.pwd ? 'bad' : '');
  if (r.status === 503 && isJson) { const j = await r.json().catch(() => ({})); return startLocal(`Server není nastaven – chybí: ${(j.missing || []).join(', ')}.`); }
  if (!r.ok || !isJson) return startLocal(`API není k dispozici (HTTP ${r.status}).`);
  const j = await r.json();
  state.payments = Array.isArray(j.payments) ? j.payments : [];
  state.updatedAt = j.updatedAt || null;
  state.mode = 'server';
  showApp();
  // první spuštění: v databázi ještě nic není → rovnou načíst platby ze screenshotů
  if (!Array.isArray(j.payments) || !j.payments.length) await loadSeed(true);
}
function startLocal(reason) {
  state.mode = 'local';
  state.payments = lsGet(LS.data, { payments: [] }).payments || [];
  showApp(`<strong>Lokální režim:</strong> data se ukládají jen v tomto prohlížeči. ${esc(reason)}`);
  if (!state.payments.length) loadSeed(true);
}
async function commit(fn) {
  const copy = () => JSON.parse(JSON.stringify(state.payments));
  if (state.mode === 'local') { state.payments = fn(copy()); lsSet(LS.data, { payments: state.payments }); return true; }
  try {
    for (let i = 0; i < 3; i++) {
      const next = fn(copy());
      const r = await api('PUT', { payments: next, baseUpdatedAt: state.updatedAt });
      if (r.status === 409) { const g = await (await api('GET')).json(); state.payments = g.payments || []; state.updatedAt = g.updatedAt; continue; }
      if (r.status === 401) { showLogin('bad'); return false; }
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).message || r.status);
      state.payments = next;
      state.updatedAt = (await r.json()).updatedAt;
      return true;
    }
    throw new Error('data se opakovaně měnila, zkuste to znovu');
  } catch (e) { toast('Uložení se nezdařilo: ' + e.message, true); return false; }
}
function showLogin(msg) {
  try { localStorage.removeItem(LS.pwd); } catch { /* ignore */ }
  location.replace('../?next=vydaje/' + (msg ? '&err=1' : ''));
}
function showApp(bannerHtml) {
  $('#app').hidden = false;
  const b = $('#modeBadge');
  b.textContent = state.mode === 'server' ? 'Uloženo v cloudu' : 'Lokální režim';
  b.className = 'mode' + (state.mode === 'local' ? ' local' : '');
  $('#banner').hidden = !bannerHtml;
  $('#banner').innerHTML = bannerHtml || '';
  render();
}

/* ---------- filtry ---------- */
function renderFilters() {
  const ys = [];
  for (let y = now.getFullYear() - 1; y <= now.getFullYear() + 2; y++) ys.push(y);
  $('#yearSel').innerHTML = ys.map((y) => `<option ${y === state.year ? 'selected' : ''}>${y}</option>`).join('');
  const comps = Array.from(new Set(state.payments.map((p) => p.company).filter(Boolean))).sort((a, b) => a.localeCompare(b, 'cs'));
  const hasNone = state.payments.some((p) => !p.company);
  $('#companySel').innerHTML = `<option value="">všechny</option>${comps.map((c) => `<option ${c === state.company ? 'selected' : ''}>${esc(c)}</option>`).join('')}${hasNone ? `<option value="${NO_COMPANY}" ${state.company === NO_COMPANY ? 'selected' : ''}>bez firmy</option>` : ''}`;
  $('#companyList').innerHTML = comps.map((c) => `<option value="${esc(c)}">`).join('');
  const used = new Set(state.payments.map((p) => p.group));
  $('#groupChips').innerHTML = `<button class="chip ${!state.group ? 'on' : ''}" data-group="">Vše</button>` +
    Object.entries(GROUPS).filter(([k]) => used.has(k)).map(([k, v]) => `<button class="chip ${state.group === k ? 'on' : ''}" data-group="${k}">${v}</button>`).join('');
}

/* ---------- přehledy ---------- */
function renderKpis() {
  const list = active(visible());
  const y = state.year, cy = now.getFullYear(), cm = now.getMonth() + 1;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const monthly = list.reduce((t, p) => t + avg12(p), 0);
  const yearTot = list.reduce((t, p) => t + S.perYear(p, y), 0);
  const refM = y === cy ? cm : 1;
  let monthTot = 0, monthLeft = 0, ytd = 0;
  const ytdEnd = y < cy ? new Date(y, 11, 31) : today;
  list.forEach((p) => {
    const a = Number(p.amount) || 0;
    monthTot += S.amountIn(p, y, refM);
    const mStart = new Date(y, refM - 1, 1), mEnd = new Date(y, refM, 0);
    monthLeft += S.occurrences(p, y !== cy ? mStart : (today > mStart ? today : mStart), mEnd).length * a;
    if (y <= cy) ytd += S.occurrences(p, new Date(y, 0, 1), ytdEnd).length * a;
  });
  const ytdLbl = y < cy ? `Zaplaceno za celý rok ${y}` : y === cy ? `Zaplaceno od začátku roku · 1. 1. – ${today.getDate()}. ${today.getMonth() + 1}. ${y}` : `Od začátku roku ${y} · zatím nic`;
  const tiles = [
    [`${nf0.format(Math.round(monthly))} Kč`, 'Měsíčně se platí (průměr příštích 12 měsíců)'],
    [fmtKc(monthTot), `${MONTHS[refM - 1]} ${y} · zbývá zaplatit ${fmtKc(monthLeft)}`],
    [fmtKc(ytd), ytdLbl],
    [fmtKc(yearTot), `Celkem za rok ${y}`],
  ];
  $('#stats').innerHTML = tiles.map(([v, l], i) => `<div class="stat ${i === 0 ? 'good' : ''}" style="cursor:default"><span class="n">${v}</span><span class="l">${esc(l)}</span></div>`).join('');
}

/* ---------- vykreslení ---------- */
function render() {
  renderFilters();
  renderKpis();
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('on', t.dataset.tab === state.tab));
  if (!state.payments.length) {
    $('#view').innerHTML = `<div class="empty"><p>Zatím žádné platby.</p>
      <p><button type="button" class="btn primary" id="seedBtn">Načíst trvalé příkazy a splátky</button></p>
      <p class="muted small">Trvalé příkazy Lyvus Properties s.r.o., Lyvus Marketing s.r.o., Ing. Hoai Vu Nguyen a splátky. Nebo přidejte první platbu tlačítkem <strong>+ Přidat platbu</strong>.</p></div>`;
    $('#hint').textContent = '';
    return;
  }
  if (state.tab === 'cal') renderCal();
  else if (state.tab === 'next') renderNext();
  else renderList();
}

/** Nejbližší termín platby od dneška (nebo null). */
function nextDate(p) {
  if (p.active === false) return null;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const to = new Date(today); to.setDate(to.getDate() + 400);
  return S.occurrences(p, today, to)[0] || null;
}
function renderList() {
  const y = state.year;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const rows = visible().map((p) => ({ p, d: nextDate(p) }))
    .sort((a, b) => (a.d ? a.d.getTime() : Infinity) - (b.d ? b.d.getTime() : Infinity) || a.p.name.localeCompare(b.p.name, 'cs'));
  let sumM = 0, sumY = 0, curMonth = null;
  const tr = rows.map(({ p, d }) => {
    const on = p.active !== false;
    const yAmt = S.perYear(p, y);
    if (on) { sumM += avg12(p); sumY += yAmt; }
    const diff = d ? Math.round((d - today) / 864e5) : null;
    const mk = d ? d.getFullYear() * 100 + d.getMonth() : 'x';
    let head = '';
    if (mk !== curMonth) {
      curMonth = mk;
      head = `<tr class="mhead"><td colspan="6">${d ? `${MONTHS[d.getMonth()]} ${d.getFullYear()}` : 'Bez dalšího termínu / neaktivní'}</td></tr>`;
    }
    return `${head}<tr class="mrow ${on ? '' : 'inactive'} ${diff !== null && diff <= 3 ? 'soon' : ''}" data-edit="${esc(p.id)}">
      <td class="nowrap">${d ? `<b>${d.getDate()}. ${d.getMonth() + 1}.</b> <span class="muted">${DNY[d.getDay()]}</span><small class="sub">${diff === 0 ? 'dnes' : diff === 1 ? 'zítra' : `za ${diff} ${diff < 5 ? 'dny' : 'dní'}`}</small>` : '<span class="muted">–</span>'}</td>
      <td><b>${esc(p.name)}</b><small class="sub">${esc(GROUPS[p.group] || '')}${p.company ? ' · ' + esc(p.company) : ''}${on ? '' : ' · neaktivní'}</small></td>
      <td class="muted nowrap hide-m">${esc(p.account || '')}</td>
      <td class="muted hide-m">${esc(freqTxt(p))} · ${esc(dayTxt(p))}</td>
      <td class="num strong">${fmtN(p.amount)}</td>
      <td class="num muted hide-m">${fmtN(yAmt)}</td></tr>`;
  }).join('');
  $('#view').innerHTML = `<div class="table-wrap vy-group"><table class="htable vy-list">
    <thead><tr><th>Příští platba</th><th>Platba</th><th class="hide-m">Účet</th><th class="hide-m">Kdy</th><th class="num">Částka</th><th class="num hide-m">Za rok ${y}</th></tr></thead>
    <tbody>${tr}</tbody>
    <tfoot><tr><td colspan="2">Celkem ${rows.length} plateb · ≈ ${nf0.format(Math.round(sumM))} Kč měsíčně</td><td class="hide-m"></td><td class="hide-m"></td><td class="num"></td><td class="num hide-m">${fmtN(sumY)}</td></tr></tfoot>
  </table></div>`;
  $('#hint').textContent = 'Seřazeno podle nejbližšího termínu. Kliknutím na platbu ji upravíte. Skupinu nebo firmu vyberete nahoře.';
}

function renderCal() {
  const y = state.year;
  const list = active(visible());
  const groups = Object.keys(GROUPS).filter((g) => list.some((p) => p.group === g));
  const data = Array.from({ length: 12 }, (_, i) => {
    const m = i + 1, row = { m, tot: 0, g: {} };
    groups.forEach((g) => { row.g[g] = list.filter((p) => p.group === g).reduce((t, p) => t + S.amountIn(p, y, m), 0); row.tot += row.g[g]; });
    return row;
  });
  const max = Math.max(...data.map((r) => r.tot), 1);
  const avg = data.reduce((t, r) => t + r.tot, 0) / 12;
  const W = 1000, H = 250, L = 70, R = 10, T = 12, B = 30, iw = W - L - R, ih = H - T - B, slot = iw / 12, bw = slot * 0.56;
  const step = niceStep(max / 4), hi = Math.ceil(max / step) * step;
  const yy = (v) => T + (1 - v / hi) * ih;
  let g = '';
  for (let v = 0; v <= hi + step / 2; v += step) g += `<line class="gl" x1="${L}" x2="${W - R}" y1="${yy(v)}" y2="${yy(v)}"/><text class="ax" x="${L - 8}" y="${yy(v) + 4}" text-anchor="end">${kTxt(v)}</text>`;
  data.forEach((r, i) => {
    const cx = L + slot * i + slot / 2;
    const tipHtml = esc(`<div class="t-head">${MONTHS[i]} ${y}</div><b>${fmtKc(r.tot)}</b><br>${groups.map((gk) => `${GROUPS[gk]}: ${fmtKc(r.g[gk])}`).join('<br>')}`);
    const isNow = y === now.getFullYear() && i === now.getMonth();
    g += `<g data-tip="${tipHtml}"><rect class="vb ${r.tot > avg * 1.15 ? 'hi' : ''} ${isNow ? 'cur' : ''}" x="${cx - bw / 2}" y="${yy(r.tot)}" width="${bw}" height="${ih - (yy(r.tot) - T)}" rx="4"/><rect class="hit" x="${L + slot * i}" y="${T}" width="${slot}" height="${ih}"/></g>`;
    g += `<text class="ax" x="${cx}" y="${H - 10}" text-anchor="middle">${i + 1}/${String(y).slice(2)}</text>`;
  });
  g += `<line class="avgl" x1="${L}" x2="${W - R}" y1="${yy(avg)}" y2="${yy(avg)}"/><text class="ax" x="${W - R}" y="${yy(avg) - 5}" text-anchor="end">průměr ${kTxt(avg)}</text>`;
  const table = `<div class="table-wrap"><table class="htable">
    <thead><tr><th>Měsíc</th>${groups.map((gk) => `<th class="num">${GROUPS[gk]}</th>`).join('')}<th class="num">Celkem</th></tr></thead>
    <tbody>${data.map((r) => `<tr><td>${r.m}/${y} <span class="muted">${MONTHS[r.m - 1]}</span></td>${groups.map((gk) => `<td class="num">${r.g[gk] ? fmtN(r.g[gk]) : '–'}</td>`).join('')}<td class="num strong">${fmtN(r.tot)}</td></tr>`).join('')}</tbody>
    <tfoot><tr><td>Rok ${y}</td>${groups.map((gk) => `<td class="num">${fmtN(data.reduce((t, r) => t + r.g[gk], 0))}</td>`).join('')}<td class="num">${fmtN(data.reduce((t, r) => t + r.tot, 0))}</td></tr></tfoot>
  </table></div>`;
  $('#view').innerHTML = `<div class="chart-card"><h3>Kolik se platí v jednotlivých měsících · ${y}</h3><svg class="vchart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Platby po měsících">${g}</svg>
    <p class="muted small">Výrazněji jsou měsíce o víc než 15 % nad průměrem (např. čtvrtletní a roční platby).</p></div>${table}`;
  $('#hint').textContent = 'Najetím na sloupec uvidíte rozpis podle skupin.';
}

function renderNext() {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const to = new Date(today); to.setDate(to.getDate() + 60);
  const items = [];
  active(visible()).forEach((p) => S.occurrences(p, today, to).forEach((d) => items.push({ p, d })));
  items.sort((a, b) => a.d - b.d || a.p.name.localeCompare(b.p.name, 'cs'));
  let curMonth = -1, sum = 0;
  const rows = items.map(({ p, d }) => {
    const diff = Math.round((d - today) / 864e5);
    let head = '';
    if (d.getMonth() !== curMonth) { curMonth = d.getMonth(); head = `<tr class="mhead"><td colspan="4">${MONTHS[curMonth]} ${d.getFullYear()} · ${fmtKc(items.filter((x) => x.d.getMonth() === curMonth && x.d.getFullYear() === d.getFullYear()).reduce((t, x) => t + (+x.p.amount || 0), 0))}</td></tr>`; }
    sum += +p.amount || 0;
    return `${head}<tr class="mrow ${diff <= 3 ? 'soon' : ''}" data-edit="${esc(p.id)}"><td class="nowrap"><b>${d.getDate()}. ${d.getMonth() + 1}.</b> <span class="muted">${DNY[d.getDay()]}</span></td>
      <td>${esc(p.name)}<small class="sub">${esc(GROUPS[p.group] || '')}${p.company ? ' · ' + esc(p.company) : ''}</small></td>
      <td class="muted nowrap">${diff === 0 ? 'dnes' : diff === 1 ? 'zítra' : `za ${diff} ${diff < 5 ? 'dny' : 'dní'}`}</td><td class="num strong">${fmtN(p.amount)}</td></tr>`;
  }).join('');
  $('#view').innerHTML = `<div class="table-wrap"><table class="htable vy-next"><tbody>${rows || '<tr><td class="muted">V příštích 60 dnech nic.</td></tr>'}</tbody>
    <tfoot><tr><td colspan="3">Celkem za 60 dní</td><td class="num">${fmtN(sum)}</td></tr></tfoot></table></div>`;
  $('#hint').textContent = 'Platby na příštích 60 dní. Nejbližší se ukazují i na domovské stránce OS v Nadcházejících událostech.';
}

function niceStep(v) { if (v <= 0) return 1; const e = Math.pow(10, Math.floor(Math.log10(v))); const f = v / e; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * e; }
const kTxt = (v) => (Math.abs(v) >= 1e6 ? nf.format(v / 1e6) + ' mil.' : Math.abs(v) >= 1e3 ? nf0.format(v / 1e3) + ' tis.' : nf0.format(v));

/* ---------- dialog platby ---------- */
const dlg = $('#payDlg'), pf = $('#payForm');
let editId = null;
(function initForm() {
  pf.group.innerHTML = Object.entries(GROUPS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('');
  pf.freq.innerHTML = Object.entries(S.FREQ).map(([k, v]) => `<option value="${k}">${v}</option>`).join('');
  pf.day.innerHTML = Array.from({ length: 31 }, (_, i) => `<option value="${i + 1}">${i + 1}.</option>`).join('') + '<option value="last">poslední den</option>';
  pf.month.innerHTML = MONTHS.map((m, i) => `<option value="${i + 1}">${m}</option>`).join('');
  pf.weekday.innerHTML = [1, 2, 3, 4, 5, 6, 0].map((d) => `<option value="${d}">${['neděle', 'pondělí', 'úterý', 'středa', 'čtvrtek', 'pátek', 'sobota'][d]}</option>`).join('');
})();
function syncFreq() {
  const f = pf.freq.value;
  dlg.querySelectorAll('[data-show]').forEach((el) => {
    const t = el.dataset.show;
    el.hidden = t === 'once' ? f !== 'once' : t === 'anchor' ? !['q', 'h', 'y'].includes(f) : t === 'week' ? f !== 'w' : t === 'mday' ? (f === 'once' || f === 'w') : f === 'once';
  });
  const lbl = dlg.querySelector('[data-show="anchor"]');
  if (lbl) lbl.firstChild.textContent = f === 'y' ? 'Měsíc platby' : 'První měsíc v roce';
}
pf.freq.addEventListener('change', syncFreq);
function openPay(id) {
  const p = state.payments.find((x) => x.id === id) || { freq: 'm', day: 1, month: now.getMonth() + 1, group: state.group || 'trvaly', company: state.company && state.company !== NO_COMPANY ? state.company : '', active: true };
  editId = id || null;
  $('#payTitle').textContent = id ? 'Upravit platbu' : 'Nová platba';
  pf.name.value = p.name || '';
  pf.amount.value = p.amount ? fmtN(p.amount) : '';
  pf.group.value = p.group || 'trvaly';
  pf.freq.value = p.freq || 'm';
  pf.day.value = String(p.day || 1);
  pf.month.value = String(p.month || 1);
  pf.weekday.value = String(p.weekday ?? 3);
  pf.date.value = p.date || '';
  pf.company.value = p.company || '';
  pf.account.value = p.account || '';
  pf.from.value = p.from || '';
  pf.to.value = p.to || '';
  pf.note.value = p.note || '';
  pf.active.checked = p.active !== false;
  $('#delBtn').hidden = !id;
  syncFreq();
  dlg.showModal();
}
pf.addEventListener('submit', async (e) => {
  e.preventDefault();
  const amount = parseAmount(pf.amount.value);
  if (!pf.name.value.trim()) { toast('Vyplňte název.', true); return; }
  if (amount === null || Number.isNaN(amount)) { toast('Neplatná částka.', true); pf.amount.focus(); return; }
  const f = pf.freq.value;
  if (f === 'once' && !pf.date.value) { toast('Vyplňte datum jednorázové platby.', true); return; }
  const p = {
    id: editId || uid(), name: pf.name.value.trim(), amount, freq: f, group: pf.group.value,
    company: pf.company.value.trim(), account: pf.account.value.trim(), active: pf.active.checked,
  };
  if (f === 'once') p.date = pf.date.value;
  else {
    if (f === 'w') p.weekday = Number(pf.weekday.value);
    else p.day = pf.day.value === 'last' ? 'last' : Number(pf.day.value);
    if (['q', 'h', 'y'].includes(f)) p.month = Number(pf.month.value);
    if (pf.from.value) p.from = pf.from.value;
    if (pf.to.value) p.to = pf.to.value;
  }
  if (pf.note.value.trim()) p.note = pf.note.value.trim();
  const ok = await commit((list) => { const i = list.findIndex((x) => x.id === p.id); if (i >= 0) list[i] = p; else list.push(p); return list; });
  if (ok) { dlg.close(); toast('Uloženo'); render(); }
});
$('#delBtn').addEventListener('click', async () => {
  const p = state.payments.find((x) => x.id === editId);
  if (!p || !confirm(`Smazat platbu „${p.name}“?`)) return;
  if (await commit((list) => list.filter((x) => x.id !== editId))) { dlg.close(); toast('Smazáno'); render(); }
});
dlg.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) dlg.close(); });

/* ---------- výchozí data ---------- */
async function loadSeed(auto) {
  try {
    const j = await (await fetch(SEED_URL, { cache: 'no-store' })).json();
    const key = (p) => `${p.company || ''}|${p.name}|${p.amount}|${p.day}|${p.from || ''}|${p.to || ''}`;
    const have = new Set(state.payments.map(key));
    const add = j.payments.filter((p) => !have.has(key(p)));
    if (!add.length) { if (!auto) toast('Všechny platby už jsou načtené.'); return; }
    if (await commit((list) => list.concat(add.map((p) => ({ ...p, id: uid() }))))) { toast(`Načteno ${add.length} plateb`); render(); }
  } catch (e) { toast('Načtení selhalo: ' + e.message, true); }
}

/* ---------- tooltip, export, toast ---------- */
const tip = $('#tip');
$('#view').addEventListener('mouseover', (e) => { const v = e.target.closest('[data-tip]'); if (v) { tip.innerHTML = v.dataset.tip; tip.hidden = false; } else tip.hidden = true; });
$('#view').addEventListener('mousemove', (e) => { if (tip.hidden) return; let x = e.clientX + 14, y = e.clientY + 14; if (x + tip.offsetWidth > innerWidth - 8) x = e.clientX - tip.offsetWidth - 14; if (y + tip.offsetHeight > innerHeight - 8) y = e.clientY - tip.offsetHeight - 14; tip.style.left = x + 'px'; tip.style.top = y + 'px'; });
$('#view').addEventListener('mouseleave', () => { tip.hidden = true; });
function download(name, content, type) { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([content], { type })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); }
const csvCell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
function exportCsv() {
  const head = ['Název', 'Skupina', 'Firma', 'Účet', 'Frekvence', 'Den / datum', 'Částka', `Za rok ${state.year}`, 'Aktivní', 'Poznámka'];
  const rows = visible().map((p) => [p.name, GROUPS[p.group], p.company, p.account, freqTxt(p), dayTxt(p), String(p.amount).replace('.', ','), String(S.perYear(p, state.year)).replace('.', ','), p.active !== false ? 'ano' : 'ne', p.note || '']);
  download(`vydaje-${state.year}.csv`, '﻿' + [head, ...rows].map((r) => r.map(csvCell).join(';')).join('\r\n'), 'text/csv;charset=utf-8');
}
let tt;
function toast(msg, err) { const t = $('#toast'); t.textContent = msg; t.className = 'toast' + (err ? ' err' : ''); t.hidden = false; clearTimeout(tt); tt = setTimeout(() => { t.hidden = true; }, err ? 6000 : 2200); }

/* ---------- události ---------- */
$('#yearSel').addEventListener('change', (e) => { state.year = +e.target.value; render(); });
$('#companySel').addEventListener('change', (e) => { state.company = e.target.value; render(); });
$('#groupChips').addEventListener('click', (e) => { const c = e.target.closest('[data-group]'); if (c) { state.group = c.dataset.group; render(); } });
$('#tabs').addEventListener('click', (e) => { const t = e.target.closest('[data-tab]'); if (t) { state.tab = t.dataset.tab; render(); } });
$('#addBtn').addEventListener('click', () => openPay(null));
$('#view').addEventListener('click', (e) => {
  if (e.target.id === 'seedBtn') { loadSeed(); return; }
  const r = e.target.closest('[data-edit]');
  if (r) openPay(r.dataset.edit);
});
$('#moreBtn').addEventListener('click', (e) => { e.stopPropagation(); $('#moreMenu').hidden = !$('#moreMenu').hidden; });
document.addEventListener('click', (e) => { if (!e.target.closest('.dropdown')) $('#moreMenu').hidden = true; });
$('#moreMenu').addEventListener('click', (e) => {
  const act = e.target.dataset.act;
  if (!act) return;
  $('#moreMenu').hidden = true;
  if (act === 'seed') loadSeed();
  if (act === 'csv') exportCsv();
  if (act === 'backup') download(`vydaje-zaloha-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify({ payments: state.payments }, null, 2), 'application/json');
  if (act === 'restore') $('#restoreFile').click();
});
$('#restoreFile').addEventListener('change', async (e) => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  try {
    const j = JSON.parse(await f.text());
    if (!Array.isArray(j.payments)) throw new Error('Soubor neobsahuje platby.');
    if (!confirm(`Obnovit ${j.payments.length} plateb ze zálohy? Současný seznam bude nahrazen.`)) return;
    if (await commit(() => j.payments)) { toast('Záloha obnovena'); render(); }
  } catch (err) { toast('Obnovení selhalo: ' + err.message, true); }
});

load();
