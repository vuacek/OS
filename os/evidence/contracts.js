'use strict';
/* Smlouvy (vyplnění Word šablony), připomenutí prodloužení a nastavení. Navazuje na app.js. */

/* ================= Výchozí nastavení ================= */
const DEFAULT_TEMPLATE_URL = 'templates/smlouva-sidlo.docx';
const DEFAULT_TEMPLATE_NAME = '123Sidla.cz – Smlouva + GDPR (původní)';

const DEFAULT_REMINDER_SUBJECT = 'Připomenutí: konec smlouvy o virtuálním sídle – {{nazev}}';
const DEFAULT_REMINDER_TEXT = `Dobrý den,

dovolujeme si Vás upozornit, že smlouva o poskytování služby virtuálního sídla na adrese {{adresaSidla}} pro {{nazev}} (IČO {{ico}}) končí dne {{smlouvaDo}}.

Pokud máte zájem o prodloužení, stačí odpovědět na tento e-mail a připravíme Vám novou smlouvu. Aktuální ceny (vč. DPH):
{{cenik}}

Pokud smlouvu prodlužovat nechcete, prosíme o včasné podání návrhu na změnu sídla v obchodním rejstříku, nejpozději ke dni skončení smlouvy.

Děkujeme a těšíme se na další spolupráci.

{{podpis}}`;

const DEFAULT_CONTRACT_SUBJECT = 'Smlouva o poskytování služby virtuálního sídla – {{nazev}}';
const DEFAULT_CONTRACT_TEXT = `Dobrý den,

v příloze Vám zasíláme smlouvu o poskytování služby virtuálního sídla na adrese {{adresaSidla}}.

Délka smlouvy: {{delka}} (do {{smlouvaDo}})
Cena: {{cenaMesic}} / měsíc vč. DPH, celkem {{cenaCelkem}} vč. DPH

Prosíme o kontrolu uvedených údajů. Pokud je vše v pořádku, dejte nám prosím vědět odpovědí na tento e-mail.

{{podpis}}`;

const DEFAULT_SETTINGS = {
  adresaSidla: 'Václavské náměstí 782/22, 110 00 Praha 1',
  cena12: 349,
  cena24: 299,
  cena36: 249,
  smlouvaEmailPredmet: DEFAULT_CONTRACT_SUBJECT,
  smlouvaEmailText: DEFAULT_CONTRACT_TEXT,
  pripomenutiPredmet: DEFAULT_REMINDER_SUBJECT,
  pripomenutiText: DEFAULT_REMINDER_TEXT,
  podpisEmailu: 'S pozdravem\n123Sídla.cz\ninfo@123sidla.cz',
};
const LS_SETTINGS = 'evidence.settings.v2';
const LS_TEMPLATE = 'evidence.template.v1';
let settings = { ...DEFAULT_SETTINGS };

const authHeaders = (extra) => ({ ...(extra || {}), 'x-app-password': encodeURIComponent(state.pwd) });

/* ================= Nastavení – načtení a uložení ================= */
async function loadSettings() {
  if (state.mode === 'server') {
    try {
      const r = await fetch('api/settings', { headers: authHeaders() });
      if (r.ok) { const j = await r.json(); settings = { ...DEFAULT_SETTINGS, ...(j.settings || {}) }; return; }
    } catch { /* výchozí */ }
  }
  settings = { ...DEFAULT_SETTINGS, ...lsGet(LS_SETTINGS, {}) };
}

async function saveSettings(next) {
  if (state.mode === 'server') {
    const r = await fetch('api/settings', {
      method: 'PUT', headers: authHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify({ settings: next }),
    });
    if (!r.ok) throw new Error('uložení selhalo (' + r.status + ')');
  } else {
    lsSet(LS_SETTINGS, next);
  }
  settings = { ...DEFAULT_SETTINGS, ...next };
}

/* ================= Šablona smlouvy (Word) ================= */
let templateCache = null; // { name, uploaded, buffer }

const b64ToBuf = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer;
function bufToB64(buf) {
  const u8 = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(bin);
}

async function getTemplate() {
  if (templateCache) return templateCache;
  let custom = null;
  if (state.mode === 'server') {
    try {
      const r = await fetch('api/template', { headers: authHeaders() });
      if (r.ok) custom = (await r.json()).template;
    } catch { /* výchozí */ }
  } else {
    custom = lsGet(LS_TEMPLATE, null);
  }
  if (custom && custom.data) {
    templateCache = { name: custom.name, uploaded: custom.uploaded, buffer: b64ToBuf(custom.data), custom: true };
  } else {
    const r = await fetch(DEFAULT_TEMPLATE_URL);
    if (!r.ok) throw new Error('Nepodařilo se načíst šablonu smlouvy.');
    templateCache = { name: DEFAULT_TEMPLATE_NAME, buffer: await r.arrayBuffer(), custom: false };
  }
  return templateCache;
}

