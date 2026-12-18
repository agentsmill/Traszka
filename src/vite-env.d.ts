/// <reference types="vite/client" />

/** Wersja gry wstawiana w czasie budowania przez `define` w `vite.config.ts` (czytaj ją przez `GAME_VERSION` z `game/version`). */
declare const __GAME_VERSION__: string;
/** Portal, dla którego zbudowano tę kopię gry (`''`, `crazygames`, `mock`); wstawia `vite.config.ts` ze zmiennej `PORTAL` (czytaj przez `PORTAL_BUILD` z `platform`). */
declare const __PORTAL__: string | undefined;
