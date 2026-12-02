// Fakturace – odeslání faktury e-mailem z VLASTNÍ schránky pro faktury (oddělené od schránky 123Sídla).
// Nastavení ve Vercelu: FAKTURY_SMTP_HOST, FAKTURY_SMTP_PORT (465 nebo 587), FAKTURY_SMTP_USER, FAKTURY_SMTP_PASSWORD,
// volitelně FAKTURY_MAIL_FROM (adresa odesílatele, jinak FAKTURY_SMTP_USER).
const nodemailer = require('nodemailer');
const store = require('../store');

const isEmail = (s) => /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(String(s || '').trim());
const MAX_ATTACHMENT_B64 = 3.5 * 1024 * 1024;   // Vercel: tělo požadavku max. 4,5 MB

function smtp() {
  let user = (process.env.FAKTURY_SMTP_USER || '').trim();
  const host = (process.env.FAKTURY_SMTP_HOST || '').trim();
  // u Gmailu stačí zadat jen jméno – doplní se @gmail.com
  if (user && !user.includes('@') && /gmail\.com$/i.test(host)) user += '@gmail.com';
  return {
    host,
    port: Number(process.env.FAKTURY_SMTP_PORT || 465),
    user,
    pass: (process.env.FAKTURY_SMTP_PASSWORD || '').replace(/\s+/g, ''),   // heslo aplikace Google se kopíruje s mezerami
    from: (process.env.FAKTURY_MAIL_FROM || user).trim(),
  };
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const cfg = store.config();
  if (!cfg.password) return res.status(503).json({ error: 'not_configured' });
  if (!store.passwordOk(req, cfg)) { await store.delay(600); return res.status(401).json({ error: 'unauthorized' }); }
  const s = smtp();
  const configured = !!(s.host && s.user && s.pass);
  if (req.method === 'GET') return res.status(200).json({ configured, from: s.from });
  if (req.method !== 'POST') { res.setHeader('Allow', 'GET, POST'); return res.status(405).json({ error: 'method_not_allowed' }); }
  if (!configured) return res.status(503).json({ error: 'smtp_not_configured' });

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body || '{}'); } catch { body = {}; } }
  const to = String(body.to || '').split(/[,;]/).map((x) => x.trim()).filter(Boolean);
  if (!to.length || !to.every(isEmail)) return res.status(400).json({ error: 'invalid_to', message: 'Neplatná e-mailová adresa příjemce.' });
  const atts = Array.isArray(body.attachments) ? body.attachments : [];
  if (atts.some((a) => !a || typeof a.data !== 'string' || a.data.length > MAX_ATTACHMENT_B64)) return res.status(413).json({ error: 'attachment_too_large', message: 'Příloha je moc velká.' });

  const fromName = String(body.fromName || '').replace(/["<>\r\n]/g, '').trim().slice(0, 100);
  const replyTo = isEmail(body.replyTo) ? String(body.replyTo).trim() : s.from;
  try {
    const transporter = nodemailer.createTransport({ host: s.host, port: s.port, secure: s.port === 465, auth: { user: s.user, pass: s.pass } });
    const info = await transporter.sendMail({
      from: fromName ? `"${fromName}" <${s.from}>` : s.from,
      to,
      bcc: body.copyToMe ? s.from : undefined,
      replyTo,
      subject: String(body.subject || '').slice(0, 300),
      text: String(body.text || ''),
      attachments: atts.map((a) => ({ filename: String(a.filename || 'faktura.pdf').slice(0, 200), content: Buffer.from(a.data, 'base64'), contentType: a.contentType || 'application/pdf' })),
    });
    return res.status(200).json({ ok: true, messageId: info.messageId });
  } catch (e) {
    return res.status(502).json({ error: 'smtp_error', message: String((e && (e.response || e.message)) || e) });
  }
};
