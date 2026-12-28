import { useKitchenClose } from '../../../local/useKitchenClose';
import { kitchenBar } from './closeStrings';
import './kitchenClose.css';

/**
 * #1837 (proposed, "ultima-llamada"): the bar on every tablet's Mesas: amber "Última llamada ·
 * cocina cierra 22:45" during the last call, red "Cocina cerrada" once closed, nothing while open.
 * No tap: it only tells the waiter. It turns red by itself at the closing time, on this tablet's
 * estimate of the server's clock.
 */
export function KitchenBar() {
  const kitchen = useKitchenClose();
  const bar = kitchenBar(kitchen.doc, kitchen.serverNowMs, kitchen.timeZone);
  if (bar === null) return null;
  return (
    <p className="pos-kitchen-bar" data-tone={bar.tone} data-testid="kitchen-bar" role="status">
      {bar.text}
    </p>
  );
}
