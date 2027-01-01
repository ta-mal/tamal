import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useMedia } from '../../../../ui/useMedia';
import { LEDGER_ES as T } from './ledgerStrings';

/** What Costos fijos, Nómina and El mes share around their sheet. */

/** The button that adds; on a phone it floats, on the page itself because the view slides. */
export function AddButton({
  label,
  disabled,
  onClick,
}: {
  label: string;
  disabled: boolean;
  onClick: () => void;
}) {
  const phone = useMedia('(max-width: 719px)');
  const button = (
    <button
      type="button"
      className="btn btn-primary expenses-new"
      disabled={disabled}
      onClick={onClick}
    >
      + {label}
    </button>
  );
  return phone ? createPortal(button, document.body) : button;
}

/** A read that failed, and its retry. */
export function ReadFailed({ text, onRetry }: { text: string; onRetry: () => void }) {
  return (
    <div className="stack">
      <p className="notice notice-error" role="alert">
        {text}
      </p>
      <button type="button" className="btn btn-outline" onClick={onRetry}>
        {T.retry}
      </button>
    </div>
  );
}

/** The names of the columns: the rows say them again where a phone has no columns. */
export function Columns({ look, names }: { look: string; names: readonly string[] }) {
  return (
    <div className={`ledger-line ledger-columns ${look}`} aria-hidden="true">
      {names.map((name) => (
        <span key={name}>{name}</span>
      ))}
    </div>
  );
}

/** The name of a row and what is under it; the whole row opens it when there is something to open. */
export function What({
  onOpen,
  children,
}: {
  onOpen?: (() => void) | undefined;
  children: ReactNode;
}) {
  return onOpen === undefined ? (
    <span className="expense-what">{children}</span>
  ) : (
    <button type="button" className="expense-what" onClick={onOpen}>
      {children}
    </button>
  );
}
