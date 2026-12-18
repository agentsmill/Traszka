import { batch } from '@preact/signals';
import { createRenderContext, type RenderContext } from '@/render/renderer';
import { QUALITY, detectDeviceCaps, pickInitialPreset, type QualityPresetId } from '@/render/quality';
import { createCharacterFactory, type CharacterFactory } from '@/render/characters/characterFactory';
import { DEFAULT_CASHIER_LOOK } from '@/game/cashier';
import { MAX_FRAME_DT } from '@/game/loop';
import { randomSeed } from '@/game/seedWords';
import { entrySeed } from '@/game/seeds';
import { lastSavedSeed } from '@/game/session';
import { createShell, dropUnsentRun } from '@/game/actions';
import { bootImport, openAtBoot } from '@/game/boot';
import { bootMeta } from '@/game/bootMeta';
import { applyCityProfile, browserCityScreen } from '@/game/cityScreen';
import { bindControls } from '@/game/controls';
import { advanceSession, debugHandleEnabled, debugHandleOf, installDebugHandle, isModalOpen, isSceneHeld } from '@/game/frame';
import { loadMeta, needsStartScreen, saveMeta } from '@/game/meta';
import { pendingFinished, storedRankedBlock } from '@/game/rankedRun';
import { clearSeedFromUrl, createSceneHost, startTestScene, writeSeedToUrl } from '@/game/scene';
import { initialStartForm, type StartChoice } from '@/game/start';
import { play, buzz, setMuted, setSound, setVibration } from '@/ui/sfx';
import { confetti } from '@/ui/fx';
import { emptyStepOut } from '@/sim/firm/firm';
import { renderUi } from '@/ui/App';
import { listenForNotices, postNotice } from '@/ui/Notice';
import { createRankingClient } from '@/ui/ranking/client';
import { bindFinishOpen, createFinishModel } from '@/ui/ranking/finishModel';
import { applyStagedImport } from '@/ui/ranking/saveTransfer';
import { createRankingServices } from '@/ui/ranking/services';
import { weekSeedOf } from '@/ui/start/weekSeed';
import { createWorldOverlay } from '@/ui/worldOverlay';
import { FrameMeter } from '@/ui/perfMeter';
import * as ui from '@/ui/state';
import { initLang } from '@/i18n';
import { tourActive } from '@/ui/tutorial/tour';
import { PORTAL_BUILD, bootPortal, createAdBreaks, createGameplayTracker } from '@/platform';
import { effect } from '@preact/signals';

/**
 * Moduł benchmarku (`?bench=1`). Ładowany dynamicznie tylko dla tego trybu: zwykła gra nie pobiera maszyny stanów pomiaru.
 * Nakładka wyników (`ui/BenchOverlay`, kilkadziesiąt linii JSX, z samymi importami typów z modułu) zostaje w pakiecie statycznie.
 */
type BenchModule = typeof import('@/bench/bench');

/**
 * Wybór gracza z ekranu startowego (pierwsze wejście) i fabryka postaci, której używał podgląd: gra dostaje tę samą (patrz `startGame`).
 * `replace`: gracz odpowiedział „Porzuć i zacznij” na pytanie o niewysłany albo trwający bieg rankingowy (ma sens tylko z `choice.ranked`).
 */
interface StartEntry { choice: StartChoice; factory: Promise<CharacterFactory>; replace: boolean }

/** Klient rankingu: ekran startowy pyta go o seed tygodnia (po kliknięciu chipa), okno końca sezonu wysyła nim wynik. Nic nie wysyła samo z siebie. */
const rankingClient = createRankingClient();

/**
 * Portal z grami, na którym stoi ta kopia (`src/platform`): własna strona nie ma żadnego (`nonePortal`), build portalowy czeka tu na SDK
 * i odbiera zapis gracza z modułu danych portalu, zanim cokolwiek przeczyta `localStorage`. Reklamy mogą zgasnąć w trakcie gry (blokada
 * reklam, etap bez reklam): wtedy z okien znikają przyciski „szkolenia”. Wyciszenie z portalu i z reklamy nie rusza ustawienia gracza.
 */
