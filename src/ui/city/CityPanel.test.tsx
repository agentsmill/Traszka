import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { lang } from '@/i18n';
import { EN_REMONTS } from '@/i18n/en/content';
import { PL_CHARS } from '../../../tests/i18nScan';
import { partnerSession, reletFirm } from '../../../tests/firmKit';
import { createSession, firmOf } from '@/game/session';
import { OWN_FACTOR, OWN_RADIUS_M, RIVAL_RADIUS_M } from '@/sim/city/traffic';
import { lotById } from '@/sim/city/generateCity';
import { planFor } from '@/sim/economy/franchisee';
import { RELET_SHARE, applyFirmCommand, lotState, partnerProgress, rentPrice } from '@/sim/firm/commands';
import { emptyStepOut } from '@/sim/firm/firm';
import type { FirmCommand, FirmCommandResult } from '@/sim/firm/commands';
import { BASE_STORE_LIMIT, type FirmRefusal, type FirmState } from '@/sim/firm/types';
import { cityLayer, cityMockup, firm, lotPay, selectedLot, tab, toasts, type GameActions } from '../state';
import { percentOf, zl } from '../game/format';
import { buttonAria, buttonLabelled, buttonsOf, click, labels, textOf, walk, type Vnode } from '../game/vnodeTree';
import { CityBar, CityPanel, LotList } from './CityPanel';
import { HourChart } from './HourChart';
import { LotCard } from './LotCard';
import { ResearchSection } from './ResearchSection';
import { SWIPE_MIN_PX, freeLotRows, lotCardModel, lotHours } from './cityModel';
import { brandName, districtName, levelText, lotKindName, lotStateName, progressText, refusalText, sourceText } from './cityText';
import { addressText, limitText } from './firmText';

/*
 * Ekran Miasta (spec §9): pasek statusu, lista wolnych lokali i karta lokalu. Komponenty nie mają haków, więc wołamy je jak funkcje
 * i oglądamy drzewo vnode; panel składa je z `firm` i sygnałów ekranu (`cityLayer`, `selectedLot`, `lotPay`).
 */

const SEED = 'kiełbasa-42';

function fakeGame(result: FirmCommandResult = { ok: true }): GameActions & { firm: ReturnType<typeof vi.fn<(cmd: FirmCommand) => FirmCommandResult>> } {
  return {
    dispatch: vi.fn(() => ({ ok: true })),
    claimWelcome: vi.fn(), claimWelcomeDoubled: vi.fn(async () => 'unavailable' as const), setSound: vi.fn(), setVibration: vi.fn(), restart: vi.fn(), newStore: vi.fn(),
    startRanked: vi.fn(() => false), resumeRanked: vi.fn(() => false), leaveRanked: vi.fn(), abandonRanked: vi.fn(),
    openFinish: vi.fn(), rememberNick: vi.fn(),
    firm: vi.fn<(cmd: FirmCommand) => FirmCommandResult>(() => result),
  } as GameActions & { firm: ReturnType<typeof vi.fn<(cmd: FirmCommand) => FirmCommandResult>> };
}

const partnerFirm = (seed = SEED, wallet = 200_000): FirmState => firmOf(partnerSession(seed, wallet));
const plainFirm = (seed = SEED): FirmState => firmOf(createSession(seed, true));
const rowsOf = (f: FirmState) => freeLotRows(f.seed, f);
const bar = (f: FirmState): Vnode => CityBar({ f, v: 1 }) as Vnode;
const list = (f: FirmState): Vnode => LotList({ f, v: 1 }) as Vnode;
const card = (f: FirmState, lotId: number, game: GameActions = fakeGame()): Vnode => LotCard({ f, lotId, game, v: 1 }) as Vnode;
const byTut = (tree: Vnode, tut: string): Vnode => {
  const found = walk(tree).filter((v) => v.props['data-tut'] === tut);
  if (found.length !== 1) throw new Error(`Elementów data-tut="${tut}": ${found.length}, oczekiwano jednego.`);
  return found[0]!;
};
/** Przełącznik trybu mapy z paska: grupa przycisków `.tt-layers`. */
const layersOf = (tree: Vnode): Vnode => {
  const group = walk(tree).find((v) => v.props.role === 'group' && String(v.props.class ?? '').split(' ').includes('tt-layers'));
  if (!group) throw new Error('pasek nie ma przełącznika trybu mapy');
  return group;
};
const rowFor = (f: FirmState, district: string) => rowsOf(f).find((r) => r.district === district)!;
/** Wykres godzin z karty: węzeł `HourChart` z drzewa karty, rozwinięty (komponenty w drzewie nie są wołane przez `walk`). */
function chartOf(tree: Vnode): Vnode {
  const node = walk(tree).find((v) => v.type === HourChart);
  if (!node) throw new Error('karta nie ma wykresu godzin');
  return HourChart(node.props as unknown as Parameters<typeof HourChart>[0]) as Vnode;
}
const hasClass = (v: Vnode, name: string): boolean => String(v.props.class ?? '').split(' ').includes(name);
const barsOf = (chart: Vnode, kind: 'day' | 'end'): Vnode[] => walk(chart).filter((v) => v.type === 'rect' && hasClass(v, 'tt-hbar') && hasClass(v, kind));

function resetSignals(): void {
  cityLayer.value = 'ruch';
  cityMockup.value = true;
  selectedLot.value = null;
  lotPay.value = 'gotowka';
  firm.value = null;
  tab.value = null;
  toasts.value = [];
}
beforeEach(resetSignals);
afterEach(() => { resetSignals(); lang.value = 'pl'; vi.useRealTimers(); });

