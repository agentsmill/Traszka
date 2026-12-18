# Zarabianie: kopia gry na portalu CrazyGames — projekt

**Data:** 2026-12-18. **Podstawa:** `main` 170dc90 (`SIM_VERSION` 7, `FIRM_SAVE_SCHEMA` 4, bez zmian w tym etapie).
**Stan:** zbudowane na gałęzi `claude/portal-crazygames`. Właściciel wybrał drogę „przez portal, od a do z” i nie chciał pytań
po drodze, więc szczegóły rozstrzyga autor. `Ruling:` to rozstrzygnięcie autora (decyzja — dlaczego — koszt pomyłki),
**[W]** to decyzja właściciela, **[?]** to rzecz, której nie dało się potwierdzić w dokumentacji portalu (stan na 2026-12-18).

## 1. Cel

Gra ma przynosić prawdziwe pieniądze **[W]**. Najkrótsza droga dla darmowej gry w przeglądarce to portal z grami, który sam
sprzedaje reklamy i dzieli się przychodem. Pierwszy portal to CrazyGames: przyjmuje gry bez wyłączności, sam hostuje pliki,
a twórca dostaje udział z reklam pokazanych w jego grze.

Nie-cele tego etapu: płatności w grze, reklamy na własnej stronie (traszka.vercel.app stoi na darmowym planie Vercela, który
nie pozwala na użytek komercyjny), drugi portal, zmiany w symulacji i balansie.

## 2. Jak działa portal (to, co wiąże projekt)

- Dwa etapy. **Basic Launch**: gra jest widoczna dla części ruchu przez 7–21 dni, reklamy są wyłączone, SDK nie jest
  wymagane. **Full Launch**: pełne wymagania i kontrola jakości, SDK obowiązkowe, od tego etapu jest udział w przychodzie.
  Portal ocenia grę po czasie gry (punkt odniesienia: ponad 10 min), powrotach następnego dnia i tym, ilu graczy w ogóle zaczyna grać.
- Technicznie: do 250 MB i 1500 plików, pierwsze pobranie do 50 MB (nasz build ma ok. 6,4 MB), tylko ścieżki względne,
  angielski obowiązkowy, bez własnego przycisku pełnego ekranu, bez linków do innych stron z grami i bez cudzych reklam.
- Reklamy: przerwa (`midgame`) tylko w naturalnej pauzie i nie częściej niż co 3 minuty (portal sam tego pilnuje), reklama
  z nagrodą (`rewarded`) tylko z wyboru gracza, opisana wprost jako film, z równorzędną opcją bez reklamy; nagroda dopiero
  po obejrzeniu do końca; dźwięk gry cichnie na czas reklamy; z blokadą reklam gra ma działać, a przyciski reklamowe znikają.
- Zapis: na etapie Full Launch postęp gracza ma leżeć w module danych SDK (`SDK.data`, API jak `localStorage`, limit 1 MB).
- **[?]** Procent udziału w przychodzie nie jest podany publicznie. Wypłata: od 100 euro, co miesiąc, 60 dni po miesiącu.
- **[?]** Dokumentacja nie mówi wprost, czy gra może rozmawiać z własnym serwerem (ranking). Logowania spoza portalu nie wolno.

## 3. Rozstrzygnięcia

`Ruling: jedna baza kodu, osobny build pod portal (PORTAL=crazygames → dist-crazygames/), wybierany stałą __PORTAL__ w czasie budowania — własna strona nie może dostać ani skryptu SDK, ani ani jednej reklamy, a portal nie może dostać rankingu; stała znika z bundla własnej strony — koszt pomyłki: dwa buildy do sprawdzenia przy każdym wydaniu (pilnuje tego `npm run portal:smoke`).`

`Ruling: cała wiedza o portalu siedzi w src/platform za interfejsem Portal (nonePortal, atrapa, adapter CrazyGames) — drugi portal (np. Poki) to jeden nowy adapter, a testy i smoke nie potrzebują sieci — koszt pomyłki: żaden istotny, warstwa ma ok. 500 linii.`

`Ruling: reklamy nie dotykają symulacji — przerwa to tylko zasłona, która zatrzymuje grę jak każde okno (ui.adBreak w isWindowOpen), a nagroda idzie tą samą drogą co dotychczasowa premia „Witaj z powrotem” (poza dziennikiem biegu) — SIM_VERSION, zapis i sędzia rankingu zostają nietknięte — koszt pomyłki: brak.`

