import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEBT_LIMIT, HOUR_CURVE, REMANENT, WAGE_PER_DAY } from '@/sim/economy/catalog';
import { DEBT_WARN, LOC_LABEL, createEconomy, debtWarningText, expectedDailyCustomers, freeSpots, kpiScaleOf, nextRemont, upgradeBlocker, wagesPerDay, type CommandResult, type EconomyState, type MonthReport } from '@/sim/economy/economy';
import type { Command } from '@/sim/economy/commands';
import { forecastMonth, spendCheck } from '@/sim/economy/forecast';
import { forecastFirm } from '@/sim/firm/forecast';
import { dueOf, planFor, type Installment } from '@/sim/economy/franchisee';
import { dayOf, formatClock, formatDate } from '@/sim/economy/calendar';
import { KPI, KPI_FLAVOR, kpiTitle } from '@/sim/economy/tycoon/kpi';
import { dayOfMinute, roundNice } from '@/sim/economy/tycoon/time';
import { MILESTONES } from '@/sim/economy/milestones';
import { staffOnShift } from '@/sim/economy/tycoon/shift';
import { PROFILE_HINT, PROFILE_LABEL, STAFF_PROFILES, STAFF_TASKS, TASK_LABEL, type StaffTask } from '@/sim/economy/tycoon/staff';
import { trustTier } from '@/sim/economy/tycoon/trust';
import { WUT } from '@/sim/economy/tycoon/wut';
import { WEATHER_LABEL } from '@/sim/economy/tycoon/cleanliness';
import { computeStoreInfo, type PalletLoc, type StoreInfo } from '@/sim/economy/storeInfo';
import { EQUIPMENT, UPGRADES } from '@/sim/economy/upgrades';
import { layoutFor } from '@/sim/store/layoutFor';
import { lang } from '@/i18n';
import { districtSite } from '@/sim/city/districts';
import { noticeEndDay } from '@/sim/firm/closure';
import { econ, firm, metaView, monthPreview, ranked, selectedLot, sheetFolded, speed, tab, type GameActions } from '../state';
import { firmOf } from '@/game/session';
import { applyFirmCommand } from '@/sim/firm/commands';
import { FIRM_GOALS } from '@/sim/firm/goals';
import { emptyStepOut } from '@/sim/firm/firm';
import { lotAddress, storeName } from '../city/firmText';
import { networkRow } from '../city/storeSwitcherModel';
import { openSecond, partnerSession } from '../../../tests/firmKit';
import { CityPanel } from '../city/CityPanel';
import { Bar, FOLD_MIN_PX, GoalsPanel, PalletItem, PalletsPanel, PeoplePanel, Sheet, ShopPanel, StorePanel, TabBar, foldGesture, remontsAway } from './panels';
import { int, minusZl, money, percentOf, plural, signedZl, zl } from './format';
import { buttonAria, buttonLabelled, buttonsOf, click, labels, sectionTitled, textOf, walk, type Vnode } from './vnodeTree';

/** Atrapa `GameActions`: panele tylko wysyłają polecenia, więc liczy się wyłącznie `dispatch`. */
function fakeGame(): GameActions & { dispatch: ReturnType<typeof vi.fn<(cmd: Command) => CommandResult>> } {
  return {
    dispatch: vi.fn<(cmd: Command) => CommandResult>(() => ({ ok: true })),
    claimWelcome: vi.fn(), claimWelcomeDoubled: vi.fn(async () => 'unavailable' as const), setSound: vi.fn(), setVibration: vi.fn(), restart: vi.fn(), newStore: vi.fn(),
    startRanked: vi.fn(() => false), resumeRanked: vi.fn(() => false), leaveRanked: vi.fn(), abandonRanked: vi.fn(),
    openFinish: vi.fn(), rememberNick: vi.fn(),
    firm: vi.fn(() => ({ ok: false as const, reason: 'store' as const })),
  };
}

/** Gra z pieniędzmi, poziomem i Ogonkami na wszystko, żeby żaden przycisk nie miał blokady z powodu stanu. */
function rich(): { s: EconomyState; info: StoreInfo } {
  const info = computeStoreInfo(layoutFor('panele', 0));
  const s = createEconomy('panele', info);
  s.cash = 1e7;
  s.level = 30;
  s.ogonki = 500;
  return { s, info };
}

afterEach(() => {
  econ.value = null;
  firm.value = null;
  tab.value = null;
  sheetFolded.value = false;
  selectedLot.value = null;
  metaView.value = { points: 0, stores: 0, networkIncome: 0, network: [], sound: true, vibration: true };
  speed.value = 1;
  ranked.value = null;
});

