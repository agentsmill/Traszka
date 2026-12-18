#!/usr/bin/env node
/*
 * Smoke kopii gry pod portal z grami (src/platform) w headless Chromium, bez okna. Buduje trzy kopie (`dist`, `dist-mock`, `dist-crazygames`),
 * stawia każdą na `vite preview` i sprawdza w czystej przeglądarce:
 *   A. atrapa portalu (`PORTAL=mock`): okno „Witaj z powrotem” ma dwa równe przyciski, „Szkolenie Centrali” pokazuje zasłonę i wypłaca
 *      wszystko podwójnie, zaraz po szkoleniu zamknięcie dnia nie daje przerwy, po odstępie (190 s) daje jedną: gra stoi pod zasłoną,
 *      portal dostaje `gameplayStop` i potem `gameplayStart`, a kolejne zamknięcie dnia zaraz po przerwie znów nic; nie ma „🏆” ani rankingu w ⚙;
 *   B. prawdziwe SDK CrazyGames na localhost (środowisko `local`, zamiast reklam plansza SDK): SDK wstaje, szkolenie wypłaca podwójnie,
 *      zapis gry trafia do modułu danych portalu, a po odstępie zamknięcie dnia prosi o przerwę;
 *   C. ta sama kopia z zablokowanym skryptem SDK (blokada reklam, awaria): gra rusza, jest zwykłe „Odbierz!”, bez przycisków reklamowych;
 *   D. nowy gracz na atrapie: ekran startowy bez „Startu rankingowego”;
 *   E. zwykła strona (`dist`): nic się nie zmieniło, czyli „Odbierz!”, „🏆” i „Start rankingowy” są na miejscu.
 * Do tego: zero zapytań do `/api/**` z kopii portalowych, zero błędów strony (`pageerror`) i lista hostów spoza localhost.
 *
 * Bezpieczeństwo: `/api/**` jest przerywane w każdym scenariuszu (smoke niczego nie wysyła do rankingu), a poza localhost wolno tylko
 * hostom `*.crazygames.com` w scenariuszu B (skrypt SDK); reszta jest przerywana i liczona. Zapis i meta gracza to wpisy `localStorage`
 * czystego kontekstu z fixture'a `src/game/fixtures/`.
 *
 * Uruchomienie: `npm run portal:smoke` (opcje: `--no-build` bierze kopie z dysku, `--quick` pomija czekanie na odstęp między reklamami).
 * Playwright i Chromium jak w `scripts/city-smoke.mjs` (`PLAYWRIGHT_ROOT`, `CITY_SMOKE_CHROMIUM`); bez Chromium z Playwrighta bierze
 * zainstalowane Google Chrome. Wynik i zrzuty: `.smoke/portal/`.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FIXTURES, LAUNCH_ARGS, chromiumExecutable, fixtureSave, loadPlaywright, metaFor, previewReady, tutorialMemory } from './city-smoke.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, '.smoke', 'portal');
const VITE = join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
/** Odstęp między reklamami z `src/platform/adBreaks.ts` (`MIDGAME_MIN_GAP_MS`) z zapasem na zegar strony. */
const GAP_MS = 190_000 + 4_000;
const COPIES = { own: { portal: '', port: 4331 }, mock: { portal: 'mock', port: 4332 }, crazygames: { portal: 'crazygames', port: 4333 } };
const WATCH = '🎬 Szkolenie Centrali: wszystko ×2';
const PLAIN = 'Odbierz bez szkolenia';
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const args = new Set(process.argv.slice(2));

// ——— kopie gry i serwery ———

