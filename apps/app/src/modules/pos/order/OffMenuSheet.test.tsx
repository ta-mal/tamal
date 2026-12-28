import type { MenuItem, PosStaff, Station } from '@tamal/api-client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Authority } from '../../../pin/authority';
import { checkOffMenu, defaultStationId, offMenuChoice } from './offMenu';
import { OffMenuSheet } from './OffMenuSheet';

/** #1930 (proposed, "platillo-libre"): the sheet that rings a dish the menu does not have. */

const COCINA = { id: 'st-c', name: 'Cocina', kind: 'kitchen' } as Station;
const BARRA = { id: 'st-b', name: 'Barra', kind: 'bar' } as Station;
const FUERA = {
  id: 'd9',
  name: 'Fuera de menú',
  category_id: 'c',
  price: 100,
  open_price: true,
  off_menu: true,
  station_id: 'st-c',
} as MenuItem;
const MANAGER = { id: 'm1', display_name: 'Marisol' } as PosStaff;
const withApprover = { priceApprovers: [MANAGER] } as unknown as Authority;
const noApprover = { priceApprovers: [] } as unknown as Authority;

const base = {
  name: 'quesadillas de flor',
  priceText: '95',
  qty: 1,
  stationId: 'st-c',
  limit: 30000,
  hasApprover: true,
};

describe('what the sheet checks', () => {
  it('reads the typed price in pesos and shows qty x price on the button', () => {
    const check = checkOffMenu({ ...base, qty: 3 });
    expect(check).toMatchObject({ unit: 9500, amount: 28500, problem: null, needsManager: false });
  });

  it('errors under $1.00 and on a missing or unreadable price', () => {
    expect(checkOffMenu({ ...base, priceText: '0.50' }).problem).toBe('price_too_low');
    expect(checkOffMenu({ ...base, priceText: '' }).problem).toBe('price_required');
    expect(checkOffMenu({ ...base, priceText: 'abc' }).problem).toBe('price_invalid');
    expect(checkOffMenu({ ...base, priceText: '1' }).problem).toBeNull();
  });

  it('needs a name', () => {
    expect(checkOffMenu({ ...base, name: '   ' }).problem).toBe('name_required');
  });

  it('asks a manager only above the limit (at the limit it does not)', () => {
    expect(checkOffMenu({ ...base, priceText: '300' }).needsManager).toBe(false);
    expect(checkOffMenu({ ...base, priceText: '300.01' })).toMatchObject({
      needsManager: true,
      problem: null,
    });
  });

  it('says so when no manager can allow the price on this tablet', () => {
    expect(checkOffMenu({ ...base, priceText: '500', hasApprover: false })).toMatchObject({
      needsManager: false,
      problem: 'price_needs_manager',
    });
  });
});

describe('what the sheet hands back', () => {
  it('is the trimmed name, the price in centavos, the count and the station', () => {
    expect(
      offMenuChoice({ ...base, name: '  Quesadillas de flor ', qty: 2, stationId: 'st-b' }),
    ).toEqual({ name: 'Quesadillas de flor', unitPrice: 9500, qty: 2, stationId: 'st-b' });
  });

  it('starts at the off-menu item’s own station, else the kitchen', () => {
    expect(defaultStationId([BARRA, COCINA], FUERA)).toBe('st-c');
    expect(defaultStationId([BARRA, COCINA], { ...FUERA, station_id: null })).toBe('st-c');
    expect(defaultStationId([BARRA], { ...FUERA, station_id: null })).toBe('st-b');
    expect(defaultStationId([], FUERA)).toBeNull();
  });
});

const sheet = (authority: Authority | null = withApprover) =>
  renderToStaticMarkup(
    <OffMenuSheet
      item={FUERA}
      typed="quesadillas de flor"
      stations={[COCINA, BARRA]}
      limit={30000}
      authority={authority}
      onSubmit={() => undefined}
      onClose={() => undefined}
    />,
  );

describe('the off-menu sheet', () => {
  it('opens with the typed name, a numeric price field, one plate, and Cocina chosen', () => {
    const html = sheet();
    expect(html).toContain('value="quesadillas de flor"');
    expect(html).toMatch(/inputMode="decimal"|inputmode="decimal"/);
    expect(html).toMatch(/aria-live="polite">1</);
    expect(html).toMatch(/aria-checked="true"[^>]*>Cocina/);
    expect(html).toMatch(/aria-checked="false"[^>]*>Barra/);
    expect(html).toContain('Agregar');
  });

  it('says the limit that asks a manager, with the default $300.00', () => {
    expect(sheet()).toContain('Más de $300.00: lo autoriza un gerente con su PIN.');
  });

  it('says plainly when the tablet has no manager to allow a price above it', () => {
    expect(sheet(noApprover)).toContain('en esta tablet no hay un gerente con PIN');
  });
});
