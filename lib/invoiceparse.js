// Rozpoznání údajů z textu faktury (import PDF ve Fakturaci): kdo vydal, číslo, data, částka, odběratel.
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[đĐ]/g, 'd').toLowerCase();
const flat = (s) => norm(s).replace(/[^a-z0-9]+/g, '');

// vestavěné identifikátory (doplňují údaje dodavatelů z aplikace)
const BUILTIN = {
  'lyvus-marketing': { ico: '01977750', names: ['lyvus marketing'] },
  'lyvus-properties': { ico: '19172699', names: ['lyvus properties'] },
  'manh-duc-nguyen': { ico: '17124280', names: ['manh duc nguyen', 'nguyen manh duc'] },
};
const DOD = /dodavatel|supplier|prodavajici|vystavil|vystavitel|lieferant|verkaufer|poskytovatel|pronajimatel|seller|zhotovitel|rechnungssteller/g;
const ODB = /odberatel|customer|kupujici|billto|abnehmer|najemce|prijemce|buyer|objednatel|rechnungsempfanger|kunde|klient/g;

function positions(re, s) { const out = []; let m; re.lastIndex = 0; while ((m = re.exec(s)) && out.length < 50) out.push(m.index); return out; }

/** Kdo fakturu vydal: suppliers = [{id, name, ico, dic}] */
function detectSupplier(text, suppliers) {
  const f = flat(text);
  const dod = positions(DOD, f), odb = positions(ODB, f);
  const cands = [];
  for (const s of suppliers) {
    const b = BUILTIN[s.id] || {};
    const keys = [];
    const ico = String(s.ico || b.ico || '').replace(/\D/g, '');
    if (ico.length >= 6) keys.push(ico);
    const dic = flat(s.dic || '');
    if (dic.length >= 8) keys.push(dic);
    const nm = flat(String(s.name || '').replace(/,?\s*(s\.\s?r\.\s?o\.|spol\.\s*s\s*r\.\s*o\.|a\.\s?s\.)\s*$/i, ''));
    if (nm.length >= 6) keys.push(nm);
    (b.names || []).forEach((x) => keys.push(flat(x)));
    let pos = -1;
    for (const k of keys) { const p = f.indexOf(k); if (p >= 0 && (pos < 0 || p < pos)) pos = p; }
    if (pos >= 0) cands.push({ id: s.id, pos });
  }
  if (!cands.length) return { id: '', how: 'nenalezen' };
  // sekce dokladu: komu patří pozice (nejbližší předchozí štítek Dodavatel / Odběratel)
  const sectionOf = (p) => {
    const d = Math.max(-1, ...dod.filter((x) => x <= p)), o = Math.max(-1, ...odb.filter((x) => x <= p));
    if (d < 0 && o < 0) return '';
    return d > o ? 'dod' : 'odb';
  };
  const inDod = cands.filter((c) => sectionOf(c.pos) === 'dod');
  if (inDod.length) return { id: inDod.sort((a, b) => a.pos - b.pos)[0].id, how: 'v části Dodavatel' };
  const notOdb = cands.filter((c) => sectionOf(c.pos) !== 'odb');
  if (notOdb.length) return { id: notOdb.sort((a, b) => a.pos - b.pos)[0].id, how: 'na faktuře' };
  return { id: cands.sort((a, b) => a.pos - b.pos)[0].id, how: 'pozor – uveden jako odběratel', asCustomer: true };
}

