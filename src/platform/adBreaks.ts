import type { AdHooks, Portal, RewardOutcome } from './portal';

/**
 * Przerwy reklamowe gry: kiedy wolno poprosić portal o reklamę i co się dzieje z grą w jej trakcie. Czysta logika z podanymi z zewnątrz
 * zegarem i efektami (testy w node): w czasie reklamy gra stoi (`setBreak` ustawia sygnał okna) i milczy (`mute`), a po niej wraca do
 * stanu sprzed przerwy, także gdy portal zawiódł.
 *
 * Reklama w środku gry pada tylko w naturalnej przerwie (zamknięcie dnia, zamknięcie wyciągu miesięcznego) i nie częściej niż co
 * `minGapMs`; pierwsza najwcześniej `minGapMs` po starcie gry, żeby nowy gracz najpierw zobaczył sklep. Reklama z nagrodą jest zawsze
 * decyzją gracza (przycisk), więc odstęp jej nie dotyczy, ale liczy się do odstępu następnej przerwy.
 */

export type AdBreakKind = 'midgame' | 'rewarded';

/**
 * Najmniejszy odstęp między przerwami w środku gry (ms czasu rzeczywistego). Portal sam pilnuje swojego limitu (CrazyGames: jedna
 * przerwa na 3 minuty, wcześniejsza prośba wraca błędem `adCooldown`); nasz jest odrobinę dłuższy, żeby nie prosić na próżno.
 * Przy prędkości ×1 dzień gry trwa ok. 3 min 20 s, więc przerwa wypada mniej więcej raz na dzień gry.
 */
export const MIDGAME_MIN_GAP_MS = 190_000;

export interface AdBreakDeps {
  portal: Pick<Portal, 'ads' | 'midgame' | 'rewarded'>;
  /** Zegar czasu rzeczywistego (ms), np. `performance.now`. */
  now(): number;
  /** Trwa przerwa danego rodzaju albo żadna (`null`): gra czyta to jak otwarte okno. */
  setBreak(kind: AdBreakKind | null): void;
  /** Wycisza dźwięk gry, gdy reklama naprawdę ruszy, i przywraca go po przerwie; nie rusza ustawienia gracza. */
  mute(on: boolean): void;
  /** Czy przerwa w środku gry jest teraz nie na miejscu: samouczek, inne okno, koniec gry, bieg rankingowy w ostatniej minucie itp. */
  blocked(): boolean;
  minGapMs?: number;
}

export interface AdBreaks {
  /** Naturalna przerwa w grze: reklama pójdzie, jeśli portal ma reklamy, minął odstęp i nic jej nie blokuje. Zwraca, czy przerwa się odbyła. */
  naturalBreak(): Promise<boolean>;
  /** Reklama z nagrodą na życzenie gracza. Bez reklam na portalu albo w trakcie innej przerwy: `unavailable`. */
  rewarded(): Promise<RewardOutcome>;
  /** Czy trwa przerwa. */
  readonly busy: boolean;
}

export function createAdBreaks({ portal, now, setBreak, mute, blocked, minGapMs = MIDGAME_MIN_GAP_MS }: AdBreakDeps): AdBreaks {
  let busy = false;
  let lastAd = now();   // start gry liczy się jak reklama: pierwsza przerwa dopiero po pełnym odstępie

  async function during<T>(kind: AdBreakKind, show: (hooks: AdHooks) => Promise<T>, fallback: T): Promise<T> {
    busy = true;
    let muted = false;
    setBreak(kind);   // interfejs stoi od prośby do końca reklamy (albo odmowy)
    try {
      return await show({ started: () => { if (!muted) { muted = true; mute(true); } } });
    } catch {
      return fallback;   // portal obiecuje nie rzucać; gdyby jednak, gra ma ruszyć dalej
    } finally {
      lastAd = now();
      if (muted) mute(false);
      setBreak(null);
      busy = false;
    }
  }

  return {
    get busy() { return busy; },
    async naturalBreak() {
      if (!portal.ads || busy || blocked() || now() - lastAd < minGapMs) return false;
      await during('midgame', (hooks) => portal.midgame(hooks), undefined);
      return true;
    },
    rewarded() {
      if (!portal.ads || busy) return Promise.resolve('unavailable');
      return during<RewardOutcome>('rewarded', (hooks) => portal.rewarded(hooks), 'unavailable');
    },
  };
}
