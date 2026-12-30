import {
  type Allergen,
  centavos,
  type Centavos,
  decimal,
  isApiError,
  type MenuItem,
  type MenuItemCreate,
  type MenuItemUpdate,
} from '@tamal/api-client';
import { fold } from '../pos/order/dishInfo';
import { isSoldOut } from './soldOutView';

/**
 * The menu editor's rules, with no screen in them: pesos to centavos (never through a float),
 * what a form may send, and what "Duplicar" copies. The wire carries integer centavos
 * (docs/tamal/03-api-contract.md, section 1).
 */

export const MAX_NAME = 120;
export const COPY_SUFFIX = ' (copia)';

const PESOS = /^(\d+|\d{1,3}(?:,\d{3})+)?(?:\.(\d{1,2}))?$/;

/** "85", "85.5", "$1,250.05" into whole centavos; null for anything else. */
export function pesosToCents(text: string): Centavos | null {
  const clean = text.replace(/\s/g, '').replace(/^\$/, '');
  const match = PESOS.exec(clean);
  if (match === null || clean === '') return null;
  const whole = (match[1] ?? '0').replace(/,/g, '');
  const cents = Number(whole) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  return Number.isSafeInteger(cents) && Number.isSafeInteger(Number(whole))
    ? centavos(cents)
    : null;
}

/** Centavos as pesos for the screen: "$1,250.05". Integer arithmetic only. */
export function formatCents(value: number): string {
  const whole = Math.floor(value / 100);
  const rest = String(value - whole * 100).padStart(2, '0');
  return `$${whole.toLocaleString('en-US')}.${rest}`;
}

/** The price as a person types it: "28.00" (an input's value). */
export function centsToPesos(value: number): string {
  const whole = Math.floor(value / 100);
  return `${String(whole)}.${String(value - whole * 100).padStart(2, '0')}`;
}

export interface ItemForm {
  name: string;
  categoryId: string;
  /** Pesos, as typed. */
  price: string;
  /** The modifier groups the dish asks, in the order they are asked. Left out: not touched. */
  groupIds?: readonly string[];
  /** A tax rate as a decimal string ("0.16"); "" = the restaurant's own. Left out: not touched. */
  taxRate?: string;
  /** A station's id; "" = no station. Left out: not touched. */
  stationId?: string;
  /** An open-price dish's own floor in pesos, as typed (#750); "" = none. Left out: not touched. */
  minPrice?: string;
  /** #1544: what the dish has, as typed; "" = none. Left out: not touched. */
  description?: string;
  /** #1544: the allergens marked. None marked: the restaurant has not said. Left out: not touched. */
  allergens?: readonly Allergen[];
}

export const MAX_DESCRIPTION = 240;

/** The contract's order of the allergens (`tamal_contracts.catalog.Allergen`). */
export const ALLERGENS: readonly Allergen[] = [
  'peanut',
  'tree_nuts',
  'milk',
  'egg',
  'gluten',
  'soy',
  'fish',
  'shellfish',
  'sesame',
  'mustard',
  'celery',
  'sulfites',
];

/** Once each, in the contract's order: what the server stores, so equal sets compare equal. A
 * value this app does not know (a newer server's) is kept, after the known ones, so saving the
 * dish never deletes an allergen the owner cannot see as a tick here. */
export function inOrder(list: readonly Allergen[]): Allergen[] {
  const unknown = [...new Set(list.filter((a) => !ALLERGENS.includes(a)))];
  return [...ALLERGENS.filter((a) => list.includes(a)), ...unknown];
}

/** A rate without trailing zeros, as a string: "0.1600" is "0.16", "0.0000" is "0". */
export function normRate(rate: string): string {
  const [whole = '0', frac = ''] = rate.trim().split('.');
  const kept = frac.replace(/0+$/, '');
  return kept === '' ? whole : `${whole}.${kept}`;
}