const DATE = /(\d{1,2})\s*\.\s*(\d{1,2})\s*\.\s*(\d{4})|(\d{4})-(\d{2})-(\d{2})|(\d{1,2})\/(\d{1,2})\/(\d{4})/;
function dateAfter(text, labelRe) {
  const t = String(text);
  const re = new RegExp(labelRe.source, 'gi');
  let m;
  while ((m = re.exec(t))) {
    const seg = t.slice(m.index + m[0].length, m.index + m[0].length + 60);
    const d = DATE.exec(seg);
    if (d) {
      let y, mo, da;
      if (d[3]) [da, mo, y] = [d[1], d[2], d[3]]; else if (d[4]) [y, mo, da] = [d[4], d[5], d[6]]; else [da, mo, y] = [d[7], d[8], d[9]];
      if (Number(mo) >= 1 && Number(mo) <= 12 && Number(da) >= 1 && Number(da) <= 31) return `${y}-${String(mo).padStart(2, '0')}-${String(da).padStart(2, '0')}`;
    }
  }
  return '';
}
function amountAfter(text, labelRe) {
  const t = String(text);
  const re = new RegExp(labelRe.source, 'gi');
  let m;
  while ((m = re.exec(t))) {
    const seg = t.slice(m.index + m[0].length, m.index + m[0].length + 80);
    const a = /(-?\d{1,3}(?:[  .,']\d{3})+(?:[,.]\d{1,2})?|-?\d+(?:[,.]\d{1,2})?)\s*(kč|czk|eur|€|,-)?/i.exec(seg);
    if (!a) continue;
    let s = a[1].replace(/[  ']/g, '');
    const dec = /[,.](\d{1,2})$/.exec(s);
    s = dec ? s.slice(0, -dec[1].length - 1).replace(/[.,]/g, '') + '.' + dec[1] : s.replace(/[.,]/g, '');
    const v = Number(s);
    if (!isFinite(v) || v === 0) continue;
    const around = `${seg.slice(0, a.index)} ${a[2] || ''} ${seg.slice(a.index, a.index + 30)}`;
    return { value: v, cur: /eur|€/i.test(around) ? 'EUR' : 'CZK' };
  }
  return null;
}

/** Údaje z textu faktury (text s řádky – nejlépe „smart“ text z pdfread) */
function parseInvoice(text, suppliers) {
  const raw = String(text || '').replace(/\r/g, '');
  const t = raw.replace(/\s+/g, ' ');
  const sup = detectSupplier(t, suppliers || []);
  let number = '';
  const n1 = /(?:číslo|cislo)\s+(?:faktury|dokladu|daňového dokladu)\s*:?\s*([A-Z0-9][A-Z0-9\-\/]{2,24})/i.exec(t)
    || /(?:faktura|daňový doklad|danovy doklad|invoice|rechnung|zálohová faktura)\s*[-–:]?\s*(?:č\.|c\.|číslo|no\.?|nr\.?|number|#)\s*:?\s*([A-Z0-9][A-Z0-9\-\/]{2,24})/i.exec(t)
    || /(?:invoice|rechnung)\s*(?:no\.?|nr\.?|number|#)?\s*:?\s*([A-Z]{0,4}[\-\/]?\d[\dA-Z\-\/]{2,24})/i.exec(t)
    || /(?:faktura|daňový doklad|danovy doklad)\s*[-–:]?\s*(\d[\dA-Z\-\/]{2,24})/i.exec(t);
  if (n1) number = n1[1].replace(/[\-\/]+$/, '');
  const vs = (/variabiln\S*\s+symbol\s*:?\s*(\d{1,10})/i.exec(t) || /\bVS\s*:?\s*(\d{1,10})\b/.exec(t) || [])[1] || '';
  if (!number && vs) number = vs;
  const issueDate = dateAfter(t, /datum vystavení|datum vystaveni|vystaveno|datum dokladu|date of issue|issue date|invoice date|rechnungsdatum|ausstellungsdatum/);
  const dueDate = dateAfter(t, /datum splatnosti|splatnost|due date|payment due|fällig|zahlbar bis/);
  const taxDate = dateAfter(t, /duzp|zdanitelného plnění|zdanitelneho plneni|datum plnění|datum plneni|leistungsdatum|tax point/);
  const total = amountAfter(t, /celkem k úhradě|celkem k uhrade|k úhradě|k uhrade|částka k úhradě|zbývá uhradit|celkem s dph|celkem včetně dph|total due|amount due|total amount|zu zahlen|gesamtbetrag|endbetrag/)
    || amountAfter(t, /celkem|total|summe/);
  // odběratel: první řádek za štítkem + IČO/DIČ v jeho části
  const customer = { name: '', ico: '', dic: '' };
  const om = /(odběratel|odberatel|customer|kupující|kupujici|bill to|abnehmer|nájemce|najemce|objednatel)[ \t]*:?[ \t]*/i.exec(raw);
  if (om) {
    const seg = raw.slice(om.index + om[0].length, om.index + om[0].length + 300);
    const lines = seg.split('\n').map((x) => x.trim()).filter(Boolean);
    const first = (lines[0] || '').split(/,\s*(?=IČ|IC\b|DIČ|DIC\b|VAT)|\s+(?:IČO?|IC|DIČ|DIC)\s*:?\s*\d|\s+(?:Issue date|Datum|Splatnost|Due date)\b/i)[0];
    customer.name = first.replace(/[:,;]+$/, '').trim().slice(0, 80);
    const ico = /IČO?\s*:?\s*(\d{8})|\bIC\s*:?\s*(\d{8})/i.exec(seg);
    if (ico) customer.ico = ico[1] || ico[2];
    const dic = /DIČ\s*:?\s*([A-Z]{2}\d{8,10})|\bDIC\s*:?\s*([A-Z]{2}\d{8,10})|VAT\s*(?:ID|No\.?)?\s*:?\s*([A-Z]{2}[0-9A-Z]{8,12})/i.exec(seg);
    if (dic) customer.dic = dic[1] || dic[2] || dic[3];
  }
  return { supplierId: sup.id, supplierHow: sup.how, asCustomer: !!sup.asCustomer, number, vs, issueDate, taxDate, dueDate,
    total: total ? total.value : 0, currency: total ? total.cur : 'CZK', customer };
}

module.exports = { parseInvoice, detectSupplier };
