import type { MenuItem, Station } from '@tamal/api-client';
import { useEffect, useId, useRef, useState } from 'react';
import type { Authority } from '../../../pin/authority';
import type { PinKeys } from '../../../pin/pinCrypto';
import { formatCentavos, S } from '../../../strings';
import { Icon } from '../../../ui/Icon';
import { Sheet } from '../floor/FloorSheet';
import { OPEN_PRICE_FLOOR } from '../../../local/orderDocs';
import {
  checkOffMenu,
  defaultStationId,
  OFF_MENU_NAME_MAX,
  type OffMenuChoice,
  type OffMenuForm,
  offMenuChoice,
} from './offMenu';
import { PriceApproval } from './PriceApproval';
import '../orderSheet.css';

/** What the person typed, to start the sheet from (a line being changed). */
export interface OffMenuInitial {
  name: string;
  priceText: string;
  qty: number;
  stationId: string | null;
}

interface Props {
  /** The catalog's off-menu item. */
  item: MenuItem;
  /** What was typed in the search: the name the sheet starts with. */
  typed: string;
  stations: readonly Station[];
  /** The location's `off_menu_pin_above`, centavos a unit. */
  limit: number;
  /** Who may allow a price above the limit with their PIN. Null: nobody. */
  authority: Authority | null;
  initial?: OffMenuInitial;
  /**
   * `approval` is set when a manager's PIN allowed a price above the limit; its key is a copy for
   * the one proof of this line (the order commands zero it).
   */
  onSubmit: (choice: OffMenuChoice, approval?: { staffId: string; keys: PinKeys }) => void;
  onClose: () => void;
}

const T = S.pos.item;

/**
 * #1930 (proposed, "platillo-libre", waiter loop r78): the sheet of a dish the menu does not have.
 * Its name starts as what was typed in the search, the price field is focused with the numeric
 * keypad, and "Agregar" adds it: two taps and the price. Above the location's limit the button
 * asks a manager's PIN, as an open price under its floor does.
 */
