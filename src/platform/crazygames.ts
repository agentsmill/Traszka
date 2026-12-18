import type { AdHooks, Portal, RewardOutcome } from './portal';
import type { KeyValue } from './storageMirror';

/*
 * Adapter SDK CrazyGames (HTML5 v3, https://docs.crazygames.com/sdk/intro/). Skrypt SDK wstawia do strony build portalowy
 * (`vite.config.ts`, `PORTAL=crazygames`); tutaj jest tylko rozmowa z `window.CrazyGames.SDK`, opisana minimalnym typem, żeby testy
 * mogły podać atrapę. Zasady portalu, których ten plik pilnuje (wymagania: /requirements/ads/, /requirements/technical/):
 *  - reklama tylko z SDK; o częstość dba portal (prośba za wcześnie wraca błędem `adCooldown` i gra idzie dalej);
 *  - nagroda tylko po `adFinished`, nigdy po `adError`;
 *  - dźwięk cichnie dopiero od `adStarted`;
 *  - gdy reklam nie ma (blokada reklam, etap bez reklam), przyciski reklam z nagrodą znikają, zamiast nic nie robić.
 */

export interface CgAdError { code?: string; message?: string }
export interface CgAdCallbacks {
  adStarted?(): void;
  adFinished?(): void;
  adError?(error: CgAdError | undefined): void;
}
export interface CgSettings { muteAudio?: boolean }
export interface CgSdk {
  init(): Promise<void>;
  /** `local` (localhost: napis zamiast reklamy), `crazygames`, `disabled` (inna domena: wywołania SDK rzucają), `uninitialized`. */
  readonly environment?: string;
  game: {
    readonly settings?: CgSettings;
    addSettingsChangeListener?(listener: (settings: CgSettings) => void): void;
    gameplayStart(): void;
    gameplayStop(): void;
    loadingStart(): void;
    loadingStop(): void;
    happytime(): void;
  };
  ad: {
    requestAd(type: 'midgame' | 'rewarded', callbacks: CgAdCallbacks): void;
    hasAdblock(): Promise<boolean>;
  };
  user?: { readonly systemInfo?: { locale?: string } };
  data?: KeyValue;
}

/** Tyle czekamy, aż reklama ruszy albo portal odmówi. Bez odpowiedzi gra rusza dalej, zamiast stać pod zasłoną. */
export const AD_START_TIMEOUT_MS = 10_000;
/** Najdłuższa reklama, na jaką czekamy od jej startu. */
export const AD_RUN_TIMEOUT_MS = 150_000;

/** Kody błędów, po których reklam nie będzie do końca tej wizyty: gasimy przyciski. `adCooldown` i `unfilled` są chwilowe. */
const ADS_GONE = new Set(['adsDisabled', 'adblock']);

export interface CrazyGamesOptions {
  /** Reklamy zgasły albo wróciły: interfejs chowa albo pokazuje przyciski reklam z nagrodą. */
  onAdsChange?(ads: boolean): void;
  /** Portal kazał wyciszyć grę albo zdjął wyciszenie (ustawienie gracza na portalu). */
  onMute?(muted: boolean): void;
  setTimer?(fn: () => void, ms: number): unknown;
  clearTimer?(id: unknown): void;
  warn?(message: string): void;
}

type AdResult = 'finished' | 'error';

/**
 * Portal nad wstanym SDK (`init` już się skończył, zob. `startCrazyGames`). Każde wywołanie SDK jest w `try`: poza portalem SDK rzuca,
 * a gra ma wtedy działać jak na własnej stronie, tylko bez reklam.
 */
