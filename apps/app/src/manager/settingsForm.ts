import {
  decimal,
  type ReasonOption,
  type TenantSettings,
  type TenantSettingsUpdate,
} from '@tamal/api-client';

/** The contract's limits (03-api-contract.md, "The restaurant's settings"). */
export const MAX_TIPS = 10;
export const MAX_REASONS = 50;
export const MAX_LABEL = 120;

/**
 * "10, 15 20" to ['10', '15', '20'] (percent points). Null when the words aren't 1 to 10
 * percentages from 0 to 100 with at most 4 decimals. Repeats are dropped.
 */
export function parseTips(text: string): string[] | null {
  const words = text.split(/[\s,]+/).filter((w) => w !== '');
  if (words.length === 0) return null;
  const tips: string[] = [];
  for (const word of words) {
    if (!/^\d{1,3}(\.\d{1,4})?$/.test(word)) return null;
    const n = Number(word);
    if (n < 0 || n > 100) return null;
    const written = String(n);
    if (!tips.includes(written)) tips.push(written);
  }
  return tips.length > MAX_TIPS ? null : tips;
}

/** A new reason's code from its label: lowercase letters, digits and `_`, never one taken. */
export function reasonCode(label: string, taken: readonly string[]): string {
  const base =
    label
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 50) || 'motivo';
  if (!taken.includes(base)) return base;
  for (let n = 2; ; n += 1) {
    const code = `${base}_${n}`;
    if (!taken.includes(code)) return code;
  }
}

/**
 * The rows of a list as the manager left them: blank ones dropped, labels trimmed, and a row
 * with no code yet (a new one) gets its own. A saved reason keeps its code when renamed.
 */
export function cleanReasons(rows: readonly ReasonOption[]): ReasonOption[] {
  const kept = rows
    .map((r) => ({ code: r.code, label_es: r.label_es.trim() }))
    .filter((r) => r.label_es !== '');
  const taken = kept.map((r) => r.code).filter((c) => c !== '');
  return kept.map((r) => {
    if (r.code !== '') return r;
    const code = reasonCode(r.label_es, taken);
    taken.push(code);
    return { code, label_es: r.label_es };
  });
}

export interface SettingsForm {
  rate: string;
  tips: string[];
  voidReasons: ReasonOption[];
  discountReasons: ReasonOption[];
}

/**
 * What the form sends: the whole document, so a restaurant that never saved its settings has
 * them saved (contract: the first PATCH saves everything), with the version it was read at.
 */
export function updateFrom(current: TenantSettings, form: SettingsForm): TenantSettingsUpdate {
  return {
    default_tax_rate: decimal(form.rate),
    tip_presets_pct: form.tips.map((t) => decimal(t)),
    void_reasons: form.voidReasons,
    discount_reasons: form.discountReasons,
    cash_movement_reasons: current.cash_movement_reasons,
    waste_reasons: current.waste_reasons,
    version: current.version,
  };
}

/**
 * Whether the settings moved on only by the colours of the charts, which are saved beside this form
 * and are not in what it sends: saving it over them undoes nothing.
 */
export function onlyRecolored(was: TenantSettings, now: TenantSettings): boolean {
  const rest = (s: TenantSettings) => JSON.stringify({ ...s, chart_colors: null, version: 0 });
  return now.version !== was.version && rest(was) === rest(now);
}

/** The form as it is typed. */
export interface TypedSettings {
  rate: string;
  tips: string;
  voids: ReasonOption[];
  discounts: ReasonOption[];
}

export const typedFrom = (s: TenantSettings): TypedSettings => ({
  rate: s.default_tax_rate,
  tips: s.tip_presets_pct.join(', '),
  voids: s.void_reasons,
  discounts: s.discount_reasons,
});

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** What of a field would be saved: a reason added and left blank, or a space, is not a change. */
function meant(typed: TypedSettings, k: keyof TypedSettings): unknown {
  const value = typed[k];
  if (typeof value === 'string') return k === 'tips' ? (parseTips(value) ?? value) : value;
  return value
    .map((r) => [r.code, r.label_es.trim()])
    .filter(([code, label]) => code !== '' || label !== '');
}

export const sameTyped = (a: TypedSettings, b: TypedSettings): boolean =>
  (Object.keys(a) as (keyof TypedSettings)[]).every((k) => same(meant(a, k), meant(b, k)));

/**
 * The settings moved on (`now`) from the ones the form opened with (`was`): what was typed stays,
 * the rest is what the server has. `both`: what changed on the two sides, to something else.
 */
export function mergeTyped(
  was: TypedSettings,
  typed: TypedSettings,
  now: TypedSettings,
): { form: TypedSettings; both: (keyof TypedSettings)[] } {
  const mine = (k: keyof TypedSettings) => !same(meant(typed, k), meant(was, k));
  return {
    form: {
      rate: mine('rate') ? typed.rate : now.rate,
      tips: mine('tips') ? typed.tips : now.tips,
      voids: mine('voids') ? typed.voids : now.voids,
      discounts: mine('discounts') ? typed.discounts : now.discounts,
    },
    both: (Object.keys(was) as (keyof TypedSettings)[]).filter(
      (k) =>
        mine(k) && !same(meant(now, k), meant(was, k)) && !same(meant(now, k), meant(typed, k)),
    ),
  };
}

/** What the form would send is what the server has. */
export function isStored(now: TenantSettings, form: SettingsForm): boolean {
  const list = (rows: readonly ReasonOption[]) => rows.map((r) => [r.code, r.label_es]);
  return same(
    [
      Number(now.default_tax_rate),
      now.tip_presets_pct.map(Number),
      list(now.void_reasons),
      list(now.discount_reasons),
    ],
    [Number(form.rate), form.tips.map(Number), list(form.voidReasons), list(form.discountReasons)],
  );
}
