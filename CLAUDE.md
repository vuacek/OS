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
  - `os/fakturace/` – **Fakturace** (šedá, soubory `*-rust.css`), faktury CZ/EN/DE s QR platbou (SPAYD), PDF z canvasu, data `fakturace:data`.
  - `os/doklady/` – **Doklady** (fialová, `*-purple.css`; oranžová varianta `*-orange.css` nepoužitá), stahování faktur/daňových dokladů/účtenek z e-mailu (IMAP), handler `lib/handlers/doklady.js`, klient volá přímo `/api/os?fn=doklady&action=…`. Data `doklady:m:YYYY-MM` (položky, prohledané UID po složkách), `doklady:settings`, `doklady:status` (poslední automatický běh), ručně nahrané soubory `doklady:f:<id>:<n>` (po 400 kB base64). Automaticky nalezené doklady se NEukládají: přílohy se stahují ze schránky, soubory z odkazů znovu z URL (`src: link`) až při stažení. Po stažení (jednotlivě i ZIP) klient volá `downloaded` → položka se smaže, v `d.downloaded` zůstane jen značka {id,key,n} (další prohledání ji nenabídne; „Projít znovu od začátku“ značky maže). Spolehlivost je priorita: prochází každý e-mail měsíce, kandidát = klíčové slovo NEBO příloha PDF/DOC/DOCX/ISDOC; PRAVIDLO (zadání uživatele): doklad = na 1. STRANĚ PDF/DOC/DOCX (`lib/doctext.js`, `firstPageStreams`) je klíčové slovo (`DOC_WORDS`, vč. vyúčtování) A ZÁROVEŇ Lyvus Marketing s.r.o. CZ01977750 nebo Lyvus Properties s.r.o. CZ19172699 (`PARTIES`). Kontroluje se každá příloha každého e-mailu a PDF za odkazy; ostatní se ignoruje (neukládá). Ke kontrole (check/link) jen podezřelé: e-mail zmiňuje doklad, ale příloha je nečitelná / jen odkaz s přihlášením / předmět zmiňuje doklad bez přílohy. Doklad pro jiného odběratele → other. Tlačítko „Vymazat vše k vyřízení“ (`clearOpen`). Stavy ok / link / check (blokují „Kompletní“) / mention / other / ignored; učení: „Je to doklad“ → `settings.trusted`, „Není doklad“ → `settings.notDoc`; `CV` = verze rozpoznávání, starší check položky se při prohledání posoudí znovu; výjimky (`ignoreSenders`: e-mail nebo doména vč. subdomén) se vůbec neprohledávají; ⭐ sledovaní (`settings.watch`): nic se neignoruje (nesplněné → check/link), všechny odkazy, za uplynulý měsíc bez dokladu → missing (`watched: true`); po změně seznamu `rescan` s `keepDownloaded`; „Prohledat schránku“ u už dokončeného měsíce = celé znovu (`rescan` keepDownloaded), stejný e-mail (id) se přepíše, nevyhovující se odebere, ruční rozhodnutí (`user`/`manual`) zůstávají; texty e-mailů se čtou dávkově (`bulkTexts`, fetch bodyParts) a UI během prohledávání po každém kroku (budget 15 s) překresluje seznam a ukazatel průběhu (`progress.seen/total`); kontrola pravidelných dodavatelů (2 ze 3 předchozích měsíců). Odkazy prochází až 3 úrovně (ne odhlašovací, ne privátní IP). Cron denně 4:40 UTC: předchozí měsíc od 2. do 25. dne + aktuální měsíc. Schránku jen čte. ZIP se skládá v prohlížeči (limit odpovědi 4,5 MB), u více měsíců se složkami RRRR-MM/. Výběr období: měsíc / čtvrtletí / rok / vlastní od–do (GET `from`,`to` → `periodView`, položky nesou `month`; akce posílají měsíc položky). Lokální test: falešný `imapflow` v `/tmp/nodesrv/node_modules`.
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
- Doklady schránka (oddělená): `DOKLADY_IMAP_USER`, `DOKLADY_IMAP_PASSWORD`, volitelně `DOKLADY_IMAP_HOST` (Gmail/Seznam/Outlook/iCloud se doplní sám), `DOKLADY_IMAP_PORT` (993). Automatické stahování potřebuje `CRON_SECRET`.
- Fakturace schránka (oddělená): `FAKTURY_SMTP_HOST`, `FAKTURY_SMTP_PORT`, `FAKTURY_SMTP_USER`, `FAKTURY_SMTP_PASSWORD`, volitelně `FAKTURY_MAIL_FROM` (Gmail = heslo aplikace).

## Konvence
- Barevná témata vznikají přebarvením zelené varianty (`style-green.css`, `os-green.css`); status barvy (zelená/červená/žlutá) zachovat.
- Faktura: černobílá, jednoduchá; název PDF `Lyvus_Marketing_Faktura_20260001.pdf`; QR ověřit dekodérem (`cv2.wechat_qrcode_WeChatQRCode`).
- Na mobilu musí být domovská stránka (logo, 5 událostí, dlaždice, patička) na jedné obrazovce. Události = vlastní události (datum z kalendáře + opakování once/m/q/y, `last` = poslední den; částka pro každý měsíc v `amounts[YYYY-MM]`) + platby z Výdajů + náklady Hotelu s nastaveným dnem platby (`items[].payDay`, `payLag`); vše se načítá znovu při návratu na stránku.
- Commity končí řádky `Co-Authored-By:` dle nastavení.