/** A rate in percent points, moving the decimal point (no float): "0.075" is "7.5". */
export function ratePercent(rate: string): string {
  const [whole = '0', frac = ''] = normRate(rate).split('.');
  const digits = frac.padEnd(2, '0');
  const int = `${whole}${digits.slice(0, 2)}`.replace(/^0+(?=\d)/, '');
  return normRate(`${int}.${digits.slice(2)}`);
}

export interface TaxChoice {
  /** The rate to send; "" = the restaurant's own. */
  value: string;
  /** Only for a rate that is not one of the usual three: its percent, for the label. */
  percent?: string;
}

const USUAL_RATES = ['0.16', '0.08', '0'] as const;

/** What the tax select offers: the restaurant's own, the three usual rates, and the dish's own
 * rate when it is none of them (so opening and saving never changes it). */
export function taxChoices(current: string | null): TaxChoice[] {
  const choices: TaxChoice[] = [{ value: '' }, ...USUAL_RATES.map((value) => ({ value }))];
  if (current !== null && !(USUAL_RATES as readonly string[]).includes(normRate(current))) {
    choices.push({ value: normRate(current), percent: ratePercent(current) });
  }
  return choices;
}

export interface ItemErrors {
  name?: true;
  /** Another dish of the menu has this name. */
  nameTaken?: true;
  category?: true;
  price?: true;
  minPrice?: true;
  description?: true;
}

export function validateItem(form: ItemForm): ItemErrors {
  const name = form.name.trim();
  const errors: ItemErrors = {};
  if (name === '' || name.length > MAX_NAME) errors.name = true;
  if ((form.description ?? '').trim().length > MAX_DESCRIPTION) errors.description = true;
  if (form.categoryId === '') errors.category = true;
  if (pesosToCents(form.price) === null) errors.price = true;
  if (form.minPrice !== undefined && form.minPrice.trim() !== '') {
    const floor = pesosToCents(form.minPrice);
    if (floor === null || floor < 1) errors.minPrice = true;
  }
  return errors;
}

/** Another dish already has this name, whatever its accents and capitals. A dish that keeps its
 * own name is never stopped by a repeat that was there before. */
export function nameTaken(
  name: string,
  dish: MenuItem | null,
  menu: readonly Pick<MenuItem, 'id' | 'name'>[],
): boolean {
  const plain = fold(name).trim();
  if (dish !== null && fold(dish.name).trim() === plain) return false;
  return menu.some((m) => m.id !== dish?.id && fold(m.name).trim() === plain);
}

/**
 * What `POST /v1/menu/items` needs: a name, a category and a price. Call after `validateItem`.
 * `source` is the dish it is a copy of: what the form does not show comes from there. The SKU,
 * the kitchen's short name (tickets print it instead of the name), the sold-out mark and the
 * recipe stay behind: they are that one dish's.
 */
export function createBody(
  form: ItemForm,
  locationId: string | null = null,
  source: MenuItem | null = null,
): MenuItemCreate {
  const said = (form.description ?? '').trim();
  const floor = pesosToCents(form.minPrice ?? '');
  return {
    ...(source === null
      ? {}
      : {
          kind: source.kind,
          sort_order: source.sort_order ?? 0,
          open_price: source.open_price ?? false,
          sold_by_weight: source.sold_by_weight ?? false,
          ...(source.min_weight_kg != null ? { min_weight_kg: source.min_weight_kg } : {}),
          // the form shows the rate only with one location in sight
          ...(form.taxRate === undefined ? { tax_rate: source.tax_rate } : {}),
        }),
    // Only for an account limited to one location: the dish is that location's own.
    ...(locationId === null ? {} : { location_id: locationId }),
    name: form.name.trim(),
    category_id: form.categoryId,
    price: pesosToCents(form.price) ?? centavos(0),
    ...(form.groupIds !== undefined && form.groupIds.length > 0
      ? { modifier_group_ids: [...form.groupIds] }
      : {}),
    ...(form.taxRate !== undefined && form.taxRate !== ''
      ? { tax_rate: decimal(normRate(form.taxRate)) }
      : {}),
    // `location_id` makes the dish belong to that location alone: the form sends it only after
    // the server refused a dish for every location (TM-743).
    ...(form.stationId !== undefined && form.stationId !== ''
      ? { station_id: form.stationId }
      : {}),
    ...(said === '' ? {} : { description: said }),
    ...(form.allergens !== undefined && form.allergens.length > 0
      ? { allergens: inOrder(form.allergens) }
      : {}),
    ...(floor === null ? {} : { min_price: floor }),
  };
}

