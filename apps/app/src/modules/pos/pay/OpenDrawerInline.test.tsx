import { centavos } from '@tamal/api-client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { S } from '../../../strings';
import { DrawerClosedChip } from '../../../shell/DrawerClosedChip';
import { EarlyCashNote } from '../cash/EarlyCash';
import { drawerAsk, OpenDrawerInline } from './OpenDrawerInline';

/**
 * #1954 (proposed, recommended default "caja-cerrada", waiter loop r83): a fresh tablet's
 * cashier is told her drawer is not open on Mesas ("Caja cerrada · Abrir turno"), is offered
 * the shift inside Cobrar when she charges cash, and Caja no longer says the shift is needed to
 * charge (it is not, with another drawer open) but tells the cash she took before opening.
 */
const text = (markup: string) => markup.replace(/<[^>]+>/g, '');
const ELSEWHERE = { mine: false, other: { shiftId: 's1', name: 'Beto' } };
const NOWHERE = { mine: false, other: null };
const noop = () => Promise.resolve();

describe('the status chip (#1954)', () => {
  it('reads "Caja cerrada · Abrir turno" as a button, and nothing when not shown', () => {
    const markup = renderToStaticMarkup(<DrawerClosedChip shown onOpen={() => undefined} />);
    expect(text(markup)).toBe('Caja cerrada · Abrir turno');
    expect(markup).toContain('<button');
    expect(markup).toContain('data-testid="drawer-closed"');
    expect(renderToStaticMarkup(<DrawerClosedChip shown={false} onOpen={() => undefined} />)).toBe(
      '',
    );
  });
});

describe('Cobrar in cash with this drawer closed (#1954)', () => {
  it('asks only who may open a shift, only while this tablet has none, and for cash unless none is open', () => {
    expect(drawerAsk(ELSEWHERE, true, true)).toBe('elsewhere');
    expect(drawerAsk(NOWHERE, true, true)).toBe('nowhere');
    expect(drawerAsk(ELSEWHERE, true, false)).toBe('none'); // card, transfer, other, an app
    expect(drawerAsk(NOWHERE, true, false)).toBe('nowhere'); // no shift to name: no method goes
    expect(drawerAsk(NOWHERE, false, true)).toBe('none');
    expect(drawerAsk(ELSEWHERE, false, true)).toBe('none'); // a waiter who collects
    expect(drawerAsk({ mine: true, other: null }, true, true)).toBe('none');
    expect(drawerAsk(null, true, true)).toBe('none');
  });

  it('with another drawer open, says where the cash counts and offers "Abrir turno"', () => {
    const markup = renderToStaticMarkup(
      <OpenDrawerInline state={ELSEWHERE} ask="elsewhere" onOpen={noop} />,
    );
    expect(text(markup)).toBe(
      'Caja cerrada. Si cobras así, el efectivo cuenta en la caja de Beto.Abrir turno',
    );
    expect(markup).not.toContain('Fondo de caja'); // one tap opens the float, kept short
  });

  it('says the cash already taken before the float is counted', () => {
    const markup = renderToStaticMarkup(
      <OpenDrawerInline state={NOWHERE} ask="nowhere" onOpen={noop} early={<b>antes</b>} />,
    );
    expect(markup.indexOf('antes')).toBeLessThan(markup.indexOf('Fondo de caja'));
  });

  it('with no drawer open anywhere, asks the float at once', () => {
    const markup = renderToStaticMarkup(
      <OpenDrawerInline state={NOWHERE} ask="nowhere" onOpen={noop} />,
    );
    expect(text(markup)).toContain('Caja cerrada. Abre el turno para cobrar.');
    expect(text(markup)).toContain('Fondo de caja');
    expect(markup).toContain('type="button"'); // never the pay form's submit
  });

  it('shows nothing when not asked', () => {
    expect(renderToStaticMarkup(<OpenDrawerInline state={null} ask="none" onOpen={noop} />)).toBe(
      '',
    );
  });
});

describe('Caja with this drawer closed (#1954)', () => {
  it('no longer says the shift is needed to start charging', () => {
    expect(S.pos.cash.noShiftBody).toBe(
      'Cuenta el efectivo que dejas en el cajón y ábrelo para llevar el corte de hoy.',
    );
  });

  it('tells the cash taken before opening and whose drawer counts it', () => {
    const markup = renderToStaticMarkup(
      <EarlyCashNote
        rows={[{ shiftId: 's1', openedBy: 'beto', amount: centavos(8500) }]}
        names={new Map([['beto', 'Beto']])}
      />,
    );
    expect(text(markup)).toBe(
      'Efectivo cobrado antes de abrir caja · $85.00 Lo cuenta el corte de Beto, no el de esta caja.',
    );
    expect(renderToStaticMarkup(<EarlyCashNote rows={[]} names={new Map()} />)).toBe('');
  });
});
