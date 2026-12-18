import type { Portal } from './portal';

/**
 * Pilnuje, żeby portal dostawał `gameplayStart` i `gameplayStop` tylko przy zmianie: pętla klatek woła `update` co klatkę z odpowiedzią
 * „czy gracz teraz gra” (czas płynie, nic go nie zasłania), a portal słyszy o tym raz. Wczytywanie zgłasza się osobno i też tylko raz.
 */
export interface GameplayTracker {
  /** Co klatkę: czy gra właśnie trwa (jest sklep, nie ma okna ani pauzy, karta przeglądarki jest widoczna). */
  update(playing: boolean): void;
  /** Pierwszy sklep stoi w scenie: koniec wczytywania (kolejne wywołania nic nie robią). */
  loaded(): void;
}

export function createGameplayTracker(portal: Pick<Portal, 'gameplayStart' | 'gameplayStop' | 'loadingStart' | 'loadingStop'>): GameplayTracker {
  let playing = false;
  let loadDone = false;
  portal.loadingStart();
  return {
    update(next) {
      if (next === playing) return;
      playing = next;
      if (next) portal.gameplayStart();
      else portal.gameplayStop();
    },
    loaded() {
      if (loadDone) return;
      loadDone = true;
      portal.loadingStop();
    },
  };
}
