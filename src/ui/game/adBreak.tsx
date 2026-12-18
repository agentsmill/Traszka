import { t } from '@/i18n';
import { adBreak } from '../state';

/**
 * Zasłona na czas przerwy reklamowej (`ui.adBreak`, ustawia ją `createAdBreaks` z `src/platform`): leży nad całą grą i łapie
 * stuknięcia, żeby od prośby o reklamę do jej końca nic w grze nie dało się kliknąć (wymóg portalu). Reklamę rysuje portal nad grą;
 * zasłona mówi tylko, dlaczego sklep stoi. Pojawia się z małym opóźnieniem (CSS), więc prośba, na którą portal od razu odpowie
 * „za wcześnie”, nie mignie graczowi przed oczami.
 */
export function AdBreakCurtain() {
  const kind = adBreak.value;
  if (!kind) return null;
  return (
    <div class="tt-adbreak" role="status" aria-live="polite">
      <div class="tt-adbreak-card">
        <b>{t`Komunikat Centrali`}</b>
        <p>{kind === 'rewarded' ? t`Trwa szkolenie. Sklep czeka na Ciebie.` : t`Przerwa sponsorowana. Sklep czeka, czas stoi.`}</p>
      </div>
    </div>
  );
}
