import { describe, expect, it } from 'vitest';
import { MIDGAME_MIN_GAP_MS, createAdBreaks, type AdBreakKind } from './adBreaks';
import type { AdHooks, RewardOutcome } from './portal';

/** Portal na atrapach: reklama kończy się, gdy test zwolni `release`; `started` decyduje, czy reklama naprawdę ruszyła. */
function setup(options: { ads?: boolean; blocked?: () => boolean; reward?: RewardOutcome; started?: boolean; throws?: boolean } = {}) {
  const log: string[] = [];
  let time = 0;
  let release: () => void = () => {};
  const gate = (): Promise<void> => new Promise<void>((resolve) => { release = resolve; });
  const run = async (hooks: AdHooks | undefined): Promise<void> => {
    if (options.throws) throw new Error('SDK padło');
    if (options.started !== false) hooks?.started?.();
    await gate();
  };
  const portal = {
    ads: options.ads ?? true,
    midgame: async (hooks?: AdHooks): Promise<void> => { log.push('midgame'); await run(hooks); },
    rewarded: async (hooks?: AdHooks): Promise<RewardOutcome> => { log.push('rewarded'); await run(hooks); return options.reward ?? 'granted'; },
  };
  const breaks = createAdBreaks({
    portal,
    now: () => time,
    setBreak: (kind: AdBreakKind | null) => { log.push(`break:${kind ?? 'koniec'}`); },
    mute: (on) => { log.push(on ? 'cisza' : 'dźwięk'); },
    blocked: options.blocked ?? (() => false),
  });
  return { breaks, log, portal, pass: (ms: number) => { time += ms; }, release: () => release() };
}
const tick = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 0); });

describe('przerwy reklamowe w naturalnej pauzie gry', () => {
  it('pierwsza przerwa dopiero po pełnym odstępie od startu gry', async () => {
    const h = setup();
    h.pass(MIDGAME_MIN_GAP_MS - 1);
    expect(await h.breaks.naturalBreak()).toBe(false);
    expect(h.log).toEqual([]);
    h.pass(1);
    const done = h.breaks.naturalBreak();
    await tick();
    expect(h.breaks.busy).toBe(true);
    expect(h.log).toEqual(['break:midgame', 'midgame', 'cisza']);   // interfejs stoi od prośby, dźwięk cichnie od startu reklamy
    h.release();
    expect(await done).toBe(true);
    expect(h.log).toEqual(['break:midgame', 'midgame', 'cisza', 'dźwięk', 'break:koniec']);
    expect(h.breaks.busy).toBe(false);
  });

  it('po przerwie następna znów czeka pełny odstęp, liczony od końca reklamy', async () => {
    const h = setup();
    h.pass(MIDGAME_MIN_GAP_MS);
    const first = h.breaks.naturalBreak();
    await tick();
    h.pass(30_000);   // reklama trwała pół minuty
    h.release();
    await first;
    h.pass(MIDGAME_MIN_GAP_MS - 1);
    expect(await h.breaks.naturalBreak()).toBe(false);
    h.pass(1);
    const second = h.breaks.naturalBreak();
    await tick();
    h.release();
    expect(await second).toBe(true);
  });

  it('nie prosi o reklamę bez reklam na portalu, pod blokadą ani w trakcie innej przerwy', async () => {
    const none = setup({ ads: false });
    none.pass(MIDGAME_MIN_GAP_MS);
    expect(await none.breaks.naturalBreak()).toBe(false);

    const blocked = setup({ blocked: () => true });
    blocked.pass(MIDGAME_MIN_GAP_MS);
    expect(await blocked.breaks.naturalBreak()).toBe(false);
    expect(blocked.log).toEqual([]);

    const busy = setup();
    busy.pass(MIDGAME_MIN_GAP_MS);
    const first = busy.breaks.naturalBreak();
    await tick();
    expect(await busy.breaks.naturalBreak()).toBe(false);   // drugi sklep zamknął dzień w tej samej chwili
    expect(busy.log.filter((x) => x === 'midgame')).toHaveLength(1);
    busy.release();
    await first;
  });

  it('reklama, która nie ruszyła (portal odmówił), nie ucina dźwięku', async () => {
    const h = setup({ started: false });
    h.pass(MIDGAME_MIN_GAP_MS);
    const done = h.breaks.naturalBreak();
    await tick();
    h.release();
    await done;
    expect(h.log).toEqual(['break:midgame', 'midgame', 'break:koniec']);
  });

  it('portal, który rzucił, nie zostawia gry pod zasłoną', async () => {
    const h = setup({ throws: true });
    h.pass(MIDGAME_MIN_GAP_MS);
    expect(await h.breaks.naturalBreak()).toBe(true);
    expect(h.log).toEqual(['break:midgame', 'midgame', 'break:koniec']);
    expect(h.breaks.busy).toBe(false);
  });
});

describe('reklama z nagrodą', () => {
  it('nie czeka na odstęp i oddaje wynik portalu', async () => {
    const h = setup({ reward: 'granted' });
    const done = h.breaks.rewarded();
    await tick();
    expect(h.log).toEqual(['break:rewarded', 'rewarded', 'cisza']);
    h.release();
    expect(await done).toBe('granted');
    expect(h.log.slice(-2)).toEqual(['dźwięk', 'break:koniec']);
  });

  it('liczy się do odstępu: zaraz po niej naturalnej przerwy nie ma', async () => {
    const h = setup();
    h.pass(MIDGAME_MIN_GAP_MS * 2);
    const done = h.breaks.rewarded();
    await tick();
    h.release();
    await done;
    expect(await h.breaks.naturalBreak()).toBe(false);   // wymóg portalu: nie łączyć reklamy z nagrodą z przerwą w tym samym miejscu
  });

  it('bez reklam na portalu, w trakcie przerwy i po błędzie portalu: niedostępna', async () => {
    expect(await setup({ ads: false }).breaks.rewarded()).toBe('unavailable');
    expect(await setup({ throws: true }).breaks.rewarded()).toBe('unavailable');

    const h = setup();
    const first = h.breaks.rewarded();
    await tick();
    expect(await h.breaks.rewarded()).toBe('unavailable');
    h.release();
    await first;
  });

  it('przerwana albo niedostępna wraca tak, jak powiedział portal', async () => {
    for (const reward of ['skipped', 'unavailable'] as const) {
      const h = setup({ reward });
      const done = h.breaks.rewarded();
      await tick();
      h.release();
      expect(await done).toBe(reward);
    }
  });
});
