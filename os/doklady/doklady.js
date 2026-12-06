'use strict';
/* Doklady – faktury, daňové doklady a účtenky stažené z e-mailové schránky. */

const API = '/api/os';   // přímo funkce (parametry adresy se tak nikde neztratí)
const MONTHS = ['leden', 'únor', 'březen', 'duben', 'květen', 'červen', 'červenec', 'srpen', 'září', 'říjen', 'listopad', 'prosinec'];
const MONTHS_GEN = ['lednu', 'únoru', 'březnu', 'dubnu', 'květnu', 'červnu', 'červenci', 'srpnu', 'září', 'říjnu', 'listopadu', 'prosinci'];

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = (n) => String(n).padStart(2, '0');
const fmtDate = (iso) => { const d = new Date(iso); return isNaN(d) ? '' : `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}`; };
const fmtDT = (iso) => { const d = new Date(iso); return isNaN(d) ? '' : `${fmtDate(iso)} ${d.getHours()}:${pad(d.getMinutes())}`; };
const fmtSize = (n) => (n > 1048576 ? `${(n / 1048576).toFixed(1).replace('.', ',')} MB` : `${Math.max(1, Math.round(n / 1024))} kB`);
const ymOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
function shiftMonth(m, k) { let [y, mo] = m.split('-').map(Number); mo += k; while (mo > 12) { mo -= 12; y++; } while (mo < 1) { mo += 12; y--; } return `${y}-${pad(mo)}`; }
const monthName = (m) => { const [y, mo] = m.split('-').map(Number); return `${MONTHS[mo - 1]} ${y}`; };
const monthGen = (m) => { const [y, mo] = m.split('-').map(Number); return `${MONTHS_GEN[mo - 1]} ${y}`; };

function toast(msg, bad) {
  const t = $('#toast');
  t.textContent = msg; t.className = 'toast' + (bad ? ' err' : ''); t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => { t.hidden = true; }, bad ? 6000 : 3000);
}

/* ---------- stav ---------- */
const today = new Date();
const QS = new URLSearchParams(location.search);
const isYM = (s) => /^\d{4}-\d{2}$/.test(s || '');
const isD = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '');
const isoDay = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fmtD = (s) => { const [y, m, d] = s.split('-'); return `${d}.${m}.${y}`; };
const state = {
  ptype: ['m', 'q', 'y', 'c'].includes(QS.get('p')) ? QS.get('p') : 'm',
  // do 15. dne v měsíci ukazovat předchozí měsíc (ten se uzavírá), pak aktuální
  month: isYM(QS.get('m')) ? QS.get('m') : (today.getDate() <= 15 ? shiftMonth(ymOf(today), -1) : ymOf(today)),
  from: isD(QS.get('od')) ? QS.get('od') : '', to: isD(QS.get('do')) ? QS.get('do') : '',
  data: null, scanning: false, showOther: false, uploadFor: null, moveId: null, moveMode: 'move', got: {},
};
const lastDay = (m) => { const [y, mo] = m.split('-').map(Number); return `${m}-${pad(new Date(y, mo, 0).getDate())}`; };
/** Vybrané období: měsíc / čtvrtletí / rok / vlastní od–do */
function range() {
  const [y, mo] = state.month.split('-').map(Number);
  let from, to, label, zip;
  if (state.ptype === 'q') {
    const q = Math.floor((mo - 1) / 3), m1 = `${y}-${pad(q * 3 + 1)}`, m3 = `${y}-${pad(q * 3 + 3)}`;
    from = `${m1}-01`; to = lastDay(m3); label = `${q + 1}. čtvrtletí ${y}`; zip = `${y}-Q${q + 1}`;
  } else if (state.ptype === 'y') {
    from = `${y}-01-01`; to = `${y}-12-31`; label = `rok ${y}`; zip = `${y}`;
  } else if (state.ptype === 'c') {
    if (!state.from || !state.to) { state.to = isoDay(today); state.from = `${shiftMonth(ymOf(today), -2)}-01`; }
    if (state.from > state.to) [state.from, state.to] = [state.to, state.from];
    from = state.from; to = state.to; label = `${fmtD(from)} – ${fmtD(to)}`; zip = `${from}_${to}`;
  } else { from = `${state.month}-01`; to = lastDay(state.month); label = monthName(state.month); zip = state.month; }
  const months = [];
  for (let m = from.slice(0, 7); m <= to.slice(0, 7) && months.length < 36; m = shiftMonth(m, 1)) months.push(m);
  return { from, to, label, zip, months, single: state.ptype === 'm' };
}