/** The form as it starts for an item: what a person sees before typing. */
export function formOf(item: MenuItem): ItemForm {
  return {
    name: item.name,
    categoryId: item.category_id,
    price: centsToPesos(item.price),
    groupIds: item.modifier_group_ids ?? [],
    taxRate: normRate(item.tax_rate),
    stationId: item.station_id ?? '',
    minPrice: item.min_price != null ? centsToPesos(item.min_price) : '',
    description: item.description ?? '',
    allergens: inOrder(item.allergens ?? []),
  };
}

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((x, n) => x === b[n]);

/**
 * Someone else saved the item first: the form keeps what this person changed and takes the new
 * value of every field they did not touch, so saving again never writes the old value back.
 */
export function mergeFresh(read: MenuItem, fresh: MenuItem, typed: ItemForm): ItemForm {
  const was = formOf(read);
  const now = formOf(fresh);
  /** Typed again as it was ("45" over "45.00") is not a change. */
  const same = (field: keyof ItemForm) => kept(typed, field) === kept(was, field);
  return {
    name: same('name') ? now.name : typed.name,
    categoryId: typed.categoryId === was.categoryId ? now.categoryId : typed.categoryId,
    price: same('price') ? now.price : typed.price,
    ...(typed.groupIds === undefined
      ? {}
      : {
          groupIds: sameList(typed.groupIds, was.groupIds ?? [])
            ? (now.groupIds ?? [])
            : typed.groupIds,
        }),
    ...(typed.taxRate === undefined
      ? {}
      : { taxRate: typed.taxRate === was.taxRate ? now.taxRate : typed.taxRate }),
    ...(typed.stationId === undefined
      ? {}
      : { stationId: typed.stationId === was.stationId ? now.stationId : typed.stationId }),
    ...(typed.minPrice === undefined
      ? {}
      : { minPrice: same('minPrice') ? now.minPrice : typed.minPrice }),
    ...(typed.description === undefined
      ? {}
      : {
          description: same('description') ? now.description : typed.description,
        }),
    ...(typed.allergens === undefined
      ? {}
      : {
          allergens: sameList(inOrder(typed.allergens), was.allergens ?? [])
            ? (now.allergens ?? [])
            : typed.allergens,
        }),
  };
}

/** A field as the server would keep it, so "52.5" and "52.50" are the same price. */
function kept(form: ItemForm, field: keyof ItemForm): string {
  if (field === 'price' || field === 'minPrice') {
    return String(pesosToCents(form[field] ?? '') ?? form[field] ?? '');
  }
  if (field === 'allergens') return JSON.stringify(inOrder(form.allergens ?? []));
  const value = form[field] ?? '';
  return typeof value === 'string' ? value.trim() : JSON.stringify(value);
}

/** Field by field, whatever the order of the keys. */
export const sameForm = (a: ItemForm, b: ItemForm): boolean =>
  (Object.keys({ ...a, ...b }) as (keyof ItemForm)[]).every((f) => kept(a, f) === kept(b, f));

/** "Como el restaurante" goes out as "" and is answered as that rate. Once `sent` is known to be
 * in, a form that still says it takes the rate, or it would never equal what the server has. */
