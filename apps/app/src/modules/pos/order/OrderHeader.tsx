import type { Order } from '@tamal/api-client';
import type { ReactNode } from 'react';
import { S } from '../../../strings';
import { Icon } from '../../../ui/Icon';
import { orderTitle } from '../orders';

interface OrderHeaderProps {
  /** Null until the first dish opens it. */
  order: Order | null;
  /** What the bar says when there is no order to name. */
  fallbackTitle: string;
  onBack: () => void;
  /** The chips are gone (the first send): the count of people is folded into the title (5.1). */
  foldGuests?: boolean;
  /**
   * TM-2172: the folded count can be changed (an open table order, a seller): the "4 pers." of
   * the title opens the guests sheet, and with no count a dashed "+ Personas" chip does. Left
   * out: plain text, no chip.
   */
  onGuests?: (() => void) | undefined;
  headingLevel: 1 | 2;
  /** #1246: the optional name chip of an order with no table; left out: no chip. */
  nameChip?: { name: string | null; onOpen: () => void } | undefined;
  /** #1649: a take-out's "¿Para cuándo?" chip, beside the name chip; left out: none. */
  pickup?: ReactNode;
  /** #1883: a table's "Nota de mesa" chip (the note itself once set); left out: none. */
  tableNote?: { note: string | null; onOpen: () => void } | undefined;
  /** #1775: "Alergia" (the table's allergy), before "Mover o unir"; left out: none. */
  allergy?: ReactNode;
  /** Move the order, join it into another or hand it to another waiter (#170); left out: no button. */
  onTransfer?: (() => void) | undefined;
  /** Cancel the whole check (#168); left out: no button. */
  onCancel?: (() => void) | undefined;
  /**
   * TM-1346: the order is still being read, and `order` is what the floor showed. The chip and
   * the two buttons are already in their place but cannot be pressed yet.
   */
  pending?: boolean;
}

/** The bar at the top of an order: the way back to the floor, which order it is, its folio. */
export function OrderHeader({
  order,
  fallbackTitle,
  onBack,
  foldGuests = false,
  onGuests,
  headingLevel,
  nameChip,
  pickup,
  tableNote,
  allergy,
  onTransfer,
  onCancel,
  pending = false,
}: OrderHeaderProps) {
  const Title = headingLevel === 1 ? 'h1' : 'h2';
  const people = foldGuests && order?.guests != null ? ` · ${S.pos.guests(order.guests)}` : '';
  const dineIn = order?.table_id != null;
  return (
    <header
      className={`pos-order-head${nameChip?.name != null ? ' has-name' : ''}${pickup != null ? ' has-pickup' : ''}`}
      data-has-name={nameChip?.name != null ? 'true' : undefined}
    >
      <button type="button" className="pos-back-button" onClick={onBack}>
        <Icon name="back" />
        <span>{S.pos.orderScreen.back}</span>
      </button>
      <Title className={onGuests !== undefined && people !== '' ? 'pos-title-split' : undefined}>
        {order === null ? (
          fallbackTitle
        ) : onGuests !== undefined && people !== '' ? (
          <>
            {/* The name is cut with "…" when the bar is tight; the count never is (TM-2172). */}
            <span className="pos-title-text">{orderTitle(order)}</span>
            <button
              type="button"
              className="pos-title-people"
              disabled={pending}
              title={S.pos.orderScreen.guestsSheet.change}
              onClick={onGuests}
            >
              {people.trim()}
            </button>
          </>
        ) : (
          orderTitle(order) + people
        )}
      </Title>
      {order !== null && <small className="pos-folio">{order.folio}</small>}
      {onGuests !== undefined && foldGuests && order !== null && dineIn && order.guests == null && (
        // TM-2172: no count was set before the first send: a dashed chip, as "Nota de mesa" is.
        <button
          type="button"
          className="pos-guests-chip"
          disabled={pending}
          title={S.pos.orderScreen.guestsSheet.add}
          onClick={onGuests}
        >
          <Icon name="users" />
          <span>{S.pos.orderScreen.guestsSheet.add}</span>
        </button>
      )}
      {nameChip !== undefined && (
        // #1328: a pencil is "the name" and two arrows are "move or join", each with its words as
        // its name and as a tip, so the two never read alike when the bar shows only icons.
        <button
          type="button"
          className="pos-name-chip"
          disabled={pending}
          title={
            nameChip.name === null ? S.pos.orderScreen.name.chip : S.pos.orderScreen.name.change
          }
          onClick={nameChip.onOpen}
        >
          <Icon name="edit" />
          <span>
            {nameChip.name === null ? S.pos.orderScreen.name.chip : S.pos.orderScreen.name.change}
          </span>
        </button>
      )}
      {pickup}
      {tableNote !== undefined && (
        // #1883: one tap opens the sheet; once set, the chip reads the note (cut with "…").
        <button
          type="button"
          className={`pos-table-note-chip${tableNote.note === null ? '' : ' is-set'}`}
          data-testid="table-note-chip"
          disabled={pending}
          aria-label={
            tableNote.note === null
              ? S.pos.orderScreen.tableNote.chip
              : S.pos.orderScreen.tableNote.tip(tableNote.note)
          }
          title={
            tableNote.note === null
              ? S.pos.orderScreen.tableNote.chip
              : S.pos.orderScreen.tableNote.tip(tableNote.note)
          }
          onClick={tableNote.onOpen}
        >
          <Icon name="note" />
          <span>{tableNote.note ?? S.pos.orderScreen.tableNote.chip}</span>
        </button>
      )}
      {allergy}
      {onTransfer !== undefined && (
        <button
          type="button"
          className="pos-transfer-button"
          disabled={pending}
          aria-label={S.pos.transferSheet.open}
          title={S.pos.transferSheet.open}
          onClick={onTransfer}
        >
          <Icon name="swap" />
          <span>{S.pos.transferSheet.open}</span>
        </button>
      )}
      {onCancel !== undefined && (
        <button
          type="button"
          className="pos-transfer-button pos-cancel-button"
          disabled={pending}
          aria-label={S.pos.cancelSheet.open}
          title={S.pos.cancelSheet.open}
          onClick={onCancel}
        >
          <Icon name="trash" />
          <span>{S.pos.cancelSheet.open}</span>
        </button>
      )}
    </header>
  );
}
