import { useId, useMemo, useRef, useState } from 'react';
import {
  type Centavos,
  type Expense,
  type ExpenseCategory,
  type LocationRef,
  type PaymentMethod,
  type Supplier,
  isApiError,
  newIdempotencyKey,
} from '@tamal/api-client';
import { connectionStatus } from '../../../../connectivity/connectivity';
import { useConnectivity } from '../../../../connectivity/store';
import type { AdminContextValue } from '../../../admin/AdminContext';
import { SlidePanel } from '../../../../ui/SlidePanel';
import { SlideTabs } from '../../../../ui/SlideTabs';
import '../../../pos/floor.css';
import '../../../pos/orderSheet.css';
import './expenses.css';
import { datesText } from '../periods';
import { EXPENSES_ES as T } from './expensesStrings';
import { CategoryPanel } from './CategoryPanel';
import {
  amountText,
  eraseDigit,
  METHOD_NAMES,
  METHODS,
  noAnswer,
  pushDigits,
  topCategories,
} from './expenses';
import { Keypad } from './Keypad';
import { ReceiptPicker } from './ReceiptPicker';
import { useReceiptPhoto } from './useReceiptPhoto';

export interface SheetData {
  categories: readonly ExpenseCategory[];
  suppliers: readonly Supplier[];
  recent: readonly Expense[];
}

/**
 * "Nuevo gasto": amount on the keypad, a category chip, a method chip, and Guardar. The branch is
 * preselected with one location; the date, note and supplier wait under "Más detalles". Nothing
 * is queued offline (ERP writes go straight to the API), so Guardar says "Sin conexión".
 *
 * With `expense` it is "Cambiar gasto". One that came out of the drawer changes only its category
 * and note, which is the API's rule: the drawer says the rest.
 */
