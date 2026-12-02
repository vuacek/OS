'use strict';

/* ================= Nastavení ================= */
const API = 'api/clients';
const LS = {
  data: 'evidence.data.v1',
  pwd: 'lyvus.os.pwd',
  cols: 'evidence.cols.v2',
  colOrder: 'evidence.colorder.v2',
};
const PAYMENT_BAD = ['Nezaplaceno', 'Po splatnosti', 'Částečně zaplaceno'];

/* ================= Pomocné funkce ================= */
const $ = (s) => document.querySelector(s);
const pad = (n) => String(n).padStart(2, '0');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function today() { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }
function parseISO(s) {
  if (!s) return null;
  const [y, m, d] = String(s).split('-').map(Number);
  return y && m && d ? new Date(y, m - 1, d) : null;
}
function toISO(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function addMonths(d, n) {
  const r = new Date(d.getFullYear(), d.getMonth() + n, 1);
  const last = new Date(r.getFullYear(), r.getMonth() + 1, 0).getDate();
  r.setDate(Math.min(d.getDate(), last));
  return r;
}
/** Datum vždy ve formátu DD.MM.YYYY. */
function fmtDate(s) { const d = parseISO(s); return d ? `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}` : ''; }
function daysUntil(s) { const d = parseISO(s); return d ? Math.round((d - today()) / 86400000) : null; }
/** 'expired' | 'soon' (do 1 měsíce) | 'ok' | null */
function urgency(s) {
  const d = parseISO(s);
  if (!d) return null;
  const t = today();
  if (d < t) return 'expired';
  if (d <= addMonths(t, 1)) return 'soon';
  return 'ok';
}
/** Konec smlouvy: 'expired' | 'm1' (do 1 měsíce) | 'm3' (do 3 měsíců) | 'ok' | null */
function contractUrgency(s) {
  const d = parseISO(s);
  if (!d) return null;
  const t = today();
  if (d < t) return 'expired';
  if (d <= addMonths(t, 1)) return 'm1';
  if (d <= addMonths(t, 3)) return 'm3';
  return 'ok';
}
function plDays(n) { n = Math.abs(n); return n === 1 ? 'den' : n >= 2 && n <= 4 ? 'dny' : 'dní'; }
const money = (n) => (n === '' || n == null || isNaN(n)) ? '' :
  new Intl.NumberFormat('cs-CZ', { style: 'currency', currency: 'CZK', maximumFractionDigits: 0 }).format(n);
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));

function lsGet(k, fallback) { try { const v = localStorage.getItem(k); return v == null ? fallback : JSON.parse(v); } catch { return fallback; } }
function lsSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } }

/* ================= Stav klienta (OK / Pozor / Kritické) ================= */
const REQUIRED_FIELDS = [
  ['ico', 'IČO'], ['jednatel', 'jednatel'], ['sidlo', 'sídlo'], ['email', 'e-mail'], ['telefon', 'telefon'],
  ['cisloSmlouvy', 'číslo smlouvy'], ['smlouvaOd', 'smlouva od'], ['smlouvaDo', 'smlouva do'], ['cena', 'cena'],
  ['stavPlatby', 'stav platby'], ['aml', 'kontrola AML'], ['dalsiKontrola', 'příští kontrola AML'],
];
/**
 * Kritické (červená): smlouva končí do 1 měsíce nebo už skončila, AML „Ne“, kontrola AML po termínu, nezaplaceno / po splatnosti.
 * Pozor (oranžová): smlouva končí do 3 měsíců, kontrola AML do 1 měsíce, částečně zaplaceno, chybí jakýkoli údaj.
 * OK (zelená): bez jediné výhrady.
 */
function clientStatus(c) {
  if (c.ukonceno) return { level: 'arch', label: 'Ukončeno', crit: [], warn: [] };
  const crit = [], warn = [];
  if (!isInquiry(c)) {
    const u = contractUrgency(c.smlouvaDo);
    if (u === 'expired') crit.push('smlouva skončila');
    else if (u === 'm1') crit.push('smlouva končí do 1 měsíce');
    else if (u === 'm3') warn.push('smlouva končí do 3 měsíců');
  }
  if (c.aml === 'Ne') crit.push('AML není v pořádku');
  const k = urgency(c.dalsiKontrola);
  if (k === 'expired') crit.push('kontrola AML po termínu');
  else if (k === 'soon') warn.push('kontrola AML do 1 měsíce');
  if (c.stavPlatby === 'Nezaplaceno') crit.push('nezaplaceno');
  if (c.stavPlatby === 'Po splatnosti') crit.push('platba po splatnosti');
  if (c.stavPlatby === 'Částečně zaplaceno') warn.push('částečně zaplaceno');
  const missing = REQUIRED_FIELDS.filter(([key]) => !String(c[key] ?? '').trim()).map(([, label]) => label);
  if (missing.length) warn.push('chybí: ' + missing.join(', '));
  if (isInquiry(c)) return { level: crit.length ? 'crit' : 'inq', label: crit.length ? 'Kritické' : 'Poptávka', crit, warn };
  if (crit.length) return { level: 'crit', label: 'Kritické', crit, warn };
  if (warn.length) return { level: 'warn', label: 'Pozor', crit, warn };
  return { level: 'ok', label: 'OK', crit, warn };
}
const STATUS_ORDER = { crit: 0, inq: 1, warn: 2, ok: 3, arch: 4 };

