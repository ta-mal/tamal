import type { LineModifier } from '@tamal/api-client';
import { formatCentavos, S } from '../../../strings';

/**
 * An option under its dish on the order column: "Queso +$15.00", "2 × Bistec". #1905: one taken
 * twice says what both add to one dish, "2 × Pastor +$10.00".
 */
export function modifierText(modifier: LineModifier): string {
  const delta = modifier.price_delta ?? 0;
  const times = modifier.qty ?? 1;
  const name = times > 1 ? `${String(times)} × ${modifier.name}` : modifier.name;
  if (delta === 0) return name;
  const amount = formatCentavos(delta * times);
  return `${name} ${delta > 0 ? S.pos.item.extra(amount) : amount}`;
}
