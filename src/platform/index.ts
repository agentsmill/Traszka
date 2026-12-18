import { nonePortal, createMockPortal, type Portal, type RewardOutcome } from './portal';
import { installStorageMirror, syncAtBoot, type ListableKeyValue, type KeyValue } from './storageMirror';

export type { AdHooks, Portal, PortalId, RewardOutcome } from './portal';
export { nonePortal, createMockPortal } from './portal';
export { createAdBreaks, MIDGAME_MIN_GAP_MS, type AdBreaks, type AdBreakKind } from './adBreaks';
export { createGameplayTracker, type GameplayTracker } from './gameplay';

/**
 * Dla którego portalu zbudowano tę kopię gry: `''` (własna strona), `crazygames` albo `mock`. Wstawia to `vite.config.ts` ze zmiennej
 * `PORTAL` (`npm run build:crazygames`); pod Vitest i w funkcjach serwera stałej nie ma, więc wychodzi własna strona.
 */
export const PORTAL_BUILD: string = typeof __PORTAL__ === 'string' ? __PORTAL__ : '';

export interface PortalBootEnv {
  /** `PORTAL_BUILD`. */
  build: string;
  /** Build deweloperski: wolno włączyć atrapę adresem `?portal=mock`. */
  dev: boolean;
  params: URLSearchParams;
  /** `window`: tam SDK portalu zostawia swój obiekt. */
  scope: unknown;
  /** `localStorage` i `Storage.prototype` (null: zablokowane, zapis w portalu się wtedy nie odbije). */
  storage: { local: ListableKeyValue; proto: KeyValue } | null;
  onAdsChange?(ads: boolean): void;
  onMute?(muted: boolean): void;
  warn?(message: string): void;
}

const REWARDS: readonly RewardOutcome[] = ['granted', 'skipped', 'unavailable'];

/**
 * Rozruch portalu, przed wszystkim, co czyta zapis gry: build portalowy czeka na SDK, odbiera z modułu danych portalu zapis gracza
 * i podpina lustro zapisu (`storageMirror.ts`). Zawsze zwraca portal: gdy SDK nie wstało, kopia portalowa gra bez reklam i bez
 * własnego serwera (pod cudzym adresem `/api` nie jest nasze), a własna strona dostaje `nonePortal`. Nie rzuca.
 */
export async function bootPortal(env: PortalBootEnv): Promise<Portal> {
  const { build, dev, params } = env;
  if (build === 'mock' || (dev && params.get('portal') === 'mock')) {
    const reward = params.get('reward');
    const adMs = Number(params.get('adMs'));
    return createMockPortal({
      reward: REWARDS.find((r) => r === reward) ?? 'granted',
      ...(Number.isFinite(adMs) && adMs > 0 ? { adMs } : {}),
    });
  }
  if (build !== 'crazygames') return nonePortal;
  try {
    const { startCrazyGames } = await import('./crazygames');
    const started = await startCrazyGames(env.scope, { onAdsChange: env.onAdsChange, onMute: env.onMute, warn: env.warn });
    if (!started) return { ...nonePortal, online: false };
    if (started.data && env.storage) {
      try {
        installStorageMirror(env.storage.proto, env.storage.local, syncAtBoot(env.storage.local, started.data));
      } catch (error) {
        env.warn?.(`Portal: zapis zostaje tylko w przeglądarce (${error instanceof Error ? error.message : String(error)})`);
      }
    }
    return started.portal;
  } catch (error) {
    env.warn?.(`Portal: SDK nie wstało (${error instanceof Error ? error.message : String(error)})`);
    return { ...nonePortal, online: false };
  }
}