/* ================= Sloupce ================= */
const COLUMNS = [
  {
    key: 'status', label: 'Stav', def: true, sortVal: (c) => STATUS_ORDER[clientStatus(c).level],
    render: (c) => {
      const st = clientStatus(c);
      const reasons = [...st.crit, ...st.warn];
      return `<span class="pill st-${st.level}" title="${esc(reasons.join(' • ') || 'Vše v pořádku')}">${st.label}</span>`;
    },
  },
  { key: 'nazev', label: 'Název / Jméno', def: true, render: (c) => `<strong>${esc(c.nazev)}</strong>` },
  { key: 'cisloSmlouvy', label: 'Číslo smlouvy', def: true },
  { key: 'ico', label: 'IČO', def: true },
  { key: 'jednatel', label: 'Jednatel', def: true },
  { key: 'telefon', label: 'Telefon', def: false, render: (c) => c.telefon ? `<a href="tel:${esc(c.telefon.replace(/\s/g, ''))}">${esc(c.telefon)}</a>` : '' },
  { key: 'email', label: 'E-mail', def: true, render: (c) => c.email ? `<a href="mailto:${esc(c.email)}">${esc(c.email)}</a>` : '' },
  { key: 'smlouvaOd', label: 'Smlouva od', def: false, type: 'date' },
  { key: 'smlouvaDo', label: 'Smlouva do', def: true, type: 'date' },
  {
    key: 'zbyva', label: 'Zbývá', def: true, sortVal: (c) => daysUntil(c.smlouvaDo),
    render: (c) => {
      const d = daysUntil(c.smlouvaDo);
      if (d == null) return '';
      const u = contractUrgency(c.smlouvaDo);
      if (d < 0) return `<span class="pill grey">skončila před ${-d} ${plDays(d)}</span>`;
      if (d === 0) return `<span class="pill bad">končí dnes</span>`;
      return `<span class="pill ${u === 'm1' ? 'bad' : u === 'm3' ? 'warn' : 'grey'}">${d} ${plDays(d)}</span>`;
    },
  },
  {
    key: 'upominka', label: 'Upomínka', def: true, sortVal: (c) => c.pripomenuto || null,
    render: (c) => {
      const u = contractUrgency(c.smlouvaDo);
      if (c.ukonceno || isInquiry(c) || (u !== 'm1' && u !== 'expired')) return c.pripomenuto ? `<span class="muted">✉ ${fmtDate(c.pripomenuto)}</span>` : '';
      if (!c.pripomenuto) return `<button type="button" class="remind" data-remind="${esc(c.id)}" title="Poslat upomínku k prodloužení smlouvy">✉ Poslat upomínku</button>`;
      return `<span class="sent-date" title="Upomínka naposledy odeslána">✉ ${fmtDate(c.pripomenuto)}</span>` +
        `<button type="button" class="resend" data-remind="${esc(c.id)}" title="Poslat upomínku znovu">↻</button>`;
    },
  },
  {
    key: 'aml', label: 'AML', def: true,
    render: (c) => c.aml === 'OK' ? '<span class="pill ok">OK</span>' : c.aml === 'Ne' ? '<span class="pill bad">Ne</span>' : '',
  },
  { key: 'posledniKontrola', label: 'Poslední kontrola', def: false, type: 'date' },
  {
    key: 'intervalKontroly', label: 'Interval kontroly', def: false, sortVal: (c) => num(c.intervalKontroly),
    render: (c) => c.intervalKontroly ? `${esc(c.intervalKontroly)} měs.` : '',
  },
  {
    key: 'dalsiKontrola', label: 'Příští kontrola', def: true, type: 'date',
    render: (c) => {
      const u = urgency(c.dalsiKontrola);
      const cls = u === 'expired' ? 't-bad' : u === 'soon' ? 't-warn' : '';
      return `<span class="${cls}">${fmtDate(c.dalsiKontrola)}</span>`;
    },
  },
  {
    key: 'cena', label: 'Cena', def: true, sortVal: (c) => num(c.cena),
    render: (c) => c.cena === '' || c.cena == null ? '' : `${money(c.cena)}${c.obdobiCeny ? ` <span class="muted">/ ${esc(c.obdobiCeny)}</span>` : ''}`,
  },
  {
    key: 'stavPlatby', label: 'Stav platby', def: true,
    render: (c) => {
      if (!c.stavPlatby) return '';
      const cls = c.stavPlatby === 'Zaplaceno' ? 'ok' : c.stavPlatby === 'Částečně zaplaceno' ? 'warn' : 'bad';
      return `<span class="pill ${cls}">${esc(c.stavPlatby)}</span>`;
    },
  },
  { key: 'stav', label: 'Klient / Poptávka', def: false, render: (c) => esc(c.stav || 'Klient') },
  { key: 'sidlo', label: 'Adresa sídla', def: false },
  { key: 'pripomenuto', label: 'Upomínka odeslána', def: false, type: 'date' },
  { key: 'smlouvaOdeslana', label: 'Smlouva odeslána', def: false, type: 'date' },
  { key: 'poznamka', label: 'Poznámka', def: false, cls: 'note', render: (c) => `<span title="${esc(c.poznamka)}">${esc(c.poznamka)}</span>` },
];
function num(v) { const n = parseFloat(v); return isNaN(n) ? null : n; }
function isInquiry(c) { return c.stav === 'Poptávka'; }
const DEFAULT_SORT = { key: 'smlouvaDo', dir: 'asc' };