describe('panele wysyłają polecenia przez game.dispatch, a nie wołają symulacji', () => {
  it('paleta: „Rozładuj” wysyła tapPallet z id, a przesunięcia movePallet z miejscem; „Odeślij” nie ma (palet nikt nie odsyła)', () => {
    const { s, info } = rich();
    const p = s.pallets[0]!;
    const game = fakeGame();
    const tree = PalletItem({ s, info, id: p.id, game });
    click(buttonLabelled(tree, 'Rozładuj'));
    expect(game.dispatch).toHaveBeenLastCalledWith({ type: 'tapPallet', palletId: p.id });
    const moves: [string, PalletLoc][] = [['Na zaplecze', 'backroom'], ['Do sali', 'floor'], ['Pod sklep', 'sidewalk']];
    const offered = moves.filter(([, loc]) => loc !== p.loc);
    expect(offered).toHaveLength(2);   // każde miejsce poza obecnym
    for (const [label, loc] of offered) {
      click(buttonLabelled(tree, label));
      expect(game.dispatch).toHaveBeenLastCalledWith({ type: 'movePallet', palletId: p.id, loc });
    }
    expect(game.dispatch).toHaveBeenCalledTimes(3);
    for (const compact of [false, true]) {
      const buttons = labels(PalletItem({ s, info, id: p.id, game, compact }));
      expect(buttons, `compact ${compact}`).not.toContain('Odeślij');
      expect(buttons.join('|'), `compact ${compact}`).not.toMatch(/odeśl/i);
    }
    expect(game.dispatch.mock.calls.some(([cmd]) => cmd.type === 'returnPallet')).toBe(false);
  });

  describe('paleta w przejściu (nadmiar, który postawił kierowca)', () => {
    /** Paleta nr 0 postawiona w przejściu; reszta palet zostaje tam, gdzie była. */
    function inAisle(): { s: EconomyState; info: StoreInfo; id: number } {
      const { s, info } = rich();
      const p = s.pallets[0]!;
      Object.assign(p, { loc: 'aisle', spot: 0 });
      return { s, info, id: p.id };
    }

    it('przenosiny nigdy nie mają przejść za cel, ale paletę z przejścia da się przenieść na każde zwykłe miejsce', () => {
      const { s, info, id } = inAisle();
      const game = fakeGame();
      const target = { 'Na zaplecze': 'backroom', 'Do sali': 'floor', 'Pod sklep': 'sidewalk' } as const;
      for (const loc of ['sidewalk', 'backroom', 'floor', 'aisle'] as const) {
        s.pallets.find((x) => x.id === id)!.loc = loc;
        const moves = labels(PalletItem({ s, info, id, game })).filter((b) => b !== 'Rozładuj');
        expect(moves.sort(), loc).toEqual(Object.keys(target).filter((label) => target[label as keyof typeof target] !== loc).sort());   // wszystkie zwykłe miejsca poza obecnym
        expect(moves.join('|'), loc).not.toMatch(/przej/i);
      }
      s.pallets.find((x) => x.id === id)!.loc = 'aisle';
      const tree = PalletItem({ s, info, id, game });
      for (const [label, loc] of [['Na zaplecze', 'backroom'], ['Do sali', 'floor'], ['Pod sklep', 'sidewalk']] as const) {
        const button = buttonLabelled(tree, label);
        expect(button.props.disabled, label).toBe(freeSpots(s, info, loc) === 0);
        if (freeSpots(s, info, loc) > 0) {
          click(button);
          expect(game.dispatch).toHaveBeenLastCalledWith({ type: 'movePallet', palletId: id, loc });
        }
      }
      expect(game.dispatch.mock.calls.every(([cmd]) => cmd.type === 'movePallet' && cmd.loc !== 'aisle')).toBe(true);
    });

    it('ma wyróżnienie ostrzegawcze z ⚠️ jak paleta pod sklepem, a zwykła paleta w sali go nie ma', () => {
      const { s, info, id } = inAisle();
      const game = fakeGame();
      const classes = (tree: Vnode): string[] => String(tree.props.class).split(' ');
      const aisle = PalletItem({ s, info, id, game }) as Vnode;
      expect(classes(aisle)).toContain('risk');
      expect(textOf(aisle)).toContain(`${LOC_LABEL.aisle} ⚠️`);
      expect(textOf(aisle)).toContain('potykają');   // krótkie wyjaśnienie, czemu to źle
      const compact = PalletItem({ s, info, id, game, compact: true }) as Vnode;
      expect(classes(compact)).toContain('risk');
      expect(textOf(compact)).toContain('⚠️');
      expect(textOf(compact)).not.toContain('potykają');   // karta zaznaczenia jest krótka

      s.pallets.find((x) => x.id === id)!.loc = 'sidewalk';
      expect(classes(PalletItem({ s, info, id, game }) as Vnode)).toContain('risk');
      s.pallets.find((x) => x.id === id)!.loc = 'floor';
      const hall = PalletItem({ s, info, id, game }) as Vnode;
      expect(classes(hall)).not.toContain('risk');
      expect(textOf(hall)).not.toContain('⚠️');
    });

    it('sekcja „Palety”: przy wolnych miejscach liczba palet w przejściach (tylko gdy są), a podpowiedź mówi o potykaniu', () => {
      const { s, info } = inAisle();
      const game = fakeGame();
      const spots = (): string => textOf(walk(PalletsPanel({ s, info, game, v: 1 })).find((v) => v.props.label === 'Wolne miejsca')!);
      expect(spots()).toContain('w przejściach 1 paleta');
      for (let i = 1; i <= 4; i++) s.pallets.push({ ...s.pallets[0]!, id: 900 + i, spot: i });
      expect(spots()).toContain('w przejściach 5 palet');
      for (const p of s.pallets) if (p.loc === 'aisle') p.loc = 'floor';
      expect(spots()).not.toContain('przejściach');
      const hint = textOf(sectionTitled(PalletsPanel({ s, info, game, v: 1 }), `Palety (${s.pallets.length})`));
      expect(hint).toContain('Nadmiar staje w przejściach, a klienci się o niego potykają');
      expect(hint).not.toMatch(/odeśl/i);
    });
  });

  it('pasek zakładek ma sześć przycisków, a szósta to Miasto; stuknięcie otwiera ją i zamyka drugim stuknięciem', () => {
    const { s, info } = rich();
    econ.value = { s, info, v: 1 };
    const tabs = walk(TabBar()).filter((v) => v.props.class === 'tt-tab' || String(v.props.class).startsWith('tt-tab '));
    expect(tabs).toHaveLength(6);
    expect(tabs.map((x) => textOf(walk(x).find((v) => v.props.class === 'tt-tab-label')!))).toEqual(['Sklep', 'Palety', 'Ludzie', 'Ulepszenia', 'Cele', 'Miasto']);
    expect(tabs[5]!.props['data-tut']).toBe('tab-miasto');
    click(tabs[5]!);
    expect(tab.value).toBe('miasto');
    click(walk(TabBar()).find((v) => v.props['data-tut'] === 'tab-miasto')!);
    expect(tab.value).toBeNull();
  });

  it('arkusz zakładki Miasto ma tytuł „Miasto”, zamyka się ✕ i składa panel miasta', () => {
    const { s, info } = rich();
    econ.value = { s, info, v: 1 };
    tab.value = 'miasto';
    const sheet = Sheet({ game: fakeGame() }) as Vnode;
    expect(walk(sheet).some((v) => v.type === CityPanel)).toBe(true);
    expect(textOf(walk(sheet).find((v) => v.type === 'h2')!)).toBe('Miasto');
    expect(String(sheet.props.class)).toContain('tt-sheet-city');
    click(buttonAria(sheet, 'Zamknij'));
    expect(tab.value).toBeNull();
    tab.value = 'sklep';
    expect(String((Sheet({ game: fakeGame() }) as Vnode).props.class)).not.toContain('tt-sheet-city');
  });

  describe('zwijanie arkusza (telefon) i przewijanie od góry', () => {
    it('gest na nagłówku: w dół zwija, w górę rozwija, stuknięcie przełącza, ruch pośredni nic nie zmienia', () => {
      expect(foldGesture(FOLD_MIN_PX, false)).toBe(true);
      expect(foldGesture(120, true)).toBe(true);
      expect(foldGesture(-FOLD_MIN_PX, true)).toBe(false);
      expect(foldGesture(-120, false)).toBe(false);
      expect(foldGesture(3, false)).toBe(true);
      expect(foldGesture(-3, true)).toBe(false);
      expect(foldGesture(20, false)).toBeNull();
      expect(foldGesture(-20, true)).toBeNull();
    });

    it('▾ zwija arkusz (klasa folded, aria-expanded), ▴ go rozwija; ciało arkusza ma klucz zakładki', () => {
      const { s, info } = rich();
      econ.value = { s, info, v: 1 };
      tab.value = 'ulepszenia';
      const sheet = (): Vnode => Sheet({ game: fakeGame() }) as Vnode;
      expect(walk(sheet()).find((v) => v.props.class === 'tt-sheet-body')!.key).toBe('ulepszenia');
      expect(String(sheet().props.class)).not.toContain('folded');
      const fold = buttonAria(sheet(), 'Zwiń arkusz');
      expect(fold.props['aria-expanded']).toBe(true);
      click(fold);
      expect(sheetFolded.value).toBe(true);
      expect(String(sheet().props.class)).toContain('folded');
      expect(buttonAria(sheet(), 'Rozwiń arkusz').props['aria-expanded']).toBe(false);
      click(buttonAria(sheet(), 'Rozwiń arkusz'));
      expect(sheetFolded.value).toBe(false);
    });

    it('zmiana zakładki, zamknięcie i wybór lokalu rozwijają arkusz, odznaczenie nie; stuknięcie w zwiniętą zakładkę ją rozwija zamiast zamykać', () => {
      const { s, info } = rich();
      econ.value = { s, info, v: 1 };
      tab.value = 'ludzie';
      sheetFolded.value = true;
      tab.value = 'cele';
      expect(sheetFolded.value).toBe(false);
      sheetFolded.value = true;
      selectedLot.value = 3;
      expect(sheetFolded.value).toBe(false);
      sheetFolded.value = true;
      selectedLot.value = null;   // odznaczenie (stuknięcie w pustą mapę) nie rozwija: gracz zwinął arkusz, żeby widzieć mapę
      expect(sheetFolded.value).toBe(true);
      click(walk(TabBar()).find((v) => v.props['data-tut'] === 'tab-cele')!);
      expect(tab.value).toBe('cele');
      expect(sheetFolded.value).toBe(false);
      click(walk(TabBar()).find((v) => v.props['data-tut'] === 'tab-cele')!);
      expect(tab.value).toBeNull();
    });
  });

  it('znaczniki zakładek: Palety liczą palety pod sklepem i w przejściach, Cele kamienie milowe do odebrania', () => {
    const { s, info } = rich();
    s.pallets.length = 0;
    const pallet = (id: number, loc: PalletLoc): EconomyState['pallets'][number] => ({
      id, loc, spot: 0, items: { ...rich().s.pallets[0]!.items }, total: 10, initial: 10, since: s.minute,
    });
    s.pallets.push(pallet(1, 'sidewalk'), pallet(2, 'aisle'), pallet(3, 'aisle'), pallet(4, 'floor'), pallet(5, 'backroom'));
    s.milestonesReady = ['pallet1', 'cust500'];
    econ.value = { s, info, v: 1 };
    const badges = (): Record<string, string> => Object.fromEntries(
      walk(TabBar()).filter((v) => v.props.class === 'tt-tab').map((tab) => [textOf(walk(tab).find((v) => v.props.class === 'tt-tab-label')!), textOf(walk(tab).find((v) => v.props.class === 'tt-badge') ?? '')]),
    );
    expect(badges()).toMatchObject({ Palety: '3', Cele: '2' });
    s.pallets.length = 0;
    s.milestonesReady = [];
    expect(badges().Palety).toBe('');
    expect(badges().Cele).toBe('');
  });

  it('„Rozładuj” ma tę samą blokadę co przycisk klikera: brak sił, pauza i karta czekająca na odpowiedź', () => {
    const { s, info } = rich();
    const p = s.pallets[0]!;
    const unload = (): Vnode => buttonLabelled(PalletItem({ s, info, id: p.id, game: fakeGame() }), 'Rozładuj');
    expect(unload().props.disabled).toBe(false);   // pełne siły, gra idzie, brak karty
    expect(unload().props.title).toBeUndefined();

    s.tycoon.fatigue.energy = 1;   // paleta kosztuje 2,5
    expect(unload().props.disabled).toBe(true);
    expect(unload().props.title).toBe('Ręce odmawiają, odpocznij do jutra');
    s.tycoon.fatigue.energy = 100;

    speed.value = 0;
    expect(unload().props.disabled).toBe(true);
    expect(unload().props.title).toBe('Gra wstrzymana: wznów czas');
    speed.value = 1;

    s.tycoon.cards.pending.push({ seq: 1, id: 'fefo', day: 0, showAt: s.minute, params: {}, answers: [], defaultAnswer: 0 });
    expect(unload().props.disabled).toBe(true);
    expect(unload().props.title).toBe('Najpierw odpowiedz na kartę decyzji');
  });

  it('blokada „Rozładuj” nie rusza przycisków przenoszenia (to nie są stuknięcia)', () => {
    const { s, info } = rich();
    s.tycoon.fatigue.energy = 0;
    const p = s.pallets[0]!;
    const tree = PalletItem({ s, info, id: p.id, game: fakeGame() });
    expect(buttonLabelled(tree, 'Rozładuj').props.disabled).toBe(true);
    for (const [label, loc] of [['Na zaplecze', 'backroom'], ['Do sali', 'floor'], ['Pod sklep', 'sidewalk']] as const) {
      if (loc !== p.loc) expect(buttonLabelled(tree, label).props.disabled, label).toBe(freeSpots(s, info, loc) === 0);
    }
  });

  it('zamówienie: asystent, ręcznie (z bieżącą liczbą) i krok − / + wysyłają setOrder', () => {
    const { s, info } = rich();
    const game = fakeGame();
    s.order = { auto: true, manual: 3 };
    const auto = PalletsPanel({ s, info, game, v: 1 });
    click(buttonLabelled(auto, 'Asystent Traszki'));
    expect(game.dispatch).toHaveBeenLastCalledWith({ type: 'setOrder', auto: true });
    click(buttonLabelled(auto, 'Ręcznie'));
    expect(game.dispatch).toHaveBeenLastCalledWith({ type: 'setOrder', auto: false, manual: 3 });
    s.order = { auto: false, manual: 3 };
    const manual = PalletsPanel({ s, info, game, v: 1 });
    click(buttonAria(manual, 'Mniej'));
    expect(game.dispatch).toHaveBeenLastCalledWith({ type: 'setOrder', auto: false, manual: 2 });
    click(buttonAria(manual, 'Więcej'));
    expect(game.dispatch).toHaveBeenLastCalledWith({ type: 'setOrder', auto: false, manual: 4 });
    expect(game.dispatch).toHaveBeenCalledTimes(4);
  });

  it('ludzie: zatrudnij, zwolnij i profil pracy', () => {
    const { s, info } = rich();
    const game = fakeGame();
    const tree = PeoplePanel({ s, info, game, v: 1 });
    click(buttonAria(tree, 'Zatrudnij'));
    expect(game.dispatch).toHaveBeenLastCalledWith({ type: 'hire' });
    click(buttonAria(tree, 'Zwolnij'));
    expect(game.dispatch).toHaveBeenLastCalledWith({ type: 'fire' });
    for (const profile of STAFF_PROFILES) {
      click(buttonLabelled(tree, PROFILE_LABEL[profile]));
      expect(game.dispatch).toHaveBeenLastCalledWith({ type: 'setStaffProfile', profile });
    }
    expect(game.dispatch).toHaveBeenCalledTimes(5);
  });

  it('ludzie: aktywny profil ma klasę on i swoją podpowiedź, własna kolejność nie zapala żadnego przycisku', () => {
    const { s, info } = rich();
    const game = fakeGame();
    for (const profile of STAFF_PROFILES) {
      s.tycoon.staff.profile = profile;
      const tree = PeoplePanel({ s, info, game, v: 1 });
      for (const other of STAFF_PROFILES) {
        const on = String(buttonLabelled(tree, PROFILE_LABEL[other]).props.class).split(' ').includes('on');
        expect(on, `${profile} / ${other}`).toBe(other === profile);
      }
      expect(textOf(tree)).toContain(PROFILE_HINT[profile]);
    }
    s.tycoon.staff.profile = 'wlasny';
    const own = PeoplePanel({ s, info, game, v: 1 });
    expect(buttonsOf(own).filter((b) => String(b.props.class).split(' ').includes('on'))).toHaveLength(0);
    expect(textOf(own)).toContain(PROFILE_LABEL.wlasny);
  });

  it('ludzie: automatyka z warsztatu widoczna po zakupie, a bez niej sekcji nie ma', () => {
    const { s, info } = rich();
    const game = fakeGame();
    expect(textOf(PeoplePanel({ s, info, game, v: 1 }))).not.toContain('Automatyka');
    s.upgrades.tasmociag = 2;
    const tree = PeoplePanel({ s, info, game, v: 1 });
    expect(textOf(tree)).toContain('Automatyka');
    expect(walk(tree).some((v) => v.props.label === 'Taśmociąg')).toBe(true);   // etykieta wiersza to prop, nie dziecko
  });

  it('palety: rozładunek teraz pokazuje pracę ludzi z ostatniej minuty i automatykę', () => {
    const { s, info } = rich();
    const game = fakeGame();
    s.shift = { staff: 2, human: { kasa: 0, rozladunek: 1.5, wykladanie: 0, sprzatanie: 0 }, people: ['rozladunek', 'rozladunek'] };
    expect(textOf(PalletsPanel({ s, info, game, v: 1 }))).toContain('~540 szt./h (1,5 os.)');
    s.upgrades.tasmociag = 1;
    expect(textOf(PalletsPanel({ s, info, game, v: 1 }))).toContain('+ automatyka');
  });

  it('ulepszenia: przycisk „Kup” ulepszenia wysyła buyUpgrade z id', () => {
    const { s, info } = rich();
    const u = UPGRADES[0]!;
    expect(upgradeBlocker(s, u)).toBeNull();   // przycisk jest aktywny w tym stanie
    const game = fakeGame();
    const tree = ShopPanel({ s, info, game, v: 1 });
    const row = walk(tree).find((v) => v.key === u.id)!;
    click(buttonsOf(row)[0]!);
    expect(game.dispatch).toHaveBeenCalledTimes(1);
    expect(game.dispatch).toHaveBeenCalledWith({ type: 'buyUpgrade', id: u.id });
  });

  it('ulepszenia: sprzęt bez slotu (buyEquipment), remont (startRemont) i kampania (campaign)', () => {
    const { s, info } = rich();
    const game = fakeGame();
    const tree = ShopPanel({ s, info, game, v: 1 });
    const equipment = EQUIPMENT[0]!;
    click(buttonsOf(sectionTitled(tree, 'Sprzęt do slotów'))[0]!);
    expect(game.dispatch).toHaveBeenLastCalledWith({ type: 'buyEquipment', id: equipment.id });
    expect(Object.hasOwn(game.dispatch.mock.lastCall![0], 'slotId')).toBe(false);   // slot wybiera dopiero karta slotu
    expect(nextRemont(s)).not.toBeNull();
    click(buttonsOf(sectionTitled(tree, 'Remont generalny'))[0]!);
    expect(game.dispatch).toHaveBeenLastCalledWith({ type: 'startRemont' });
    click(buttonLabelled(tree, '30 🦎'));
    expect(game.dispatch).toHaveBeenLastCalledWith({ type: 'campaign' });
    expect(game.dispatch).toHaveBeenCalledTimes(3);
  });

  it('ulepszenia: w trakcie remontu przycisk „Przyspiesz o dzień” wysyła rushRemont', () => {
    const { s, info } = rich();
    s.remontUntil = s.minute + 1000;   // sklep zamknięty na remont
    const game = fakeGame();
    const tree = ShopPanel({ s, info, game, v: 1 });
    expect(textOf(sectionTitled(tree, 'Remont generalny'))).toContain('Remont trwa jeszcze');
    click(buttonLabelled(tree, 'Przyspiesz o dzień (40 🦎)'));
    expect(game.dispatch).toHaveBeenCalledTimes(1);
    expect(game.dispatch).toHaveBeenCalledWith({ type: 'rushRemont' });
  });

  it('cele: KPI tygodnia pokazuje tytuł celu i postęp, a nie ma już zleceń do odbioru', () => {
    const { s, info } = rich();
    Object.assign(s.tycoon.kpi, { kind: 'klienci', target: 400, start: { ...s.tycoon.kpi.start, customers: s.total.customers - 100 } });
    const game = fakeGame();
    const tree = GoalsPanel({ s, info, game, v: 1 });
    const section = sectionTitled(tree, 'KPI tygodnia');
    const plain = (text: string): string => text.replace(/[\s\u00a0\u202f]/g, ' ');
    expect(plain(textOf(section))).toContain(plain(kpiTitle('klienci', 400, (n) => Math.round(n).toLocaleString('pl-PL'))));
    expect(textOf(section)).toContain('25%');                       // 100 z 400 klientów
    expect(labels(tree)).not.toContain('Odbierz!');
    expect(() => sectionTitled(tree, 'Zlecenia Centrali')).toThrow();
    expect(game.dispatch).not.toHaveBeenCalled();
  });

  describe('cele: KPI tygodnia, dni do niedzieli i nagroda', () => {
    const plain = (text: string): string => text.replace(/[\s\u00a0\u202f]/g, ' ');
    const kpiSection = (daysLeft: number): { text: string; s: EconomyState; info: StoreInfo; section: Vnode } => {
      const { s, info } = rich();
      s.minute = 20 * 24 * 60 + 12 * 60;
      Object.assign(s.tycoon.kpi, { kind: 'kawy', target: 150, toDay: dayOfMinute(s.minute) + daysLeft });
      const section = sectionTitled(GoalsPanel({ s, info, game: fakeGame(), v: 1 }), 'KPI tygodnia');
      return { text: plain(textOf(section)), s, info, section };
    };

    it('tytuł celu, tekst Centrali i pasek postępu z kpiProgress', () => {
      const { text, section } = kpiSection(3);
      expect(text).toContain(plain(kpiTitle('kawy', 150, (n) => Math.round(n).toLocaleString('pl-PL'))));
      expect(text).toContain(KPI_FLAVOR.kawy);
      expect(walk(section).some((v) => v.type === Bar)).toBe(true);
    });

    it('„do niedzieli: N dni” liczy dni od dziś do ostatniego dnia tygodnia, z odmianą i dzisiejszą niedzielą', () => {
      expect(kpiSection(3).text).toContain('do niedzieli: 3 dni');
      expect(kpiSection(2).text).toContain('do niedzieli: 2 dni');
      expect(kpiSection(1).text).toContain('do niedzieli: 1 dzień');
      expect(kpiSection(0).text).toContain('do niedzieli: dziś');
      expect(kpiSection(5).text).toContain('do niedzieli: 5 dni');
    });

    it('nagroda: zaufanie +3, premia ok. (część marży dnia) i XP za poziom', () => {
      const { text, s, info } = kpiSection(3);
      const bonus = roundNice(KPI.bonusShare * kpiScaleOf(s, info).dailyMargin);
      expect(bonus).toBeGreaterThan(0);
      expect(text).toContain(`zaufanie +${KPI.trustHit}`);
      expect(text).toContain(`premia ok. ${plain(zl(bonus))}`);
      expect(text).toContain(`+${KPI.xpBase + KPI.xpPerLevel * s.level} XP`);   // poziom 30: 340
    });

    it('XP w nagrodzie idzie za poziom gracza', () => {
      const low = kpiSection(3);
      low.s.level = 2;
      const lowText = plain(textOf(sectionTitled(GoalsPanel({ s: low.s, info: low.info, game: fakeGame(), v: 1 }), 'KPI tygodnia')));
      expect(lowText).toContain(`+${KPI.xpBase + KPI.xpPerLevel * 2} XP`);
      expect(lowText).not.toContain(`+${KPI.xpBase + KPI.xpPerLevel * 30} XP`);
    });

    it('kara za nietrafiony cel jest w podpowiedzi, a rozliczenie w niedzielę', () => {
      const { text } = kpiSection(3);
      expect(text).toContain('niedzielę');
      expect(text).toContain(`zaufanie −${-KPI.trustMiss}`);
    });
  });

  it('cele: kamienie milowe zostają pod KPI i poziomem', () => {
    const { s, info } = rich();
    const titles = walk(GoalsPanel({ s, info, game: fakeGame(), v: 1 })).filter((v) => typeof v.props.title === 'string').map((v) => v.props.title);
    expect(titles.indexOf('KPI tygodnia')).toBe(0);
    expect(titles.indexOf('Kamienie milowe')).toBeGreaterThan(titles.indexOf('KPI tygodnia'));
  });

  describe('cele: kamienie milowe do odebrania (przycisk „Odbierz”)', () => {
    const ids = (list: readonly { id: string }[]): string[] => list.map((m) => m.id);
    const goalRows = (tree: Vnode): Vnode[] => walk(sectionTitled(tree, 'Kamienie milowe')).filter((v) => String(v.props.class).split(' ').includes('tt-goal'));

    it('spełnione cele są na górze z oznaczeniem „Do odebrania” i przyciskiem „Odbierz”, który wysyła claimMilestone z id', () => {
      const { s, info } = rich();
      s.milestonesReady = ['cust500', 'pallet1'];
      const game = fakeGame();
      const tree = GoalsPanel({ s, info, game, v: 1 }) as Vnode;
      const rows = goalRows(tree);
      expect(rows.slice(0, 2).map((r) => String(r.props.class).split(' ').includes('ready'))).toEqual([true, true]);
      expect(rows.slice(2).some((r) => String(r.props.class).split(' ').includes('ready'))).toBe(false);
      // kolejność listy celów (nie kolejność spełnienia), żeby panel nie skakał
      expect(rows.slice(0, 2).map((r) => textOf(r))).toEqual([
        expect.stringContaining(MILESTONES.find((m) => m.id === 'pallet1')!.label), expect.stringContaining(MILESTONES.find((m) => m.id === 'cust500')!.label),
      ]);
      for (const r of rows.slice(0, 2)) expect(textOf(r)).toContain('🎁 Do odebrania');
      expect(rows.slice(2).map((r) => textOf(r)).join('|')).not.toContain('Do odebrania');

      const claims = buttonsOf(tree).filter((b) => textOf(b) === 'Odbierz');
      expect(claims).toHaveLength(2);
      for (const id of ['pallet1', 'cust500']) {
        const label = MILESTONES.find((m) => m.id === id)!.label;
        click(buttonAria(tree, `Odbierz: ${label}`));
        expect(game.dispatch).toHaveBeenLastCalledWith({ type: 'claimMilestone', id });
      }
      expect(game.dispatch).toHaveBeenCalledTimes(2);
    });

    it('lista następnych celów pomija i odebrane, i gotowe, a licznik „Zdobyte” liczy tylko odebrane', () => {
      const { s, info } = rich();
      s.milestones = ['pallet1'];
      s.milestonesReady = ['upgrade1', 'sco1'];
      const tree = GoalsPanel({ s, info, game: fakeGame(), v: 1 }) as Vnode;
      const rows = goalRows(tree);
      const upcoming = rows.filter((r) => !String(r.props.class).split(' ').includes('ready'));
      const expected = ids(MILESTONES).filter((id) => !s.milestones.includes(id) && !s.milestonesReady.includes(id)).slice(0, 3);
      expect(expected).toEqual(['cust500', 'staff3', 'earned10k']);
      expect(upcoming.map((r) => r.key)).toEqual(expected);
      expect(rows).toHaveLength(2 + 3);
      for (const id of ['pallet1', 'upgrade1', 'sco1']) {
        const label = MILESTONES.find((m) => m.id === id)!.label;
        expect(upcoming.map((r) => textOf(r)).join('|'), id).not.toContain(label);
      }
      expect(textOf(sectionTitled(tree, 'Kamienie milowe'))).toContain(`Zdobyte: 1 / ${MILESTONES.length}`);
    });

    it('bez celów do odebrania nie ma przycisku „Odbierz” ani oznaczenia, a trzy najbliższe cele są jak dotąd', () => {
      const { s, info } = rich();
      s.milestones = ['pallet1'];
      const tree = GoalsPanel({ s, info, game: fakeGame(), v: 1 }) as Vnode;
      expect(labels(tree)).not.toContain('Odbierz');
      expect(textOf(tree)).not.toContain('Do odebrania');
      expect(goalRows(tree).map((r) => r.key)).toEqual(['upgrade1', 'cust500', 'sco1']);
    });
  });

  it('cele: w „Dziś” marża i premie to przychód dnia (idą na saldo u Centrali), koszty bez płac nie mają ubytków', () => {
    const { s, info } = rich();
    Object.assign(s.today, { margin: 1000, other: 200, bonus: 300, fines: 40, logistics: 60, wut: 999 });
    const tree = GoalsPanel({ s, info, game: fakeGame(), v: 1 });
    const value = (section: string, label: string): string => {
      const row = walk(sectionTitled(tree, section)).find((v) => v.props.label === label);
      return textOf(row!).replace(/[\s\u00a0\u202f]/g, '');
    };
    expect(value('Dziś', 'Marża i premie (Twój przychód)')).toBe('1500zł');
    expect(value('Dziś', 'Koszty (bez płac)')).toBe('100zł');   // mandaty i palety; liczniki ubytków z dawnych zapisów nie wchodzą
  });

  describe('cele: sekcja „Ten miesiąc” po trzech kieszeniach', () => {
    const plain = (x: string): string => x.replace(/[\s\u00a0\u202f]/g, '');
    const inst = (over: Partial<Installment> = {}): Installment => ({ id: 1, label: 'Szkolenie „Uśmiech to procedura”', price: 1200, fee: 48, total: 1248, monthly: 416, paid: 0, months: 3, ...over });
    /** Panel „Ten miesiąc” dla miesiąca z naliczeniami: saldo 11 200 (marża 10 500 + premie 700), płace 2 000, media 600, palety 150. */
    const month = (setup: (s: EconomyState, info: StoreInfo) => void = () => {}): { s: EconomyState; info: StoreInfo; section: Vnode; value: (label: string) => string; text: string } => {
      const { s, info } = rich();
      Object.assign(s.month, { revenue: 90_000, margin: 10_500, bonus: 700, fines: 100, investments: 3_500 });
      Object.assign(s.franchisee.month, { margin: 10_500, bonus: 700, wages: 2_000, media: 600, pallets: 150 });
      setup(s, info);
      const section = sectionTitled(GoalsPanel({ s, info, game: fakeGame(), v: 1 }), 'Ten miesiąc');
      const value = (label: string): string => plain(textOf(walk(section).find((v) => v.props.label === label)!));
      return { s, info, section, value, text: textOf(section) };
    };

    it('wiersze: saldo u Centrali, naliczone płace i media, palety do potrącenia, raty, mandaty i zakupy za gotówkę', () => {
      const { value, s } = month();
      expect(value('Obrót')).toBe(plain(zl(90_000)));
      expect(value('Saldo u Centrali')).toBe(plain(zl(11_200)));
      expect(value('Płace (naliczone)')).toBe(plain(minusZl(2_000)));
      expect(value('Media (naliczone)')).toBe(plain(minusZl(600)));
      expect(value('Palety do potrącenia')).toBe(plain(minusZl(150)));
      expect(value('Raty w tym miesiącu')).toBe(plain(zl(0)));
      expect(value('Mandaty (z gotówki)')).toBe(plain(minusZl(100)));
      expect(value('Zakupy za gotówkę')).toBe(plain(minusZl(3_500)));
      expect(s.cash).toBe(1e7);
    });

    it('przy dwóch sklepach: „Zostanie Ci” i gotówka po zamknięciu liczą całą sieć, a własna prognoza sklepu ma osobny wiersz', () => {
      const session = partnerSession();
      openSecond(session);
      const f = firmOf(session);
      f.stores[1]!.econ.franchisee.month.pallets += 30_000;   // drugi sklep zjada część plusa pierwszego
      firm.value = { f, v: 1 };
      const s = session.econ;
      const info = session.info;
      const own = forecastMonth(s, info);
      const all = forecastFirm(f);
      expect(all.net).not.toBeCloseTo(own.net, 0);
      const sec = sectionTitled(GoalsPanel({ s, info, game: fakeGame(), v: 1 }), 'Ten miesiąc');
      const value = (label: string): string => plain(textOf(walk(sec).find((v) => v.props.label === label)!));
      expect(value('Zostanie Ci po zamknięciu (ten sklep)')).toBe(plain(signedZl(own.net)));
      expect(value('Zostanie Ci po zamknięciu (sieć)')).toBe(plain(signedZl(all.net)));
      expect(value('Gotówka po zamknięciu')).toBe(plain(money(all.cashAfter)));
      const cash = walk(sec).find((v) => String(v.props.class ?? '').startsWith('tt-free'))!;
      expect(String(cash.props.class)).toBe(`tt-free ${spendCheck(all, 0).level}`);
    });

    it('przy jednym sklepie wiersze zostają jak dotąd (bez dopisków o sieci)', () => {
      const session = partnerSession();
      firm.value = { f: firmOf(session), v: 1 };
      const sec = sectionTitled(GoalsPanel({ s: session.econ, info: session.info, game: fakeGame(), v: 1 }), 'Ten miesiąc');
      const labelsOf = walk(sec).map((v) => v.props.label);
      expect(labelsOf).toContain('Zostanie Ci po zamknięciu');
      expect(labelsOf).not.toContain('Zostanie Ci po zamknięciu (sieć)');
    });

    it('nie ma opłaty franczyzowej, miesięcznych ubytków ani dawnych wierszy „do oddania” i „wolne środki”', () => {
      const { text } = month();
      expect(text).not.toMatch(/Opłata franczyzowa|Ubytki ponad limit|Do oddania|Wolne środki|Wynik po opłacie|Logistyka/);
    });

    it('prognoza: „Zostanie Ci po zamknięciu” i gotówka po zamknięciu są z forecastMonth, kolor gotówki z progów debetu', () => {
      const { s, info, value, section } = month();
      const f = forecastMonth(s, info);
      expect(value('Zostanie Ci po zamknięciu')).toBe(plain(signedZl(f.net)));
      expect(value('Gotówka po zamknięciu')).toBe(plain(money(f.cashAfter)));
      const cash = walk(section).find((v) => String(v.props.class ?? '').startsWith('tt-free'))!;
      expect(String(cash.props.class)).toBe('tt-free ok');
    });

    it('prognoza ujemna: „Zostanie Ci” ze znakiem „−”, a gotówka pod progiem ostrzeżenia ma kolor ostrzeżenia', () => {
      // gotówka 0, a prognoza „Zostaje Ci” tuż pod progiem ostrzeżenia (palety potrącają złotówka w złotówkę)
      const { value, section } = month((s, info) => { s.cash = 0; s.franchisee.month.pallets += forecastMonth(s, info).net - (DEBT_WARN - 5_000); });
      expect(value('Zostanie Ci po zamknięciu').startsWith('−')).toBe(true);
      expect(value('Gotówka po zamknięciu')).toBe(plain(money(DEBT_WARN - 5_000)));
      const cash = walk(section).find((v) => String(v.props.class ?? '').startsWith('tt-free'))!;
      expect(String(cash.props.class)).toBe('tt-free warn');
    });

    it('aktywne raty: nazwa, rata i ile zostało (razem minus spłacone); wiersz „Raty w tym miesiącu” to suma rat', () => {
      const a = inst();
      const b = inst({ id: 2, label: 'Remont: dokupienie lokalu obok', total: 27_000, monthly: 4_500, paid: 9_000, months: 6 });
      const { section, value } = month((s) => { s.franchisee.installments = [a, b]; });
      expect(value('Raty w tym miesiącu')).toBe(plain(minusZl(dueOf(a) + dueOf(b))));
      const rows = walk(section).filter((v) => v.props.class === 'tt-inst').map((v) => plain(textOf(v)));
      expect(rows).toEqual([
        plain(`${a.label}rata ${zl(416)} · zostało ${zl(1_248)}`),
        plain(`${b.label}rata ${zl(4_500)} · zostało ${zl(18_000)}`),
      ]);
    });

    it('ostatnia rata jest mniejsza o zaokrąglenia: pokazuje to, co naprawdę zejdzie', () => {
      const last = inst({ total: 1_000, monthly: 334, paid: 668 });
      const { section, value } = month((s) => { s.franchisee.installments = [last]; });
      expect(dueOf(last)).toBe(332);
      expect(value('Raty w tym miesiącu')).toBe(plain(minusZl(332)));
      expect(plain(textOf(walk(section).find((v) => v.props.class === 'tt-inst')!))).toContain(plain(`rata ${zl(332)} · zostało ${zl(332)}`));
    });

    it('bez rat nie ma listy rat', () => {
      const { section } = month();
      expect(walk(section).filter((v) => v.props.class === 'tt-inst')).toHaveLength(0);
    });

    it('przycisk otwiera okno wyciągu z podglądem, a podpowiedzi mówią o salu, przelewie i szybkim szacunku', () => {
      const { section, text } = month();
      expect(monthPreview.value).toBeNull();
      click(buttonLabelled(section, 'Koniec miesiąca: wyciąg i podgląd'));
      expect(monthPreview.value).toEqual({ phase: 'idle' });
      monthPreview.value = null;
      expect(text).toContain('Marża i premie wpadają na saldo, a gotówka rusza się przy zamknięciu miesiąca');
      expect(text).toContain('pensje, media, ZUS, VAT i księgową');
      expect(text).toContain('To szybki szacunek');
    });

    describe('ostrzeżenie o debecie (gotówka poniżej połowy granicy, za którą gra się kończy)', () => {
      const monthWith = (cash: number): { text: string; warn: Vnode[] } => {
        const { s, section } = month((st) => { st.cash = cash; });
        expect(s.cash).toBe(cash);
        return { text: plain(textOf(section)), warn: walk(section).filter((v) => v.type === 'p' && String(v.props.class).includes('warn')) };
      };

      it('gotówka poniżej DEBT_WARN: wiersz ostrzeżenia z kwotą do granicy, w stylu innych ostrzeżeń (tt-hint warn)', () => {
        const cash = DEBT_WARN - 1200;
        const { text, warn } = monthWith(cash);
        expect(warn).toHaveLength(1);
        expect(plain(textOf(warn[0]))).toBe(plain(debtWarningText(cash)));
        expect(text).toContain(`zostało${plain((cash - DEBT_LIMIT).toLocaleString('pl-PL'))}zł`);
        expect(warn[0].props.class).toBe('tt-hint warn');
      });

      it('gotówka równa progowi, powyżej niego albo dodatnia: bez ostrzeżenia', () => {
        for (const cash of [DEBT_WARN, DEBT_WARN + 1, 0, 250_000]) {
          const { text, warn } = monthWith(cash);
          expect(text, `gotówka ${cash}`).not.toContain('granicydebetu');
          expect(warn, `gotówka ${cash}`).toHaveLength(0);
        }
      });
    });
  });
});