async function saveTemplate(tpl) {
  if (state.mode === 'server') {
    const r = await fetch('api/template', {
      method: 'PUT', headers: authHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify({ template: tpl }),
    });
    if (!r.ok) {
      const j = await r.json().catch(() => ({}));
      throw new Error(j.error === 'too_large' ? 'Šablona je moc velká (max. cca 700 kB). Zmenšete obrázky v dokumentu.' : 'Uložení šablony selhalo.');
    }
  } else if (tpl) {
    lsSet(LS_TEMPLATE, tpl);
  } else {
    localStorage.removeItem(LS_TEMPLATE);
  }
  templateCache = null;
}

/* ================= Dialog nastavení ================= */
const sForm = $('#settingsForm');
const sDlg = $('#settingsDlg');

async function renderTemplateStatus() {
  const el = $('#tplStatus');
  el.textContent = 'Načítám šablonu…';
  try {
    const t = await getTemplate();
    const fields = await Docx.listPlaceholders(t.buffer);
    el.innerHTML = `Používá se: <strong>${esc(t.name)}</strong>${t.uploaded ? ` (nahráno ${fmtDate(t.uploaded.slice(0, 10))})` : ''}<br>
      <span class="muted">Pole v šabloně: ${fields.length ? fields.map((f) => `<code>{{${esc(f)}}}</code>`).join(' ') : 'žádná – údaje se nedoplní'}</span>`;
    $('#tplResetBtn').hidden = !t.custom;
  } catch (e) {
    el.textContent = 'Šablonu se nepodařilo načíst: ' + e.message;
  }
}

function openSettings() {
  Object.keys(DEFAULT_SETTINGS).forEach((k) => { if (sForm[k]) sForm[k].value = settings[k] ?? ''; });
  sDlg.showModal();
  renderTemplateStatus();
  loadMailbox();
}

sForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const next = {};
  Object.keys(DEFAULT_SETTINGS).forEach((k) => {
    if (!sForm[k]) return;
    const v = sForm[k].value;
    next[k] = typeof DEFAULT_SETTINGS[k] === 'number' ? (v === '' ? '' : Number(v)) : v;
  });
  try {
    await saveSettings(next);
    if (mailboxDirty) await saveMailbox();
    sDlg.close();
    toast('Nastavení uloženo');
  } catch (err) { toast(err.message, true); }
});
$('#resetTemplatesBtn').addEventListener('click', () => {
  sForm.pripomenutiPredmet.value = DEFAULT_REMINDER_SUBJECT;
  sForm.pripomenutiText.value = DEFAULT_REMINDER_TEXT;
  sForm.smlouvaEmailPredmet.value = DEFAULT_CONTRACT_SUBJECT;
  sForm.smlouvaEmailText.value = DEFAULT_CONTRACT_TEXT;
  toast('Výchozí text vložen – potvrďte tlačítkem Uložit nastavení.');
});
sDlg.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) sDlg.close(); });

$('#tplDownloadBtn').addEventListener('click', async () => {
  try {
    const t = await getTemplate();
    download('sablona-smlouvy.docx', t.buffer, Docx.MIME);
  } catch (e) { toast(e.message, true); }
});
$('#tplUploadBtn').addEventListener('click', () => $('#tplFile').click());
$('#tplFile').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    const buf = await f.arrayBuffer();
    const fields = await Docx.listPlaceholders(buf); // zároveň ověří, že jde o platný .docx
    if (!fields.length && !confirm('V šabloně nejsou žádná pole {{…}}, údaje klienta se do ní nedoplní. Přesto nahrát?')) return;
    await saveTemplate({ name: f.name, uploaded: new Date().toISOString(), data: bufToB64(buf) });
    toast('Šablona nahrána');
    renderTemplateStatus();
  } catch (err) { toast(err.message, true); }
});
$('#tplResetBtn').addEventListener('click', async () => {
  if (!confirm('Vrátit původní šablonu smlouvy? Nahraná šablona se smaže.')) return;
  try { await saveTemplate(null); toast('Vrácena původní šablona'); renderTemplateStatus(); } catch (err) { toast(err.message, true); }
});

