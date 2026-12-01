import { previewProfile, type PrinterProfile, resolveProfile, type Ticket } from '@tamal/escpos';
import { testTicket } from '@tamal/tickets';
import { SAMPLE_TICKETS, type SampleTicketId } from '@tamal/tickets/samples';
import { useMemo, useState } from 'react';
import { useServices } from '../../../app/services';
import { describeProfile } from '../../../printing/service';
import { TicketPreview } from '../../../printing/TicketPreview';
import { usePrinterConfig, usePrinting } from '../../../printing/usePrinting';
import { es } from '../../../strings';
import { Button } from '../../../ui/Button';
import { SelectField } from '../../../ui/Field';

/**
 * How each thing Tamal prints will come out on each printer of this device, with sample
 * data: a person setting up a 58 mm kitchen printer sees a 58 mm kitchen ticket before any
 * paper is spent. It is the same preview a cashier will see before printing a real bill.
 */

type SampleId = SampleTicketId | 'testPage';

const SAMPLES: readonly SampleId[] = [
  'kitchen',
  'kitchenAddition',
  'kitchenVoid',
  'bill',
  'receipt',
  'receiptSplit',
  'receiptCheck',
  'shiftReport',
  'testPage',
];

/** A fixed moment for the sample test page, so the preview does not change while it is read. */
const SAMPLE_TIME = '2026-12-01T13:42:00-06:00';

function sampleTicket(id: SampleId, name: string, profile: PrinterProfile): Ticket {
  if (id !== 'testPage') return SAMPLE_TICKETS[id]();
  return testTicket({
    printerName: name,
    settings: describeProfile(profile),
    columns: profile.columns,
    printedAt: SAMPLE_TIME,
    timeZone: 'America/Mexico_City',
  });
}

export function Samples() {
  const { printers } = usePrinterConfig();
  const printing = usePrinting();
  const { toasts } = useServices();
  const [sample, setSample] = useState<SampleId>('kitchen');
  const [on, setOn] = useState('paper-80');

  const targets = [
    ...printers.map((printer) => ({ value: printer.id, label: printer.name })),
    { value: 'paper-80', label: es.printers.samples.plain80 },
    { value: 'paper-58', label: es.printers.samples.plain58 },
  ];
  const chosen = targets.some((target) => target.value === on) ? on : 'paper-80';
  const printer = printers.find((each) => each.id === chosen);

  const { ticket, profile } = useMemo(() => {
    const resolved =
      printer === undefined
        ? previewProfile(chosen === 'paper-58' ? 58 : 80)
        : resolveProfile(printer.settings);
    const name = printer?.name ?? es.printers.form.namePlaceholder;
    return { profile: resolved, ticket: sampleTicket(sample, name, resolved) };
  }, [sample, chosen, printer]);

  return (
    <div className="samples">
      <div className="samples-pick">
        <SelectField
          label={es.printers.samples.which}
          value={sample}
          options={SAMPLES.map((id) => ({ value: id, label: es.printers.samples.names[id] }))}
          onChange={setSample}
        />
        <SelectField
          label={es.printers.samples.on}
          value={chosen}
          options={targets}
          onChange={setOn}
        />
      </div>
      <div className="samples-paper">
        <TicketPreview ticket={ticket} profile={profile} />
      </div>
      {/* On paper too, to see it on the real printer: a sample is a ticket like any other. */}
      {printer !== undefined && printing.isAvailable && (
        <Button
          icon="printer"
          onClick={() => {
            printing.print({ ticket, route: { to: 'printer', printerId: printer.id } });
            toasts.show({ text: es.printers.samples.sent(printer.name) });
          }}
        >
          {es.printers.samples.print(printer.name)}
        </Button>
      )}
      <p className="fine-print">{es.printers.samples.note}</p>
    </div>
  );
}