const envFor = (portal) => ({ ...process.env, PORTAL: portal });
function build(portal) {
  const r = spawnSync(process.execPath, [VITE, 'build'], { cwd: ROOT, env: envFor(portal), encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`vite build (PORTAL=${portal || 'brak'}) nie przeszedł:\n${(r.stderr || r.stdout).slice(-600)}`);
}
async function startPreview({ portal, port }) {
  const proc = spawn(process.execPath, [VITE, 'preview', '--port', String(port), '--strictPort', '--host', 'localhost'], {
    cwd: ROOT, env: envFor(portal), stdio: ['ignore', 'pipe', 'pipe'], detached: true,
  });
  let log = '';
  proc.stdout.on('data', (d) => { log += d; });
  proc.stderr.on('data', (d) => { log += d; });
  for (let i = 0; i < 150; i++) {
    if (proc.exitCode !== null) break;
    if (previewReady(log, port)) return proc;
    await sleep(200);
  }
  stopPreview(proc);
  throw new Error(`vite preview nie wstał na porcie ${port}: ${log.trim().slice(-300)}`);
}
function stopPreview(proc) {
  try { process.kill(-proc.pid, 'SIGTERM'); } catch { try { proc.kill(); } catch { /* już zamknięty */ } }
}

// ——— strona ———

/** Wynik scenariusza: lista sprawdzeń `[ok, opis]` i notatki do raportu. */
const scenario = (name) => ({ name, checks: [], notes: [] });
const check = (s, ok, what) => { s.checks.push([!!ok, what]); if (!ok) console.log(`  ✗ [${s.name}] ${what}`); };

/**
 * Czysta karta na kopii `copy`: wpisy `localStorage` wstawione raz (przeładowanie ich nie nadpisuje), `/api/**` przerywane i liczone,
 * hosty spoza localhost przerywane, chyba że pasują do `allow`.
 */
async function openPage(browser, copy, { entries = {}, allow = null, query = '' } = {}) {
  const context = await browser.newContext({ locale: 'pl-PL', viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  await context.addInitScript((items) => {
    if (localStorage.getItem('smoke:seeded')) return;
    for (const [k, v] of Object.entries(items)) localStorage.setItem(k, v);
    localStorage.setItem('smoke:seeded', '1');
  }, entries);
  const page = await context.newPage();
  const seen = { api: 0, external: new Map(), blocked: new Map(), errors: [], console: [] };
  const bump = (map, host) => map.set(host, (map.get(host) ?? 0) + 1);
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === 'localhost') {
      if (url.pathname.startsWith('/api/')) { seen.api++; return route.abort(); }
      return route.continue();
    }
    if (url.protocol === 'data:' || url.protocol === 'blob:') return route.continue();
    if (allow?.test(url.hostname)) { bump(seen.external, url.hostname); return route.continue(); }
    bump(seen.blocked, url.hostname);
    return route.abort();
  });
  page.on('pageerror', (e) => { seen.errors.push(String(e.message).split('\n')[0]); });
  page.on('console', (m) => { seen.console.push(`${m.type()}: ${m.text().slice(0, 200)}`); });
  await page.goto(`http://localhost:${copy.port}/?debug=1${query}`);
  return { context, page, seen };
}