describe('pasek miasta (data-tut="city-status")', () => {
  it('bez statusu mówi, czego brakuje: miesiące z zyskiem i zaufanie', () => {
    const f = plainFirm();
    const s = f.stores[0]!.econ;
    s.history.push({ label: 'wrzesień', profit: 4_000, revenue: 90_000, transfer: 20_000 } as never);
    s.tycoon.trust.value = 68;
    const tree = bar(f);
    const status = byTut(tree, 'city-status');
    expect(textOf(status)).toContain('jeszcze 1 miesiąc z zyskiem · zaufanie 68/75');
    expect(textOf(status)).toContain('Partner Strategiczny');
    expect(progressText(partnerProgress(f))).toBe('jeszcze 1 miesiąc z zyskiem · zaufanie 68/75');
  });

  it('brak historii to dwa miesiące, a gdy zysk już jest, zostaje samo zaufanie', () => {
    const f = plainFirm();
    expect(progressText(partnerProgress(f))).toMatch(/^jeszcze 2 miesiące z zyskiem · zaufanie \d+\/75$/);
    f.stores[0]!.econ.history.push({ label: 'a', profit: 1, revenue: 0, transfer: 0 } as never, { label: 'b', profit: 1, revenue: 0, transfer: 0 } as never);
    f.stores[0]!.econ.tycoon.trust.value = 60;
    expect(progressText(partnerProgress(f))).toBe('zaufanie 60/75');
  });

  it('ze statusem mówi, że status jest, i ile placówek już stoi z limitu', () => {
    const f = partnerFirm();
    const text = textOf(byTut(bar(f), 'city-status'));
    expect(text).toContain('Partner Strategiczny');
    expect(text).toContain(progressText({ kind: 'granted' }));
    expect(textOf(bar(f))).toContain(`placówki 1/${BASE_STORE_LIMIT}`);   // limit firmy (3 na start), a nie twardy sufit pięciu
    f.storeLimit = 4;
    expect(textOf(bar(f))).toContain('placówki 1/4');
  });

  it('w rankingu pasek mówi tekst rankingowy Centrali, a nie „Partner Strategiczny”', () => {
    const f = plainFirm();
    f.ranked = true;   // w rankingu status nie przychodzi nigdy
    const text = textOf(byTut(bar(f), 'city-status'));
    expect(text).toContain('W sezonie rankingowym Centrala ocenia jedną placówkę. Prosimy wrócić po sezonie.');
    expect(text).not.toContain('Partner Strategiczny');
  });

  it('pokazuje nazwę miasta, a przełącznik „Makieta / Ruch / Dzielnice” zmienia tryb mapy', () => {
    const f = partnerFirm();
    const tree = bar(f);
    expect(textOf(tree)).toContain(f.city.name);
    const layers = layersOf(tree);
    expect(labels(layers)).toEqual(['Makieta', 'Ruch', 'Dzielnice']);   // w tej kolejności: makieta pierwsza
    expect(buttonLabelled(tree, 'Ruch').props['aria-pressed']).toBe(true);
    click(buttonLabelled(tree, 'Dzielnice'));
    expect(cityLayer.value).toBe('dzielnice');
    expect(buttonLabelled(bar(f), 'Dzielnice').props['aria-pressed']).toBe(true);
    click(buttonLabelled(bar(f), 'Makieta'));
    expect(cityLayer.value).toBe('makieta');
    click(buttonLabelled(bar(f), 'Ruch'));
    expect(cityLayer.value).toBe('ruch');
  });

  it('aria-pressed ma dokładnie jeden przycisk: ten z bieżącego trybu', () => {
    const f = partnerFirm();
    for (const [layer, label] of [['makieta', 'Makieta'], ['ruch', 'Ruch'], ['dzielnice', 'Dzielnice']] as const) {
      cityLayer.value = layer;
      const tree = bar(f);
      for (const l of ['Makieta', 'Ruch', 'Dzielnice']) expect(buttonLabelled(tree, l).props['aria-pressed']).toBe(l === label);
    }
  });

  it('bez makiety w profilu (cityMockup=false) nie ma przycisku „Makieta”, a zapamiętana makieta pokazuje się jako „Ruch”', () => {
    const f = partnerFirm();
    cityMockup.value = false;
    expect(labels(bar(f))).toEqual(['Ruch', 'Dzielnice']);
    cityLayer.value = 'makieta';   // np. wybór sprzed zmiany presetu
    const tree = bar(f);
    expect(buttonLabelled(tree, 'Ruch').props['aria-pressed']).toBe(true);
    expect(buttonLabelled(tree, 'Dzielnice').props['aria-pressed']).toBe(false);
    expect(textOf(tree)).toContain('mały ruch');   // legenda jak dla „Ruch”
    expect(cityLayer.value).toBe('makieta');   // panel niczego nie przestawia, tylko pokazuje
  });

  it('legenda zależy od trybu: ruch ma skalę od cichego do tłocznego, dzielnice cztery nazwy, makieta jej nie ma', () => {
    const f = partnerFirm();
    const traffic = textOf(bar(f));
    expect(traffic).toContain('mały ruch');
    expect(traffic).toContain('duży ruch');
    cityLayer.value = 'dzielnice';
    const districts = textOf(bar(f));
    for (const d of ['osiedle', 'srodmiescie', 'dworzec', 'biurowce', 'park'] as const) expect(districts).toContain(districtName(d));
    cityLayer.value = 'makieta';
    const mockup = bar(f);
    expect(walk(mockup).some((v) => hasClass(v, 'tt-citylegend'))).toBe(false);
    const text = textOf(mockup);
    expect(text).not.toContain('mały ruch');
    for (const d of ['osiedle', 'srodmiescie', 'dworzec', 'biurowce', 'park'] as const) expect(text).not.toContain(districtName(d));
  });

  it('po angielsku przyciski to „Model / Footfall / Districts”', () => {
    lang.value = 'en';
    const tree = bar(partnerFirm());
    expect(labels(layersOf(tree))).toEqual(['Model', 'Footfall', 'Districts']);
    expect(layersOf(tree).props['aria-label']).toBe('Map layer');
  });
});

