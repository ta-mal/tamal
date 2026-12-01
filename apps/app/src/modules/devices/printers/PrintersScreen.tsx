import type { StationKind } from '@tamal/api-client';
import { resolveProfile } from '@tamal/escpos';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useServices } from '../../../app/services';
import { apiQuery } from '../../../data/queries';
import type { KnownStation, PrinterConfig, PrintingConfig } from '../../../printing/config';
import type { FailureCause } from '../../../printing/driver';
import type { PrinterHealth, PrintJob } from '../../../printing/queue';
import { UNKNOWN_HEALTH } from '../../../printing/queue';
import { describeProfile } from '../../../printing/service';
import {
  usePrinterConfig,
  usePrinterHealth,
  usePrinting,
  usePrintJobs,
} from '../../../printing/usePrinting';
import { usePermissions, useUser } from '../../../session/useSession';
import { moduleLabel, sectionText } from '../../../shell/labels';
import { Panes } from '../../../shell/Panes';
import { ScreenHeader } from '../../../shell/ScreenHeader';
import { es } from '../../../strings';
import { Button, IconButton } from '../../../ui/Button';
import { SelectField } from '../../../ui/Field';
import { Icon, type IconName } from '../../../ui/Icon';
import { Sheet } from '../../../ui/Sheet';
import { modulePath, visibleSections } from '../../access';
import { SectionList, usePlace } from '../../ModulePlaceholder';
import { moduleById } from '../../registry';
import { BrowserNote, WhereItWorks } from './PlatformNote';
import { PrinterForm } from './PrinterForm';
import { Samples } from './Samples';
import '../../../printing/print-jobs.css';
import './printers.css';

/**
 * `/dispositivos/impresoras`: the printers of THIS device. Add one by its address on the
 * network, see whether it answers, print a test, and choose what each one prints.
 *
 * Nothing here goes to the server: a printer is a fact of this device and of the network it
 * is on (`printing/config.ts` says why). The stations to choose from are the server's.
 */

type Tone = 'ok' | 'danger' | 'pending' | 'neutral';

/** What the label next to a printer says, from the last look at it. */
function healthLabel(health: PrinterHealth, available: boolean): { text: string; tone: Tone } {
  const text = es.printers.health;
  if (!available) return { text: text.browser, tone: 'neutral' };
  switch (health.state) {
    case 'unknown':
      return { text: text.unknown, tone: 'neutral' };
    case 'checking':
      return { text: text.checking, tone: 'neutral' };
    case 'unreachable':
      return { text: text.unreachable, tone: 'danger' };
    case 'problem':
      return { text: PROBLEM_LABEL[health.cause ?? 'failed'] ?? text.fault, tone: 'danger' };
    case 'ready':
      if (health.paperLow) return { text: text.paperLow, tone: 'pending' };
      return health.reports === false
        ? { text: text.readySilent, tone: 'neutral' }
        : { text: text.ready, tone: 'ok' };
  }
}

/** The problems a printer names itself. Any other is "with an error". */
const PROBLEM_LABEL: Readonly<Partial<Record<FailureCause, string>>> = {
  paper_out: es.printers.health.paper_out,
  cover_open: es.printers.health.cover_open,
  offline: es.printers.health.offline,
};

const STATION_ICON: Readonly<Record<StationKind, IconName>> = {
  kitchen: 'pot',
  bar: 'cart',
  other: 'printer',
};

/** What a printer prints on this device, in words: "Cocina, Barra, cuentas y tickets". */
function usesOf(printer: PrinterConfig, config: PrintingConfig, stations: readonly KnownStation[]) {
  const names = stations
    .filter((station) => config.stations[station.id] === printer.id)
    .map((station) => station.name);
  if (config.receipts === printer.id) names.push(es.printers.routes.receipts);
  return names;
}

interface PrinterCardProps {
  printer: PrinterConfig;
  uses: readonly string[];
  health: PrinterHealth;
  /** The newest test print or drawer pulse sent to this printer from this screen. */
  lastJob: PrintJob | undefined;
  hasDrawer: boolean;
  available: boolean;
  onTest: () => void;
  onCheck: () => void;
  onDrawer: () => void;
  onEdit: () => void;
}

