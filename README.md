# Lyvus OS

- **www.lyvus.eu/os**: dashboard s aplikacemi (dlaždice s ikonami)
  - **Evidence smluv** → https://www.123sidla.cz/admin
  - **Cash flow** → www.lyvus.eu/os/cashflow
- **www.lyvus.eu/os/cashflow**: Cash flow, chráněné heslem, vlastní databáze (Upstash)

Bez závislostí a bez buildu. Dashboard má modrý vzhled jako Evidence smluv, Cash flow tlumeně zelený (šalvějová).

## Struktura
```
os/index.html              – dashboard (seznam aplikací je nahoře ve skriptu: pole APPS)
os/assets/style.css, os.css – vzhled (modrý); style-green.css, os-green.css – zelená varianta pro Cash flow
os/cashflow/index.html, cashflow.js – aplikace Cash flow
api/cashflow.js            – ukládání dat Cash flow (Upstash Redis, heslo)
lib/store.js               – databáze a přihlášení
vercel.json                – adresy: / → /os/, /os/api/* → /api/*
```

## Nasazení (GitHub + Vercel)
1. **GitHub:** nový soukromý repozitář (např. `lyvus-os`, nebo stávající `OS`). Nahrajte do něj **obsah** této složky.
2. **Vercel:** *Add New… → Project* → repozitář → Application Preset **Other** → **Deploy**.
3. **Databáze:** v projektu *Storage → Create Database → Upstash for Redis* (Free, Frankfurt) → *Connect*, prefix nechat prázdný.
4. **Heslo:** *Settings → Environment Variables* → `OS_PASSWORD (heslo do celého OS; starší CASHFLOW_PASSWORD funguje taky)` = heslo pro Cash flow → *Save*.
5. *Deployments → ⋯ → Redeploy*.
6. **Doména:** *Settings → Domains* → přidat `www.lyvus.eu` (a `lyvus.eu`). Vercel ukáže DNS záznamy, které nastavíte u registrátora domény.
   - Adresa `www.lyvus.eu` sama přesměruje na `www.lyvus.eu/os/`.
   - Pokud na lyvus.eu už běží jiný web na Vercelu, doménu nepřesouvejte. Do `vercel.json` toho webu přidejte:
     ```json
     { "rewrites": [ { "source": "/os/:path*", "destination": "https://ADRESA-PROJEKTU.vercel.app/os/:path*" } ] }
     ```

## Cash flow

**Data z C-Out.xlsx jsou součástí projektu** (`os/cashflow/data/c-out.json`: 217 částek, 23 subjektů, 12/2024–11/2026).
Po nasazení a prvním přihlášení klikněte na **Načíst data z C-Out.xlsx** a Cash flow se naplní.

- **Přehledy nahoře** (vždy podle dnešního data): od začátku roku · posledních 12 měsíců · průměr měsíčně za 12 měsíců · změna v % proti stejnému období loni (leden až aktuální měsíc vs. totéž loni).
- **Data:** záznam = měsíc + subjekt + částka (+ poznámka). Více částek pro stejný měsíc a subjekt se **sčítá**
  (např. 10 000 + 15 000 + 30 000 = 55 000). Kliknutím na buňku přidáte další částku a vidíte historii,
  po najetí myší na buňku se historie zobrazí v bublině (částky, datum a čas zadání, poznámka).
- **⚙ Subjekty:** přidání subjektu (jeden název, např. „AL“ nebo „Alza“), přejmenování ve všech záznamech
  (zadáním názvu jiného existujícího subjektu se oba sloučí), pořadí sloupců šipkami, smazání subjektu i s jeho záznamy.
  Tabulka ukazuje všechny subjekty jako sloupce, i bez částky v daném období.
- **📊 Statistiky:** za období, za jeden subjekt (po měsících vs. o rok dříve) nebo za jeden měsíc;
  grafy podílu měsíců a subjektů na celku, nejsilnější/nejslabší měsíc, meziroční změny.
- **Vložit z tabulky:** v Google Sheets označte celou tabulku (i s řádkem „Month / From“ a názvy subjektů), Cmd+C, v aplikaci *Vložit z tabulky* → Cmd+V → *Importovat*.
  Sloupec CELKEM, kumulativní sloupec bez názvu a řádky s mezisoučty (bez měsíce) se přeskočí.
  Režim „doplnit a přepsat“ nahradí jen stejné kombinace měsíc + subjekt, takže import jde opakovat bez duplicit.
- **Pohledy:**
  - *Tabulka měsíce × subjekty*: jako Google tabulka, se sloupci Celkem a Kumulativně, mezisoučty po letech/čtvrtletích a součtem za období. Kliknutím na buňku zadáte nebo upravíte částku.
  - *Součet podle subjektů*: součet, podíl, průměr na měsíc, graf.
  - *Součet podle měsíců*: součet, kumulativně, graf.
  - *Záznamy*: seznam s úpravou.
- **Období:** od–do (měsíc a rok), rychlá volba Výchozí / Tento rok / Minulý rok / Posledních 12 měsíců / Vše, hledání subjektu.
  Výchozí zobrazení = aktuální rok; v lednu až květnu navíc celý minulý rok.
- **Export:** CSV jako tabulka měsíce × subjekty, nebo jako seznam. Záloha a obnova (JSON). Na serveru se dělají denní zálohy (90 dní).

## Přidání další aplikace na dashboard
V `os/index.html` přidejte do pole `APPS` řádek:
```js
{ name: 'Název', desc: 'Popis', href: 'https://…', icon: 'cash', note: 'poznámka' },
```

## Hotel provoz (/os/hotel)
Měsíční příjmy hotelů (B, E, M/E4, L, R, S, N, H, P), proměnlivé a pevné výdaje, čistý zisk.
Data v Upstash pod klíčem `hotel:data` (denní zálohy `hotel:zaloha:*`, 90 dní). Heslo = `OS_PASSWORD`.

## Výdaje (/os/vydaje)
Pravidelné platby (trvalé příkazy, pojištění, investice, splátky) – frekvence měsíčně/čtvrtletně/pololetně/ročně/jednorázově.
Data v Upstash pod klíčem `vydaje:data`. Nejbližší platby se promítají do Nadcházejících událostí na domovské stránce.

## Fakturace (/os/fakturace)
Dodavatelé, odběratelé (ARES podle IČO), faktury CZ/EN/DE s QR platbou (SPAYD), PDF ke stažení, odeslání e-mailem
(vlastní schránka pro faktury: proměnné FAKTURY_SMTP_HOST, FAKTURY_SMTP_PORT, FAKTURY_SMTP_USER, FAKTURY_SMTP_PASSWORD, volitelně FAKTURY_MAIL_FROM). Číselná řada per dodavatel (RRRR, RR, MM, ####).
Data v Upstash pod klíčem `fakturace:data`.
Serverové funkce OS jsou sloučené v `api/os.js` (limit 12 funkcí na bezplatném Vercelu); kód je v `lib/handlers/`. QR kód: QRCode for JavaScript (c) Kazuhiko Arase, MIT – `os/assets/qrcode.js`.
