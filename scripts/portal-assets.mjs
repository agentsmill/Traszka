#!/usr/bin/env node
/*
 * Okładki i filmy do zgłoszenia gry na portal z grami (docs/portal/crazygames/): trzy okładki (1920×1080, 800×1200, 800×800, sam tytuł
 * jako tekst) i dwa nieme filmy 1080p (poziomy 16:9 i pionowy 2:3, pierwsza klatka to okładka). Wszystko z prawdziwej gry: `vite preview`
 * na zbudowanym `dist`, Chrome bez okna z kartą graficzną (film ma płynąć, więc nie swiftshader), zapis z fixture'a z rozbudowanym sklepem.
 *
 * Uruchomienie: `npm run build && node scripts/portal-assets.mjs` (opcje: `--covers` albo `--videos` robi tylko jedno). Potrzebuje
 * Google Chrome, `ffmpeg` w PATH i Playwrighta jak `scripts/city-smoke.mjs` (`PLAYWRIGHT_ROOT`). Pliki robocze: `.smoke/portal-assets/`.
 * Niczego nie wysyła: `/api/**` i wszystko spoza localhost jest przerywane.
 */
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FIXTURES, fixtureSave, loadPlaywright, metaFor, previewReady, tutorialMemory, withRemont } from './city-smoke.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'docs', 'portal', 'crazygames');
const WORK = join(ROOT, '.smoke', 'portal-assets');
const VITE = join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
const CHROME = process.env.CITY_SMOKE_CHROMIUM ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = 4341;
const TITLE = ['Traszka', 'Tycoon'];
const COVERS = [
  { name: 'cover-1920x1080', w: 1920, h: 1080, view: { w: 1280, h: 720 }, zoom: 0.8, title: 150 },
  { name: 'cover-800x1200', w: 800, h: 1200, view: { w: 600, h: 900 }, zoom: 1.15, title: 118 },
  { name: 'cover-800x800', w: 800, h: 800, view: { w: 700, h: 700 }, zoom: 1.0, title: 104 },
];
const VIDEOS = [
  // okno ma rozmiar filmu w pikselach CSS: podgląd karty (screencast) oddaje klatki w tej rozdzielczości, bez `deviceScaleFactor`
  { name: 'preview-landscape', w: 1920, h: 1080, view: { w: 1920, h: 1080 }, dsf: 1, mobile: false, cover: 'cover-1920x1080' },
  { name: 'preview-portrait', w: 1080, h: 1620, view: { w: 1080, h: 1620 }, dsf: 1, mobile: true, cover: 'cover-800x1200' },
];
const MOBILE_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const args = new Set(process.argv.slice(2));
const want = (what) => (!args.has('--covers') && !args.has('--videos')) || args.has(`--${what}`);

function ffmpeg(argv) {
  const r = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', ...argv], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`ffmpeg: ${(r.stderr || String(r.error)).slice(-400)}`);
}