/* ---------- server ---------- */
async function call(method, params, body) {
  const url = API + '?' + new URLSearchParams({ fn: 'doklady', ...(params || {}) });
  const r = await fetch(url, { method, cache: 'no-store', credentials: 'same-origin', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  if (r.status === 401) { location.replace('../?next=doklady/&err=1'); throw new Error('unauthorized'); }
  return r;
}
async function post(body) {
  const r = await call('POST', null, { month: body.month || range().months.slice(-1)[0], ...body });
  const j = await r.json().catch(() => ({}));
  if (r.status === 409) throw new Error(j.message || 'Právě probíhá prohledávání schránky, zkuste to za chvíli.');
  if (!r.ok || j.ok === false) throw new Error(j.message || j.error || `HTTP ${r.status}`);
  return j;
}
async function load() {
  let r;
  const rg = range();
  try { r = await call('GET', rg.single ? { m: state.month } : { from: rg.from, to: rg.to }); } catch (e) { if (e.message !== 'unauthorized') showError('Server není dostupný.'); return; }
  const j = await r.json().catch(() => null);
  if (!r.ok || !j) { showError(`API není k dispozici (HTTP ${r.status}).`); return; }
  state.data = j;
  $('#app').hidden = false;
  render();
}
function showError(msg) {
  $('#app').hidden = false;
  $('#banner').hidden = false;
  $('#banner').innerHTML = esc(msg);
}

/* ---------- firmy ---------- */
const GROUPS = [
  { key: 'Lyvus Marketing s.r.o.', label: 'Lyvus Marketing s.r.o.', zip: 'Lyvus_Marketing' },
  { key: 'Lyvus Properties s.r.o.', label: 'Lyvus Properties s.r.o.', zip: 'Lyvus_Properties' },
  { key: '', label: 'Nezařazené (firma nerozpoznána)', zip: 'Doklady_nezarazene' },
];
const groupOf = (x) => (GROUPS.find((g) => g.key && g.key === x.party) || GROUPS[2]);

/* ---------- vykreslení ---------- */
const OPEN = ['link', 'check'];
function render() {
  const d = state.data;
  const rg = range();
  history.replaceState(null, '', '?' + new URLSearchParams(state.ptype === 'c' ? { p: 'c', od: rg.from, do: rg.to } : state.ptype === 'm' ? { m: state.month } : { p: state.ptype, m: state.month }));
  $('#ptype').value = state.ptype;
  $('#monthLbl').textContent = rg.label;
  $('.dk-month').hidden = state.ptype === 'c';
  $('#customRange').hidden = state.ptype !== 'c';
  $('#dFrom').value = rg.from; $('#dTo').value = rg.to;
  $('#nextM').disabled = rg.to >= isoDay(today);
  const b = $('#modeBadge');
  b.textContent = d.mailbox.configured ? d.mailbox.user : 'Schránka nenastavena';
  b.className = 'mode' + (d.mailbox.configured ? '' : ' local');
  const nExc = (d.settings.ignoreSenders || []).length;
  $('#excBtn').textContent = `🚫 Výjimky${nExc ? ` (${nExc})` : ''}`;
  const nW = (d.settings.watch || []).length;
  $('#watchBtn').textContent = `⭐ Sledovaní${nW ? ` (${nW})` : ''}`;

  // banner: nastavení schránky
  const ban = $('#banner');
  if (!d.mailbox.configured) {
    ban.hidden = false;
    ban.innerHTML = `<strong>Schránka zatím není připojená.</strong> Na vercel.com → projekt <b>OS</b> → <b>Settings</b> → <b>Environment Variables</b> přidejte:
      <code>DOKLADY_IMAP_USER</code> (e-mail schránky), <code>DOKLADY_IMAP_PASSWORD</code> (heslo; u Gmailu „heslo aplikace“) a u jiných než Gmail/Seznam/Outlook i <code>DOKLADY_IMAP_HOST</code>. Pak <b>Deployments → … → Redeploy</b>.`;
  } else if (!d.cron) {
    ban.hidden = false;
    ban.innerHTML = '<strong>Automatické stahování není zapnuté.</strong> Na Vercelu přidejte proměnnou <code>CRON_SECRET</code> (libovolný dlouhý náhodný text) a dejte Redeploy. Do té doby prohledávejte tlačítkem „Prohledat schránku“.';
  } else ban.hidden = true;

  const items = d.items || [];
  const ok = items.filter((x) => x.status === 'ok');
  const open = items.filter((x) => OPEN.includes(x.status));
  const other = items.filter((x) => x.status === 'ignored' || x.status === 'mention' || x.status === 'other');
  const nDocs = ok.reduce((s, x) => s + x.docs.length, 0);

  // stav měsíce
  const st = $('#stateCard');
  const cronErr = d.status && d.status.ok === false && d.status.error ? `<div class="dk-err">⚠ Poslední automatické stahování ${esc(fmtDT(d.status.lastRun))} selhalo: ${esc(d.status.error)}</div>` : '';
  let cls, txt;
  const notScanned = d.monthsState ? d.monthsState.filter((x) => !x.scannedAt || !x.done).map((x) => monthName(x.month)) : [];
  if (!d.scannedAt && rg.single) { cls = 'warn'; txt = `Měsíc ${esc(rg.label)} ještě nebyl prohledán.`; }
  else if (!d.done) { cls = 'warn'; txt = notScanned.length ? `Neprohledáno: ${esc(notScanned.slice(0, 4).join(', '))}${notScanned.length > 4 ? ` a další (${notScanned.length - 4})` : ''} – klikněte na „Prohledat schránku“.` : 'Prohledávání není dokončené – klikněte na „Prohledat schránku“.'; }
  else if (d.complete) { cls = 'ok'; txt = nDocs ? `✓ Kompletní – ${nDocs} ${nDocs === 1 ? 'doklad' : nDocs >= 2 && nDocs <= 4 ? 'doklady' : 'dokladů'} připraveno ke stažení.` : `✓ Kompletní${d.downloaded ? ` – vše staženo (${d.downloaded})` : ''}.`; }
  else {
    cls = 'warn';
    const parts = [];
    if (open.length) parts.push(`${open.length} k vyřízení`);
    if (d.missing.length) parts.push(`${d.missing.length} ${d.missing.length === 1 ? 'chybějící dodavatel' : 'chybějící dodavatelé'}`);
    txt = `Neúplné – ${parts.join(', ')}.`;
  }
  const isCur = rg.to >= isoDay(today) || rg.months.includes(ymOf(today));
  st.hidden = state.scanning;
  st.innerHTML = `<div class="dk-pill ${cls}">${txt}</div>
    <span class="muted small">${d.scannedAt ? `Prohledáno ${d.scanned} e-mailů · naposledy ${esc(fmtDT(d.scannedAt))}` : ''}${isCur ? ' · období ještě běží' : ''}${!rg.single && d.monthsState ? ` · ${d.monthsState.filter((x) => x.complete).length}/${d.monthsState.length} měsíců kompletních` : ''}</span>${cronErr}`;

  $('#stats').innerHTML = [
    ['Připraveno ke stažení', nDocs, d.downloaded ? `už staženo ${d.downloaded}` : `z ${ok.length} e-mailů`],
    ['K vyřízení', open.length, open.length ? 'vyžaduje vaši akci' : 'nic'],
    ['Chybí od dodavatelů', d.missing.length, 'pravidelní dodavatelé'],
    ['Prohledáno e-mailů', d.scanned, d.folders && d.folders.length ? `${d.folders.length} ${d.folders.length === 1 ? 'složka' : 'složky'}` : ''],
  ].map(([l, v, s], i) => `<div class="stat ${(i === 1 || i === 2) && v ? 'warn' : ''}"><span class="n">${v}</span><span class="l">${l}</span><small class="muted dk-s">${esc(s)}</small></div>`).join('');

  let html = '';
  const S = d.stats;
  if (S && d.scannedAt) {
    const auto = !S.both && !state.diagToggled;
    const open = state.showDiag || auto;
    html += `<div class="dk-diag"><button class="linkbtn" data-act="toggleDiag">${open ? '▾' : '▸'} 🔍 Kontrola příloh: ${S.docs} ${S.docs === 1 ? 'soubor' : S.docs <= 4 ? 'soubory' : 'souborů'} z ${S.withDocs} e-mailů · ${S.both} ${S.both === 1 ? 'doklad' : S.both >= 2 && S.both <= 4 ? 'doklady' : 'dokladů'}</button>`;
    if (open) {
      const ext = Object.entries(S.ext || {}).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([e, n]) => `${esc(e)} ${n}×`).join(', ');
      html += `<p class="small">Prohledáno e-mailů: <b>${S.mails || 0}</b> · s přílohou: <b>${S.withAtts || 0}</b> · s PDF/DOC/DOCX: <b>${S.withDocs || 0}</b>${ext ? `<br><span class="muted">Typy příloh: ${ext}</span>` : ''}</p>`;
      html += `<ul class="dk-diag-list">
        <li>✅ slovo dokladu + Lyvus na 1. straně: <b>${S.both}</b></li>
        <li>➖ slovo dokladu, ale <b>bez Lyvus</b>: <b>${S.kwOnly}</b></li>
        <li>➖ Lyvus, ale <b>bez slova dokladu</b>: <b>${S.partyOnly}</b></li>
        <li>➖ bez slova dokladu i Lyvus: <b>${S.neither}</b></li>
        <li>⚠ nejde přečíst (sken, zašifrované, nečitelné písmo): <b>${S.unreadable}</b></li></ul>`;
      if (S.samples && S.samples.length) {
        html += `<p class="muted small">Přílohy, které těsně neprošly (pokud je mezi nimi faktura, pošlete mi ji – doladím čtení):</p><div class="dk-diag-rows">${S.samples.map((x) => `<div class="dk-diag-row"><div><b>${esc(x.from)}</b> <span class="muted small">· ${fmtDate(x.date)}</span></div><div class="muted small">${esc(x.subject)}</div><div class="small">📎 ${esc(x.file)}</div><div class="small dk-why">→ ${esc(x.why)}</div></div>`).join('')}</div>`;
      }
    }
    html += '</div>';
  }
  if (open.length || d.missing.length) {
    html += `<div class="dk-clear"><button class="btn sm" data-act="clearall">🗑 Vymazat vše k vyřízení (${open.length + d.missing.length})</button></div>`;
  }
  if (open.length) {
    html += `<h3 class="dk-h">K vyřízení <span class="muted">(${open.length})</span></h3><div class="dk-cards">${open.map(cardOpen).join('')}</div>`;
  }
  if (d.missing.length) {
    html += `<h3 class="dk-h">Chybí od pravidelných dodavatelů <span class="muted">(${d.missing.length})</span></h3>
      <p class="muted small dk-note">Tito odesílatelé poslali doklad aspoň ve 2 ze 3 předchozích měsíců, ale v uvedeném měsíci zatím ne.</p>
      <div class="dk-cards">${d.missing.map((x) => `<div class="dk-card warn"><div class="dk-main"><b>${esc(x.name)}</b><span class="muted small">${esc(x.key)} · chybí v ${esc(monthGen(x.month))}</span></div>
        <div class="dk-btns"><button class="btn" data-act="upmiss" data-key="${esc(x.key)}" data-name="${esc(x.name)}" data-m="${x.month}">⇪ Nahrát</button><button class="btn" data-act="dismiss" data-key="${esc(x.key)}" data-m="${x.month}">Tento měsíc nefakturoval</button></div></div>`).join('')}</div>`;
  }
  html += `<h3 class="dk-h">Připraveno ke stažení <span class="muted">(${nDocs})</span></h3><p class="muted small dk-note">Po stažení (jednotlivě nebo v ZIPu) se doklad ze serveru automaticky odstraní.</p>`;
  html += ok.length ? GROUPS.map((g) => {
    const list = ok.filter((x) => groupOf(x) === g);
    if (!list.length) return '';
    const n = list.reduce((a, x) => a + x.docs.length, 0);
    return `<div class="dk-group"><h4 class="dk-gh"><span>${esc(g.label)} <span class="muted">(${n})</span></span><button class="btn sm" data-act="zipgroup" data-g="${esc(g.zip)}">⬇ ZIP</button></h4>
      <div class="table-wrap"><table class="htable dk-table"><thead><tr><th>Datum</th><th>Od / předmět</th><th class="hide-m">Soubory</th><th></th></tr></thead><tbody>${list.map(rowOk).join('')}</tbody></table></div></div>`;
  }).join('')
    : `<p class="muted dk-empty">${!d.scannedAt ? 'Klikněte na „Prohledat schránku“.' : d.downloaded ? `Vše staženo (${d.downloaded}).` : 'Zatím žádné doklady.'}</p>`;
  if (other.length) {
    html += `<h3 class="dk-h"><button class="linkbtn" data-act="toggleOther">${state.showOther ? '▾' : '▸'} Ostatní a vyřazené (${other.length})</button></h3>`;
    if (state.showOther) html += `<div class="dk-cards">${other.map(cardOther).join('')}</div>`;
  }
  $('#view').innerHTML = html;
}

function who(x) { return `${x.watched ? '<span title="Sledovaný odesílatel">⭐</span> ' : ''}<b>${esc(x.fromName || x.from || 'neznámý odesílatel')}</b>${x.from && x.fromName && x.fromName !== x.from ? ` <span class="muted small">${esc(x.from)}</span>` : ''}`; }
function cardOpen(x) {
  const icon = x.status === 'link' ? '🔗' : '❓';
  const links = (x.links || []).slice(0, 3).map((l, i) => `<a class="btn" href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">↗ ${esc(l.text || `Otevřít odkaz ${i + 1}`).slice(0, 40)}</a>`).join('');
  const docs = x.docs.map((f, i) => `<button class="btn" data-act="file" data-id="${x.id}" data-d="${i}">⬇ ${esc(f.name)}</button>`).join('');
  return `<div class="dk-card"><div class="dk-main">
      <div>${icon} ${who(x)} <span class="muted small">· ${fmtDate(x.date)}</span></div>
      <div class="dk-subj">${esc(x.subject || '(bez předmětu)')}</div>
      <div class="dk-reason">${esc(x.reason)}</div></div>
    <div class="dk-btns">${links}${docs}
      ${x.docs.length ? `<button class="btn primary" data-act="set" data-st="ok" data-id="${x.id}">✓ Je to doklad</button>` : ''}
      <button class="btn" data-act="up" data-id="${x.id}">⇪ Nahrát fakturu</button>
      <button class="btn" data-act="set" data-st="ignored" data-id="${x.id}">Není doklad</button>
      ${x.watched ? '' : `<button class="btn ghost" data-act="watchsender" data-key="${esc(x.from || x.key)}" title="Hledat u tohoto odesílatele s větší pozorností">⭐ Sledovat</button>`}
      <button class="btn ghost" data-act="ignsender" data-key="${esc(x.from || x.key)}" title="Přidat odesílatele do výjimek – u něj se už nebude hledat">🚫 Výjimka</button>
    </div></div>`;
}
function rowOk(x) {
  const files = x.docs.map((f, i) => `<button class="filebtn" data-act="file" data-id="${x.id}" data-d="${i}" title="Stáhnout">⬇ ${esc(f.name)} <span class="muted">${f.size ? fmtSize(f.size) : ''}</span></button>`).join('');
  const tag = x.docs.some((f) => f.src === 'link' || (f.src === 'store' && !f.manual)) ? '<span class="tag">z odkazu</span>' : x.manual || x.docs.some((f) => f.manual) ? '<span class="tag">nahráno</span>' : '';
  return `<tr><td class="nowrap">${fmtDate(x.date)}</td><td>${who(x)}<small class="sub">${esc(x.subject || '')}</small>${x.movedFrom ? `<small class="sub">přesunuto z ${esc(x.movedFrom)}</small>` : ''}<div class="show-m">${files}${tag}</div></td>
    <td class="hide-m">${files}${tag}</td><td class="acts"><button class="btn sm" data-act="move" data-id="${x.id}" title="Přesunout do jiného měsíce">⇄</button><button class="btn sm" data-act="set" data-st="ignored" data-id="${x.id}" title="Není doklad">✕</button></td></tr>`;
}
function cardOther(x) {
  return `<div class="dk-card dim"><div class="dk-main"><div>${who(x)} <span class="muted small">· ${fmtDate(x.date)}</span></div><div class="dk-subj">${esc(x.subject || '')}</div><div class="dk-reason">${esc(x.reason)}</div></div>
    <div class="dk-btns">${x.docs.map((f, i) => `<button class="btn" data-act="file" data-id="${x.id}" data-d="${i}">⬇ ${esc(f.name)}</button>`).join('')}
      ${x.docs.length ? `<button class="btn" data-act="set" data-st="ok" data-id="${x.id}">✓ Je to doklad</button>` : ''}
      <button class="btn" data-act="set" data-st="check" data-id="${x.id}">↺ Vrátit ke kontrole</button></div></div>`;
}

/* ---------- prohledání ---------- */
function progress(p) {
  const el = $('#scanProg');
  if (!p) { el.hidden = true; return; }
  el.hidden = false;
  const pct = p.total ? Math.min(100, Math.round((p.seen / p.total) * 100)) : 0;
  el.innerHTML = `<div class="dk-prog-top"><b>${esc(p.title)}</b><button class="btn sm" type="button" id="stopScan">⏸ Zastavit</button></div>
    <div class="dk-bar-out"><div class="dk-bar-in" style="width:${pct}%"></div></div>
    <div class="muted small">${p.total ? `Prohledáno ${p.seen.toLocaleString('cs-CZ')} z ${p.total.toLocaleString('cs-CZ')} e-mailů (${pct} %)` : 'Připojuji se ke schránce…'} · nalezeno <b>${p.found}</b> ${p.found === 1 ? 'doklad' : p.found >= 2 && p.found <= 4 ? 'doklady' : 'dokladů'}${p.open ? ` · ${p.open} k vyřízení` : ''}</div>`;
  $('#stopScan').onclick = () => { state.stop = true; $('#stopScan').disabled = true; $('#stopScan').textContent = 'Zastavuji…'; };
}
async function refresh() {
  // průběžně překreslit seznam (bez blikání tlačítek)
  try {
    const rg = range();
    const r = await call('GET', rg.single ? { m: state.month } : { from: rg.from, to: rg.to });
    if (r.ok) { state.data = await r.json(); render(); }
  } catch { /* ignore */ }
}
async function scan() {
  if (state.scanning) return;
  if (!state.data.mailbox.configured) { toast('Nejdřív připojte schránku (viz žlutý pruh nahoře).', true); return; }
  state.scanning = true;
  const btn = $('#scanBtn');
  btn.disabled = true;
  btn.textContent = '⟳ Prohledávám…';
  state.stop = false;
  let total = 0, stop = false, busy = false;
  const months = range().months.filter((m) => m <= ymOf(today));
  try {
    for (let k = 0; k < months.length && !stop; k++) {
      const m = months[k];
      const title = months.length > 1 ? `Prohledávám ${monthName(m)} (${k + 1}/${months.length})` : `Prohledávám ${monthName(m)}`;
      // už jednou dokončený měsíc → prohledat znovu celý (duplikáty se přepíšou, stažené zůstanou stažené)
      const ms = state.data.monthsState ? state.data.monthsState.find((x) => x.month === m) : (state.data.month === m ? { done: state.data.done, scannedAt: state.data.scannedAt } : null);
      // každé prohledání = úplně od nuly: všechny e-maily, všechny doklady znovu (i už stažené)
      if (ms && ms.scannedAt) await post({ action: 'rescan', month: m, full: true });
      progress({ title, seen: 0, total: 0, found: 0 });
      for (let i = 0; i < 500; i++) {
        if (state.stop) { stop = true; break; }
        const r = await call('POST', null, { action: 'scan', month: m, budget: 15000 });
        const j = await r.json().catch(() => ({}));
        if (r.status === 409) { toast(j.message || 'Prohledávání už běží (možná automatické), zkuste to za chvíli.', true); stop = true; busy = true; break; }
        if (!r.ok) throw new Error(j.message || (j.error === 'not_configured' ? 'Schránka není nastavená.' : j.error) || `HTTP ${r.status}`);
        total += j.scannedNow || 0;
        await refresh();
        const open = (state.data.items || []).filter((x) => OPEN.includes(x.status)).length;
        progress({ title, seen: j.progress ? j.progress.seen : 0, total: j.progress ? j.progress.total : 0, found: j.found || 0, open });
        if (j.done) break;
      }
    }
    if (state.stop) toast('Prohledávání zastaveno – pokračovat můžete znovu tlačítkem „Prohledat schránku“.');
    else if (!busy) toast(`Hotovo – prohledáno ${months.length > 1 ? `${months.length} měsíců` : 'celý měsíc'}.`);
  } catch (e) { toast('Prohledání selhalo: ' + e.message, true); }
  state.scanning = false;
  progress(null);
  btn.disabled = false;
  btn.textContent = '⟳ Prohledat schránku';
  await load();
}

/* ---------- soubory ---------- */
async function fetchFile(id, d) {
  const x = state.data.items.find((i) => i.id === id);
  const r = await call('GET', { action: 'file', m: (x && x.month) || state.month, id, d });
  if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.message || `HTTP ${r.status}`); }
  return new Uint8Array(await r.arrayBuffer());
}
function saveBlob(bytes, name, type) {
  const url = URL.createObjectURL(new Blob([bytes], { type: type || 'application/octet-stream' }));
  const a = document.createElement('a');
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
const slug = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\w.-]+/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '').slice(0, 40);
/** Původní název souboru z e-mailu; při shodě názvů v ZIPu se doplní „(2)“, „(3)“… */
function zipName(x, f, used) {
  const orig = String(f.name || 'doklad.pdf').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').trim() || 'doklad.pdf';
  const m = orig.match(/^(.*?)(\.[^.]{1,6})?$/);
  const base = m[1] || 'doklad', ext = m[2] || '';
  let n = orig, k = 2;
  while (used.has(n.toLowerCase())) n = `${base} (${k++})${ext}`;
  used.add(n.toLowerCase());
  return n;
}
/** ZIP pro každou firmu zvlášť (každý se rozbalí do vlastní složky). onlyZip = jen jedna skupina. */
async function downloadZip(onlyZip) {
  const okAll = (state.data.items || []).filter((x) => x.status === 'ok');
  const rg = range(), multi = rg.months.length > 1;
  const groups = GROUPS.filter((g) => !onlyZip || g.zip === onlyZip).map((g) => ({ g, items: okAll.filter((x) => groupOf(x) === g) })).filter((x) => x.items.length);
  if (!groups.length) { toast('V tomto období zatím nejsou žádné doklady.', true); return; }
  const btn = $('#zipBtn'); btn.disabled = true;
  const doneIds = [], allFailed = [];
  let made = 0, total = 0;
  try {
    for (const { g, items } of groups) {
      const folder = `${g.zip}_${rg.zip}`;
      const list = [];
      items.forEach((x) => x.docs.forEach((f, i) => list.push({ x, f, i })));
      const used = new Set(), files = [], failed = [], okDocs = {};
      let done = 0;
      const all = list.length;
      const worker = async () => {
        while (list.length) {
          const { x, f, i } = list.shift();
          try { files.push({ name: `${folder}/${multi ? `${x.month}/` : ''}${zipName(x, f, used)}`, data: await fetchFile(x.id, i), date: new Date(x.date) }); okDocs[x.id] = (okDocs[x.id] || 0) + 1; }
          catch (e) { failed.push(`${f.name} (${x.fromName || x.from}): ${e.message}`); }
          done++; btn.textContent = `⬇ ${g.zip.replace(/_/g, ' ')} ${done}/${all}…`;
        }
      };
      await Promise.all([worker(), worker(), worker()]);
      files.sort((a, b) => a.name.localeCompare(b.name));
      if (failed.length) files.push({ name: `${folder}/_NESTAZENO.txt`, data: new TextEncoder().encode('Tyto soubory se nepodařilo stáhnout:\r\n' + failed.join('\r\n')), date: new Date() });
      if (files.length) { saveBlob(makeZip(files), `${folder}.zip`, 'application/zip'); made++; total += files.length - (failed.length ? 1 : 0); }
      items.filter((x) => okDocs[x.id] === x.docs.length).forEach((x) => doneIds.push(x.id));
      allFailed.push(...failed);
      await new Promise((r) => setTimeout(r, 900));   // prohlížeč stahuje soubory postupně
    }
    await markDownloaded(doneIds);
    if (allFailed.length) toast(`Staženo ${made} ZIP (${total} souborů). ${allFailed.length} souborů selhalo – zůstávají v seznamu (viz _NESTAZENO.txt).`, true);
    else toast(`Staženo ${made} ${made === 1 ? 'ZIP' : 'ZIPy'} (${total} souborů) – ze serveru odebráno.`);
    await load();
  } finally { btn.disabled = false; btn.textContent = '⬇ Stáhnout vše (ZIP)'; }
}

