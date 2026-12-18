import { describe, expect, it } from 'vitest';
import { PORTAL_BUILD, bootPortal, nonePortal } from './index';
import type { CgSdk } from './crazygames';

const env = (over: Partial<Parameters<typeof bootPortal>[0]> = {}): Parameters<typeof bootPortal>[0] => ({
  build: '', dev: false, params: new URLSearchParams(), scope: {}, storage: null, ...over,
});

describe('rozruch portalu', () => {
  it('pod Vitest i na własnej stronie portalu nie ma', async () => {
    expect(PORTAL_BUILD).toBe('');
    expect(await bootPortal(env())).toBe(nonePortal);
    expect(nonePortal).toMatchObject({ ads: false, online: true, lang: null });
    expect(await nonePortal.rewarded()).toBe('unavailable');
  });

  it('atrapa: w buildzie `mock` zawsze, adresem `?portal=mock` tylko w buildzie deweloperskim', async () => {
    expect((await bootPortal(env({ build: 'mock' }))).id).toBe('mock');
    expect((await bootPortal(env({ dev: true, params: new URLSearchParams('portal=mock') }))).id).toBe('mock');
    expect((await bootPortal(env({ dev: false, params: new URLSearchParams('portal=mock') }))).id).toBe('none');
    const skipped = await bootPortal(env({ build: 'mock', params: new URLSearchParams('reward=skipped&adMs=1') }));
    expect(await skipped.rewarded()).toBe('skipped');
  });

  it('build portalowy bez SDK: gra bez reklam i bez własnego serwera', async () => {
    const portal = await bootPortal(env({ build: 'crazygames' }));
    expect(portal).toMatchObject({ id: 'none', ads: false, online: false });
  });

  it('build portalowy z SDK: portal wstaje, a zapis z konta gracza trafia do przeglądarki przed grą', async () => {
    const cloud = new Map<string, string>([['traszka:meta', 'z-konta'], ['traszka:keys', '["traszka:meta"]']]);
    const sdk: CgSdk = {
      init: async () => {},
      environment: 'crazygames',
      game: { gameplayStart() {}, gameplayStop() {}, loadingStart() {}, loadingStop() {}, happytime() {} },
      ad: { requestAd() {}, hasAdblock: async () => false },
      data: { getItem: (k) => cloud.get(k) ?? null, setItem: (k, v) => { cloud.set(k, v); }, removeItem: (k) => { cloud.delete(k); } },
    };
    const map = new Map<string, string>([['traszka:meta', 'lokalna']]);
    const proto = {
      getItem(this: { map: Map<string, string> }, k: string) { return this.map.get(k) ?? null; },
      setItem(this: { map: Map<string, string> }, k: string, v: string) { this.map.set(k, v); },
      removeItem(this: { map: Map<string, string> }, k: string) { this.map.delete(k); },
    };
    const local = Object.assign(Object.create(proto) as typeof proto, {
      map, get length() { return map.size; }, key: (i: number) => [...map.keys()][i] ?? null,
    });
    const portal = await bootPortal(env({ build: 'crazygames', scope: { CrazyGames: { SDK: sdk } }, storage: { local, proto } }));
    expect(portal).toMatchObject({ id: 'crazygames', ads: true, online: false });
    expect(map.get('traszka:meta')).toBe('z-konta');
    local.setItem('traszka:last', 'abc');   // zapis gry po rozruchu idzie też do portalu
    expect(cloud.get('traszka:last')).toBe('abc');
  });
});
