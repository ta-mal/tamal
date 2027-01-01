import { useRef, useState } from 'react';
import type { Purchase, PurchaseSummary } from '@tamal/api-client';
import { Icon } from '../../../ui/Icon';
import { Spinner } from '../../../ui/Shell';
import { pesos } from '../costing/costing';
import { INVENTORY_ES } from '../inventory/inventoryStrings';
import { dateText, dayText, Find } from '../inventory/kit';
import { matches } from '../inventory/rules';
import { nameOf, originOf } from './purchases';
import { PURCHASING_ES as T } from './purchasingStrings';

/** Compras (#202): what was bought in this branch, the cancelled ones too. */
export function Bought({
  purchases,
  today,
  onSee,
}: {
  purchases: readonly PurchaseSummary[];
  today: string;
  onSee: (purchase: PurchaseSummary) => void;
}) {
  const [text, setText] = useState('');
  const all = purchases.filter((p) => p.status !== 'draft');
  const list = all.filter((p) =>
    matches([nameOf(p), originOf(p), ...(p.ingredient_names ?? [])].join(' '), text),
  );
  if (all.length === 0) return <p className="inv-empty">{T.vacio}</p>;
  return (
    <>
      <Find label={T.buscar} value={text} onChange={setText} />
      <div className="inv-list">
        <ul aria-label={T.a11y.lista}>
          {list.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                className="inv-row is-buy"
                onClick={() => {
                  onSee(p);
                }}
              >
                <span>
                  <b>{nameOf(p)}</b> <small>{originOf(p)}</small>{' '}
                  {p.status === 'reversed' && (
                    <span className="inv-badge is-off">{T.cancelar.marca}</span>
                  )}
                </span>{' '}
                <span className="buy-when">{dayText(p.document_date, today)}</span>{' '}
                {p.status === 'reversed' ? (
                  <s className="mono inv-qty">{pesos(p.total)}</s>
                ) : (
                  <span className="mono inv-qty">{pesos(p.total)}</span>
                )}
              </button>
            </li>
          ))}
        </ul>
        {list.length === 0 && (
          <p className="inv-empty">{INVENTORY_ES.vacios.sinResultados(text)}</p>
        )}
      </div>
    </>
  );
}

const LOCAL_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City' });
/** The day it was saved, not the invoice's own. */
export const savedOn = (p: Purchase): string =>
  dateText(p.confirmed_at == null ? p.document_date : LOCAL_DAY.format(new Date(p.confirmed_at)));

/** The system's own picker, .xml only. */
export function ChooseXml({
  label,
  look,
  busy,
  onFile,
}: {
  label: string;
  look: string;
  busy: boolean;
  onFile: (file: File) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={input}
        type="file"
        accept=".xml,text/xml,application/xml"
        hidden
        data-testid="invoice-file"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file !== undefined && !busy) onFile(file);
          e.target.value = ''; // the same file can be chosen again
        }}
      />
      <button
        type="button"
        className={`btn ${look}`}
        aria-busy={busy}
        disabled={busy}
        onClick={() => input.current?.click()}
      >
        {busy ? <Spinner /> : <Icon name="upload" />}
        {busy ? INVENTORY_ES.shell.cargando : label}
      </button>
    </>
  );
}