const hasText = (page, text) => page.evaluate((t) => document.body.innerText.includes(t), text);
const buttonTexts = (page, scope = 'body') => page.evaluate((s) => [...document.querySelectorAll(`${s} button`)].map((b) => b.innerText.trim()), scope);
const clickButton = (page, text) => page.evaluate((t) => {
  const b = [...document.querySelectorAll('button')].find((x) => x.innerText.trim() === t && !x.disabled);
  if (!b) return false;
  b.click();
  return true;
}, text);
const state = (page) => page.evaluate(() => {
  const g = window.traszkaGame;
  const e = g?.session?.econ;
  return e ? { cash: e.cash, ogonki: e.ogonki, minute: e.minute, log: g.portal?.log ? [...g.portal.log] : null, portal: g.portal ? { id: g.portal.id, ads: g.portal.ads, online: g.portal.online } : null } : null;
});
async function waitFor(fn, timeout, step = 250) {
  const end = Date.now() + timeout;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) return null;
    await sleep(step);
  }
}
/** Ile klatek (`requestAnimationFrame`) strona narysowała w `ms` (notatka do raportu: na rendererze programowym to ok. klatki na sekundę). */
const framesIn = (page, ms) => page.evaluate((span) => new Promise((resolve) => {
  let n = 0;
  let live = true;
  const tick = () => { if (live) { n++; requestAnimationFrame(tick); } };
  requestAnimationFrame(tick);
  setTimeout(() => { live = false; resolve(n); }, span);
}), ms);
const curtain = (page) => page.evaluate(() => !!document.querySelector('.tt-adbreak'));
/** Zamyka okna, które zatrzymują grę (wpisy „OK”, karta decyzji, raporty), żeby zamknięcie dnia mogło dać przerwę. Zasłony reklamy nie rusza. */
async function dismissWindows(page) {
  for (let i = 0; i < 12; i++) {
    if (await curtain(page)) return;
    const clicked = await page.evaluate(() => {
      const labels = ['OK', 'Zatwierdź', 'Zaczynamy', 'Odbierz!', 'Dalej', 'Zamknij', 'Rozumiem'];
      const b = [...document.querySelectorAll('.tt-modal button, .tt-backdrop button, [role="dialog"] button')].find((x) => labels.includes(x.innerText.trim()) && !x.disabled);
      if (!b) return false;
      b.click();
      return true;
    });
    if (!clicked) return;
    await sleep(150);
  }
}
/** Minuta doby, w której sklep zamyka dzień (`OPEN_TO` w symulacji: 23:00). */
const DAY_CLOSE = 23 * 60;
/**
 * Przewija grę do najbliższego zamknięcia dnia: najpierw tuż przed 23:00, potem (po zamknięciu okien, które po drodze wyskoczyły)
 * przez samo zamknięcie. Zwraca, czy pojawiła się zasłona reklamy.
 */
async function skipDayClose(page) {
  const minute = (await state(page)).minute;
  const left = ((DAY_CLOSE - (minute % 1440) + 1440) % 1440) || 1440;
  if (left > 2) await page.evaluate((m) => window.traszkaGame.skip(m), left - 2);
  await dismissWindows(page);
  for (let i = 0; i < 4; i++) {   // karta decyzji zatrzymuje przewijanie: po jej zamknięciu próbujemy dalej
    await page.evaluate(() => window.traszkaGame.skip(2));
    if (await waitFor(() => curtain(page), 600, 60)) return true;
    if (((await state(page)).minute % 1440) !== DAY_CLOSE - 2 && ((await state(page)).minute % 1440) >= DAY_CLOSE) return false;
    await dismissWindows(page);
  }
  return false;
}
const shot = (page, name) => page.screenshot({ path: join(OUT, `${name}.png`) }).catch(() => {});

/** Zapis i meta gracza, który wraca po pięciu godzinach bez odebranej premii dziennej: startuje od okna „Witaj z powrotem”. */
function returningPlayer() {
  const fixture = fixtureSave(FIXTURES.przedStatusem);
  const meta = metaFor(Date.now() - 5 * 3_600_000);
  return {
    seed: fixture.seed,
    entries: {
      'traszka:meta': JSON.stringify(meta), 'traszka:tutorial': JSON.stringify(tutorialMemory(false)), 'traszka:lang': 'pl',
      [`traszka:save:${fixture.seed}`]: fixture.text,
    },
  };
}

// ——— scenariusze ———

