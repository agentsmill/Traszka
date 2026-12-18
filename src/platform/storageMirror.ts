/*
 * Lustro zapisu gry w module danych portalu. Gra pisze do `localStorage` pod kluczami `traszka:*` (zapis sklepów, meta, bieg, samouczek,
 * język) i nic o portalu nie wie. Portal wymaga, żeby postęp leżał w jego module danych (idzie wtedy za kontem gracza na inne urządzenie),
 * więc w buildzie portalowym każdy zapis i każde skasowanie takiego klucza trafia też tam, a przy starcie gra dostaje z powrotem to,
 * co portal pamięta. Moduł danych nie umie wymienić swoich kluczy, stąd spis pod `MIRROR_INDEX_KEY`.
 *
 * Wszystko tutaj jest „na ile się da”: moduł danych może być wyłączony albo pełny (limit 1 MB), a gra ma wtedy działać dalej na
 * `localStorage`, tak jak na własnej stronie.
 */

/** Tyle, ile potrzeba od magazynu po obu stronach (moduł danych portalu ma to samo API co `localStorage`). */
export interface KeyValue {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}
/** Magazyn, którego klucze da się wymienić (`localStorage`). */
export interface ListableKeyValue extends KeyValue {
  readonly length: number;
  key(index: number): string | null;
}

export const MIRROR_PREFIX = 'traszka:';
/** Spis kluczy trzymanych w module danych (tablica JSON). Sam nie jest kluczem gry. */
export const MIRROR_INDEX_KEY = 'traszka:keys';
/** Większych wartości nie wysyłamy: limit modułu to 1 MB na wszystko, a zapis sklepu ma najwyżej ok. 62 KB. */
export const MIRROR_MAX_VALUE = 200_000;

const mirrored = (key: string): boolean => key.startsWith(MIRROR_PREFIX) && key !== MIRROR_INDEX_KEY;

function readIndex(cloud: KeyValue): string[] {
  try {
    const parsed: unknown = JSON.parse(cloud.getItem(MIRROR_INDEX_KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((k): k is string => typeof k === 'string' && mirrored(k)) : [];
  } catch {
    return [];
  }
}

export interface StorageMirror {
  /** Gra zapisała klucz: to samo idzie do portalu (klucze spoza gry i za duże wartości pomijamy). */
  set(key: string, value: string): void;
  /** Gra skasowała klucz. */
  remove(key: string): void;
  /** Klucze, które portal teraz pamięta. */
  keys(): string[];
}

/** Lustro nad modułem danych `cloud`. Żadna metoda nie rzuca. */
export function createStorageMirror(cloud: KeyValue): StorageMirror {
  const index = new Set(readIndex(cloud));
  const saveIndex = (): void => { cloud.setItem(MIRROR_INDEX_KEY, JSON.stringify([...index])); };
  return {
    set(key, value) {
      if (!mirrored(key) || value.length > MIRROR_MAX_VALUE) return;
      try {
        cloud.setItem(key, value);
        if (!index.has(key)) { index.add(key); saveIndex(); }
      } catch { /* moduł wyłączony albo pełny: zapis zostaje w przeglądarce */ }
    },
    remove(key) {
      if (!mirrored(key) || !index.has(key)) return;
      try {
        cloud.removeItem(key);
        index.delete(key);
        saveIndex();
      } catch { /* jak wyżej */ }
    },
    keys: () => [...index],
  };
}

/**
 * Rozruch: najpierw to, co pamięta portal, nadpisuje `local` (konto gracza z innego urządzenia wygrywa z tym, co leży w tej przeglądarce),
 * potem klucze gry, których portal jeszcze nie zna (gracz grał tu wcześniej jako gość), jadą do portalu. Zwraca lustro do dalszych zapisów.
 */
export function syncAtBoot(local: ListableKeyValue, cloud: KeyValue): StorageMirror {
  const mirror = createStorageMirror(cloud);
  for (const key of mirror.keys()) {
    try {
      const value = cloud.getItem(key);
      if (value !== null) local.setItem(key, value);
    } catch { /* klucz zostaje, jaki był w przeglądarce */ }
  }
  const known = new Set(mirror.keys());
  const mine: string[] = [];
  try {
    for (let i = 0; i < local.length; i++) {
      const key = local.key(i);
      if (key !== null && mirrored(key) && !known.has(key)) mine.push(key);
    }
  } catch { /* zablokowany localStorage: nie ma czego wysyłać */ }
  for (const key of mine) {
    try {
      const value = local.getItem(key);
      if (value !== null) mirror.set(key, value);
    } catch { /* pomijamy */ }
  }
  return mirror;
}

/**
 * Podpina lustro pod `target` (prawdziwy `localStorage`): `setItem` i `removeItem` robią to, co zawsze, a potem to samo w lustrze.
 * Podmieniamy metody na prototypie (`proto`, czyli `Storage.prototype`), bo na samym obiekcie przypisanie stałoby się kluczem magazynu;
 * inne magazyny tego prototypu (`sessionStorage`) działają po staremu.
 */
export function installStorageMirror(proto: KeyValue, target: object, mirror: StorageMirror): void {
  const { setItem, removeItem } = proto;
  proto.setItem = function patchedSetItem(this: unknown, key: string, value: string): void {
    setItem.call(this, key, value);
    if (this === target) mirror.set(String(key), String(value));
  };
  proto.removeItem = function patchedRemoveItem(this: unknown, key: string): void {
    removeItem.call(this, key);
    if (this === target) mirror.remove(String(key));
  };
}
