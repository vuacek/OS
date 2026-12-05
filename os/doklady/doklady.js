'use strict';
/* Doklady – faktury a daňové doklady z Gmailu podle klíčových slov, po měsících. */

const API = '../api/doklady';
const MONTHS = ['leden', 'únor', 'březen', 'duben', 'květen', 'červen', 'červenec', 'srpen', 'září', 'říjen', 'listopad', 'prosinec'];

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = (n) => String(n).padStart(2, '0');
const fmtDate = (iso) => { if (!iso) return ''; const d = new Date(iso); return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}`; };
const fmtDateTime = (iso) => { if (!iso) return ''; const d = new Date(iso); return `${fmtDate(iso)} ${d.getHours()}:${pad(d.getMinutes())}`; };
const fmtSize = (b) => (!b ? '' : b < 1024 * 1024 ? `${Math.max(1, Math.round(b / 1024))} kB` : `${(b / 1048576).toLocaleString('cs-CZ', { maximumFractionDigits: 1 })} MB`);
const monthLabel = (m) => { const [y, mm] = m.split('-').map(Number); return `${MONTHS[mm - 1]} ${y}`; };
const shiftMonth = (m, d) => { let [y, mm] = m.split('-').map(Number); mm += d; while (mm > 12) { mm -= 12; y++; } while (mm < 1) { mm += 12; y--; } return `${y}-${pad(mm)}`; };
const nowMonth = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; };

const state = { month: nowMonth(), account: null, settings: null, months: {}, data: null, showHidden: false, busy: false };

/* ---------- server ---------- */
async function api(method, { query = '', body } = {}) {
  const r = await fetch(API + query, { method, cache: 'no-store', credentials: 'same-origin', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  if (r.status === 401) { location.replace('../?next=doklady/'); throw new Error('Nepřihlášeno'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.message || j.error || `HTTP ${r.status}`), { status: r.status, info: j });
  return j;
}
async function load(month) {
  state.month = month || state.month;
  try {
    const j = await api('GET', { query: `?month=${state.month}` });
    state.account = j.account; state.settings = j.settings; state.months = j.months || {}; state.data = j.data; state.cron = j.cron;
    $('#app').hidden = false;
    render();
    // první otevření měsíce, který ještě nikdo neprohledal → prohledat hned
    if (!state.data && state.account.configured && state.month <= nowMonth()) scan(true);
  } catch (e) {
    $('#app').hidden = false;
    banner(`Nepodařilo se načíst data: ${esc(e.message)}`);
  }
}
async function scan(silent) {
  if (state.busy) return;
  state.busy = true;
  const b = $('#scanBtn'); b.disabled = true; b.textContent = '⏳ Hledám v Gmailu…';
  if (!state.data) $('#view').innerHTML = '<div class="empty">Procházím Gmail za ' + esc(monthLabel(state.month)) + '…</div>';
  try {
    const j = await api('POST', { body: { action: 'scan', month: state.month } });
    if (!j.data || !Array.isArray(j.data.items)) throw new Error('neplatná odpověď serveru');
    state.data = j.data;
    const docs = countDocs(state.data);
    state.months[state.month] = { scannedAt: j.data.scannedAt, docs, emails: j.data.items.length };
    render();
    if (!silent) toast(`Hotovo: ${docs} ${plural(docs, 'doklad', 'doklady', 'dokladů')} v ${j.data.items.length} e-mailech.`);
  } catch (e) {
    const auth = e.info && e.info.error === 'imap_auth';
    toast(auth ? 'Gmail odmítl přihlášení – zkontrolujte heslo aplikace ve Vercelu.' : 'Hledání se nezdařilo: ' + e.message, true);
    render();
  } finally {
    state.busy = false; b.disabled = false; b.textContent = '🔍 Prohledat Gmail';
  }
}
async function flag(id, patch) {
  try {
    const j = await api('POST', { body: { action: 'flag', month: state.month, id, ...patch } });
    const i = state.data.items.findIndex((x) => x.id === id);
    if (i >= 0) state.data.items[i] = j.item;
    render();
  } catch (e) { toast('Uložení se nezdařilo: ' + e.message, true); }
}

/* ---------- pomocné ---------- */
function plural(n, a, b, c) { return n === 1 ? a : n >= 2 && n <= 4 ? b : c; }
const visibleItems = (d) => (d ? d.items.filter((i) => !i.hidden) : []);
const countDocs = (d) => visibleItems(d).reduce((n, i) => n + i.atts.length, 0);
function gmailLink(item) {
  try {
    if (!item.id || item.id.startsWith('uid-')) return '';
    const hex = BigInt(item.id).toString(16);
    const u = state.account && state.account.user ? `?authuser=${encodeURIComponent(state.account.user)}` : '';
    return `https://mail.google.com/mail/${u}#all/${hex}`;
  } catch { return ''; }
}
const fileUrl = (item, att, inline) => `${API}?action=file&month=${state.month}&id=${encodeURIComponent(item.id)}&part=${encodeURIComponent(att.part)}${inline ? '&inline=1' : ''}`;
function banner(html) { const b = $('#banner'); b.hidden = !html; b.innerHTML = html || ''; }
let tt;
function toast(msg, err) { const t = $('#toast'); t.textContent = msg; t.className = 'toast' + (err ? ' err' : ''); t.hidden = false; clearTimeout(tt); tt = setTimeout(() => { t.hidden = true; }, err ? 7000 : 2600); }