/** Po stažení: položky, jejichž všechny soubory jsou stažené, smazat ze serveru */
async function markDownloaded(ids) {
  const items = state.data.items.filter((x) => ids.includes(x.id));
  const byMonth = {};
  items.forEach((x) => { (byMonth[x.month] = byMonth[x.month] || []).push(x.id); });
  for (const [m, list] of Object.entries(byMonth)) {
    try { await post({ action: 'downloaded', month: m, ids: list }); } catch (e) { toast('Nepodařilo se odebrat stažené ze seznamu: ' + e.message, true); }
  }
}

/* ZIP bez komprese (PDF jsou už komprimovaná) */
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(b) { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
function makeZip(files) {
  const enc = new TextEncoder(), parts = [], central = [];
  let off = 0;
  for (const f of files) {
    const name = enc.encode(f.name), crc = crc32(f.data), d = f.date || new Date();
    const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
    const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 0, true);
    h.setUint16(10, time, true); h.setUint16(12, date, true); h.setUint32(14, crc, true);
    h.setUint32(18, f.data.length, true); h.setUint32(22, f.data.length, true); h.setUint16(26, name.length, true); h.setUint16(28, 0, true);
    parts.push(new Uint8Array(h.buffer), name, f.data);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint16(10, 0, true);
    c.setUint16(12, time, true); c.setUint16(14, date, true); c.setUint32(16, crc, true); c.setUint32(20, f.data.length, true); c.setUint32(24, f.data.length, true);
    c.setUint16(28, name.length, true); c.setUint32(42, off, true);
    central.push(new Uint8Array(c.buffer), name);
    off += 30 + name.length + f.data.length;
  }
  const csize = central.reduce((s, p) => s + p.length, 0);
  const e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, csize, true); e.setUint32(16, off, true);
  return new Blob([...parts, ...central, new Uint8Array(e.buffer)]);
}