let portalMuted = false;
let adMuted = false;
const syncMuted = (): void => setMuted(portalMuted || adMuted);
const portal = await bootPortal({
  build: PORTAL_BUILD, dev: import.meta.env.DEV, params: new URLSearchParams(location.search), scope: window,
  storage: (() => { try { return { local: localStorage, proto: Storage.prototype }; } catch { return null; } })(),
  onAdsChange: (ads) => { ui.portal.value = { ...ui.portal.value, ads }; },
  onMute: (muted) => { portalMuted = muted; syncMuted(); },
  warn: (message) => console.warn(message),
});
ui.portal.value = { ads: portal.ads, online: portal.online };
/** Portal słyszy o wczytywaniu od tej chwili do pierwszego sklepu w scenie, a potem o tym, czy gracz właśnie gra (zob. pętla klatek). */
const gameplay = createGameplayTracker(portal);
/** Zdanie do paneli rankingu: w kopii bez własnego serwera nie ma ani paneli, ani chipa „Seed tygodnia”. */
const weekSeed = portal.online ? weekSeedOf(rankingClient) : undefined;

/**
 * Gra `?seed=<seed>` (bez seeda: ostatnio grany sklep z zapisu albo losowy; przy pierwszym wejściu ten seed wypełnia pole na
 * ekranie startowym „Twój kasjer”, a gracz, który już ma nick w meta, wchodzi prosto do sklepu): ekonomia sklepu (src/sim/economy) toczy się
 * w czasie gry, a scena ją pokazuje: palety pod sklepem, na zapleczu i w sali, sprzęt w slotach, pustoszejące półki,
 * tłum o gęstości zależnej od ruchu, dzień i noc według zegara. Stuknięcie w paletę rozładowuje kawałek (kliker),
 * w kasę obsługuje klienta, w slot otwiera kartę zakupu. Remont podmienia układ sklepu na większy.
 * Parametry do zrzutów: `yaw` (0–3), `night=1` (stała noc), `ext=1`, `zoom` (wysokość widoku w m), `q` (preset jakości),
 * `perf=1` (nakładka wydajności od startu), `new=1` (nowa gra zamiast zapisu). `?charTest=1` to osobna strona podglądu
 * postaci (ładowana dynamicznie).
 *
 * `bench=1` to benchmark (src/bench): seed `bench`, 60 postaci, stała kamera, bez sterowania i bez ekonomii; po sklepie mierzy miasto
 * (makieta na każdym presecie, „Ruch” na Niskiej). Parametry `seed`, `yaw`, `zoom`, `night` i `ext` są wtedy ignorowane, żeby wyniki
 * były porównywalne. `quick=1` skraca bieg.
 * `startGame` dostaje moduł benchmarku jako `benchKit` (dynamiczny import w main.ts); `null` to zwykła gra.
 *
 * Symulacja tłumu idzie stałym krokiem SIM_STEP (advanceClock), render interpoluje pozycje współczynnikiem acc / SIM_STEP.
 * Ekonomia ma własny zegar (advanceEconomy): minuta gry na krok, noc mija szybciej niż dzień.
 *
 * `entry` to wybór gracza z ekranu startowego (pierwsze wejście) wraz z fabryką postaci, której używał podgląd: nick i wygląd
 * kasjera idą do meta (`bootMeta`: z kluczem do rankingu poprzedniego gracza, a pierwszy gracz dostaje nowy), sklep otwiera się z wybranego
 * seeda i nigdy jako nowa gra (nie nadpisze zapisu). Bez niego (gracz już jest w meta, meta z nowszej wersji gry, benchmark) sklep otwiera się
 * z `initialSeed`, a kasjer ma wygląd z meta albo domyślny; gracz sprzed rankingu dostaje wtedy klucz w rozruchu (benchmark nie tworzy gracza ani klucza).
 * Nakładka z komunikatami (`listenForNotices`, `renderUi`) wstaje przed tą funkcją, razem z ekranem startowym.
 *
 * Bieg rankingowy: gdy zapamiętany tryb to `ranked`, a adres nie ma `?seed=`, rozruch wznawia aktywny bieg zamiast otwierać zwykły sklep
 * (`openAtBoot` w game/boot.ts; zapis uszkodzony, z innej wersji gry albo świat, który się nie buduje, dają komunikat i zwykły sklep).
 * „Start rankingowy” wybrany na ekranie startowym (`entry.choice.ranked`) też idzie przez `openAtBoot`: bieg rusza od razu, bez zwykłego
 * sklepu pod spodem, a „Jak grać” otwiera się tak jak przy zwykłym pierwszym wejściu. Gdyby bieg nie ruszył, rozruch otwiera zwykły sklep
 * z tego samego wyboru (strona nie zostaje pusta).
 *
 * Ta funkcja tylko składa grę z części: scena (`createSceneHost`, scene.ts), powłoka z sesją, metą i przepływami sklepu
 * (`createShell`, actions.ts), sterowanie (controls.ts), pętla klatek (frame.ts) i uchwyt debugowania.
 */
