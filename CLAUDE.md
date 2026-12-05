# Lyvus OS – pokyny pro Claude

Soukromý portál Ing. Hoai Vu Nguyena (Lyvus Marketing s.r.o., Lyvus Properties s.r.o.).
Běží na **Vercelu** (projekt OS, doména **www.lyvus.eu/os**), data v **Upstash Redis**. Push do `main` = automatické nasazení.

## Komunikace s uživatelem
- Vždy **česky**, krátce a konkrétně. Uživatel není programátor – dávej kroky „kam kliknout“.
- Data zobrazuj ve formátu **DD.MM.YYYY**, částky `1 234,50 Kč`.
- Nic nemaž bez výslovného pokynu (ani jeho nahrané soubory, ani vygenerované).
- Po každé změně: ověř (Playwright/screenshot, i šířka iPhonu 390 px bez vodorovného posouvání), commitni a pushni.

## Struktura
- `index.html` – neutrální úvodní stránka domény (OS je skrytý; `robots.txt` zakazuje vše, hlavička `X-Robots-Tag: noindex`).
- `os/index.html` – domovská stránka OS: přihlášení (jedno heslo pro celé OS), logo, čas, nadcházející události (`os/assets/events.js`), dlaždice aplikací (pole `APPS`).
- `os/assets/` – společné styly (`style*.css`, `os*.css`), logo, `idle.js` (odhlášení po 15 min nečinnosti), `schedule.js` (výpočet termínů plateb), `qrcode.js` (MIT QR encoder).
- Aplikace (statické HTML/JS bez buildu, každá s dynamickým `<base>`):
  - `os/evidence/` – **123Sídla** (evidence klientů virtuálních sídel, smlouvy z Word šablony, robot na poptávky z e-mailu). API: `api/evidence/*`, `lib/evidence/*`.
  - `os/cashflow/` – **Cash flow** (zelená), data `cashflow:data`.
  - `os/hotel/` – **Hotel** (růžová), příjmy hotelů a výdaje, data `hotel:data`.
  - `os/vydaje/` – **Výdaje** (jantarová), trvalé příkazy/pojištění/splátky, data `vydaje:data`.
  - `os/doklady/` – **Doklady** (modrá): sám prohledá Gmail přes IMAP (dotaz `gmraw`, složka \All) podle klíčových slov a najde faktury za měsíc; v Redis jen přehled (`doklady:m:YYYY-MM`, `doklady:settings`, `doklady:meta`), přílohy se stahují na požádání z Gmailu, ZIP se skládá v prohlížeči. Handler `lib/handlers/doklady.js`, cron `/api/doklady` denně (aktuální měsíc, 1.–5. den i předchozí).
  - `os/fakturace/` – **Fakturace** (šedá, soubory `*-rust.css`), faktury CZ/EN/DE s QR platbou (SPAYD), PDF z canvasu, data `fakturace:data`.
- Serverové funkce: **max. 12 na Vercel Hobby!** Proto jsou API aplikací OS sloučené v `api/os.js` (kód v `lib/handlers/*.js`), adresy `/os/api/<název>` přesměrovává `vercel.json` na `/api/os?fn=<název>`. Nový endpoint = nový handler + doplnit název do regexu ve `vercel.json`, NE nový soubor v `api/`.
- Přihlášení: `POST /os/api/auth` (heslo `OS_PASSWORD` + volitelně TOTP kód, tajný klíč v Redis `os:totp`) → HttpOnly/Secure/SameSite=Strict cookie `lyvus_os` (12 h, podpis HMAC v `lib/session.js`). API přijímají JEN cookie (`passwordOk` v `lib/store.js` i `lib/evidence/store.js`). Heslo se v prohlížeči neukládá; `lyvus.os.pwd` = jen značka `session`. Odhlášení `DELETE /os/api/auth` (`window.lyvusLogout` v `idle.js`). Ochrana proti hádání: 5 chyb/IP/15 min, 30 chyb/h celkem. Nouzové vypnutí 2FA: `OS_TOTP_DISABLE=1`.
- **Brána `middleware.ts`** (Vercel Routing Middleware) před celým webem: bez platné cookie je vidět jen `/`, `/robots.txt`, `/os/login/` a API (to si přihlášení hlídá samo); `/os/` a aplikace → přesměrování na `/os/login/?next=…`, vše ostatní (data `*/data/*.json`, zdrojáky, CLAUDE.md, `lib/`) → 404. Na jiných doménách než lyvus.eu (*.vercel.app) jen API. Ověření cookie musí zůstat shodné s `lib/session.js` (stejný klíč). Nová veřejná stránka = doplnit výjimku do `middleware.ts`.
- Přihlašovací stránka `os/login/index.html`: logo Lyvus, ale bez názvů aplikací (vše inline; veřejně jen `logo-lyvus.jpg`, `favicon.png`, `apple-touch-icon.png`). Domovská `os/index.html` už formulář nemá – nepřihlášeného pošle na `login/`.
- Změnové požadavky na API (POST/PUT/DELETE) projdou jen z vlastní stránky (`sameOrigin` v `lib/session.js`: Sec-Fetch-Site + Origin).
- Bezpečnostní hlavičky (CSP bez externích zdrojů, HSTS, X-Frame-Options DENY…) ve `vercel.json` – nepřidávat externí skripty/fonty bez úpravy CSP.
- Ukládání: optimistická souběžnost (`updatedAt` + 409), denní zálohy klíčů `*:zaloha:YYYY-MM-DD`.

## Proměnné prostředí (Vercel, projekt OS)
- `OS_PASSWORD`, `KV_REST_API_URL`, `KV_REST_API_TOKEN` (Upstash, sdílená databáze).
- 123Sídla schránka: `IMAP_HOST`, `IMAP_USER`, `IMAP_PASSWORD`, volitelně `SMTP_HOST`, `SMTP_PORT`, `MAIL_FROM` (nebo nastavení v aplikaci).
- Fakturace schránka (oddělená): `FAKTURY_SMTP_HOST`, `FAKTURY_SMTP_PORT`, `FAKTURY_SMTP_USER`, `FAKTURY_SMTP_PASSWORD`, volitelně `FAKTURY_MAIL_FROM` (Gmail = heslo aplikace).

- Doklady (Gmail): `DOKLADY_IMAP_USER`, `DOKLADY_IMAP_PASSWORD` (heslo aplikace Google), volitelně `DOKLADY_IMAP_HOST`; když chybí a Fakturace má Gmail, použije se ten. Automatika potřebuje `CRON_SECRET`.

## Konvence
- Barevná témata vznikají přebarvením zelené varianty (`style-green.css`, `os-green.css`); status barvy (zelená/červená/žlutá) zachovat.
- Faktura: černobílá, jednoduchá; název PDF `Lyvus_Marketing_Faktura_20260001.pdf`; QR ověřit dekodérem (`cv2.wechat_qrcode_WeChatQRCode`).
- Na mobilu musí být domovská stránka (logo, 5 událostí, dlaždice, patička) na jedné obrazovce. Události = vlastní události (datum z kalendáře + opakování once/m/q/y, `last` = poslední den; částka pro každý měsíc v `amounts[YYYY-MM]`) + platby z Výdajů + náklady Hotelu s nastaveným dnem platby (`items[].payDay`, `payLag`); vše se načítá znovu při návratu na stránku.
- Commity končí řádky `Co-Authored-By:` dle nastavení.