/* ---------- nahrání ---------- */
function pickUpload(target) {
  // obecné nahrání v období přes více měsíců: nejdřív vybrat měsíc
  if (!target.month && !target.id && range().months.length > 1) {
    state.moveMode = 'upload'; state.uploadFor = target;
    $('#moveTitle').textContent = 'Nahrát doklad do měsíce'; $('#moveHint').textContent = 'Vyberte měsíc, ke kterému doklad patří.'; $('#moveOk').textContent = 'Vybrat soubor';
    $('#moveForm').to.value = range().months.slice(-1)[0]; $('#moveDlg').showModal();
    return;
  }
  state.uploadFor = target; $('#upFile').value = ''; $('#upFile').click();
}
$('#upFile').addEventListener('change', async (e) => {
  const files = Array.from(e.target.files || []);
  const target = state.uploadFor || {};
  for (const f of files) {
    if (f.size > 3 * 1024 * 1024) { toast(`${f.name}: soubor je větší než 3 MB.`, true); continue; }
    try {
      const data = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] || ''); r.onerror = rej; r.readAsDataURL(f); });
      const tm = target.month || (target.id && (state.data.items.find((i) => i.id === target.id) || {}).month) || '';
      await post({ action: 'upload', month: tm || undefined, id: target.id || '', key: target.key || '', fromName: target.name || '', name: f.name, type: f.type, data });
      toast(`Nahráno: ${f.name}`);
    } catch (err) { toast(`${f.name}: ${err.message}`, true); }
  }
  state.uploadFor = null;
  load();
});