export function ExpenseSheet({
  admin,
  expense: opened,
  data,
  today,
  onSaved,
  onDuplicate,
  onStale,
  onCategory,
  onClose,
}: {
  admin: AdminContextValue;
  /** The one to change; none for a new one. */
  expense?: Expense | undefined;
  data: SheetData;
  /** The business date now: the date's default. */
  today: string;
  onSaved: (expense: Expense, options?: { keepOpen: boolean }) => void;
  /** The server already has this expense (a 409 on the same key after a lost answer). */
  onDuplicate: () => void;
  /** Somebody else changed the expense meanwhile: the list is old. */
  onStale: () => void;
  /** A type of expense was made here. */
  onCategory: (category: ExpenseCategory) => void;
  onClose: () => void;
}) {
  const { api, onExpired, locations } = admin;
  const ids = useId();
  /** What the server has: the one it opened with, or a newer one after a conflict. */
  const [expense, setExpense] = useState(opened);
  const [cents, setCents] = useState<number>(expense?.amount ?? 0);
  const [categoryId, setCategoryId] = useState<string | null>(expense?.category_id ?? null);
  const [allCategories, setAllCategories] = useState(false);
  /** "+ Nuevo tipo" is open over this panel. */
  const [naming, setNaming] = useState(false);
  const [method, setMethod] = useState<PaymentMethod | null>(expense?.payment_method ?? null);
  const onlyPlace = locations.length === 1 ? (locations[0]?.id ?? '') : '';
  const [place, setPlace] = useState(expense?.location_id ?? onlyPlace);
  /** The day it opened on: the business day can change while it is open. */
  const [firstDay] = useState(today);
  const openedOn = expense?.business_date ?? firstDay;
  const [date, setDate] = useState(openedOn);
  const [note, setNote] = useState(expense?.description ?? '');
  const [supplier, setSupplier] = useState(expense?.supplier_id ?? '');
  const [saving, setSaving] = useState(false);
  const photo = useReceiptPhoto(api);
  /** Set when the expense was saved but its photo did not go up: the sheet stays for a retry. */
  const [without, setWithout] = useState<Expense | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  // One key per sheet: a retry of the same expense never records it twice.
  const [key] = useState(newIdempotencyKey);
  const offline = connectionStatus(useConnectivity()) !== 'online';

  const fromDrawer = expense?.cash_movement_id != null;
  // an expense keeps its category when it was archived
  const active = useMemo(
    () => data.categories.filter((c) => c.is_active !== false || c.id === expense?.category_id),
    [data, expense],
  );
  const top = useMemo(() => topCategories(active, data.recent), [active, data.recent]);
  const shown = allCategories ? active : top;
  const chosenHidden = categoryId !== null && !shown.some((c) => c.id === categoryId);
  const chosen = chosenHidden ? active.find((c) => c.id === categoryId) : undefined;

  /** Deactivated by somebody else since it was chosen here. */
  const gone =
    categoryId !== null &&
    categoryId !== expense?.category_id &&
    !active.some((c) => c.id === categoryId);
  const choose = (id: string) => {
    if (gone) setFailure(null); // what it said was about the other one
    setCategoryId(id);
  };

  const dirty =
    cents !== (expense?.amount ?? 0) ||
    categoryId !== (expense?.category_id ?? null) ||
    method !== (expense?.payment_method ?? null) ||
    place !== (expense?.location_id ?? onlyPlace) ||
    date !== openedOn ||
    note !== (expense?.description ?? '') ||
    supplier !== (expense?.supplier_id ?? '') ||
    photo.state.status !== 'none';
  const ready =
    cents > 0 &&
    categoryId !== null &&
    !gone &&
    method !== null &&
    place !== '' &&
    (expense === undefined || (dirty && date !== ''));
  const suppliers = data.suppliers.filter(
    // the chosen one stays in sight when somebody archives it meanwhile: it is what would be sent
    (s) => s.is_active !== false || s.id === expense?.supplier_id || s.id === supplier,
  );
  const blocked = saving || offline || !ready;

  /** A save got no answer: it may be stored, so the list is read again when this closes. */
  const unanswered = useRef(false);
  const close = () => {
    if (unanswered.current) onStale();
    onClose();
  };

  /** Somebody changed it meanwhile: their values, except in what was touched here. */
  const rebase = (was: Expense, now: Expense) => {
    setCents((v) => (v === was.amount ? now.amount : v));
    setCategoryId((v) => (v === was.category_id ? now.category_id : v));
    setMethod((v) => (v === was.payment_method ? now.payment_method : v));
    setDate((v) => (v === was.business_date ? now.business_date : v));
    setNote((v) => (v === (was.description ?? '') ? (now.description ?? '') : v));
    setSupplier((v) => (v === (was.supplier_id ?? '') ? (now.supplier_id ?? '') : v));
    setExpense(now);
  };

  /** Only what changed: the API refuses the rest for one from the drawer. */
  const update = async () => {
    if (expense === undefined || categoryId === null || method === null) return;
    setSaving(true);
    setFailure(null);
    const changes = {
      ...(categoryId === expense.category_id ? {} : { category_id: categoryId }),
      ...(note === (expense.description ?? '') ? {} : { description: note.trim() || null }),
      ...(cents === expense.amount ? {} : { amount: cents as Centavos }),
      ...(method === expense.payment_method ? {} : { payment_method: method }),
      ...(date === expense.business_date ? {} : { business_date: date }),
      ...(supplier === (expense.supplier_id ?? '') ? {} : { supplier_id: supplier || null }),
    };
    const path = { id: expense.id };
    try {
      onSaved(
        await api.call('updateExpense', { path, body: { version: expense.version, ...changes } }),
      );
    } catch (error) {
      if (isApiError(error) && error.status === 401) onExpired();
      else if (isApiError(error) && error.code === 'version_conflict') {
        const now = await api.call('getExpense', { path }).catch(() => null);
        // The first try did reach the server: its answer was lost. All of the form is compared, not
        // only `changes`: a field of that try may have been put back since.
        const form = {
          category_id: categoryId,
          description: note.trim(),
          amount: cents as Centavos,
          payment_method: method,
          business_date: date,
          supplier_id: supplier,
        };
        if (now !== null && holds(now, form)) {
          onSaved(now);
          return;
        }
        setFailure(error.messageEs);
        onStale();
        if (now !== null) rebase(expense, now); // without it, what was typed stays
      } else {
        if (noAnswer(error)) unanswered.current = true;
        setFailure(isApiError(error) && !error.unreachable ? error.messageEs : T.sheet.failed);
        // deleted elsewhere, or its new type was deactivated
        if (isApiError(error) && (error.status === 404 || error.status === 422)) onStale();
      }
      setSaving(false);
    }
  };

  const save = async () => {
    if (categoryId === null || method === null || cents <= 0 || place === '') return;
    setSaving(true);
    setFailure(null);
    try {
      const receipt = await photo.settled(); // null: no photo, or it did not go up
      const made = await api.call('createExpense', {
        body: {
          location_id: place,
          category_id: categoryId,
          amount: cents as Centavos,
          payment_method: method,
          // left out when it is today: the server reads "today at the location" itself
          ...(date !== '' && date !== today ? { business_date: date } : {}),
          ...(note.trim() === '' ? {} : { description: note.trim() }),
          ...(supplier === '' ? {} : { supplier_id: supplier }),
          ...(receipt === null ? {} : { receipt_file_id: receipt }),
        },
        idempotencyKey: key,
      });
      if (receipt === null && photo.state.status !== 'none') {
        // the expense matters more than its photo: it is saved, and the photo can be retried
        setWithout(made);
        setSaving(false);
        onSaved(made, { keepOpen: true });
      } else onSaved(made);
    } catch (error) {
      if (isApiError(error) && error.status === 401) onExpired();
      else if (isApiError(error) && error.code === 'idempotency_conflict') onDuplicate();
      else {
        if (noAnswer(error)) unanswered.current = true;
        setFailure(isApiError(error) && !error.unreachable ? error.messageEs : T.sheet.failed);
        if (isApiError(error) && error.status === 422) onStale(); // its type may be deactivated
      }
      setSaving(false);
    }
  };

  const retryPhoto = async () => {
    if (without === null) return;
    setSaving(true);
    setFailure(null);
    try {
      const id = await photo.retry();
      if (id === null) {
        setFailure(T.photo.failed);
        return;
      }
      const updated = await api.call('updateExpense', {
        path: { id: without.id },
        body: { receipt_file_id: id, version: without.version },
      });
      onSaved(updated);
    } catch (error) {
      if (isApiError(error) && error.status === 401) onExpired();
      else setFailure(T.photo.failed);
    } finally {
      setSaving(false);
    }
  };

  if (without !== null) {
    return (
      <SlidePanel
        title={T.sheet.title}
        onClose={onClose}
        busy={saving}
        footer={
          <button type="button" className="btn btn-primary btn-block" onClick={onClose}>
            {T.photo.done}
          </button>
        }
      >
        <div className="pos-item-form expense-form">
          <p className="notice notice-error" role="alert">
            {failure ?? T.photo.savedWithout}
          </p>
          <button
            type="button"
            className="btn btn-outline"
            disabled={saving || offline}
            onClick={() => {
              void retryPhoto();
            }}
          >
            {saving ? T.photo.uploading : T.photo.retry}
          </button>
        </div>
      </SlidePanel>
    );
  }

  // one that was paid with something nobody records here keeps it as an option
  const methods: readonly { value: PaymentMethod; label: string }[] =
    expense === undefined || METHODS.some((m) => m.value === expense.payment_method)
      ? METHODS
      : [
          ...METHODS,
          { value: expense.payment_method, label: METHOD_NAMES[expense.payment_method] },
        ];
  const noteField = (
    <div className="field">
      <label htmlFor={`${ids}-note`}>{T.sheet.note}</label>
      <input
        id={`${ids}-note`}
        type="text"
        maxLength={500}
        placeholder={T.sheet.notePlaceholder}
        value={note}
        onChange={(e) => {
          setNote(e.target.value);
        }}
      />
    </div>
  );

  return (
    <>
      <SlidePanel
        title={expense === undefined ? T.sheet.title : T.sheet.editTitle}
        onClose={close}
        dirty={dirty}
        busy={saving}
        footer={
          <button
            type="button"
            className="btn btn-primary btn-block"
            disabled={blocked}
            onClick={() => {
              void (expense === undefined ? save() : update());
            }}
          >
            {saving ? T.sheet.saving : offline ? T.sheet.offline : T.sheet.save}
          </button>
        }
      >
        <div className="pos-item-form expense-form">
          {fromDrawer ? (
            <DrawerFacts expense={expense} />
          ) : (
            <>
              <div className="expense-amount">
                <span className="expense-amount-label" id={`${ids}-amount`}>
                  {T.sheet.amount}
                </span>
                <output
                  aria-labelledby={`${ids}-amount`}
                  aria-describedby={`${ids}-amount-hint`}
                  data-testid="expense-amount"
                  data-centavos={cents}
                >
                  {amountText(cents)}
                </output>
              </div>
              <p className="hint" id={`${ids}-amount-hint`}>
                {T.sheet.amountHint}
              </p>
              <Keypad
                onDigits={(d) => {
                  if (!naming) setCents((c) => pushDigits(c, d)); // the keyboard is the other panel's
                }}
                onErase={() => {
                  if (!naming) setCents(eraseDigit);
                }}
              />
            </>
          )}
          <div className="pos-group">
            <span className="pos-label" aria-hidden="true">
              {T.sheet.category}
            </span>
            <SlideTabs
              label={T.sheet.category}
              options={(chosen === undefined ? shown : [...shown, chosen]).map((c) => ({
                value: c.id,
                label: c.name,
              }))}
              value={categoryId}
              onChange={choose}
            />
            {gone && (
              <p className="field-error" role="alert">
                {T.sheet.typeGone}
              </p>
            )}
            <div className="expense-more-row">
              {active.length > top.length && (
                <button
                  type="button"
                  className="pos-chip expense-more"
                  aria-expanded={allCategories}
                  onClick={() => {
                    setAllCategories((v) => !v);
                  }}
                >
                  {allCategories ? T.sheet.less : T.sheet.more}
                </button>
              )}
              <button
                type="button"
                className="pos-chip expense-more"
                disabled={saving}
                onClick={() => {
                  setNaming(true);
                }}
              >
                + {T.sheet.newType}
              </button>
            </div>
          </div>
          {!fromDrawer && (
            <div className="pos-group">
              <span className="pos-label" aria-hidden="true">
                {T.sheet.method}
              </span>
              <SlideTabs
                label={T.sheet.method}
                options={methods}
                value={method}
                onChange={setMethod}
              />
            </div>
          )}
          {expense === undefined && locations.length > 1 && (
            <PlaceSelect
              id={`${ids}-place`}
              locations={locations}
              value={place}
              onChange={setPlace}
            />
          )}
          {fromDrawer ? (
            noteField
          ) : (
            <details className="expense-details">
              <summary>{T.sheet.details}</summary>
              <div className="stack">
                <div className="field">
                  <label htmlFor={`${ids}-date`}>{T.sheet.date}</label>
                  <input
                    id={`${ids}-date`}
                    type="date"
                    value={date}
                    onChange={(e) => {
                      setDate(e.target.value);
                    }}
                  />
                </div>
                {noteField}
                {suppliers.length > 0 && (
                  <div className="field">
                    <label htmlFor={`${ids}-supplier`}>{T.sheet.supplier}</label>
                    <select
                      id={`${ids}-supplier`}
                      value={supplier}
                      onChange={(e) => {
                        setSupplier(e.target.value);
                      }}
                    >
                      <option value="">{T.sheet.noSupplier}</option>
                      {suppliers.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                {expense === undefined && (
                  <ReceiptPicker
                    state={photo.state}
                    onPick={photo.pick}
                    onRetry={() => {
                      void photo.retry();
                    }}
                    onRemove={photo.remove}
                  />
                )}
              </div>
            </details>
          )}
          {failure !== null && !gone && (
            <p className="notice notice-error" role="alert">
              {failure}
            </p>
          )}
        </div>
      </SlidePanel>
      {naming && (
        <CategoryPanel
          admin={admin}
          all={data.categories}
          onSaved={(made) => {
            onCategory(made);
            choose(made.id);
            setNaming(false);
          }}
          onStale={onStale}
          onClose={() => {
            setNaming(false);
          }}
        />
      )}
    </>
  );
}

function PlaceSelect({
  id,
  locations,
  value,
  onChange,
}: {
  id: string;
  locations: readonly LocationRef[];
  value: string;
  onChange: (id: string) => void;
}) {
  return (
    <div className="field">
      <label htmlFor={id}>{T.sheet.place}</label>
      <select
        id={id}
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
        }}
      >
        <option value="" disabled>
          {T.sheet.pickPlace}
        </option>
        {locations.map((l) => (
          <option key={l.id} value={l.id}>
            {l.name}
          </option>
        ))}
      </select>
    </div>
  );
}

/** Whether the server's expense is what the form says; an empty text is none. */
function holds(now: Expense, form: Partial<Expense>): boolean {
  return (Object.keys(form) as (keyof Expense)[]).every(
    (field) => (now[field] ?? '') === (form[field] ?? ''),
  );
}

function DrawerFacts({ expense }: { expense: Expense }) {
  return (
    <dl className="expense-facts">
      <div>
        <dt>{T.sheet.amount}</dt>
        <dd>{amountText(expense.amount)}</dd>
      </div>
      <div>
        <dt>{T.sheet.date}</dt>
        <dd>{datesText({ start: expense.business_date, end: expense.business_date })}</dd>
      </div>
      <div>
        <dt>{T.sheet.method}</dt>
        <dd>{METHOD_NAMES[expense.payment_method]}</dd>
      </div>
      <div>
        <dt>{T.sheet.origin}</dt>
        <dd>{T.sheet.drawer}</dd>
      </div>
    </dl>
  );
}
