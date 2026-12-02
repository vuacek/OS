/*
 * Rozpoznání poptávky v e-mailu a vytažení údajů (bez AI, pravidla).
 * Používá se na serveru (robot) i v prohlížeči (vložení e-mailu ručně).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.EmailExtract = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Klíčová slova bez diakritiky, malými písmeny (stačí, když se v textu objeví jako část slova).
  const DEFAULT_KEYWORDS = [
    'poptav', 'objednav', 'objednat', 'zajem', 'nabidk', 'cenik', 'kolik stoji', 'cena ', 'ceny',
    'sidl', 'pronaj', 'registrac', 'inquiry', 'quote', 'order', 'price', 'registered office', 'virtual office',
  ];

  const LEGAL_FORMS = 's\\.\\s?r\\.\\s?o\\.|spol\\.\\s?s\\s?r\\.\\s?o\\.|a\\.\\s?s\\.|v\\.\\s?o\\.\\s?s\\.|k\\.\\s?s\\.|z\\.\\s?s\\.|z\\.\\s?ú\\.|SE';
  const COMPANY_RE = new RegExp(
    `((?:[\\p{Lu}\\d][\\p{L}\\d&'’.\\-]*\\s+){0,4}[\\p{Lu}\\d][\\p{L}\\d&'’.\\-]*),?\\s+(${LEGAL_FORMS})(?![\\p{L}])`, 'u');
  const HAS_LEGAL_RE = new RegExp(`(?:^|\\s|,)(${LEGAL_FORMS})(?![\\p{L}])`, 'u');

  const TITLE_RE = /^(Ing|Mgr|Bc|MUDr|JUDr|PhDr|RNDr|MVDr|PaedDr|doc|prof|Ph\.D|MBA|DiS|CSc)\.?,?$/i;
  const NAME_TOKEN_RE = /^\p{Lu}[\p{Ll}'’-]+$/u;
  const GREETING_RE = /^(s\s+(p[rř][aá]telsk[yý]m\s+|p[eě]kn[yý]m\s+)?pozdravem|se\s+srde[cč]n[yý]m\s+pozdravem|d[eě]kuji|d[eě]kujeme|d[ií]ky|p[eě]kn[yý]\s+den|hezk[yý]\s+den|best\s+regards|kind\s+regards|regards|thanks|thank\s+you|cheers)\b[\s\S]{0,40}$/i;
  const FORWARD_RE = /^[ \t>]*(-{2,}\s*(forwarded message|p[rř]eposlan[aá] zpr[aá]va|p[uů]vodn[ií] zpr[aá]va|original message)\s*-{2,}|za[cč][aá]tek p[rř]epos[ií]lan[eé] zpr[aá]vy:|begin forwarded message:)[ \t]*$/im;
  const AUTO_SENDER_RE = /(no-?reply|do-?not-?reply|mailer-daemon|postmaster|newsletter|notification|notifikace|bounce|info@.*(facebook|google|linkedin|seznam\.cz$))/i;
  const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

  const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

  /** Kontrolní součet IČO (modulo 11). */
  function validIco(ico) {
    if (!/^\d{8}$/.test(ico)) return false;
    let sum = 0;
    for (let i = 0; i < 7; i++) sum += Number(ico[i]) * (8 - i);
    const mod = sum % 11;
    const check = mod === 0 ? 1 : mod === 1 ? 0 : 11 - mod;
    return check === Number(ico[7]);
  }

  function findIco(text) {
    const res = [
      /(?:^|[^\p{L}])I[ČC]O?\s*[:.]?\s*(\d{2}\s?\d{3}\s?\d{3}|\d{8})(?!\d)/gu,
      /(?:^|[^\p{L}])D[IÍ][ČC]\s*[:.]?\s*CZ\s?(\d{8})(?!\d)/gu,
    ];
    for (const re of res) {
      for (const m of String(text).matchAll(re)) {
        const ico = m[1].replace(/\s/g, '');
        if (validIco(ico)) return ico;
      }
    }
    return '';
  }

  function formatPhone(digits) {
    const d = digits.replace(/\D/g, '');
    const local = d.length === 12 && d.startsWith('420') ? d.slice(3) : d.length === 14 && d.startsWith('00420') ? d.slice(5) : d;
    if (local.length === 9) return `+420 ${local.slice(0, 3)} ${local.slice(3, 6)} ${local.slice(6)}`;
    return digits.trim();
  }

  function findPhone(text) {
    const intl = String(text).match(/(?:\+|00)\s?420[\s.-]?\d{3}[\s.-]?\d{3}[\s.-]?\d{3}(?!\d)/);
    if (intl) return formatPhone(intl[0]);
    const local = String(text).match(/(?<![\d+/])[2-7]\d{2}[ .-]?\d{3}[ .-]?\d{3}(?![\d/])/);
    if (local) return formatPhone(local[0]);
    const other = String(text).match(/\+\d{1,3}[\s.-]?\d{2,4}[\s.-]?\d{3,4}[\s.-]?\d{3,4}/);
    return other ? other[0].trim() : '';
  }

  function findCompany(text) {
    for (const line of String(text).split('\n')) {
      const m = line.match(COMPANY_RE);
      if (m) return `${m[1].trim()} ${m[2].replace(/\s/g, '').replace('spol.sr.o.', 'spol. s r.o.')}`;
    }
    return '';
  }

  /** "Ing. Petr Svoboda" → true; "info", "Beta Consulting s.r.o." → false */
  function isPersonName(s) {
    s = String(s || '').trim();
    if (!s || s.length > 60 || /[@\d]/.test(s) || HAS_LEGAL_RE.test(s)) return false;
    const tokens = s.split(/\s+/).filter((t) => !TITLE_RE.test(t));
    return tokens.length >= 2 && tokens.length <= 4 && tokens.every((t) => NAME_TOKEN_RE.test(t.replace(/,$/, '')));
  }

  function findSignatureName(text) {
    const m = String(text).match(/jmenuji se\s+((?:\p{Lu}[\p{Ll}'’-]+\s+){1,2}\p{Lu}[\p{Ll}'’-]+)/u);
    if (m && isPersonName(m[1])) return m[1].trim();
    const lines = String(text).split('\n').map((l) => l.trim());
    for (let i = 0; i < lines.length; i++) {
      if (!GREETING_RE.test(lines[i])) continue;
      for (let j = i + 1; j < Math.min(lines.length, i + 4); j++) {
        if (!lines[j]) continue;
        if (isPersonName(lines[j])) return lines[j];
        break;
      }
    }
    return '';
  }

  function parseAddressLine(s) {
    s = String(s || '').trim();
    const m = s.match(/^(.*?)\s*[<[]\s*(?:mailto:)?([^>\]\s]+@[^>\]\s]+)\s*[>\]]\s*$/);
    if (m) return { name: m[1].replace(/^["']|["']$/g, '').trim(), address: m[2].toLowerCase() };
    const e = s.match(EMAIL_RE);
    return { name: '', address: e ? e[0].toLowerCase() : '' };
  }

  /** Odstraní citace předchozí komunikace (odpovědi). */
  function stripQuoted(text) {
    const out = [];
    for (const l of String(text || '').replace(/\r/g, '').split('\n')) {
      if (/^\s*>/.test(l)) continue;
      if (/^\s*-{2,}\s*(original message|p[uů]vodn[ií] zpr[aá]va)/i.test(l)) break;
      if (/^\s*(dne|on)\s.{5,120}(napsal|napsala|napsal\(a\)|wrote)\s*:?\s*$/i.test(l)) break;
      if (/^\s*(From|Od|Odesílatel):\s.+@/i.test(l) && out.length > 3) break;
      out.push(l);
    }
    return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  }

  /** Z přeposlaného e-mailu vytáhne původního odesílatele, předmět a text. */
  function unwrapForward(text) {
    const t = String(text || '').replace(/\r/g, '');
    const m = t.match(FORWARD_RE);
    if (!m) return null;
    const after = t.slice(m.index + m[0].length).replace(/^\s*\n/, '');
    const lines = after.split('\n').map((l) => l.replace(/^>\s?/, ''));
    let from = null, subject = '', i = 0;
    for (; i < Math.min(lines.length, 15); i++) {
      const l = lines[i].trim();
      if (!l) { if (from) { i++; break; } continue; }
      let h;
      if ((h = l.match(/^(From|Od|Odesílatel)\s*:\s*(.+)$/i))) from = parseAddressLine(h[2]);
      else if ((h = l.match(/^(Subject|Předmět|Predmet|Věc)\s*:\s*(.+)$/i))) subject = h[2].trim();
      else if (/^(To|Komu|Date|Datum|Sent|Odesláno|Cc|Kopie|Reply-To)\s*:/i.test(l)) continue;
      else if (from) break;
    }
    return { from, subject, body: lines.slice(i).join('\n') };
  }

  /**
   * input: { fromAddress, fromName, replyTo, to:[], subject, text, messageId, date, bulk:boolean }
   * opts:  { ownAddresses:[], keywords:[], onlyTo:[], force:boolean }
   */
  function analyzeEmail(input, opts) {
    opts = opts || {};
    const own = (opts.ownAddresses || []).map((a) => String(a).toLowerCase()).filter(Boolean);
    let fromAddress = String(input.replyTo || input.fromAddress || '').toLowerCase();
    let fromName = input.fromName || '';
    let subject = input.subject || '';
    let body = String(input.text || '');
    let forwarded = false;

    const fwd = unwrapForward(body);
    if (fwd && fwd.from && fwd.from.address && (!fromAddress || own.includes(fromAddress) || opts.force)) {
      forwarded = true;
      fromAddress = fwd.from.address;
      fromName = fwd.from.name;
      subject = fwd.subject || subject.replace(/^\s*(fwd?|fw|přepos[ií]l[aá]n[oaí]?)\s*:\s*/i, '');
      body = fwd.body;
    }
    body = stripQuoted(body);

    if (!fromAddress) {
      const found = (body.match(EMAIL_RE) || []).map((e) => e.toLowerCase()).filter((e) => !own.includes(e));
      fromAddress = found[0] || '';
    }

    const result = { inquiry: true, reason: '', subject, body, messageId: input.messageId || '', date: input.date || null, forwarded };

    if (!opts.force) {
      const reject = (reason) => Object.assign(result, { inquiry: false, reason });
      if (!fromAddress) return reject('chybí odesílatel');
      if (own.includes(fromAddress)) return reject('vlastní e-mail');
      if (AUTO_SENDER_RE.test(fromAddress)) return reject('automatický odesílatel');
      if (input.bulk && !forwarded) return reject('hromadná / automatická zpráva');
      const onlyTo = (opts.onlyTo || []).map((a) => a.toLowerCase()).filter(Boolean);
      if (onlyTo.length && !forwarded && !(input.to || []).some((a) => onlyTo.includes(String(a).toLowerCase()))) {
        return reject('není adresováno na sledovanou adresu');
      }
      const kws = (opts.keywords && opts.keywords.length ? opts.keywords : DEFAULT_KEYWORDS).map(norm);
      const hay = norm(subject + '\n' + body.slice(0, 6000)) + ' ';
      if (!kws.some((k) => hay.includes(k))) return reject('neobsahuje klíčová slova poptávky');
    }

    let contactName = isPersonName(fromName) ? fromName.trim() : '';
    if (!contactName) contactName = findSignatureName(body);
    let company = HAS_LEGAL_RE.test(fromName) ? fromName.trim() : findCompany(body);

    result.fields = {
      email: fromAddress,
      fromLine: fromName ? `${fromName} <${fromAddress}>` : fromAddress,
      contactName,
      company,
      ico: findIco(body) || findIco(subject),
      telefon: findPhone(body),
    };
    return result;
  }

  function fmtDate(d) {
    const x = d ? new Date(d) : new Date();
    const p2 = (n) => String(n).padStart(2, '0');
    return isNaN(x) ? '' : `${p2(x.getDate())}.${p2(x.getMonth() + 1)}.${x.getFullYear()}`;
  }


  /** Vytvoří kartu klienta (stav "Poptávka") z výsledku analyzeEmail a údajů z ARES. */
  function buildCard(analysis, ares) {
    const f = analysis.fields || {};
    ares = ares || {};
    const note = [
      `Poptávka z e-mailu ${fmtDate(analysis.date)}${analysis.forwarded ? ' (přeposláno)' : ''}`,
      `Od: ${f.fromLine || f.email || ''}`,
      analysis.subject && `Předmět: ${analysis.subject}`,
      f.contactName && `Kontaktní osoba: ${f.contactName}`,
      ares.sidlo && `Sídlo (ARES): ${ares.sidlo}`,
      f.ico && ares.notFound && `Pozor: IČO ${f.ico} nebylo v ARES nalezeno.`,
      '',
      '--- Text e-mailu ---',
      String(analysis.body || '').slice(0, 3000),
    ].filter((l) => l !== false && l != null && l !== undefined).join('\n');

    return {
      stav: 'Poptávka',
      zdroj: 'e-mail',
      nazev: ares.nazev || f.company || f.contactName || f.email || 'Nová poptávka',
      ico: f.ico || '',
      jednatel: (ares.jednatele || []).join(', '),
      sidlo: ares.sidlo || '',
      telefon: f.telefon || '',
      email: f.email || '',
      smlouvaOd: '', smlouvaDo: '', cena: '', obdobiCeny: '', stavPlatby: '',
      aml: '', posledniKontrola: '', intervalKontroly: '', dalsiKontrola: '',
      poznamka: note,
      emailMessageId: analysis.messageId || '',
    };
  }

  return { analyzeEmail, buildCard, validIco, findIco, findPhone, findCompany, findSignatureName, isPersonName, stripQuoted, unwrapForward, DEFAULT_KEYWORDS };
});
