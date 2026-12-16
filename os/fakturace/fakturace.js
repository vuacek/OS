'use strict';
/* Fakturace – vystavování faktur: dodavatelé, odběratelé (ARES), položky, QR platba, PDF, e-mail. */

const INV = window.LyvusInvoice;
const API_CANDIDATES = ['../api/fakturace', '/os/api/fakturace', '/api/fakturace'];
const ARES_URL = '../api/ares?ico=';
const MAIL_URL = '../api/mail';   // vlastní schránka pro faktury (FAKTURY_SMTP_* ve Vercelu)
let API = API_CANDIDATES[0], apiResolved = false;
const LS = { data: 'fakturace.data.v1', pwd: 'lyvus.os.pwd' };
const LANGS = { cs: 'čeština', en: 'English', de: 'Deutsch' };
const PAY = { transfer: 'Bankovním převodem', cash: 'Hotově', card: 'Platební kartou' };

const DEFAULT_SUPPLIERS = [
  { id: 'lyvus-marketing', name: 'Lyvus Marketing s.r.o.', street: 'Školská 1736/12', zip: '110 00', city: 'Praha 1', country: 'Česká republika', issuer: 'Ing. Hoai Vu Nguyen', numPattern: 'RRRR####', numNext: 1, dueDays: 14, vatPayer: false },
  { id: 'lyvus-properties', name: 'Lyvus Properties s.r.o.', country: 'Česká republika', issuer: 'Ing. Hoai Vu Nguyen', numPattern: 'RRRR####', numNext: 1, dueDays: 14, vatPayer: false },
  { id: 'manh-duc-nguyen', name: 'Manh Duc Nguyen', ico: '17124280', street: 'Školská 1736/12', zip: '110 00', city: 'Praha 1', country: 'Česká republika', issuer: 'Manh Duc Nguyen', numPattern: 'RRRR####', numNext: 1, dueDays: 14, vatPayer: false },
];

/* ---------- pomocné ---------- */
const $ = (s, root) => (root || document).querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = (p) => (p || 'x') + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const nfKc = new Intl.NumberFormat('cs-CZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const kc = (n, cur) => `${nfKc.format(n || 0)} ${cur === 'EUR' ? '€' : 'Kč'}`;
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addDays = (isoStr, n) => { const d = new Date(isoStr + 'T00:00:00'); d.setDate(d.getDate() + (Number(n) || 0)); return iso(d); };
const czDate = (s) => (s ? s.split('-').reverse().map(Number).join('. ') : '');
const digits = (s) => String(s || '').replace(/\D/g, '').slice(0, 10);
function parseNum(s) {
  let t = String(s ?? '').replace(/[\s  ]/g, '').replace(/kč|czk|€/gi, '');
  if (!t) return 0;
  if (t.includes(',') && t.includes('.')) t = t.lastIndexOf(',') > t.lastIndexOf('.') ? t.replace(/\./g, '').replace(',', '.') : t.replace(/,/g, '');
  else t = t.replace(',', '.');
  const n = Number(t);
  return isFinite(n) ? n : NaN;
}
function lsGet(k, f) { try { const v = localStorage.getItem(k); return v == null ? f : JSON.parse(v); } catch { return f; } }
function lsSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } }

/* ---------- číselná řada ---------- */
function fmtNumber(pattern, dateIso, n) {
  const [y, m] = (dateIso || iso(new Date())).split('-');
  return String(pattern || 'RRRR####')
    .replace(/RRRR|YYYY/g, y).replace(/RR|YY/g, y.slice(2)).replace(/MM/g, m)
    .replace(/#+/, (h) => String(n || 1).padStart(h.length, '0'));
}
/** Z ručně zadaného čísla vytáhne pořadí podle řady (nebo null). */
function counterOf(pattern, number) {
  const p = String(pattern || 'RRRR####');
  const re = p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/RRRR|YYYY/g, '\\d{4}').replace(/RR|YY|MM/g, '\\d{2}').replace(/#+/, '(\\d+)');
  const m = new RegExp('^' + re + '$').exec(String(number || ''));
  return m ? Number(m[1]) : null;
}

/* ---------- stav ---------- */
const state = {
  suppliers: [], customers: [], invoices: [], updatedAt: null, mode: 'server',
  pwd: localStorage.getItem(LS.pwd) || '',
  view: 'list', filter: '', search: '', expanded: new Set(), sel: new Set(),
  draft: null, draftNew: false, autoNumber: true, saveCustomer: true,
};
const supById = (id) => state.suppliers.find((s) => s.id === id);
// „Ostatní faktury“ – importované faktury od jiných vystavitelů (nebo přijaté faktury)
const OTHER = 'ostatni';
const isOther = (i) => !supById(i.supplierId);
const supOpts = (sel, empty) => (empty ? `<option value="">${empty}</option>` : '') + state.suppliers.map((x) => `<option value="${esc(x.id)}" ${x.id === sel ? 'selected' : ''}>${esc(x.name)}</option>`).join('') + `<option value="${OTHER}" ${sel === OTHER ? 'selected' : ''}>Ostatní faktury</option>`;
const vendorName = (i) => (i.vendor && (i.vendor.name || (i.vendor.ico ? 'IČO ' + i.vendor.ico : ''))) || '';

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
function applyData(j) {
  state.suppliers = Array.isArray(j.suppliers) && j.suppliers.length ? j.suppliers : DEFAULT_SUPPLIERS.map((s) => ({ ...s }));
  state.customers = Array.isArray(j.customers) ? j.customers : [];
  state.invoices = Array.isArray(j.invoices) ? j.invoices : [];
  state.updatedAt = j.updatedAt || null;
}
async function load() {
  let r;
  try { r = await api('GET'); } catch { return startLocal('Server není dostupný.'); }
  const isJson = (r.headers.get('content-type') || '').includes('json');
  if (r.status === 401) return showLogin(state.pwd ? 'bad' : '');
  if (r.status === 503 && isJson) { const j = await r.json().catch(() => ({})); return startLocal(`Server není nastaven – chybí: ${(j.missing || []).join(', ')}.`); }
  if (!r.ok || !isJson) return startLocal(`API není k dispozici (HTTP ${r.status}).`);
  const j = await r.json();
  applyData(j);
  state.mode = 'server';
  showApp();
  if (!Array.isArray(j.suppliers)) await commit((d) => d);   // první spuštění: uložit výchozí dodavatele
  else if (!state.suppliers.some((x) => x.id === 'manh-duc-nguyen' || /manh\s*duc\s*nguyen/i.test(String(x.name || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[đĐ]/g, 'd')))) {
    // doplnit třetího dodavatele (Manh Duc Nguyen)
    await commit((d) => { d.suppliers.push({ ...DEFAULT_SUPPLIERS[2] }); return d; });
  }
  // Manh Duc Nguyen: doplnit IČO 17124280 a sídlo z ARES, pokud chybí (nic nepřepisuje)
  const mdn = state.suppliers.find((x) => x.id === 'manh-duc-nguyen');
  if (mdn && !String(mdn.ico || '').trim()) {
    await commit((d) => {
      const x = d.suppliers.find((y) => y.id === 'manh-duc-nguyen');
      if (x) { const def = DEFAULT_SUPPLIERS[2]; x.ico = def.ico; if (!x.street) x.street = def.street; if (!x.zip) x.zip = def.zip; if (!x.city) x.city = def.city; }
      return d;
    });
  }
}
function startLocal(reason) {
  state.mode = 'local';
  applyData(lsGet(LS.data, {}));
  showApp(`<strong>Lokální režim:</strong> data se ukládají jen v tomto prohlížeči. ${esc(reason)}`);
}
const snapshot = () => JSON.parse(JSON.stringify({ suppliers: state.suppliers, customers: state.customers, invoices: state.invoices }));
async function commit(fn) {
  if (state.mode === 'local') { Object.assign(state, fn(snapshot())); lsSet(LS.data, snapshot()); return true; }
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
  } catch (e) { toast('Uložení se nezdařilo: ' + e.message, true); return false; }
}
function showLogin(msg) {
  try { localStorage.removeItem(LS.pwd); } catch { /* ignore */ }
  location.replace('../?next=fakturace/' + (msg ? '&err=1' : ''));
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

/* ================= Seznam faktur ================= */
const invTotal = (inv) => INV.totals(inv, !!(supById(inv.supplierId) || {}).vatPayer).total;
const sortInv = (a, b) => String(b.issueDate || '').localeCompare(String(a.issueDate || '')) || String(b.number || '').localeCompare(String(a.number || ''), 'cs', { numeric: true });

function render() {
  if (state.view === 'edit') renderEdit();
  else if (state.view === 'suppliers') renderSuppliers();
  else if (state.view === 'customers') renderCustomers();
  else renderList();
  bulkRefresh();
  window.scrollTo({ top: 0 });
}

function renderList() {
  const q = state.search.trim().toLowerCase();
  const match = (i) => !q || [i.number, i.customer?.name, i.customer?.ico, i.email, i.vendor?.name, i.vendor?.ico].some((x) => String(x || '').toLowerCase().includes(q));
  const year = new Date().getFullYear();
  const chips = `<button class="chip ${!state.filter ? 'on' : ''}" data-filter="">Všichni dodavatelé</button>` +
    state.suppliers.map((s) => `<button class="chip ${state.filter === s.id ? 'on' : ''}" data-filter="${esc(s.id)}">${esc(s.name)} <span class="muted">(${state.invoices.filter((i) => i.supplierId === s.id).length})</span></button>`).join('') +
    `<button class="chip ${state.filter === OTHER ? 'on' : ''}" data-filter="${OTHER}">Ostatní faktury <span class="muted">(${state.invoices.filter(isOther).length})</span></button>`;
  const sups = (state.filter ? state.suppliers.filter((s) => s.id === state.filter) : state.suppliers).slice();
  if (!state.filter || state.filter === OTHER) sups.push({ id: OTHER, name: 'Ostatní faktury', other: true });
  const inSec = (s) => (i) => (s.other ? isOther(i) : i.supplierId === s.id);
  const today = iso(new Date());
  const sections = sups.map((s) => {
    const list = state.invoices.filter((i) => inSec(s)(i) && match(i)).sort(sortInv);
    const yearSum = state.invoices.filter((i) => inSec(s)(i) && String(i.issueDate || '').startsWith(String(year))).reduce((t, i) => t + invTotal(i), 0);
    const LIMIT = 5, open = q || state.expanded.has(s.id), shown = open ? list : list.slice(0, LIMIT);
    const rows = shown.map((i) => {
      const tot = invTotal(i);
      const overdue = !i.paid && i.dueDate && i.dueDate < today;
      const status = (i.paid ? '<span class="pill ok">zaplaceno</span>' : i.sentAt ? `<span class="pill">odesláno ${czDate(i.sentAt.slice(0, 10))}</span>` : i.imported ? '' : '<span class="pill">uloženo</span>') + (i.imported ? ' <span class="pill">📎 importováno</span>' : '');
      return `<tr class="mrow ${overdue ? 'overdue' : ''} ${state.sel.has(i.id) ? 'selected' : ''}" data-open="${esc(i.id)}">
        <td class="nowrap"><label class="fk-cb" title="Vybrat"><input type="checkbox" data-sel="${esc(i.id)}" ${state.sel.has(i.id) ? 'checked' : ''}></label><b>${esc(i.number)}</b><small class="sub">${czDate(i.issueDate)}</small></td>
        <td${s.other ? ' class="vend"' : ''}>${s.other ? `<b>${esc(vendorName(i) || '—')}</b><small class="sub">${i.customer?.name ? 'pro ' + esc(i.customer.name) : ''}</small>` : `${esc(i.customer?.name || '')}<small class="sub">${i.customer?.ico ? 'IČO ' + esc(i.customer.ico) : ''}${i.lang && i.lang !== 'cs' ? ' · ' + i.lang.toUpperCase() : ''}</small>`}</td>
        <td class="nowrap hide-m">${czDate(i.dueDate)}${overdue ? '<small class="sub warn">po splatnosti</small>' : ''}</td>
        <td class="hide-m">${status}</td>
        <td class="num strong nowrap">${kc(tot, i.currency)}</td>
        <td class="nowrap">${i.imported ? `<button class="btn sm" data-pdf="${esc(i.id)}" title="Stáhnout PDF">⬇<span class="hide-m"> PDF</span></button>` : `<button class="btn sm" data-dup="${esc(i.id)}" title="Vystavit znovu – kopie s novým číslem a splatností">⧉<span class="hide-m"> Znovu</span></button>`}</td></tr>`;
    }).join('');
    return `<div class="table-wrap fk-sec"><div class="fk-sec-head"><h3>${esc(s.name)}</h3><span class="muted small">${list.length} faktur · ${year}: ${kc(yearSum)}</span>
        ${s.other ? '<button class="btn sm" data-imp="1">⇪ Import PDF</button>' : `<button class="btn sm" data-new="${esc(s.id)}">+ Nová faktura</button>`}</div>
      ${s.other ? '<p class="muted small fk-sec-note">Faktury od jiných vystavitelů (např. přijaté faktury). Vznikají jen importem PDF.</p>' : ''}
      <table class="htable fk-list"><thead><tr><th>${list.length ? `<label class="fk-cb" title="Vybrat všechny faktury v úseku"><input type="checkbox" data-selall="${esc(s.id)}" ${list.every((i) => state.sel.has(i.id)) ? 'checked' : ''}></label>` : ''}Číslo / vystaveno</th><th>${s.other ? 'Vystavitel' : 'Odběratel'}</th><th class="hide-m">Splatnost</th><th class="hide-m">Stav</th><th class="num">Částka</th><th></th></tr></thead>
      <tbody>${rows || `<tr><td colspan="6" class="muted">${q ? 'Nic nenalezeno.' : s.other ? 'Zatím žádné ostatní faktury.' : 'Zatím žádné faktury.'}</td></tr>`}</tbody></table>
      ${!q && list.length > LIMIT ? `<button class="fk-more" type="button" data-more="${esc(s.id)}">${open ? '▲ Sbalit – zobrazit jen posledních 5' : `▼ Zobrazit všech ${list.length} faktur (dalších ${list.length - LIMIT})`}</button>` : ''}</div>`;
  }).join('');
  $('#view').innerHTML = `
    <section class="fk-manage"><button class="btn" data-go="suppliers">🏢 Dodavatelé (${state.suppliers.length})</button><button class="btn" data-go="customers">👥 Odběratelé (${state.customers.length})</button><button class="btn" id="impBtn" type="button">⇪ Import PDF faktur</button>${state.invoices.some((i) => i.imported && i.pdf) ? '<button class="btn" id="reparseBtn" type="button" title="Znovu přečíst částky z uložených PDF">↻ Přečíst částky z PDF znovu</button>' : ''}${state.invoices.some((i) => i.imported) ? '<button class="btn danger-ghost" id="delImpBtn" type="button">🗑 Smazat importované</button>' : ''}</section>
    <section class="cf-period fk-filters">${chips}<input id="search" placeholder="Hledat číslo, odběratele, IČO…" value="${esc(state.search)}"></section>
    ${sections}
    <p class="legend">Faktury jsou seřazené od nejnovější. Kliknutím fakturu otevřete, upravíte, znovu stáhnete nebo odešlete.</p>`;
  state.secIds = Object.fromEntries(sups.map((s) => [s.id, state.invoices.filter((i) => inSec(s)(i) && match(i)).map((i) => i.id)]));
  bulkRefresh();
  const s = $('#search');
  s.addEventListener('input', () => { state.search = s.value; const pos = s.selectionStart; renderList(); const n = $('#search'); n.focus(); n.setSelectionRange(pos, pos); });
}

/* ================= Editor faktury ================= */
function newDraft(supplierId) {
  const sup = supById(supplierId) || supById(state.filter) || state.suppliers[0];
  const today = iso(new Date());
  const number = fmtNumber(sup.numPattern, today, sup.numNext || 1);
  state.autoNumber = true;
  state.saveCustomer = true;
  return {
    id: uid('f'), supplierId: sup.id, number, vs: digits(number), lang: 'cs', currency: 'CZK', payment: 'transfer',
    issueDate: today, taxDate: today, dueDate: addDays(today, sup.dueDays ?? 14),
    customer: { name: '', ico: '', dic: '', street: '', zip: '', city: '', country: 'Česká republika' }, customerId: '', email: '',
    items: [{ desc: '', qty: 1, unit: 'ks', price: 0, vat: sup.vatPayer ? 21 : 0 }], note: '', issuer: sup.issuer || '',
  };
}
function openInvoice(id) {
  const inv = state.invoices.find((i) => i.id === id);
  if (!inv) return;
  state.draft = JSON.parse(JSON.stringify(inv));
  state.draftNew = false;
  state.autoNumber = false;
  state.saveCustomer = true;
  state.view = 'edit';
  render();
}
/** Vystavit znovu: kopie faktury s novým číslem a dnešními daty (položky a odběratel zůstanou). */
function duplicateInvoice(id) {
  const src = state.invoices.find((i) => i.id === id);
  if (!src) return;
  const fresh = newDraft(src.supplierId);
  const copy = JSON.parse(JSON.stringify(src));
  ['id', 'number', 'vs', 'issueDate', 'taxDate', 'dueDate', 'sentAt', 'sentTo', 'paid', 'createdAt', 'updatedAt'].forEach((k) => { delete copy[k]; });
  state.draft = { ...copy, id: fresh.id, number: fresh.number, vs: fresh.vs, issueDate: fresh.issueDate, taxDate: fresh.taxDate, dueDate: fresh.dueDate, issuer: fresh.issuer || copy.issuer };
  state.draftNew = true;
  state.autoNumber = true;
  state.view = 'edit';
  render();
  toast(`Kopie faktury ${src.number} – zkontrolujte splatnost a položky, pak uložte.`);
}
function startNew(supplierId) {
  if (!state.suppliers.length) { toast('Nejdřív založte dodavatele.', true); openSupplier(null); return; }
  state.draft = newDraft(supplierId);
  state.draftNew = true;
  state.view = 'edit';
  render();
}

function renderEdit() {
  const d = state.draft, sup = supById(d.supplierId) || {};
  const opt = (obj, cur) => Object.entries(obj).map(([k, v]) => `<option value="${k}" ${k === cur ? 'selected' : ''}>${esc(v)}</option>`).join('');
  const custOpts = state.customers.slice().sort((a, b) => a.name.localeCompare(b.name, 'cs'))
    .map((c) => `<option value="${esc(c.id)}" ${c.id === d.customerId ? 'selected' : ''}>${esc(c.name)}${c.ico ? ' · ' + esc(c.ico) : ''}</option>`).join('');
  const missingBank = (d.payment || 'transfer') === 'transfer' && !sup.account && !sup.iban;
  $('#view').innerHTML = `
  <div class="fk-edit">
    <div class="fk-form">
      <div class="fk-title"><button class="btn sm" id="backList">← Seznam faktur</button><h2>${state.draftNew ? 'Nová faktura' : 'Faktura ' + esc(d.number)}</h2></div>

      <section class="fk-card">
        <h3><span class="step">1</span> Kdo fakturu vydává</h3>
        <div class="inrow">
          <select id="fSup">${state.suppliers.map((s) => `<option value="${esc(s.id)}" ${s.id === d.supplierId ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select>
          <button class="btn sm" id="editSup" type="button">Upravit</button>
          <button class="btn sm" id="addSup" type="button">+ Nový dodavatel</button>
        </div>
        <p class="muted small">${esc([sup.street, `${sup.zip || ''} ${sup.city || ''}`.trim(), sup.ico ? 'IČO ' + sup.ico : '', sup.vatPayer ? 'plátce DPH' : 'neplátce DPH'].filter(Boolean).join(' · '))}</p>
        ${missingBank ? '<p class="fk-warn">U dodavatele chybí číslo účtu – bez něj nebude na faktuře účet ani QR platba. Doplňte ho přes <b>Upravit</b>.</p>' : ''}
        ${!missingBank && (d.payment || 'transfer') === 'transfer' && !sup.iban && !INV.czIban(sup.account) ? '<p class="fk-warn">Číslo účtu dodavatele nemá správný tvar (např. 123456789/0300 nebo 19-123456789/0800) – QR platba se nevytvoří. Opravte ho přes <b>Upravit</b>.</p>' : ''}
        ${(d.currency || 'CZK') !== 'CZK' ? '<p class="muted small">QR platba se vytváří jen pro faktury v korunách (CZK).</p>' : ''}
        ${!sup.ico ? '<p class="fk-warn">U dodavatele chybí IČO. Doplňte ho přes <b>Upravit</b>.</p>' : ''}
      </section>

      <section class="fk-card">
        <h3><span class="step">2</span> Komu – odběratel</h3>
        <div class="fk-grid">
          <label class="stack span2">Vybrat ze seznamu<select id="fCust"><option value="">— nový / zadat ručně —</option>${custOpts}</select></label>
          <label class="stack">Hledat podle IČO<span class="inrow"><input id="fAresIco" inputmode="numeric" placeholder="8 číslic" value="${esc(d.customer.ico || '')}"><button class="btn sm" id="fAres" type="button">ARES</button></span></label>
          <label class="stack span2">Název / jméno<input data-c="name" value="${esc(d.customer.name)}"></label>
          <label class="stack">DIČ<input data-c="dic" value="${esc(d.customer.dic)}"></label>
          <label class="stack span2">Ulice a číslo<input data-c="street" value="${esc(d.customer.street)}"></label>
          <label class="stack">PSČ<input data-c="zip" value="${esc(d.customer.zip)}"></label>
          <label class="stack span2">Město<input data-c="city" value="${esc(d.customer.city)}"></label>
          <label class="stack">Stát<input data-c="country" value="${esc(d.customer.country)}"></label>
          <label class="stack span2">E-mail pro zaslání faktury<input id="fEmail" type="email" value="${esc(d.email)}" placeholder="faktury@firma.cz"></label>
          <label class="check"><input type="checkbox" id="fSaveCust" ${state.saveCustomer ? 'checked' : ''}> Uložit do odběratelů</label>
        </div>
      </section>

      <section class="fk-card">
        <h3><span class="step">3</span> Údaje faktury</h3>
        <div class="fk-grid">
          <label class="stack">Číslo faktury<span class="inrow"><input id="fNum" value="${esc(d.number)}"><button class="btn sm" id="fNumAuto" type="button" title="Podle číselné řady">↺</button></span></label>
          <label class="stack">Jazyk faktury<select id="fLang">${opt(LANGS, d.lang)}</select></label>
          <label class="stack">Měna<select id="fCur">${opt({ CZK: 'Kč (CZK)', EUR: '€ (EUR)' }, d.currency)}</select></label>
          <label class="stack">Datum vystavení<input id="fIssue" type="date" value="${esc(d.issueDate)}"></label>
          <label class="stack">${sup.vatPayer ? 'Datum zdan. plnění' : 'Datum plnění'}<input id="fTax" type="date" value="${esc(d.taxDate)}"></label>
          <label class="stack">Datum splatnosti<span class="inrow"><input id="fDue" type="date" value="${esc(d.dueDate)}"><select id="fDueQuick" title="Splatnost za"><option value="">dní</option><option>7</option><option>14</option><option>30</option></select></span></label>
          <label class="stack">Způsob úhrady<select id="fPay">${opt(PAY, d.payment)}</select></label>
          <label class="stack">Variabilní symbol<input id="fVs" inputmode="numeric" value="${esc(d.vs)}"></label>
          <label class="stack">Vystavil<input id="fIssuer" value="${esc(d.issuer || sup.issuer || '')}"></label>
        </div>
      </section>

      <section class="fk-card">
        <h3><span class="step">4</span> Položky</h3>
        <div class="fk-items" id="fItems">${itemsHtml(d, sup)}</div>
        <button class="btn sm" id="addItem" type="button">+ Přidat položku</button>
        <label class="stack fk-note">Poznámka na faktuře<textarea id="fNote" rows="2" placeholder="např. Fakturujeme vám služby virtuálního sídla za období …">${esc(d.note)}</textarea></label>
        <div class="fk-totals" id="fTotals"></div>
      </section>

      <div class="fk-actions">
        ${!state.draftNew ? '<button class="btn danger" id="delInv" type="button">Smazat</button>' : ''}
        ${!state.draftNew ? `<label class="check"><input type="checkbox" id="fPaid" ${d.paid ? 'checked' : ''}> Zaplaceno</label>` : ''}
        ${!state.draftNew ? '<button class="btn" id="dupInv" type="button" title="Nová faktura se stejným odběratelem a položkami">⧉ Vystavit znovu</button>' : ''}
        <span class="spacer"></span>
        <button class="btn" id="saveInv" type="button">💾 Uložit</button>
        <button class="btn" id="pdfInv" type="button">⬇ Stáhnout PDF</button>
        <button class="btn primary" id="sendInv" type="button">✉ Odeslat</button>
      </div>
      <p class="muted small" id="mailInfo"></p>
      ${d.sentAt ? `<p class="muted small">Odesláno ${czDate(d.sentAt.slice(0, 10))} na ${esc(d.sentTo || '')}.</p>` : ''}
    </div>
    <div class="fk-preview"><div class="fk-preview-head"><b>Náhled</b><span class="muted small" id="prevInfo"></span></div><div id="prevPages"></div></div>
  </div>`;
  bindEdit();
  refreshTotals();
  schedulePreview(0);
  showMailInfo(sup);
}
let mailCfg = null;
async function showMailInfo(sup) {
  const el = $('#mailInfo');
  if (!el) return;
  if (!mailCfg) {
    try {
      const r = await fetch(MAIL_URL, { cache: 'no-store', headers: { 'x-app-password': encodeURIComponent(state.pwd) } });
      mailCfg = r.ok ? await r.json() : { configured: false };
    } catch { mailCfg = { configured: false }; }
  }
  const addr = (/<([^>]+)>/.exec(mailCfg.from || '') || [])[1] || mailCfg.from || '';
  el.innerHTML = mailCfg.configured
    ? `✉ Odešle se z adresy <b>${esc(addr)}</b> jménem <b>${esc(sup.name || '')}</b>${sup.email ? `, odpovědi přijdou na <b>${esc(sup.email)}</b>` : ''}. Kopie přijde i vám.`
    : '✉ Schránka pro faktury zatím není nastavená (ve Vercelu FAKTURY_SMTP_…) – tlačítko Odeslat stáhne PDF a otevře e-mail v telefonu, kam fakturu přiložíte.';
}

function itemsHtml(d, sup) {
  const vat = !!sup.vatPayer;
  return `<div class="fk-item fk-item-head ${vat ? 'vat' : ''}"><span>Popis</span><span>Množství</span><span>MJ</span><span>Cena za MJ</span>${vat ? '<span>DPH %</span>' : ''}<span class="num">Celkem</span><span></span></div>` +
    d.items.map((it, i) => `<div class="fk-item ${vat ? 'vat' : ''}" data-i="${i}">
      <textarea rows="1" data-f="desc" placeholder="Popis položky">${esc(it.desc)}</textarea>
      <input data-f="qty" inputmode="decimal" value="${esc(String(it.qty).replace('.', ','))}" aria-label="Množství">
      <input data-f="unit" value="${esc(it.unit)}" aria-label="Jednotka">
      <input data-f="price" inputmode="decimal" value="${it.price ? esc(nfKc.format(it.price)) : ''}" placeholder="0,00" aria-label="Cena za jednotku">
      ${vat ? `<select data-f="vat" aria-label="DPH">${[21, 12, 0].map((r) => `<option value="${r}" ${Number(it.vat) === r ? 'selected' : ''}>${r} %</option>`).join('')}</select>` : ''}
      <span class="num line-total">${kc((Number(it.qty) || 0) * (Number(it.price) || 0), d.currency)}</span>
      <button class="btn sm danger" data-del-item="${i}" type="button" title="Odebrat" aria-label="Odebrat položku">×</button>
    </div>`).join('');
}

function refreshTotals() {
  const d = state.draft, sup = supById(d.supplierId) || {};
  const t = INV.totals(d, !!sup.vatPayer);
  $('#fTotals').innerHTML = (sup.vatPayer ? `<div><span>Základ</span><b>${kc(t.base, d.currency)}</b></div><div><span>DPH</span><b>${kc(t.vat, d.currency)}</b></div>` : '') +
    `<div class="grand"><span>Celkem k úhradě</span><b>${kc(t.total, d.currency)}</b></div>`;
  document.querySelectorAll('#fItems .fk-item[data-i]').forEach((row) => {
    const it = d.items[+row.dataset.i];
    if (it) row.querySelector('.line-total').textContent = kc((Number(it.qty) || 0) * (Number(it.price) || 0), d.currency);
  });
}

let prevTimer = null, lastRender = null;
function schedulePreview(ms) {
  clearTimeout(prevTimer);
  prevTimer = setTimeout(() => {
    const d = state.draft;
    if (!d || state.view !== 'edit') return;
    const sup = supById(d.supplierId) || {};
    lastRender = INV.render(d, sup);
    const box = $('#prevPages');
    if (!box) return;
    box.innerHTML = '';
    lastRender.pages.forEach((c) => { c.className = 'fk-page'; box.appendChild(c); });
    $('#prevInfo').textContent = `${lastRender.pages.length} ${lastRender.pages.length === 1 ? 'strana' : 'strany'}${lastRender.qr ? ' · s QR platbou' : ''}`;
  }, ms ?? 250);
}

function bindEdit() {
  const d = state.draft;
  const changed = (totals) => { if (totals) refreshTotals(); schedulePreview(); };
  $('#backList').onclick = () => { state.view = 'list'; render(); };
  $('#fSup').onchange = (e) => {
    d.supplierId = e.target.value;
    const sup = supById(d.supplierId);
    if (state.draftNew) {
      d.issuer = sup.issuer || '';
      d.dueDate = addDays(d.issueDate, sup.dueDays ?? 14);
      if (state.autoNumber) { d.number = fmtNumber(sup.numPattern, d.issueDate, sup.numNext || 1); d.vs = digits(d.number); }
      d.items.forEach((it) => { it.vat = sup.vatPayer ? (it.vat || 21) : 0; });
    }
    renderEdit();
  };
  $('#editSup').onclick = () => openSupplier(d.supplierId);
  $('#addSup').onclick = () => openSupplier(null);
  $('#fCust').onchange = (e) => {
    const c = state.customers.find((x) => x.id === e.target.value);
    d.customerId = c ? c.id : '';
    if (c) { d.customer = { name: c.name, ico: c.ico || '', dic: c.dic || '', street: c.street || '', zip: c.zip || '', city: c.city || '', country: c.country || 'Česká republika' }; d.email = c.email || ''; }
    else { d.customer = { name: '', ico: '', dic: '', street: '', zip: '', city: '', country: 'Česká republika' }; d.email = ''; }
    renderEdit();
  };
  $('#fAres').onclick = () => aresFill($('#fAresIco').value, (r) => {
    const existing = state.customers.find((c) => c.ico && c.ico === r.ico);
    if (existing) { $('#fCust').value = existing.id; $('#fCust').onchange({ target: $('#fCust') }); toast('Odběratel už je v seznamu – vybrán.'); return; }
    d.customerId = '';
    d.customer = { name: r.name, ico: r.ico, dic: r.dic, street: r.street, zip: r.zip, city: r.city, country: r.country };
    renderEdit();
    toast('Načteno z ARES');
  });
  $('#fAresIco').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#fAres').click(); } };
  document.querySelectorAll('[data-c]').forEach((el) => { el.oninput = () => { d.customer[el.dataset.c] = el.value; if (el.dataset.c === 'name' && d.customerId) d.customerId = d.customerId; changed(); }; });
  $('#fEmail').oninput = (e) => { d.email = e.target.value.trim(); };
  $('#fSaveCust').onchange = (e) => { state.saveCustomer = e.target.checked; };
  $('#fNum').oninput = (e) => {
    const old = d.number;
    d.number = e.target.value.trim();
    state.autoNumber = false;
    if (!d.vs || d.vs === digits(old)) { d.vs = digits(d.number); $('#fVs').value = d.vs; }
    changed();
  };
  $('#fNumAuto').onclick = () => {
    const sup = supById(d.supplierId);
    d.number = state.draftNew ? fmtNumber(sup.numPattern, d.issueDate, sup.numNext || 1) : d.number;
    d.vs = digits(d.number); state.autoNumber = state.draftNew;
    $('#fNum').value = d.number; $('#fVs').value = d.vs; changed();
  };
  $('#fLang').onchange = (e) => { d.lang = e.target.value; changed(); };
  $('#fCur').onchange = (e) => { d.currency = e.target.value; changed(true); };
  $('#fIssue').onchange = (e) => {
    d.issueDate = e.target.value;
    if (state.draftNew && state.autoNumber) { const sup = supById(d.supplierId); d.number = fmtNumber(sup.numPattern, d.issueDate, sup.numNext || 1); d.vs = digits(d.number); $('#fNum').value = d.number; $('#fVs').value = d.vs; }
    changed();
  };
  $('#fTax').onchange = (e) => { d.taxDate = e.target.value; changed(); };
  $('#fDue').onchange = (e) => { d.dueDate = e.target.value; changed(); };
  $('#fDueQuick').onchange = (e) => { if (e.target.value) { d.dueDate = addDays(d.issueDate, e.target.value); $('#fDue').value = d.dueDate; e.target.value = ''; changed(); } };
  $('#fPay').onchange = (e) => { d.payment = e.target.value; renderEdit(); };
  $('#fVs').oninput = (e) => { d.vs = digits(e.target.value); changed(); };
  $('#fIssuer').oninput = (e) => { d.issuer = e.target.value; changed(); };
  $('#fNote').oninput = (e) => { d.note = e.target.value; changed(); };
  const items = $('#fItems');
  items.oninput = (e) => {
    const row = e.target.closest('[data-i]'); if (!row) return;
    const it = d.items[+row.dataset.i], f = e.target.dataset.f;
    if (f === 'qty' || f === 'price') { const v = parseNum(e.target.value); e.target.classList.toggle('invalid', Number.isNaN(v)); it[f] = Number.isNaN(v) ? 0 : v; }
    else if (f === 'vat') it.vat = Number(e.target.value);
    else it[f] = e.target.value;
    if (f === 'desc') { e.target.style.height = 'auto'; e.target.style.height = e.target.scrollHeight + 'px'; }
    changed(true);
  };
  items.onchange = items.oninput;
  items.onclick = (e) => {
    const b = e.target.closest('[data-del-item]'); if (!b) return;
    d.items.splice(+b.dataset.delItem, 1);
    if (!d.items.length) d.items.push({ desc: '', qty: 1, unit: 'ks', price: 0, vat: (supById(d.supplierId) || {}).vatPayer ? 21 : 0 });
    $('#fItems').innerHTML = itemsHtml(d, supById(d.supplierId) || {}); changed(true);
  };
  $('#addItem').onclick = () => {
    const last = d.items[d.items.length - 1] || {};
    d.items.push({ desc: '', qty: 1, unit: last.unit || 'ks', price: 0, vat: last.vat ?? ((supById(d.supplierId) || {}).vatPayer ? 21 : 0) });
    $('#fItems').innerHTML = itemsHtml(d, supById(d.supplierId) || {});
    const t = document.querySelectorAll('#fItems textarea'); t[t.length - 1].focus();
    changed(true);
  };
  $('#saveInv').onclick = () => saveInvoice().then((ok) => ok && toast('Faktura uložena'));
  $('#pdfInv').onclick = downloadPdf;
  $('#sendInv').onclick = sendInvoice;
  const del = $('#delInv'); if (del) del.onclick = deleteInvoice;
  const dup = $('#dupInv'); if (dup) dup.onclick = () => duplicateInvoice(d.id);
  const paid = $('#fPaid'); if (paid) paid.onchange = async (e) => { d.paid = e.target.checked; if (await saveInvoice()) toast(d.paid ? 'Označeno jako zaplacené' : 'Označeno jako nezaplacené'); };
}

/* ---------- uložení ---------- */
function validate(d) {
  if (!d.customer.name.trim()) return 'Vyplňte odběratele (název nebo jméno).';
  if (!d.number.trim()) return 'Vyplňte číslo faktury.';
  if (!INV.totals(d, false).lines.length) return 'Přidejte aspoň jednu položku.';
  if (document.querySelector('#view .invalid')) return 'Některá čísla nejsou platná – jsou označená červeně.';
  const dup = state.invoices.find((i) => i.id !== d.id && i.supplierId === d.supplierId && i.number === d.number);
  if (dup) return `Faktura s číslem ${d.number} už u tohoto dodavatele existuje.`;
  return '';
}
async function saveInvoice() {
  const d = state.draft;
  const err = validate(d);
  if (err) { toast(err, true); return false; }
  const wasNew = state.draftNew;
  const now = new Date().toISOString();
  d.items = d.items.filter((it) => it.desc || it.price);
  const ok = await commit((data) => {
    // odběratel do seznamu
    if (state.saveCustomer) {
      const c = { ...d.customer, email: d.email };
      let ex = data.customers.find((x) => (d.customerId && x.id === d.customerId) || (c.ico && x.ico === c.ico));
      if (ex) Object.assign(ex, c, { updatedAt: now });
      else { ex = { id: uid('c'), ...c, createdAt: now }; data.customers.push(ex); }
      d.customerId = ex.id;
    }
    // číselná řada: po vystavení se posune o jedna
    if (wasNew) {
      const sup = data.suppliers.find((s) => s.id === d.supplierId);
      const n = counterOf(sup.numPattern, d.number);
      if (n !== null && n >= (sup.numNext || 1)) sup.numNext = n + 1;
    }
    const inv = { ...JSON.parse(JSON.stringify(d)), updatedAt: now };
    if (wasNew) inv.createdAt = now;
    const i = data.invoices.findIndex((x) => x.id === d.id);
    if (i >= 0) data.invoices[i] = inv; else data.invoices.push(inv);
    return data;
  });
  if (ok) {
    state.draftNew = false; state.autoNumber = false;
    const title = $('.fk-title h2'); if (title) title.textContent = 'Faktura ' + d.number;
    if (wasNew) renderEdit();
  }
  return ok;
}
async function deleteInvoice() {
  const d = state.draft;
  if (!confirm(`Smazat fakturu ${d.number}? Tuto akci nelze vrátit.`)) return;
  if (await commit((data) => { data.invoices = data.invoices.filter((i) => i.id !== d.id); return data; })) { toast('Faktura smazána'); state.view = 'list'; render(); }
}

/* ---------- PDF a e-mail ---------- */
/** Název souboru: zkrácený dodavatel (bez s.r.o. apod.), „Faktura“ a číslo – např. Lyvus_Marketing_Faktura_20260001.pdf */
const fileName = (d) => {
  const sup = supById(d.supplierId) || {};
  const short = String(sup.name || '')
    .replace(/,?\s*(s\.\s*r\.\s*o\.|spol\.\s*s\s*r\.\s*o\.|a\.\s*s\.|v\.\s*o\.\s*s\.|k\.\s*s\.|z\.\s*s\.|o\.\s*p\.\s*s\.|gmbh|ltd\.?|s\.\s*e\.)\s*$/i, '');
  const parts = [short, INV.T[d.lang || 'cs'].invoice, d.number].map((x) => String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9.-]+/g, '_').replace(/^_+|_+$/g, '')).filter(Boolean);
  return parts.join('_') + '.pdf';
};
function pdfBlob() {
  const d = state.draft, sup = supById(d.supplierId) || {};
  const r = INV.render(d, sup);
  return INV.pdf(r.pages, fileName(d).replace(/\.pdf$/, ''));
}
async function downloadPdf() {
  if (!(await saveInvoice())) return;
  const blob = pdfBlob();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = fileName(state.draft); a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  toast('Faktura uložena a stažena');
}
const blobToB64 = (blob) => new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(',')[1]); fr.onerror = rej; fr.readAsDataURL(blob); });
function mailTexts(d, sup) {
  const total = INV.money(INV.totals(d, !!sup.vatPayer).total, d.lang, d.currency);
  const due = INV.dateTxt(d.dueDate, d.lang);
  const who = d.issuer || sup.issuer || '';
  if (d.lang === 'en') return { subject: `${sup.name} – Invoice ${d.number}`, text: `Dear Sir or Madam,\n\nplease find attached invoice No. ${d.number} for ${total}, due on ${due}.\n\nKind regards\n${who}\n${sup.name}` };
  if (d.lang === 'de') return { subject: `${sup.name} – Rechnung ${d.number}`, text: `Sehr geehrte Damen und Herren,\n\nanbei erhalten Sie die Rechnung Nr. ${d.number} über ${total}, fällig am ${due}.\n\nMit freundlichen Grüßen\n${who}\n${sup.name}` };
  return { subject: `${sup.name} – Faktura ${d.number}`, text: `Dobrý den,\n\nv příloze zasíláme fakturu č. ${d.number} na částku ${total} se splatností ${due}.\n\nS pozdravem\n${who}\n${sup.name}` };
}
async function sendInvoice() {
  const d = state.draft, sup = supById(d.supplierId) || {};
  if (!d.email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.email)) { toast('Vyplňte e-mail odběratele (krok 2).', true); $('#fEmail').focus(); return; }
  if (!(await saveInvoice())) return;
  const btn = $('#sendInv'); btn.disabled = true; btn.textContent = 'Odesílám…';
  try {
    const blob = pdfBlob();
    const { subject, text } = mailTexts(d, sup);
    const r = await fetch(MAIL_URL, {
      method: 'POST', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', 'x-app-password': encodeURIComponent(state.pwd) },
      body: JSON.stringify({ to: d.email, subject, text, copyToMe: true, fromName: sup.name, replyTo: sup.email || '', attachments: [{ filename: fileName(d), data: await blobToB64(blob), contentType: 'application/pdf' }] }),
    });
    const j = await r.json().catch(() => ({}));
    if (r.ok) {
      d.sentAt = new Date().toISOString(); d.sentTo = d.email;
      await saveInvoice();
      toast(`Faktura odeslána na ${d.email}`);
      renderEdit();
    } else if (j.error === 'smtp_not_configured' || r.status === 404) {
      mailFallback(d, subject, text, blob, 'Schránka pro faktury ještě není nastavená.');
    } else {
      mailFallback(d, subject, text, blob, 'E-mail se nepodařilo odeslat: ' + (j.message || r.status));
    }
  } catch (e) {
    toast('Odeslání selhalo: ' + e.message, true);
  }
  btn.disabled = false; btn.textContent = '✉ Odeslat';
}
function mailFallback(d, subject, text, blob, reason) {
  if (!confirm(`${reason}\n\nStáhnout PDF a otevřít e-mail v telefonu/počítači? Fakturu pak jen přiložíte.`)) return;
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = fileName(d); a.click();
  setTimeout(() => { location.href = `mailto:${encodeURIComponent(d.email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}`; }, 600);
}

/* ---------- ARES ---------- */
async function aresFill(icoRaw, done) {
  const ico = String(icoRaw || '').replace(/\D/g, '');
  if (!/^\d{8}$/.test(ico)) { toast('IČO musí mít 8 číslic.', true); return; }
  try {
    const r = await fetch(ARES_URL + ico, { cache: 'no-store', headers: { 'x-app-password': encodeURIComponent(state.pwd) } });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { toast(j.message || 'Firmu se nepodařilo najít.', true); return; }
    done(j);
  } catch (e) { toast('ARES není dostupný: ' + e.message, true); }
}

/* ================= Dodavatelé ================= */
function renderSuppliers() {
  $('#view').innerHTML = `<div class="fk-title fk-pad"><button class="btn sm" id="backList">← Seznam faktur</button><h2>Dodavatelé</h2><span class="spacer"></span><button class="btn primary sm" id="addSup2">+ Nový dodavatel</button></div>
    <div class="table-wrap"><table class="htable"><thead><tr><th>Dodavatel</th><th class="hide-m">IČO</th><th class="hide-m">Účet</th><th>Číselná řada</th><th class="num">Faktur</th></tr></thead><tbody>
    ${state.suppliers.map((s) => `<tr class="mrow" data-sup="${esc(s.id)}"><td><b>${esc(s.name)}</b><small class="sub">${esc([s.street, s.city].filter(Boolean).join(', '))}${s.vatPayer ? ' · plátce DPH' : ''}</small></td>
      <td class="hide-m">${esc(s.ico || '—')}</td><td class="hide-m">${esc(s.account || '—')}</td>
      <td>${esc(s.numPattern || 'RRRR####')}<small class="sub">příští: ${esc(fmtNumber(s.numPattern, iso(new Date()), s.numNext || 1))}</small></td>
      <td class="num">${state.invoices.filter((i) => i.supplierId === s.id).length}</td></tr>`).join('')}
    </tbody></table></div>
    <p class="legend">Kliknutím dodavatele upravíte: adresa, IČO, DIČ, bankovní účet (pro QR platbu), kdo fakturu vystavuje a číselná řada.</p>`;
  $('#backList').onclick = () => { state.view = 'list'; render(); };
  $('#addSup2').onclick = () => openSupplier(null);
  $('#view').querySelectorAll('[data-sup]').forEach((tr) => { tr.onclick = () => openSupplier(tr.dataset.sup); });
}
const supDlg = $('#supDlg'), sf = $('#supForm');
let supEditId = null;
function openSupplier(id) {
  const s = supById(id) || { country: 'Česká republika', numPattern: 'RRRR####', numNext: 1, dueDays: 14, issuer: 'Ing. Hoai Vu Nguyen' };
  supEditId = id || null;
  $('#supTitle').textContent = id ? 'Upravit dodavatele' : 'Nový dodavatel';
  ['name', 'ico', 'dic', 'street', 'zip', 'city', 'country', 'account', 'iban', 'swift', 'bankName', 'email', 'phone', 'web', 'issuer', 'footer', 'numPattern'].forEach((k) => { sf[k].value = s[k] || ''; });
  sf.numNext.value = s.numNext || 1;
  sf.dueDays.value = s.dueDays ?? 14;
  sf.vatPayer.checked = !!s.vatPayer;
  $('#supDel').hidden = !id || state.invoices.some((i) => i.supplierId === id);
  numPreview();
  supDlg.showModal();
}
function numPreview() { $('#numPreview').textContent = `Příští faktura dostane číslo ${fmtNumber(sf.numPattern.value || 'RRRR####', iso(new Date()), Number(sf.numNext.value) || 1)}. Značky: RRRR = rok, RR = rok dvojmístně, MM = měsíc, #### = pořadí (počet # = počet číslic).`; }
sf.numPattern.oninput = numPreview; sf.numNext.oninput = numPreview;
sf.account.onchange = () => { if (!sf.iban.value.trim()) { const ib = INV.czIban(sf.account.value); if (ib) sf.iban.value = INV.ibanPretty(ib); } };
sf.onsubmit = async (e) => {
  e.preventDefault();
  if (sf.account.value.trim() && !sf.iban.value.trim()) sf.account.onchange();
  if (!/#/.test(sf.numPattern.value || 'RRRR####')) { toast('Číselná řada musí obsahovat # pro pořadí (např. RRRR####).', true); return; }
  const s = { id: supEditId || uid('s') };
  ['name', 'ico', 'dic', 'street', 'zip', 'city', 'country', 'account', 'iban', 'swift', 'bankName', 'email', 'phone', 'web', 'issuer', 'footer'].forEach((k) => { s[k] = sf[k].value.trim(); });
  s.numPattern = sf.numPattern.value.trim() || 'RRRR####';
  s.numNext = Math.max(1, Number(sf.numNext.value) || 1);
  s.dueDays = Math.max(0, Number(sf.dueDays.value) || 0);
  s.vatPayer = sf.vatPayer.checked;
  if (await commit((data) => { const i = data.suppliers.findIndex((x) => x.id === s.id); if (i >= 0) data.suppliers[i] = { ...data.suppliers[i], ...s }; else data.suppliers.push(s); return data; })) {
    supDlg.close(); toast('Dodavatel uložen');
    if (state.view === 'edit') {
      if (!supEditId) state.draft.supplierId = s.id;
      if (state.draftNew && state.autoNumber) { state.draft.number = fmtNumber(s.numPattern, state.draft.issueDate, s.numNext); state.draft.vs = digits(state.draft.number); }
      if (state.draftNew) state.draft.issuer = s.issuer;
    }
    render();
  }
};
$('#supDel').onclick = async () => {
  const s = supById(supEditId);
  if (!s || !confirm(`Smazat dodavatele ${s.name}?`)) return;
  if (await commit((data) => { data.suppliers = data.suppliers.filter((x) => x.id !== s.id); return data; })) { supDlg.close(); render(); }
};

/* ================= Odběratelé ================= */
function renderCustomers() {
  const list = state.customers.slice().sort((a, b) => a.name.localeCompare(b.name, 'cs'));
  $('#view').innerHTML = `<div class="fk-title fk-pad"><button class="btn sm" id="backList">← Seznam faktur</button><h2>Odběratelé</h2><span class="spacer"></span><button class="btn primary sm" id="addCus">+ Nový odběratel</button></div>
    <div class="table-wrap"><table class="htable"><thead><tr><th>Odběratel</th><th class="hide-m">IČO</th><th class="hide-m">E-mail</th><th class="num">Faktur</th></tr></thead><tbody>
    ${list.map((c) => `<tr class="mrow" data-cus="${esc(c.id)}"><td><b>${esc(c.name)}</b><small class="sub">${esc([c.street, `${c.zip || ''} ${c.city || ''}`.trim()].filter(Boolean).join(', '))}</small></td>
      <td class="hide-m">${esc(c.ico || '—')}</td><td class="hide-m">${esc(c.email || '—')}</td><td class="num">${state.invoices.filter((i) => i.customerId === c.id).length}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">Zatím žádní odběratelé. Uloží se sami při vystavení faktury, nebo je přidejte tady.</td></tr>'}
    </tbody></table></div>`;
  $('#backList').onclick = () => { state.view = 'list'; render(); };
  $('#addCus').onclick = () => openCustomer(null);
  $('#view').querySelectorAll('[data-cus]').forEach((tr) => { tr.onclick = () => openCustomer(tr.dataset.cus); });
}
const cusDlg = $('#cusDlg'), cf = $('#cusForm');
let cusEditId = null;
function openCustomer(id) {
  const c = state.customers.find((x) => x.id === id) || { country: 'Česká republika' };
  cusEditId = id || null;
  $('#cusTitle').textContent = id ? 'Upravit odběratele' : 'Nový odběratel';
  ['name', 'ico', 'dic', 'street', 'zip', 'city', 'country', 'email'].forEach((k) => { cf[k].value = c[k] || ''; });
  $('#cusDel').hidden = !id;
  cusDlg.showModal();
}
cf.querySelector('[data-ares]').onclick = () => aresFill(cf.ico.value, (r) => { ['name', 'ico', 'dic', 'street', 'zip', 'city', 'country'].forEach((k) => { cf[k].value = r[k] || ''; }); toast('Načteno z ARES'); });
cf.onsubmit = async (e) => {
  e.preventDefault();
  const c = { id: cusEditId || uid('c') };
  ['name', 'ico', 'dic', 'street', 'zip', 'city', 'country', 'email'].forEach((k) => { c[k] = cf[k].value.trim(); });
  if (!cusEditId && c.ico && state.customers.some((x) => x.ico === c.ico)) { toast('Odběratel s tímto IČO už v seznamu je.', true); return; }
  if (await commit((data) => { const i = data.customers.findIndex((x) => x.id === c.id); if (i >= 0) data.customers[i] = { ...data.customers[i], ...c }; else data.customers.push(c); return data; })) { cusDlg.close(); toast('Odběratel uložen'); render(); }
};
$('#cusDel').onclick = async () => {
  const c = state.customers.find((x) => x.id === cusEditId);
  if (!c || !confirm(`Smazat odběratele ${c.name}? Vydané faktury zůstanou.`)) return;
  if (await commit((data) => { data.customers = data.customers.filter((x) => x.id !== c.id); return data; })) { cusDlg.close(); render(); }
};
[supDlg, cusDlg].forEach((dl) => dl.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) dl.close(); }));

/* ================= Hromadné akce s vybranými fakturami ================= */
const selInvoices = () => state.invoices.filter((i) => state.sel.has(i.id));
function bulkRefresh() {
  // vybrané, které už neexistují, vyřadit
  const ids = new Set(state.invoices.map((i) => i.id));
  [...state.sel].forEach((id) => { if (!ids.has(id)) state.sel.delete(id); });
  const list = selInvoices(), bar = $('#bulkBar');
  bar.hidden = state.view !== 'list' || !list.length;
  document.body.classList.toggle('has-bulk', !bar.hidden);
  if (bar.hidden) return;
  const sums = {};
  list.forEach((i) => { sums[i.currency || 'CZK'] = (sums[i.currency || 'CZK'] || 0) + invTotal(i); });
  const n = list.length;
  $('#bulkInfo').innerHTML = `Vybráno <b>${n}</b> ${n === 1 ? 'faktura' : n <= 4 ? 'faktury' : 'faktur'} · ${Object.entries(sums).map(([c, v]) => kc(v, c)).join(' + ')}`;
  $('#bulkMoveBtn').hidden = !list.every((i) => i.imported);
}
const plural = (n) => `${n} ${n === 1 ? 'fakturu' : n <= 4 ? 'faktury' : 'faktur'}`;
let bulkAction = null;
function bulkDialog(title, body, goText, danger, action) {
  $('#bulkTitle').textContent = title;
  $('#bulkBody').innerHTML = body;
  const go = $('#bulkGo');
  go.textContent = goText; go.className = 'btn ' + (danger ? 'danger' : 'primary');
  bulkAction = action;
  const conf = $('#bulkConfirm');
  go.disabled = !!conf;
  if (conf) conf.addEventListener('input', () => { go.disabled = conf.value.trim().toUpperCase() !== 'SMAZAT'; });
  $('#bulkDlg').showModal();
}
$('#bulkForm').addEventListener('submit', async (e) => { e.preventDefault(); const a = bulkAction; if (!a) return; $('#bulkGo').disabled = true; if (await a()) $('#bulkDlg').close(); else $('#bulkGo').disabled = false; });
document.querySelectorAll('#bulkDlg [data-close]').forEach((b) => b.addEventListener('click', () => $('#bulkDlg').close()));

async function invoicePdfBytes(i) {
  if (i.imported) {
    if (!i.pdf) return null;
    const r = await fetch(`${IMPORT_URL}pdf&id=${encodeURIComponent(i.pdf.id)}&n=${i.pdf.chunks}&name=${encodeURIComponent(i.pdf.name || 'faktura.pdf')}`, { credentials: 'same-origin' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return { name: i.pdf.name || `${i.number}.pdf`, data: new Uint8Array(await r.arrayBuffer()) };
  }
  const sup = supById(i.supplierId) || {};
  const r = INV.render(i, sup);
  const blob = INV.pdf(r.pages, fileName(i).replace(/\.pdf$/, ''));
  return { name: fileName(i), data: new Uint8Array(await blob.arrayBuffer()) };
}
const ZCRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function zcrc(b) { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = ZCRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
function makeZip(files) {
  const enc = new TextEncoder(), parts = [], central = [];
  let off = 0;
  const d = new Date();
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  for (const f of files) {
    const name = enc.encode(f.name), crc = zcrc(f.data);
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true);
    h.setUint16(10, time, true); h.setUint16(12, date, true); h.setUint32(14, crc, true);
    h.setUint32(18, f.data.length, true); h.setUint32(22, f.data.length, true); h.setUint16(26, name.length, true);
    parts.push(new Uint8Array(h.buffer), name, f.data);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true);
    c.setUint16(12, time, true); c.setUint16(14, date, true); c.setUint32(16, crc, true); c.setUint32(20, f.data.length, true); c.setUint32(24, f.data.length, true);
    c.setUint16(28, name.length, true); c.setUint32(42, off, true);
    central.push(new Uint8Array(c.buffer), name);
    off += 30 + name.length + f.data.length;
  }
  const csize = central.reduce((s, p) => s + p.length, 0);
  const e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, csize, true); e.setUint32(16, off, true);
  return new Blob([...parts, ...central, new Uint8Array(e.buffer)], { type: 'application/zip' });
}
async function bulkPdf(list) {
  const btn = document.querySelector('[data-bulk="pdf"]');
  btn.disabled = true;
  const files = [], used = new Set(), failed = [];
  try {
    let k = 0;
    for (const i of list) {
      btn.textContent = `Připravuji ${++k}/${list.length}…`;
      try {
        const f = await invoicePdfBytes(i);
        if (!f) { failed.push(i.number); continue; }
        let nm = f.name, n = 2;
        while (used.has(nm.toLowerCase())) nm = f.name.replace(/(\.pdf)?$/i, ` (${n++})$1`);
        used.add(nm.toLowerCase()); files.push({ name: nm, data: f.data });
      } catch { failed.push(i.number); }
    }
    if (files.length === 1) download(files[0].name, files[0].data, 'application/pdf');
    else if (files.length) download(`Faktury_${iso(new Date())}.zip`, makeZip(files), 'application/zip');
    toast(failed.length ? `Staženo ${files.length}, nepodařilo se: ${failed.join(', ')}` : `Staženo ${files.length} PDF.`, !!failed.length);
  } finally { btn.disabled = false; btn.textContent = '⬇ Stáhnout PDF'; }
}
$('#bulkBar').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-bulk]'); if (!b) return;
  const list = selInvoices(), ids = new Set(list.map((i) => i.id)), act = b.dataset.bulk;
  if (!list.length) return;
  if (act === 'clear') { state.sel.clear(); renderList(); return; }
  if (act === 'pdf') { bulkPdf(list); return; }
  if (act === 'csv') { exportCsv(list); return; }
  if (act === 'paid' || act === 'unpaid') {
    const paid = act === 'paid';
    if (await commit((d) => { d.invoices.forEach((i) => { if (ids.has(i.id)) { i.paid = paid; i.updatedAt = new Date().toISOString(); } }); return d; })) {
      toast(`${plural(list.length)} označeno jako ${paid ? 'zaplacené' : 'nezaplacené'}.`); renderList();
    }
    return;
  }
  if (act === 'move') {
    bulkDialog('Přesunout vybrané faktury', `<p>Přesunout <b>${plural(list.length)}</b> k dodavateli:</p><label class="stack"><select id="bulkTarget">${supOpts('')}</select></label><p class="muted small">Přesunout jde jen importované faktury (📎).</p>`, 'Přesunout', false, async () => {
      const t = $('#bulkTarget').value;
      const ok = await commit((d) => { d.invoices.forEach((i) => { if (ids.has(i.id)) { i.supplierId = t; i.updatedAt = new Date().toISOString(); } }); return d; });
      if (ok) { toast(`Přesunuto ${plural(list.length)}.`); renderList(); }
      return ok;
    });
    return;
  }
  if (act === 'del') {
    const imp = list.filter((i) => i.imported).length, own = list.length - imp;
    bulkDialog('Smazat vybrané faktury', `<p class="fk-del-count">Smaže se ${plural(list.length)}${own ? ` (z toho ${own} vystavených v aplikaci)` : ''}.</p>
      <p class="muted small">${imp ? 'U importovaných se smažou i uložená PDF. ' : ''}Tuto akci nelze vrátit.</p>
      <label class="stack">Pro potvrzení napište <b>SMAZAT</b><input id="bulkConfirm" autocomplete="off" autocapitalize="characters" placeholder="SMAZAT"></label>`, `Smazat ${list.length}`, true, async () => {
      if ($('#bulkConfirm').value.trim().toUpperCase() !== 'SMAZAT') return false;
      const ok = await commit((d) => { d.invoices = d.invoices.filter((i) => !ids.has(i.id)); return d; });
      if (ok) { await dropPdfs(list.filter((i) => i.imported)); state.sel.clear(); toast(`Smazáno ${plural(list.length)}.`); renderList(); }
      return ok;
    });
  }
});

/* ================= Ostatní ================= */
let tt;
function toast(msg, err) { const t = $('#toast'); t.textContent = msg; t.className = 'toast' + (err ? ' err' : ''); t.hidden = false; clearTimeout(tt); tt = setTimeout(() => { t.hidden = true; }, err ? 6000 : 2400); }
function download(name, content, type) { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([content], { type })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); }
function exportCsv(only) {
  const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const head = ['Dodavatel', 'Číslo', 'Vystaveno', 'Splatnost', 'Odběratel', 'IČO odběratele', 'Částka', 'Měna', 'Jazyk', 'Odesláno', 'Zaplaceno'];
  const rows = (only || state.invoices).slice().sort(sortInv).map((i) => [supById(i.supplierId)?.name || ('Ostatní' + (vendorName(i) ? ': ' + vendorName(i) : '')), i.number, czDate(i.issueDate), czDate(i.dueDate), i.customer?.name, i.customer?.ico, String(invTotal(i)).replace('.', ','), i.currency, i.lang, i.sentAt ? czDate(i.sentAt.slice(0, 10)) : '', i.paid ? 'ano' : '']);
  download(`faktury-${iso(new Date())}.csv`, '\ufeff' + [head, ...rows].map((r) => r.map(cell).join(';')).join('\r\n'), 'text/csv;charset=utf-8');
}

$('#newBtn').onclick = () => startNew(state.filter === OTHER ? '' : state.filter);
$('#view').addEventListener('click', (e) => {
  if (state.view !== 'list') return;
  if (e.target.closest('.fk-cb')) {
    const cb = e.target.closest('.fk-cb').querySelector('input');
    if (e.target !== cb) return; // klik na label → prohlížeč přepne checkbox sám
    if (cb.dataset.sel) { if (cb.checked) state.sel.add(cb.dataset.sel); else state.sel.delete(cb.dataset.sel); }
    if (cb.dataset.selall) (state.secIds[cb.dataset.selall] || []).forEach((id) => (cb.checked ? state.sel.add(id) : state.sel.delete(id)));
    const y = window.scrollY; renderList(); window.scrollTo({ top: y });
    return;
  }
  const go = e.target.closest('[data-go]'); if (go) { state.view = go.dataset.go; render(); return; }
  const f = e.target.closest('[data-filter]'); if (f) { state.filter = f.dataset.filter; render(); return; }
  const n = e.target.closest('[data-new]'); if (n) { startNew(n.dataset.new); return; }
  if (e.target.closest('[data-imp]')) { $('#impFile').click(); return; }
  const mo = e.target.closest('[data-more]'); if (mo) { const id = mo.dataset.more; if (state.expanded.has(id)) state.expanded.delete(id); else state.expanded.add(id); const y = window.scrollY; renderList(); window.scrollTo({ top: y }); return; }
  const dp = e.target.closest('[data-dup]'); if (dp) { duplicateInvoice(dp.dataset.dup); return; }
  const pd = e.target.closest('[data-pdf]'); if (pd) { downloadImported(pd.dataset.pdf); return; }
  const o = e.target.closest('[data-open]'); if (o) { const inv = state.invoices.find((x) => x.id === o.dataset.open); if (inv && inv.imported) openImported(inv.id); else openInvoice(o.dataset.open); }
});
$('#moreBtn').onclick = (e) => { e.stopPropagation(); $('#moreMenu').hidden = !$('#moreMenu').hidden; };
document.addEventListener('click', (e) => { if (!e.target.closest('.dropdown')) $('#moreMenu').hidden = true; });
$('#moreMenu').onclick = (e) => {
  const act = e.target.dataset.act; if (!act) return;
  $('#moreMenu').hidden = true;
  if (act === 'suppliers' || act === 'customers') { state.view = act; render(); }
  if (act === 'csv') exportCsv();
  if (act === 'backup') download(`fakturace-zaloha-${iso(new Date())}.json`, JSON.stringify(snapshot(), null, 2), 'application/json');
  if (act === 'restore') $('#restoreFile').click();
};
$('#restoreFile').onchange = async (e) => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  try {
    const j = JSON.parse(await f.text());
    if (!Array.isArray(j.invoices)) throw new Error('Soubor neobsahuje faktury.');
    if (!confirm(`Obnovit ze zálohy (${j.invoices.length} faktur)? Současná data budou nahrazena.`)) return;
    if (await commit(() => ({ suppliers: j.suppliers || [], customers: j.customers || [], invoices: j.invoices }))) { toast('Záloha obnovena'); state.view = 'list'; render(); }
  } catch (err) { toast('Obnovení selhalo: ' + err.message, true); }
};

load();


/* ================= Import PDF faktur ================= */
const IMPORT_URL = '/api/os?fn=fakturace&action=';
const impState = { rows: [], viewId: null };
document.addEventListener('click', (e) => { if (e.target.closest('#impBtn')) { $('#impFile').value = ''; $('#impFile').click(); } });
$('#impFile').addEventListener('change', async (e) => {
  const files = Array.from(e.target.files || []);
  if (!files.length) return;
  if (state.mode !== 'server') { toast('Import funguje jen s uložením v cloudu.', true); return; }
  const sups = state.suppliers.map((x) => ({ id: x.id, name: x.name, ico: x.ico, dic: x.dic }));
  impState.rows = [];
  let k = 0;
  for (const f of files) {
    k++;
    toast(`Čtu ${k}/${files.length}: ${f.name}`);
    if (f.size > 3 * 1024 * 1024) { impState.rows.push({ name: f.name, error: 'Soubor je větší než 3 MB.' }); continue; }
    try {
      const data = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] || ''); r.onerror = rej; r.readAsDataURL(f); });
      const r = await fetch(IMPORT_URL + 'import', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: f.name, data, suppliers: sups }) });
      const j = await r.json().catch(() => ({}));
      if (r.status === 401) { showLogin('bad'); return; }
      if (!r.ok) { impState.rows.push({ name: f.name, error: j.message || `HTTP ${r.status}` }); continue; }
      const p = j.parsed || {};
      const other = p.asCustomer || !p.supplierId;
      impState.rows.push({ name: f.name, pdf: j.pdf, readable: j.readable, how: other ? (p.asCustomer ? 'Lyvus je odběratel → Ostatní' : 'jiný vystavitel → Ostatní') : p.supplierHow, asCustomer: false,
        vendor: { name: p.issuer?.name || '', ico: p.issuer?.ico || '', dic: p.issuer?.dic || '' },
        supplierId: other ? OTHER : p.supplierId, number: p.number || '', vs: p.vs || '', issueDate: p.issueDate || '', taxDate: p.taxDate || p.issueDate || '',
        dueDate: p.dueDate || '', total: p.total || 0, currency: p.currency || 'CZK', customer: { name: p.customer?.name || '', ico: p.customer?.ico || '', dic: p.customer?.dic || '' } });
    } catch (err) { impState.rows.push({ name: f.name, error: err.message }); }
  }
  renderImport();
  $('#impDlg').showModal();
});
function impWarn(r) {
  const w = [];
  if (!r.readable) w.push('PDF nejde přečíst (sken) – vyplňte údaje ručně');
  if (r.asCustomer) w.push('Lyvus je na faktuře jako odběratel – nejde o přijatou fakturu?');
  if (!r.supplierId) w.push('Vyberte dodavatele');
  if (r.supplierId && r.number && state.invoices.some((i) => i.supplierId === r.supplierId && i.number === r.number && (r.supplierId !== OTHER || (i.vendor?.ico || '') === (r.vendor?.ico || '')))) w.push(`Faktura ${r.number} u tohoto dodavatele už existuje`);
  return w;
}
function renderImport() {
  const opts = (sel) => supOpts(sel, '— vyberte dodavatele —');
  $('#impRows').innerHTML = impState.rows.map((r, i) => {
    if (r.error) return `<div class="fk-imp-row bad"><b>📄 ${esc(r.name)}</b><div class="warn">${esc(r.error)}</div></div>`;
    const w = impWarn(r);
    return `<div class="fk-imp-row ${w.length ? 'warnrow' : ''}" data-i="${i}">
      <div class="fk-imp-file">📄 <b>${esc(r.name)}</b>${r.how && r.supplierId ? ` <span class="muted small">· ${r.supplierId === OTHER ? '' : 'dodavatel rozpoznán '}${esc(r.how)}</span>` : ''}</div>
      <div class="fk-grid">
        <label class="stack span3">Dodavatel (kdo fakturu vydal)<select data-f="supplierId">${opts(r.supplierId)}</select></label>
        ${r.supplierId === OTHER ? `<label class="stack span2">Vystavitel (od koho)<input data-f="vendor.name" value="${esc(r.vendor.name)}"></label><label class="stack">IČO vystavitele<input data-f="vendor.ico" value="${esc(r.vendor.ico)}" inputmode="numeric"></label>` : ''}
        <label class="stack">Číslo faktury<input data-f="number" value="${esc(r.number)}"></label>
        <label class="stack">Vystaveno<input type="date" data-f="issueDate" value="${esc(r.issueDate)}"></label>
        <label class="stack">Splatnost<input type="date" data-f="dueDate" value="${esc(r.dueDate)}"></label>
        <label class="stack span2">Odběratel<input data-f="customer.name" value="${esc(r.customer.name)}"></label>
        <label class="stack">IČO odběratele<input data-f="customer.ico" value="${esc(r.customer.ico)}" inputmode="numeric"></label>
        <label class="stack">Částka celkem<input data-f="total" value="${r.total ? String(r.total).replace('.', ',') : ''}" inputmode="decimal"></label>
        <label class="stack">Měna<select data-f="currency"><option ${r.currency === 'CZK' ? 'selected' : ''}>CZK</option><option ${r.currency === 'EUR' ? 'selected' : ''}>EUR</option></select></label>
        <label class="check"><input type="checkbox" data-f="skip" ${r.skip ? 'checked' : ''}> Neimportovat</label>
      </div>
      ${w.length ? `<div class="warn small">⚠ ${w.map(esc).join(' · ')}</div>` : ''}
    </div>`;
  }).join('');
  const n = impState.rows.filter((r) => !r.error && !r.skip).length;
  $('#impSave').textContent = `Importovat (${n})`;
}
$('#impRows').addEventListener('change', (e) => {
  const row = e.target.closest('[data-i]'); const f = e.target.dataset.f;
  if (!row || !f) return;
  const r = impState.rows[Number(row.dataset.i)];
  const v = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
  if (f.startsWith('customer.')) r.customer[f.slice(9)] = v;
  else if (f.startsWith('vendor.')) r.vendor[f.slice(7)] = v;
  else if (f === 'total') r.total = parseNum(v) || 0;
  else r[f] = v;
  if (f === 'supplierId') r.asCustomer = false;
  renderImport();
});
async function dropPdfs(rows) {
  for (const r of rows) if (r.pdf) { try { await fetch(IMPORT_URL + 'pdfdel', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(r.pdf) }); } catch { /* ignore */ } }
}
$('#impCancel').addEventListener('click', () => $('#impDlg').close());
// zavření bez importu → nahraná PDF smazat ze serveru
$('#impDlg').addEventListener('close', async () => { const rows = impState.rows; impState.rows = []; if (rows.length) await dropPdfs(rows); });
$('#impForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const ok = impState.rows.filter((r) => !r.error && !r.skip);
  const missing = ok.filter((r) => !r.supplierId);
  if (missing.length) { toast(`U ${missing.length} faktur vyberte dodavatele (nebo zaškrtněte „Neimportovat“).`, true); return; }
  const now = new Date().toISOString();
  const recs = ok.map((r) => ({
    id: uid('f'), supplierId: r.supplierId, number: r.number || r.name.replace(/\.pdf$/i, ''), vs: digits(r.vs || r.number), lang: 'cs', currency: r.currency, payment: 'transfer',
    issueDate: r.issueDate || iso(new Date()), taxDate: r.taxDate || r.issueDate || '', dueDate: r.dueDate || '',
    customer: { name: r.customer.name, ico: r.customer.ico, dic: r.customer.dic || '', street: '', zip: '', city: '', country: '' }, customerId: '', email: '',
    items: [{ desc: 'Importovaná faktura (PDF)', qty: 1, unit: '', price: Number(r.total) || 0, vat: 0 }], note: '', issuer: '',
    ...(r.supplierId === OTHER ? { vendor: { name: r.vendor.name.trim(), ico: r.vendor.ico.trim(), dic: r.vendor.dic || '' } } : {}),
    imported: true, pdf: r.pdf, createdAt: now, updatedAt: now,
  }));
  if (await commit((d) => { d.invoices.push(...recs); return d; })) {
    const skipped = impState.rows.filter((r) => r.skip);
    impState.rows = [];
    await dropPdfs(skipped);
    $('#impDlg').close();
    toast(`Importováno ${recs.length} faktur.`);
    state.view = 'list'; render();
  }
});

/* detail importované faktury */
function openImported(id) {
  const i = state.invoices.find((x) => x.id === id);
  if (!i) return;
  impState.viewId = id;
  $('#impViewTitle').textContent = `Faktura ${i.number}`;
  const tot = i.items && i.items[0] ? i.items[0].price : 0;
  $('#impViewBody').innerHTML = `<div class="fk-grid">
    <label class="stack span3">Dodavatel<select name="supplierId">${supOpts(isOther(i) ? OTHER : i.supplierId)}</select></label>
    <label class="stack span2">Vystavitel (u ostatních)<input name="vname" value="${esc(i.vendor?.name || '')}"></label>
    <label class="stack">IČO vystavitele<input name="vico" value="${esc(i.vendor?.ico || '')}" inputmode="numeric"></label>
    <label class="stack">Číslo faktury<input name="number" value="${esc(i.number)}"></label>
    <label class="stack">Vystaveno<input type="date" name="issueDate" value="${esc(i.issueDate)}"></label>
    <label class="stack">Splatnost<input type="date" name="dueDate" value="${esc(i.dueDate)}"></label>
    <label class="stack span2">Odběratel<input name="cname" value="${esc(i.customer?.name || '')}"></label>
    <label class="stack">IČO odběratele<input name="cico" value="${esc(i.customer?.ico || '')}"></label>
    <label class="stack">Částka celkem<input name="total" value="${String(tot).replace('.', ',')}" inputmode="decimal"></label>
    <label class="stack">Měna<select name="currency"><option ${i.currency === 'CZK' ? 'selected' : ''}>CZK</option><option ${i.currency === 'EUR' ? 'selected' : ''}>EUR</option></select></label>
    <label class="check"><input type="checkbox" name="paid" ${i.paid ? 'checked' : ''}> Zaplaceno</label>
  </div><p class="muted small">📎 ${esc(i.pdf?.name || '')} · importováno ${czDate(String(i.createdAt || '').slice(0, 10))}</p>`;
  $('#impView').showModal();
}
async function downloadImported(id) {
  const i = state.invoices.find((x) => x.id === (id || impState.viewId));
  if (!i || !i.pdf) return;
  try {
    const r = await fetch(`${IMPORT_URL}pdf&id=${encodeURIComponent(i.pdf.id)}&n=${i.pdf.chunks}&name=${encodeURIComponent(i.pdf.name || 'faktura.pdf')}`, { credentials: 'same-origin' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    download(i.pdf.name || `${i.number}.pdf`, await r.blob(), 'application/pdf');
  } catch (err) { toast('PDF se nepodařilo stáhnout: ' + err.message, true); }
}
$('#impPdf').addEventListener('click', () => downloadImported());
$('#impViewForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target, id = impState.viewId;
  const ok = await commit((d) => {
    const i = d.invoices.find((x) => x.id === id);
    if (i) {
      Object.assign(i, { supplierId: f.supplierId.value, number: f.number.value.trim(), issueDate: f.issueDate.value, dueDate: f.dueDate.value, currency: f.currency.value, paid: f.paid.checked, updatedAt: new Date().toISOString() });
      i.customer = { ...(i.customer || {}), name: f.cname.value.trim(), ico: f.cico.value.trim() };
      if (i.supplierId === OTHER) i.vendor = { ...(i.vendor || {}), name: f.vname.value.trim(), ico: f.vico.value.trim() }; else delete i.vendor;
      i.items = [{ desc: 'Importovaná faktura (PDF)', qty: 1, unit: '', price: parseNum(f.total.value) || 0, vat: 0 }];
    }
    return d;
  });
  if (ok) { $('#impView').close(); toast('Uloženo'); render(); }
});
$('#impDel').addEventListener('click', async () => {
  const i = state.invoices.find((x) => x.id === impState.viewId);
  if (!i || !confirm(`Smazat importovanou fakturu ${i.number} včetně PDF?`)) return;
  if (await commit((d) => { d.invoices = d.invoices.filter((x) => x.id !== i.id); return d; })) {
    await dropPdfs([i]);
    $('#impView').close(); toast('Smazáno'); render();
  }
});
document.querySelectorAll('#impDlg [data-close], #impView [data-close]').forEach((b) => b.addEventListener('click', () => b.closest('dialog').close()));


/* znovu přečíst částky importovaných faktur z uložených PDF */
async function reparseImported(ids) {
  const list = state.invoices.filter((i) => i.imported && i.pdf && (!ids || ids.includes(i.id)));
  if (!list.length) return [];
  const sups = state.suppliers.map((x) => ({ id: x.id, name: x.name, ico: x.ico, dic: x.dic }));
  const r = await fetch(IMPORT_URL + 'reparse', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ suppliers: sups, items: list.map((i) => i.pdf) }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.message || `HTTP ${r.status}`);
  return list.map((i) => ({ inv: i, p: j.parsed && j.parsed[i.pdf.id] })).filter((x) => x.p);
}
document.addEventListener('click', async (e) => {
  if (!e.target.closest('#reparseBtn')) return;
  const btn = e.target.closest('#reparseBtn');
  btn.disabled = true; btn.textContent = '↻ Čtu PDF…';
  try {
    const res = await reparseImported();
    const changes = res.filter(({ inv, p }) => p.total && Math.abs((inv.items?.[0]?.price || 0) - p.total) > 0.004);
    if (!changes.length) { toast('Všechny částky souhlasí s PDF.'); return; }
    const lines = changes.slice(0, 15).map(({ inv, p }) => `${inv.number}: ${kc(inv.items?.[0]?.price || 0, inv.currency)} → ${kc(p.total, p.currency)}`).join('\n');
    if (!confirm(`Opravit částky u ${changes.length} faktur podle PDF?\n\n${lines}${changes.length > 15 ? '\n…' : ''}`)) return;
    const map = new Map(changes.map(({ inv, p }) => [inv.id, p]));
    if (await commit((d) => {
      d.invoices.forEach((i) => { const p = map.get(i.id); if (p) { i.items = [{ desc: 'Importovaná faktura (PDF)', qty: 1, unit: '', price: p.total, vat: 0 }]; i.currency = p.currency || i.currency; i.updatedAt = new Date().toISOString(); } });
      return d;
    })) { toast(`Opraveno ${changes.length} částek.`); render(); }
  } catch (err) { toast('Nepodařilo se: ' + err.message, true); }
  finally { btn.disabled = false; btn.textContent = '↻ Přečíst částky z PDF znovu'; }
});


/* hromadné smazání importovaných faktur – potvrzení napsáním „SMAZAT“ */
const delList = () => {
  const sc = $('#delScope').value;
  return state.invoices.filter((i) => i.imported && (sc === '*' || (sc === OTHER ? isOther(i) : i.supplierId === sc)));
};
function delRefresh() {
  const n = delList().length;
  $('#delCount').textContent = n ? `Smaže se ${n} ${n === 1 ? 'faktura' : n >= 2 && n <= 4 ? 'faktury' : 'faktur'}.` : 'Žádné importované faktury.';
  $('#delGo').disabled = !(n && $('#delConfirm').value.trim().toUpperCase() === 'SMAZAT');
  $('#delGo').textContent = n ? `Smazat ${n}` : 'Smazat';
}
document.addEventListener('click', (e) => {
  if (!e.target.closest('#delImpBtn')) return;
  const cnt = (id) => state.invoices.filter((i) => i.imported && (id === '*' || (id === OTHER ? isOther(i) : i.supplierId === id))).length;
  $('#delScope').innerHTML = `<option value="*">Všichni dodavatelé (${cnt('*')})</option>` + state.suppliers.filter((x) => cnt(x.id)).map((x) => `<option value="${esc(x.id)}">${esc(x.name)} (${cnt(x.id)})</option>`).join('') + (cnt(OTHER) ? `<option value="${OTHER}">Ostatní faktury (${cnt(OTHER)})</option>` : '');
  $('#delConfirm').value = '';
  delRefresh();
  $('#delImpDlg').showModal();
});
$('#delScope').addEventListener('change', delRefresh);
$('#delConfirm').addEventListener('input', delRefresh);
document.querySelectorAll('#delImpDlg [data-close]').forEach((b) => b.addEventListener('click', () => $('#delImpDlg').close()));
$('#delImpForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  if ($('#delConfirm').value.trim().toUpperCase() !== 'SMAZAT') return;
  const list = delList();
  if (!list.length) return;
  const ids = new Set(list.map((i) => i.id));
  $('#delGo').disabled = true; $('#delGo').textContent = 'Mažu…';
  if (await commit((d) => { d.invoices = d.invoices.filter((i) => !ids.has(i.id)); return d; })) {
    await dropPdfs(list);
    $('#delImpDlg').close();
    toast(`Smazáno ${list.length} importovaných faktur.`);
    render();
  } else { delRefresh(); }
});