function startGame(
  canvas: HTMLCanvasElement, root: HTMLElement, initialSeed: string, preset: QualityPresetId, params: URLSearchParams,
  benchKit: BenchModule | null, entry: StartEntry | null,
): void {
  let ctx: RenderContext;
  try {
    ctx = createRenderContext(canvas, preset);
  } catch (error) {
    // Komunikat dla gracza już poszedł zdarzeniem `traszka:notice` i zostaje na ekranie.
    console.error('Nie udało się uruchomić renderera.', error);
    return;
  }
  // Liczniki z całej klatki (cienie, AO, postprocessing), a nie z ostatniego `render()`. Zerowane raz na klatkę w pętli.
  ctx.renderer.info.autoReset = false;
  const benchMode = benchKit !== null;
  // Gracz z ekranu startowego (z kluczem poprzedniego) albo klucz dla gracza sprzed rankingu: `bootMeta`. Meta z nowszej wersji gry tego
  // nie zapisze (`saveMeta` pomija ją), ale ta karta ma gracza. Benchmark nie tworzy ani gracza, ani klucza.
  const loaded = loadMeta();
  const meta = benchMode ? loaded : bootMeta(loaded, entry?.choice ?? null);
  if (meta !== loaded) saveMeta(meta);
  const zoom = Number(params.get('zoom'));
  const overlay = benchMode ? null : createWorldOverlay(document.body);
  /** Sesja gry do warunków przerwy reklamowej: powłoka powstaje niżej, a przerwa pyta o nią dopiero w trakcie gry. */
  let shellRef: { readonly session: { econ: { gameOver?: unknown } } | null } | null = null;
  // Przerwy reklamowe (portal z reklamami): w naturalnej pauzie gry i nigdy pod oknem, w samouczku ani po końcu gry. Na czas przerwy gra
  // stoi jak pod oknem (`ui.adBreak` liczy się w `isWindowOpen`), a dźwięk cichnie, gdy reklama naprawdę ruszy.
  const adBreaks = createAdBreaks({
    portal,
    now: () => performance.now(),
    setBreak: (kind) => { ui.adBreak.value = kind; },
    mute: (on) => { adMuted = on; syncMuted(); },
    blocked: () => benchMode || ui.isWindowOpen() || tourActive() || !shellRef?.session || !!shellRef.session.econ.gameOver,
  });
  const scene = createSceneHost({
    ctx, benchCrowd: benchKit?.BENCH_CROWD, overlay, zoomPinned: zoom > 0,
    cashierLook: meta.player?.look ?? DEFAULT_CASHIER_LOOK,   // wygląd kasjera za ladą: jedno miejsce, z którego idzie do każdego sklepu
    forcedNight: !benchMode && params.get('night') === '1',
    exterior: !benchMode && params.get('ext') === '1',
  });
  /** Fabryka postaci: z ekranu startowego (podgląd i gra mają te same stroje) albo własna, startowana przy pierwszym użyciu. Ekran „Nowy sklep” też z niej korzysta. */
  let factoryPromise: Promise<CharacterFactory> | null = entry?.factory ?? null;
  const characterFactory = (): Promise<CharacterFactory> => (factoryPromise ??= createCharacterFactory());
  // Sesja powstaje dopiero przy otwieraniu pierwszego sklepu (`shell.open` niżej): dopiero wtedy wiadomo, czy zapis dało się użyć
  // i czy świat z niego stanął. Benchmark nie ma sesji.
  const shell = createShell({
    meta, benchMode, scene, writeSeedToUrl, clearSeedFromUrl, randomSeed, characterFactory,
    weekSeed,
    effects: {
      play, buzz, setSound, setVibration, notice: postNotice,
      confetti: (fx, fy, count) => {
        confetti(fx === undefined ? undefined : window.innerWidth * fx, fy === undefined ? undefined : window.innerHeight * fy, count);
        if (fx === undefined) portal.happytime();   // konfetti ze środka ekranu to duże chwile (awans, nagroda), nie każdy odebrany cel
      },
      floater: (x, y, text, kind) => overlay?.floater(x, y, text, kind),
      dayClosed: () => { void adBreaks.naturalBreak(); },
      ...(portal.ads ? { rewardedAd: () => adBreaks.rewarded() } : {}),
    },
  });
  shellRef = shell;
  if (!benchMode) {
    // Zamknięcie wyciągu miesięcznego (jednego sklepu albo sieci) to druga naturalna przerwa. Koniec gry i koniec sezonu zostają pod
    // swoim oknem (`blocked`), a po reklamie z nagrodą przerwy nie ma, bo obie liczą ten sam odstęp.
    let reportOpen = false;
    effect(() => {
      const open = !!ui.report.value || !!ui.networkReport.value;
      if (reportOpen && !open) queueMicrotask(() => { void adBreaks.naturalBreak(); });   // po zdjęciu okna, żeby `blocked` widział już stan po nim
      reportOpen = open;
    });
  }

  // Ekran Miasta: zakładka zapala mapę, pinezki i stuknięcie w lokal (przełączenie własnego sklepu, wybór wolnego); benchmark go nie ma
  const cityScreen = benchMode ? null : browserCityScreen(ctx, scene, shell.game, document.body);

  // Okno końca sezonu rankingowego i ponownej wysyłki wyniku: wysyła bieg z szuflady (albo z pamięci karty), a po przyjęciu go kasuje
  // (`dropUnsentRun`). Model odświeża się przy każdym otwarciu okna (`ui.finish`), także gdy sezon skończył się zaraz po rozruchu.
  const finishModel = createFinishModel({
    client: rankingClient, finished: pendingFinished, clear: dropUnsentRun, player: () => shell.meta.player, rememberNick: shell.game.rememberNick,
  });
  bindFinishOpen(finishModel, ui.finish);

  if (!benchMode && zoom > 0) ctx.rig.zoomBy(14 / zoom);
  const yaw = Number(params.get('yaw'));
  if (!benchMode && yaw >= 1 && yaw <= 3) ctx.rig.yawIndex = yaw as 1 | 2 | 3;

  /**
   * Preset renderera idzie do interfejsu razem z profilem miasta (`cityProfile(preset, telefon)`: czy jest „Makieta”; przy starcie gry także tryb
   * mapy, na którym otwiera się miasto). Sprzęt to to samo wykrywanie, którego używa scena miasta. Jedna paczka (`batch`), więc ekran miasta
   * widzi preset i profil naraz. `id` bez argumentu to preset renderera (po `setPreset` renderer mógł zejść niżej, np. bez AO).
   */
  function syncPreset(atStart = false, id: QualityPresetId = ctx.preset): void {
    batch(() => {
      ui.preset.value = id;
      applyCityProfile(id, detectDeviceCaps().isMobile, atStart);
    });
  }

  // stan startowy dla nakładki (świat startuje z prędkością ×1)
  ui.seed.value = initialSeed;
  ui.speed.value = 1;
  syncPreset(true);
  ui.showPerf.value = params.get('perf') === '1';

  // Jedyne miejsce, w którym zmienia się stan gry na żądanie gracza. Przyciski i klawisze wołają te funkcje.
  const controls: ui.Controls = {
    setSpeed(next) {
      ui.speed.value = next;
      if (scene.loaded) scene.loaded.world.speed = next;
    },
    rotate: (dir) => ctx.rig.rotate(dir),
    setTimeOfDay: (next) => scene.setTimeOfDay(next),
    setPreset(next) {
      ctx.setPreset(next);
      syncPreset();   // bez AO renderer schodzi niżej i sam o tym informuje (traszka:notice), więc bierzemy preset z renderera
    },
    generate: shell.generate,
    randomize: shell.randomize,
  };

  if (benchMode) {
    scene.load(initialSeed, null);   // benchmark nie ma sesji ani zapisu: wyjątek idzie dalej
  } else {
    // bieg rankingowy wznawia się, gdy tryb to `ranked` i adres nie ma `?seed=`; wybrany na ekranie startowym rusza od razu (decyzje w boot.ts); inaczej zwykły sklep
    const request = { seed: initialSeed, fresh: params.get('new') === '1', choice: entry?.choice ?? null };
    const opened = openAtBoot(shell, request, !!params.get('seed'), undefined, {
      replace: entry?.replace === true,
      onStarted: () => {
        // start rankingowy z ekranu startowego niczego nie otwiera: samouczek działa w zwykłym sklepie, a „?” w pasku czeka (decyzja właściciela)
        if (entry?.choice.notice) ui.pushToast(entry.choice.notice, 'info');   // np. „sąsiedni lokal”
      },
    });
    ui.confirmRankedStart.value = null;   // pytanie o porzucenie biegu żyje tylko na ekranie startowym; po rozruchu nikt na nie nie czeka
    if (!opened) return;
    // Sterowanie tylko w zwykłej grze: w benchmarku nic nie rusza kamerą ani presetem, wynik zależy tylko od biegu.
    bindControls(ctx, {
      setPreset: (id) => controls.setPreset(id),
      onTap: (x, y) => {
        if (scene.cityShown) cityScreen?.tap(scene.pickCityLot(x, y));   // pod mapą miasta sklep stoi ukryty: stuknięcie wybiera lokal
        else if (shell.session && scene.loaded) shell.tap(scene.pick(x, y), x, y);
      },
      blocked: () => !!ui.start.value || tourActive(),   // w czasie przelotu samouczka skróty gry milkną (Esc to „Pomiń”)
      extra: {
        x: () => scene.toggleExterior(),
        ' ': () => controls.setSpeed(ui.speed.value === 0 ? 1 : 0),
        F3: () => { ui.showPerf.value = !ui.showPerf.value; },
      },
    });
    document.addEventListener('visibilitychange', () => { if (document.hidden) shell.persist(); });
    window.addEventListener('pagehide', () => shell.persist());
  }

  void characterFactory().then((created) => scene.attachFactory(created)).catch((error: unknown) => console.error('Nie udało się wczytać postaci.', error));

  // Benchmark mierzy też miasto (bramka makiety): `generateCity('bench')` ze stanami z generatora, pokazywane przez tę samą scenę co ekran Miasta.
  // Nic z tego nie sięga do sieci: ani miasto, ani bieg nie dotykają klienta rankingu (zob. raport 4a.2, „Bramka makiety”).
  const bench = benchKit
    ? benchKit.createBenchSession(ctx, scene.crowdRoot, {
      quick: params.get('quick') === '1',
      onProgress: (progress) => { ui.bench.value = progress; },
      onPreset: (id) => { syncPreset(false, id); },
      city: benchKit.createBenchCityScene(scene),
    })
    : null;
  const meter = new FrameMeter();
  let last: number | null = null;
  let lastPublish = -1;
  let nextSpeech = performance.now() + 6000;
  const frame = (now: number): void => {
    // Następną klatkę planujemy od razu, przed resztą: wyjątek w tej klatce (np. w benchmarku) nie może zerwać pętli.
    requestAnimationFrame(frame);
    const cpuStart = performance.now();
    ctx.renderer.info.reset();
    const frameDt = last === null ? 0 : Math.max(0, (now - last) / 1000);
    last = now;
    const realDt = Math.min(frameDt, MAX_FRAME_DT);

    const { session } = shell;
    const { loaded } = scene;
    const modal = isModalOpen(session);
    const held = isSceneHeld(session, modal);   // okno albo karta decyzji: ekonomia stoi, więc i scena (tłum, ludzie, dymki)
    if (loaded) gameplay.loaded();
    // „Gracz gra”: jest sklep, czas płynie i nic go nie zasłania. Schowana karta przeglądarki nie zmienia odpowiedzi (portal nie chce
    // zdarzeń przy zmianie fokusu), a pętla klatek i tak wtedy stoi.
    gameplay.update(!!session && !!loaded && !held && loaded.world.speed > 0);
    if (session && loaded) {
      const out = emptyStepOut();
      advanceSession(session, realDt, loaded.world.speed, modal, out);
      shell.handleFirmEvents(out);   // aktywny sklep jak dotąd, sklepy w tle i firma wg tabeli tras; scenę przebudowuje tylko polecenie (remont, przełączenie) i zamknięcie aktywnego sklepu
    }
    scene.syncVisuals(session);
    if (session && now - lastPublish > 200) { lastPublish = now; shell.publish(); }
    if (session && loaded && !held && loaded.world.speed > 0 && now > nextSpeech) {
      nextSpeech = now + 4000 + Math.random() * 5000;
      scene.speak(session);
    }
    scene.animate(frameDt, realDt, held);
    bench?.beforeRender();
    if (!ui.start.value) ctx.render();   // ekran „Nowy sklep” zasłania scenę: nie rysujemy jej pod nim (podgląd ma własny renderer, a telefon ma dość roboty)
    overlay?.update(ctx.rig.camera);
    cityScreen?.update(ctx.rig.camera);
    const { calls, triangles } = ctx.renderer.info.render;
    const sample = meter.tick(now, calls, triangles);
    if (sample) ui.perf.value = sample;
    bench?.afterRender(now, {
      calls, tris: triangles, agents: loaded?.world.crowd.agents.length ?? 0, ready: !!loaded?.crowdView && !!loaded.street,
      cpuMs: performance.now() - cpuStart,
    });
  };
  requestAnimationFrame(frame);

  // uchwyt do ręcznych testów w konsoli (pola odczytywane na bieżąco); tylko w buildzie deweloperskim albo pod adresem z `?debug=1` (M11).
  // `cityStats()` (smoke i bramka makiety): stan sceny miasta z licznikami rysowania, auto i cieni (spread uchwytu zamroziłby jego gettery, więc dopisek)
  const debugHandle = debugHandleOf({ ctx, shell, scene });
  Object.defineProperty(debugHandle, 'cityStats', { value: (): ReturnType<typeof scene.cityStats> => scene.cityStats(), enumerable: true });
  Object.defineProperty(debugHandle, 'portal', { value: portal, enumerable: true });   // portal z grami tej kopii (atrapa ma `log` zdarzeń): czyta go `scripts/portal-smoke.mjs`
  installDebugHandle(window, debugHandle, debugHandleEnabled(import.meta.env.DEV, params));

  if (!benchMode) {
    // Panele rankingu i kodu odzyskiwania (🏆 w HUD-zie i ⚙): modele z powłoki gry i z tego samego klienta co ekran startowy i okno końca sezonu.
    // Usługi same przygotowują model przy każdym otwarciu panelu (słuchają `ui.panel`); nic nie jedzie do serwera, dopóki gracz go nie otworzy.
    // kopia gry na portalu nie ma własnego serwera: bez paneli („🏆” i przyciski w ⚙ znikają razem z nimi)
    const services = portal.online ? createRankingServices({ shell, client: rankingClient }) : null;
    renderUi(root, controls, shell.game, finishModel, services);   // sterowanie działa od tej chwili; benchmark zostaje z samą nakładką wyników
  }
}

