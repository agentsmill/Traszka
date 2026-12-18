import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath, URL } from 'node:url';
import type { Plugin } from 'vite';
import { configDefaults, defineConfig } from 'vitest/config';

/**
 * Wersja gry wstawiana do kodu jako `__GAME_VERSION__` (czyta ją `src/game/version.ts`). Poza Vitest to
 * `<wersja z package.json>+<12 znaków commita>`: commit z Vercela, a lokalnie z gita; bez jednego i drugiego `dev`.
 * Pod Vitest stałe `test`, żeby testy i zapisy w fixturach nie zależały od tego, na którym commicie je puszczono.
 */
function gameVersion(mode: string): string {
  if (mode === 'test') return 'test';
  const pkg = JSON.parse(readFileSync(fileURLToPath(new URL('./package.json', import.meta.url)), 'utf8')) as { version: string };
  let sha = (process.env.VERCEL_GIT_COMMIT_SHA ?? '').slice(0, 12);
  if (!sha) {
    try {
      // stderr w pustkę: bez gita (albo poza repozytorium) build ma po cichu dostać `dev`, a nie zaśmiecić konsoli.
      sha = execSync('git rev-parse --short=12 HEAD', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().slice(0, 12);
    } catch {
      sha = '';
    }
  }
  return `${pkg.version}+${sha || 'dev'}`;
}

/**
 * Portal z grami, dla którego budujemy (`PORTAL=crazygames npm run build`, skrót: `npm run build:crazygames`): gra dostaje stałą
 * `__PORTAL__` (czyta ją `src/platform`), wynik ląduje w `dist-<portal>/`, a strona dostaje skrypt SDK portalu w `<head>`.
 * Bez zmiennej to zwykły build własnej strony do `dist/`, bajt w bajt jak dotąd. Pod Vitest zawsze pusty.
 */
const PORTAL_SDK: Record<string, string | null> = {
  crazygames: 'https://sdk.crazygames.com/crazygames-sdk-v3.js',
  mock: null,
};
function portalOf(mode: string): string {
  const portal = mode === 'test' ? '' : (process.env.PORTAL ?? '');
  if (portal !== '' && !(portal in PORTAL_SDK)) throw new Error(`Nieznany portal „${portal}”. Znane: ${Object.keys(PORTAL_SDK).join(', ')}.`);
  return portal;
}
/** Skrypt SDK portalu w `<head>`, przed kodem gry (wymóg CrazyGames: SDK wczytane z ich adresu, zanim gra zawoła `init`). */
function portalSdk(portal: string): Plugin {
  return {
    name: 'traszka-portal-sdk',
    transformIndexHtml: () => {
      const src = PORTAL_SDK[portal];
      return src ? [{ tag: 'script', attrs: { src }, injectTo: 'head-prepend' }] : [];
    },
  };
}

export default defineConfig(({ mode }) => ({
  // Ścieżki względne: build działa z dowolnego katalogu (GitHub Pages: /Traszka/, portal z grami: katalog na ich CDN). Assety GLB idą przez `assetUrl`.
  base: './',
  define: {
    __GAME_VERSION__: JSON.stringify(gameVersion(mode)),
    __PORTAL__: JSON.stringify(portalOf(mode)),
  },
  plugins: [portalSdk(portalOf(mode))],
  build: {
    outDir: portalOf(mode) === '' ? 'dist' : `dist-${portalOf(mode)}`,
  },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  // `.claude/worktrees/` trzyma worktree równoległych sesji: pełne kopie repozytorium z własnymi testami i plikami,
  // których ten katalog nie powinien ani testować, ani obserwować (vite przeładowywał się w trakcie testów).
  server: {
    watch: { ignored: ['**/.claude/**'] },
  },
  test: {
    environment: 'node',
    // CI GitHuba w pełnym biegu bywa 5–8× wolniejsze niż lokalnie, więc testy po 0,6 s przekraczały tam domyślne 5 s. Lokalnie limit
    // zostaje domyślny, żeby test, który naprawdę zwolnił, dalej było widać.
    testTimeout: process.env.CI ? 30_000 : 5_000,
    exclude: [...configDefaults.exclude, '.claude/**'],
  },
}));
