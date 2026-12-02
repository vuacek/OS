/* Fakturace – vykreslení faktury (canvas A4), QR platba (SPAYD), IBAN a jednoduchý PDF zápis. */
(function (g) {
  'use strict';

  /* ---------- jazyky ---------- */
  const T = {
    cs: {
      invoice: 'Faktura', taxInvoice: 'Faktura – daňový doklad', no: 'č.', supplier: 'Dodavatel', customer: 'Odběratel',
      ico: 'IČO', dic: 'DIČ', issue: 'Datum vystavení', taxDate: 'Datum zdanitelného plnění', supplyDate: 'Datum uskutečnění plnění',
      due: 'Datum splatnosti', payment: 'Způsob úhrady', transfer: 'Bankovním převodem', cash: 'Hotově', card: 'Platební kartou',
      account: 'Číslo účtu', iban: 'IBAN', swift: 'SWIFT', bank: 'Banka', vs: 'Variabilní symbol', desc: 'Označení dodávky', qty: 'Množství', unit: 'MJ',
      price: 'Cena za MJ', vatRate: 'DPH', base: 'Základ', vat: 'DPH', total: 'Celkem', totalDue: 'Celkem k úhradě',
      notVat: 'Dodavatel není plátcem DPH.', issuedBy: 'Vystavil', qr: 'QR platba', email: 'E-mail', phone: 'Tel.', web: 'Web',
      recap: 'Rekapitulace DPH', rate: 'Sazba', page: 'Strana', of: 'z', note: 'Poznámka', reverse: 'Daň odvede zákazník.',
    },
    en: {
      invoice: 'Invoice', taxInvoice: 'Tax invoice', no: 'No.', supplier: 'Supplier', customer: 'Customer',
      ico: 'Reg. No.', dic: 'VAT No.', issue: 'Issue date', taxDate: 'Date of taxable supply', supplyDate: 'Date of supply',
      due: 'Due date', payment: 'Payment method', transfer: 'Bank transfer', cash: 'Cash', card: 'Card',
      account: 'Account number', iban: 'IBAN', swift: 'SWIFT/BIC', bank: 'Bank', vs: 'Payment reference', desc: 'Description', qty: 'Qty', unit: 'Unit',
      price: 'Unit price', vatRate: 'VAT', base: 'Net', vat: 'VAT', total: 'Total', totalDue: 'Total due',
      notVat: 'The supplier is not registered for VAT.', issuedBy: 'Issued by', qr: 'QR payment', email: 'E-mail', phone: 'Phone', web: 'Web',
      recap: 'VAT summary', rate: 'Rate', page: 'Page', of: 'of', note: 'Note', reverse: 'Reverse charge – VAT to be paid by the customer.',
    },
    de: {
      invoice: 'Rechnung', taxInvoice: 'Rechnung – Steuerbeleg', no: 'Nr.', supplier: 'Lieferant', customer: 'Kunde',
      ico: 'IdNr.', dic: 'USt-IdNr.', issue: 'Rechnungsdatum', taxDate: 'Datum der steuerpflichtigen Leistung', supplyDate: 'Leistungsdatum',
      due: 'Fälligkeitsdatum', payment: 'Zahlungsart', transfer: 'Banküberweisung', cash: 'Bar', card: 'Karte',
      account: 'Kontonummer', iban: 'IBAN', swift: 'SWIFT/BIC', bank: 'Bank', vs: 'Verwendungszweck', desc: 'Bezeichnung', qty: 'Menge', unit: 'Einheit',
      price: 'Einzelpreis', vatRate: 'MwSt.', base: 'Netto', vat: 'MwSt.', total: 'Gesamt', totalDue: 'Zu zahlender Betrag',
      notVat: 'Der Lieferant ist nicht umsatzsteuerpflichtig.', issuedBy: 'Ausgestellt von', qr: 'QR-Zahlung', email: 'E-Mail', phone: 'Tel.', web: 'Web',
      recap: 'MwSt.-Übersicht', rate: 'Satz', page: 'Seite', of: 'von', note: 'Hinweis', reverse: 'Steuerschuldnerschaft des Leistungsempfängers.',
    },
  };
  const LOCALE = { cs: 'cs-CZ', en: 'en-GB', de: 'de-DE' };

  const money = (n, lang, cur) => new Intl.NumberFormat(LOCALE[lang] || 'cs-CZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n || 0) + ' ' + (cur === 'EUR' ? '€' : 'Kč');
  const num = (n, lang) => new Intl.NumberFormat(LOCALE[lang] || 'cs-CZ', { maximumFractionDigits: 3 }).format(n || 0);
  function dateTxt(iso, lang) {
    if (!iso) return '';
    const [y, m, d] = iso.split('-').map(Number);
    if (lang === 'en') return `${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}/${y}`;
    if (lang === 'de') return `${String(d).padStart(2, '0')}.${String(m).padStart(2, '0')}.${y}`;
    return `${d}. ${m}. ${y}`;
  }
  const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

  /* ---------- výpočty ---------- */
  function totals(inv, vatPayer) {
    const lines = (inv.items || []).filter((it) => it.desc || it.price);
    const byRate = {};
    let base = 0, vat = 0;
    lines.forEach((it) => {
      const b = r2((Number(it.qty) || 0) * (Number(it.price) || 0));
      const rate = vatPayer ? Number(it.vat) || 0 : 0;
      const v = r2(b * rate / 100);
      base += b; vat += v;
      byRate[rate] = byRate[rate] || { base: 0, vat: 0 };
      byRate[rate].base += b; byRate[rate].vat += v;
    });
    return { lines, base: r2(base), vat: r2(vat), total: r2(base + vat), byRate };
  }

  /* ---------- IBAN a QR platba ---------- */
  function czIban(acc) {
    const m = /^\s*(?:(\d{1,6})-)?(\d{2,10})\s*\/\s*(\d{4})\s*$/.exec(acc || '');
    if (!m) return '';
    const bban = m[3] + (m[1] || '').padStart(6, '0') + m[2].padStart(10, '0');
    const check = 98n - (BigInt(bban + '123500') % 97n);
    return 'CZ' + String(check).padStart(2, '0') + bban;
  }
  const ibanPretty = (s) => String(s || '').replace(/\s+/g, '').replace(/(.{4})/g, '$1 ').trim();
  const ascii = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\x20-\x7E]/g, '').replace(/\*/g, ' ');
  function spayd(inv, sup, total) {
    const iban = (sup.iban || czIban(sup.account) || '').replace(/\s+/g, '');
    if (!iban || !(total > 0)) return '';
    const parts = ['SPD', '1.0', 'ACC:' + iban + (sup.swift ? '+' + sup.swift.replace(/\s+/g, '') : ''), 'AM:' + total.toFixed(2), 'CC:' + (inv.currency || 'CZK')];
    if (inv.dueDate) parts.push('DT:' + inv.dueDate.replace(/-/g, ''));
    const vs = String(inv.vs || '').replace(/\D/g, '').slice(0, 10);
    if (vs) parts.push('X-VS:' + vs);
    parts.push('MSG:' + ascii(`${T[inv.lang || 'cs'].invoice} ${inv.number || ''}`).slice(0, 60));
    return parts.join('*');
  }

  /* ---------- vykreslení ---------- */
  const W = 1654, H = 2339, PX = W / 210;       // A4 při 200 dpi, PX = pixelů na mm
  const mm = (v) => v * PX;
  const FONT = '"Helvetica Neue", Helvetica, Arial, "Segoe UI", sans-serif';
  const ACCENT = '#7a4b3e', INK = '#1d2329', MUTED = '#6b7480', LINE = '#d9dde2', SOFT = '#f4f1ef';

  function font(ctx, size, weight) { ctx.font = `${weight || 400} ${mm(size * 0.3528)}px ${FONT}`; }   // size v bodech
  function text(ctx, s, x, y, o = {}) {
    font(ctx, o.size || 9, o.weight);
    ctx.fillStyle = o.color || INK;
    ctx.textAlign = o.align || 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(String(s ?? ''), mm(x), mm(y));
  }
  function wrap(ctx, s, maxMm, size, weight) {
    font(ctx, size, weight);
    const words = String(s || '').split(/\s+/);
    const out = [];
    let line = '';
    words.forEach((w) => {
      const t = line ? line + ' ' + w : w;
      if (ctx.measureText(t).width > mm(maxMm) && line) { out.push(line); line = w; } else line = t;
    });
    if (line) out.push(line);
    return out.length ? out : [''];
  }
  function hline(ctx, x1, x2, y, color, w) { ctx.strokeStyle = color || LINE; ctx.lineWidth = w || 2; ctx.beginPath(); ctx.moveTo(mm(x1), mm(y)); ctx.lineTo(mm(x2), mm(y)); ctx.stroke(); }
  function box(ctx, x, y, w, h, fill) { ctx.fillStyle = fill; ctx.fillRect(mm(x), mm(y), mm(w), mm(h)); }
  function drawQr(ctx, data, x, y, size) {
    if (!data || !g.LyvusQR) return;
    const mat = g.LyvusQR(data, 'M');
    const n = mat.length, q = 4, cell = mm(size) / (n + q * 2);
    ctx.fillStyle = '#fff'; ctx.fillRect(mm(x), mm(y), mm(size), mm(size));
    ctx.fillStyle = '#000';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (mat[r][c]) ctx.fillRect(Math.floor(mm(x) + (c + q) * cell), Math.floor(mm(y) + (r + q) * cell), Math.ceil(cell), Math.ceil(cell));
  }

  function partyLines(p, t, withContacts) {
    const L = [];
    if (p.street) L.push(p.street);
    if (p.zip || p.city) L.push(`${p.zip || ''} ${p.city || ''}`.trim());
    if (p.country && !/^(česká republika|czech republic|cz)$/i.test(p.country)) L.push(p.country);
    const ids = [];
    if (p.ico) ids.push(`${t.ico}: ${p.ico}`);
    if (p.dic) ids.push(`${t.dic}: ${p.dic}`);
    if (ids.length) L.push(ids.join('   '));
    if (withContacts) {
      if (p.email) L.push(`${t.email}: ${p.email}`);
      if (p.phone) L.push(`${t.phone}: ${p.phone}`);
    }
    return L;
  }

  /** Vykreslí fakturu do jednoho nebo více canvasů (stran). */
  function render(inv, sup) {
    const lang = inv.lang || 'cs', t = T[lang], cur = inv.currency || 'CZK';
    const vatPayer = !!sup.vatPayer;
    const tot = totals(inv, vatPayer);
    const pages = [];
    const newPage = () => {
      const c = document.createElement('canvas'); c.width = W; c.height = H;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);
      pages.push(c);
      return ctx;
    };
    const L = 16, R = 194;           // okraje v mm
    let ctx = newPage();

    // Hlavička
    box(ctx, 0, 0, 210, 4, ACCENT);
    text(ctx, vatPayer ? t.taxInvoice : t.invoice, L, 22, { size: 20, weight: 700, color: INK });
    text(ctx, `${t.no} ${inv.number || ''}`, R, 22, { size: 16, weight: 700, color: ACCENT, align: 'right' });
    text(ctx, sup.name || '', L, 29, { size: 9.5, color: MUTED });

    // Dodavatel / odběratel
    let y = 40;
    const colW = 84, cx = 110;
    text(ctx, t.supplier.toUpperCase(), L, y, { size: 7.5, weight: 700, color: ACCENT });
    text(ctx, t.customer.toUpperCase(), cx, y, { size: 7.5, weight: 700, color: ACCENT });
    y += 6;
    const supName = wrap(ctx, sup.name, colW, 11, 700), cusName = wrap(ctx, inv.customer?.name, colW, 11, 700);
    let ys = y, yc = y;
    supName.forEach((s) => { text(ctx, s, L, ys, { size: 11, weight: 700 }); ys += 5; });
    cusName.forEach((s) => { text(ctx, s, cx, yc, { size: 11, weight: 700 }); yc += 5; });
    ys += 0.5; yc += 0.5;
    partyLines(sup, t, true).forEach((s) => { text(ctx, s, L, ys, { size: 9 }); ys += 4.6; });
    partyLines(inv.customer || {}, t, false).forEach((s) => { text(ctx, s, cx, yc, { size: 9 }); yc += 4.6; });
    y = Math.max(ys, yc) + 4;

    // Termíny a platba
    hline(ctx, L, R, y); y += 7;
    const payTxt = t[inv.payment || 'transfer'] || t.transfer;
    const leftRows = [[t.issue, dateTxt(inv.issueDate, lang)], [vatPayer ? t.taxDate : t.supplyDate, dateTxt(inv.taxDate, lang)], [t.due, dateTxt(inv.dueDate, lang)], [t.payment, payTxt]];
    const iban = sup.iban || czIban(sup.account);
    const rightRows = [];
    if ((inv.payment || 'transfer') === 'transfer') {
      if (sup.account) rightRows.push([t.account, sup.account]);
      if (iban) rightRows.push([t.iban, ibanPretty(iban)]);
      if (sup.swift) rightRows.push([t.swift, sup.swift]);
      if (sup.bankName) rightRows.push([t.bank, sup.bankName]);
    }
    if (inv.vs) rightRows.push([t.vs, inv.vs]);
    const y0 = y;
    const labW = (rows, sz) => { font(ctx, sz, 400); return rows.reduce((m, [k]) => Math.max(m, ctx.measureText(k).width / PX), 0); };
    const valW = (rows, sz) => rows.reduce((m, [, v]) => { font(ctx, sz, 700); return Math.max(m, ctx.measureText(String(v)).width / PX); }, 0);
    // velikost písma bloku: 9 bodů, když se nevejde, 8 bodů
    let sz = 9, lv, rl, rv;
    for (const tryS of [9, 8.2, 7.6]) {
      sz = tryS;
      lv = L + labW(leftRows, sz) + 4;
      const minRl = lv + valW(leftRows, sz) + 6;
      const rLab = labW(rightRows, sz), rVal = valW(rightRows, sz);
      rl = Math.max(minRl, R - rVal - rLab - 4 > minRl ? Math.min(100, R - rVal - rLab - 4) : minRl);
      rv = rl + rLab + 4;
      if (rv + rVal <= R + 0.5) break;
    }
    const lh = sz * 0.6;
    leftRows.forEach(([k, v], i) => { text(ctx, k, L, y0 + i * lh, { size: sz, color: MUTED }); text(ctx, v, lv, y0 + i * lh, { size: sz, weight: k === t.due ? 700 : 400 }); });
    rightRows.forEach(([k, v], i) => { text(ctx, k, rl, y0 + i * lh, { size: sz, color: MUTED }); text(ctx, v, rv, y0 + i * lh, { size: sz, weight: k === t.vs ? 700 : 400 }); });
    const qrData = (inv.payment || 'transfer') === 'transfer' && (inv.currency || 'CZK') === 'CZK' ? spayd(inv, sup, tot.total) : '';
    y = y0 + Math.max(leftRows.length, rightRows.length) * lh + 4;

    // Položky
    const cols = vatPayer
      ? [{ k: 'desc', x: L, w: 74 }, { k: 'qty', x: 112, a: 'right' }, { k: 'unit', x: 114 }, { k: 'price', x: 146, a: 'right' }, { k: 'vatRate', x: 160, a: 'right' }, { k: 'total', x: R, a: 'right' }]
      : [{ k: 'desc', x: L, w: 96 }, { k: 'qty', x: 128, a: 'right' }, { k: 'unit', x: 130 }, { k: 'price', x: 162, a: 'right' }, { k: 'total', x: R, a: 'right' }];
    const head = (yy) => {
      box(ctx, L - 2, yy - 5, R - L + 4, 7.5, SOFT);
      cols.forEach((c) => text(ctx, c.k === 'total' ? (vatPayer ? t.base : t.total) : t[c.k], c.x, yy, { size: 8, weight: 700, color: MUTED, align: c.a || 'left' }));
      return yy + 8;
    };
    y = head(y + 3);
    const bottomLimit = 262;
    tot.lines.forEach((it) => {
      const descW = cols[0].w;
      const dl = wrap(ctx, it.desc || '', descW, 9.5);
      const hRow = Math.max(1, dl.length) * 4.7 + 2.6;
      if (y + hRow > bottomLimit) { ctx = newPage(); box(ctx, 0, 0, 210, 4, ACCENT); text(ctx, `${t.invoice} ${t.no} ${inv.number || ''}`, L, 16, { size: 10, weight: 700, color: MUTED }); y = head(26); }
      dl.forEach((s, i) => text(ctx, s, L, y + i * 4.7, { size: 9.5 }));
      const b = r2((Number(it.qty) || 0) * (Number(it.price) || 0));
      cols.slice(1).forEach((c) => {
        let v = '';
        if (c.k === 'qty') v = num(it.qty, lang);
        if (c.k === 'unit') v = it.unit || '';
        if (c.k === 'price') v = money(it.price, lang, cur);
        if (c.k === 'vatRate') v = `${Number(it.vat) || 0} %`;
        if (c.k === 'total') v = money(b, lang, cur);
        text(ctx, v, c.x, y, { size: 9.5, align: c.a || 'left', weight: c.k === 'total' ? 600 : 400 });
      });
      y += hRow;
      hline(ctx, L, R, y - 3.4, '#eceef1', 1.5);
    });

    // Součty
    const need = Math.max(vatPayer ? 22 + Object.keys(tot.byRate).length * 5 : 18, qrData ? 40 : 0);
    if (y + need > 272) { ctx = newPage(); box(ctx, 0, 0, 210, 4, ACCENT); y = 26; }
    y += 2;
    const yTot = y;
    if (qrData) {
      drawQr(ctx, qrData, L - 2, yTot - 2, 34);
      text(ctx, t.qr, L + 15, yTot + 35.5, { size: 7.5, color: MUTED, align: 'center' });
    }
    if (vatPayer) {
      text(ctx, t.recap, 112, y, { size: 8, weight: 700, color: MUTED });
      text(ctx, t.base, 160, y, { size: 8, weight: 700, color: MUTED, align: 'right' });
      text(ctx, t.vat, R, y, { size: 8, weight: 700, color: MUTED, align: 'right' });
      y += 5;
      Object.keys(tot.byRate).sort((a, b) => b - a).forEach((rate) => {
        const rr = tot.byRate[rate];
        text(ctx, `${rate} %`, 112, y, { size: 9 });
        text(ctx, money(rr.base, lang, cur), 160, y, { size: 9, align: 'right' });
        text(ctx, money(rr.vat, lang, cur), R, y, { size: 9, align: 'right' });
        y += 4.8;
      });
      y += 1;
    }
    box(ctx, 108, y, R - 108 + 2, 12, ACCENT);
    text(ctx, t.totalDue, 112, y + 8, { size: 10.5, weight: 700, color: '#fff' });
    text(ctx, money(tot.total, lang, cur), R - 2, y + 8.3, { size: 14, weight: 700, color: '#fff', align: 'right' });
    y += 20;
    if (qrData) y = Math.max(y, yTot + 42);

    // Poznámka
    const notes = [];
    if (!vatPayer) notes.push(t.notVat);
    if (inv.note) notes.push(...String(inv.note).split(/\n/));
    notes.forEach((n) => { wrap(ctx, n, R - L, 9).forEach((s) => { if (y < 272) { text(ctx, s, L, y, { size: 9, color: '#444b52' }); y += 4.6; } }); });

    // Patička na každé straně
    pages.forEach((c, i) => {
      const k = c.getContext('2d');
      hline(k, L, R, 277, LINE);
      const issuer = inv.issuer || sup.issuer;
      const left = [issuer ? `${t.issuedBy}: ${issuer}` : '', sup.email, sup.phone, sup.web].filter(Boolean).join('   ·   ');
      text(k, left, L, 282.5, { size: 8.5, color: INK });
      if (sup.footer) wrap(k, sup.footer, R - L - 20, 7.5).slice(0, 2).forEach((s, j) => text(k, s, L, 287.5 + j * 3.8, { size: 7.5, color: MUTED }));
      if (pages.length > 1) text(k, `${t.page} ${i + 1} ${t.of} ${pages.length}`, R, 282.5, { size: 8, color: MUTED, align: 'right' });
    });
    return { pages, totals: tot, qr: qrData };
  }

  /* ---------- PDF z obrázků stran ---------- */
  function b64ToBytes(b64) { const s = atob(b64); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; }
  function pdf(pages, title) {
    const enc = new TextEncoder();
    const chunks = [], offsets = [];
    let len = 0;
    const push = (x) => { const b = typeof x === 'string' ? enc.encode(x) : x; chunks.push(b); len += b.length; };
    const obj = (n, body) => { offsets[n] = len; push(`${n} 0 obj\n`); body(); push('\nendobj\n'); };
    push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
    const n = pages.length;
    const pageIds = pages.map((_, i) => 3 + i * 3);
    obj(1, () => push('<< /Type /Catalog /Pages 2 0 R >>'));
    obj(2, () => push(`<< /Type /Pages /Count ${n} /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] >>`));
    pages.forEach((c, i) => {
      const id = pageIds[i];
      const jpg = b64ToBytes(c.toDataURL('image/jpeg', 0.9).split(',')[1]);
      const content = `q 595.28 0 0 841.89 0 0 cm /Im${i} Do Q`;
      obj(id, () => push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595.28 841.89] /Resources << /XObject << /Im${i} ${id + 1} 0 R >> >> /Contents ${id + 2} 0 R >>`));
      obj(id + 1, () => { push(`<< /Type /XObject /Subtype /Image /Width ${c.width} /Height ${c.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpg.length} >>\nstream\n`); push(jpg); push('\nendstream'); });
      obj(id + 2, () => push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`));
    });
    const infoId = 3 + n * 3;
    const esc = (s) => String(s || '').replace(/[\\()]/g, '\\$&').replace(/[^\x20-\x7E]/g, '?');
    obj(infoId, () => push(`<< /Title (${esc(title)}) /Producer (Lyvus OS) >>`));
    const xref = len;
    let x = `xref\n0 ${infoId + 1}\n0000000000 65535 f \n`;
    for (let i = 1; i <= infoId; i++) x += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
    push(x);
    push(`trailer\n<< /Size ${infoId + 1} /Root 1 0 R /Info ${infoId} 0 R >>\nstartxref\n${xref}\n%%EOF`);
    return new Blob(chunks, { type: 'application/pdf' });
  }

  g.LyvusInvoice = { T, render, pdf, totals, czIban, ibanPretty, spayd, money, dateTxt };
})(window);
