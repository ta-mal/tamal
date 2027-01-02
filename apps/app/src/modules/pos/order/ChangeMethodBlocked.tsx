import type { DrawerBlock } from '../../../local/changeMethodDrawer';
import { S } from '../../../strings';
import { Sheet } from '../floor/FloorSheet';
import '../orderSheet.css';

interface Props {
  block: DrawerBlock;
  /** The title of the sheet, as the change sheet shows it. */
  title: string;
  /** Starts the existing "Reabrir cuenta" flow (its PINs unchanged); absent: no button. */
  onReopen?: (() => void) | undefined;
  onClose: () => void;
}

const T = S.pos.changeMethod;

/** What the person is told, by the drawer that took the payment. */
export function blockedText(block: DrawerBlock): string {
  switch (block.kind) {
    case 'open_elsewhere':
      return T.takenIn(block.cashier);
    case 'closed':
      return T.shiftClosed;
    case 'no_open_shift':
      return S.pos.errors.no_open_shift_change;
  }
}

/**
 * TM-2340 (proposed, recommended default, blind loop r174): "Cambiar forma de pago" on a tablet
 * that is not the drawer that took the payment. The refusal comes first and alone: no method
 * chips and no PIN pad to wait on, just where to go and "Reabrir cuenta".
 */
export function ChangeMethodBlocked({ block, title, onReopen, onClose }: Props) {
  return (
    <Sheet onClose={onClose} title={title} subtitle={T.blockedSubtitle}>
      <div className="pos-item-form pos-void" data-testid="change-method-blocked">
        <p className="pos-ticket-error" role="alert" data-testid="change-other-drawer">
          <span>{blockedText(block)}</span>
        </p>
        {onReopen !== undefined && (
          <button
            type="button"
            className="btn btn-primary btn-pos"
            data-testid="change-method-reopen"
            onClick={onReopen}
          >
            {S.pos.reopen.button}
          </button>
        )}
        <button
          type="button"
          className="btn btn-outline btn-pos"
          data-testid="change-method-close"
          onClick={onClose}
        >
          {T.close}
        </button>
      </div>
    </Sheet>
  );
}