function PrinterCard(props: PrinterCardProps) {
  const { printer, uses, health, lastJob, hasDrawer, available } = props;
  const profile = resolveProfile(printer.settings);
  const label = healthLabel(health, available);
  const trouble = health.state === 'problem' || health.state === 'unreachable';
  const busy = lastJob !== undefined && ['queued', 'printing', 'retrying'].includes(lastJob.state);
  return (
    <li className="panel printer" aria-label={printer.name}>
      <div className="printer-head">
        <span className="panel-icon">
          <Icon name="printer" />
        </span>
        <div className="panel-text">
          <h3>{printer.name}</h3>
          <p className="printer-meta">
            {es.printers.address(printer.target.host, printer.target.port)}
            {' · '}
            {describeProfile(profile)}
          </p>
          <p className="printer-meta">
            {uses.length > 0 ? es.printers.uses(uses.join(', ')) : es.printers.usesNothing}
          </p>
        </div>
        <span className={`status-pill status-pill-${label.tone}`}>{label.text}</span>
      </div>

      {trouble && health.cause !== null && (
        <p className="note note-danger">
          <Icon name="alert" />
          <span>{es.printing.causes[health.cause]}</span>
        </p>
      )}
      {health.state === 'ready' && health.reports === false && (
        <p className="note">
          <Icon name="info" />
          <span>{es.printers.healthSilentNote}</span>
        </p>
      )}
      {lastJob !== undefined && (
        <p className="printer-job" role="status">
          <span className={`status-pill status-pill-${JOB_TONE[lastJob.state]}`}>
            {es.printing.states[lastJob.state]}
          </span>
          <span>
            {lastJob.ticket.title}
            {/* Said once: the note above already gives the printer's own trouble. */}
            {lastJob.cause !== null &&
              !(trouble && health.cause === lastJob.cause) &&
              `. ${es.printing.causes[lastJob.cause]}`}
            {lastJob.state === 'sent' && `. ${es.printing.sentNote}`}
          </span>
        </p>
      )}

      <div className="printer-actions">
        <Button icon="printer" disabled={!available || busy} onClick={props.onTest}>
          {es.printers.test}
        </Button>
        {hasDrawer && (
          <Button icon="drawer" disabled={!available || busy} onClick={props.onDrawer}>
            {es.printers.openDrawer}
          </Button>
        )}
        <Button disabled={!available || health.state === 'checking'} onClick={props.onCheck}>
          {es.printers.check}
        </Button>
        <Button onClick={props.onEdit}>{es.printers.edit}</Button>
      </div>
    </li>
  );
}

const JOB_TONE: Readonly<Record<PrintJob['state'], Tone>> = {
  queued: 'neutral',
  printing: 'neutral',
  retrying: 'pending',
  printed: 'ok',
  sent: 'ok',
  failed: 'danger',
  uncertain: 'danger',
  cancelled: 'neutral',
};

/** The stations of this location: the server's when it answers, else the ones last seen. */
function useStations(): { stations: readonly KnownStation[]; fromMemory: boolean } {
  const { api, printing } = useServices();
  const user = useUser();
  const { knownStations } = usePrinterConfig();
  const query = useQuery(apiQuery(api, 'listStations', { query: { limit: 200 } }));
  const locationId = user.location?.id;
  const data = query.data;

  useEffect(() => {
    if (data === undefined) return;
    printing.config.rememberStations(
      data.items.filter(
        (station) =>
          station.is_active !== false &&
          (locationId === undefined || station.location_id === locationId),
      ),
    );
  }, [data, locationId, printing.config]);

  // Not while the first answer is on its way: only once it is clear none is coming.
  return {
    stations: knownStations,
    fromMemory: data === undefined && query.fetchStatus !== 'fetching',
  };
}

const NONE = 'none';

function RoutesPanel({ stations, fromMemory }: ReturnType<typeof useStations>) {
  const { config: store } = usePrinting();
  const config = usePrinterConfig();
  const text = es.printers.routes;
  const options = [
    { value: NONE, label: text.none },
    ...config.printers.map((printer) => ({ value: printer.id, label: printer.name })),
  ];
  const noPrinters = config.printers.length === 0;
  return (
    <section className="panel routes" aria-labelledby="routes-title">
      <div className="panel-text">
        <h2 id="routes-title">{text.title}</h2>
        <p>{noPrinters ? text.needPrinter : text.lead}</p>
      </div>
      {fromMemory && stations.length > 0 && <p className="note">{text.offline}</p>}
      <ul className="routes-list">
        {stations.map((station) => (
          <li key={station.id} className="route">
            <span className="row-icon">
              <Icon name={STATION_ICON[station.kind]} />
            </span>
            <SelectField
              label={`${station.name} · ${text.stationKinds[station.kind]}`}
              value={config.stations[station.id] ?? NONE}
              options={options}
              disabled={noPrinters}
              onChange={(value) => {
                store.assignStation(station.id, value === NONE ? null : value);
              }}
            />
          </li>
        ))}
        <li className="route">
          <span className="row-icon">
            <Icon name="receipt" />
          </span>
          <SelectField
            label={text.receipts}
            hint={text.receiptsHint}
            value={config.receipts ?? NONE}
            options={options}
            disabled={noPrinters}
            onChange={(value) => {
              store.assignReceipts(value === NONE ? null : value);
            }}
          />
        </li>
      </ul>
      {stations.length === 0 && <p className="fine-print">{text.noStations}</p>}
    </section>
  );
}