async function startPreview() {
  const proc = spawn(process.execPath, [VITE, 'preview', '--port', String(PORT), '--strictPort', '--host', 'localhost'], {
    cwd: ROOT, env: { ...process.env, PORTAL: '' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  proc.stdout.on('data', (d) => { log += d; });
  proc.stderr.on('data', (d) => { log += d; });
  for (let i = 0; i < 150 && proc.exitCode === null; i++) {
    if (previewReady(log, PORT)) return proc;
    await sleep(200);
  }
  proc.kill();
  throw new Error(`vite preview nie wstał na porcie ${PORT} (zbuduj grę: npm run build): ${log.trim().slice(-200)}`);
}

/** Sklep z zapisu, który pokazujemy (`save-v3-dwa-sklepy.json`: #1 zamknięty, #2 otwarty). */
const STORE_ID = 2;

/**
 * Kopia zapisu z ruchem jak przy zrzucie Traszkomonów (karta dnia „Bez limitu”: +1,6 ruchu) przez cały następny dzień, żeby w kadrze
 * był tłum, jaki gracz widuje w grze, a nie pusta sala sklepu z niskim zaufaniem (ten sam zabieg co `saveWithCardDrop` w smoke'u miasta).
 */
function withRush(saveText) {
  const save = JSON.parse(saveText);
  const store = save.stores.find((x) => x.id === STORE_ID);
  const cards = store.econ.tycoon.cards;
  const day = Math.floor(store.econ.minute / 1440) + 1;
  cards.active.push({ kind: 'traffic', value: 1.6, from: day * 1440 + 6 * 60, until: day * 1440 + 21 * 60, seq: cards.seq });
  return JSON.stringify(save);
}

/** Zapis z rozbudowanym sklepem (remont 4, poziom 30) i meta gracza bez okna powitalnego (premia dzienna już odebrana), po angielsku. */
function storage() {
  const two = fixtureSave(FIXTURES.dwaSklepy);
  const meta = { ...metaFor(Date.now()), daily: { date: new Date().toISOString().slice(0, 10), streak: 1 } };
  return {
    seed: two.seed,
    entries: {
      'traszka:meta': JSON.stringify(meta), 'traszka:tutorial': JSON.stringify(tutorialMemory(false)), 'traszka:lang': 'en',
      [`traszka:save:${two.seed}`]: withRush(withRemont(two.text, { storeId: STORE_ID, remontLevel: 4, level: 30 })),
    },
  };
}

const closeWindows = async (page) => {
  for (let i = 0; i < 10; i++) {
    const clicked = await page.evaluate(() => {
      const b = [...document.querySelectorAll('button')].find((x) => ['OK', 'Claim!', 'Confirm', 'Got it', 'Close'].includes(x.innerText.trim()) && !x.disabled);
      b?.click();
      return !!b;
    });
    if (!clicked) return;
    await sleep(150);
  }
};
const tab = (page, label) => page.evaluate((l) => { [...document.querySelectorAll('.tt-tabs button')].find((b) => b.innerText.includes(l))?.click(); }, label);

/** Gra w czystej karcie, przewinięta do przedpołudnia następnego dnia, z zamkniętymi oknami i sklepem pełnym klientów. */
async function openGame(browser, { view, dsf, mobile = false, hour = 11 }) {
  const { seed, entries } = storage();
  const context = await browser.newContext({
    locale: 'en-US', viewport: { width: view.w, height: view.h }, deviceScaleFactor: dsf,
    ...(mobile ? { isMobile: true, hasTouch: true, userAgent: MOBILE_UA } : {}),
  });
  await context.addInitScript((items) => {
    if (localStorage.getItem('assets:seeded')) return;
    for (const [k, v] of Object.entries(items)) localStorage.setItem(k, v);
    localStorage.setItem('assets:seeded', '1');
  }, entries);
  const page = await context.newPage();
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    const local = url.hostname === 'localhost' && !url.pathname.startsWith('/api/');
    return local || url.protocol === 'data:' || url.protocol === 'blob:' ? route.continue() : route.abort();
  });
  await page.goto(`http://localhost:${PORT}/?debug=1&q=high&seed=${encodeURIComponent(seed)}`);
  await page.waitForFunction(() => !!window.traszkaGame?.session?.econ && !!window.traszkaGame.world, null, { timeout: 90_000 });
  const minute = await page.evaluate(() => window.traszkaGame.session.econ.minute % 1440);
  await page.evaluate((n) => window.traszkaGame.skip(n), ((hour * 60 - minute) + 1440) % 1440);
  await closeWindows(page);
  await sleep(14_000);   // klienci wchodzą w czasie rzeczywistym
  await closeWindows(page);
  return { context, page };
}

async function makeCovers(browser) {
  for (const c of COVERS) {
    const { context, page } = await openGame(browser, { view: c.view, dsf: (2 * c.w) / c.view.w });
    await page.evaluate((z) => window.traszkaGame.ctx.rig.zoomBy(z), c.zoom);
    await page.addStyleTag({ content: 'body > *:not(canvas) { display: none !important; }' });
    await sleep(700);
    const scene = join(WORK, `${c.name}-scene.png`);
    await page.screenshot({ path: scene });
    await context.close();

    // tytuł jako jedyny tekst, bez ramek i znaków (wymóg portalu); skład w przeglądarce, żeby litery miały porządny kształt
    const html = `<!doctype html><meta charset="utf-8"><style>
      html, body { margin: 0; width: ${c.w}px; height: ${c.h}px; overflow: hidden; background: #1d6b3a; }
      img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
      .shade { position: absolute; inset: 0; background: linear-gradient(to top, rgba(10, 48, 25, .96) 0%, rgba(10, 48, 25, .78) 22%, rgba(10, 48, 25, 0) 52%); }
      h1 { position: absolute; left: 0; right: 0; bottom: ${Math.round(c.h * 0.055)}px; margin: 0; text-align: center; line-height: .92;
        font: 900 ${c.title}px/0.92 "Arial Rounded MT Bold", ui-rounded, "Avenir Next", system-ui, sans-serif; letter-spacing: -1px; color: #fff;
        text-shadow: 0 ${Math.round(c.title * 0.05)}px 0 #0d3d20, 0 ${Math.round(c.title * 0.1)}px ${Math.round(c.title * 0.22)}px rgba(0, 0, 0, .55); }
      h1 span { color: #ff8a1f; ${c.w > c.h ? '' : 'display: block;'} }
    </style><img src="${c.name}-scene.png"><div class="shade"></div><h1>${TITLE[0]} <span>${TITLE[1]}</span></h1>`;
    writeFileSync(join(WORK, `${c.name}.html`), html);
    const composer = await browser.newContext({ viewport: { width: c.w, height: c.h }, deviceScaleFactor: 2 });
    const sheet = await composer.newPage();
    await sheet.goto(`file://${join(WORK, `${c.name}.html`)}`);
    await sheet.waitForFunction(() => document.images[0]?.complete && document.images[0].naturalWidth > 0);
    const master = join(WORK, `${c.name}-master.png`);
    await sheet.screenshot({ path: master });
    await composer.close();
    ffmpeg(['-i', master, '-vf', `scale=${c.w}:${c.h}:flags=lanczos`, join(OUT, `${c.name}.png`)]);
    console.log(`okładka: ${c.name}.png`);
  }
}

/** Klatki z podglądu karty (CDP screencast) z czasem każdej klatki: film składa z nich ffmpeg, więc tempo zgadza się z grą. */
async function record(context, page, play, size) {
  const cdp = await context.newCDPSession(page);
  const frames = [];
  cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
    frames.push({ data, t: metadata.timestamp });
    cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
  });
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 93, everyNthFrame: 1, maxWidth: size.w, maxHeight: size.h });
  await play(page);
  await cdp.send('Page.stopScreencast');
  return frames;
}