/* ---------- vykreslení ---------- */
function renderMonths() {
  const cur = nowMonth();
  const list = new Set([cur, state.month, ...Object.keys(state.months)]);
  for (let i = 1; i <= 24; i++) list.add(shiftMonth(cur, -i));
  const opts = [...list].sort().reverse().map((m) => {
    const info = state.months[m];
    const suffix = info ? ` · ${info.docs} ${plural(info.docs, 'doklad', 'doklady', 'dokladů')}` : '';
    return `<option value="${m}" ${m === state.month ? 'selected' : ''}>${esc(monthLabel(m))}${esc(suffix)}</option>`;
  });
  $('#monthSel').innerHTML = opts.join('');
  $('#nextM').disabled = state.month >= cur;
}
function render() {
  const acc = state.account || {};
  const badge = $('#accBadge');
  badge.textContent = acc.configured ? acc.user : 'Gmail nepřipojen';
  badge.className = 'mode' + (acc.configured ? '' : ' local');
  renderMonths();

  if (!acc.configured) {
    banner(`<strong>Gmail ještě není připojený.</strong> Postup:
      <ol class="dk-steps">
        <li>V Google účtu zapněte <b>Dvoufázové ověření</b> (myaccount.google.com → Zabezpečení).</li>
        <li>Na <b>myaccount.google.com/apppasswords</b> vytvořte heslo aplikace, název např. „Lyvus OS“, a zkopírujte 16 znaků.</li>
        <li>Ve Vercelu: projekt <b>OS</b> → <b>Settings</b> → <b>Environment Variables</b> → přidejte <code>DOKLADY_IMAP_USER</code> = vaše Gmail adresa a <code>DOKLADY_IMAP_PASSWORD</code> = heslo aplikace → <b>Save</b>.</li>
        <li><b>Deployments</b> → u posledního nasazení <b>⋯</b> → <b>Redeploy</b>. Pak tuto stránku obnovte.</li>
      </ol>`);
  } else if (!state.cron) {
    banner('Automatické stahování každý den zatím neběží: ve Vercelu chybí proměnná <code>CRON_SECRET</code>. Ruční hledání tlačítkem funguje.');
  } else banner('');

  $('#scanBtn').disabled = !acc.configured || state.busy;
  const d = state.data;
  const items = visibleItems(d);
  const hiddenCount = d ? d.items.length - items.length : 0;
  const withAtt = items.filter((i) => i.atts.length);
  const noAtt = items.filter((i) => !i.atts.length);
  const docs = countDocs(d);
  const done = withAtt.filter((i) => i.done).length;
  $('#zipBtn').disabled = !docs;

  $('#stats').innerHTML = `
    <div class="stat inq"><span class="n">${docs}</span><span class="l">${plural(docs, 'doklad', 'doklady', 'dokladů')} (přílohy)</span></div>
    <div class="stat"><span class="n">${withAtt.length}</span><span class="l">e-mailů s dokladem</span></div>
    <div class="stat ${done === withAtt.length && withAtt.length ? 'good' : ''}"><span class="n">${done}/${withAtt.length}</span><span class="l">označeno jako hotovo</span></div>
    <div class="stat"><span class="n dk-small">${d ? esc(fmtDateTime(d.scannedAt)) : '—'}</span><span class="l">naposledy prohledáno</span></div>`;

  if (!d) {
    $('#view').innerHTML = `<div class="empty">${acc.configured ? `Měsíc ${esc(monthLabel(state.month))} zatím nebyl prohledán. Klikněte na <b>Prohledat Gmail</b>.` : 'Po připojení Gmailu se tu objeví nalezené faktury.'}</div>`;
    $('#hint').innerHTML = '';
    return;
  }

  const card = (i) => {
    const g = gmailLink(i);
    const atts = i.atts.map((a) => `
      <span class="dk-att">
        <a href="${fileUrl(i, a, true)}" target="_blank" rel="noopener" title="Otevřít">📄 ${esc(a.name)}</a>
        <small>${esc(fmtSize(a.size))}</small>
        <a class="btn small" href="${fileUrl(i, a, false)}" download title="Stáhnout">⤓</a>
      </span>`).join('');
    return `<article class="dk-item ${i.done ? 'done' : ''} ${i.hidden ? 'hid' : ''}">
      <div class="dk-head">
        <span class="dk-date">${esc(fmtDate(i.date))}</span>
        <span class="dk-from" title="${esc(i.from.address)}">${esc(i.from.name || i.from.address || '(neznámý odesílatel)')}</span>
      </div>
      <div class="dk-subj">${esc(i.subject || '(bez předmětu)')}</div>
      ${atts ? `<div class="dk-atts">${atts}</div>` : ''}
      <div class="dk-acts">
        ${i.atts.length ? `<label class="check"><input type="checkbox" data-done="${esc(i.id)}" ${i.done ? 'checked' : ''}> Hotovo</label>` : ''}
        ${g ? `<a class="btn small" href="${g}" target="_blank" rel="noopener">Otevřít v Gmailu</a>` : ''}
        <button class="btn small" type="button" data-hide="${esc(i.id)}" data-val="${i.hidden ? '0' : '1'}">${i.hidden ? 'Vrátit' : 'Není doklad'}</button>
      </div>
    </article>`;
  };

  let html = withAtt.length ? `<div class="dk-list">${withAtt.map(card).join('')}</div>` : '<div class="empty">V tomto měsíci se nenašel žádný e-mail s fakturou v příloze.</div>';
  if (noAtt.length) {
    html += `<details class="dk-more"><summary>E-maily s klíčovým slovem, ale bez přílohy (${noAtt.length}) – faktura může být jen jako odkaz</summary>
      <div class="dk-list">${noAtt.map(card).join('')}</div></details>`;
  }
  if (hiddenCount) {
    html += `<details class="dk-more" ${state.showHidden ? 'open' : ''} id="hidBox"><summary>Skryté – označené „Není doklad“ (${hiddenCount})</summary>
      <div class="dk-list">${d.items.filter((i) => i.hidden).map(card).join('')}</div></details>`;
  }
  $('#view').innerHTML = html;
  $('#hint').innerHTML = `${d.truncated ? '⚠️ E-mailů bylo hodně, zobrazeno posledních 400. ' : ''}Hledám: ${esc((state.settings.keywords || []).join(', '))}. Soubory zůstávají v Gmailu a stahují se odtud.`;
}

