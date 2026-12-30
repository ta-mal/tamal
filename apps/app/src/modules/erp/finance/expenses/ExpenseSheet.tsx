import { useId, useMemo, useState } from 'react';
import {
  type Centavos,
  type Expense,
  type ExpenseCategory,
  type LocationRef,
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
import { EXPENSES_ES as T } from './expensesStrings';
import { amountText, eraseDigit, METHODS, pushDigits, topCategories } from './expenses';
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
 */
export function ExpenseSheet({
  admin,
  data,
  today,
  onSaved,
  onDuplicate,
  onClose,
}: {
  admin: AdminContextValue;
  data: SheetData;
  /** The business date now: the date's default. */
  today: string;
  onSaved: (expense: Expense, options?: { keepOpen: boolean }) => void;
  /** The server already has this expense (a 409 on the same key after a lost answer). */
  onDuplicate: () => void;
  onClose: () => void;
}) {
  const { api, onExpired, locations } = admin;
  const ids = useId();
  const [cents, setCents] = useState(0);
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [allCategories, setAllCategories] = useState(false);
  const [method, setMethod] = useState<(typeof METHODS)[number]['value'] | null>(null);
  const onlyPlace = locations.length === 1 ? (locations[0]?.id ?? '') : '';
  const [place, setPlace] = useState(onlyPlace);
  /** The day it opened on: the business day can change while it is open. */
  const [openedOn] = useState(today);
  const [date, setDate] = useState(today);
  const [note, setNote] = useState('');
  const [supplier, setSupplier] = useState('');
  const [saving, setSaving] = useState(false);
  const photo = useReceiptPhoto(api);
  /** Set when the expense was saved but its photo did not go up: the sheet stays for a retry. */
  const [without, setWithout] = useState<Expense | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  // One key per sheet: a retry of the same expense never records it twice.
  const [key] = useState(newIdempotencyKey);
  const offline = connectionStatus(useConnectivity()) !== 'online';

  const active = useMemo(() => data.categories.filter((c) => c.is_active !== false), [data]);
  const top = useMemo(() => topCategories(active, data.recent), [active, data.recent]);
  const shown = allCategories ? active : top;
  const chosenHidden = categoryId !== null && !shown.some((c) => c.id === categoryId);
  const chosen = chosenHidden ? active.find((c) => c.id === categoryId) : undefined;

  const ready = cents > 0 && categoryId !== null && method !== null && place !== '';
  const blocked = saving || offline || !ready;
  const dirty =
    cents > 0 ||
    categoryId !== null ||
    method !== null ||
    place !== onlyPlace ||
    date !== openedOn ||
    note !== '' ||
    supplier !== '' ||
    photo.state.status !== 'none';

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
      else setFailure(isApiError(error) && !error.unreachable ? error.messageEs : T.sheet.failed);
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

  return (
    <SlidePanel
      title={T.sheet.title}
      onClose={onClose}
      dirty={dirty}
      busy={saving}
      footer={
        <button
          type="button"
          className="btn btn-primary btn-block"
          disabled={blocked}
          onClick={() => {
            void save();
          }}
        >
          {saving ? T.sheet.saving : offline ? T.sheet.offline : T.sheet.save}
        </button>
      }
    >
      <div className="pos-item-form expense-form">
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
            setCents((c) => pushDigits(c, d));
          }}
          onErase={() => {
            setCents(eraseDigit);
          }}
        />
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
            onChange={setCategoryId}
          />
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
        </div>
        <div className="pos-group">
          <span className="pos-label" aria-hidden="true">
            {T.sheet.method}
          </span>
          <SlideTabs label={T.sheet.method} options={METHODS} value={method} onChange={setMethod} />
        </div>
        {locations.length > 1 && (
          <PlaceSelect
            id={`${ids}-place`}
            locations={locations}
            value={place}
            onChange={setPlace}
          />
        )}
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
            {data.suppliers.length > 0 && (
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
                  {data.suppliers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <ReceiptPicker
              state={photo.state}
              onPick={photo.pick}
              onRetry={() => {
                void photo.retry();
              }}
              onRemove={photo.remove}
            />
          </div>
        </details>
        {failure !== null && (
          <p className="notice notice-error" role="alert">
            {failure}
          </p>
        )}
      </div>
    </SlidePanel>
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