function loadColOrder() {
  const all = COLUMNS.map((c) => c.key);
  const saved = lsGet(LS.colOrder, null);
  if (!Array.isArray(saved)) return all;
  return [...saved.filter((k) => all.includes(k)), ...all.filter((k) => !saved.includes(k))];
}

/* ================= Stav ================= */
const state = {
  clients: [],
  updatedAt: null,
  mode: 'server', // 'server' | 'local'
  pwd: localStorage.getItem(LS.pwd) || '', // heslo se zadává jednou při vstupu do Lyvus OS
  cols: lsGet(LS.cols, COLUMNS.filter((c) => c.def).map((c) => c.key)), // zobrazené sloupce
  colOrder: loadColOrder(),                                              // pořadí všech sloupců
  sort: { ...DEFAULT_SORT },                                             // po každém otevření vždy podle „Smlouva do“
  filter: 'all',
  search: '',
  showArchived: false,
  editingId: null,
  nextTouched: false,
};

/* ================= Načítání / ukládání ================= */
async function api(method, body) {
  return fetch(API, {
    method,
    headers: { 'Content-Type': 'application/json', 'x-app-password': encodeURIComponent(state.pwd) },
    body: body ? JSON.stringify(body) : undefined,
  });
}

async function load() {
  let r;
  try { r = await api('GET'); } catch { return startLocal('Server není dostupný.'); }

  const isJson = (r.headers.get('content-type') || '').includes('json');
  if (r.status === 401) return showLogin(state.pwd ? 'Nesprávné heslo.' : '');
  if (r.status === 503 && isJson) {
    const j = await r.json().catch(() => ({}));
    return startLocal(`Server není nastaven – chybí proměnné prostředí: ${(j.missing || []).join(', ')}. Viz README.`);
  }
  if (!r.ok || !isJson) return startLocal('API není k dispozici (lokální náhled).');

  const j = await r.json();
  state.clients = j.clients || [];
  state.updatedAt = j.updatedAt || null;
  state.mode = 'server';
  await loadSettings();
  showApp();
}

function startLocal(reason) {
  state.mode = 'local';
  state.clients = lsGet(LS.data, []);
  loadSettings();
  showApp(`<strong>Lokální režim:</strong> data se ukládají jen v tomto prohlížeči. ${esc(reason)}`);
}

/** Načte aktuální data ze serveru bez překreslení obrazovky. */
async function fetchLatest() {
  const r = await api('GET');
  if (!r.ok) throw new Error('načtení selhalo (' + r.status + ')');
  const j = await r.json();
  state.clients = j.clients || [];
  state.updatedAt = j.updatedAt || null;
}

/**
 * Provede změnu dat a uloží ji. `fn` dostane kopii seznamu klientů a vrátí nový seznam.
 * Pokud data mezitím změnil někdo jiný (nebo e-mailový robot), načte se aktuální verze
 * a změna se na ni použije znovu – nic se nepřepíše.
 */
async function commit(fn) {
  if (state.mode === 'local') {
    state.clients = fn(JSON.parse(JSON.stringify(state.clients)));
    lsSet(LS.data, state.clients);
    return true;
  }
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      const next = fn(JSON.parse(JSON.stringify(state.clients)));
      const r = await api('PUT', { clients: next, baseUpdatedAt: state.updatedAt });
      if (r.status === 409) { await fetchLatest(); continue; }
      if (r.status === 401) { showLogin('Přihlášení vypršelo.'); return false; }
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).message || r.status);
      state.clients = next;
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
// Heslo se zadává při vstupu do Lyvus OS – bez platného hesla zpět na přihlášení OS.
function showLogin(msg) {
  try { localStorage.removeItem(LS.pwd); localStorage.removeItem('evidence.pwd'); } catch (_) { /* ignore */ }
  location.replace('../?next=evidence/' + (msg ? '&err=1' : ''));
}

function showApp(bannerHtml) {
  $('#loginScreen').hidden = true;
  $('#app').hidden = false;
  const b = $('#modeBadge');
  b.textContent = state.mode === 'server' ? 'Uloženo v cloudu' : 'Lokální režim';
  b.className = 'mode' + (state.mode === 'local' ? ' local' : '');
  $('#logoutBtn').hidden = state.mode === 'local';
  $('#mailBtn').hidden = state.mode === 'local';
  if (state.mode === 'server' && !state.mailTimer) {
    setTimeout(() => checkMail(true), 1500);
    state.mailTimer = setInterval(() => { if (!document.hidden && !$('#app').hidden) checkMail(true); }, 10 * 60 * 1000);
  }
  const banner = $('#banner');
  banner.hidden = !bannerHtml;
  banner.innerHTML = bannerHtml || '';
  render();
}

