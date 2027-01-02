import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import {
  emailProblem,
  facturaAsked,
  isGenericRfc,
  postalProblem,
  rfcProblem,
} from '../../../local/factura';
import { useOrderCommands } from '../../../local/orderStore';
import { localDb, localSync } from '../../../local/store';
import { localWrites } from '../../../local/writes';

const syncChanges = (): number => localSync.getState().changes;
/** Rendered with no tablet (a test, or a server render): nothing changes. */
const noChanges = (): number => 0;
import { Sheet } from '../floor/FloorSheet';
import { FACTURA_ES as F, TAX_REGIMES } from '../facturaStrings';
import { usePosContext } from '../PosContext';
import '../orderSheet.css';
import '../factura.css';

/**
 * #1904 (proposed, "nota-factura"): "Pide factura" on the Cuenta and Cobrado sheets. The waiter
 * types the guest's RFC and email, saved on the tablet (offline too); a manager makes the factura
 * later (Caja, `FacturasPending`). After saving, the place of the button reads "Factura pedida"
 * for that check and the data is never shown again.
 */

export interface FacturaValues {
  rfc: string;
  email: string;
  name: string;
  postal: string;
  regime: string;
}

export const NO_FACTURA_VALUES: FacturaValues = {
  rfc: '',
  email: '',
  name: '',
  postal: '',
  regime: '',
};

/** What is wrong with each field as typed (null: nothing). */
export function facturaProblems(values: FacturaValues): {
  rfc: string | null;
  email: string | null;
  postal: string | null;
} {
  return {
    rfc: rfcProblem(values.rfc),
    email: emailProblem(values.email),
    postal: postalProblem(values.postal),
  };
}

/** Guardar waits for an RFC and a correo that pass (and a postal code that does, if given). */
export function canSaveFactura(values: FacturaValues): boolean {
  const problems = facturaProblems(values);
  return problems.rfc === null && problems.email === null && problems.postal === null;
}

type Field = keyof FacturaValues;

interface FormProps {
  values: FacturaValues;
  /** The fields the waiter has left (or tried to save): only those show their problem. */
  touched: ReadonlySet<Field>;
  busy: boolean;
  /** Saved: the form is gone, the status line says so. */
  done: boolean;
  failed: boolean;
  onChange: (field: Field, value: string) => void;
  onLeave: (field: Field) => void;
  onSave: () => void;
  onClose: () => void;
}

/** The sheet "Datos para la factura": all of it comes from props, so it renders without state. */
export function FacturaForm({
  values,
  touched,
  busy,
  done,
  failed,
  onChange,
  onLeave,
  onSave,
  onClose,
}: FormProps) {
  const id = useId();
  const problems = facturaProblems(values);
  const shown = (field: 'rfc' | 'email' | 'postal') =>
    touched.has(field) ? problems[field] : null;
  const input = (field: Field) => ({
    id: `${id}-${field}`,
    value: values[field],
    onChange: (event: { target: { value: string } }) => {
      onChange(field, event.target.value);
    },
    onBlur: () => {
      onLeave(field);
    },
  });
  return (
    <Sheet
      title={F.title}
      onClose={onClose}
      footer={
        done ? (
          <button type="button" className="btn btn-primary btn-pos" onClick={onClose}>
            {F.close}
          </button>
        ) : (
          <button
            type="button"
            className="btn btn-primary btn-pos"
            data-testid="factura-save"
            disabled={!canSaveFactura(values) || busy}
            onClick={onSave}
          >
            {busy ? F.saving : F.save}
          </button>
        )
      }
    >
      {done ? (
        <p className="pos-factura-saved" role="status" data-testid="factura-saved">
          {F.saved}
        </p>
      ) : (
        <form
          className="pos-item-form pos-factura-form"
          autoComplete="off"
          onSubmit={(event) => {
            event.preventDefault();
            onSave();
          }}
        >
          <p className="pos-field-hint">{F.intro}</p>
          <div className="pos-group">
            <label className="pos-label" htmlFor={`${id}-rfc`}>
              {F.rfc}
            </label>
            <input
              {...input('rfc')}
              className="pos-input"
              type="text"
              maxLength={20}
              autoComplete="off"
              autoCapitalize="characters"
              autoCorrect="off"
              spellCheck={false}
              aria-invalid={shown('rfc') !== null}
              data-testid="factura-rfc"
              onChange={(event) => {
                onChange('rfc', event.target.value.toUpperCase());
              }}
            />
            {shown('rfc') !== null && <p className="pos-field-error">{shown('rfc')}</p>}
            {problems.rfc === null && isGenericRfc(values.rfc) && (
              <p className="pos-field-hint" data-testid="factura-generic">
                {F.genericRfc}
              </p>
            )}
          </div>
          <div className="pos-group">
            <label className="pos-label" htmlFor={`${id}-email`}>
              {F.email}
            </label>
            <input
              {...input('email')}
              className="pos-input"
              type="text"
              inputMode="email"
              maxLength={254}
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              aria-invalid={shown('email') !== null}
              data-testid="factura-email"
            />
            {shown('email') !== null && <p className="pos-field-error">{shown('email')}</p>}
          </div>
          <div className="pos-group">
            <label className="pos-label" htmlFor={`${id}-name`}>
              {F.name}
            </label>
            <input
              {...input('name')}
              className="pos-input"
              type="text"
              maxLength={254}
              autoComplete="off"
              data-testid="factura-name"
            />
          </div>
          <div className="pos-group">
            <label className="pos-label" htmlFor={`${id}-postal`}>
              {F.postal}
            </label>
            <input
              {...input('postal')}
              className="pos-input"
              type="text"
              inputMode="numeric"
              maxLength={10}
              autoComplete="off"
              aria-invalid={shown('postal') !== null}
              data-testid="factura-postal"
            />
            {shown('postal') !== null && <p className="pos-field-error">{shown('postal')}</p>}
          </div>
          <div className="pos-group">
            <label className="pos-label" htmlFor={`${id}-regime`}>
              {F.regime}
            </label>
            <select
              {...input('regime')}
              className="pos-input"
              data-testid="factura-regime"
              autoComplete="off"
            >
              <option value="">{F.noRegime}</option>
              {TAX_REGIMES.map(([code, label]) => (
                <option key={code} value={code}>
                  {`${code} ${label}`}
                </option>
              ))}
            </select>
          </div>
          {failed && (
            <p className="pos-field-error" role="alert">
              {F.saveFailed}
            </p>
          )}
        </form>
      )}
    </Sheet>
  );
}

