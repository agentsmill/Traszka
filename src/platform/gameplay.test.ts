import { describe, expect, it } from 'vitest';
import { createGameplayTracker } from './gameplay';
import { createMockPortal } from './portal';

describe('zdarzenia rozgrywki dla portalu', () => {
  it('wczytywanie zgłasza się raz, a „gra / nie gra” tylko przy zmianie', () => {
    const portal = createMockPortal();
    const tracker = createGameplayTracker(portal);
    expect(portal.log).toEqual(['loadingStart']);
    tracker.update(false);   // ekran startowy: jeszcze nie gra
    tracker.loaded();
    tracker.loaded();
    for (let i = 0; i < 5; i++) tracker.update(true);    // pięć klatek gry
    for (let i = 0; i < 3; i++) tracker.update(false);   // okno raportu
    tracker.update(true);
    expect(portal.log).toEqual(['loadingStart', 'loadingStop', 'gameplayStart', 'gameplayStop', 'gameplayStart']);
  });
});
