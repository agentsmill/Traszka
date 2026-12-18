# Paczka zgłoszeniowa: Traszka Tycoon na CrazyGames

Wszystko, czego potrzeba do zgłoszenia gry w Developer Portal (https://developer.crazygames.com/games). Wymagania spisane
z dokumentacji portalu 2026-12-18; przed wysłaniem warto rzucić okiem, czy formularz nie zmienił pól.

## Co jest w paczce

| Plik | Do czego |
|---|---|
| `traszka-tycoon-crazygames.zip` | pliki gry do wgrania („Upload files”, `index.html` w korzeniu): 50 plików, ok. 7 MB |
| `cover-1920x1080.png`, `cover-800x1200.png`, `cover-800x800.png` | trzy obowiązkowe okładki (16:9, 2:3, 1:1), sam tytuł jako tekst |
| `preview-landscape.mp4`, `preview-portrait.mp4` | dwa obowiązkowe filmy: 1920×1080 i 1080×1620, ok. 17 s, bez dźwięku, pierwsza klatka to okładka |
| ten plik | teksty do formularza i lista kroków |

Zip i filmy nie są w repo (robią się na nowo jednym poleceniem), okładki i teksty są.

## Jak zbudować pliki gry

```bash
npm run build:crazygames
```

```bash
(cd dist-crazygames && zip -qr ../docs/portal/crazygames/traszka-tycoon-crazygames.zip .)
```

Build ląduje w `dist-crazygames/` (ścieżki względne, skrypt SDK w `<head>`). Przed każdym wgraniem: `npm run portal:smoke`
(atrapa portalu, prawdziwe SDK na localhost, SDK zablokowane, zwykła strona bez zmian; ok. 5 minut, bez okna).

Okładki i filmy nagrywa z prawdziwej gry skrypt (potrzebuje Google Chrome i `ffmpeg`):

```bash
npm run build && node scripts/portal-assets.mjs
```

Oba skrypty biorą Playwrighta z `PLAYWRIGHT_ROOT`, tak jak `npm run city:smoke`.

## Teksty do formularza (po angielsku)

**Title:** Traszka Tycoon

**Category:** Casual → Idle / Tycoon (jeśli formularz każe wybrać jedną: *Clicker* jako druga)

**Tags:** tycoon, idle, clicker, management, simulation, shop, business, 3D, mouse only, mobile

**Description:**

> Traszka Tycoon is a satirical convenience-store tycoon. You sign a franchise agreement with Head Office, open a tiny
> corner shop and try to make a living from whatever is left after Head Office takes its cut.
>
> Unload pallets, keep the shelves full, serve the morning rush at the till and survive the monthly statement. Buy
> equipment for cash or in instalments, renovate the shop, hire staff, add self-checkouts and robots, then rent a second
> and third location on the city map and grow a network. Head Office is always watching: weekly KPIs, a trust score, and
> a monthly sales plan that gets tougher the better you do.
>
> - A full 3D shop that fills with customers, staff and machines as you grow
> - Real franchise maths: turnover, margin, fees, instalments, a monthly statement you can actually read
> - A living city: footfall, districts, competing locations, shops that can be re-let
> - Daily event cards, network research and long-term goals
> - Comes back to you: your shift manager keeps earning while you are away
> - Plays in English and Polish, on desktop and mobile

**Controls:**

> - Left click / tap: serve customers, unload pallets, select things in the shop, press buttons
> - Drag: move the camera
> - Mouse wheel / pinch: zoom
> - Q / E: rotate the camera
> - Speed buttons (×1, ×2, ×4, ×8): change how fast time passes

## Ustawienia w formularzu

- **Orientation:** landscape i portrait (gra działa w obu). **Devices:** desktop, tablet, mobile.
- **SDK:** HTML5 SDK v3. Zdarzenia: `loadingStart/Stop`, `gameplayStart/Stop`, `happytime`, reklamy `midgame` i `rewarded`.
- **Progress Save / Data module:** włączone (gra zapisuje postęp w `SDK.data`; przy wyłączonym przełączniku zapis zostaje tylko w przeglądarce).
- **Multiplayer, logowanie, zakupy w grze:** brak.
- **Wiek:** w sklepie są alkohol i papierosy jako towar na półce (bez zachęty do używania, bez scen picia). W formularzu
  zaznacz to uczciwie; portal może nadać wyższą kategorię wiekową.
- **Zewnętrzne linki, cudze reklamy, znaki innych portali:** brak. Kopia na portalu nie rozmawia z naszym serwerem (ranking i Galeria są schowane).

## Kroki (to zostaje dla właściciela)

1. Załóż konto dewelopera na https://developer.crazygames.com i zaakceptuj ich warunki. Dane do wypłat (przelew albo PayPal) podasz tam sam.
2. „Submit a game” → wgraj zip, wklej teksty z tego pliku, dodaj trzy okładki i dwa filmy.
3. Otwórz podgląd portalu (QA tool) i sprawdź: gra rusza, w konsoli SDK widać `gameplayStart`, okno „Welcome back” ma dwa przyciski,
   „Head Office training” pokazuje reklamę testową i wypłaca podwójnie.
4. Wyślij do **Basic Launch**. Ten etap trwa 7–21 dni i **nie ma w nim reklam ani pieniędzy**: portal mierzy czas gry, powroty i to,
   ilu graczy w ogóle zaczyna grać.
5. Po Basic Launch portal zaprasza do **Full Launch** (kontrola jakości, SDK obowiązkowe). Dopiero od niego liczy się udział w przychodzie.
   Wypłata: od 100 euro, raz w miesiącu, 60 dni po zakończeniu miesiąca. Procent udziału portal podaje w umowie, nie w dokumentacji.

## Czego nie wiemy

- Ile dokładnie wynosi udział w przychodzie (portal nie publikuje liczby).
- Czy kontrola jakości przepuści satyrę na sieć franczyzową bez uwag (nazwy i grafika są własne, bez cudzych znaków).
- Ile zarobi gra: zależy od ruchu, jaki portal jej da po Basic Launch. Sensowny cel na start to przejść Basic Launch z czasem gry ponad 10 minut.
