import { describe, expect, it } from 'vitest';
import { AD_RUN_TIMEOUT_MS, AD_START_TIMEOUT_MS, createCrazyGamesPortal, sdkOf, startCrazyGames, type CgAdCallbacks, type CgSdk, type CgSettings } from './crazygames';

/** Atrapa SDK: zapisuje wywołania, a reklamy kończy test (`ads[n]` to callbacki n-tej prośby). */
function fakeSdk(over: Partial<CgSdk> = {}) {
  const log: string[] = [];
  const ads: { type: string; cb: CgAdCallbacks }[] = [];
  const listeners: ((s: CgSettings) => void)[] = [];
  const sdk: CgSdk = {
    init: async () => { log.push('init'); },
    environment: 'crazygames',
    game: {
      settings: { muteAudio: false },
      addSettingsChangeListener: (l) => { listeners.push(l); },
      gameplayStart: () => { log.push('gameplayStart'); },
      gameplayStop: () => { log.push('gameplayStop'); },
      loadingStart: () => { log.push('loadingStart'); },
      loadingStop: () => { log.push('loadingStop'); },
      happytime: () => { log.push('happytime'); },
    },
    ad: {
      requestAd: (type, cb) => { ads.push({ type, cb }); },
      hasAdblock: async () => false,
    },
    user: { systemInfo: { locale: 'en-US' } },
    ...over,
  };
  return { sdk, log, ads, listeners };
}

/** Zegary pod kontrolą testu: `fire()` odpala ostatni uzbrojony. */
function timers() {
  const armed = new Map<number, { fn: () => void; ms: number }>();
  let next = 1;
  return {
    setTimer: (fn: () => void, ms: number): unknown => { armed.set(next, { fn, ms }); return next++; },
    clearTimer: (id: unknown): void => { armed.delete(id as number); },
    pending: () => [...armed.values()].map((t) => t.ms),
    fire: (): void => { const [id, t] = [...armed.entries()].pop()!; armed.delete(id); t.fn(); },
  };
}

describe('adapter CrazyGames: reklamy', () => {
  it('przerwa: prośba midgame, start reklamy zgłoszony grze, koniec po adFinished', async () => {
    const { sdk, ads } = fakeSdk();
    const t = timers();
    const portal = createCrazyGamesPortal(sdk, false, t);
    let started = 0;
    const done = portal.midgame({ started: () => { started++; } });
    expect(ads.map((a) => a.type)).toEqual(['midgame']);
    expect(t.pending()).toEqual([AD_START_TIMEOUT_MS]);
    ads[0]!.cb.adStarted!();
    expect(started).toBe(1);
    expect(t.pending()).toEqual([AD_RUN_TIMEOUT_MS]);
    ads[0]!.cb.adFinished!();
    await done;
    expect(t.pending()).toEqual([]);
  });

  it('nagroda tylko po adFinished; adError to brak nagrody', async () => {
    const { sdk, ads } = fakeSdk();
    const portal = createCrazyGamesPortal(sdk, false, timers());
    const ok = portal.rewarded();
    ads[0]!.cb.adStarted!();
    ads[0]!.cb.adFinished!();
    expect(await ok).toBe('granted');

    const failed = portal.rewarded();
    ads[1]!.cb.adError!({ code: 'unfilled', message: 'brak reklamy' });
    expect(await failed).toBe('unavailable');
    expect(portal.ads).toBe(true);   // brak reklamy teraz to nie brak reklam w ogóle
  });

  it('za wcześnie (adCooldown): gra idzie dalej, reklamy zostają', async () => {
    const { sdk, ads } = fakeSdk();
    const portal = createCrazyGamesPortal(sdk, false, timers());
    let started = 0;
    const done = portal.midgame({ started: () => { started++; } });
    ads[0]!.cb.adError!({ code: 'adCooldown' });
    await done;
    expect(started).toBe(0);
    expect(portal.ads).toBe(true);
  });

  it('reklamy wyłączone albo zablokowane gasną na resztę wizyty i mówią o tym interfejsowi', async () => {
    for (const code of ['adsDisabled', 'adblock']) {
      const { sdk, ads } = fakeSdk();
      const changes: boolean[] = [];
      const portal = createCrazyGamesPortal(sdk, false, { ...timers(), onAdsChange: (a) => { changes.push(a); } });
      const done = portal.rewarded();
      ads[0]!.cb.adError!({ code });
      expect(await done).toBe('unavailable');
      expect(portal.ads).toBe(false);
      expect(changes).toEqual([false]);
      await portal.midgame();
      expect(await portal.rewarded()).toBe('unavailable');
      expect(ads).toHaveLength(1);   // kolejnych próśb już nie ma
    }
  });

  it('blokada reklam wykryta przy starcie: bez reklam od początku', async () => {
    const { sdk, ads } = fakeSdk();
    const portal = createCrazyGamesPortal(sdk, true, timers());
    expect(portal.ads).toBe(false);
    await portal.midgame();
    expect(ads).toEqual([]);
  });

  it('SDK, które nie odpowiada, nie trzyma gry: upływ czasu kończy prośbę', async () => {
    const { sdk, ads } = fakeSdk();
    const t = timers();
    const portal = createCrazyGamesPortal(sdk, false, t);
    const done = portal.rewarded();
    t.fire();
    expect(await done).toBe('unavailable');
    ads[0]!.cb.adFinished!();   // spóźniona odpowiedź niczego już nie zmienia
    ads[0]!.cb.adStarted!();
    expect(t.pending()).toEqual([]);
  });

  it('SDK, które rzuca przy prośbie, to po prostu brak reklamy', async () => {
    const { sdk } = fakeSdk({ ad: { requestAd: () => { throw new Error('sdk disabled'); }, hasAdblock: async () => false } });
    const warnings: string[] = [];
    const portal = createCrazyGamesPortal(sdk, false, { ...timers(), warn: (m) => { warnings.push(m); } });
    expect(await portal.rewarded()).toBe('unavailable');
    expect(warnings).toHaveLength(1);
  });
});

