import {
  centavos,
  type Centavos,
  type MenuItem,
  type MenuItemCreate,
  type MenuItemUpdate,
} from '@tamal/api-client';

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
}

export interface ItemErrors {
  name?: true;
  category?: true;
  price?: true;
}

export function validateItem(form: ItemForm): ItemErrors {
  const name = form.name.trim();
  const errors: ItemErrors = {};
  if (name === '' || name.length > MAX_NAME) errors.name = true;
  if (form.categoryId === '') errors.category = true;
  if (pesosToCents(form.price) === null) errors.price = true;
  return errors;
}

/** What `POST /v1/menu/items` needs: a name, a category and a price. Call after `validateItem`. */
export function createBody(form: ItemForm): MenuItemCreate {
  return {
    name: form.name.trim(),
    category_id: form.categoryId,
    price: pesosToCents(form.price) ?? centavos(0),
    ...(form.groupIds !== undefined && form.groupIds.length > 0
      ? { modifier_group_ids: [...form.groupIds] }
      : {}),
  };
}

/** The form as it starts for an item: what a person sees before typing. */
export function formOf(item: MenuItem): ItemForm {
  return {
    name: item.name,
    categoryId: item.category_id,
    price: centsToPesos(item.price),
    groupIds: item.modifier_group_ids ?? [],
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
  return {
    name: typed.name === was.name ? now.name : typed.name,
    categoryId: typed.categoryId === was.categoryId ? now.categoryId : typed.categoryId,
    price: typed.price === was.price ? now.price : typed.price,
    ...(typed.groupIds === undefined
      ? {}
      : {
          groupIds: sameList(typed.groupIds, was.groupIds ?? [])
            ? (now.groupIds ?? [])
            : typed.groupIds,
        }),
  };
}

/** What changed, with the version the item was read at; null when nothing did. */
export function updateBody(item: MenuItem, form: ItemForm): MenuItemUpdate | null {
  const name = form.name.trim();
  const price = pesosToCents(form.price);
  const body: MenuItemUpdate = {};
  if (name !== item.name) body.name = name;
  if (form.categoryId !== item.category_id) body.category_id = form.categoryId;
  if (price !== null && price !== item.price) body.price = price;
  if (form.groupIds !== undefined && !sameList(form.groupIds, item.modifier_group_ids ?? [])) {
    body.modifier_group_ids = [...form.groupIds];
  }
  return Object.keys(body).length === 0 ? null : { ...body, version: item.version };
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

/**
 * The form's copy of the dish after a sold-out save. The answer shows the dish as one location
 * sees it (its own price and tax), so only the new version is taken: the form's price and tax
 * stay the dish's own.
 */
export function afterAvailability(current: MenuItem, saved: MenuItem): MenuItem {
  return { ...current, version: saved.version };
}

/** A new dish like this one: same category, price, tax, station, groups and weight rules. The
 * SKU stays behind (it is unique to one dish). */
export function duplicateBody(item: MenuItem): MenuItemCreate & { name: string } {
  const room = MAX_NAME - COPY_SUFFIX.length;
  return {
    name: `${item.name.slice(0, room)}${COPY_SUFFIX}`,
    ...(item.short_name != null ? { short_name: item.short_name } : {}),
    category_id: item.category_id,
    kind: item.kind,
    price: item.price,
    tax_rate: item.tax_rate,
    ...(item.station_id != null ? { station_id: item.station_id } : {}),
    modifier_group_ids: item.modifier_group_ids ?? [],
    sort_order: item.sort_order ?? 0,
    open_price: item.open_price ?? false,
    sold_by_weight: item.sold_by_weight ?? false,
    ...(item.min_weight_kg != null ? { min_weight_kg: item.min_weight_kg } : {}),
  };
}