/* ---------- ZIP (bez komprese, vytvoří se v prohlížeči) ---------- */
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(buf) { let c = 0xFFFFFFFF; for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
function makeZip(files) {
  const enc = new TextEncoder();
  const parts = [], central = [];
  let offset = 0;
  const d = new Date();
  const dosTime = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const dosDate = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  for (const f of files) {
    const name = enc.encode(f.name), data = f.data, crc = crc32(data);
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(8, 0, true);
    lh.setUint16(10, dosTime, true); lh.setUint16(12, dosDate, true); lh.setUint32(14, crc, true);
    lh.setUint32(18, data.length, true); lh.setUint32(22, data.length, true); lh.setUint16(26, name.length, true); lh.setUint16(28, 0, true);
    parts.push(new Uint8Array(lh.buffer), name, data);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true); ch.setUint16(10, 0, true);
    ch.setUint16(12, dosTime, true); ch.setUint16(14, dosDate, true); ch.setUint32(16, crc, true);
    ch.setUint32(20, data.length, true); ch.setUint32(24, data.length, true); ch.setUint16(28, name.length, true);
    ch.setUint32(42, offset, true);
    central.push(new Uint8Array(ch.buffer), name);
    offset += 30 + name.length + data.length;
  }
  const cdSize = central.reduce((n, p) => n + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, new Uint8Array(end.buffer)], { type: 'application/zip' });
}
const safe = (s) => String(s || '').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/\s+/g, ' ').trim();
async function downloadZip() {
  const items = visibleItems(state.data).filter((i) => i.atts.length);
  const jobs = [];
  items.forEach((i) => i.atts.forEach((a) => jobs.push({ i, a })));
  if (!jobs.length) return;
  const btn = $('#zipBtn'); btn.disabled = true;
  const files = [], failed = [], used = new Set();
  let doneN = 0;
  const worker = async () => {
    while (jobs.length) {
      const { i, a } = jobs.shift();
      try {
        const r = await fetch(fileUrl(i, a, false), { cache: 'no-store', credentials: 'same-origin' });
        if (!r.ok) throw new Error((await r.json().catch(() => ({}))).message || `HTTP ${r.status}`);
        const data = new Uint8Array(await r.arrayBuffer());
        const day = i.date ? i.date.slice(0, 10) : state.month;
        const who = safe(i.from.name || i.from.address).slice(0, 40);
        let name = `${day}_${who}_${safe(a.name)}`.slice(0, 180);
        let k = 2; const base = name.replace(/(\.[^.]+)?$/, ''), ext = (name.match(/\.[^.]+$/) || [''])[0];
        while (used.has(name.toLowerCase())) name = `${base} (${k++})${ext}`;
        used.add(name.toLowerCase());
        files.push({ name, data });
      } catch (e) { failed.push(`${a.name}: ${e.message}`); }
      doneN++;
      btn.textContent = `⏳ ${doneN}/${doneN + jobs.length}`;
    }
  };
  try {
    await Promise.all([worker(), worker(), worker()]);
    if (files.length) {
      const url = URL.createObjectURL(makeZip(files));
      const a = document.createElement('a');
      a.href = url; a.download = `Doklady_${state.month}.zip`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    }
    if (failed.length) toast(`Nestaženo ${failed.length}: ${failed.slice(0, 2).join('; ')}`, true);
    else toast(`Staženo ${files.length} ${plural(files.length, 'soubor', 'soubory', 'souborů')}.`);
  } finally { btn.disabled = false; btn.textContent = '⤓ Stáhnout vše (ZIP)'; }
}