export function createCrazyGamesPortal(sdk: CgSdk, adblock: boolean, options: CrazyGamesOptions = {}): Portal {
  const {
    onAdsChange, onMute, warn = () => {},
    setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
  } = options;
  let ads = !adblock && sdk.environment !== 'disabled';

  const safely = (what: string, fn: () => void): void => {
    try { fn(); } catch (error) { warn(`CrazyGames SDK: ${what} (${error instanceof Error ? error.message : String(error)})`); }
  };
  const setAds = (next: boolean): void => {
    if (next === ads) return;
    ads = next;
    onAdsChange?.(next);
  };

  /** Jedna prośba o reklamę. Kończy się dokładnie raz: `adFinished`, `adError` albo upływ czasu (traktowany jak błąd). */
  function request(type: 'midgame' | 'rewarded', hooks?: AdHooks): Promise<AdResult> {
    return new Promise<AdResult>((resolve) => {
      let done = false;
      let timer: unknown = null;
      const finish = (result: AdResult): void => {
        if (done) return;
        done = true;
        if (timer !== null) clearTimer(timer);
        resolve(result);
      };
      const arm = (ms: number): void => {
        if (timer !== null) clearTimer(timer);
        timer = setTimer(() => finish('error'), ms);
      };
      arm(AD_START_TIMEOUT_MS);
      try {
        sdk.ad.requestAd(type, {
          adStarted: () => {
            if (done) return;
            arm(AD_RUN_TIMEOUT_MS);
            hooks?.started?.();
          },
          adFinished: () => finish('finished'),
          adError: (error) => {
            if (error?.code !== undefined && ADS_GONE.has(error.code)) setAds(false);
            finish('error');
          },
        });
      } catch (error) {
        warn(`CrazyGames SDK: requestAd (${error instanceof Error ? error.message : String(error)})`);
        finish('error');
      }
    });
  }

  safely('addSettingsChangeListener', () => {
    if (sdk.game.settings?.muteAudio) onMute?.(true);
    sdk.game.addSettingsChangeListener?.((settings) => onMute?.(settings.muteAudio === true));
  });

  const locale = (() => {
    try { return sdk.user?.systemInfo?.locale ?? null; } catch { return null; }
  })();

  return {
    id: 'crazygames',
    get ads() { return ads; },
    online: false,
    // wymaganie portalu: język z `systemInfo.locale`, a dla nieznanych angielski
    lang: locale === null ? null : locale.toLowerCase().startsWith('pl') ? 'pl' : 'en',
    loadingStart: () => safely('loadingStart', () => sdk.game.loadingStart()),
    loadingStop: () => safely('loadingStop', () => sdk.game.loadingStop()),
    gameplayStart: () => safely('gameplayStart', () => sdk.game.gameplayStart()),
    gameplayStop: () => safely('gameplayStop', () => sdk.game.gameplayStop()),
    happytime: () => safely('happytime', () => sdk.game.happytime()),
    async midgame(hooks) {
      if (!ads) return;
      await request('midgame', hooks);
    },
    async rewarded(hooks): Promise<RewardOutcome> {
      if (!ads) return 'unavailable';
      // SDK nie rozróżnia „przerwana” i „nie było”: jedno i drugie to `adError`, więc nagrody nie ma i mówimy „niedostępna”
      return (await request('rewarded', hooks)) === 'finished' ? 'granted' : 'unavailable';
    },
  };
}

/** `window.CrazyGames.SDK`, jeśli skrypt SDK się wczytał. */
export function sdkOf(scope: unknown): CgSdk | null {
  const sdk = (scope as { CrazyGames?: { SDK?: CgSdk } } | null)?.CrazyGames?.SDK;
  return sdk && typeof sdk.init === 'function' ? sdk : null;
}

/**
 * Rozruch SDK: `init`, pytanie o blokadę reklam i portal. Zwraca też moduł danych portalu (albo null), żeby rozruch gry mógł podpiąć pod
 * niego zapis. `null`: SDK nie ma albo nie wstało (skrypt zablokowany, inna domena) i gra ma ruszyć bez portalu.
 */
export async function startCrazyGames(scope: unknown, options: CrazyGamesOptions = {}): Promise<{ portal: Portal; data: KeyValue | null } | null> {
  const sdk = sdkOf(scope);
  if (!sdk) return null;
  try {
    await sdk.init();
  } catch (error) {
    options.warn?.(`CrazyGames SDK: init (${error instanceof Error ? error.message : String(error)})`);
    return null;
  }
  if (sdk.environment === 'disabled') return null;
  let adblock = false;
  try { adblock = (await sdk.ad.hasAdblock()) === true; } catch { /* brak odpowiedzi: zakładamy, że reklamy są */ }
  let data: KeyValue | null = null;
  try { data = sdk.data ?? null; } catch { /* moduł danych niedostępny */ }
  return { portal: createCrazyGamesPortal(sdk, adblock, options), data };
}
