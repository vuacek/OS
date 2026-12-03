'use strict';
/* Lyvus OS – nadcházející události: pravidelné měsíční platby, splátky a jednorázové termíny. */
(function () {
  const API_CANDIDATES = ['api/events', '/os/api/events', '/api/events'];
  const LS_LOCAL = 'lyvus.os.events.v1';
  const GROUPS = { najem: 'Nájem', splatka: 'Splátka', dan: 'Daně', poplatek: 'Poplatky', jine: 'Ostatní' };
  const DAYS_AHEAD = 30;     // kolik dní dopředu ukazovat
  const SHOW_FIRST = 5;      // kolik událostí je vidět bez rozbalení

  // Výchozí seznam (použije se, dokud v databázi nic není)
  const DEFAULT_EVENTS = [
    { name: 'Nájem Nerudova', day: 5, group: 'najem' },
    { name: 'Městské poplatky', day: 15, group: 'poplatek' },
    { name: 'Nájem Residence', day: 20, group: 'najem' },
    { name: 'DPH', day: 25, group: 'dan' },
    { name: 'Nájem Bílkova + Elišky', day: 25, group: 'najem' },
    { name: 'Nájem Žitná + Kozí/E4', day: 'last', group: 'najem' },
  ];
  // Splátky se zobrazují z aplikace Výdaje; tyto jen dokud v ní nic není.
  const FALLBACK_PAYMENTS = [
    { name: 'Splátka ČSOB LY', day: 14, group: 'splatka', amount: 3019 },
    { name: 'Splátka ČSOB VU', day: 20, group: 'splatka', amount: 51203 },
    { name: 'Splátka ČSOB LY', day: 20, group: 'splatka', amount: 40688 },
    { name: 'Splátka RB1', day: 21, group: 'splatka', amount: 55600 },
    { name: 'Splátka RB 2', day: 25, group: 'splatka', amount: 53032 },
    { name: 'Splátka RB VU', day: 25, group: 'splatka', amount: 18919 },
    { name: 'Splátka RB LY', day: 25, group: 'splatka', amount: 15538 },
    { name: 'Splátka Česká', day: 'last', group: 'splatka', amount: 75921 },
    { name: 'Splátka Česká', day: 'last', group: 'splatka', amount: 36894 },
  ];

  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const nf = new Intl.NumberFormat('cs-CZ', { maximumFractionDigits: 2 });
  const fmtKc = (n) => `${nf.format(n)} Kč`;
  const uid = () => 'e' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const DNY = ['ne', 'po', 'út', 'st', 'čt', 'pá', 'so'];
  const pad = (n) => String(n).padStart(2, '0');
  const pwd = () => { try { return localStorage.getItem('lyvus.os.pwd') || ''; } catch { return ''; } };
  function parseAmount(s) {
    let t = String(s ?? '').replace(/[\s  ]/g, '').replace(/kč|czk/gi, '');
    if (!t) return null;
    t = t.includes(',') && t.includes('.') ? t.replace(/\./g, '').replace(',', '.') : t.replace(',', '.');
    const n = Number(t);
    return isFinite(n) ? n : NaN;
  }

  const st = { events: [], payments: [], hotel: null, updatedAt: null, mode: 'server', api: null, expanded: false };
  const VY_GROUPS = { trvaly: 'Trvalý příkaz', pojisteni: 'Pojištění', investice: 'Investice', splatka: 'Splátka', jine: 'Výdaje' };

  /* ---------- server ---------- */
  async function call(method, body, name) {
    const list = name ? ['api/' + name, '/os/api/' + name] : st.api ? [st.api] : API_CANDIDATES;
    let last = null;
    for (const url of list) {
      try {
        const r = await fetch(url, { method, cache: 'no-store', headers: { 'Content-Type': 'application/json', 'x-app-password': encodeURIComponent(pwd()) }, body: body ? JSON.stringify(body) : undefined });
        if ((r.headers.get('content-type') || '').includes('json')) { if (!name) st.api = url; return r; }
        last = r;
      } catch (e) { last = null; }
    }
    if (last) return last;
    throw new Error('server nedostupný');
  }
  const withIds = (list) => list.map((e) => ({ id: e.id || uid(), ...e }));

  async function load() {
    try {
      const r = await call('GET');
      if (!r.ok || !(r.headers.get('content-type') || '').includes('json')) throw new Error('HTTP ' + r.status);
      const j = await r.json();
      st.mode = 'server';
      st.events = withIds(j.events || DEFAULT_EVENTS);
      st.updatedAt = j.updatedAt || null;
    } catch {
      st.mode = 'local';
      let saved = null;
      try { saved = JSON.parse(localStorage.getItem(LS_LOCAL) || 'null'); } catch { /* ignore */ }
      st.events = withIds(saved || DEFAULT_EVENTS);
    }
    try {
      const r = await call('GET', null, 'vydaje');
      const j = r.ok ? await r.json() : {};
      st.payments = Array.isArray(j.payments) ? j.payments : [];
    } catch { st.payments = []; }
    try {
      const r = await call('GET', null, 'hotel');
      st.hotel = r.ok ? await r.json() : null;
    } catch { st.hotel = null; }
    render();
  }

  async function save(events) {
    if (st.mode === 'local') {
      try { localStorage.setItem(LS_LOCAL, JSON.stringify(events)); } catch { /* ignore */ }
      st.events = events;
      return true;
    }
    for (let i = 0; i < 2; i++) {
      const r = await call('PUT', { events, baseUpdatedAt: st.updatedAt });
      if (r.status === 409) { const g = await (await call('GET')).json(); st.updatedAt = g.updatedAt; continue; }
      if (!r.ok) { toast('Uložení se nezdařilo (HTTP ' + r.status + ')', true); return false; }
      st.updatedAt = (await r.json()).updatedAt;
      st.events = events;
      return true;
    }
    toast('Uložení se nezdařilo – zkuste to znovu.', true);
    return false;
  }

  /* ---------- výpočet termínů ---------- */
  const lastDay = (y, m) => new Date(y, m + 1, 0).getDate();
  function occurrences(ev, from, to) {
    const out = [];
    if (ev.date) {
      const d = new Date(ev.date + 'T00:00:00');
      if (!isNaN(d) && d >= from && d <= to) out.push(d);
      return out;
    }
    for (let y = from.getFullYear(), m = from.getMonth(); new Date(y, m, 1) <= to; m++) {
      if (m > 11) { m = 0; y++; }
      const ld = lastDay(y, m);
      const day = ev.day === 'last' ? ld : Math.min(Number(ev.day) || 1, ld);
      const d = new Date(y, m, day);
      if (d >= from && d <= to) out.push(d);
    }
    return out;
  }
  const ymKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
  const MES = ['leden', 'únor', 'březen', 'duben', 'květen', 'červen', 'červenec', 'srpen', 'září', 'říjen', 'listopad', 'prosinec'];
  function upcoming() {
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const to = new Date(today); to.setDate(to.getDate() + DAYS_AHEAD);
    const list = [];
    const S = window.LyvusSchedule;
    const diffOf = (d) => Math.round((d - today) / 864e5);
    const pays = (st.payments.length ? st.payments : FALLBACK_PAYMENTS.map((p) => ({ ...p, freq: 'm' }))).filter((p) => p.active !== false);
    // vlastní událost, která je zároveň platbou ve Výdajích (stejný den a částka), se nezobrazí dvakrát
    const payKey = new Set(pays.map((p) => `${p.day}|${Number(p.amount) || 0}`));
    // 1) vlastní události (nájmy, DPH, poplatky, ruční) – částka může být pro každý měsíc jiná
    st.events.forEach((ev) => {
      if (ev.amount && !ev.date && payKey.has(`${ev.day}|${Number(ev.amount)}`)) return;
      occurrences(ev, today, to).forEach((d) => {
        const k = ymKey(d);
        const own = ev.amounts && ev.amounts[k] !== undefined ? Number(ev.amounts[k]) : null;
        list.push({ ev, d, diff: diffOf(d), src: 'ev', ym: k, amt: own !== null ? own : (Number(ev.amount) || null), label: GROUPS[ev.group] || '', monthSet: own !== null });
      });
    });
    // 2) platby z Výdajů
    if (S) pays.forEach((p) => S.occurrences(p, today, to).forEach((d) => list.push({ ev: p, d, diff: diffOf(d), src: 'vy', amt: Number(p.amount) || null, label: VY_GROUPS[p.group] || 'Výdaje' })));
    // 3) náklady hotelu s nastaveným dnem platby (částka z měsíce zadaného v aplikaci Hotel)
    const H = st.hotel;
    if (H && Array.isArray(H.items)) {
      H.items.filter((it) => it.payDay).forEach((it) => {
        for (let y = today.getFullYear(), m = today.getMonth() + 1, n = 0; n < 3; n++, m++) {
          if (m > 12) { m = 1; y++; }
          const last = new Date(y, m, 0).getDate();
          const d = new Date(y, m - 1, it.payDay === 'last' ? last : Math.min(Number(it.payDay) || 1, last));
          if (d < today || d > to) continue;
          let fy = y, fm = m - (it.payLag === 0 ? 0 : 1);
          if (fm < 1) { fm = 12; fy--; }
          const rec = (H.months || {})[String(fy * 100 + fm)];
          const v = rec && rec.exp && rec.exp[it.id] !== undefined ? Number(rec.exp[it.id]) : null;
          list.push({ ev: { name: `Hotel – ${it.name}` }, d, diff: diffOf(d), src: 'hotel', amt: v, label: `Hotel · za ${MES[fm - 1]} ${fy}`, missing: v === null });
        }
      });
    }
    return list.sort((a, b) => a.d - b.d || String(a.ev.name).localeCompare(String(b.ev.name), 'cs'));
  }
  const whenTxt = (n) => (n === 0 ? 'dnes' : n === 1 ? 'zítra' : n < 5 ? `za ${n} dny` : `za ${n} dní`);

  /* ---------- vykreslení na domovské stránce ---------- */
  function render() {
    const box = $('#events');
    if (!box) return;
    const list = upcoming();
    const week = list.filter((x) => x.diff <= 7);
    const sumWeek = week.reduce((t, x) => t + (Number(x.amt) || 0), 0);
    const sumAll = list.reduce((t, x) => t + (Number(x.amt) || 0), 0);
    const shown = st.expanded ? list : list.slice(0, SHOW_FIRST);
    const rows = shown.map((x) => {
      const { ev, d, diff } = x;
      // částka: u vlastních událostí jde kliknutím zadat/změnit pro daný měsíc
      let amt = x.amt ? fmtKc(x.amt) : '';
      if (x.src === 'ev') amt = `<button type="button" class="ev-amt-btn ${x.amt ? '' : 'empty'}" data-amt="${esc(ev.id)}" data-ym="${x.ym}" title="Zadat částku za ${MES[d.getMonth()]} ${d.getFullYear()}">${x.amt ? fmtKc(x.amt) : '+ částka'}</button>`;
      if (x.src === 'hotel' && x.missing) amt = '<a class="ev-amt-btn empty" href="hotel/" title="Částka se doplní po zadání měsíce v aplikaci Hotel">nezadáno</a>';
      return `
      <li class="ev ${diff === 0 ? 'today' : diff <= 3 ? 'soon' : ''}">
        <span class="ev-date"><b>${d.getDate()}.${d.getMonth() + 1}.</b><i>${DNY[d.getDay()]}</i></span>
        <span class="ev-name">${esc(ev.name)}<small>${esc(x.label)}<em class="ev-when-m"> · ${whenTxt(diff)}</em></small></span>
        <span class="ev-amt">${amt}</span>
        <span class="ev-when">${whenTxt(diff)}</span>
      </li>`;
    }).join('');
    box.hidden = false;
    box.innerHTML = `
      <div class="ev-head">
        <h3>🔔 Nadcházející události</h3>
        <button type="button" class="btn sm" id="evEdit">Upravit</button>
      </div>
      ${list.length ? `<ul class="ev-list">${rows}</ul>` : '<p class="muted small">Během příštích 30 dní nic nečeká.</p>'}
      <div class="ev-foot">
        <span class="muted small">${sumWeek ? `Do 7 dní: <b>${fmtKc(sumWeek)}</b> · ` : ''}${sumAll ? `do 30 dní: <b>${fmtKc(sumAll)}</b>` : ''}${st.mode === 'local' ? ' · <span class="ev-local">uloženo jen v tomto prohlížeči</span>' : ''}</span>
        <a class="link-btn ev-vy" href="vydaje/">Platby ve Výdajích</a>
        ${list.length > SHOW_FIRST ? `<button type="button" class="link-btn" id="evMore">${st.expanded ? 'Méně' : `Zobrazit vše (${list.length})`}</button>` : ''}
      </div>`;
  }

  /* ---------- úprava ---------- */
  const dlg = $('#evDlg');
  function rowHtml(ev) {
    const kind = ev.date ? 'once' : 'month';
    return `<tr data-id="${esc(ev.id)}">
      <td><input name="name" value="${esc(ev.name)}" placeholder="např. Nájem Nerudova" required></td>
      <td><select name="kind"><option value="month" ${kind === 'month' ? 'selected' : ''}>každý měsíc</option><option value="once" ${kind === 'once' ? 'selected' : ''}>jednorázově</option></select></td>
      <td class="ev-when-cell">${kind === 'month'
        ? `<select name="day">${Array.from({ length: 31 }, (_, i) => `<option value="${i + 1}" ${String(ev.day) === String(i + 1) ? 'selected' : ''}>${i + 1}.</option>`).join('')}<option value="last" ${ev.day === 'last' ? 'selected' : ''}>poslední den</option></select>`
        : `<input name="date" type="date" value="${esc(ev.date || '')}" required>`}</td>
      <td><select name="group">${Object.entries(GROUPS).map(([k, v]) => `<option value="${k}" ${ev.group === k ? 'selected' : ''}>${v}</option>`).join('')}</select></td>
      <td><input name="amount" inputmode="decimal" class="num" value="${ev.amount ? nf.format(ev.amount) : ''}" placeholder="—"></td>
      <td><button type="button" class="btn sm danger" data-del title="Smazat">×</button></td>
    </tr>`;
  }
  function openEdit() {
    $('#evRows').innerHTML = st.events.slice().sort(sortKey).map(rowHtml).join('');
    dlg.showModal();
  }
  const dayNum = (e) => (e.date ? 100 : e.day === 'last' ? 32 : Number(e.day));
  const sortKey = (a, b) => dayNum(a) - dayNum(b) || String(a.date || '').localeCompare(String(b.date || ''));
  function readRows() {
    const out = [];
    let bad = false;
    dlg.querySelectorAll('#evRows tr').forEach((tr) => {
      const f = (n) => tr.querySelector(`[name="${n}"]`);
      const name = f('name').value.trim();
      if (!name) return;
      const amount = parseAmount(f('amount').value);
      f('amount').classList.toggle('invalid', Number.isNaN(amount));
      if (Number.isNaN(amount)) bad = true;
      const prev = st.events.find((x) => x.id === tr.dataset.id);
      const ev = { id: tr.dataset.id, name, group: f('group').value };
      if (prev && prev.amounts) ev.amounts = prev.amounts;
      if (f('kind').value === 'once') { ev.date = f('date') ? f('date').value : ''; if (!ev.date) bad = true; }
      else ev.day = f('day') ? (f('day').value === 'last' ? 'last' : Number(f('day').value)) : 1;
      if (amount) ev.amount = amount;
      out.push(ev);
    });
    return bad ? null : out;
  }
  dlg.addEventListener('change', (e) => {
    if (e.target.name !== 'kind') return;
    const tr = e.target.closest('tr');
    const cur = readRowsOne(tr);
    tr.outerHTML = rowHtml(e.target.value === 'once' ? { ...cur, day: undefined, date: cur.date || new Date().toISOString().slice(0, 10) } : { ...cur, date: undefined, day: cur.day || 1 });
  });
  function readRowsOne(tr) {
    const f = (n) => tr.querySelector(`[name="${n}"]`);
    return { id: tr.dataset.id, name: f('name').value, group: f('group').value, amount: parseAmount(f('amount').value) || undefined, day: f('day') ? f('day').value : undefined, date: f('date') ? f('date').value : undefined };
  }
  dlg.addEventListener('click', (e) => {
    if (e.target.closest('[data-close]')) dlg.close();
    const del = e.target.closest('[data-del]');
    if (del) del.closest('tr').remove();
  });
  $('#evAdd').addEventListener('click', () => {
    $('#evRows').insertAdjacentHTML('beforeend', rowHtml({ id: uid(), name: '', day: 1, group: 'jine' }));
    const inputs = dlg.querySelectorAll('#evRows input[name="name"]');
    inputs[inputs.length - 1].focus();
  });
  $('#evForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const list = readRows();
    if (!list) { toast('Zkontrolujte červeně označená pole a data u jednorázových událostí.', true); return; }
    if (await save(list)) { dlg.close(); render(); toast('Události uloženy'); }
  });
  document.addEventListener('click', (e) => {
    if (e.target.id === 'evEdit') openEdit();
    if (e.target.id === 'evMore') { st.expanded = !st.expanded; render(); }
    const ab = e.target.closest('[data-amt]');
    if (ab) setMonthAmount(ab.dataset.amt, ab.dataset.ym);
  });

  /** Částka události za konkrétní měsíc (nájmy a daně se mění každý měsíc). */
  async function setMonthAmount(id, ym) {
    const ev = st.events.find((x) => x.id === id);
    if (!ev) return;
    const [y, m] = ym.split('-').map(Number);
    const cur = ev.amounts && ev.amounts[ym] !== undefined ? ev.amounts[ym] : (ev.amount || '');
    const v = prompt(`${ev.name} – částka za ${MES[m - 1]} ${y} (Kč).\nPrázdné = smazat částku pro tento měsíc.`, cur ? String(cur).replace('.', ',') : '');
    if (v === null) return;
    const n = parseAmount(v);
    if (Number.isNaN(n)) { toast('Neplatná částka.', true); return; }
    const list = st.events.map((x) => {
      if (x.id !== id) return x;
      const amounts = { ...(x.amounts || {}) };
      if (n === null) delete amounts[ym]; else amounts[ym] = n;
      return { ...x, amounts };
    });
    if (await save(list)) { render(); toast(n === null ? 'Částka smazána' : `Uloženo: ${fmtKc(n)}`); }
  }

  let tt;
  function toast(msg, err) {
    const t = $('#toast');
    if (!t) return;
    t.textContent = msg;
    t.className = 'toast' + (err ? ' err' : '');
    t.hidden = false;
    clearTimeout(tt);
    tt = setTimeout(() => { t.hidden = true; }, err ? 6000 : 2200);
  }

  // o půlnoci přepočítat „dnes / zítra“
  setInterval(render, 10 * 60 * 1000);
  // Návrat na domovskou stránku (např. z Výdajů tlačítkem Zpět) → znovu načíst platby, ať je přehled vždy aktuální
  let lastLoad = 0;
  function refresh() {
    if (document.body.classList.contains('locked') || Date.now() - lastLoad < 3000) return;
    lastLoad = Date.now();
    load();
  }
  window.addEventListener('pageshow', (e) => { if (e.persisted) refresh(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  setInterval(refresh, 5 * 60 * 1000);
  window.osEvents = { load };
  if (!document.body.classList.contains('locked')) load();
})();