export function OffMenuSheet(props: Props) {
  const { item, typed, stations, limit, authority, initial, onSubmit, onClose } = props;
  const formId = useId();
  const [name, setName] = useState(initial?.name ?? typed);
  const [priceText, setPriceText] = useState(initial?.priceText ?? '');
  const [qty, setQty] = useState(initial?.qty ?? 1);
  const [stationId, setStationId] = useState<string | null>(
    initial?.stationId ?? defaultStationId(stations, item),
  );
  const [tried, setTried] = useState(false);
  const [asking, setAsking] = useState(false);
  const priceRef = useRef<HTMLInputElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    // The price is what is missing; the name only when nothing was typed to search.
    (name.trim() === '' ? nameRef : priceRef).current?.focus();
    // Once, when the sheet opens.
  }, []);

  const approvers = authority !== null && authority.priceApprovers.length > 0 ? authority : null;
  const form: OffMenuForm = {
    name,
    priceText,
    qty,
    stationId,
    limit,
    hasApprover: approvers !== null,
  };
  const check = checkOffMenu(form);
  const problemText =
    check.problem === null
      ? null
      : check.problem === 'price_too_low'
        ? T.priceTooLowAt(formatCentavos(OPEN_PRICE_FLOOR))
        : check.problem === 'price_needs_manager'
          ? T.offMenuNoApprover(formatCentavos(limit))
          : S.pos.errors[check.problem];
  const nameProblem = check.problem === 'name_required';
  // TM-2327: while the manager's pad is open the PIN finishes the sheet, as in the other PIN
  // sheets: no footer button, so a tap on the pad's last row can never land on it.
  const padOpen = check.needsManager && asking && approvers !== null;

  const submit = () => {
    if (check.problem !== null) {
      setTried(true);
      (nameProblem ? nameRef : priceRef).current?.focus();
      return;
    }
    if (check.needsManager) {
      // Not an error: the manager's PIN is next.
      setAsking(true);
      return;
    }
    onSubmit(offMenuChoice(form));
  };

  const footer = padOpen ? undefined : (
    <button
      type="submit"
      form={formId}
      className="btn btn-primary btn-pos pos-submit"
      data-testid="off-menu-add"
    >
      {check.needsManager ? (
        <span>{T.askManager}</span>
      ) : (
        <>
          <span>{T.add}</span>
          {check.amount !== null && check.problem === null && (
            <span>{formatCentavos(check.amount)}</span>
          )}
        </>
      )}
    </button>
  );

  return (
    <Sheet onClose={onClose} title={T.offMenuTag} subtitle={T.offMenuSubtitle} footer={footer}>
      <form
        id={formId}
        className="pos-item-form"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <div className="pos-group">
          <label className="pos-label" htmlFor={`${formId}-name`}>
            <span>{T.offMenuName}</span>
          </label>
          <input
            id={`${formId}-name`}
            ref={nameRef}
            className="pos-input"
            type="text"
            value={name}
            placeholder={T.offMenuNamePlaceholder}
            autoComplete="off"
            maxLength={OFF_MENU_NAME_MAX}
            aria-invalid={tried && nameProblem}
            onChange={(event) => {
              setName(event.target.value);
            }}
          />
          {tried && nameProblem && (
            <p className="pos-field-error" role="alert">
              {S.pos.errors.name_required}
            </p>
          )}
        </div>
        <div className="pos-group">
          <label className="pos-label" htmlFor={`${formId}-price`}>
            <span>{T.price}</span>
          </label>
          <input
            id={`${formId}-price`}
            ref={priceRef}
            className="pos-input pos-input-number"
            type="text"
            inputMode="decimal"
            value={priceText}
            placeholder={T.pricePlaceholder}
            autoComplete="off"
            maxLength={12}
            aria-invalid={tried && problemText !== null && !nameProblem}
            onChange={(event) => {
              setPriceText(event.target.value);
              // Another price is another thing to allow.
              setAsking(false);
            }}
          />
          {tried && problemText !== null && !nameProblem && (
            <p className="pos-field-error" role="alert">
              {problemText}
            </p>
          )}
          <p className="pos-field-hint" role="status">
            {approvers === null
              ? T.offMenuNoApprover(formatCentavos(limit))
              : T.offMenuNeedsManager(formatCentavos(limit))}
          </p>
          {padOpen && (
            <PriceApproval
              authority={approvers}
              onApproved={(manager, keys) => {
                // The pad zeroes its key when this returns; the order command needs its own.
                onSubmit(offMenuChoice(form), {
                  staffId: manager.id,
                  keys: { proofKey: Uint8Array.from(keys.proofKey) },
                });
                return Promise.resolve();
              }}
            />
          )}
        </div>
        <div className="pos-stepper-row" role="group" aria-labelledby={`${formId}-qty`}>
          <span className="pos-label" id={`${formId}-qty`}>
            {T.quantity}
          </span>
          <span className="pos-stepper">
            <button
              type="button"
              className="pos-step"
              aria-label={T.less}
              disabled={qty <= 1}
              onClick={() => {
                setQty((before) => Math.max(1, before - 1));
              }}
            >
              <Icon name="minus" />
            </button>
            <output className="pos-stepper-value" aria-live="polite">
              {qty}
            </output>
            <button
              type="button"
              className="pos-step"
              aria-label={T.more}
              onClick={() => {
                setQty((before) => before + 1);
              }}
            >
              <Icon name="plus" />
            </button>
          </span>
        </div>
        {stations.length > 1 && (
          <div className="pos-group" role="radiogroup" aria-labelledby={`${formId}-station`}>
            <span className="pos-label" id={`${formId}-station`}>
              {T.offMenuStation}
            </span>
            <div className="pos-quick">
              {stations.map((station) => (
                <button
                  key={station.id}
                  type="button"
                  role="radio"
                  aria-checked={station.id === stationId}
                  className="pos-chip"
                  onClick={() => {
                    setStationId(station.id);
                  }}
                >
                  {station.name}
                </button>
              ))}
            </div>
          </div>
        )}
      </form>
    </Sheet>
  );
}