describe('adapter CrazyGames: zdarzenia, język, wyciszenie', () => {
  it('przekazuje zdarzenia gry i nie wywraca się, gdy SDK rzuca', () => {
    const { sdk, log } = fakeSdk();
    const portal = createCrazyGamesPortal(sdk, false);
    portal.loadingStart(); portal.loadingStop(); portal.gameplayStart(); portal.gameplayStop(); portal.happytime();
    expect(log).toEqual(['loadingStart', 'loadingStop', 'gameplayStart', 'gameplayStop', 'happytime']);

    const broken = fakeSdk();
    broken.sdk.game.gameplayStart = () => { throw new Error('poza portalem'); };
    expect(() => createCrazyGamesPortal(broken.sdk, false).gameplayStart()).not.toThrow();
  });

  it('język z konta portalu: polski dla pl, angielski dla reszty, nic bez danych', () => {
    const langOf = (locale: string | undefined) => createCrazyGamesPortal(fakeSdk({ user: { systemInfo: { locale } } }).sdk, false).lang;
    expect(langOf('pl-PL')).toBe('pl');
    expect(langOf('de-DE')).toBe('en');
    expect(langOf(undefined)).toBeNull();
    expect(createCrazyGamesPortal(fakeSdk({ user: undefined }).sdk, false).lang).toBeNull();
  });

  it('wyciszenie z portalu: stan przy starcie i każda zmiana', () => {
    const { sdk, listeners } = fakeSdk();
    (sdk.game as { settings: CgSettings }).settings = { muteAudio: true };
    const mutes: boolean[] = [];
    createCrazyGamesPortal(sdk, false, { onMute: (m) => { mutes.push(m); } });
    listeners[0]!({ muteAudio: false });
    listeners[0]!({ muteAudio: true });
    expect(mutes).toEqual([true, false, true]);
  });

  it('kopia na portalu nie ma własnego serwera', () => {
    expect(createCrazyGamesPortal(fakeSdk().sdk, false).online).toBe(false);
  });
});

describe('rozruch SDK', () => {
  it('bez skryptu SDK nie ma portalu', async () => {
    expect(sdkOf({})).toBeNull();
    expect(sdkOf(null)).toBeNull();
    expect(await startCrazyGames({})).toBeNull();
  });

  it('wstaje po init, pyta o blokadę reklam i oddaje moduł danych', async () => {
    const data = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
    const { sdk, log } = fakeSdk({ data });
    sdk.ad.hasAdblock = async () => true;
    const started = await startCrazyGames({ CrazyGames: { SDK: sdk } });
    expect(log).toEqual(['init']);
    expect(started!.portal.id).toBe('crazygames');
    expect(started!.portal.ads).toBe(false);
    expect(started!.data).toBe(data);
  });

  it('init, który rzucił, i domena spoza portalu: gra rusza bez portalu', async () => {
    const failing = fakeSdk({ init: async () => { throw new Error('zablokowane'); } });
    expect(await startCrazyGames({ CrazyGames: { SDK: failing.sdk } })).toBeNull();
    const disabled = fakeSdk({ environment: 'disabled' });
    expect(await startCrazyGames({ CrazyGames: { SDK: disabled.sdk } })).toBeNull();
  });

  it('pytanie o blokadę reklam bez odpowiedzi nie gasi reklam', async () => {
    const { sdk } = fakeSdk();
    sdk.ad.hasAdblock = async () => { throw new Error('brak'); };
    expect((await startCrazyGames({ CrazyGames: { SDK: sdk } }))!.portal.ads).toBe(true);
  });
});
