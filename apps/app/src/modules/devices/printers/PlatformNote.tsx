import { previewProfile } from '@tamal/escpos';
import { testTicket } from '@tamal/tickets';
import type { PlatformKind } from '../../../platform';
import { describeProfile } from '../../../printing/service';
import { printWithSystemDialog } from '../../../printing/systemPrint';
import { es } from '../../../strings';
import { Button } from '../../../ui/Button';
import { Icon } from '../../../ui/Icon';

/**
 * What works where, said plainly. A browser cannot reach a network printer, and no amount
 * of setup changes that, so the screen says it first and offers what a browser can do: the
 * system's own print dialog.
 */

type Row = keyof typeof es.printers.platform.rows;

/** Which row of the table this device is. A desktop shell does not say Windows or Mac. */
function rowsOf(kind: PlatformKind): readonly Row[] {
  if (kind === 'desktop') return ['windows', 'mac'];
  return [kind === 'web' ? 'web' : kind];
}

const ROWS: readonly Row[] = ['ios', 'android', 'windows', 'mac', 'web'];

export function WhereItWorks({ kind }: { kind: PlatformKind }) {
  const text = es.printers.platform;
  const here = rowsOf(kind);
  return (
    <table className="where">
      <caption>{text.whereTitle}</caption>
      <thead>
        <tr>
          <td />
          <th scope="col">{text.network}</th>
          <th scope="col">{text.usb}</th>
        </tr>
      </thead>
      <tbody>
        {ROWS.map((row) => (
          <tr key={row} className={here.includes(row) ? 'where-here' : undefined}>
            <th scope="row">
              {text.rows[row]}
              {here.includes(row) && (
                <span className="status-pill status-pill-neutral">{text.here}</span>
              )}
            </th>
            <td>{row === 'web' ? text.browserOnly : text.yes}</td>
            <td>{row === 'web' ? text.no : text.later}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** The test page through the system's print dialog: what a browser can do. */
export function printTestWithSystem(): void {
  const profile = previewProfile(80);
  printWithSystemDialog({
    profile,
    ticket: testTicket({
      printerName: es.printers.platform.system,
      settings: describeProfile(profile),
      columns: profile.columns,
      printedAt: new Date().toISOString(),
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    }),
  });
}

export function BrowserNote() {
  const text = es.printers.platform;
  return (
    <section className="panel panel-note" aria-labelledby="browser-note-title">
      <span className="panel-icon">
        <Icon name="info" />
      </span>
      <div className="panel-text">
        <h2 id="browser-note-title">{text.browserTitle}</h2>
        <p>{text.browserBody}</p>
        <Button icon="printer" onClick={printTestWithSystem}>
          {text.trySystem}
        </Button>
      </div>
    </section>
  );
}