/* ---------- akce ---------- */
document.addEventListener('click', async (e) => {
  const t = e.target.closest('[data-act]');
  if (!t) return;
  const act = t.dataset.act, id = t.dataset.id;
  const itemMonth = (id && (state.data.items.find((i) => i.id === id) || {}).month) || t.dataset.m || undefined;
  try {
    if (act === 'file') {
      const x = state.data.items.find((i) => i.id === id), f = x && x.docs[Number(t.dataset.d)];
      t.disabled = true;
      try {
        saveBlob(await fetchFile(id, t.dataset.d), zipName(x, f, new Set()), f.type);
        const got = state.got[id] = state.got[id] || new Set();
        got.add(Number(t.dataset.d));
        if (x.status === 'ok' && got.size >= x.docs.length) { await markDownloaded([id]); toast('Staženo – ze serveru odebráno.'); await load(); }
      } finally { t.disabled = false; }
    }
    if (act === 'set') {
      const j = await post({ action: 'set', month: itemMonth, id, status: t.dataset.st });
      if (j.learned) toast(j.learned.list === 'trusted' ? `Zapamatováno: přílohy od ${j.learned.key} jsou doklady.` : `Zapamatováno: přílohy od ${j.learned.key} nejsou doklady (pokud v nich nebude slovo faktura).`);
      await load();
    }
    if (act === 'clearall') {
      const d = state.data;
      const n = d.items.filter((x) => OPEN.includes(x.status)).length + d.missing.length;
      if (!confirm(`Vymazat všech ${n} položek ze seznamu k vyřízení? E-maily ve schránce zůstanou, položky najdete dole v „Ostatní a vyřazené“ a můžete je vrátit.`)) return;
      const months = Array.from(new Set([...d.items.filter((x) => OPEN.includes(x.status)).map((x) => x.month), ...d.missing.map((x) => x.month)]));
      for (const m of months) await post({ action: 'clearOpen', month: m, missing: d.missing.filter((x) => x.month === m).map((x) => x.key) });
      toast('Seznam k vyřízení je prázdný.'); await load();
    }
    if (act === 'ignsender') {
      if (!confirm(`Přidat „${t.dataset.key}“ do výjimek? U tohoto odesílatele se už nebude hledat. (Změnit jde v 🚫 Výjimky.)`)) return;
      for (const m of range().months) await post({ action: 'ignoreSender', month: m, key: t.dataset.key });
      await load();
    }
    if (act === 'watchsender') {
      if (!confirm(`Sledovat „${t.dataset.key}“? U tohoto odesílatele se nic nebude ignorovat a když za měsíc nepošle doklad, ukáže se „Chybí“.`)) return;
      await post({ action: 'watchSender', key: t.dataset.key });
      toast('Přidáno mezi sledované.'); await load();
    }
    if (act === 'dismiss') { await post({ action: 'dismissMissing', month: itemMonth, key: t.dataset.key }); await load(); }
    if (act === 'up') pickUpload({ id });
    if (act === 'upmiss') pickUpload({ key: t.dataset.key, name: t.dataset.name, month: t.dataset.m });
    if (act === 'move') {
      state.moveId = id; state.moveMode = 'move';
      $('#moveTitle').textContent = 'Přesunout do měsíce'; $('#moveHint').textContent = 'Když faktura za listopad přišla až v prosinci, přesuňte ji k listopadu.'; $('#moveOk').textContent = 'Přesunout';
      $('#moveForm').to.value = shiftMonth(itemMonth || state.month, -1); $('#moveDlg').showModal();
    }
    if (act === 'zipgroup') { await downloadZip(t.dataset.g); }
    if (act === 'toggleOther') { state.showOther = !state.showOther; render(); }
    if (act === 'toggleDiag') { const S = state.data.stats; const cur = state.showDiag || (S && !S.both && !state.diagToggled); state.showDiag = !cur; state.diagToggled = true; render(); }
  } catch (err) { toast(err.message, true); }
});
const STEP = { m: 1, q: 3, y: 12 };
$('#prevM').addEventListener('click', () => { state.month = shiftMonth(state.month, -STEP[state.ptype]); load(); });
$('#nextM').addEventListener('click', () => { if (range().to < isoDay(today)) { state.month = shiftMonth(state.month, STEP[state.ptype]); load(); } });
$('#ptype').addEventListener('change', (e) => {
  state.ptype = e.target.value;
  if (state.ptype === 'c') { const rg0 = { m: state.month }; state.from = `${rg0.m}-01`; state.to = lastDay(rg0.m) > isoDay(today) ? isoDay(today) : lastDay(rg0.m); }
  load();
});
['#dFrom', '#dTo'].forEach((sel) => $(sel).addEventListener('change', () => {
  if (isD($('#dFrom').value) && isD($('#dTo').value)) { state.from = $('#dFrom').value; state.to = $('#dTo').value; load(); }
}));
$('#scanBtn').addEventListener('click', scan);
$('#zipBtn').addEventListener('click', () => downloadZip());
$('#upBtn').addEventListener('click', () => pickUpload({}));