describe('lista wolnych lokali', () => {
  it('ma wiersz dla każdego wolnego lokalu: numer, adres, dzielnica, format, metraż, widełki i pakiet', () => {
    const f = partnerFirm();
    const rows = rowsOf(f);
    const tree = list(f);
    expect(textOf(tree)).toContain(`Wolne lokale (${rows.length})`);
    const buttons = buttonsOf(tree);
    expect(buttons).toHaveLength(rows.length);
    rows.forEach((r, i) => {
      const text = textOf(buttons[i]!);
      expect(text, `lokal ${r.no}`).toContain(String(r.no));
      expect(text).toContain(addressText(r.street, r.number));
      expect(text).toContain(districtName(r.district));
      expect(text).toContain(lotKindName(r.kind, r.corner, r.district));
      expect(text).toContain(`${r.area} m²`);
      expect(text).toContain(`${r.lo}–${r.hi}`);
      expect(text).toContain(zl(r.price));
    });
  });

  it('nie pokazuje lokali zajętych, konkurencji, własnych ani lokalu obok', () => {
    const f = partnerFirm();
    const shown = buttonsOf(list(f)).map((b) => b.props['data-lot']);
    expect(shown).toEqual(rowsOf(f).map((r) => r.lotId));
    for (const l of f.city.lots.filter((x) => x.state !== 'wolny')) expect(shown).not.toContain(l.id);
  });

  it('stuknięcie w wiersz wybiera lokal i zaznacza wiersz', () => {
    const f = partnerFirm();
    const rows = rowsOf(f);
    click(buttonsOf(list(f))[2]!);
    expect(selectedLot.value).toBe(rows[2]!.lotId);
    expect(buttonsOf(list(f))[2]!.props['aria-pressed']).toBe(true);
    expect(buttonsOf(list(f))[1]!.props['aria-pressed']).toBe(false);
  });

  it('lokal „po Traszce” jest na liście bez numeru kartki, z dopiskiem i ceną po zniżce; stuknięcie wybiera go jak każdy inny', () => {
    const f = reletFirm();
    const id = f.city.startLotId;
    const tree = list(f);
    const buttons = buttonsOf(tree);
    expect(buttons.map((b) => b.props['data-lot'])).toEqual(rowsOf(f).map((r) => r.lotId));
    const relet = buttons.find((b) => b.props['data-lot'] === id)!;
    const text = textOf(relet);
    expect(text).toContain(lotStateName('po-traszce'));
    expect(text).toContain(zl(rentPrice(f, id)));
    expect(text).not.toContain(zl(lotById(f.city, id).package));
    const number = walk(relet).find((v) => hasClass(v, 'tt-lotno'))!;   // miejsce na numer zostaje (siatka), ale bez cyfry
    expect(textOf(number)).toBe('');
    expect(hasClass(number, 'none')).toBe(true);
    click(relet);
    expect(selectedLot.value).toBe(id);
    for (const b of buttons.filter((x) => x !== relet)) expect(textOf(walk(b).find((v) => hasClass(v, 'tt-lotno'))!)).toMatch(/^\d+$/);
  });

  it('bez wolnych lokali mówi to wprost', () => {
    const f = partnerFirm();
    for (const l of f.city.lots) if (l.state === 'wolny') l.state = 'zajety';
    expect(textOf(list(f))).toContain('Brak wolnych lokali');
  });
});