/* ================= Filtry a výpočty ================= */
const FILTERS = {
  all: { label: 'Aktivní (vše)', test: () => true },
  crit: { label: 'Kritické – jednat hned', cls: 'bad', test: (c) => clientStatus(c).level === 'crit' },
  warn: { label: 'Pozor – doplnit / hlídat', cls: 'warn', test: (c) => clientStatus(c).level === 'warn' },
  okk: { label: 'V pořádku', cls: 'good', test: (c) => clientStatus(c).level === 'ok' },
  inquiry: { label: 'Nové poptávky', cls: 'inq', test: isInquiry },
  m3: { label: 'Končí do 3 měsíců', cls: 'warn', test: (c) => !isInquiry(c) && ['m1', 'm3'].includes(contractUrgency(c.smlouvaDo)) },
};

function visibleClients() {
  const q = state.search.trim().toLowerCase();
  const f = FILTERS[state.filter] || FILTERS.all;
  let list = state.clients.filter((c) => state.showArchived || !c.ukonceno);
  if (state.filter !== 'all') list = list.filter(f.test);
  if (q) {
    list = list.filter((c) => ['nazev', 'ico', 'jednatel', 'email', 'telefon', 'poznamka']
      .some((k) => String(c[k] || '').toLowerCase().includes(q)));
  }
  return sortList(list);
}

function sortList(list) {
  const col = COLUMNS.find((c) => c.key === state.sort.key) || COLUMNS.find((c) => c.key === 'smlouvaDo');
  const dir = state.sort.dir === 'desc' ? -1 : 1;
  const val = (c) => {
    if (col.sortVal) return col.sortVal(c);
    const v = c[col.key];
    if (v === '' || v == null) return null;
    if (col.type === 'date') { const d = parseISO(v); return d ? d.getTime() : null; }
    return String(v);
  };
  return [...list].sort((a, b) => {
    if (isInquiry(a) !== isInquiry(b)) return isInquiry(a) ? -1 : 1; // poptávky vždy nahoře
    const va = val(a), vb = val(b);
    if (va == null && vb == null) return 0;
    if (va == null) return 1; // prázdné vždy na konec
    if (vb == null) return -1;
    if (typeof va === 'string') return va.localeCompare(vb, 'cs', { numeric: true }) * dir;
    return (va - vb) * dir;
  });
}

/* ================= Vykreslení ================= */
function render() {
  renderStats();
  renderTable();
  renderColsMenu();
}

function renderStats() {
  const active = state.clients.filter((c) => !c.ukonceno);
  $('#stats').innerHTML = Object.entries(FILTERS).map(([key, f]) => {
    const n = key === 'all' ? active.length : active.filter(f.test).length;
    const cls = ['stat', state.filter === key ? 'active' : '', n > 0 && f.cls ? f.cls : ''].join(' ');
    return `<button type="button" class="${cls}" data-filter="${key}"><span class="n">${n}</span><span class="l">${f.label}</span></button>`;
  }).join('');
}

function renderTable() {
  const cols = visibleColumns();
  const thead = $('#table thead');
  thead.innerHTML = '<tr>' + cols.map((c) => {
    const arrow = state.sort.key === c.key ? `<span class="arrow">${state.sort.dir === 'asc' ? '▲' : '▼'}</span>` : '';
    return `<th data-sort="${c.key}">${esc(c.label)}${arrow}</th>`;
  }).join('') + '</tr>';

  const list = visibleClients();
  $('#table tbody').innerHTML = list.map((c) => {
    const u = contractUrgency(c.smlouvaDo);
    const rowCls = c.ukonceno ? 'archived' : isInquiry(c) ? 'inquiry'
      : u === 'expired' ? 'expired' : u === 'm1' ? 'm1' : u === 'm3' ? 'm3' : '';
    const tds = cols.map((col) => {
      const html = col.render ? col.render(c) : col.type === 'date' ? fmtDate(c[col.key]) : esc(c[col.key]);
      return `<td${col.cls ? ` class="${col.cls}"` : ''}>${html}</td>`;
    }).join('');
    return `<tr class="${rowCls}" data-id="${esc(c.id)}">${tds}</tr>`;
  }).join('');

  const empty = $('#empty');
  empty.hidden = list.length > 0;
  empty.textContent = state.clients.length ? 'Žádný klient neodpovídá filtru.' : 'Zatím žádní klienti. Začněte tlačítkem „+ Nový klient“.';

  const f = FILTERS[state.filter];
  $('#filterInfo').innerHTML = `Zobrazeno ${list.length} z ${state.clients.length}` +
    (state.filter !== 'all' ? ` · filtr: <strong>${esc(f.label)}</strong> <a href="#" id="clearFilter">zrušit</a>` : '');
}

function visibleColumns() {
  return state.colOrder.filter((k) => state.cols.includes(k)).map((k) => COLUMNS.find((c) => c.key === k)).filter(Boolean);
}

function renderColsMenu() {
  $('#colsMenu').innerHTML = '<div class="menu-head">Zaškrtněte sloupce a pořadí změňte šipkami nebo přetažením ⠿</div>' +
    state.colOrder.map((k, i) => {
      const c = COLUMNS.find((x) => x.key === k);
      return `<div class="col-item" draggable="true" data-key="${k}">
        <span class="grip" title="Přetáhnout">⠿</span>
        <label><input type="checkbox" data-col="${k}" ${state.cols.includes(k) ? 'checked' : ''}> ${esc(c.label)}</label>
        <span class="col-move">
          <button type="button" data-move="-1" data-key="${k}" ${i === 0 ? 'disabled' : ''} title="Posunout doleva">▲</button>
          <button type="button" data-move="1" data-key="${k}" ${i === state.colOrder.length - 1 ? 'disabled' : ''} title="Posunout doprava">▼</button>
        </span>
      </div>`;
    }).join('') +
    '<div class="menu-foot"><button type="button" data-cols="all">Vše</button><button type="button" data-cols="default">Výchozí</button></div>';
}