export const answered = <F extends ItemForm>(typed: F, sent: ItemForm, now: ItemForm): F =>
  typed.taxRate === '' && sent.taxRate === '' ? { ...typed, taxRate: now.taxRate } : typed;

/**
 * A save got no answer and the dish was read again. `was` is what the form started from, `sent`
 * what went out, `now` what the server has and `typed` what the form says since. A field that was
 * sent keeps what is typed, also when it was put back: the server may have the other value.
 * `stored`: that save did go in. `others`: something moved that it does not explain. `untold`:
 * "Como el restaurante" over that same rate reads the same whether it went in or not.
 * `everywhere`: the price went out for every location, and whether each of them has it.
 */
export function settleForm(
  was: ItemForm,
  sent: ItemForm,
  now: ItemForm,
  typed: ItemForm,
  everywhere?: boolean,
) {
  const form: ItemForm = { ...typed };
  let stored = false;
  let others = false;
  let untold = false;
  for (const field of Object.keys(typed) as (keyof ItemForm)[]) {
    const tried = kept(sent, field) !== kept(was, field);
    const moved = kept(now, field) !== kept(was, field);
    // "Como el restaurante" goes out as "" and comes back as that rate.
    const restaurants = field === 'taxRate' && sent.taxRate === '';
    const there =
      field === 'price' && everywhere !== undefined
        ? everywhere
        : restaurants || kept(now, field) === kept(sent, field);
    const ours = tried && there;
    if (moved && ours) stored = true;
    if (tried && restaurants && !moved) untold = true;
    if (moved && !ours) others = true;
    const untouched = !tried && kept(typed, field) === kept(was, field);
    if (untouched || (moved && ours && kept(typed, field) === kept(sent, field))) {
      Object.assign(form, { [field]: now[field] });
    }
  }
  return { form, stored, others, untold };
}

/** The same for a sold-out mark. The back office's marks name nobody: one with a name is a
 * tablet's, and it stands. `sent` is undefined when that save did not carry this mark. */
export function settleMark(mark: Mark, sent: boolean | undefined, fresh: MenuItem) {
  const moved = !sameMark(mark.seen, fresh);
  const ours =
    sent !== undefined && sent === !isSoldOut(fresh) && (sent || fresh.sold_out?.by == null);
  return moved && !ours
    ? { mark: markOf(fresh), stored: false, others: sent !== undefined || markPending(mark) }
    : { mark: { seen: fresh, available: mark.available }, stored: moved, others: false };
}

/** What changed, with the version the item was read at; null when nothing did. */
export function updateBody(
  item: MenuItem,
  form: ItemForm,
  locationId: string | null = null,
  /** With several locations: the one whose price the form shows. `item.price` is then that
   * location's price. Null: the price is the dish's, for every location (TM-820). */
  priceLocationId: string | null = null,
  /** The person typed a price for every location: send it even when it equals the one shown,
   * which with several locations is only one of them (a read with no location answers with
   * one place's price). */
  everywhere = false,
): MenuItemUpdate | null {
  const name = form.name.trim();
  const price = pesosToCents(form.price);
  const body: MenuItemUpdate = {};
  if (name !== item.name) body.name = name;
  if (form.categoryId !== item.category_id) body.category_id = form.categoryId;
  if (price !== null && (price !== item.price || everywhere)) body.price = price;
  if (form.groupIds !== undefined && !sameList(form.groupIds, item.modifier_group_ids ?? [])) {
    body.modifier_group_ids = [...form.groupIds];
  }
  if (form.taxRate !== undefined) {
    // "" is "like the restaurant": a null puts the rate back to the tenant's default.
    if (form.taxRate === '') body.tax_rate = null;
    else if (normRate(form.taxRate) !== normRate(item.tax_rate)) {
      body.tax_rate = decimal(normRate(form.taxRate));
    }
  }
  if (form.stationId !== undefined && form.stationId !== (item.station_id ?? '')) {
    body.station_id = form.stationId === '' ? null : form.stationId;
  }
  if (form.minPrice !== undefined) {
    const floor = form.minPrice.trim() === '' ? null : pesosToCents(form.minPrice);
    if (floor !== (item.min_price ?? null) && (floor !== null || form.minPrice.trim() === '')) {
      body.min_price = floor;
    }
  }
  if (form.description !== undefined) {
    // #1544: a blank description clears it (a null); the server keeps it trimmed.
    const said = form.description.trim();
    if (said !== (item.description ?? '')) body.description = said === '' ? null : said;
  }
  if (form.allergens !== undefined) {
    const marked = inOrder(form.allergens);
    if (!sameList(marked, inOrder(item.allergens ?? []))) body.allergens = marked;
  }
  if (Object.keys(body).length === 0) return null;
  // Tax and station are per location: the form shows one location's, so it writes that one's.
  const scoped = locationId !== null && ('tax_rate' in body || 'station_id' in body);
  const priced = priceLocationId !== null && 'price' in body;
  const where = scoped ? locationId : priced ? priceLocationId : null;
  return { ...body, ...(where === null ? {} : { location_id: where }), version: item.version };
}

