import type { OrderLine, Station } from '@tamal/api-client';
import { paper } from '@tamal/tickets';
import { useId, useMemo, useState } from 'react';
import { lineStationsOf, partLine } from '../../../local/comboParts';
import type { RemakeDishInput } from '../../../local/orderStore';
import { removedPricedExtra } from '../../../local/changeExtras';
import { formatCentavos, S } from '../../../strings';
import { Sheet } from '../floor/FloorSheet';
import '../orderSheet.css';
import { messageOf } from '../useOrderActions';
import { NOTE_MAX, normalizeNote, partsOf, toggleNote } from './noteParts';
import { remakeStationName } from './remakeStation';

interface Props {
  line: OrderLine;
  /** The same one-tap notes the note sheet offers. */
  quickNotes: readonly string[];
  /** #1725: the location's stations, to offer each part of a combo; left out: none offered. */
  stations?: readonly Station[];
  /** Saves the remake; rejects with what the person is told. */
  onConfirm: (input: RemakeDishInput) => Promise<void>;
  onClose: () => void;
  /**
   * #1831: opens "Cambiar extras" on the dish instead (an open bill, a dish with extras). Left
   * out: the sheet only says that a priced extra is not taken off with Rehacer.
   */
  onChangeExtras?: () => void;
}

/** What "Enviar a cocina" hands over: no change at all is a note of null. */
export function remakeInput(
  note: string,
  reasonCode: string | null,
  /** #1725: the station of the combo's part made again; null: the dish's own. */
  stationId: string | null = null,
): RemakeDishInput {
  const text = normalizeNote(note);
  return {
    note: text === '' ? null : text,
    reasonCode,
    ...(stationId === null ? {} : { stationId }),
  };
}

/** #1725: each part of a combo at its own station, the dish's own first ("Agua de jamaica · Barra"). */
export function remakeParts(
  line: OrderLine,
  stations: readonly Station[],
): { stationId: string; label: string }[] {
  const fallback = stations.find((s) => s.kind === 'kitchen') ?? stations[0];
  const at = lineStationsOf(line, stations, fallback?.id ?? null);
  if (at.length < 2) return [];
  return at.map((stationId) => {
    const names = (partLine(line, stationId, stations).modifiers ?? []).map((m) => m.name);
    const what = names.length === 0 ? line.name : names.join(', ');
    const station = stations.find((s) => s.id === stationId)?.name ?? '';
    return { stationId, label: S.pos.remake.partOption(what, station) };
  });
}

/**
 * #1597 "Rehacer": a dish the kitchen already has goes out again, with what changes and, if the
 * waiter wants, why. Chip, then "Enviar a cocina": no PIN, no price change, a paid check stays
 * closed.
 */
export function RemakeSheet({
  line,
  quickNotes,
  stations = [],
  onConfirm,
  onClose,
  onChangeExtras,
}: Props) {
  const formId = useId();
  const [note, setNote] = useState('');
  const [reason, setReason] = useState<string | null>(null);
  const parts = useMemo(() => remakeParts(line, stations), [line, stations]);
  // #1725: the dish's own part is chosen already: remaking it is as many taps as before.
  const [part, setPart] = useState<string | null>(null);
  const chosen = parts.find((each) => each.stationId === part) ?? parts[0];
  const other = chosen !== undefined && chosen !== parts[0];
  // #1757: where it goes, by name, when that is not the kitchen ("Barra").
  const goesTo = remakeStationName(line, other ? chosen.stationId : parts[0]?.stationId, stations);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // #1831: "Sin aguacate" for an extra the guest pays for would leave it on the bill.
  const priced = removedPricedExtra(line, note);

  const submit = () => {
    if (busy || priced !== null) return;
    setBusy(true);
    setError(null);
    onConfirm(remakeInput(note, reason, other ? chosen.stationId : null)).catch(
      (failure: unknown) => {
        setError(messageOf(failure));
        setBusy(false);
      },
    );
  };

  return (
    <Sheet
      onClose={onClose}
      title={S.pos.remake.title(line.name)}
      subtitle={goesTo === null ? S.pos.remake.helper : S.pos.remake.helperTo(goesTo)}
      footer={
        <button
          type="submit"
          form={formId}
          className="btn btn-primary btn-pos pos-submit"
          aria-disabled={busy || priced !== null}
        >
          <span>
            {busy
              ? S.pos.remake.sending
              : other
                ? S.pos.remake.sendTo(stations.find((s) => s.id === chosen.stationId)?.name ?? '')
                : goesTo !== null
                  ? S.pos.remake.sendTo(goesTo)
                  : S.pos.remake.send}
          </span>
        </button>
      }
    >
      <form
        id={formId}
        className="pos-item-form"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        {error !== null && (
          <p className="pos-ticket-error" role="alert">
            {error}
          </p>
        )}
        {parts.length > 1 && (
          <div className="pos-group" role="radiogroup" aria-labelledby={`${formId}-part`}>
            <span className="pos-label" id={`${formId}-part`}>
              {S.pos.remake.part}
            </span>
            <div className="pos-quick">
              {parts.map((each) => (
                <button
                  key={each.stationId}
                  type="button"
                  role="radio"
                  aria-checked={chosen?.stationId === each.stationId}
                  className="pos-chip"
                  onClick={() => {
                    setPart(each.stationId);
                  }}
                >
                  {each.label}
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="pos-group">
          <label className="pos-label" htmlFor={`${formId}-note`}>
            <span>{S.pos.remake.change}</span>
            <em>{S.pos.item.optional}</em>
          </label>
          <div className="pos-quick">
            {quickNotes.map((quick) => (
              <button
                key={quick}
                type="button"
                className="pos-chip"
                aria-pressed={partsOf(note).includes(quick)}
                onClick={() => {
                  setNote((before) => toggleNote(before, quick));
                }}
              >
                {quick}
              </button>
            ))}
          </div>
          <input
            id={`${formId}-note`}
            className="pos-input"
            type="text"
            value={note}
            maxLength={NOTE_MAX}
            placeholder={S.pos.item.notePlaceholder}
            autoComplete="off"
            enterKeyHint="done"
            onChange={(event) => {
              setNote(event.target.value);
            }}
          />
          {priced !== null ? (
            <div className="pos-ticket-error" role="alert" data-testid="remake-priced-extra">
              <span>
                {S.pos.remake.pricedExtra(priced.name, formatCentavos(priced.price_delta ?? 0))}
              </span>
              {onChangeExtras !== undefined && (
                <button type="button" className="pos-chip" onClick={onChangeExtras}>
                  {S.pos.remake.toChangeExtras}
                </button>
              )}
            </div>
          ) : (
            onChangeExtras !== undefined && (
              <p className="pos-extras-hint">
                <span>{S.pos.remake.extrasHint}</span>{' '}
                <button type="button" className="pos-chip" onClick={onChangeExtras}>
                  {S.pos.remake.toChangeExtras}
                </button>
              </p>
            )
          )}
        </div>
        <div className="pos-group" role="radiogroup" aria-labelledby={`${formId}-why`}>
          <span className="pos-label" id={`${formId}-why`}>
            {S.pos.remake.reason}
          </span>
          <div className="pos-quick">
            {Object.entries(paper.kitchen.remakeReasons).map(([code, label]) => (
              <button
                key={code}
                type="button"
                role="radio"
                aria-checked={reason === code}
                className="pos-chip"
                onClick={() => {
                  setReason((before) => (before === code ? null : code));
                }}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </form>
    </Sheet>
  );
}