`Ruling: przerwa reklamowa tylko przy zamknięciu dnia sklepu i po zamknięciu raportu miesiąca, nie częściej niż co 190 s, pierwsza najwcześniej 190 s po starcie gry; nigdy pod oknem, w samouczku, po końcu gry ani w benchmarku — to jedyne chwile, w których gracz i tak odkłada ręce, a doba gry trwa ok. 3 min 20 s, więc wychodzi mniej więcej jedna przerwa na dobę gry — koszt pomyłki: za rzadko to mniejszy przychód (do strojenia jedną stałą MIDGAME_MIN_GAP_MS), za często to odpływ graczy i uwagi kontroli jakości portalu.`

`Ruling: jedna reklama z nagrodą w v1 — „Szkolenie Centrali” w oknie „Witaj z powrotem” podwaja wszystko z tego okna (zarobek z nieobecności i premię dzienną); obok stoi równy przycisk „Odbierz bez szkolenia” — okno już istnieje, już jest poza dziennikiem biegu i trafia w gracza, który wraca (portal premiuje powroty); satyra zostaje w tonie gry — koszt pomyłki: jedno miejsce to mało wyświetleń; druga dźwignia (miesięczna „premia za szkolenie” w raporcie) jest odłożona, żeby nie ruszać balansu bez danych.`

`Ruling: kopia na portalu nie ma funkcji własnego serwera (ranking, seed tygodnia, Galeria sław, kod odzyskiwania zapisu są schowane; milion kończy się zwykłym wpisem „OK”) — pod adresem portalu /api nie jest nasze, traszka.vercel.app stoi za ochroną Vercela i na planie bez użytku komercyjnego, a zasady portalu dla własnego serwera są niepotwierdzone — koszt pomyłki: gracze z portalu nie widzą rankingu; da się to odwrócić jednym polem Portal.online, gdy portal potwierdzi zasady, a serwer stanie na płatnym planie.`

`Ruling: zapis zostaje w localStorage, a w buildzie portalowym lustro (storageMirror.ts) kopiuje klucze traszka:* do modułu danych portalu i przy starcie odbiera je z konta gracza (portal wygrywa z przeglądarką) — sześć modułów gry pisze wprost do localStorage i nie ma powodu ich przepisywać; lustro nigdy nie rzuca — koszt pomyłki: gracz zalogowany na dwóch urządzeniach dostaje stan z tego, które zapisało ostatnie (bez scalania).`

`Ruling: język — wybór gracza, potem język z konta portalu, potem przeglądarka — portal wymaga angielskiego dla gości spoza Polski, a gra ma oba języki — koszt pomyłki: brak.`

`Ruling: SDK, które nie wstało (blokada, awaria, obca domena), nie zatrzymuje gry — kopia gra wtedy bez reklam i bez własnego serwera; każde wywołanie SDK jest w try/catch, a prośba o reklamę ma limit czasu (10 s na start, 150 s na całość) — koszt pomyłki: przy awarii SDK nie ma przychodu, ale gracz gra.`

## 4. Co zostało do decyzji właściciela

1. Konto dewelopera CrazyGames, akceptacja ich regulaminu i samo zgłoszenie (paczka: `docs/portal/crazygames/`).
2. Scalenie gałęzi do `main` (wdraża produkcję; własna strona zachowuje się jak dotąd).
3. Po pierwszych danych z portalu: odstęp między przerwami, druga reklama z nagrodą, krótszy ekran startowy
   (nick i wybór kasjera to tarcie przed pierwszą minutą gry, a portal liczy, ilu graczy w ogóle zaczyna).
4. Czy po Full Launch otworzyć ranking dla graczy z portalu (wymaga płatnego planu serwera i potwierdzenia zasad).

## 5. Sprawdzenie

`npm test` (testy warstwy portalu, okna powitalnego, podwójnej premii), `npm run portal:smoke` (atrapa, prawdziwe SDK
w środowisku `local`, SDK zablokowane, nowy gracz, własna strona bez zmian). Wynik smoke'a: `.smoke/portal/wynik.txt`.
