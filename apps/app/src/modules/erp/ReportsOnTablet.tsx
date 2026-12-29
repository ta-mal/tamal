import { S } from '../../strings';

/**
 * #1859 (proposed, recommended default "mas-vendido"; waiter loop r59): what Reportes shows on a
 * PIN tablet instead of "Esta pantalla todavía no existe": where the full reports will be, and
 * one tap to what the tablet already answers (Ventas de hoy). `onToday` is undefined for whoever
 * cannot open Ventas de hoy: then only the sentence.
 */
// TODO: #1859 point at the real address once Tamal web's Reportes exists.
export function ReportsOnTablet({ onToday }: { onToday: (() => void) | undefined }) {
  return (
    <div className="reports-on-tablet" data-testid="reports-on-tablet">
      <p className="hint">{S.shell.reportsOnTablet}</p>
      {onToday !== undefined && (
        <>
          <p>{S.shell.reportsToday}</p>
          <button type="button" className="btn btn-primary" onClick={onToday}>
            {S.shell.reportsOpenToday}
          </button>
        </>
      )}
    </div>
  );
}