/* ---------- nastavení ---------- */
function openSettings() {
  const f = $('#setForm'), s = state.settings || {};
  f.keywords.value = (s.keywords || []).join('\n');
  f.exts.value = (s.exts || []).join(', ');
  f.skipSent.checked = s.skipSent !== false;
  $('#setDlg').showModal();
}
$('#setForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  const keywords = f.keywords.value.split(/\n|,/).map((x) => x.trim()).filter(Boolean);
  const exts = f.exts.value.split(/[,\s;]+/).map((x) => x.trim().replace(/^\./, '')).filter(Boolean);
  if (!keywords.length) { toast('Zadejte aspoň jedno klíčové slovo.', true); return; }
  try {
    const j = await api('PUT', { body: { keywords, exts, skipSent: f.skipSent.checked } });
    state.settings = j.settings;
    $('#setDlg').close();
    render();
    toast('Uloženo. Pro použití nových slov klikněte na Prohledat Gmail.');
  } catch (err) { toast('Uložení se nezdařilo: ' + err.message, true); }
});
document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => b.closest('dialog').close()));

/* ---------- události ---------- */
$('#monthSel').addEventListener('change', (e) => load(e.target.value));
$('#prevM').addEventListener('click', () => load(shiftMonth(state.month, -1)));
$('#nextM').addEventListener('click', () => { if (state.month < nowMonth()) load(shiftMonth(state.month, 1)); });
$('#scanBtn').addEventListener('click', () => scan(false));
$('#zipBtn').addEventListener('click', downloadZip);
$('#setBtn').addEventListener('click', openSettings);
$('#view').addEventListener('change', (e) => { const c = e.target.closest('[data-done]'); if (c) flag(c.dataset.done, { done: c.checked }); });
$('#view').addEventListener('click', (e) => {
  const h = e.target.closest('[data-hide]');
  if (h) { state.showHidden = !!document.querySelector('#hidBox[open]'); flag(h.dataset.hide, { hidden: h.dataset.val === '1' }); }
});

load();