describe('karta lokalu', () => {
  it('pokazuje adres, dzielnicę, widełki klientów, kto przychodzi, poziomy słowami i czas budowy', () => {
    const f = partnerFirm();
    const row = rowFor(f, 'srodmiescie');
    const model = lotCardModel(SEED, f, row.lotId, 'gotowka');
    const text = textOf(card(f, row.lotId));
    expect(text).toContain(addressText(row.street, row.number));
    expect(text).toContain(districtName('srodmiescie'));
    expect(text).toContain(`${row.lo}–${row.hi}`);
    expect(text).toContain(model.who.map(sourceText).join(', '));
    expect(text).toContain(`Koszyk${levelText(model.basket, true)}`);
    expect(text).toContain(`Oczekiwania${levelText(model.expectations)}`);
    expect(text).toContain(`Kradzieże${levelText(model.theft)}`);
    expect(text).toContain(`${model.buildDays} dni`);
  });

  it('pakiet otwarcia (data-tut="lot-price"): „za gotówkę X zł” i „na raty Y zł × 12 z przelewów tego sklepu”', () => {
    const f = partnerFirm();
    const row = rowsOf(f)[0]!;
    const plan = planFor(lotById(f.city, row.lotId).package);
    const price = byTut(card(f, row.lotId), 'lot-price');
    expect(textOf(price)).toContain(`za gotówkę ${zl(row.price)}`);
    expect(textOf(price)).toContain(`na raty ${zl(plan.monthly)} × 12 z przelewów tego sklepu`);
    expect(textOf(price)).toContain(zl(plan.total));   // razem z opłatą
  });

  it('rata pokazuje liczbę rat z planu pakietu (plan.months), a nie stałe 12: wolny lokal 12, lokal „po Traszce” 6', () => {
    const f = reletFirm();
    const free = rowsOf(f).find((r) => !r.relet)!;
    const relet = rowsOf(f).find((r) => r.relet)!;
    for (const [row, months] of [[free, 12], [relet, 6]] as const) {
      const model = lotCardModel(SEED, f, row.lotId, 'raty');
      expect(model.plan.months).toBe(months);
      const price = textOf(byTut(card(f, row.lotId), 'lot-price'));
      expect(price).toContain(`na raty ${zl(model.plan.monthly)} × ${model.plan.months} z przelewów tego sklepu`);
      expect(price).toContain(`za gotówkę ${zl(model.price)}`);
    }
  });

  describe('profil godzinowy', () => {
    it('karta ma wykres z 17 słupkami dnia roboczego (godziny 6–22), nagłówkiem, legendą i podpisami 6, 12, 18, 22 bez innych liczb', () => {
      const f = partnerFirm();
      const row = rowFor(f, 'osiedle');
      const tree = card(f, row.lotId);
      const node = walk(tree).find((v) => v.type === HourChart)!;
      expect(node.props.hours).toEqual(lotHours(SEED, f, row.lotId));
      const chart = chartOf(tree);
      expect(barsOf(chart, 'day')).toHaveLength(17);
      expect(barsOf(chart, 'end')).toHaveLength(0);   // Osiedle nie ma osobnego ruchu weekendowego
      const text = textOf(chart);
      expect(text).toContain('Ruch w ciągu dnia');
      expect(text).toContain('dzień roboczy');
      expect(text).not.toContain('weekend');
      const ticks = walk(chart).filter((v) => v.type === 'text').map((v) => textOf(v));
      expect(ticks).toEqual(['6', '12', '18', '22']);
    });

    it('Biurowce mają obrys weekendu obok każdego słupka i legendę „weekend”', () => {
      const f = partnerFirm();
      const chart = chartOf(card(f, rowFor(f, 'biurowce').lotId));
      expect(barsOf(chart, 'day')).toHaveLength(17);
      expect(barsOf(chart, 'end')).toHaveLength(17);
      expect(textOf(chart)).toContain('weekend');
      // obrys stoi obok słupka dnia roboczego tej samej godziny, a nie na nim
      const [day, end] = [barsOf(chart, 'day')[2]!, barsOf(chart, 'end')[2]!];
      expect(Number(end.props.x)).toBeGreaterThanOrEqual(Number(day.props.x) + Number(day.props.width));
      // wysokość słupka to udział w najwyższym słupku wykresu: ten sam kształt razy 5/12 jest niższy
      expect(Number(end.props.height)).toBeLessThan(Number(day.props.height));
    });

    it('opis dla czytników: „Szczyt około {h}:00” z najgęstszej godziny dnia roboczego, a płaski Dworzec nie udaje szczytu', () => {
      const f = partnerFirm();
      for (const district of ['osiedle', 'srodmiescie', 'biurowce'] as const) {
        const { weekday } = lotHours(SEED, f, rowFor(f, district).lotId);
        const peak = 6 + weekday.indexOf(Math.max(...weekday));
        const svg = walk(chartOf(card(f, rowFor(f, district).lotId))).find((v) => v.type === 'svg')!;
        expect(svg.props.role, district).toBe('img');
        expect(svg.props['aria-label'], district).toBe(`Szczyt około ${peak}:00`);
      }
      expect(walk(chartOf(card(f, rowFor(f, 'srodmiescie').lotId))).find((v) => v.type === 'svg')!.props['aria-label']).toBe('Szczyt około 18:00');
      const flat = walk(chartOf(card(f, rowFor(f, 'dworzec').lotId))).find((v) => v.type === 'svg')!;
      expect(flat.props['aria-label']).toBe('Ruch równy przez cały dzień');
    });

    it('wykres jest płynny: SVG z viewBox i bez stałej szerokości, żeby na 390 px nie wylewał się poza kartę', () => {
      const f = partnerFirm();
      const svg = walk(chartOf(card(f, rowsOf(f)[0]!.lotId))).find((v) => v.type === 'svg')!;
      expect(String(svg.props.viewBox)).toMatch(/^0 0 \d+ \d+$/);
      expect(svg.props.width).toBeUndefined();
      expect(svg.props.height).toBeUndefined();
    });
  });

  describe('lokal „po Traszce”', () => {
    const wants = 'Wyposażenie zostało: remont 1, sprzęt 2 szt., ulepszenia 4';

    it('to ta sama karta wynajmu: blok wyposażenia, podpis pakietu „po Traszce: 30% ceny”, cena po zniżce, 2 dni budowy, wykres i ‹ ›', () => {
      const f = reletFirm();
      const id = f.city.startLotId;
      const tree = card(f, id);
      const text = textOf(tree);
      expect(text).toContain(wants);
      expect(text).toContain(`po Traszce: ${percentOf(RELET_SHARE)} ceny`);
      expect(text).toContain('po Traszce: 30% ceny');
      expect(textOf(byTut(tree, 'lot-price'))).toContain(`za gotówkę ${zl(rentPrice(f, id))}`);
      expect(text).toContain('2 dni');
      expect(walk(tree).some((v) => v.type === HourChart)).toBe(true);
      expect(walk(tree).some((v) => hasClass(v, 'tt-lotno'))).toBe(false);   // lokal startowy nie ma numeru kartki
      expect(textOf(buttonLabelled(tree, 'Biorę lokal'))).toBe('Biorę lokal');
      expect(buttonAria(tree, 'Następny lokal')).toBeDefined();   // lokal jest na liście, więc strzałki prowadzą po niej
    });

    it('zwykły wolny lokal nie ma bloku wyposażenia ani podpisu „po Traszce”', () => {
      const f = reletFirm();
      const free = rowsOf(f).find((r) => !r.relet)!;
      const text = textOf(card(f, free.lotId));
      expect(text).not.toContain('Wyposażenie zostało');
      expect(text).not.toContain('po Traszce: ');
    });

    it('„Biorę lokal” wysyła rentLot z lokalem „po Traszce” i wybranym sposobem zapłaty, a po sukcesie karta się zamyka', () => {
      const f = reletFirm();
      const id = f.city.startLotId;
      selectedLot.value = id;
      lotPay.value = 'raty';
      const game = fakeGame();
      const button = buttonLabelled(card(f, id, game), 'Biorę lokal');
      expect(button.props.disabled).toBe(false);
      click(button);
      expect(game.firm).toHaveBeenCalledWith({ type: 'rentLot', lotId: id, pay: 'raty' });
      expect(selectedLot.value).toBeNull();
    });

    it('prawdziwy wynajem: lokal przechodzi w budowę, a jego karta znów jest informacyjna (bez „Biorę lokal”)', () => {
      const f = reletFirm();
      const id = f.city.startLotId;
      expect(applyFirmCommand(f, { type: 'rentLot', lotId: id, pay: 'raty' }, emptyStepOut())).toEqual({ ok: true });
      expect(lotState(f, id)).toBe('budowa');
      const tree = card(f, id);
      expect(labels(tree)).not.toContain('Biorę lokal');
      expect(walk(tree).some((v) => v.props['data-tut'] === 'lot-price')).toBe(false);
      expect(textOf(tree)).toContain(lotStateName('budowa'));
    });

    it('po angielsku: blok wyposażenia, podpis pakietu i wykres bez polskich liter', () => {
      lang.value = 'en';
      const f = reletFirm();
      const id = f.city.startLotId;
      const tree = card(f, id);
      const text = textOf(tree);
      expect(text).toContain('Fittings kept: refit 1, equipment 2 items, upgrades 4');
      expect(text).toContain('ex-Traszka: 30% of the price');
      const chart = textOf(chartOf(tree));
      expect(chart).toContain('Footfall through the day');
      expect(chart).toContain('weekday');
      expect(walk(chartOf(tree)).find((v) => v.type === 'svg')!.props['aria-label']).toMatch(/^Peak around \d+:00$/);
      const all = `${text}${chart}`.replace(lotById(f.city, id).street, '').replace(/zł/g, '');
      expect(all.match(PL_CHARS)).toBeNull();
    });
  });

  it('po angielsku jedna sztuka sprzętu to „1 item”, a nie „1 items”', () => {
    lang.value = 'en';
    const f = reletFirm();
    f.stores[0]!.econ.equipment = f.stores[0]!.econ.equipment.slice(0, 1);
    expect(textOf(card(f, f.city.startLotId))).toContain('Fittings kept: refit 1, equipment 1 item, upgrades 4');
  });

  it('wybór sposobu zapłaty: dwa przyciski ustawiają lotPay i przechodzą do polecenia', () => {
    const f = partnerFirm();
    const row = rowsOf(f)[0]!;
    const price = byTut(card(f, row.lotId), 'lot-price');
    const [cash, instalments] = buttonsOf(price);
    expect(cash!.props['aria-pressed']).toBe(true);
    click(instalments!);
    expect(lotPay.value).toBe('raty');
    expect(buttonsOf(byTut(card(f, row.lotId), 'lot-price'))[1]!.props['aria-pressed']).toBe(true);
    const game = fakeGame();
    click(buttonLabelled(card(f, row.lotId, game), 'Biorę lokal'));
    expect(game.firm).toHaveBeenCalledWith({ type: 'rentLot', lotId: row.lotId, pay: 'raty' });
  });

  it('Dworzec ostrzega: „kradzieże: wysokie, zobaczysz je przy remanencie”; inne dzielnice nie', () => {
    const f = partnerFirm();
    expect(textOf(card(f, rowFor(f, 'dworzec').lotId))).toContain('kradzieże: wysokie, zobaczysz je przy remanencie');
    expect(textOf(card(f, rowFor(f, 'osiedle').lotId))).not.toContain('zobaczysz je przy remanencie');
    expect(textOf(card(f, rowFor(f, 'srodmiescie').lotId))).not.toContain('zobaczysz je przy remanencie');
  });

  it('konkurencja obok to marka i odległość w metrach, a brak konkurencji mówi o promieniu', () => {
    const f = partnerFirm();
    const rows = rowsOf(f);
    const withRivals = rows.find((r) => lotCardModel(SEED, f, r.lotId, 'raty').rivals.length > 0)!;
    const model = lotCardModel(SEED, f, withRivals.lotId, 'raty');
    const text = textOf(card(f, withRivals.lotId));
    for (const r of model.rivals) expect(text).toContain(`${brandName(r.brand)}, ${r.meters} m`);
    const lonely = rows.find((r) => lotCardModel(SEED, f, r.lotId, 'raty').rivals.length === 0)!;
    expect(textOf(card(f, lonely.lotId))).toContain(`brak w promieniu ${RIVAL_RADIUS_M} m`);
  });

  it('własny sklep w promieniu: „Twoja Traszka N m stąd: −10% ruchu” (jeden wiersz na sklep), a lokal bez sklepu obok go nie ma', () => {
    const f = partnerFirm();
    const near = rowsOf(f).find((r) => lotCardModel(SEED, f, r.lotId, 'raty').ownNear.length > 0)!;
    const own = lotCardModel(SEED, f, near.lotId, 'raty').ownNear;
    expect(own).toHaveLength(1);
    const tree = card(f, near.lotId);
    const lines = walk(tree).filter((v) => /^Twoja Traszka /.test(textOf(v)) && v.type === 'p').map(textOf);
    expect(lines).toEqual([`Twoja Traszka ${own[0]!.meters} m stąd: −${percentOf(1 - OWN_FACTOR)} ruchu`]);
    expect(percentOf(1 - OWN_FACTOR)).toBe('10%');
    expect(own[0]!.meters).toBeLessThan(OWN_RADIUS_M);
    const far = rowsOf(f).find((r) => lotCardModel(SEED, f, r.lotId, 'raty').ownNear.length === 0)!;
    expect(textOf(card(f, far.lotId))).not.toContain('Twoja Traszka');
  });

  it('własny sklep obok po angielsku: „Your Traszka N m away: −10% footfall”', () => {
    const f = partnerFirm();
    const near = rowsOf(f).find((r) => lotCardModel(SEED, f, r.lotId, 'raty').ownNear.length > 0)!;
    const meters = lotCardModel(SEED, f, near.lotId, 'raty').ownNear[0]!.meters;
    lang.value = 'en';
    expect(textOf(card(f, near.lotId))).toContain(`Your Traszka ${meters} m away: −10% footfall`);
  });

  describe('przycisk „Biorę lokal”', () => {
    const lockText = (tree: Vnode): string => textOf(walk(tree).find((v) => String(v.props.class ?? '').includes('tt-lockmsg'))!);

    it('z gotówką i statusem działa: kliknięcie wysyła rentLot z lokalem i sposobem zapłaty, a po sukcesie karta się zamyka', () => {
      const f = partnerFirm();
      const row = rowsOf(f)[0]!;
      selectedLot.value = row.lotId;
      const game = fakeGame();
      const button = buttonLabelled(card(f, row.lotId, game), 'Biorę lokal');
      expect(button.props.disabled).toBe(false);
      click(button);
      expect(game.firm).toHaveBeenCalledTimes(1);
      expect(game.firm).toHaveBeenCalledWith({ type: 'rentLot', lotId: row.lotId, pay: 'gotowka' });
      expect(selectedLot.value).toBeNull();
    });

    it('odmowa Centrali po kliknięciu zostawia kartę otwartą i mówi powód tekstem Centrali (toast błędu)', () => {
      vi.useFakeTimers();
      const f = partnerFirm();
      const row = rowsOf(f)[0]!;
      selectedLot.value = row.lotId;
      click(buttonLabelled(card(f, row.lotId, fakeGame({ ok: false, reason: 'limit' })), 'Biorę lokal'));
      expect(selectedLot.value).toBe(row.lotId);
      expect(toasts.value).toEqual([expect.objectContaining({ text: refusalText('limit', f), kind: 'error' })]);
      // ten sam tekst od powłoki gry (dispatchFirm) nie robi drugiego toastu
      click(buttonLabelled(card(f, row.lotId, fakeGame({ ok: false, reason: 'limit' })), 'Biorę lokal'));
      expect(toasts.value).toHaveLength(1);
    });

    it('udany wynajem nie dokłada toastu błędu', () => {
      const f = partnerFirm();
      const row = rowsOf(f)[0]!;
      click(buttonLabelled(card(f, row.lotId, fakeGame()), 'Biorę lokal'));
      expect(toasts.value).toEqual([]);
    });

    it.each<[FirmRefusal, string, () => FirmState, 'gotowka' | 'raty']>([
      ['status', 'Centrala rozważy kolejną placówkę, gdy nada Panu/Pani status Partnera Strategicznego.', () => plainFirm(), 'raty'],
      ['ranked', 'W sezonie rankingowym Centrala ocenia jedną placówkę. Prosimy wrócić po sezonie.', () => Object.assign(plainFirm(), { ranked: true }), 'raty'],
      ['gotowka', 'Po zapłaceniu pakietu gotówka musi zostać nie mniejsza od zera: Centrala nie finansuje budów na debecie.', () => partnerFirm(SEED, 500), 'gotowka'],
    ])('zablokowany tekstem Centrali: %s', (reason, text, make, pay) => {
      const f = make();
      const row = rowsOf(f)[0]!;
      lotPay.value = pay;
      const tree = card(f, row.lotId);
      expect(buttonLabelled(tree, 'Biorę lokal').props.disabled).toBe(true);   // zablokowany przycisk nie wysyła polecenia
      expect(lockText(tree)).toBe(text);
      expect(lockText(tree)).toBe(refusalText(reason));
    });

    it('limit: trzy placówki wliczając budowy dają zdanie o progu obrotu do kolejnej, a przy dwóch lokal jest jeszcze do wzięcia', () => {
      const f = partnerFirm();
      const [first, second, third] = rowsOf(f);
      lotPay.value = 'gotowka';
      expect(applyFirmCommand(f, { type: 'rentLot', lotId: first!.lotId, pay: 'gotowka' }, emptyStepOut())).toEqual({ ok: true });
      expect(buttonLabelled(card(f, second!.lotId), 'Biorę lokal').props.disabled).toBeFalsy();   // dwie placówki to jeszcze nie komplet
      expect(applyFirmCommand(f, { type: 'rentLot', lotId: second!.lotId, pay: 'gotowka' }, emptyStepOut())).toEqual({ ok: true });
      expect(f.builds).toHaveLength(2);
      const tree = card(f, third!.lotId);
      expect(buttonLabelled(tree, 'Biorę lokal').props.disabled).toBe(true);
      expect(lockText(tree)).toBe(`Centrala zgodzi się na kolejną placówkę, gdy obrót sieci w miesiącu przekroczy ${zl(1_000_000)}.`);
      expect(lockText(tree)).toBe(limitText(f));
    });

    it('raty ponad limit nowego sklepu: zdanie o limicie rat', () => {
      const f = partnerFirm();
      const row = rowsOf(f)[0]!;
      lotById(f.city, row.lotId).package = 150_000;
      lotPay.value = 'raty';
      const tree = card(f, row.lotId);
      expect(buttonLabelled(tree, 'Biorę lokal').props.disabled).toBe(true);
      expect(lockText(tree)).toBe(refusalText('raty'));
    });
  });

  describe('nawigacja', () => {
    it('‹ › idą po wolnych lokalach w kółko i pokazują miejsce na liście', () => {
      const f = partnerFirm();
      const rows = rowsOf(f);
      selectedLot.value = rows[0]!.lotId;
      expect(textOf(card(f, rows[0]!.lotId))).toContain(`lokal 1 z ${rows.length}`);
      click(buttonAria(card(f, rows[0]!.lotId), 'Następny lokal'));
      expect(selectedLot.value).toBe(rows[1]!.lotId);
      click(buttonAria(card(f, rows[1]!.lotId), 'Poprzedni lokal'));
      click(buttonAria(card(f, rows[0]!.lotId), 'Poprzedni lokal'));
      expect(selectedLot.value).toBe(rows[rows.length - 1]!.lotId);
      click(buttonAria(card(f, rows[rows.length - 1]!.lotId), 'Następny lokal'));
      expect(selectedLot.value).toBe(rows[0]!.lotId);
    });

    it('przesunięcie palcem w lewo to następny lokal, w prawo poprzedni, a krótki ruch nic nie robi', () => {
      const f = partnerFirm();
      const rows = rowsOf(f);
      selectedLot.value = rows[1]!.lotId;
      const root = (): Vnode => walk(card(f, rows[1]!.lotId)).find((v) => String(v.props.class ?? '').includes('tt-lotcard'))!;
      const swipe = (from: number, to: number, dy = 0): void => {
        (root().props.onPointerDown as (e: unknown) => void)({ pointerId: 1, clientX: from, clientY: 300 });
        (root().props.onPointerUp as (e: unknown) => void)({ pointerId: 1, clientX: to, clientY: 300 + dy });
      };
      swipe(300, 300 - SWIPE_MIN_PX + 10);
      expect(selectedLot.value).toBe(rows[1]!.lotId);
      swipe(300, 300 - SWIPE_MIN_PX - 20);
      expect(selectedLot.value).toBe(rows[2]!.lotId);
      selectedLot.value = rows[1]!.lotId;
      swipe(100, 100 + SWIPE_MIN_PX + 20);
      expect(selectedLot.value).toBe(rows[0]!.lotId);
    });

    it('✕ zamyka kartę', () => {
      const f = partnerFirm();
      const row = rowsOf(f)[0]!;
      selectedLot.value = row.lotId;
      click(buttonAria(card(f, row.lotId), 'Zamknij'));
      expect(selectedLot.value).toBeNull();
    });
  });

  describe('lokal obok i inne stany', () => {
    /** Firma, której lokal startowy ma sąsiada po stronie remontu (róg rzędu go nie ma). */
    function withNeighbour(): FirmState {
      for (const seed of [SEED, 'a', 'b', 'c', 'd', 'e']) {
        const f = partnerFirm(seed);
        if (f.city.neighbourLotId !== null) return f;
      }
      throw new Error('żaden z seedów testu nie ma lokalu obok');
    }

    it('lokal obok: „Ten lokal zajmiesz remontem „Dokupienie lokalu obok”” i przycisk do Ulepszeń, bez „Biorę lokal”', () => {
      const f = withNeighbour();
      const id = f.city.neighbourLotId!;
      const tree = card(f, id);
      expect(textOf(tree)).toContain('Ten lokal zajmiesz remontem „Dokupienie lokalu obok”');
      expect(labels(tree)).not.toContain('Biorę lokal');
      click(buttonLabelled(tree, 'Do Ulepszeń'));
      expect(tab.value).toBe('ulepszenia');
    });

    it('konkurencja: karta tylko informuje (marka, stan), bez zakupu', () => {
      const f = partnerFirm();
      const rival = f.city.lots.find((l) => l.state === 'konkurencja')!;
      const tree = card(f, rival.id);
      const text = textOf(tree);
      expect(text).toContain(brandName(rival.brand!));
      expect(text).toContain(lotStateName('konkurencja'));
      expect(text).toContain(addressText(rival.street, rival.number));
      expect(labels(tree)).not.toContain('Biorę lokal');
      expect(walk(tree).some((v) => v.props['data-tut'] === 'lot-price')).toBe(false);
    });
  });
});