describe('panel Cele: sieć Traszek (spec §15: lista sklepów w mieście zamiast prestiżu)', () => {
  const section = (s: EconomyState, info: StoreInfo): Vnode => sectionTitled(GoalsPanel({ s, info, game: fakeGame(), v: 1 }), 'Twoja sieć Traszek');
  const plain = (x: string): string => x.replace(/[\s\u00a0\u202f]/g, ' ');

  it('nie ma przycisku „Otwórz kolejną Traszkę”: ani w sekcji sieci, ani w całym panelu Cele', () => {
    const { s, info } = rich();
    expect(labels(section(s, info))).toEqual([]);
    expect(textOf(GoalsPanel({ s, info, game: fakeGame(), v: 1 }))).not.toContain('Otwórz kolejną Traszkę');
  });

  it('w biegu rankingowym podpowiedź mówi, że sieci w tym biegu nie ma, i nie ma w nim żadnego przycisku', () => {
    const { s, info } = rich();
    ranked.value = { seed: s.seed, day: 12, days: 91, phase: 'playing' };
    expect(labels(section(s, info))).toEqual([]);
    expect(textOf(section(s, info))).toContain('W biegu rankingowym nie ma sieci sklepów');
  });

  it('listuje sklepy tego miasta: nazwa, adres i stan (aktywny, w tle, wypowiedziany, zamknięty)', () => {
    const session = partnerSession();
    openSecond(session);
    const f = firmOf(session);
    firm.value = { f, v: 1 };
    const rows = (): [string, string][] => walk(section(session.econ, session.info)).filter((v) => typeof v.props.label === 'string' && String(v.props.label).startsWith('Traszka #'))
      .map((v) => [String(v.props.label), plain(textOf(v))]);
    const [one, two] = f.stores;
    expect(rows()).toEqual([
      [storeName(f, 1), plain(`${lotAddress(f, one!.lotId)} · aktywna`)],
      [storeName(f, 2), plain(`${lotAddress(f, two!.lotId)} · w tle`)],
    ]);
    two!.notice = { endDay: 120 };
    expect(rows()[1]![1]).toContain(plain(`umowa wygasa ${formatDate(120)}`));
    two!.closed = true;
    expect(rows()[1]![1]).toContain('zamknięta');
  });

  it('sklep w budowie też jest na liście, z dniem otwarcia', () => {
    const session = partnerSession();
    const f = firmOf(session);
    firm.value = { f, v: 1 };
    const lotId = f.city.lots.find((l) => l.state === 'wolny')!.id;
    applyFirmCommand(f, { type: 'rentLot', lotId, pay: 'raty' }, emptyStepOut());
    const row = walk(section(session.econ, session.info)).find((v) => String(v.props.label ?? '').startsWith('W budowie'))!;
    expect(row.props.label).toBe(`W budowie: ${lotAddress(f, lotId)}`);
    expect(plain(textOf(row))).toContain(`otwarcie ${formatDate(f.builds[0]!.readyDay)}`);
  });

  it('pod listą wiersz „Z poprzednich gier”, tylko gdy gracz ma sklepy z sieci', () => {
    const { s, info } = rich();
    expect(textOf(section(s, info))).not.toContain('Z poprzednich gier');
    metaView.value = { ...metaView.value, stores: 2, networkIncome: 12_000, points: 3 };
    const text = plain(textOf(section(s, info)));
    expect(text).toContain(plain(networkRow(metaView.value)!));
    expect(text).toContain('Z poprzednich gier: 2 sklepy');
    expect(text).toContain('3 Punkty Partnera');
    // starych wierszy z liczbami sieci osobno już nie ma
    const labelsOf = walk(section(s, info)).map((v) => v.props.label);
    expect(labelsOf).not.toContain('Sklepy w sieci');
    expect(labelsOf).not.toContain('Dochód z sieci');
    expect(labelsOf).not.toContain('Punkty Partnera');
  });

  it('bez statusu Partnera podpowiada, gdzie wziąć kolejną placówkę (zakładka Miasto)', () => {
    const session = partnerSession();
    const f = firmOf(session);
    firm.value = { f, v: 1 };
    f.person.partner = false;
    expect(textOf(section(session.econ, session.info))).toContain('zakładce Miasto');
  });
});