export function PrintersScreen() {
  const module = moduleById('devices');
  const sections = visibleSections(module, usePermissions());
  const text = sectionText(module, { id: 'printers' });
  const place = usePlace();
  const { platform, toasts } = useServices();
  const printing = usePrinting();
  const config = usePrinterConfig();
  const health = usePrinterHealth();
  const jobs = usePrintJobs();
  const stationData = useStations();
  /** Which printer the form is for, and a number that changes each time it opens. */
  const [form, setForm] = useState<{ printer: PrinterConfig | null; turn: number }>({
    printer: null,
    turn: 0,
  });
  const [formOpen, setFormOpen] = useState(false);
  const [samplesOpen, setSamplesOpen] = useState(false);
  const available = printing.isAvailable;

  // A look at each printer when the screen opens and whenever one is added or moved.
  const addresses = config.printers
    .map((printer) => `${printer.id}@${printer.target.host}:${printer.target.port}`)
    .join(' ');
  useEffect(() => {
    if (!available) return;
    for (const printer of printing.config.getState().printers)
      void printing.queue.check(printer.id);
  }, [addresses, available, printing]);

  const openForm = (printer: PrinterConfig | null) => {
    setForm((current) => ({ printer, turn: current.turn + 1 }));
    setFormOpen(true);
  };

  /** The newest job of this screen's own for a printer: a test page or a drawer pulse. */
  const lastJobOf = (printer: PrinterConfig) =>
    jobs.findLast(
      (job) =>
        job.printerId === printer.id &&
        (job.ticket.kind === 'test' || job.ticket.kind === 'drawer'),
    );

  const main = (
    <div className="pane-pad printers">
      {!available && <BrowserNote />}

      {available && (
        <section className="printers-list" aria-labelledby="printers-title">
          <div className="printers-head">
            <div className="panel-text">
              <h2 id="printers-title">{es.printers.listTitle}</h2>
              <p>{es.printers.lead}</p>
            </div>
            <Button
              variant="primary"
              icon="plus"
              onClick={() => {
                openForm(null);
              }}
            >
              {es.printers.add}
            </Button>
          </div>

          {config.printers.length === 0 ? (
            <div className="panel printers-empty">
              <span className="state-icon">
                <Icon name="printer" />
              </span>
              <h3>{es.printers.emptyTitle}</h3>
              <p>{es.printers.emptyBody}</p>
            </div>
          ) : (
            <ul className="printer-cards">
              {config.printers.map((printer) => (
                <PrinterCard
                  key={printer.id}
                  printer={printer}
                  uses={usesOf(printer, config, stationData.stations)}
                  health={health[printer.id] ?? UNKNOWN_HEALTH}
                  lastJob={lastJobOf(printer)}
                  hasDrawer={config.receipts === printer.id}
                  available={available}
                  onTest={() => {
                    printing.testPrint(printer);
                  }}
                  onCheck={() => {
                    void printing.queue.check(printer.id);
                  }}
                  onDrawer={() => {
                    printing.openDrawer({ to: 'printer', printerId: printer.id });
                  }}
                  onEdit={() => {
                    openForm(printer);
                  }}
                />
              ))}
            </ul>
          )}
        </section>
      )}

      {available && <RoutesPanel {...stationData} />}

      {/* Where the samples have no pane of their own (a phone, a tablet upright). */}
      <div className="samples-open">
        <Button
          block
          icon="receipt"
          onClick={() => {
            setSamplesOpen(true);
          }}
        >
          {es.printers.samples.open}
        </Button>
      </div>

      <details className="panel where-panel" open={!available}>
        <summary>
          {es.printers.platform.whereTitle}
          <Icon name="chevron" />
        </summary>
        <WhereItWorks kind={platform.kind} />
      </details>
    </div>
  );

  return (
    <>
      <ScreenHeader
        title={text.label}
        wideTitle={moduleLabel(module)}
        subtitle={place}
        {...(sections.length > 1
          ? { back: { to: modulePath(module), label: es.common.back } }
          : {})}
        actions={<IconButton icon="list" label={es.printers.jobs} onClick={printing.panel.open} />}
      />
      <Panes
        {...(sections.length > 1
          ? {
              listLabel: es.placeholder.sectionsTitle,
              list: <SectionList module={module} sections={sections} />,
            }
          : {})}
        main={main}
        asideLabel={es.printers.samples.title}
        aside={
          <div className="pane-pad">
            <h2 className="pane-title">{es.printers.samples.title}</h2>
            <Samples />
          </div>
        }
      />

      <PrinterForm
        key={form.turn}
        open={formOpen}
        printer={form.printer}
        others={config.printers.filter((printer) => printer.id !== form.printer?.id)}
        onClose={() => {
          setFormOpen(false);
        }}
        onSave={(printer) => {
          printing.config.savePrinter(printer);
          setFormOpen(false);
          toasts.show({ text: es.printers.saved(printer.name), tone: 'ok' });
        }}
        onRemove={(printer) => {
          printing.config.removePrinter(printer.id);
          setFormOpen(false);
          toasts.show({ text: es.printers.removed(printer.name) });
        }}
      />

      <Sheet
        open={samplesOpen}
        onClose={() => {
          setSamplesOpen(false);
        }}
        title={es.printers.samples.title}
      >
        <Samples />
      </Sheet>
    </>
  );
}
