import { useMemo } from 'react';
import type { DateChoice } from '../../ui/DateRow';
import { addDays, type DateRange, daysIn, parseDay } from '../../ui/dates';
import { useUrlParam } from '../../useUrlParam';
import { useBusinessDate } from './finance/businessDay';
import {
  comparedRange,
  type CompareMode,
  customRange,
  type Period,
  periodRange,
  type UnevenDays,
  unevenDays,
} from './periods';

/** The address-bar words (#1122, #1373); anything else is nobody's choice, nothing compared. */
export const PERIOD_WORDS = {
  day: 'dia',
  week: 'semana',
  'last-week': 'semana-pasada',
  month: 'mes',
  'last-month': 'mes-pasado',
  year: 'anio',
  custom: 'fechas',
} as const;
type Word = (typeof PERIOD_WORDS)[Period];
const parsePeriod = (raw: string): Word | null =>
  Object.values(PERIOD_WORDS).find((w) => w === raw) ?? null;
const MODE_WORDS = { previous: 'anterior', year: 'anio', custom: 'otras' } as const;
type ModeWord = (typeof MODE_WORDS)[CompareMode];
const parseMode = (raw: string): ModeWord | '' =>
  Object.values(MODE_WORDS).find((w) => w === raw) ?? '';

type Shortcut = Exclude<Period, 'custom'>;
type ModeShortcut = Exclude<CompareMode, 'custom'>;
const options = <V extends string>(labels: Record<V, string>) =>
  (Object.keys(labels) as V[]).map((value) => ({ value, label: labels[value] }));
const PERIODS = options<Shortcut>({
  day: 'Hoy',
  week: 'Esta semana',
  'last-week': 'Semana pasada',
  month: 'Este mes',
  'last-month': 'Mes pasado',
  year: 'Este año',
});
const MODES = options<ModeShortcut>({ previous: 'Periodo anterior', year: 'Año pasado' });

export interface PageDates {
  /** The business date now: the last one that can be chosen. */
  today: string;
  period: Period;
  range: DateRange;
  /** What it is compared with; null while nothing was asked for. */
  mode: CompareMode | null;
  /** Its dates; with nothing compared, the ones "Comparar" starts with. */
  compared: DateRange;
  /** The days of each one, when their difference has to be per day. */
  uneven: UnevenDays | null;
  /** The `period` and `compare` of the page's `DateRow`. */
  row: {
    period: DateChoice<Shortcut>;
    compare: DateChoice<ModeShortcut> & { on: boolean; onToggle: (on: boolean) => void };
  };
}

/**
 * The dates of a page of the business, one rule for Finanzas and Reportes (#2062): a period, and
 * the one it is compared with. They live in the address bar
 * (`?periodo=fechas&desde=…&hasta=…&comparar=otras&contra=…&contrahasta=…`), so reload,
 * back/forward, a shared link and the other page keep them. With no choice in the address it is
 * this week, or the last 7 days for a page that opens on them (`atFirst`).
 */
export function useDates(atFirst: 'week' | 'last-7' = 'week'): PageDates {
  const [word, setWord] = useUrlParam<Word | ''>('periodo', parsePeriod, '');
  const [fromRaw, setFrom] = useUrlParam('desde', parseDay, '');
  const [toRaw, setTo] = useUrlParam('hasta', parseDay, '');
  const [modeWord, setModeWord] = useUrlParam<ModeWord | ''>('comparar', parseMode, '');
  const [otherFrom, setOtherFrom] = useUrlParam('contra', parseDay, '');
  const [otherTo, setOtherTo] = useUrlParam('contrahasta', parseDay, '');
  const today = useBusinessDate();
  const asked =
    (Object.keys(PERIOD_WORDS) as Period[]).find((p) => PERIOD_WORDS[p] === word) ??
    ('week' as const);
  const lastSeven =
    word === '' && atFirst === 'last-7' ? { start: addDays(today, -6), end: today } : null;
  const chosen = asked === 'custom' ? customRange(fromRaw, toRaw, today) : lastSeven;
  // chosen dates that do not hold up are this week
  const period: Period = chosen !== null ? 'custom' : asked === 'custom' ? 'week' : asked;
  const [start, end] = (() => {
    const r = period === 'custom' ? chosen : periodRange(period, today);
    return [r?.start ?? today, r?.end ?? today];
  })();
  const range = useMemo(() => ({ start, end }), [start, end]);
  const askedMode =
    (Object.keys(MODE_WORDS) as CompareMode[]).find((m) => MODE_WORDS[m] === modeWord) ?? null;
  // an old link says only where the other dates start: they last the same
  const other =
    askedMode === 'custom' && otherFrom !== ''
      ? customRange(otherFrom, otherTo || addDays(otherFrom, daysIn(range) - 1), today)
      : null;
  const mode = askedMode === 'custom' && other === null ? null : askedMode;
  const compared = other ?? comparedRange(range, mode === 'year' ? 'year' : 'previous');
  const pickPeriod = (next: Period, r: DateRange | null = null) => {
    setWord(PERIOD_WORDS[next]);
    setFrom(r?.start ?? '');
    setTo(r?.end ?? '');
  };
  const compareWith = (next: CompareMode | null, r: DateRange | null = null) => {
    setModeWord(next === null ? '' : MODE_WORDS[next]);
    setOtherFrom(r?.start ?? '');
    setOtherTo(r?.end ?? '');
  };
  return {
    today,
    period,
    range,
    mode,
    compared,
    uneven: unevenDays(range, compared),
    row: {
      period: {
        value: period,
        shortcuts: PERIODS,
        range,
        onPick: (next) => {
          pickPeriod(next, next === 'custom' ? range : null);
        },
        onRange: (r) => {
          pickPeriod('custom', r);
        },
      },
      compare: {
        on: mode !== null,
        onToggle: (on) => {
          compareWith(on ? 'previous' : null);
        },
        value: mode ?? 'previous',
        shortcuts: MODES,
        range: compared,
        onPick: (next) => {
          compareWith(next, next === 'custom' ? compared : null);
        },
        onRange: (r) => {
          compareWith('custom', r);
        },
      },
    },
  };
}
