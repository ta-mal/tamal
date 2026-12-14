import {
  centavos,
  type Centavos,
  type ModifierGroup,
  type ModifierGroupCreate,
  type ModifierGroupUpdate,
  type ModifierOptionInput,
} from '@tamal/api-client';
import { centsToPesos, formatCents, pesosToCents } from './menuForm';

/**
 * The modifier group form's rules, with no screen in them (#158): what a person types, what it
 * means, and the body the API takes. Money is typed in pesos and sent as integer centavos; an
 * option's price can be negative ("sin queso: -$5.00"), so it has its own reader.
 */

export interface OptionRow {
  /** Only for the screen: a stable key per row. */
  key: string;
  /** The option's id when it already exists. */
  id?: string;
  name: string;
  /** Pesos, as typed; may start with + or -. Empty means no extra charge. */
  price: string;
}

export interface GroupForm {
  name: string;
  /** Whole numbers, as typed. */
  min: string;
  max: string;
  options: OptionRow[];
}

export interface GroupErrors {
  name?: true;
  min?: true;
  max?: true;
  /** No option has a name. */
  options?: true;
  /** The keys of the rows with a missing name or a price that is not an amount. */
  rows?: string[];
}

const MAX_NAME = 120;
const WHOLE = /^\d{1,3}$/;

/** "15", "+15.50", "-5", "" (free) into whole centavos; null for anything else. */
export function deltaToCents(text: string): Centavos | null {
  const clean = text.trim();
  if (clean === '') return centavos(0);
  const sign = clean.startsWith('-') ? -1 : 1;
  const unsigned = clean.replace(/^[+-]/, '');
  const cents = pesosToCents(unsigned);
  return cents === null ? null : centavos(sign * cents);
}

/** What an option adds or takes off, for the list: "+$15.00", "-$2.50", "Sin costo". */
export function formatDelta(value: number): string {
  if (value === 0) return 'Sin costo';
  return `${value < 0 ? '-' : '+'}${formatCents(Math.abs(value))}`;
}

function pesosOf(value: number): string {
  return `${value < 0 ? '-' : ''}${centsToPesos(Math.abs(value))}`;
}

export function blankOption(key: string): OptionRow {
  return { key, name: '', price: '' };
}

/** The form as it starts for a group: its active options, in their order. */
export function groupFormOf(group: ModifierGroup): GroupForm {
  const active = group.options
    .filter((o) => o.is_active !== false)
    .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
  return {
    name: group.name,
    min: String(group.min_select ?? 0),
    max: String(group.max_select ?? 1),
    options: active.map((o) => ({
      key: o.id,
      id: o.id,
      name: o.name,
      price: pesosOf(o.price_delta ?? 0),
    })),
  };
}

const isBlank = (row: OptionRow) => row.name.trim() === '' && row.price.trim() === '';

/** The rows that count: a row left empty is ignored. */
function filled(form: GroupForm): OptionRow[] {
  return form.options.filter((row) => !isBlank(row));
}

export function validateGroup(form: GroupForm): GroupErrors {
  const errors: GroupErrors = {};
  const name = form.name.trim();
  if (name === '' || name.length > MAX_NAME) errors.name = true;
  const rows = filled(form);
  const bad = rows
    .filter(
      (r) =>
        r.name.trim() === '' || r.name.trim().length > MAX_NAME || deltaToCents(r.price) === null,
    )
    .map((r) => r.key);
  if (bad.length > 0) errors.rows = bad;
  const named = rows.filter((r) => r.name.trim() !== '');
  if (named.length === 0) errors.options = true;
  const max = WHOLE.test(form.max.trim()) ? Number(form.max) : null;
  const min = WHOLE.test(form.min.trim()) ? Number(form.min) : null;
  if (max === null || max < 1 || (named.length > 0 && max > named.length)) errors.max = true;
  if (min === null || (max !== null && min > max) || (named.length > 0 && min > named.length)) {
    errors.min = true;
  }
  return errors;
}

function inputOf(row: OptionRow, order: number): ModifierOptionInput {
  return {
    name: row.name.trim(),
    price_delta: deltaToCents(row.price) ?? centavos(0),
    sort_order: order,
  };
}

/** What `POST /v1/menu/modifier-groups` needs. Call after `validateGroup`. */
export function groupCreateBody(form: GroupForm): ModifierGroupCreate {
  return {
    name: form.name.trim(),
    min_select: Number(form.min),
    max_select: Number(form.max),
    options: filled(form).map((row, n) => inputOf(row, n + 1)),
  };
}

/**
 * What changed, with the version the group was read at; null when nothing did. The options go
 * as the full list (the API deactivates one left out), each existing one with its id, its
 * recipe effects as they were read and its new place.
 */
export function groupUpdateBody(group: ModifierGroup, form: GroupForm): ModifierGroupUpdate | null {
  const body: ModifierGroupUpdate = {};
  const name = form.name.trim();
  if (name !== group.name) body.name = name;
  if (Number(form.min) !== (group.min_select ?? 0)) body.min_select = Number(form.min);
  if (Number(form.max) !== (group.max_select ?? 1)) body.max_select = Number(form.max);
  const was = groupFormOf(group).options;
  const now = filled(form);
  const same =
    was.length === now.length &&
    was.every((w, n) => {
      const x = now.at(n);
      return (
        x !== undefined &&
        w.id === x.id &&
        w.name === x.name.trim() &&
        deltaToCents(w.price) === deltaToCents(x.price)
      );
    });
  if (!same) {
    const read = new Map(group.options.map((o) => [o.id, o]));
    // An option sent without its recipe effects loses them, so each goes back as it was read
    // (the real API gives them to every role that can write the catalog).
    body.options = now.map((row, n) => {
      const base = row.id === undefined ? undefined : read.get(row.id);
      return {
        ...inputOf(row, n + 1),
        ...(row.id === undefined ? {} : { id: row.id }),
        is_active: true,
        ingredient_effects: base?.ingredient_effects ?? [],
      };
    });
  }
  return Object.keys(body).length === 0 ? null : { ...body, version: group.version };
}

/** Moves a row one place up (-1) or down (+1); the same array at the ends. */
export function moveOption(rows: OptionRow[], index: number, by: -1 | 1): OptionRow[] {
  const to = index + by;
  const row = rows[index];
  if (row === undefined || to < 0 || to >= rows.length) return rows;
  const next = [...rows];
  next.splice(index, 1);
  next.splice(to, 0, row);
  return next;
}

const sameOptions = (a: OptionRow[], b: OptionRow[]) =>
  a.length === b.length &&
  a.every((r, n) => {
    const x = b.at(n);
    return x !== undefined && r.id === x.id && r.name === x.name && r.price === x.price;
  });

/**
 * Someone else saved the group first: the form keeps what this person changed and takes the new
 * value of every field they did not touch, so saving again never writes the old value back.
 */
export function mergeFreshGroup(
  read: ModifierGroup,
  fresh: ModifierGroup,
  typed: GroupForm,
): GroupForm {
  const was = groupFormOf(read);
  const now = groupFormOf(fresh);
  return {
    name: typed.name === was.name ? now.name : typed.name,
    min: typed.min === was.min ? now.min : typed.min,
    max: typed.max === was.max ? now.max : typed.max,
    options: sameOptions(typed.options, was.options) ? now.options : typed.options,
  };
}