describe('panel Sklep: wypowiedzenie umowy (spec §13.2)', () => {
  const plain = (x: string): string => x.replace(/[\s\u00a0\u202f]/g, ' ');
  const BUTTON = 'Wypowiedz umowę';
  function twoStores() {
    const session = partnerSession();
    openSecond(session);
    const f = firmOf(session);
    firm.value = { f, v: 1 };
    return { session, f };
  }
  const panel = (session: { econ: EconomyState; info: StoreInfo }, game: GameActions = fakeGame()): Vnode =>
    StorePanel({ s: session.econ, info: session.info, game, v: 1 }) as Vnode;
  afterEach(() => { vi.unstubAllGlobals(); lang.value = 'pl'; });

  it('jeden sklep: ani przycisku, ani sekcji o umowie', () => {
    const session = partnerSession();
    firm.value = { f: firmOf(session), v: 1 };
    expect(labels(panel(session))).not.toContain(BUTTON);
    expect(walk(panel(session)).filter((v) => v.props.title === 'Umowa')).toHaveLength(0);
    firm.value = null;
    expect(labels(panel(session))).not.toContain(BUTTON);
  });

  it('dwa sklepy: w sekcji „Umowa” jest przycisk „Wypowiedz umowę”, a potwierdzenie wysyła terminateStore z id tego sklepu', () => {
    const { session, f } = twoStores();
    const confirmSpy = vi.fn(() => true);
    vi.stubGlobal('confirm', confirmSpy);
    const game = fakeGame();
    const tree = panel(session, game);
    expect(labels(sectionTitled(tree, 'Umowa'))).toEqual([BUTTON]);
    click(buttonLabelled(tree, BUTTON));
    expect(confirmSpy).toHaveBeenCalledTimes(1);
    const question = String((confirmSpy.mock.calls[0] as unknown[])[0]);
    expect(question).toContain(storeName(f, 1));
    expect(question).toContain(formatDate(noticeEndDay(dayOf(session.econ.minute))));   // pytanie mówi, do kiedy sklep działa
    expect(game.firm).toHaveBeenCalledTimes(1);
    expect(game.firm).toHaveBeenCalledWith({ type: 'terminateStore', storeId: 1 });
  });

  it('odmowa w potwierdzeniu: nic nie jest wysyłane', () => {
    const { session } = twoStores();
    vi.stubGlobal('confirm', vi.fn(() => false));
    const game = fakeGame();
    click(buttonLabelled(panel(session, game), BUTTON));
    expect(game.firm).not.toHaveBeenCalled();
  });

  it('po wypowiedzeniu jest wiersz „Umowa wygasa {data}” zamiast przycisku', () => {
    const { session, f } = twoStores();
    f.stores[0]!.notice = { endDay: 120 };
    const tree = panel(session);
    expect(labels(tree)).not.toContain(BUTTON);
    const section = sectionTitled(tree, 'Umowa');
    const row = walk(section).find((v) => v.props.label === 'Umowa wygasa');
    expect(plain(textOf(row!))).toBe(plain(formatDate(120)));
    expect(plain(textOf(section))).toContain('Centrala nie finansuje w nim nowych rat');
  });

  it('wypowiedzenie przechodzi na stronie sklepu, który jest aktywny; drugi sklep z wypowiedzeniem blokuje przycisk (sim odmówiłby: single)', () => {
    const { session, f } = twoStores();
    f.stores[1]!.notice = { endDay: 120 };
    expect(labels(panel(session))).not.toContain(BUTTON);   // jedyny inny otwarty sklep już jest wypowiedziany
    f.stores[1]!.notice = null;
    expect(labels(panel(session))).toContain(BUTTON);
    f.stores[1]!.closed = true;   // drugi zamknięty: zostaje jeden otwarty sklep
    expect(labels(panel(session))).not.toContain(BUTTON);
  });

  it('po końcu gry przycisku nie ma', () => {
    const { session, f } = twoStores();
    f.over = 'debt';
    expect(labels(panel(session))).not.toContain(BUTTON);
  });

  it('po angielsku: „Terminate agreement” i pytanie z nazwą sklepu', () => {
    const { session, f } = twoStores();
    lang.value = 'en';
    const confirmSpy = vi.fn(() => false);
    vi.stubGlobal('confirm', confirmSpy);
    click(buttonLabelled(panel(session), 'Terminate agreement'));
    expect(String((confirmSpy.mock.calls[0] as unknown[])[0])).toContain(storeName(f, 1));
    expect(String((confirmSpy.mock.calls[0] as unknown[])[0])).toMatch(/Terminate the agreement for/);
  });
});