/**
 * Ekran startowy „Twój kasjer” przy wejściu na stronę. Spełnia się wyborem gracza (nick, wygląd kasjera, seed sklepu) razem z
 * fabryką postaci, której używał podgląd: gra dostanie tę samą, więc stroje nie ładują się drugi raz. `null`, gdy ekranu nie
 * trzeba pokazywać (gracz jest już w meta albo meta pochodzi z nowszej wersji gry). Gry jeszcze nie ma: podgląd ma własny, lekki
 * renderer i oddaje go, zanim ruszy `startGame`. `seed` wypełnia pole: `?seed=`, ostatnio grany sklep (gracz ze starymi zapisami
 * kontynuuje swoją grę) albo losowy.
 */
async function startScreen(seed: string): Promise<StartEntry | null> {
  const meta = loadMeta();
  if (!needsStartScreen(meta)) return null;
  const factory = createCharacterFactory();
  const picked = await new Promise<{ choice: StartChoice; replace: boolean }>((resolve) => {
    ui.start.value = {
      mode: 'first', form: initialStartForm(meta, seed), factory,
      onStart: (choice, opts) => resolve({ choice, replace: opts?.replace === true }),
      weekSeed,
      // powłoki jeszcze nie ma, więc pytanie o porzucenie biegu opiera się na tym, co leży w przeglądarce (szuflada, zapis biegu)
      rankedBlock: storedRankedBlock,
    };
  });
  return { ...picked, factory };
}