$('#moveForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const to = e.target.to.value;
  if (state.moveMode === 'upload') {
    $('#moveDlg').close();
    state.uploadFor = { ...(state.uploadFor || {}), month: to };
    $('#upFile').value = ''; $('#upFile').click();
    return;
  }
  const x = state.data.items.find((i) => i.id === state.moveId);
  try { await post({ action: 'move', month: x && x.month, id: state.moveId, to }); $('#moveDlg').close(); toast('Přesunuto'); load(); } catch (err) { toast(err.message, true); }
});

// nastavení
$('#watchBtn').addEventListener('click', () => { $('#setBtn').click(); setTimeout(() => { const t = $('#setForm').watch; t.focus(); t.scrollIntoView({ block: 'center' }); }, 50); });
async function rescanKeep() {
  // po změně sledovaných projít období znovu (stažené zůstanou stažené)
  for (const m of range().months.filter((x) => x <= ymOf(today))) await post({ action: 'rescan', month: m, keepDownloaded: true });
  await load(); scan();
}
$('#excBtn').addEventListener('click', () => { $('#setBtn').click(); setTimeout(() => { const t = $('#setForm').ignore; t.focus(); t.scrollIntoView({ block: 'center' }); }, 50); });
$('#setBtn').addEventListener('click', () => {
  const d = state.data, f = $('#setForm');
  f.extra.value = (d.settings.extraKeywords || []).join('\n');
  f.ignore.value = (d.settings.ignoreSenders || []).join('\n');
  f.trusted.value = (d.settings.trusted || []).join('\n');
  f.watch.value = (d.settings.watch || []).join('\n');
  f.notdoc.value = (d.settings.notDoc || []).join('\n');
  $('#kwBuiltIn').textContent = d.keywords;
  $('#boxInfo').innerHTML = d.mailbox.configured
    ? `<p>📬 Schránka <b>${esc(d.mailbox.user)}</b> (${esc(d.mailbox.host)})${d.folders.length ? `<br><span class="muted small">Prohledávané složky: ${esc(d.folders.join(', '))}</span>` : ''}</p>
       <p class="muted small">Automaticky: ${d.cron ? `každý den ráno; předchozí měsíc od 2. do 25. dne (dohledá i opožděné faktury).${d.status && d.status.lastRun ? ` Naposledy ${esc(fmtDT(d.status.lastRun))} – ${d.status.ok === false ? 'chyba' : 'v pořádku'}.` : ''}` : 'vypnuto (chybí CRON_SECRET).'} Schránku aplikace jen čte – nic nemaže ani nepřesouvá.</p>`
    : '<p>📭 Schránka není připojená – viz žlutý pruh na hlavní stránce aplikace.</p>';
  $('#setDlg').showModal();
});
$('#setForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target, lines = (s) => s.split('\n').map((x) => x.trim()).filter(Boolean);
  try {
    const before = new Set((state.data.settings.ignoreSenders || []).map((x) => x.toLowerCase()));
    const ign = lines(f.ignore.value);
    const watchBefore = (state.data.settings.watch || []).join('\n');
    const watch = lines(f.watch.value);
    await post({ action: 'settings', extraKeywords: lines(f.extra.value), ignoreSenders: ign, trusted: lines(f.trusted.value), notDoc: lines(f.notdoc.value), watch });
    if (watch.map((x) => x.toLowerCase()).join('\n') !== watchBefore && watch.length && confirm('Projít vybrané období znovu podle nových sledovaných odesílatelů? (Stažené doklady zůstanou stažené.)')) { $('#setDlg').close(); toast('Uloženo'); await rescanKeep(); return; }
    // nové výjimky hned uplatnit na už nalezené e-maily ve vybraném období
    for (const k of ign.map((x) => x.toLowerCase()).filter((x) => !before.has(x))) for (const m of range().months) await post({ action: 'ignoreSender', month: m, key: k });
    $('#setDlg').close(); toast('Uloženo'); load();
  } catch (err) { toast(err.message, true); }
});
$('#rescanBtn').addEventListener('click', async () => {
  const rg = range();
  if (!confirm(`Projít ${rg.label} znovu od začátku? Vaše rozhodnutí u už nalezených e-mailů zůstanou.`)) return;
  try { for (const m of rg.months.filter((x) => x <= ymOf(today))) await post({ action: 'rescan', month: m }); $('#setDlg').close(); await load(); scan(); } catch (err) { toast(err.message, true); }
});
document.querySelectorAll('dialog').forEach((dl) => dl.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) dl.close(); }));

load();