describe('panel Sklep: ruch teraz i w szczycie z profilu dnia dzielnicy', () => {
  const plain = (x: string): string => x.replace(/[\s\u00a0\u202f]/g, ' ');
  const WARNING = 'W szczycie przyjdzie więcej ludzi, niż obsłużysz';
  const WARM = 80;   // reputacja, przy której ruch ledwo przekracza przepustowość: szczyt 1,3 jeszcze nie, szczyt Biurowców już tak

  /** Sklep w dzielnicy `id` o godzinie `hour`, z profilem dnia albo (ten sam sklep) bez niego. */
  function inDistrict(id: 'biurowce' | 'dworzec', hour: number, profile: boolean): { s: EconomyState; info: StoreInfo } {
    const site = districtSite(id);
    const withSite = { ...site, hours: profile ? site.hours : null };
    const info = { ...computeStoreInfo(layoutFor('panele', 0, site.lot!)), site: withSite };
    const s = createEconomy('panele', info);
    s.reputation = WARM;
    s.minute = hour * 60;
    return { s, info };
  }
  const queueSection = (s: EconomyState, info: StoreInfo): Vnode => sectionTitled(StorePanel({ s, info, game: fakeGame(), v: 1 }), 'Kasa i kolejka');
  const flowRow = (section: Vnode): string => plain(textOf(walk(section).find((v) => v.props.label === 'Ruch teraz / w szczycie')!));

  it('sklep bez dzielnicy pokazuje jak dotąd: krzywa HOUR_CURVE i szczyt 1,3 (o 8:00 teraz = szczyt)', () => {
    const { s, info } = rich();
    s.minute = 8 * 60;
    const perUnit = expectedDailyCustomers(s, info) / 15.6;
    expect(flowRow(queueSection(s, info))).toBe(plain(`${int(perUnit * 1.3)} / ${int(perUnit * 1.3)} klientów/h`));
    s.minute = 20 * 60;
    expect(flowRow(queueSection(s, info))).toBe(plain(`${int(perUnit * HOUR_CURVE[20]!)} / ${int(perUnit * 1.3)} klientów/h`));
  });

  it('Biurowce: szczyt z profilu (ok. 1,86 średniej godziny), o 20:00 pusto, a ostrzeżenie o szczycie pojawia się tam, gdzie ruch ponad kasy jest naprawdę', () => {
    const { s, info } = inDistrict('biurowce', 20, true);
    const perUnit = expectedDailyCustomers(s, info) / 15.6;
    const h = info.site!.hours!;
    expect(flowRow(queueSection(s, info))).toBe(plain(`${int(perUnit * h[20]!)} / ${int(perUnit * Math.max(...h))} klientów/h`));
    expect(perUnit * Math.max(...h)).toBeGreaterThan(perUnit * 1.7);
    expect(textOf(queueSection(s, info))).toContain(WARNING);
    // ten sam sklep bez profilu pokazuje stary szczyt 1,3 i przy tym ruchu jeszcze nie ostrzega
    const old = inDistrict('biurowce', 20, false);
    expect(flowRow(queueSection(old.s, old.info))).toBe(plain(`${int(perUnit * HOUR_CURVE[20]!)} / ${int(perUnit * 1.3)} klientów/h`));
    expect(textOf(queueSection(old.s, old.info))).not.toContain(WARNING);
  });

  it('Dworzec (płaski): szczyt poniżej 1,3 średniej godziny i bez ostrzeżenia, które stary szczyt 1,3 wywoływał', () => {
    const { s, info } = inDistrict('dworzec', 17, true);
    const perUnit = expectedDailyCustomers(s, info) / 15.6;
    const h = info.site!.hours!;
    expect(flowRow(queueSection(s, info))).toBe(plain(`${int(perUnit * h[17]!)} / ${int(perUnit * Math.max(...h))} klientów/h`));
    expect(perUnit * Math.max(...h)).toBeLessThan(perUnit * 1.3);
    expect(textOf(queueSection(s, info))).not.toContain(WARNING);
    const old = inDistrict('dworzec', 17, false);
    expect(flowRow(queueSection(old.s, old.info))).toBe(plain(`${int(perUnit * 1.3)} / ${int(perUnit * 1.3)} klientów/h`));
    expect(textOf(queueSection(old.s, old.info))).toContain(WARNING);
  });
});