/** Okno powitalne z reklamą z nagrodą i przerwy przy zamknięciu dnia; wspólne dla atrapy (A) i prawdziwego SDK na localhost (B). */
async function adsScenario(browser, copy, name, { allow = null, query = '', adTimeout = 20_000 } = {}) {
  const s = scenario(name);
  const player = returningPlayer();
  const { context, page, seen } = await openPage(browser, copy, { entries: player.entries, allow, query: `&seed=${encodeURIComponent(player.seed)}${query}` });
  try {
    const ready = await waitFor(async () => (await state(page)) && (await hasText(page, 'Witaj z powrotem')), 90_000);
    check(s, ready, 'gra wstaje i pokazuje „Witaj z powrotem”');
    if (!ready) { await shot(page, `${name}-brak-okna`); return { s, seen, context }; }
    console.log(`  [${name}] gra stoi, okno powitalne jest`);
    const before = await state(page);
    check(s, before.portal?.ads === true && before.portal.online === false, `portal: reklamy włączone, bez własnego serwera (${JSON.stringify(before.portal)})`);
    const buttons = (await buttonTexts(page)).filter((b) => b === WATCH || b === PLAIN || b === 'Odbierz!');
    check(s, JSON.stringify(buttons) === JSON.stringify([WATCH, PLAIN]), `okno ma dwa przyciski: szkolenie i odbiór bez szkolenia (${buttons.join(' | ')})`);
    const same = await page.evaluate(([a, b]) => {
      const find = (t) => [...document.querySelectorAll('button')].find((x) => x.innerText.trim() === t);
      const [x, y] = [find(a), find(b)].map((el) => { const r = el.getBoundingClientRect(); const c = getComputedStyle(el); return [Math.round(r.width), Math.round(r.height), c.fontSize, c.backgroundColor, c.color].join(','); });
      return x === y ? true : `${x} ≠ ${y}`;
    }, [WATCH, PLAIN]);
    check(s, same === true, `oba przyciski mają ten sam rozmiar, czcionkę i kolor (${same})`);
    check(s, await hasText(page, 'krótki film reklamowy'), 'okno mówi wprost, że szkolenie to film reklamowy');
    await shot(page, `${name}-1-witaj`);

    // szkolenie: zasłona, potem podwójna wypłata
    await clickButton(page, WATCH);
    const shown = await waitFor(() => curtain(page), 5_000, 50);
    check(s, shown, 'po kliknięciu szkolenia gra staje pod zasłoną przerwy');
    await shot(page, `${name}-2-szkolenie`);
    const gone = await waitFor(async () => !(await curtain(page)), adTimeout);
    check(s, gone, 'zasłona znika po reklamie');
    const closed = await waitFor(async () => !(await hasText(page, 'Witaj z powrotem')), 3_000);
    check(s, closed, 'okno powitalne zamyka się po obejrzanym szkoleniu');
    const after = await state(page);
    s.reward = { cash: after.cash - before.cash, ogonki: after.ogonki - before.ogonki };
    check(s, s.reward.ogonki > 0 && s.reward.ogonki % 2 === 0, `Ogonki z nagrody są podwojone (+${s.reward.ogonki})`);
    const rewardedAt = Date.now();

    check(s, !(await hasText(page, '🏆')), 'pasek gry nie ma przycisku rankingu „🏆”');
    await dismissWindows(page);

    // zaraz po szkoleniu zamknięcie dnia nie daje przerwy (odstęp liczy się od końca ostatniej reklamy)
    const early = await skipDayClose(page);
    check(s, !early, 'zamknięcie dnia zaraz po szkoleniu nie pokazuje reklamy');
    if (early) await waitFor(async () => !(await curtain(page)), adTimeout);

    if (args.has('--quick')) { s.notes.push('--quick: bez czekania na odstęp, przerwa przy zamknięciu dnia niesprawdzona'); return { s, seen, page, context }; }
    console.log(`  [${name}] szkolenie sprawdzone, czekam na odstęp między reklamami (${Math.round(GAP_MS / 1000)} s)`);
    // Na czas czekania gra stoi na pauzie: doba gry trwa ok. 200 s, czyli prawie tyle co odstęp, więc bez pauzy dzień zamknąłby się sam
    // tuż przed sprawdzeniem i przerwa poszłaby w swoim naturalnym momencie, zanim skrypt zdąży na nią popatrzeć.
    await dismissWindows(page);
    check(s, await clickButton(page, '❚❚'), 'pauza na czas czekania na odstęp');
    const pausedAt = (await state(page)).minute;
    while (Date.now() - rewardedAt < GAP_MS) await sleep(2_000);
    check(s, (await state(page)).minute === pausedAt, 'na pauzie czas gry stoi');
    const logBefore = (await state(page)).log;
    const consoleBefore = seen.console.length;
    await clickButton(page, '×1');
    // sama liczba klatek niczego nie rozstrzyga (renderer programowy rysuje ok. klatki na sekundę); o tym, że pętla gry żyje, mówią
    // zdarzenia portalu niżej, bo `gameplayStop` pod zasłoną wysyła właśnie pętla klatek
    s.notes.push(`klatki po zdjęciu pauzy: ${await framesIn(page, 1_500)} w 1,5 s`);
    const midgame = await skipDayClose(page);
    check(s, midgame, 'po odstępie zamknięcie dnia pokazuje przerwę reklamową');
    if (!midgame) {
      await shot(page, `${name}-brak-przerwy`);
      const st = await state(page);
      const open = await page.evaluate(() => [...document.querySelectorAll('h2, h3')].map((h) => h.innerText.trim()).slice(0, 6).join(' | '));
      s.notes.push(`brak przerwy: minuta doby ${st.minute % 1440}, nagłówki na ekranie: ${open || 'brak'}, portal ${JSON.stringify(st.portal)}`);
      s.notes.push(`konsola po odstępie: ${seen.console.slice(consoleBefore).map((l) => l.replace(/background-color:[^;]*;|border-radius:[^;]*;|padding:[^;]*;|color:[^;]*;?|%c/g, '').replace(/\s+/g, ' ')).slice(-12).join(' ⏎ ') || 'brak'}`);
    }
    if (midgame) {
      await shot(page, `${name}-3-przerwa`);
      const m1 = (await state(page)).minute;
      await sleep(700);
      const still = await curtain(page);
      const m2 = (await state(page)).minute;
      check(s, !still || m1 === m2, `pod zasłoną czas gry stoi (${m1} → ${m2})`);
      check(s, await waitFor(async () => !(await curtain(page)), adTimeout), 'przerwa się kończy i zasłona znika');
      await dismissWindows(page);
      await sleep(600);
      const log = (await state(page)).log;
      if (log) {
        const tail = log.slice(logBefore.length);
        const at = tail.indexOf('midgame');
        const stop = tail.indexOf('gameplayStop', at);
        check(s, at >= 0 && tail.filter((x) => x === 'midgame').length === 1, `portal dostał jedną prośbę o przerwę (${tail.join(', ')})`);
        const resumed = tail.indexOf('gameplayStart');
        check(s, resumed >= 0 && resumed < at, 'po zdjęciu pauzy portal dostał gameplayStart');
        check(s, stop > at && tail.indexOf('gameplayStart', stop) > stop, 'na czas przerwy portal dostał gameplayStop, a po niej gameplayStart');
      }
      const again = await skipDayClose(page);
      check(s, !again, 'następne zamknięcie dnia zaraz po przerwie nie pokazuje drugiej reklamy');
    }
    const end = await state(page);
    if (end.log) s.notes.push(`zdarzenia portalu: ${end.log.join(', ')}`);
    return { s, seen, page, context };
  } catch (error) {
    check(s, false, `scenariusz przerwany: ${String(error.message).split('\n')[0]}`);
    await shot(page, `${name}-blad`);
    return { s, seen, context };
  }
}

