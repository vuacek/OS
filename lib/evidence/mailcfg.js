// Údaje k e-mailové schránce: zadávají se v aplikaci (Nastavení) a ukládají do databáze,
// heslo zašifrované (AES-256-GCM, klíč odvozený z APP_PASSWORD). Jako záloha slouží proměnné prostředí.
const crypto = require('crypto');
const store = require('./store');

const KEY = 'evidence-smluv:schranka';

// Klíč: MAIL_SECRET, jinak APP_PASSWORD (kvůli dřív uloženým údajům), jinak heslo OS.
const keyFrom = (cfg) => crypto.createHash('sha256').update('schranka:' + (process.env.MAIL_SECRET || process.env.APP_PASSWORD || cfg.password)).digest();

function encrypt(text, cfg) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', keyFrom(cfg), iv);
  const enc = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), enc].map((b) => b.toString('base64')).join('.');
}

function decrypt(s, cfg) {
  try {
    const [iv, tag, enc] = String(s).split('.').map((x) => Buffer.from(x, 'base64'));
    const d = crypto.createDecipheriv('aes-256-gcm', keyFrom(cfg), iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
  } catch (_) {
    return ''; // např. po změně APP_PASSWORD – heslo je pak potřeba zadat znovu
  }
}

const smtpFromImap = (h) => (h && h.startsWith('imap.') ? 'smtp.' + h.slice(5) : '');

async function getStored(cfg) {
  return (await store.getJSON(cfg, KEY)) || {};
}

async function saveStored(cfg, data) {
  await store.setJSON(cfg, KEY, data);
}

/** Výsledná konfigurace pro IMAP (robot) i SMTP (odesílání). Údaje z aplikace mají přednost. */
async function getMailConfig(cfg) {
  const s = await getStored(cfg);
  const imapHost = (s.imapHost || process.env.IMAP_HOST || '').trim();
  const user = (s.user || process.env.IMAP_USER || '').trim();
  const pass = (s.passEnc && decrypt(s.passEnc, cfg)) || process.env.IMAP_PASSWORD || '';
  const fromName = s.fromName || '123Sídla.cz';
  return {
    imapHost,
    imapPort: Number(s.imapPort || process.env.IMAP_PORT || 993),
    user,
    pass,
    smtpHost: (s.smtpHost || process.env.SMTP_HOST || smtpFromImap(imapHost)).trim(),
    smtpPort: Number(s.smtpPort || process.env.SMTP_PORT || 465),
    smtpUser: process.env.SMTP_USER || user,
    smtpPass: process.env.SMTP_PASSWORD || pass,
    from: process.env.MAIL_FROM || (user ? `${fromName} <${user}>` : ''),
    folder: process.env.IMAP_FOLDER || 'INBOX',
    passwordBroken: !!s.passEnc && !decrypt(s.passEnc, cfg),
  };
}

module.exports = { getMailConfig, getStored, saveStored, encrypt, decrypt };