/* ================= Pomocné ================= */
const czk = (n) => (n === '' || n == null || isNaN(n)) ? '' : `${new Intl.NumberFormat('cs-CZ').format(Math.round(n))},- Kč`;
function plMonths(n) { n = Number(n); return n === 1 ? 'měsíc' : n >= 2 && n <= 4 ? 'měsíce' : 'měsíců'; }
const minusDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1);
const plusDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1);

/** {{klic}} → hodnota; {{klic?}} s prázdnou hodnotou vynechá řádek. Pro e-maily. */
function fillTemplate(tpl, vals, blank = '…') {
  const out = [];
  for (const line of String(tpl || '').split('\n')) {
    let drop = false;
    const l = line.replace(/\{\{\s*(\w+)(\?)?\s*\}\}/g, (m, k, opt) => {
      const v = vals[k];
      if (v === undefined || v === null || String(v).trim() === '') { if (opt) drop = true; return opt ? '' : blank; }
      return String(v);
    });
    if (!drop) out.push(l.replace(/\s+$/, ''));
  }
  return out.join('\n');
}

const LEGAL_FORMS = [
  [/spol\.\s?s\s?r\.\s?o\.|s\.\s?r\.\s?o\./i, 'společnost s ručením omezeným', 'jednatel'],
  [/a\.\s?s\.$|a\.\s?s\.\s/i, 'akciová společnost', 'člen představenstva'],
  [/\bSE$/, 'evropská společnost', 'člen představenstva'],
  [/v\.\s?o\.\s?s\./i, 'veřejná obchodní společnost', 'společník'],
  [/k\.\s?s\./i, 'komanditní společnost', 'komplementář'],
  [/z\.\s?s\./i, 'spolek', 'předseda'],
  [/z\.\s?ú\./i, 'ústav', 'ředitel'],
  [/družstvo/i, 'družstvo', 'člen představenstva'],
];
function guessLegalForm(name) {
  const n = String(name || '').trim();
  const hit = LEGAL_FORMS.find(([re]) => re.test(n));
  return hit ? { forma: hit[1], funkce: hit[2] } : { forma: '', funkce: '' };
}

/* ================= Připomenutí prodloužení ================= */
function cenikText() {
  return [12, 24, 36].filter((m) => settings['cena' + m]).map((m) => `– ${m} měsíců: ${settings['cena' + m]} Kč / měsíc`).join('\n');
}

