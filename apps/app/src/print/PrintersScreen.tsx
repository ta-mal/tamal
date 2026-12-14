import type { Station } from '@tamal/api-client';
import { useEffect, useState } from 'react';
import { localDb, useSyncState } from '../local/store';
import { readStations } from '../local/queries';
import type { PrinterConfig } from './config';
import type { PrintOutcome } from './queue';
import { PrinterForm } from './PrinterForm';
import { PrintJobs } from './PrintJobs';
import { P } from './printStrings';
import { sendTestPage } from './routing';
import { printConfig, usePrintConfig } from './service';
import { currentTransport } from './transport';
import './printers.css';

/** How long a test print waits for the printer before saying it took too long. */
const TEST_TIMEOUT_MS = 20_000;

/** Why a test or a job did not print, in words. */
type Result = { printerId: string; ok: boolean; text: string } | null;

/** The stations of this tablet's location, read again when a sync changed the local data. */
function useStations(): readonly Station[] {
  const { changes } = useSyncState();
  const [stations, setStations] = useState<readonly Station[]>([]);
  useEffect(() => {
    let stopped = false;
    void localDb()
      .then(readStations)
      .then(
        (found) => {
          if (!stopped) setStations(found);
        },
        () => undefined,
      );
    return () => {
      stopped = true;
    };
  }, [changes]);
  return stations;
}

/**
 * The printers of this tablet (#167): add one by its address, test-print it, and say which
 * station's tickets and which of "cuenta y recibos" it prints.
 */
export function PrintersScreen() {
  const config = usePrintConfig();
  const stations = useStations();
  const [editing, setEditing] = useState<PrinterConfig | 'new' | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const [testing, setTesting] = useState<string | null>(null);
  const [result, setResult] = useState<Result>(null);
  const canSend = currentTransport() !== null;
  // Only a paired tablet has printers of its own; the manager's browser has none to set up.
  const paired = useSyncState().active;

  async function test(printer: PrinterConfig) {
    const transport = currentTransport();
    if (transport === null) return;
    setTesting(printer.id);
    setResult(null);
    const outcome = await Promise.race([
      sendTestPage(printer, transport, {
        now: new Date().toISOString(),
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      }),
      // A transport that never answers must not leave every test button disabled.
      new Promise<PrintOutcome>((resolve) => {
        setTimeout(() => {
          resolve({ ok: false, reason: 'timeout' });
        }, TEST_TIMEOUT_MS);
      }),
    ]);
    setTesting(null);
    setResult({
      printerId: printer.id,
      ok: outcome.ok,
      text: outcome.ok
        ? P.testOk(printer.name)
        : P.testFail(printer.name, P.reasons[outcome.reason]),
    });
  }

  if (!paired) return <p className="notice">{P.notHere}</p>;

  const options = (
    <>
      <option value="">{P.none}</option>
      {config.printers.map((printer) => (
        <option key={printer.id} value={printer.id}>
          {printer.name}
        </option>
      ))}
    </>
  );

  return (
    <div className="printers">
      {!canSend && <p className="notice">{P.noTransport}</p>}
      <p className="hint">{P.lead}</p>

      {config.printers.length === 0 && editing === null && <p>{P.empty}</p>}
      <ul className="printer-list">
        {config.printers.map((printer) => (
          <li key={printer.id} className="printer-row" data-printer={printer.name}>
            {editing !== null && editing !== 'new' && editing.id === printer.id ? (
              <PrinterForm
                initial={printer}
                label={P.editLabel(printer.name)}
                onSave={(saved) => {
                  printConfig.savePrinter(saved);
                  setEditing(null);
                }}
                onCancel={() => {
                  setEditing(null);
                }}
              />
            ) : (
              <>
                <div className="printer-info">
                  <strong>{printer.name}</strong>
                  <span className="hint">
                    {printer.host}:{printer.port} · {P.brands[printer.settings.model]} ·{' '}
                    {P.papers[printer.settings.paper]}
                  </span>
                </div>
                <div className="row">
                  <button
                    type="button"
                    className="btn btn-outline"
                    disabled={!canSend || testing !== null}
                    onClick={() => void test(printer)}
                  >
                    {testing === printer.id ? P.testing : P.test}
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    onClick={() => {
                      setEditing(printer);
                    }}
                  >
                    {P.edit}
                  </button>
                  {asking === printer.id ? (
                    <>
                      <span>{P.removeAsk(printer.name)}</span>
                      <button
                        type="button"
                        className="btn btn-outline"
                        onClick={() => {
                          printConfig.removePrinter(printer.id);
                          setAsking(null);
                        }}
                      >
                        {P.removeYes}
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost"
                        onClick={() => {
                          setAsking(null);
                        }}
                      >
                        {P.cancel}
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-ghost"
                      onClick={() => {
                        setAsking(printer.id);
                      }}
                    >
                      {P.remove}
                    </button>
                  )}
                </div>
                {result?.printerId === printer.id && (
                  <p
                    className={result.ok ? 'notice notice-ok' : 'notice notice-error'}
                    role={result.ok ? 'status' : 'alert'}
                  >
                    {result.text}
                  </p>
                )}
              </>
            )}
          </li>
        ))}
      </ul>

      {editing === 'new' ? (
        <PrinterForm
          initial={null}
          label={P.addLabel}
          onSave={(saved) => {
            printConfig.savePrinter(saved);
            setEditing(null);
          }}
          onCancel={() => {
            setEditing(null);
          }}
        />
      ) : (
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => {
            setEditing('new');
          }}
        >
          {P.add}
        </button>
      )}

      {config.printers.length > 0 && (
        <section className="printer-assign" aria-labelledby="printer-assign-title">
          <h3 id="printer-assign-title">{P.assignTitle}</h3>
          <p className="hint">{P.assignHelp}</p>
          <div className="field">
            <label htmlFor="assign-receipts">{P.receipts}</label>
            <select
              id="assign-receipts"
              value={config.receipts ?? ''}
              onChange={(e) => {
                printConfig.assignReceipts(e.target.value === '' ? null : e.target.value);
              }}
            >
              {options}
            </select>
          </div>
          {stations.length === 0 && <p className="hint">{P.noStations}</p>}
          {stations.map((station) => (
            <div className="field" key={station.id}>
              <label htmlFor={`assign-${station.id}`}>{station.name}</label>
              <select
                id={`assign-${station.id}`}
                value={config.stations[station.id] ?? ''}
                onChange={(e) => {
                  printConfig.assignStation(
                    station.id,
                    e.target.value === '' ? null : e.target.value,
                  );
                }}
              >
                {options}
              </select>
            </div>
          ))}
        </section>
      )}

      <PrintJobs />
    </div>
  );
}