describe('panel Ludzie: kto co robi, przypięcia i podsumowanie dnia', () => {
  /** Zmiana czworga ludzi w środku dnia z przydziałem z ostatniej minuty: 2 na kasie, 1 przy paletach, 1 wolny. */
  function crew(): { s: EconomyState; info: StoreInfo } {
    const { s, info } = rich();
    s.staff = 4;
    s.minute = 12 * 60;
    s.shift = { staff: 4, human: { kasa: 2, rozladunek: 1, wykladanie: 0, sprzatanie: 0 }, people: ['kasa', 'kasa', 'rozladunek', 'wolny'] };
    return { s, info };
  }
  /** Wiersz zadania w sekcji „Kto co robi teraz” (etykieta wiersza to prop, nie dziecko). */
  const rowOf = (tree: ReturnType<typeof PeoplePanel>, section: string, label: string): Vnode => {
    const found = walk(sectionTitled(tree, section)).filter((v) => v.props.label === label);
    if (found.length !== 1) throw new Error(`Wierszy „${label}” w „${section}”: ${found.length}`);
    return found[0]!;
  };
  const NOW = 'Kto co robi teraz';

  it('sekcje w kolejności: Zmiana, Profil pracy, Kto co robi teraz, Dziś', () => {
    const { s, info } = crew();
    const titles = walk(PeoplePanel({ s, info, game: fakeGame(), v: 1 })).filter((v) => typeof v.props.title === 'string').map((v) => v.props.title);
    expect(titles).toEqual(['Zmiana', 'Profil pracy', NOW, 'Dziś']);
  });

  it('Zmiana: liczba osób, zatrudnij i zwolnij, płaca dzienna', () => {
    const { s, info } = crew();
    const game = fakeGame();
    const section = sectionTitled(PeoplePanel({ s, info, game, v: 1 }), 'Zmiana');
    expect(textOf(section)).toContain('4 osoby');
    expect(textOf(section).replace(/[\s\u00a0\u202f]/g, '')).toContain(zl(s.staff * WAGE_PER_DAY).replace(/[\s\u00a0\u202f]/g, ''));
    click(buttonAria(section, 'Zatrudnij'));
    expect(game.dispatch).toHaveBeenLastCalledWith({ type: 'hire' });
    click(buttonAria(section, 'Zwolnij'));
    expect(game.dispatch).toHaveBeenLastCalledWith({ type: 'fire' });
  });

  it('liczby osób przy zadaniach i wolnych zgadzają się ze staffOnShift', () => {
    const { s, info } = crew();
    const tree = PeoplePanel({ s, info, game: fakeGame(), v: 1 });
    const on = staffOnShift(s);
    expect(on).toHaveLength(4);
    for (const t of STAFF_TASKS) {
      const expected = on.filter((x) => x.task === t).length;
      expect(textOf(rowOf(tree, NOW, TASK_LABEL[t])), t).toContain(`${expected} ${plural(expected, 'osoba', 'osoby', 'osób')}`);
    }
    const free = on.filter((x) => x.task === 'wolny').length;
    expect(textOf(rowOf(tree, NOW, 'Wolni'))).toContain(`${free} ${plural(free, 'osoba', 'osoby', 'osób')}`);
    // suma osób w wierszach to dokładnie zmiana
    const total = [...STAFF_TASKS.map((t) => TASK_LABEL[t]), 'Wolni']
      .reduce((n, label) => n + Number(/^(\d+)/.exec(textOf(rowOf(tree, NOW, label)))![1]), 0);
    expect(total).toBe(s.staff);
  });

  it('w nocy (nikogo na zmianie) wszystkie wiersze pokazują 0, a wolnych też nie ma', () => {
    const { s, info } = crew();
    s.minute = 3 * 60;
    expect(staffOnShift(s)).toHaveLength(0);
    const tree = PeoplePanel({ s, info, game: fakeGame(), v: 1 });
    for (const label of [...STAFF_TASKS.map((t) => TASK_LABEL[t]), 'Wolni']) expect(textOf(rowOf(tree, NOW, label)), label).toMatch(/^0 osób/);
  });

  it('przycisk + przy kasie wysyła pinStaff z liczbą przypiętych + 1, a − z liczbą − 1', () => {
    const { s, info } = crew();
    s.tycoon.staff.pinned.kasa = 1;
    const game = fakeGame();
    const kasa = rowOf(PeoplePanel({ s, info, game, v: 1 }), NOW, TASK_LABEL.kasa);
    const [minus, plus] = buttonsOf(kasa);
    expect(textOf(minus!)).toBe('−');
    expect(textOf(plus!)).toBe('+');
    click(plus!);
    expect(game.dispatch).toHaveBeenLastCalledWith({ type: 'pinStaff', task: 'kasa', count: 2 });
    click(minus!);
    expect(game.dispatch).toHaveBeenLastCalledWith({ type: 'pinStaff', task: 'kasa', count: 0 });
    expect(game.dispatch).toHaveBeenCalledTimes(2);
  });

  it('każde zadanie przypina się samo: + przy sprzątaniu wysyła pinStaff dla sprzątania', () => {
    const { s, info } = crew();
    s.tycoon.staff.pinned.sprzatanie = 2;
    const game = fakeGame();
    const tree = PeoplePanel({ s, info, game, v: 1 });
    for (const t of STAFF_TASKS as readonly StaffTask[]) {
      const [, plus] = buttonsOf(rowOf(tree, NOW, TASK_LABEL[t]));
      click(plus!);
      expect(game.dispatch).toHaveBeenLastCalledWith({ type: 'pinStaff', task: t, count: s.tycoon.staff.pinned[t] + 1 });
    }
  });

  it('− przy zerze przypiętych jest disabled, a przy dodatniej liczbie nie', () => {
    const { s, info } = crew();
    s.tycoon.staff.pinned.rozladunek = 1;
    const tree = PeoplePanel({ s, info, game: fakeGame(), v: 1 });
    expect(buttonsOf(rowOf(tree, NOW, TASK_LABEL.kasa))[0]!.props.disabled).toBe(true);
    expect(buttonsOf(rowOf(tree, NOW, TASK_LABEL.rozladunek))[0]!.props.disabled).toBe(false);
  });

  it('+ jest disabled, gdy suma przypiętych równa się personelowi (we wszystkich wierszach), a przed tym aktywny', () => {
    const { s, info } = crew();
    s.tycoon.staff.pinned.kasa = 2;
    s.tycoon.staff.pinned.rozladunek = 1;
    let tree = PeoplePanel({ s, info, game: fakeGame(), v: 1 });
    for (const t of STAFF_TASKS) expect(buttonsOf(rowOf(tree, NOW, TASK_LABEL[t]))[1]!.props.disabled, `przed: ${t}`).toBe(false);
    s.tycoon.staff.pinned.wykladanie = 1;   // 2 + 1 + 1 = 4 = s.staff
    tree = PeoplePanel({ s, info, game: fakeGame(), v: 1 });
    for (const t of STAFF_TASKS) expect(buttonsOf(rowOf(tree, NOW, TASK_LABEL[t]))[1]!.props.disabled, `po: ${t}`).toBe(true);
    expect(buttonsOf(rowOf(tree, NOW, TASK_LABEL.kasa))[0]!.props.disabled).toBe(false);   // odpinać wolno zawsze
  });

  it('wiersz pokazuje, ile osób jest przypiętych do zadania', () => {
    const { s, info } = crew();
    s.tycoon.staff.pinned.kasa = 2;
    const tree = PeoplePanel({ s, info, game: fakeGame(), v: 1 });
    expect(textOf(rowOf(tree, NOW, TASK_LABEL.kasa))).toContain('2');
    expect(textOf(rowOf(tree, NOW, TASK_LABEL.kasa))).toContain('📌');
  });

  it('Dziś: osobominuty wg zadania z day.worked, zaokrąglone', () => {
    const { s, info } = crew();
    Object.assign(s.tycoon.staff.day.worked, { kasa: 480.4, rozladunek: 95.6, wykladanie: 0, sprzatanie: 61 });
    const tree = PeoplePanel({ s, info, game: fakeGame(), v: 1 });
    const text = (t: StaffTask): string => textOf(rowOf(tree, 'Dziś', TASK_LABEL[t])).replace(/[\s\u00a0\u202f]/g, ' ');
    expect(text('kasa')).toContain('480 osobomin');
    expect(text('rozladunek')).toContain('96 osobomin');
    expect(text('wykladanie')).toContain('0 osobomin');
    expect(text('sprzatanie')).toContain('61 osobomin');
  });

  it('Dziś: ostrzeżenie „czekało N min” dopiero powyżej 30 minut czekania i tylko przy tym zadaniu', () => {
    const { s, info } = crew();
    Object.assign(s.tycoon.staff.day.starved, { kasa: 30, rozladunek: 31, wykladanie: 95, sprzatanie: 0 });
    const section = sectionTitled(PeoplePanel({ s, info, game: fakeGame(), v: 1 }), 'Dziś');
    const warnings = walk(section).filter((v) => String(v.props.class).includes('warn')).map((v) => textOf(v));
    expect(warnings).toEqual(['czekało 31 min', 'czekało 95 min']);   // kasa na granicy 30 jeszcze nie ostrzega
    expect(textOf(section)).not.toContain('czekało 30');
  });

  it('Dziś: automatyka jest wymieniona osobno, gdy zadanie robiły też roboty', () => {
    const { s, info } = crew();
    Object.assign(s.tycoon.staff.day.worked, { rozladunek: 200 });
    Object.assign(s.tycoon.staff.day.robot, { rozladunek: 80 });
    const tree = PeoplePanel({ s, info, game: fakeGame(), v: 1 });
    expect(textOf(rowOf(tree, 'Dziś', TASK_LABEL.rozladunek))).toContain('w tym automatyka 80');
    expect(textOf(rowOf(tree, 'Dziś', TASK_LABEL.kasa))).not.toContain('automatyka');
  });
});

