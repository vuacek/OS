// Společné funkce pro serverless funkce: konfigurace, Upstash Redis, přihlášení.
const crypto = require('crypto');

const DATA_KEY = 'evidence-smluv:data';
const BACKUP_PREFIX = 'evidence-smluv:zaloha:';
const BACKUP_TTL_SECONDS = 60 * 60 * 24 * 60; // denní zálohy se drží 60 dní

function config() {
  return {
    url: process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '',
    token: process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '',
    password: process.env.OS_PASSWORD || process.env.APP_PASSWORD || process.env.CASHFLOW_PASSWORD || '',
    cronSecret: process.env.CRON_SECRET || '',
  };
}

function missingConfig(cfg) {
  const missing = [];
  if (!cfg.password) missing.push('OS_PASSWORD');
  if (!cfg.url) missing.push('KV_REST_API_URL');
  if (!cfg.token) missing.push('KV_REST_API_TOKEN');
  return missing;
}

async function redis(cfg, command) {
  const r = await fetch(cfg.url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${cfg.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(command),
  });
  const j = await r.json();
  if (!r.ok || j.error) throw new Error(j.error || `Redis HTTP ${r.status}`);
  return j.result;
}

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function passwordOk(req, cfg) {
  let given = req.headers['x-app-password'] || '';
  try { given = decodeURIComponent(given); } catch (_) { /* ponechat */ }
  return !!given && safeEqual(given, cfg.password);
}

/** Pro plánované spouštění: hlavička "Authorization: Bearer <CRON_SECRET>" (Vercel Cron) nebo ?key=<CRON_SECRET>. */
function cronOk(req, cfg) {
  if (!cfg.cronSecret) return false;
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ') && safeEqual(auth.slice(7), cfg.cronSecret)) return true;
  const key = (req.query && req.query.key) || new URL(req.url, 'http://x').searchParams.get('key');
  return !!key && safeEqual(key, cfg.cronSecret);
}

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

async function readData(cfg) {
  const raw = await redis(cfg, ['GET', DATA_KEY]);
  if (!raw) return { clients: [], updatedAt: null };
  const parsed = JSON.parse(raw);
  return { clients: Array.isArray(parsed.clients) ? parsed.clients : [], updatedAt: parsed.updatedAt || null };
}

async function writeData(cfg, clients) {
  const updatedAt = new Date().toISOString();
  const payload = JSON.stringify({ clients, updatedAt });
  await redis(cfg, ['SET', DATA_KEY, payload]);
  await redis(cfg, ['SET', BACKUP_PREFIX + updatedAt.slice(0, 10), payload, 'EX', String(BACKUP_TTL_SECONDS)]);
  return updatedAt;
}

async function getJSON(cfg, key) {
  const raw = await redis(cfg, ['GET', key]);
  return raw ? JSON.parse(raw) : null;
}

async function setJSON(cfg, key, value) {
  await redis(cfg, ['SET', key, JSON.stringify(value)]);
}

module.exports = { config, missingConfig, redis, passwordOk, cronOk, delay, readData, writeData, getJSON, setJSON };