/* ================= Formulář ================= */
const form = $('#clientForm');
const dlg = $('#dlg');
const FIELDS = ['nazev', 'stav', 'ico', 'jednatel', 'sidlo', 'telefon', 'email', 'cisloSmlouvy', 'pripomenuto', 'smlouvaOdeslana',
  'smlouvaOd', 'smlouvaDo', 'cena', 'obdobiCeny',
  'stavPlatby', 'aml', 'posledniKontrola', 'intervalKontroly', 'dalsiKontrola', 'poznamka'];

function computeNext() {
  const last = parseISO(form.posledniKontrola.value);
  const months = parseInt(form.intervalKontroly.value, 10);
  return last && months > 0 ? toISO(addMonths(last, months)) : '';
}

/** id = úprava existující karty; prefill = nová karta s předvyplněnými údaji (např. z e-mailu). */
function openForm(id, prefill) {
  const existing = id ? state.clients.find((x) => x.id === id) : null;
  const c = existing || prefill || null;
  state.editingId = existing ? existing.id : null;
  state.prefillExtra = !existing && prefill ? { zdroj: prefill.zdroj, emailMessageId: prefill.emailMessageId } : null;
  form.reset();
  FIELDS.forEach((k) => { form[k].value = c ? (c[k] ?? '') : ''; });
  if (!form.stav.value) form.stav.value = 'Klient';
  form.ukonceno.checked = !!(c && c.ukonceno);
  $('#dlgTitle').textContent = existing ? existing.nazev || 'Upravit klienta' : prefill ? 'Nová poptávka z e-mailu' : 'Nový klient';
  $('#deleteBtn').hidden = !existing;
  state.nextTouched = !!(c && c.dalsiKontrola && c.dalsiKontrola !== computeNext());
  dlg.showModal();
  renderCardStatus();
  if (!existing) form.nazev.focus();
}

/** Souhrn problémů nahoře v kartě klienta (aktualizuje se při psaní). */
function renderCardStatus() {
  const box = $('#cardStatus');
  if (!box) return;
  const st = clientStatus(formData());
  const items = [
    ...st.crit.map((r) => `<li class="c">${esc(r)}</li>`),
    ...st.warn.map((r) => `<li class="w">${esc(r)}</li>`),
  ].join('');
  const head = { crit: 'Kritické – je potřeba jednat hned', warn: 'Pozor – doplňte nebo hlídejte', ok: 'V pořádku', inq: 'Poptávka – doplňte údaje', arch: 'Ukončená spolupráce' }[st.level];
  box.className = 'card-status st-' + st.level;
  box.innerHTML = `<span class="pill st-${st.level}">${st.label}</span> <strong>${head}</strong>${items ? `<ul>${items}</ul>` : ''}`;
}

function autoNext() {
  if (state.nextTouched) return;
  const n = computeNext();
  if (n) form.dalsiKontrola.value = n;
}

/** Aktuální hodnoty z formuláře karty. */
function formData() {
  const data = {};
  FIELDS.forEach((k) => { data[k] = form[k].value.trim(); });
  data.ukonceno = form.ukonceno.checked;
  return data;
}

/** Uloží kartu z formuláře. close=false → formulář zůstane otevřený (např. po vytvoření smlouvy). */
async function saveCardFromForm(close) {
  const data = formData();
  if (!data.nazev) { form.nazev.focus(); toast('Vyplňte název / jméno.', true); return false; }
  if (data.smlouvaOd && data.smlouvaDo && data.smlouvaDo < data.smlouvaOd) {
    toast('Datum „Smlouva do“ je dřív než „Smlouva od“.', true);
    return false;
  }
  const editingId = state.editingId || uid();
  const extra = state.prefillExtra || {};
  const now = new Date().toISOString();
  const ok = await commit((list) => {
    const i = list.findIndex((x) => x.id === editingId);
    if (i >= 0) list[i] = { ...list[i], ...data, upraveno: now };
    else list.push({ id: editingId, ...extra, ...data, vytvoreno: now });
    return list;
  });
  if (!ok) return false;
  state.editingId = editingId;
  state.prefillExtra = null;
  $('#deleteBtn').hidden = false;
  if (close) dlg.close();
  render();
  renderCardStatus();
  toast('Uloženo');
  return true;
}

async function saveForm(e) {
  e.preventDefault();
  await saveCardFromForm(true);
}

async function deleteClient() {
  const c = state.clients.find((x) => x.id === state.editingId);
  if (!c || !confirm(`Opravdu smazat „${c.nazev}“? Tuto akci nelze vrátit.`)) return;
  const ok = await commit((list) => list.filter((x) => x.id !== c.id));
  if (!ok) return;
  dlg.close();
  render();
  toast('Smazáno');
}

