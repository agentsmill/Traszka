import { describe, expect, it } from 'vitest';
import { MIRROR_INDEX_KEY, MIRROR_MAX_VALUE, createStorageMirror, installStorageMirror, syncAtBoot, type KeyValue, type ListableKeyValue } from './storageMirror';

/** Magazyn w pamięci z API `localStorage`; `fail` rzuca przy zapisie (pełny albo wyłączony moduł danych). */
class Store implements ListableKeyValue {
  readonly map = new Map<string, string>();
  fail = false;
  constructor(init: Record<string, string> = {}) { for (const [k, v] of Object.entries(init)) this.map.set(k, v); }
  get length(): number { return this.map.size; }
  key(i: number): string | null { return [...this.map.keys()][i] ?? null; }
  getItem(k: string): string | null { return this.map.get(k) ?? null; }
  setItem(k: string, v: string): void { if (this.fail) throw new Error('dataLimitExcedeed'); this.map.set(k, v); }
  removeItem(k: string): void { if (this.fail) throw new Error('dataModuleDisabled'); this.map.delete(k); }
  dump(): Record<string, string> { return Object.fromEntries(this.map); }
}

describe('lustro zapisu w module danych portalu', () => {
  it('zapis i skasowanie klucza gry idą do portalu razem ze spisem kluczy', () => {
    const cloud = new Store();
    const mirror = createStorageMirror(cloud);
    mirror.set('traszka:meta', '{"v":1}');
    mirror.set('traszka:save:abc', 'zapis');
    mirror.set('traszka:meta', '{"v":2}');
    expect(cloud.dump()).toEqual({
      'traszka:meta': '{"v":2}', 'traszka:save:abc': 'zapis', [MIRROR_INDEX_KEY]: '["traszka:meta","traszka:save:abc"]',
    });
    mirror.remove('traszka:save:abc');
    expect(cloud.dump()).toEqual({ 'traszka:meta': '{"v":2}', [MIRROR_INDEX_KEY]: '["traszka:meta"]' });
    expect(mirror.keys()).toEqual(['traszka:meta']);
  });

  it('pomija klucze spoza gry, sam spis i za duże wartości', () => {
    const cloud = new Store();
    const mirror = createStorageMirror(cloud);
    mirror.set('cudzy-klucz', 'x');
    mirror.set(MIRROR_INDEX_KEY, 'podmiana');
    mirror.set('traszka:save:wielki', 'x'.repeat(MIRROR_MAX_VALUE + 1));
    mirror.remove('traszka:nieznany');
    expect(cloud.dump()).toEqual({});
  });

  it('pełny albo wyłączony moduł danych niczego nie psuje', () => {
    const cloud = new Store();
    const mirror = createStorageMirror(cloud);
    mirror.set('traszka:meta', 'a');
    cloud.fail = true;
    expect(() => { mirror.set('traszka:save:x', 'b'); mirror.remove('traszka:meta'); }).not.toThrow();
    cloud.fail = false;
    expect(cloud.getItem('traszka:meta')).toBe('a');
    expect(mirror.keys()).toEqual(['traszka:meta']);   // spis mówi to, co naprawdę leży w portalu
  });

  it('uszkodzony spis w portalu czyta się jak pusty', () => {
    const cloud = new Store({ [MIRROR_INDEX_KEY]: '{nie json' });
    expect(createStorageMirror(cloud).keys()).toEqual([]);
    const odd = new Store({ [MIRROR_INDEX_KEY]: '["traszka:meta", 7, "cudzy", "traszka:keys"]' });
    expect(createStorageMirror(odd).keys()).toEqual(['traszka:meta']);
  });
});

describe('rozruch: portal i przeglądarka uzgadniają zapis', () => {
  it('to, co pamięta portal, nadpisuje przeglądarkę, a nieznane portalowi klucze gry jadą do niego', () => {
    const local = new Store({ 'traszka:meta': 'stara-meta', 'traszka:save:gosc': 'zapis-goscia', 'inna-gra': 'nie ruszać' });
    const cloud = new Store({ 'traszka:meta': 'meta-z-konta', 'traszka:last': 'abc', [MIRROR_INDEX_KEY]: '["traszka:meta","traszka:last"]' });
    const mirror = syncAtBoot(local, cloud);
    expect(local.dump()).toEqual({ 'traszka:meta': 'meta-z-konta', 'traszka:last': 'abc', 'traszka:save:gosc': 'zapis-goscia', 'inna-gra': 'nie ruszać' });
    expect(cloud.getItem('traszka:save:gosc')).toBe('zapis-goscia');
    expect(cloud.getItem('inna-gra')).toBeNull();
    expect(mirror.keys().sort()).toEqual(['traszka:last', 'traszka:meta', 'traszka:save:gosc']);
  });

  it('pusty portal (pierwsza wizyta) zostawia przeglądarkę w spokoju', () => {
    const local = new Store();
    const cloud = new Store();
    expect(syncAtBoot(local, cloud).keys()).toEqual([]);
    expect(local.dump()).toEqual({});
    expect(cloud.dump()).toEqual({});
  });

  it('spis wskazuje klucz, którego portal już nie ma: przeglądarka zostaje, jaka była', () => {
    const local = new Store({ 'traszka:meta': 'moja' });
    const cloud = new Store({ [MIRROR_INDEX_KEY]: '["traszka:meta"]' });
    syncAtBoot(local, cloud);
    expect(local.getItem('traszka:meta')).toBe('moja');
  });
});

describe('podpięcie pod localStorage', () => {
  it('zapis przez podpięty magazyn trafia do lustra, a inny magazyn tego prototypu nie', () => {
    const proto: KeyValue = {
      getItem(this: Store, k) { return this.map.get(k) ?? null; },
      setItem(this: Store, k, v) { this.map.set(k, v); },
      removeItem(this: Store, k) { this.map.delete(k); },
    };
    const make = (): KeyValue & { map: Map<string, string> } => Object.assign(Object.create(proto) as KeyValue, { map: new Map<string, string>() });
    const local = make();
    const session = make();
    const cloud = new Store();
    installStorageMirror(proto, local, createStorageMirror(cloud));

    local.setItem('traszka:meta', 'm');
    session.setItem('traszka:meta', 'sesja');
    expect(local.map.get('traszka:meta')).toBe('m');          // zwykły zapis działa jak zawsze
    expect(session.map.get('traszka:meta')).toBe('sesja');
    expect(cloud.getItem('traszka:meta')).toBe('m');          // w portalu tylko to, co poszło przez localStorage

    local.removeItem('traszka:meta');
    expect(local.map.has('traszka:meta')).toBe(false);
    expect(cloud.getItem('traszka:meta')).toBeNull();
  });
});
