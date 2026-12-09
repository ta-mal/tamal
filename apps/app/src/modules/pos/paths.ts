import { sectionPath } from '../access';
import { moduleById } from '../registry';

/** The addresses of the POS screens. An order lives under the floor: `/venta/mesas/pedido/<id>`. */

/** The last parts of an order's address, as the module's routes declare them. */
export const ORDER_ROUTE = 'pedido/:orderId';

export function floorPath(): string {
  const module = moduleById('pos');
  const floor = module.sections.find((section) => section.id === 'floor');
  if (floor === undefined) throw new Error('The POS has no floor section.');
  return sectionPath(module, floor);
}

export function orderPath(orderId: string): string {
  return `${floorPath()}/pedido/${orderId}`;
}