/* ================= Poptávky z e-mailu ================= */
let mailChecking = false;
async function checkMail(silent) {
  if (state.mode !== 'server' || mailChecking) return;
  mailChecking = true;
  const btn = $('#mailBtn');
  btn.disabled = true;
  btn.textContent = '📧 Kontroluji…';
  try {
    const r = await fetch('api/check-mail', { headers: { 'x-app-password': encodeURIComponent(state.pwd) } });
    const j = await r.json().catch(() => ({}));
    if (r.status === 503 && j.error === 'imap_not_configured') {
      if (!silent) toast('Schránka není nastavená – doplňte ji v Data → Nastavení → E-mailová schránka.', true);
      return;
    }
    if (!r.ok) throw new Error(j.message || j.error || r.status);
    const n = (j.created || []).length;
    if (n) {
      await fetchLatest();
      render();
      toast(`Nové poptávky z e-mailu: ${n} (${j.created.map((c) => c.nazev).join(', ')})`);
    } else if (!silent) {
      toast(j.checked ? `Zkontrolováno ${j.checked} nových e-mailů, žádná nová poptávka.` : 'Žádné nové e-maily.');
    }
  } catch (e) {
    if (!silent) toast('Kontrola e-mailů selhala: ' + e.message, true);
  } finally {
    mailChecking = false;
    btn.disabled = false;
    btn.textContent = '📧 Zkontrolovat e-maily';
  }
}