/** Scenariusz filmu (ok. 16 s; z okładką film ma się zmieścić w 15–20 s, których chce portal): sklep w ruchu, stukanie w kasę i palety, zakładka ulepszeń, miasto, powrót i zbliżenie na ladę. */
async function playthrough(page) {
  const fab = (i) => page.evaluate((n) => { const b = document.querySelectorAll('.tt-clicker .tt-fab')[n]; if (b && !b.disabled) b.click(); }, i);
  await sleep(2_000);
  for (let i = 0; i < 7; i++) { await fab(i % 2 === 0 ? 1 : 0); await sleep(260); }
  await sleep(900);
  await tab(page, 'Upgrades');
  await sleep(2_300);
  await tab(page, 'City');
  await sleep(3_700);
  await tab(page, 'Shop');
  await sleep(500);
  await page.evaluate(() => { document.querySelector('.tt-tabs button[aria-pressed="true"], .tt-tabs button.on')?.click(); });
  for (let i = 0; i < 40; i++) { await page.evaluate(() => window.traszkaGame.ctx.rig.zoomBy(1.012)); await sleep(45); }
  for (let i = 0; i < 4; i++) { await fab(1); await sleep(300); }
  await sleep(900);
}

async function makeVideos(browser) {
  for (const v of VIDEOS) {
    const { context, page } = await openGame(browser, { view: v.view, dsf: v.dsf, mobile: v.mobile, hour: 10 });
    const frames = await record(context, page, playthrough, v);
    await context.close();
    if (frames.length < 30) throw new Error(`${v.name}: za mało klatek (${frames.length})`);
    const dir = join(WORK, v.name);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    // Klatki przychodzą nierówno (50–60 na sekundę), a film ma stałe 30: dla każdej klatki filmu bierzemy ostatnią klatkę gry sprzed jej
    // czasu, więc tempo zgadza się z grą. Okładka idzie osobnym wejściem na początek (wymóg portalu: pierwsza klatka to okładka).
    const FPS = 30;
    const t0 = frames[0].t;
    const total = Math.floor((frames.at(-1).t - t0) * FPS);
    for (let k = 0, i = 0; k <= total; k++) {
      while (i + 1 < frames.length && frames[i + 1].t - t0 <= k / FPS) i++;
      writeFileSync(join(dir, `f${String(k).padStart(5, '0')}.jpg`), Buffer.from(frames[i].data, 'base64'));
    }
    const fit = `scale=${v.w}:${v.h}:flags=lanczos:force_original_aspect_ratio=decrease,pad=${v.w}:${v.h}:(ow-iw)/2:(oh-ih)/2:color=0x1d6b3a,setsar=1,fps=${FPS},format=yuv420p`;
    ffmpeg([
      '-loop', '1', '-framerate', String(FPS), '-t', '1', '-i', join(WORK, `${v.cover}-master.png`),
      '-framerate', String(FPS), '-i', join(dir, 'f%05d.jpg'),
      '-filter_complex', `[0:v]${fit}[cover];[1:v]${fit}[game];[cover][game]concat=n=2:v=1:a=0[out]`, '-map', '[out]',
      '-c:v', 'libx264', '-preset', 'slow', '-crf', '21', '-movflags', '+faststart', '-an', join(OUT, `${v.name}.mp4`),
    ]);
    const span = frames.at(-1).t - frames[0].t;
    const first = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', join(dir, 'f00000.jpg')], { encoding: 'utf8' }).stdout.trim();
    console.log(`film: ${v.name}.mp4 (${frames.length} klatek gry ${first.replace(',', '×')} w ${span.toFixed(1)} s, średnio ${(frames.length / span).toFixed(0)} kl./s)`);
  }
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  mkdirSync(WORK, { recursive: true });
  const { chromium } = loadPlaywright();
  const server = await startPreview();
  const browser = await chromium.launch({ headless: true, executablePath: CHROME, args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] });
  try {
    if (want('covers')) await makeCovers(browser);
    if (want('videos')) await makeVideos(browser);
  } finally {
    await browser.close().catch(() => {});
    server.kill();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