describe('panel miasta', () => {
  it('bez firmy nie ma nic do pokazania', () => {
    expect(CityPanel({ game: fakeGame() })).toBeNull();
  });

  it('składa pasek i listę, a kartę dopiero po wyborze lokalu', () => {
    const f = partnerFirm();
    firm.value = { f, v: 1 };
    const without = walk(CityPanel({ game: fakeGame() }));
    expect(without.some((v) => v.type === CityBar)).toBe(true);
    expect(without.some((v) => v.type === LotList)).toBe(true);
    expect(without.some((v) => v.type === LotCard)).toBe(false);
    const lotId = rowsOf(f)[3]!.lotId;
    selectedLot.value = lotId;
    const withCard = walk(CityPanel({ game: fakeGame() }));
    expect(withCard.find((v) => v.type === LotCard)!.props.lotId).toBe(lotId);
  });

  it('wybór spoza miasta (id z poprzedniej gry) nie otwiera karty: bez karty i bez has-card, lista zostaje, a nic nie jest zaznaczone', () => {
    const f = partnerFirm();
    firm.value = { f, v: 1 };
    selectedLot.value = f.city.lots.length + 40;
    const tree = CityPanel({ game: fakeGame() }) as Vnode;
    expect(String(tree.props.class)).not.toContain('has-card');
    expect(walk(tree).some((v) => v.type === LotCard)).toBe(false);
    expect(buttonsOf(list(f)).some((b) => b.props['aria-pressed'] === true)).toBe(false);
    expect(LotCard({ f, lotId: selectedLot.value, game: fakeGame(), v: 1 })).toBeNull();
    // ten sam panel z prawidłowym lokalem ma kartę i has-card
    selectedLot.value = rowsOf(f)[0]!.lotId;
    const ok = CityPanel({ game: fakeGame() }) as Vnode;
    expect(String(ok.props.class)).toContain('has-card');
    expect(walk(ok).some((v) => v.type === LotCard)).toBe(true);
  });

  describe('badania Sieci i limit placówek (4b)', () => {
    const sections = (tree: unknown): Vnode[] => walk(tree as never).filter((v) => v.type === ResearchSection);

    it('Partner w zwykłej grze ma sekcję badań pod listą lokali (przed kartą), niezależnie od wyboru lokalu', () => {
      const f = partnerFirm();
      firm.value = { f, v: 1 };
      const tree = CityPanel({ game: fakeGame() });
      expect(sections(tree)).toHaveLength(1);
      const order = walk(tree).filter((v) => v.type === CityBar || v.type === LotList || v.type === ResearchSection || v.type === LotCard).map((v) => v.type);
      expect(order).toEqual([CityBar, LotList, ResearchSection]);
      selectedLot.value = rowsOf(f)[0]!.lotId;
      const withCard = walk(CityPanel({ game: fakeGame() })).filter((v) => v.type === CityBar || v.type === LotList || v.type === ResearchSection || v.type === LotCard).map((v) => v.type);
      expect(withCard).toEqual([CityBar, LotList, ResearchSection, LotCard]);   // karta chowa sekcję w CSS (`.has-card`), stan rozwinięcia zostaje
    });

    it('bez statusu Partnera (nie da się mieć drugiego sklepu) i w biegu rankingowym sekcji badań nie ma', () => {
      const f = plainFirm();
      firm.value = { f, v: 1 };
      expect(sections(CityPanel({ game: fakeGame() }))).toHaveLength(0);
      const ranked = partnerFirm();
      ranked.ranked = true;
      firm.value = { f: ranked, v: 1 };
      expect(sections(CityPanel({ game: fakeGame() }))).toHaveLength(0);
    });

    it('lista wolnych lokali mówi, jak odblokować kolejną placówkę, dopiero gdy limit jest wypełniony (budowy się liczą)', () => {
      const f = partnerFirm();
      expect(textOf(list(f))).not.toContain('Centrala zgodzi się');   // jedna placówka z trzech
      const [first, second] = rowsOf(f);
      for (const r of [first!, second!]) expect(applyFirmCommand(f, { type: 'rentLot', lotId: r.lotId, pay: 'gotowka' }, emptyStepOut())).toEqual({ ok: true });
      const text = textOf(list(f));
      expect(text).toContain(limitText(f));
      expect(text).toContain(`przekroczy ${zl(1_000_000)}`);
      f.storeLimit = 4;
      expect(textOf(list(f))).not.toContain('Centrala zgodzi się');   // czwarta placówka jest już dozwolona
      f.builds.length = 0;
      f.storeLimit = 5;
      f.builds.push(...Array.from({ length: 4 }, (_, i) => ({ lotId: rowsOf(f)[i]!.lotId, readyDay: 99, price: 1, pay: 'gotowka' as const })));
      expect(textOf(list(f))).toContain('Pięć placówek to wszystko');
    });

    it('bez statusu Partnera lista nie mówi o limicie (odmowa jest wtedy o statusie)', () => {
      const f = plainFirm();
      f.storeLimit = 3;
      expect(textOf(list(f))).not.toContain('Centrala zgodzi się');
    });
  });

  it('w rankingu mapę widać, pasek mówi tekst rankingowy, a wynajem jest odrzucony', () => {
    const f = plainFirm();
    f.ranked = true;
    firm.value = { f, v: 1 };
    const row = rowsOf(f)[0]!;
    selectedLot.value = row.lotId;
    const tree = CityPanel({ game: fakeGame() }) as Vnode;
    expect(walk(tree).some((v) => v.type === LotList)).toBe(true);
    const bartree = bar(f);
    expect(textOf(byTut(bartree, 'city-status'))).toContain(refusalText('ranked'));
    const c = card(f, row.lotId);
    expect(buttonLabelled(c, 'Biorę lokal').props.disabled).toBe(true);
    expect(textOf(c)).toContain(refusalText('ranked'));
  });
});

