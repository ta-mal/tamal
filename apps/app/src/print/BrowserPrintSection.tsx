import { useState } from 'react';
import { useStations } from '../local/useStations';
import { P } from './printStrings';
import { browserPrint, printBrowserTest, useBrowserPrint } from './service';

/**
 * TM-1406: this computer prints from the browser. Which stations' comandas and whether the bill
 * come out here is the computer's own setting, like the printers of the native shell.
 */
export function BrowserPrintSection() {
  const settings = useBrowserPrint();
  const stations = useStations();
  const [testing, setTesting] = useState(false);

  async function test() {
    setTesting(true);
    await printBrowserTest(P.browser.testName);
    setTesting(false);
  }

  return (
    <section className="printer-assign browser-print" aria-labelledby="browser-print-title">
      <h3 id="browser-print-title">{P.browser.title}</h3>
      <p className="hint">{P.browser.help}</p>
      <label className="check">
        <input
          type="checkbox"
          checked={settings.enabled}
          onChange={(e) => {
            browserPrint.update({ enabled: e.target.checked });
          }}
        />{' '}
        {P.browser.enabled}
      </label>
      {settings.enabled && (
        <>
          <label className="check">
            <input
              type="checkbox"
              checked={settings.silent}
              onChange={(e) => {
                browserPrint.update({ silent: e.target.checked });
              }}
            />{' '}
            {P.browser.silent}
          </label>
          <p className="hint">{P.browser.silentHelp}</p>
          <h4>{P.browser.stations}</h4>
          {stations.map((station) => (
            <label className="check" key={station.id}>
              <input
                type="checkbox"
                checked={!settings.skipStations.includes(station.id)}
                onChange={(e) => {
                  browserPrint.setStation(station.id, e.target.checked);
                }}
              />{' '}
              {station.name}
            </label>
          ))}
          <label className="check">
            <input
              type="checkbox"
              checked={settings.bill}
              onChange={(e) => {
                browserPrint.update({ bill: e.target.checked });
              }}
            />{' '}
            {P.browser.bill}
          </label>
          <button
            type="button"
            className="btn btn-outline"
            disabled={testing}
            onClick={() => void test()}
          >
            {testing ? P.browser.testing : P.browser.test}
          </button>
        </>
      )}
    </section>
  );
}
