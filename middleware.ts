// Lyvus OS – brána před celým webem (Vercel Routing Middleware).
// Bez platného přihlášení (cookie lyvus_os) je vidět jen:
//   /            neutrální úvodní stránka domény
//   /robots.txt
//   /os/login/   přihlašovací stránka (bez názvů aplikací)
//   API          (/api/*, /os/api/*, /os/evidence/api/*) – každé si přihlášení ověřuje samo
// Vše ostatní (aplikace, data, zdrojové soubory, CLAUDE.md…) vrací 404.
// Na jiných doménách než lyvus.eu (např. *.vercel.app) je vidět jen API.

declare const process: { env: Record<string, string | undefined> };

export const config = { runtime: 'nodejs' };

const COOKIE = 'lyvus_os';
const HOSTS = ['www.lyvus.eu', 'lyvus.eu', 'localhost', '127.0.0.1'];
const enc = new TextEncoder();

const NOT_FOUND_HTML = '<!DOCTYPE html><html lang="cs"><head><meta charset="utf-8"><meta name="robots" content="noindex"><title>404</title></head>'
  + '<body style="margin:0;height:100vh;display:flex;align-items:center;justify-content:center;background:#0b0f14;color:#6b7785;font:15px system-ui,sans-serif">'
  + '<p>404 – stránka nenalezena</p></body></html>';

function notFound(): Response {
  return new Response(NOT_FOUND_HTML, {
    status: 404,
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow' },
  });
}
function redirect(url: URL, path: string, query: string): Response {
  return new Response(null, {
    status: 302,
    headers: { location: new URL(path + query, url).toString(), 'cache-control': 'no-store' },
  });
}

const b64u = (buf: ArrayBuffer): string => {
  let s = '';
  new Uint8Array(buf).forEach((b) => { s += String.fromCharCode(b); });
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
async function sha256hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', enc.encode(s));
  return Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, '0')).join('');
}
// Stejný klíč jako lib/session.js
async function secret(): Promise<string> {
  const env = process.env;
  if (env.SESSION_SECRET) return env.SESSION_SECRET;
  const pwd = env.OS_PASSWORD || env.CASHFLOW_PASSWORD || '';
  if (!pwd) return '';
  const token = env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN || '';
  return sha256hex(`lyvus-os-session|${pwd}|${token}`);
}
function readCookie(req: Request, name: string): string {
  const raw = req.headers.get('cookie') || '';
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return '';
}
function sameString(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let x = 0;
  for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return x === 0;
}
async function loggedIn(req: Request): Promise<boolean> {
  try {
    const t = readCookie(req, COOKIE);
    const dot = t.indexOf('.');
    if (dot < 1) return false;
    const payload = t.slice(0, dot), sig = t.slice(dot + 1);
    const key = await secret();
    if (!key) return false;
    const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const expect = b64u(await crypto.subtle.sign('HMAC', k, enc.encode(payload)));
    if (!sameString(sig, expect)) return false;
    const j = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/')));
    return j.v === 1 && j.exp > Math.floor(Date.now() / 1000);
  } catch {
    return false;
  }
}

const isApi = (p: string): boolean => p.startsWith('/api/') || p.startsWith('/os/api/') || p.startsWith('/os/evidence/api/');

export default async function middleware(req: Request): Promise<Response | undefined> {
  const url = new URL(req.url);
  let path = url.pathname;
  try { path = decodeURIComponent(path); } catch { return notFound(); }
  if (path.includes('..') || path.includes('\\') || path.includes('\0')) return notFound();
  path = path.replace(/\/{2,}/g, '/');
  if (isApi(path)) return undefined;                      // API si přihlášení hlídají samy

  const host = (req.headers.get('host') || url.hostname).toLowerCase().replace(/:\d+$/, '');
  if (!HOSTS.includes(host)) return notFound();           // náhledové adresy *.vercel.app

  if (path === '/' || path === '/index.html' || path === '/robots.txt') return undefined;
  // logo a ikony pro přihlašovací stránku
  // logo, ikony a idle.js (obsahuje i samoopravu stylů – musí se načíst vždy, nic citlivého v něm není)
  if (path === '/os/assets/logo-lyvus.jpg' || path === '/os/assets/favicon.png' || path === '/os/assets/apple-touch-icon.png' || path === '/os/assets/idle.js') return undefined;

  const isLogin = path === '/os/login' || path === '/os/login/' || path === '/os/login/index.html';
  const ok = await loggedIn(req);

  if (isLogin) {
    if (ok) return redirect(url, '/os/', nextQuery(url));
    if (path === '/os/login') return redirect(url, '/os/login/', url.search);
    return undefined;
  }
  if (ok) {
    if (path.startsWith('/os/') || path === '/os') return undefined;
    return notFound();                                     // zdrojáky, CLAUDE.md, lib/… nikdy
  }
  // nepřihlášený: domovská stránka nebo aplikace → přihlášení, ostatní 404
  if (path === '/os' || path === '/os/' || path === '/os/index.html') return redirect(url, '/os/login/', url.search);
  const app = path.match(/^\/os\/([a-z0-9-]+)\/(index\.html)?$/);
  if (app && req.method === 'GET') return redirect(url, '/os/login/', `?next=${app[1]}/`);
  return notFound();
}

function nextQuery(url: URL): string {
  const n = url.searchParams.get('next') || '';
  return /^[a-z0-9-]+\/$/.test(n) ? `?next=${n}` : '';
}
