/** Business dates as plain "YYYY-MM-DD" text, worked out in UTC so the browser's zone never counts. */
export interface DateRange {
  start: string;
  end: string;
}
/** The most days one request answers (the API's limit). */
export const MAX_DAYS = 366;

const DAY = 86_400_000;
export const dateMs = (date: string): number => Date.parse(`${date}T00:00:00Z`);
export const isoDate = (at: number): string => new Date(at).toISOString().slice(0, 10);
export const addDays = (date: string, n: number): string => isoDate(dateMs(date) + n * DAY);
export const daysIn = (r: DateRange): number =>
  Math.round((dateMs(r.end) - dateMs(r.start)) / DAY) + 1;

/** A real "YYYY-MM-DD", or null. */
export function parseDay(raw: string): string | null {
  const at = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? dateMs(raw) : Number.NaN;
  return !Number.isNaN(at) && isoDate(at) === raw ? raw : null;
}

/** A whole date; a year still being typed ("0202") is not one yet. */
export const isWholeDay = (raw: string): boolean => parseDay(raw) !== null && raw >= '2000';

export type CustomError = 'missing' | 'order' | 'future' | 'long';
/** Why two chosen dates cannot be asked for; null when they can. */
export function customError(from: string, to: string, today: string): CustomError | null {
  if (!isWholeDay(from) || !isWholeDay(to)) return 'missing';
  if (from > to) return 'order';
  if (to > today) return 'future';
  return daysIn({ start: from, end: to }) > MAX_DAYS ? 'long' : null;
}