describe('angielski', () => {
  it('adres: numer przed ulicą i „St.”, ulica zostaje po polsku', () => {
    lang.value = 'en';
    expect(addressText('Ogrodowa', 12)).toBe('12 Ogrodowa St.');
  });

  it('nazwy dzielnic, formatów, stanów, poziomów i źródeł ruchu nie mają polskich liter', () => {
    lang.value = 'en';
    const texts: string[] = [];
    for (const d of ['osiedle', 'srodmiescie', 'dworzec', 'biurowce', 'park'] as const) texts.push(districtName(d));
    for (const kind of ['blok', 'kamienica', 'pawilon'] as const) for (const corner of [false, true]) for (const d of ['osiedle', 'biurowce'] as const) texts.push(lotKindName(kind, corner, d));
    for (const s of ['zajety', 'wolny', 'konkurencja', 'twoj', 'obok', 'budowa', 'po-traszce'] as const) texts.push(lotStateName(s));
    for (const l of ['niskie', 'srednie', 'wysokie'] as const) texts.push(levelText(l), levelText(l, true));
    for (const k of ['przystanek', 'szkola', 'uczelnia', 'biurowiec', 'dworzec', 'osiedle'] as const) texts.push(sourceText(k));
    texts.push(progressText({ kind: 'granted' }), progressText({ kind: 'ranked' }), progressText({ kind: 'missing', profitMonthsNeeded: 2, trust: 65, trustNeeded: 75 }));
    expect(texts.every((x) => x.length > 0)).toBe(true);
    expect(texts.filter((x) => PL_CHARS.test(x))).toEqual([]);
    expect(districtName('osiedle')).toBe('Estate');
    expect(progressText({ kind: 'missing', profitMonthsNeeded: 1, trust: 68, trustNeeded: 75 })).toBe('1 more month in profit · trust 68/75');
  });

  it('lokal obok nazywa remont tak jak zakładka Ulepszenia: „Refit: take over the unit next door”', () => {
    lang.value = 'en';
    for (const seed of [SEED, 'a', 'b', 'c', 'd', 'e']) {
      const f = partnerFirm(seed);
      if (f.city.neighbourLotId === null) continue;
      const text = textOf(card(f, f.city.neighbourLotId));
      expect(text).toContain(`“${EN_REMONTS[1]}”`);
      expect(text).not.toContain('„');
      return;
    }
    throw new Error('żaden z seedów testu nie ma lokalu obok');
  });

  it('karta po angielsku nie ma polskich liter poza nazwami własnymi (ulica) i „zł”', () => {
    lang.value = 'en';
    const f = partnerFirm();
    const row = rowFor(f, 'dworzec');
    const text = textOf(card(f, row.lotId)).replace(row.street, '').replace(/zł/g, '');
    expect(text.match(PL_CHARS)).toBeNull();
    expect(text).toContain('theft: high, you will see it at the stocktake');
  });
});