function reminderMailto(c) {
  const vals = {
    ...c, adresaSidla: settings.adresaSidla,
    smlouvaOd: fmtDate(c.smlouvaOd), smlouvaDo: fmtDate(c.smlouvaDo),
    cenik: cenikText(), podpis: settings.podpisEmailu,
  };
  const subject = fillTemplate(settings.pripomenutiPredmet, vals, '').trim();
  const body = fillTemplate(settings.pripomenutiText, vals);
  return `mailto:${encodeURIComponent(c.email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

function openMail(url) {
  const a = document.createElement('a');
  a.href = url;
  a.click();
}

$('#remindBtn').addEventListener('click', async () => {
  const c = formData();
  if (!c.email) { toast('Klient nemá vyplněný e-mail.', true); form.email.focus(); return; }
  if (!c.smlouvaDo) { toast('Vyplňte datum „Smlouva do“.', true); form.smlouvaDo.focus(); return; }
  openMail(reminderMailto(c));
  form.pripomenuto.value = toISO(today());
  if (state.editingId) await saveCardFromForm(false);
  else toast('E-mail otevřen. Kartu nezapomeňte uložit.');
});

async function remindFromList(id) {
  const c = state.clients.find((x) => x.id === id);
  if (!c) return;
  if (!c.email) { toast(`${c.nazev}: chybí e-mail – doplňte ho v kartě.`, true); openForm(id); return; }
  openMail(reminderMailto(c));
  const day = toISO(today());
  const ok = await commit((list) => list.map((x) => (x.id === id ? { ...x, pripomenuto: day } : x)));
  if (ok) { renderTable(); toast(`Připomenutí pro ${c.nazev} otevřeno v e-mailu`); }
}

/* ================= ARES v kartě ================= */
$('#aresBtn').addEventListener('click', async () => {
  const ico = form.ico.value.replace(/\D/g, '');
  if (ico.length !== 8) { toast('Zadejte platné osmimístné IČO.', true); form.ico.focus(); return; }
  if (state.mode !== 'server') { toast('Načtení z ARES funguje až v nasazené aplikaci (na Vercelu).', true); return; }
  const btn = $('#aresBtn');
  btn.disabled = true;
  try {
    const r = await fetch('api/ares?ico=' + ico, { headers: authHeaders() });
    const j = await r.json();
    if (j.notFound) { toast('IČO nebylo v ARES nalezeno.', true); return; }
    if (j.error || !j.nazev) { toast('ARES teď neodpovídá, zkuste to později.', true); return; }
    form.ico.value = ico;
    form.nazev.value = j.nazev;
    if (j.sidlo) form.sidlo.value = j.sidlo;
    if (j.jednatele && j.jednatele.length) form.jednatel.value = j.jednatele.join(', ');
    toast('Doplněno z ARES – zkontrolujte a uložte.');
  } catch { toast('ARES teď neodpovídá, zkuste to později.', true); } finally { btn.disabled = false; }
});

/* ================= Smlouva ================= */
const cForm = $('#contractForm');
const cDlg = $('#contractDlg');
let contractPriceTouched = false;

function nextContractNumber() {
  const y = new Date().getFullYear();
  let max = 0;
  state.clients.forEach((c) => {
    const m = String(c.cisloSmlouvy || '').match(new RegExp(`^${y}/(\\d+)$`));
    if (m) max = Math.max(max, Number(m[1]));
  });
  return `${y}/${String(max + 1).padStart(3, '0')}`;
}

function contractMonths() {
  const v = cForm.delkaVolba.value;
  return v === 'jina' ? parseInt(cForm.delkaJina.value, 10) || 0 : Number(v);
}

function recalcContract(changed) {
  const months = contractMonths();
  const od = parseISO(cForm.od.value);
  if (changed !== 'do' && od && months > 0) cForm.do.value = toISO(minusDay(addMonths(od, months)));
  if (changed === 'delka' && !contractPriceTouched && settings['cena' + months]) cForm.cenaMesic.value = settings['cena' + months];
  const price = parseFloat(cForm.cenaMesic.value);
  cForm.cenaCelkem.value = !isNaN(price) && months > 0 ? czk(price * months) : '';
}

async function openContract() {
  const c = formData();
  if (!c.nazev) { toast('Nejdřív vyplňte název / jméno klienta.', true); form.nazev.focus(); return; }

  const missing = [['IČO', c.ico], ['sídlo', c.sidlo], ['jednatel', c.jednatel], ['e-mail', c.email], ['telefon', c.telefon]].filter(([, v]) => !v).map(([k]) => k);
  $('#contractClient').innerHTML = `
    <strong>${esc(c.nazev)}</strong>${c.ico ? `, IČO ${esc(c.ico)}` : ''}<br>
    <span class="muted">${esc(c.sidlo || 'sídlo nevyplněno')} · ${esc(c.jednatel || 'jednatel nevyplněn')} · ${esc(c.email || 'bez e-mailu')}${c.telefon ? ' · ' + esc(c.telefon) : ''}</span>
    ${missing.length ? `<div class="warn-line">Chybí: ${missing.join(', ')}. Ve smlouvě zůstanou podtržítka k ručnímu doplnění, nebo je nejdřív doplňte v kartě${c.ico && (missing.includes('sídlo') || missing.includes('jednatel')) ? ' (tlačítko „Načíst z ARES“)' : ''}.</div>` : ''}`;

  const t = today();
  cForm.reset();
  cForm.ulozit.checked = true;
  contractPriceTouched = false;
  const lf = guessLegalForm(c.nazev);
  cForm.pravniForma.value = lf.forma;
  cForm.funkce.value = lf.funkce;

  // Platná smlouva s číslem → znovu tatáž (např. po úpravě údajů). Jinak nová / prodloužení navazující na konec staré.
  const od0 = parseISO(c.smlouvaOd), do0 = parseISO(c.smlouvaDo);
  if (c.cisloSmlouvy && od0 && do0 && urgency(c.smlouvaDo) === 'ok') {
    let months = 0;
    for (let m = 1; m <= 120; m++) if (toISO(minusDay(addMonths(od0, m))) === c.smlouvaDo) { months = m; break; }
    cForm.cisloSmlouvy.value = c.cisloSmlouvy;
    cForm.od.value = c.smlouvaOd;
    if ([12, 24, 36].includes(months)) cForm.delkaVolba.value = String(months);
    else { cForm.delkaVolba.value = 'jina'; cForm.delkaJina.value = months || ''; }
    cForm.do.value = c.smlouvaDo;
    if (c.cena && c.obdobiCeny === 'měsíčně') { cForm.cenaMesic.value = c.cena; contractPriceTouched = true; }
    recalcContract(months ? 'cena' : 'do');
  } else {
    cForm.cisloSmlouvy.value = nextContractNumber();
    cForm.od.value = toISO(do0 && do0 >= addMonths(t, -1) ? plusDay(do0) : t);
    cForm.delkaVolba.value = '36';
    cForm.cenaMesic.value = settings.cena36 || '';
    recalcContract('delka');
  }
  $('#jinaDelkaWrap').hidden = cForm.delkaVolba.value !== 'jina';
  cDlg.showModal();

  $('#templateInfo').textContent = '';
  getTemplate().then((tpl) => { $('#templateInfo').textContent = `Šablona: ${tpl.name} (změníte v Data → Nastavení).`; })
    .catch((e) => { $('#templateInfo').textContent = e.message; });
}

function contractValues() {
  const c = formData();
  const months = contractMonths();
  const price = parseFloat(cForm.cenaMesic.value);
  return {
    nazev: c.nazev, ico: c.ico, sidlo: c.sidlo, jednatel: c.jednatel, email: c.email, telefon: c.telefon,
    pravniForma: cForm.pravniForma.value.trim(),
    funkce: cForm.funkce.value.trim(),
    cisloSmlouvy: cForm.cisloSmlouvy.value.trim(),
    smlouvaOd: fmtDate(cForm.od.value),
    smlouvaDo: fmtDate(cForm.do.value),
    delka: months > 0 ? `${months} ${plMonths(months)}` : '',
    cenaMesic: isNaN(price) ? '' : czk(price),
    cenaCelkem: !isNaN(price) && months > 0 ? czk(price * months) : '',
    datum: fmtDate(toISO(today())),
  };
}

function validContract() {
  if (!cForm.od.value || !cForm.do.value) { toast('Vyplňte datum od a do.', true); return false; }
  if (cForm.do.value < cForm.od.value) { toast('Datum „do“ je dřív než „od“.', true); return false; }
  if (cForm.delkaVolba.value === 'jina' && !contractMonths()) { toast('Zadejte počet měsíců.', true); return false; }
  return true;
}

function fileBaseName(v) {
  const name = String(v.nazev || 'klient').normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^\w.-]+/g, '_').replace(/_+/g, '_').replace(/^[_.]+|[_.]+$/g, '');
  return `123Sidla.cz_Smlouva_GDPR_${name}`;
}

/** Po vytvoření smlouvy zapíše údaje do karty a uloží ji. */
async function applyContractToCard() {
  if (!cForm.ulozit.checked) return;
  form.cisloSmlouvy.value = cForm.cisloSmlouvy.value.trim();
  form.smlouvaOd.value = cForm.od.value;
  form.smlouvaDo.value = cForm.do.value;
  if (cForm.cenaMesic.value) { form.cena.value = cForm.cenaMesic.value; form.obdobiCeny.value = 'měsíčně'; }
  if (form.stav.value === 'Poptávka') form.stav.value = 'Klient';
  form.pripomenuto.value = '';
  await saveCardFromForm(false);
}

async function buildContract() {
  const tpl = await getTemplate();
  return Docx.fillDocx(tpl.buffer, contractValues());
}

// Word
cForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!validContract()) return;
  const btn = cForm.querySelector('button[type=submit]');
  btn.disabled = true;
  try {
    const { blob } = await buildContract();
    download(fileBaseName(contractValues()) + '.docx', blob, Docx.MIME);
    await applyContractToCard();
    cDlg.close();
    toast('Smlouva stažena (Word).');
  } catch (err) {
    toast('Smlouvu se nepodařilo vytvořit: ' + err.message, true);
  } finally { btn.disabled = false; }
});

// Náhled / tisk / PDF
$('#contractPrintBtn').addEventListener('click', async () => {
  if (!validContract()) return;
  const w = window.open('', '_blank'); // otevřít hned po kliknutí, jinak ho prohlížeč zablokuje
  if (!w) { toast('Prohlížeč zablokoval nové okno – povolte vyskakovací okna pro tuto stránku.', true); return; }
  w.document.write('<p style="font-family:sans-serif;padding:20px">Připravuji smlouvu…</p>');
  try {
    const { files } = await buildContract();
    const { header, body } = Docx.docxToHtml(files);
    const title = fileBaseName(contractValues());
    w.document.open();
    w.document.write(`<!DOCTYPE html><html lang="cs"><head><meta charset="utf-8"><title>${esc(title)}</title><style>
      @page { size: A4; margin: 2.2cm 2.54cm 2.3cm;
        @bottom-left { content: "Stránka " counter(page) " z " counter(pages); font: 9pt Calibri, Carlito, "Helvetica Neue", Arial, sans-serif; color: #888; } }
      body { font-family: Calibri, Carlito, "Helvetica Neue", Arial, sans-serif; font-size: 12pt; line-height: 1.3; color: #000; margin: 0; }
      .doc p { margin: 0; }
      .doc p.li { padding-left: 1.6em; text-indent: -1em; }
      .doc p.li::before { content: "•"; display: inline-block; width: 1em; text-indent: 0; }
      .hdr { margin-bottom: 4pt; }
      .pb { break-after: page; }
      .tbl { border-collapse: collapse; width: 100%; } .tbl td { vertical-align: top; padding: 2pt 4pt; }
      .bar { position: sticky; top: 0; background: #eef4f7; border-bottom: 1px solid #ddd; padding: 10px; text-align: center; font-family: sans-serif; z-index: 2; }
      .bar button { font-size: 14px; padding: 8px 18px; border-radius: 8px; border: 0; background: #4D7F98; color: #fff; cursor: pointer; }
      .bar span { color: #555; font-size: 13px; margin-left: 12px; }
      @media print { .bar { display: none; } }
      @media screen { body { background: #e9e9ee; } .sheet { background: #fff; width: 21cm; box-sizing: border-box; padding: 2.2cm 2.54cm; margin: 24px auto; box-shadow: 0 2px 12px rgba(0,0,0,.12); } }
    </style></head><body>
      <div class="bar"><button onclick="window.print()">Tisk / Uložit jako PDF</button><span>V tiskovém okně zvolte „Uložit jako PDF“.</span></div>
      <div class="sheet"><div class="hdr">${header}</div><div class="doc">${body}</div></div>
    </body></html>`);
    w.document.close();
    await applyContractToCard();
    cDlg.close();
  } catch (err) {
    w.close();
    toast('Smlouvu se nepodařilo vytvořit: ' + err.message, true);
  }
});

$('#contractBtn').addEventListener('click', openContract);
cForm.delkaVolba.addEventListener('change', () => {
  $('#jinaDelkaWrap').hidden = cForm.delkaVolba.value !== 'jina';
  recalcContract('delka');
});
cForm.delkaJina.addEventListener('input', () => recalcContract('delka'));
cForm.od.addEventListener('change', () => recalcContract('od'));
cForm.do.addEventListener('change', () => recalcContract('do'));
cForm.cenaMesic.addEventListener('input', () => { contractPriceTouched = true; recalcContract('cena'); });
cDlg.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) cDlg.close(); });

/* ================= Odeslání smlouvy e-mailem ================= */
const sendDlg = $('#sendDlg');
const sendForm = $('#sendForm');
let pendingSend = null; // { blob, filename }
let smtpStatus = null;  // { configured, from }

async function getSmtpStatus() {
  if (state.mode !== 'server') return { configured: false };
  if (smtpStatus) return smtpStatus;
  try {
    const r = await fetch('api/send-mail', { headers: authHeaders() });
    smtpStatus = r.ok ? await r.json() : { configured: false };
  } catch { smtpStatus = { configured: false }; }
  return smtpStatus;
}

$('#contractSendBtn').addEventListener('click', async () => {
  if (!validContract()) return;
  const btn = $('#contractSendBtn');
  btn.disabled = true;
  try {
    const vals = contractValues();
    const { blob } = await buildContract();
    pendingSend = { blob, filename: fileBaseName(vals) + '.docx' };
    await applyContractToCard();
    cDlg.close();

    const mailVals = { ...vals, adresaSidla: settings.adresaSidla, podpis: settings.podpisEmailu };
    sendForm.to.value = vals.email || '';
    sendForm.subject.value = fillTemplate(settings.smlouvaEmailPredmet, mailVals, '').trim();
    sendForm.text.value = fillTemplate(settings.smlouvaEmailText, mailVals);
    sendForm.copyToMe.checked = true;
    $('#sendAttach').innerHTML = `📎 ${esc(pendingSend.filename)} <span class="muted">(${Math.round(blob.size / 1024)} kB)</span>`;
    $('#sendFrom').textContent = '';
    $('#sendSubmit').textContent = 'Odeslat';
    sendDlg.showModal();
    if (!sendForm.to.value) sendForm.to.focus();

    const st = await getSmtpStatus();
    if (st.configured) {
      $('#sendFrom').textContent = `Odešle se z adresy ${st.from}.`;
    } else {
      $('#sendSubmit').textContent = 'Stáhnout a otevřít e-mail';
      $('#sendFrom').innerHTML = state.mode === 'server'
        ? 'Přímé odesílání není nastavené – doplňte schránku v Data → Nastavení. Smlouva se stáhne a otevře se váš e-mailový program, soubor do něj jen přetáhnete.'
        : 'V lokálním režimu se smlouva stáhne a otevře se váš e-mailový program, soubor do něj jen přetáhnete.';
    }
  } catch (err) {
    toast('Smlouvu se nepodařilo vytvořit: ' + err.message, true);
  } finally { btn.disabled = false; }
});

async function markContractSent() {
  form.smlouvaOdeslana.value = toISO(today());
  if (state.editingId) await saveCardFromForm(false);
}

sendForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!pendingSend) return;
  const to = sendForm.to.value.trim();
  const st = await getSmtpStatus();

  if (!st.configured) {
    download(pendingSend.filename, pendingSend.blob, Docx.MIME);
    openMail(`mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(sendForm.subject.value)}&body=${encodeURIComponent(sendForm.text.value)}`);
    sendDlg.close();
    await markContractSent();
    toast('Smlouva stažena a e-mail otevřen – přetáhněte do něj stažený soubor.');
    return;
  }

  const btn = $('#sendSubmit');
  btn.disabled = true;
  btn.textContent = 'Odesílám…';
  try {
    const data = bufToB64(await pendingSend.blob.arrayBuffer());
    const r = await fetch('api/send-mail', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        to, subject: sendForm.subject.value, text: sendForm.text.value, copyToMe: sendForm.copyToMe.checked,
        attachments: [{ filename: pendingSend.filename, contentType: Docx.MIME, data }],
      }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.message || j.error || r.status);
    sendDlg.close();
    await markContractSent();
    toast(`Smlouva odeslána na ${to}`);
    pendingSend = null;
  } catch (err) {
    toast('Odeslání se nezdařilo: ' + err.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Odeslat';
  }
});
sendDlg.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) sendDlg.close(); });

/* ================= E-mailová schránka (Nastavení) ================= */
const MB_PRESETS = {
  gmail: { imap: 'imap.gmail.com', smtp: 'smtp.gmail.com', hint: 'U Gmailu použijte heslo aplikace: účet Google → Zabezpečení → Hesla aplikací (16 znaků, bez mezer). Běžné heslo nefunguje.' },
  seznam: { imap: 'imap.seznam.cz', smtp: 'smtp.seznam.cz', hint: 'Seznam: běžné heslo ke schránce. Máte-li zapnuté dvoufázové ověření, vytvořte si v nastavení Seznamu heslo pro aplikaci.' },
  vlastni: { imap: '', smtp: '', hint: 'Servery najdete v nápovědě svého poskytovatele (hledejte „IMAP server“ a „SMTP server“).' },
};
const MB_FIELDS = ['mbFromName', 'mbUser', 'mbPass', 'mbImapHost', 'mbImapPort', 'mbSmtpHost', 'mbSmtpPort'];
let mailboxDirty = false;
let mailboxInfo = null;

function mbHint(text) { $('#mbHint').textContent = text || ''; }

async function loadMailbox() {
  mailboxDirty = false;
  $('#mbResult').hidden = true;
  MB_FIELDS.forEach((k) => { sForm[k].value = ''; });
  $('#mbPreset').value = '';
  const set = $('#mailboxSet');
  if (state.mode !== 'server') {
    set.querySelectorAll('input, select, button').forEach((el) => { el.disabled = true; });
    mbHint('Schránku nastavíte až v nasazené aplikaci (v lokálním režimu to nejde).');
    return;
  }
  set.querySelectorAll('input, select, button').forEach((el) => { el.disabled = false; });
  try {
    const r = await fetch('api/mail-settings', { headers: authHeaders() });
    if (!r.ok) throw new Error(r.status);
    const j = await r.json();
    mailboxInfo = j;
    sForm.mbFromName.value = j.fromName || '';
    sForm.mbUser.value = j.user || '';
    sForm.mbImapHost.value = j.imapHost || '';
    sForm.mbImapPort.value = j.imapPort || '';
    sForm.mbSmtpHost.value = j.smtpHost || '';
    sForm.mbSmtpPort.value = j.smtpPort || '';
    if (/gmail/.test(j.imapHost)) $('#mbPreset').value = 'gmail';
    else if (/seznam/.test(j.imapHost)) $('#mbPreset').value = 'seznam';
    else if (j.imapHost) $('#mbPreset').value = 'vlastni';
    sForm.mbPass.placeholder = j.hasPassword ? 'uloženo – vyplňte jen při změně' : 'zadejte heslo';
    if (j.passwordBroken) mbHint('Uložené heslo nejde přečíst (změnilo se heslo do aplikace). Zadejte heslo ke schránce znovu.');
    else if (j.envFallback) mbHint(`Zatím se používají údaje z Vercelu (${j.effective.user}). Vyplněním polí je přepíšete.`);
    else if (j.hasPassword) mbHint('Schránka je nastavená. Tlačítkem níže ověříte, že připojení funguje.');
    else mbHint('Vyberte poskytovatele, vyplňte e-mail a heslo a otestujte připojení.');
  } catch {
    mbHint('Nastavení schránky se nepodařilo načíst.');
  }
}

$('#mbPreset').addEventListener('change', () => {
  const p = MB_PRESETS[$('#mbPreset').value];
  if (!p) return;
  sForm.mbImapHost.value = p.imap;
  sForm.mbSmtpHost.value = p.smtp;
  sForm.mbImapPort.value = p.imap ? '993' : sForm.mbImapPort.value;
  sForm.mbSmtpPort.value = p.smtp ? '465' : sForm.mbSmtpPort.value;
  mbHint(p.hint);
  mailboxDirty = true;
});
MB_FIELDS.forEach((k) => sForm[k].addEventListener('input', () => {
  mailboxDirty = true;
  if (k === 'mbImapHost' && !sForm.mbSmtpHost.dataset.touched) {
    const h = sForm.mbImapHost.value.trim();
    if (h.startsWith('imap.')) sForm.mbSmtpHost.value = 'smtp.' + h.slice(5);
  }
  if (k === 'mbSmtpHost') sForm.mbSmtpHost.dataset.touched = '1';
}));

async function saveMailbox() {
  if (state.mode !== 'server') return;
  const body = {
    fromName: sForm.mbFromName.value, user: sForm.mbUser.value, pass: sForm.mbPass.value,
    imapHost: sForm.mbImapHost.value, imapPort: sForm.mbImapPort.value,
    smtpHost: sForm.mbSmtpHost.value, smtpPort: sForm.mbSmtpPort.value,
  };
  const r = await fetch('api/mail-settings', {
    method: 'PUT', headers: authHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error('Uložení schránky selhalo (' + r.status + ')');
  mailboxDirty = false;
  smtpStatus = null; // znovu načíst stav odesílání
  sForm.mbPass.value = '';
}

$('#mbTestBtn').addEventListener('click', async () => {
  const btn = $('#mbTestBtn');
  const out = $('#mbResult');
  btn.disabled = true;
  btn.textContent = 'Testuji…';
  out.hidden = false;
  out.innerHTML = '<span class="muted">Připojuji se ke schránce…</span>';
  try {
    if (mailboxDirty) await saveMailbox();
    const r = await fetch('api/mail-settings', { method: 'POST', headers: authHeaders({ 'Content-Type': 'application/json' }), body: '{}' });
    const j = await r.json();
    if (!r.ok) throw new Error(j.message || j.error || r.status);
    const line = (label, x) => `<div class="${x.ok ? 'ok' : 'bad'}">${x.ok ? '✓' : '✗'} <strong>${label}:</strong> ${esc(x.message || (x.ok ? 'OK' : 'nefunguje'))}</div>`;
    out.innerHTML = line('Příjem pošty (robot)', j.imap) + line('Odesílání (smlouvy)', j.smtp);
    loadMailboxQuiet();
  } catch (err) {
    out.innerHTML = `<div class="bad">✗ ${esc(err.message)}</div>`;
  } finally {
    btn.disabled = false;
    btn.textContent = 'Uložit a otestovat připojení';
  }
});

async function loadMailboxQuiet() {
  try {
    const r = await fetch('api/mail-settings', { headers: authHeaders() });
    if (r.ok) { const j = await r.json(); sForm.mbPass.placeholder = j.hasPassword ? 'uloženo – vyplňte jen při změně' : 'zadejte heslo'; }
  } catch { /* nic */ }
}