/** What the Cuenta and Cobrado sheets show: the button, or "Factura pedida" once asked. */
export function FacturaButton({
  asked,
  onOpen,
  of,
}: {
  asked: boolean;
  onOpen: () => void;
  /** TM-2322: which check, when a closed bill has several ("Cuenta 2"). */
  of?: string | undefined;
}) {
  const tail = of === undefined ? '' : ` · ${of}`;
  if (asked) {
    // TM-2325: "Factura pedida" may come from another tablet whose request never reached the
    // server; "Pedir de nuevo" takes the data again (a repeat folds into the same row in Caja).
    return (
      <>
        <p className="pos-factura-asked" data-testid="factura-asked">
          {F.asked}
          {tail}
        </p>
        <button
          type="button"
          className="btn btn-ghost btn-pos pos-factura-again"
          data-testid="factura-ask-again"
          onClick={onOpen}
        >
          {F.askAgain}
        </button>
      </>
    );
  }
  return (
    <button
      type="button"
      className="btn btn-outline btn-pos pos-factura-ask"
      data-testid="factura-ask"
      onClick={onOpen}
    >
      {F.ask}
      {tail}
    </button>
  );
}

/**
 * The button and its sheet for one check (`checkId` null: the whole order). Nothing without a
 * person at the tablet.
 */
export function FacturaAsk({
  orderId,
  checkId,
  onOpenChange,
  of,
}: {
  orderId: string;
  checkId: string | null;
  /** TM-2322: names the check on a closed bill with several ("Cuenta 2"). */
  of?: string | undefined;
  /** Told whenever the form opens or closes (Cobrado must not close itself under it). */
  onOpenChange?: (open: boolean) => void;
}) {
  const pos = usePosContext();
  const staffId = pos?.staffId ?? null;
  // The check it was last known asked for: another check on the same button starts unasked.
  const key = `${orderId}|${checkId ?? ''}`;
  const [askedFor, setAskedFor] = useState<string | null>(null);
  const asked = askedFor === key;
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState<FacturaValues>(NO_FACTURA_VALUES);
  const [touched, setTouched] = useState<ReadonlySet<Field>>(new Set());
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [failed, setFailed] = useState(false);
  const commands = useOrderCommands();
  // TM-2325: read again whenever a sync or this tablet changed the local data, so another
  // tablet's "Pide factura" turns the button into "Factura pedida" while the sheet is open.
  const synced = useSyncExternalStore(localSync.subscribe, syncChanges, noChanges);
  const writes = useSyncExternalStore(localWrites.subscribe, localWrites.getCount, noChanges);
  useEffect(() => {
    let stopped = false;
    void localDb()
      .then((db) => facturaAsked(db, orderId, checkId))
      .then(
        (found) => {
          // never back to "Pide factura" once asked (set once)
          if (!stopped && found) setAskedFor(key);
        },
        () => undefined,
      );
    return () => {
      stopped = true;
    };
  }, [orderId, checkId, key, synced, writes]);
  // Also told on unmount, so a form that goes with its sheet never leaves the parent waiting.
  const told = useRef(onOpenChange);
  told.current = onOpenChange;
  useEffect(() => {
    told.current?.(open);
    return () => {
      if (open) told.current?.(false);
    };
  }, [open]);
  if (staffId === null) return null;
  const close = () => {
    setOpen(false);
    // Never kept on screen: whatever was typed goes when the sheet does.
    setValues(NO_FACTURA_VALUES);
    setTouched(new Set());
    setFailed(false);
    setDone(false);
  };
  const save = () => {
    if (busy || commands === null) return;
    setTouched(new Set<Field>(['rfc', 'email', 'postal']));
    if (!canSaveFactura(values)) return;
    setBusy(true);
    setFailed(false);
    // TM-2325: the request, and a bare "Factura pedida" on the order for every tablet; the sync
    // engine sends the order, then the request after the sales.
    void commands
      .askFactura({
        orderId,
        checkId,
        rfc: values.rfc,
        email: values.email,
        name: values.name,
        postalCode: values.postal,
        taxRegime: values.regime,
      })
      .then(
        () => {
          setValues(NO_FACTURA_VALUES);
          setAskedFor(key);
          setDone(true);
          setBusy(false);
        },
        () => {
          setFailed(true);
          setBusy(false);
        },
      );
  };
  return (
    <>
      {/* TODO: #215 the real "Factura" (CFDI) action goes here when Tamal stamps invoices. */}
      <FacturaButton
        asked={asked}
        of={of}
        onOpen={() => {
          setOpen(true);
        }}
      />
      {open && (
        <FacturaForm
          values={values}
          touched={touched}
          busy={busy}
          done={done}
          failed={failed}
          onChange={(field, value) => {
            setValues((was) => ({ ...was, [field]: value }));
          }}
          onLeave={(field) => {
            setTouched((was) => new Set([...was, field]));
          }}
          onSave={save}
          onClose={close}
        />
      )}
    </>
  );
}