const params = new URLSearchParams(location.search);
// język przed pierwszym rysowaniem nakładki: zapamiętany wybór gracza, potem język z portalu, a bez nich język przeglądarki (pl* → polski, reszta → angielski)
initLang(portal.lang);
const canvas = document.getElementById('scene') as HTMLCanvasElement;
const uiRoot = document.getElementById('ui') as HTMLElement;

const presetFromUrl = (): QualityPresetId => {
  const q = params.get('q');
  return q && q in QUALITY ? (q as QualityPresetId) : pickInitialPreset(detectDeviceCaps());
};

if (params.get('charTest') === '1') {
  // podgląd postaci to narzędzie deweloperskie: osobny fragment pakietu, pobierany tylko pod tym adresem
  void import('@/render/characters/charTestPage')
    .then(({ startCharTestPage }) => startCharTestPage(canvas, presetFromUrl(), params))
    .catch((error: unknown) => console.error('Nie udało się wczytać podglądu postaci.', error));
} else if (params.get('scene') === 'test') {
  startTestScene(canvas, presetFromUrl());
} else {
  // benchmark też jest osobnym fragmentem: zwykła gra go nie pobiera
  const benchKit = params.get('bench') === '1' ? await import('@/bench/bench') : null;
  // Zapis pobrany kodem odzyskiwania czeka pod kluczem pośrednim od przeładowania strony (ui/ranking/saveTransfer.ts). Wczytujemy go
  // pierwszy, przed metą, wyborem sklepu i ekranem startowym: zapis przy zamykaniu poprzedniej karty już się skończył, więc nic go nie nadpisze.
  // Po udanym wczytaniu otwieramy sklep z paczki (`?seed=` z adresu pomijamy); przy błędzie gra rusza ze starym stanem. Benchmark niczego nie wczytuje.
  const booted = benchKit ? { requested: benchKit.BENCH_SEED, notice: null } : bootImport(applyStagedImport(), params.get('seed'));
  const seed = entrySeed(booted.requested, lastSavedSeed());
  // Nakładka wstaje pierwsza: komunikat z createRenderContext musi trafić w działający nasłuch, a ekran startowy ma gdzie się pokazać.
  listenForNotices();
  renderUi(uiRoot, null, null);
  if (booted.notice !== null) postNotice(booted.notice);
  const entry = benchKit ? null : await startScreen(seed);
  startGame(canvas, uiRoot, entry?.choice.seed ?? seed, presetFromUrl(), params, benchKit, entry);   // adres wpisze sam, gdy świat już stoi
}