describe('panel Sklep: zaufanie Centrali, remanent i czystość sali', () => {
  const plain = (x: string): string => x.replace(/[\s\u00a0\u202f]/g, ' ');
  const row = (section: Vnode, label: string): string | undefined => {
    const r = walk(section).find((v) => v.props.label === label);
    return r ? plain(textOf(r)) : undefined;
  };

  it('zaufanie pokazuje próg (nazwę) i jego opis', () => {
    const { s, info } = rich();
    s.tycoon.trust.value = 45;
    const tree = StorePanel({ s, info, game: fakeGame(), v: 1 });
    const tier = trustTier(45);
    const section = sectionTitled(tree, 'Opinia');
    expect(textOf(section)).toContain('45');
    expect(textOf(section)).toContain(tier.label);
    expect(textOf(section)).toContain(tier.flavor);
    s.tycoon.trust.value = 92;
    expect(textOf(sectionTitled(StorePanel({ s, info, game: fakeGame(), v: 1 }), 'Opinia'))).toContain(trustTier(92).flavor);
  });

  it('Remanent przed pierwszym: limit ubytków pozostaje tajemnicą Centrali, a data następnego remanentu jest podana', () => {
    const { s, info } = rich();
    expect(s.franchisee.remanent.known).toBe(false);
    const section = sectionTitled(StorePanel({ s, info, game: fakeGame(), v: 1 }), 'Remanent');
    expect(row(section, 'Limit ubytków')).toBe('Centrala poda przy remanencie');
    expect(row(section, 'Ostatni remanent')).toBeUndefined();
    expect(row(section, 'Następny remanent')).toBe(formatDate(s.franchisee.remanent.nextDay));
    expect(textOf(section)).not.toContain('%');   // ani limit, ani nic o procentach przed pierwszym protokołem
  });

  it('licznik ubytków jest ukryty: nawet duże ubytki w stanie nie pokazują się w panelu (ani kwota, ani pasek, ani sekcja z dawnym tytułem)', () => {
    const { s, info } = rich();
    s.month.revenue = 50_000;
    Object.assign(s.tycoon.wut.month, { kradziez: 7_321, termin: 4_567, pomylki: 2_345, karty: 1_111 });
    const tree = StorePanel({ s, info, game: fakeGame(), v: 1 });
    expect(walk(tree).filter((v) => v.props?.title === 'Ubytki w tym miesiącu')).toHaveLength(0);
    const text = plain(textOf(tree));
    for (const n of [7_321, 4_567, 2_345, 1_111, 15_344]) expect(text, `${n}`).not.toContain(plain(zl(n)));
    expect(textOf(tree)).not.toMatch(/ponad limit Centrali na dziś|obrót jeszcze rośnie/);
    // jedyny pasek w sekcji Remanent: brak (paski mają półki, zaplecze, opinia, czystość, kolejka)
    expect(walk(sectionTitled(tree, 'Remanent')).filter((v) => v.type === Bar)).toHaveLength(0);
  });

  it('Remanent po pierwszym: limit jako procent obrotu (WUT.threshold) i ostatni remanent z datą i nadwyżką', () => {
    const { s, info } = rich();
    const r = s.franchisee.remanent;
    r.known = true;
    r.nextDay = 180;
    r.last = { day: 89, fromDay: 0, revenue: 1_200_000, byReason: { termin: 6_000, kradziez: 4_000, pomylki: 2_500, karty: 0 }, total: 12_500, limit: 14_400, charge: 2_300, first: true };
    const section = sectionTitled(StorePanel({ s, info, game: fakeGame(), v: 1 }), 'Remanent');
    expect(row(section, 'Limit ubytków')).toBe(`${percentOf(WUT.threshold)} obrotu od ostatniego remanentu`);
    expect(row(section, 'Limit ubytków')).toContain('1,2%');
    expect(row(section, 'Ostatni remanent')).toBe(plain(`${formatDate(89)}, nadwyżka ${zl(2_300)}`));
    expect(row(section, 'Następny remanent')).toBe(formatDate(180));
  });

  it('ostatni remanent bez nadwyżki mówi, że ubytki mieściły się w limicie', () => {
    const { s, info } = rich();
    const r = s.franchisee.remanent;
    r.known = true;
    r.last = { day: 89, fromDay: 0, revenue: 1_200_000, byReason: { termin: 1, kradziez: 1, pomylki: 1, karty: 0 }, total: 3, limit: 14_400, charge: 0, first: true };
    expect(row(sectionTitled(StorePanel({ s, info, game: fakeGame(), v: 1 }), 'Remanent'), 'Ostatni remanent')).toBe(plain(`${formatDate(89)}, w limicie`));
  });

  it('podpowiedź podaje porę i częstość remanentu ze stałych', () => {
    const { s, info } = rich();
    const hint = textOf(sectionTitled(StorePanel({ s, info, game: fakeGame(), v: 1 }), 'Remanent'));
    expect(hint).toContain(`o ${formatClock(REMANENT.at)} ostatniego dnia co ${REMANENT.everyMonths} miesiące`);
    expect(hint).toContain('Nadwyżkę ponad limit Centrali potrąca z przelewu tego samego dnia');
  });

  it('Czystość sali: zaokrąglony procent i pogoda', () => {
    const { s, info } = rich();
    s.tycoon.hall.cleanliness = 63.6;
    s.tycoon.hall.weather = 'deszcz';
    const section = sectionTitled(StorePanel({ s, info, game: fakeGame(), v: 1 }), 'Czystość sali');
    expect(textOf(section)).toContain('64%');
    expect(textOf(section)).toContain(WEATHER_LABEL.deszcz);
    expect(walk(section).find((v) => v.type === Bar)!.props.warn).toBe(false);
    s.tycoon.hall.cleanliness = 22;
    s.tycoon.hall.weather = 'snieg';
    const dirty = sectionTitled(StorePanel({ s, info, game: fakeGame(), v: 1 }), 'Czystość sali');
    expect(textOf(dirty)).toContain('22%');
    expect(textOf(dirty)).toContain(WEATHER_LABEL.snieg);
    expect(walk(dirty).find((v) => v.type === Bar)!.props.warn).toBe(true);
  });
});

describe('etap 4b: ulepszenia późnej gry pokazują się, gdy brakuje jednego remontu', () => {
  const ids = (s: EconomyState, info: StoreInfo): string[] => walk(ShopPanel({ s, info, game: fakeGame(), v: 1 }))
    .flatMap((v) => (UPGRADES.some((u) => u.id === v.key) ? [String(v.key)] : []));

  it('remontsAway: ile poziomów remontu brakuje do wymagania (0 bez wymagania i po jego spełnieniu)', () => {
    const { s } = rich();
    const by = (id: string) => UPGRADES.find((u) => u.id === id)!;
    expect(remontsAway(s, by('szkolenie'))).toBe(0);
    expect(remontsAway(s, by('ekrany'))).toBe(3);
    expect(remontsAway(s, by('magazynWys'))).toBe(4);
    s.remontLevel = 2;
    expect(remontsAway(s, by('ekrany'))).toBe(1);
    expect(remontsAway(s, by('magazynWys'))).toBe(2);
    s.remontLevel = 5;
    expect(remontsAway(s, by('magazynWys'))).toBe(0);
  });

  it('od pierwszego dnia (remont 0) w panelu nie ma ulepszeń późnej gry, a humanoid zostaje jako cel warsztatu', () => {
    const { s, info } = rich();
    const shown = ids(s, info);
    for (const hidden of ['kasaEkspres', 'ekrany', 'barHot', 'magazynWys', 'dron']) expect(shown, hidden).not.toContain(hidden);
    expect(shown).toContain('humanoid');
    expect(shown).toContain('szkolenie');
    expect(textOf(ShopPanel({ s, info, game: fakeGame(), v: 1 }))).not.toContain('Wymaga remontu (poziom 3)');
  });

  it('po remoncie 2 pojawiają się te z wymaganiem remontu 3 (z podpisem „Wymaga remontu”), ale nie remont 4', () => {
    const { s, info } = rich();
    s.remontLevel = 2;
    const shown = ids(s, info);
    for (const id of ['kasaEkspres', 'ekrany', 'barHot', 'dron']) expect(shown, id).toContain(id);
    expect(shown).not.toContain('magazynWys');
    expect(textOf(ShopPanel({ s, info, game: fakeGame(), v: 1 }))).toContain('Wymaga remontu (poziom 3)');
    s.remontLevel = 3;
    expect(ids(s, info)).toContain('magazynWys');
  });
});

