/*
 * Portal z grami, na którym stoi ta kopia gry (spec `docs/superpowers/specs/2026-12-18-portal-crazygames-design.md`).
 * Gra zna tylko ten interfejs: własna strona dostaje `nonePortal` (nic nie robi, reklam nie ma), build portalowy adapter SDK portalu
 * (`crazygames.ts`), a testy i ręczne sprawdzanie atrapę (`createMockPortal`). Nic stąd nie sięga do symulacji: reklama zmienia tylko to,
 * kiedy gra stoi i czy gracz dostaje premię spoza dziennika biegu.
 */

/** Wynik reklamy z nagrodą: obejrzana do końca, przerwana przez gracza albo niedostępna (brak reklamy, blokada reklam, błąd SDK). */
export type RewardOutcome = 'granted' | 'skipped' | 'unavailable';

export type PortalId = 'none' | 'mock' | 'crazygames';

/** Co gra chce wiedzieć o przebiegu reklamy. */
export interface AdHooks {
  /** Reklama naprawdę ruszyła (dopiero wtedy gra cichnie: prośba, na którą portal odpowie „za wcześnie”, nie ma ucinać dźwięku). */
  started?(): void;
}

export interface Portal {
  readonly id: PortalId;
  /**
   * Czy portal pokazuje reklamy (przerwy i reklamy z nagrodą). Bez tego gra nie ma ani jednego przycisku reklamowego. Może zgasnąć
   * w trakcie gry (portal odpowiedział, że reklamy są wyłączone albo zablokowane): adapter zgłasza to swoim `onAdsChange`.
   */
  readonly ads: boolean;
  /**
   * Czy ta kopia gry rozmawia z własnym serwerem Traszki (ranking, Galeria sław, kod odzyskiwania). Kopia na portalu stoi pod cudzym
   * adresem, więc `/api` do niej nie należy: funkcje sieciowe są wtedy schowane.
   */
  readonly online: boolean;
  /** Język narzucony przez portal (`pl` albo `en`) albo null: gra wybiera sama, jak dotąd. */
  readonly lang: 'pl' | 'en' | null;
  /** Gra zaczęła i skończyła się wczytywać (pierwszy sklep stoi w scenie). */
  loadingStart(): void;
  loadingStop(): void;
  /** Gracz gra (czas płynie) albo nie gra (okno, pauza, reklama, karta schowana). Wołane tylko przy zmianie: pilnuje tego `gameplay.ts`. */
  gameplayStart(): void;
  gameplayStop(): void;
  /** Chwila radości (awans, milion): portal może ją uczcić po swojemu. */
  happytime(): void;
  /** Przerwa reklamowa. Kończy się zawsze (reklama minęła, nie było jej, błąd): nigdy nie rzuca i nie wisi dłużej niż portal na to pozwala. */
  midgame(hooks?: AdHooks): Promise<void>;
  /** Reklama z nagrodą na życzenie gracza. Nigdy nie rzuca. */
  rewarded(hooks?: AdHooks): Promise<RewardOutcome>;
}

const noop = (): void => {};

/** Własna strona gry: bez portalu, bez reklam, z własnym serwerem. */
export const nonePortal: Portal = {
  id: 'none', ads: false, online: true, lang: null,
  loadingStart: noop, loadingStop: noop, gameplayStart: noop, gameplayStop: noop, happytime: noop,
  midgame: () => Promise.resolve(),
  rewarded: () => Promise.resolve('unavailable'),
};

export interface MockPortalOptions {
  /** Ile trwa udawana reklama (ms). */
  adMs?: number;
  /** Czym kończy się reklama z nagrodą. */
  reward?: RewardOutcome;
  wait?(ms: number): Promise<void>;
  /** Dziennik wywołań (testy i smoke czytają go, żeby sprawdzić kolejność). */
  log?: string[];
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

/**
 * Atrapa portalu z reklamami: do testów, smoke'a bez sieci i ręcznego oglądania przerw (`?portal=mock` w buildzie deweloperskim).
 * Zachowuje się jak portal z reklamami, tylko zamiast reklamy czeka `adMs`.
 */
export function createMockPortal({ adMs = 1200, reward = 'granted', wait = sleep, log = [] }: MockPortalOptions = {}): Portal & { readonly log: string[] } {
  const note = (what: string) => (): void => { log.push(what); };
  return {
    id: 'mock', ads: true, online: false, lang: null, log,
    loadingStart: note('loadingStart'), loadingStop: note('loadingStop'),
    gameplayStart: note('gameplayStart'), gameplayStop: note('gameplayStop'), happytime: note('happytime'),
    async midgame(hooks) {
      log.push('midgame');
      hooks?.started?.();
      await wait(adMs);
    },
    async rewarded(hooks) {
      log.push('rewarded');
      if (reward !== 'unavailable') hooks?.started?.();
      await wait(adMs);
      return reward;
    },
  };
}