async function finish(result, { apiMustBeZero = true } = {}) {
  const { s, seen } = result;
  if (apiMustBeZero) check(s, seen.api === 0, `zero zapytań do /api (${seen.api})`);
  check(s, seen.errors.length === 0, `zero błędów strony (${seen.errors.join(' | ') || 'brak'})`);
  if (seen.external.size) s.notes.push(`hosty spoza localhost (przepuszczone): ${[...seen.external].map(([h, n]) => `${h} ×${n}`).join(', ')}`);
  if (seen.blocked.size) s.notes.push(`hosty spoza localhost (zablokowane): ${[...seen.blocked].map(([h, n]) => `${h} ×${n}`).join(', ')}`);
  return s;
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  if (!args.has('--no-build')) for (const copy of Object.values(COPIES)) { console.log(`build: PORTAL=${copy.portal || '(własna strona)'}`); build(copy.portal); }
  const { chromium } = loadPlaywright();
  const executablePath = chromiumExecutable() ?? (existsSync(CHROME) ? CHROME : undefined);
  const launch = () => chromium.launch({ headless: true, args: LAUNCH_ARGS, ...(executablePath ? { executablePath } : {}) });
  // Dwie przeglądarki: A i B biegną naraz, każda karta jest wtedy jedyną („na wierzchu”) w swojej przeglądarce i żadna nie czeka na drugą.
  const [browser, second] = await Promise.all([launch(), launch()]);
  const servers = [];
  const results = [];
  try {
    for (const copy of Object.values(COPIES)) servers.push(await startPreview(copy));

    // A i B czekają na odstęp między reklamami, więc biegną razem
    const [a, b] = await Promise.all([
      adsScenario(browser, COPIES.mock, 'A-atrapa', { query: '&adMs=3500' }),
      adsScenario(second, COPIES.crazygames, 'B-sdk-local', { allow: /(^|\.)crazygames\.com$/, adTimeout: 90_000 }),
    ]);
    if (a.page) {
      await dismissWindows(a.page);
      await a.page.evaluate(() => { [...document.querySelectorAll('button')].find((x) => x.getAttribute('aria-label') === 'Ustawienia' || x.innerText.trim() === '⚙')?.click(); });
      await sleep(400);
      check(a.s, await hasText(a.page, 'Dźwięk'), 'okno ustawień się otwiera');
      const texts = await buttonTexts(a.page);
      check(a.s, !texts.includes('Ranking') && !texts.includes('Kod odzyskiwania i zapis'), 'w ustawieniach nie ma rankingu ani kodu odzyskiwania');
      await shot(a.page, 'A-atrapa-4-ustawienia');
    }
    if (b.page) {
      const sdk = await b.page.evaluate(async () => {
        const sdk = window.CrazyGames?.SDK;
        if (!sdk) return null;
        let index = null;
        try { index = await sdk.data.getItem('traszka:keys'); } catch (e) { index = `błąd: ${e?.message ?? e}`; }
        return { environment: sdk.environment, index };
      });
      check(b.s, sdk?.environment === 'local', `SDK CrazyGames wstało w środowisku local (${sdk?.environment})`);
      check(b.s, typeof sdk?.index === 'string' && sdk.index.includes('traszka:meta') && sdk.index.includes('traszka:save:'), `zapis gry jest w module danych portalu (${String(sdk?.index).slice(0, 120)})`);
      b.s.notes.push(`konsola SDK: ${b.seen.console.filter((l) => /crazy|sdk|gameplay|ad/i.test(l)).slice(0, 14).join(' ⏎ ') || 'brak'}`);
    }
    if (a.s.reward && b.s.reward) check(b.s, a.s.reward.ogonki === b.s.reward.ogonki, `nagroda z prawdziwego SDK jest taka sama jak z atrapy (+${b.s.reward.ogonki} 🦎)`);
    results.push(await finish(a), await finish(b));
    for (const r of [a, b]) await r.context?.close();
    await second.close().catch(() => {});

    // C: kopia portalowa bez SDK (skrypt zablokowany)
    console.log('  [C] kopia portalowa z zablokowanym SDK');
    {
      const s = scenario('C-sdk-zablokowane');
      const player = returningPlayer();
      const { context, page, seen } = await openPage(browser, COPIES.crazygames, { entries: player.entries, query: `&seed=${encodeURIComponent(player.seed)}` });
      const ready = await waitFor(async () => (await state(page)) && (await hasText(page, 'Witaj z powrotem')), 90_000);
      check(s, ready, 'gra wstaje bez SDK portalu');
      if (ready) {
        const st = await state(page);
        check(s, st.portal?.ads === false && st.portal.online === false, `bez reklam i bez własnego serwera (${JSON.stringify(st.portal)})`);
        const buttons = (await buttonTexts(page)).filter((x) => x === WATCH || x === PLAIN || x === 'Odbierz!');
        check(s, JSON.stringify(buttons) === JSON.stringify(['Odbierz!']), `okno ma samo „Odbierz!” (${buttons.join(' | ')})`);
        await clickButton(page, 'Odbierz!');
        await sleep(300);
        const after = await state(page);
        check(s, after.ogonki > st.ogonki, 'zwykły odbiór działa');
        s.plain = after.ogonki - st.ogonki;
        if (a.s.reward) check(s, a.s.reward.ogonki === 2 * s.plain, `szkolenie dało dokładnie dwa razy tyle Ogonków co zwykły odbiór (${a.s.reward.ogonki} wobec ${s.plain})`);
      }
      await shot(page, 'C-bez-sdk');
      results.push(await finish({ s, seen }));
      await context.close();
    }

    // D: nowy gracz na atrapie, ekran startowy
    console.log('  [D] nowy gracz na atrapie');
    {
      const s = scenario('D-nowy-gracz-portal');
      const { context, page, seen } = await openPage(browser, COPIES.mock, { entries: { 'traszka:lang': 'pl' } });
      const ready = await waitFor(() => hasText(page, 'Otwieramy sklep!'), 90_000);
      check(s, ready, 'nowy gracz widzi ekran startowy');
      check(s, !(await hasText(page, 'Start rankingowy')) && !(await hasText(page, 'Seed tygodnia')), 'bez „Startu rankingowego” i „Seeda tygodnia”');
      await shot(page, 'D-start-portal');
      results.push(await finish({ s, seen }));
      await context.close();
    }

    // E: zwykła strona bez zmian
    console.log('  [E] własna strona');
    {
      const s = scenario('E-wlasna-strona');
      const player = returningPlayer();
      const { context, page, seen } = await openPage(browser, COPIES.own, { entries: player.entries, query: `&seed=${encodeURIComponent(player.seed)}` });
      const ready = await waitFor(async () => (await state(page)) && (await hasText(page, 'Witaj z powrotem')), 90_000);
      check(s, ready, 'gra wstaje');
      if (ready) {
        const st = await state(page);
        check(s, st.portal?.id === 'none' && st.portal.ads === false && st.portal.online === true, `własna strona: bez portalu, z własnym serwerem (${JSON.stringify(st.portal)})`);
        const buttons = (await buttonTexts(page)).filter((x) => x === WATCH || x === PLAIN || x === 'Odbierz!');
        check(s, JSON.stringify(buttons) === JSON.stringify(['Odbierz!']), `okno ma samo „Odbierz!” (${buttons.join(' | ')})`);
        check(s, await hasText(page, '🏆'), 'pasek gry ma „🏆”');
        check(s, !(await page.evaluate(() => !!document.querySelector('script[src*="crazygames"]'))), 'strona nie wczytuje SDK portalu');
      }
      await context.close();
      const fresh = await openPage(browser, COPIES.own, { entries: { 'traszka:lang': 'pl' } });
      check(s, await waitFor(() => hasText(fresh.page, 'Start rankingowy'), 90_000), 'ekran startowy ma „Start rankingowy”');
      check(s, fresh.seen.errors.length === 0, `zero błędów strony u nowego gracza (${fresh.seen.errors.join(' | ') || 'brak'})`);
      await fresh.context.close();
      results.push(await finish({ s, seen }, { apiMustBeZero: false }));
    }
  } finally {
    await browser.close().catch(() => {});
    await second.close().catch(() => {});
    for (const proc of servers) stopPreview(proc);
  }

  let failed = 0;
  const lines = [];
  for (const s of results) {
    const bad = s.checks.filter(([ok]) => !ok);
    failed += bad.length;
    lines.push(`${bad.length ? '✗' : '✓'} ${s.name}: ${s.checks.length - bad.length}/${s.checks.length}`);
    for (const [ok, what] of s.checks) lines.push(`    ${ok ? '✓' : '✗'} ${what}`);
    for (const note of s.notes) lines.push(`    · ${note}`);
  }
  lines.push(failed ? `\nNIE PRZESZŁO: ${failed}` : '\nWszystko przeszło.');
  const report = lines.join('\n');
  writeFileSync(join(OUT, 'wynik.txt'), `${report}\n`);
  console.log(report);
  process.exitCode = failed ? 1 : 0;
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