describe('etap 4b: Ulepszenia i Ludzie w sieci', () => {
  const HINT = 'Badania Sieci znajdziesz w panelu Miasto';

  it('przy dwóch otwartych sklepach panel Ulepszeń podpowiada badania Sieci i prowadzi do Miasta; przy jednym sklepie i w rankingu nic', () => {
    const session = partnerSession();
    const f = firmOf(session);
    firm.value = { f, v: 1 };
    const tree = (): Vnode => ShopPanel({ s: session.econ, info: session.info, game: fakeGame(), v: 1 }) as Vnode;
    expect(textOf(tree())).not.toContain(HINT);   // jeden sklep: badania nie działają
    openSecond(session);
    const section = sectionTitled(tree(), 'Sieć');
    expect(textOf(section)).toContain(HINT);
    click(buttonLabelled(section, 'Do Miasta'));
    expect(tab.value).toBe('miasto');
    f.ranked = true;
    expect(textOf(tree())).not.toContain(HINT);
    lang.value = 'en';
    f.ranked = false;
    expect(textOf(tree())).toContain('You’ll find Network research in the City panel');
    lang.value = 'pl';
  });

  it('Płace w panelu Ludzie liczą się ze zniżką Wspólnej obsady (wagesPerDay), a podpowiedź mówi, ile to procent', () => {
    const session = partnerSession();
    openSecond(session);
    const f = firmOf(session);
    firm.value = { f, v: 1 };
    const st = f.stores[0]!;
    const view = (): ReturnType<typeof PeoplePanel> => PeoplePanel({ s: st.econ, info: st.info, game: fakeGame(), v: 1 });
    const plain = (x: string): string => x.replace(/[\s  ]/g, '');
    expect(plain(textOf(sectionTitled(view(), 'Zmiana')))).toContain(plain(`${int(st.econ.staff * WAGE_PER_DAY)} zł / dzień`));
    expect(textOf(sectionTitled(view(), 'Zmiana'))).not.toContain('Wspólna obsada');
    expect(applyFirmCommand(f, { type: 'research', id: 'obsada' }, emptyStepOut())).toEqual({ ok: true });
    expect(applyFirmCommand(f, { type: 'research', id: 'obsada' }, emptyStepOut())).toEqual({ ok: true });
    const wages = wagesPerDay(st.econ, f.stores[0]!.info);
    expect(wages).toBeLessThan(st.econ.staff * WAGE_PER_DAY);
    const text = textOf(sectionTitled(PeoplePanel({ s: st.econ, info: f.stores[0]!.info, game: fakeGame(), v: 1 }), 'Zmiana'));
    expect(plain(text)).toContain(plain(`${int(wages)} zł / dzień`));
    expect(text).toContain('Wspólna obsada (badania Sieci) obniża płace w tym sklepie o 6%');   // dwa poziomy × 0,03 × skala 1 przy dwóch sklepach
  });
});

describe('etap 4b: cele sieci w panelu Cele', () => {
  /** Sklep z firmą, której cele są ustawione ręcznie (stan, który daje `checkFirmGoals`). */
  function goalsSetup(goals: { ready: string[]; claimed: string[] }): { s: EconomyState; info: StoreInfo; f: ReturnType<typeof firmOf> } {
    const session = partnerSession();
    const f = firmOf(session);
    f.goals = goals;
    firm.value = { f, v: 1 };
    return { s: session.econ, info: session.info, f };
  }
  const panel = (s: EconomyState, info: StoreInfo, game = fakeGame()): Vnode => GoalsPanel({ s, info, game, v: 1 }) as Vnode;

  it('gotowy cel ma przycisk „Odbierz”, który wysyła claimGoal z id, i podpis nagrody w Ogonkach (bez XP)', () => {
    const { s, info } = goalsSetup({ ready: ['cash250k'], claimed: [] });
    const game = fakeGame();
    const section = sectionTitled(panel(s, info, game), 'Sieć');
    expect(textOf(section)).toContain('Do odebrania');
    expect(textOf(section)).toContain('Ćwierć bańki na koncie');
    expect(textOf(section)).toContain('Nagroda: +30 🦎');
    expect(textOf(section)).not.toContain('XP');
    click(buttonLabelled(section, 'Odbierz'));
    expect(game.firm).toHaveBeenCalledTimes(1);
    expect(game.firm).toHaveBeenCalledWith({ type: 'claimGoal', id: 'cash250k' });
    expect(game.dispatch).not.toHaveBeenCalled();   // to polecenie firmy, nie sklepu
    expect(buttonAria(section, 'Odbierz: Ćwierć bańki na koncie')).toBe(buttonLabelled(section, 'Odbierz'));
  });

  it('bez gotowych celów pokazuje po jednym najbliższym z każdej ścieżki: gotówka, sklepy, badania', () => {
    const { s, info } = goalsSetup({ ready: [], claimed: [] });
    const section = sectionTitled(panel(s, info), 'Sieć');
    const shown = walk(section).filter((v) => v.props['data-goal']).map((v) => v.props['data-goal']);
    expect(shown).toEqual(['cash250k', 'stores3', 'research1']);
    expect(labels(section)).toEqual([]);   // nie ma co odbierać
    expect(textOf(section)).toContain('Miej na koncie 250 000 zł');   // podpowiedź celu z tabeli
    expect(textOf(section)).toContain('Zdobyte: 0 / 10');
  });

  it('odebrane i gotowe cele nie wracają jako najbliższe: ścieżka idzie do następnego celu', () => {
    const { s, info } = goalsSetup({ ready: ['cash500k'], claimed: ['cash250k', 'stores3', 'research1'] });
    const section = sectionTitled(panel(s, info), 'Sieć');
    expect(walk(section).filter((v) => v.props['data-goal'] && !String(v.props.class).includes('ready')).map((v) => v.props['data-goal'])).toEqual(['cash1m', 'stores4', 'research10']);
    expect(walk(section).filter((v) => String(v.props.class).includes('ready')).map((v) => v.props['data-goal'])).toEqual(['cash500k']);
    expect(textOf(section)).toContain('Zdobyte: 3 / 10');
  });

  it('wszystkie cele odebrane: sekcja ma tylko licznik', () => {
    const all = FIRM_GOALS.map((g) => g.id);
    const { s, info } = goalsSetup({ ready: [], claimed: all });
    const section = sectionTitled(panel(s, info), 'Sieć');
    expect(walk(section).filter((v) => v.props['data-goal'])).toEqual([]);
    expect(textOf(section)).toContain('Zdobyte: 10 / 10');
  });

  it('w biegu rankingowym nie ma sekcji „Sieć” (ani przez sygnał rankingu, ani przez firmę rankingową)', () => {
    const { s, info, f } = goalsSetup({ ready: ['cash250k'], claimed: [] });
    expect(() => sectionTitled(panel(s, info), 'Sieć')).not.toThrow();
    ranked.value = { seed: s.seed, day: 12, days: 91, phase: 'playing' };
    expect(walk(panel(s, info)).filter((v) => v.props.title === 'Sieć')).toEqual([]);
    ranked.value = null;
    f.ranked = true;
    expect(walk(panel(s, info)).filter((v) => v.props.title === 'Sieć')).toEqual([]);
    expect(textOf(panel(s, info))).not.toContain('Ćwierć bańki');
  });

  it('jeden sklep bez statusu Partnera: sekcji „Sieć” nie ma, dopóki żaden cel nie czeka na odbiór; Partner ma ją od razu', () => {
    const { s, info, f } = goalsSetup({ ready: [], claimed: [] });
    const sections = (): Vnode[] => walk(panel(s, info)).filter((v) => v.props.title === 'Sieć');
    f.person.partner = false;
    expect(sections()).toEqual([]);   // podpowiedź „Kup badanie w panelu Miasto” prowadziłaby do ekranu, którego przed statusem nie ma
    expect(textOf(panel(s, info))).not.toContain('Pierwsze badanie Sieci');
    f.goals = { ready: ['cash250k'], claimed: [] };   // cel gotówkowy da się spełnić jednym sklepem: musi dać się odebrać
    expect(sections()).toHaveLength(1);
    expect(labels(sections()[0]!)).toEqual(['Odbierz']);
    f.goals = { ready: [], claimed: ['cash250k'] };   // odebrany nie wraca; bez statusu znów nic
    expect(sections()).toEqual([]);
    f.person.partner = true;
    expect(sections()).toHaveLength(1);
  });

  it('bez firmy (pierwsza klatka) panel Cele nie rzuca i nie ma sekcji „Sieć”', () => {
    const { s, info } = rich();
    firm.value = null;
    expect(walk(GoalsPanel({ s, info, game: fakeGame(), v: 1 })).filter((v) => v.props.title === 'Sieć')).toEqual([]);
  });

  it('znacznik zakładki Cele liczy też cele sieci do odebrania; w rankingu ich nie liczy', () => {
    const { s, info, f } = goalsSetup({ ready: ['cash250k', 'stores3'], claimed: [] });
    s.milestonesReady = ['pallet1'];
    econ.value = { s, info, v: 1 };
    const badge = (): string => textOf(walk(TabBar()).filter((v) => v.props.class === 'tt-tab' && textOf(v).startsWith('🎯')).flatMap((tab) => walk(tab).filter((v) => v.props.class === 'tt-badge')));
    expect(badge()).toBe('3');
    f.ranked = true;
    expect(badge()).toBe('1');
  });

  it('po angielsku: nazwa i podpowiedź celu są po angielsku, a przycisk „Claim”', () => {
    const { s, info } = goalsSetup({ ready: ['stores4'], claimed: [] });
    lang.value = 'en';
    const section = sectionTitled(panel(s, info), 'Sieć');
    expect(textOf(section)).toContain('A fourth branch');
    expect(textOf(section)).toContain('Reward: +60 🦎');
    expect(textOf(section)).toContain('Goals for the whole network, not a single shop. Achieved: 0 / 10');
    expect(labels(section)).toEqual(['Claim']);
    lang.value = 'pl';
  });
});