/** "Agotado" at one location (or back on sale): the one field of the mark and where it is for. */
export function availabilityBody(
  item: MenuItem,
  available: boolean,
  locationId: string | null,
): MenuItemUpdate {
  return {
    is_available: available,
    ...(locationId === null ? {} : { location_id: locationId }),
    version: item.version,
  };
}

/** What a person sees of a dish's sold-out mark at a location, and what they want it to be. */
export interface Mark {
  /** The dish as that location had it when it was read. */
  seen: MenuItem;
  available: boolean;
}

export const markOf = (seen: MenuItem): Mark => ({ seen, available: !isSoldOut(seen) });

/** The person changed it and it is not saved yet. */
export const markPending = (mark: Mark): boolean => mark.available === isSoldOut(mark.seen);

/** The same mark, not only the same answer: put back and sold out again is another one. */
export function sameMark(a: MenuItem, b: MenuItem): boolean {
  return (
    isSoldOut(a) === isSoldOut(b) &&
    (a.sold_out?.since ?? null) === (b.sold_out?.since ?? null) &&
    (a.sold_out?.ends_at ?? null) === (b.sold_out?.ends_at ?? null) &&
    (a.sold_out?.by ?? null) === (b.sold_out?.by ?? null)
  );
}

/** Read again: a mark someone else made meanwhile stands over the one not saved yet. */
export const mergeMark = (mark: Mark, fresh: MenuItem): Mark =>
  sameMark(mark.seen, fresh) ? { seen: fresh, available: mark.available } : markOf(fresh);

/** What to do after the server refused a dish for every location (403): nothing for an account
 * that sees every location, a retry for its one location, or ask which of several (`POST
 * /v1/menu/items` takes one `location_id`, not a list; TM-765). */
export type DishRefusal =
  { k: 'none' } | { k: 'choose' } | { k: 'retry'; place: { id: string; name: string } };

export function afterDishRefusal(
  allLocations: boolean,
  seen: readonly { id: string; name: string }[],
): DishRefusal {
  const [only, ...rest] = seen;
  if (allLocations || only === undefined) return { k: 'none' };
  return rest.length === 0 ? { k: 'retry', place: only } : { k: 'choose' };
}

/** The name a copy starts with, within the limit. A cut never leaves half an emoji. */
export const copyName = (name: string): string =>
  `${name.slice(0, MAX_NAME - COPY_SUFFIX.length).replace(/[\uD800-\uDBFF]$/, '')}${COPY_SUFFIX}`;

/** It may be stored: nothing came back, it cannot be read, or a proxy answered for the server. */
export const noAnswer = (error: unknown) =>
  !isApiError(error) || error.unreachable || error.status >= 500 || error.code === 'bad_response';
