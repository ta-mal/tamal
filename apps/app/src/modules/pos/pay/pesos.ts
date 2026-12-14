/**
 * Pesos the cashier types, as whole centavos. Read as text, never as a float: "0.29" is 29, not
 * 28.999. At most 7 digits of pesos and 2 of centavos; anything else is not an amount (null).
 */
export function parsePesos(text: string): number | null {
  const clean = text.trim().replace(/^\$/, '');
  const match = /^(\d+|\d{1,3}(?:,\d{3})+)(?:\.(\d{1,2}))?$/.exec(clean);
  if (match === null) return null;
  const digits = (match[1] ?? '').replace(/,/g, '');
  if (digits.length > 7) return null;
  const pesos = Number(digits);
  const cents = Number((match[2] ?? '').padEnd(2, '0'));
  return pesos * 100 + cents;
}

/** Centavos as the text of an amount field: `43050` is `430.50`. */
export function pesosText(centavos: number): string {
  const pesos = Math.floor(centavos / 100);
  return `${pesos}.${String(centavos - pesos * 100).padStart(2, '0')}`;
}