async function handlePaste(e) {
  e.preventDefault();
  const text = $('#pasteText').value;
  const from = $('#pasteFrom').value.trim();
  if (!text.trim()) return;
  const firstLine = (text.match(/^\s*(?:P[řr]edm[ěe]t|Subject|V[ěe]c)\s*:\s*(.+)$/im) || [])[1] || '';
  const fromLine = (text.match(/^\s*(?:Od|From|Odes[ií]latel)\s*:\s*(.+)$/im) || [])[1] || '';
  const fl = fromLine.match(/^(.*?)\s*<([^>]+)>/);
  const analysis = EmailExtract.analyzeEmail({
    fromAddress: from || (fl ? fl[2] : (fromLine.match(/\S+@\S+/) || [''])[0]),
    fromName: fl ? fl[1].replace(/["']/g, '').trim() : '',
    subject: firstLine,
    text,
    date: new Date().toISOString(),
  }, { force: true });

  let ares = null;
  if (analysis.fields.ico && state.mode === 'server') {
    try {
      const r = await fetch('api/ares?ico=' + analysis.fields.ico, { headers: { 'x-app-password': encodeURIComponent(state.pwd) } });
      if (r.ok) ares = await r.json();
    } catch { /* bez ARES */ }
  }
  const card = EmailExtract.buildCard(analysis, ares);
  $('#pasteDlg').close();
  $('#pasteText').value = '';
  $('#pasteFrom').value = '';
  openForm(null, card);
  toast('Údaje vytaženy – zkontrolujte a doplňte, pak Uložit.');
}

/* ================= Export / záloha ================= */
function download(name, content, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([content], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function exportCsv() {
  const cols = [
    ['nazev', 'Název / Jméno'], ['ico', 'IČO'], ['jednatel', 'Jednatel'], ['telefon', 'Telefon'], ['email', 'E-mail'],
    ['smlouvaOd', 'Smlouva od'], ['smlouvaDo', 'Smlouva do'], ['aml', 'AML'], ['posledniKontrola', 'Poslední kontrola'],
    ['intervalKontroly', 'Interval kontroly (měs.)'], ['dalsiKontrola', 'Příští kontrola'], ['cena', 'Cena (Kč)'],
    ['obdobiCeny', 'Období ceny'], ['stavPlatby', 'Stav platby'], ['ukonceno', 'Ukončeno'], ['poznamka', 'Poznámka'],
  ];
  const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const dateKeys = ['smlouvaOd', 'smlouvaDo', 'posledniKontrola', 'dalsiKontrola'];
  const rows = sortList(state.clients).map((c) => cols.map(([k]) => {
    if (dateKeys.includes(k)) return cell(fmtDate(c[k]));
    if (k === 'ukonceno') return cell(c.ukonceno ? 'ano' : '');
    return cell(c[k]);
  }).join(';'));
  const csv = '﻿' + [cols.map(([, l]) => cell(l)).join(';'), ...rows].join('\r\n');
  download(`evidence-smluv-${toISO(today())}.csv`, csv, 'text/csv;charset=utf-8');
}

function exportBackup() {
  download(`evidence-smluv-zaloha-${toISO(today())}.json`,
    JSON.stringify({ exported: new Date().toISOString(), clients: state.clients }, null, 2), 'application/json');
}

async function restoreBackup(file) {
  try {
    const j = JSON.parse(await file.text());
    const list = Array.isArray(j) ? j : j.clients;
    if (!Array.isArray(list)) throw new Error('Soubor neobsahuje seznam klientů.');
    if (!confirm(`Obnovit ${list.length} klientů ze zálohy? Současná data (${state.clients.length} klientů) budou nahrazena.`)) return;
    const restored = list.map((c) => ({ ...c, id: c.id || uid() }));
    const ok = await commit(() => restored);
    render();
    if (ok) toast('Záloha obnovena');
  } catch (e) {
    toast('Obnovení se nezdařilo: ' + e.message, true);
  }
}

/* ================= Toast ================= */
let toastTimer;
function toast(msg, isErr) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast' + (isErr ? ' err' : '');
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, isErr ? 6000 : 2200);
}

/* ================= Události ================= */
$('#loginForm').addEventListener('submit', (e) => {
  e.preventDefault();
  state.pwd = $('#loginPwd').value;
  localStorage.setItem(LS.pwd, state.pwd);
  load();
});

$('#addBtn').addEventListener('click', () => openForm(null));
$('#search').addEventListener('input', (e) => { state.search = e.target.value; renderTable(); });
$('#showArchived').addEventListener('change', (e) => { state.showArchived = e.target.checked; renderTable(); });

$('#stats').addEventListener('click', (e) => {
  const b = e.target.closest('[data-filter]');
  if (!b) return;
  state.filter = state.filter === b.dataset.filter ? 'all' : b.dataset.filter;
  render();
});
$('#filterInfo').addEventListener('click', (e) => {
  if (e.target.id === 'clearFilter') { e.preventDefault(); state.filter = 'all'; render(); }
});

$('#table thead').addEventListener('click', (e) => {
  const th = e.target.closest('[data-sort]');
  if (!th) return;
  const key = th.dataset.sort;
  state.sort = state.sort.key === key ? { key, dir: state.sort.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'asc' };
  renderTable();
});
$('#table tbody').addEventListener('click', (e) => {
  const rb = e.target.closest('[data-remind]');
  if (rb) { remindFromList(rb.dataset.remind); return; }
  if (e.target.closest('a')) return; // klik na e-mail / telefon
  const tr = e.target.closest('tr[data-id]');
  if (tr) openForm(tr.dataset.id);
});

// rozbalovací menu
function toggleMenu(menu) {
  const open = menu.hidden;
  document.querySelectorAll('.menu').forEach((m) => { m.hidden = true; });
  menu.hidden = !open;
}
$('#colsBtn').addEventListener('click', (e) => { e.stopPropagation(); toggleMenu($('#colsMenu')); });
$('#moreBtn').addEventListener('click', (e) => { e.stopPropagation(); toggleMenu($('#moreMenu')); });
document.addEventListener('click', (e) => {
  if (!e.target.closest('.dropdown')) document.querySelectorAll('.menu').forEach((m) => { m.hidden = true; });
});

$('#colsMenu').addEventListener('change', (e) => {
  const key = e.target.dataset.col;
  if (!key) return;
  if (e.target.checked) state.cols.push(key);
  else state.cols = state.cols.filter((k) => k !== key);
  if (!state.cols.length) state.cols = ['nazev'];
  lsSet(LS.cols, state.cols);
  renderTable();
  renderColsMenu();
});
$('#colsMenu').addEventListener('click', (e) => {
  e.stopPropagation();
  const mv = e.target.closest('[data-move]');
  if (mv) {
    const i = state.colOrder.indexOf(mv.dataset.key);
    const j = i + Number(mv.dataset.move);
    if (j < 0 || j >= state.colOrder.length) return;
    [state.colOrder[i], state.colOrder[j]] = [state.colOrder[j], state.colOrder[i]];
    saveColumns();
    return;
  }
  const act = e.target.dataset.cols;
  if (!act) return;
  state.cols = act === 'all' ? COLUMNS.map((c) => c.key) : COLUMNS.filter((c) => c.def).map((c) => c.key);
  if (act === 'default') state.colOrder = COLUMNS.map((c) => c.key);
  saveColumns();
});
function saveColumns() {
  lsSet(LS.cols, state.cols);
  lsSet(LS.colOrder, state.colOrder);
  renderTable();
  renderColsMenu();
}
// přetahování sloupců v menu
let dragKey = null;
$('#colsMenu').addEventListener('dragstart', (e) => {
  const it = e.target.closest('.col-item');
  if (!it) return;
  dragKey = it.dataset.key;
  it.classList.add('dragging');
  e.dataTransfer.effectAllowed = 'move';
  try { e.dataTransfer.setData('text/plain', dragKey); } catch { /* Safari */ }
});
$('#colsMenu').addEventListener('dragover', (e) => {
  const it = e.target.closest('.col-item');
  if (!it || !dragKey) return;
  e.preventDefault();
  document.querySelectorAll('.col-item.over').forEach((x) => x.classList.remove('over'));
  if (it.dataset.key !== dragKey) it.classList.add('over');
});
$('#colsMenu').addEventListener('drop', (e) => {
  const it = e.target.closest('.col-item');
  if (!it || !dragKey) return;
  e.preventDefault();
  const from = state.colOrder.indexOf(dragKey);
  const to = state.colOrder.indexOf(it.dataset.key);
  if (from >= 0 && to >= 0 && from !== to) {
    state.colOrder.splice(from, 1);
    state.colOrder.splice(to, 0, dragKey);
    saveColumns();
  }
  dragKey = null;
});
$('#colsMenu').addEventListener('dragend', () => {
  dragKey = null;
  document.querySelectorAll('.col-item').forEach((x) => x.classList.remove('dragging', 'over'));
});

$('#moreMenu').addEventListener('click', (e) => {
  const act = e.target.dataset.act;
  if (!act) return;
  $('#moreMenu').hidden = true;
  if (act === 'csv') exportCsv();
  if (act === 'backup') exportBackup();
  if (act === 'restore') $('#restoreFile').click();
  if (act === 'settings') openSettings();
  if (act === 'logout') { localStorage.removeItem(LS.pwd); localStorage.removeItem('evidence.pwd'); location.href = '../'; }
});
$('#restoreFile').addEventListener('change', (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (f) restoreBackup(f);
});

// formulář
form.addEventListener('submit', saveForm);
form.addEventListener('input', () => renderCardStatus());
form.addEventListener('change', () => renderCardStatus());
$('#dlgClose').addEventListener('click', () => dlg.close());
$('#cancelBtn').addEventListener('click', () => dlg.close());
$('#deleteBtn').addEventListener('click', deleteClient);
form.posledniKontrola.addEventListener('change', autoNext);
form.intervalKontroly.addEventListener('input', autoNext);
form.dalsiKontrola.addEventListener('input', () => { state.nextTouched = true; });
$('#recalcBtn').addEventListener('click', () => {
  const n = computeNext();
  if (!n) { toast('Vyplňte datum poslední kontroly a interval.', true); return; }
  form.dalsiKontrola.value = n;
  state.nextTouched = false;
});
$('#checkTodayBtn').addEventListener('click', () => {
  form.posledniKontrola.value = toISO(today());
  if (!form.aml.value) form.aml.value = 'OK';
  state.nextTouched = false;
  autoNext();
});

// poptávky z e-mailu
$('#mailBtn').addEventListener('click', () => checkMail(false));
$('#pasteBtn').addEventListener('click', () => { $('#pasteDlg').showModal(); $('#pasteText').focus(); });
$('#pasteForm').addEventListener('submit', handlePaste);
$('#pasteDlg').addEventListener('click', (e) => { if (e.target.closest('[data-close]')) $('#pasteDlg').close(); });

/* ================= Zadávání data ve formátu DD.MM.YYYY ================= */
// Původní <input type="date"> zůstává (drží hodnotu YYYY-MM-DD pro zbytek aplikace), jen se skryje.
// Vedle něj je textové pole DD.MM.YYYY a tlačítko s kalendářem.
function enhanceDateInputs(root) {
  const proto = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  root.querySelectorAll('input[type=date]:not([data-dmy])').forEach((native) => {
    native.dataset.dmy = '1';
    const wrap = document.createElement('span');
    wrap.className = 'date-wrap';
    const text = document.createElement('input');
    text.type = 'text';
    text.inputMode = 'numeric';
    text.placeholder = 'DD.MM.YYYY';
    text.maxLength = 10;
    text.autocomplete = 'off';
    if (native.required) text.required = true;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'date-btn';
    btn.title = 'Vybrat v kalendáři';
    btn.textContent = '📅';
    native.parentNode.insertBefore(wrap, native);
    wrap.append(text, btn, native);
    native.classList.add('date-native');
    native.tabIndex = -1;
    native.required = false;

    const show = () => { text.value = fmtDate(proto.get.call(native)); text.classList.remove('invalid'); };
    // když aplikace nastaví hodnotu programem (form.x.value = '2026-12-15'), zobrazí se i v textovém poli
    Object.defineProperty(native, 'value', {
      configurable: true,
      get() { return proto.get.call(this); },
      set(v) { proto.set.call(this, v); show(); },
    });
    const fire = () => { native.dispatchEvent(new Event('input', { bubbles: true })); native.dispatchEvent(new Event('change', { bubbles: true })); };

    // Sjednotí zápis na DD.MM.YYYY: 31012027 → 31.01.2027, 5/3/2027 → 5.3.2027 (po potvrzení 05.03.2027)
    function normalizeTyped(raw) {
      const parts = raw.replace(/[/\-\s,]/g, '.').replace(/[^\d.]/g, '').split('.');
      let d = parts[0] || '';
      let m = parts.length > 1 ? parts[1] : null;
      let y = parts.length > 2 ? parts.slice(2).join('') : null;
      if (m === null && d.length > 2) { m = d.slice(2); d = d.slice(0, 2); }
      if (m !== null && y === null && m.length > 2) { y = m.slice(2); m = m.slice(0, 2); }
      let out = d.slice(0, 2);
      if (m !== null) out += '.' + m.slice(0, 2);
      if (y !== null) out += '.' + y.slice(0, 4);
      return out;
    }
    text.addEventListener('input', () => {
      text.classList.remove('invalid');
      text.value = normalizeTyped(text.value);
      if (/^\d{1,2}\.\d{1,2}\.\d{4}$/.test(text.value)) commitText();
    });
    function commitText() {
      const v = text.value.trim();
      if (!v) { proto.set.call(native, ''); fire(); return; }
      const m = v.match(/^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{4})$/);
      const d = m && new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]));
      if (!d || d.getDate() !== Number(m[1]) || d.getMonth() !== Number(m[2]) - 1) {
        text.classList.add('invalid');
        if (proto.get.call(native)) { proto.set.call(native, ''); fire(); } // neplatné datum neukládat
        return;
      }
      const iso = toISO(d);
      if (iso !== proto.get.call(native)) { proto.set.call(native, iso); fire(); }
      show();
    }
    text.addEventListener('blur', commitText);
    text.addEventListener('keydown', (e) => { if (e.key === 'Enter') commitText(); });
    native.addEventListener('change', show);
    btn.addEventListener('click', () => {
      try { native.showPicker(); } catch { native.focus(); native.click(); }
    });
    show();
  });
}
enhanceDateInputs(document);

// start až po načtení všech skriptů
window.addEventListener('DOMContentLoaded', load);
