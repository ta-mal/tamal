import { type PrintingConfig, printerFor } from '../../../print/config';
import { S } from '../../../strings';
import type { UnsureTicket } from '../useOrderActions';

/**
 * #1038: under the red note of a ticket that did not come out, one button for each other printer
 * of this device: "Enviar la comanda de Cocina a Barra". Nothing shows when there is no other.
 * TODO: #1038 the same for bills and receipts, a held job in "Impresiones", and printing by itself
 * when the printer comes back.
 */
export function RerouteOffer({
  failures,
  config,
  busy,
  onReroute,
}: {
  failures: readonly UnsureTicket[];
  config: PrintingConfig;
  busy: boolean;
  onReroute: (
    ticket: UnsureTicket,
    to: { printerId: string; name: string; fromName: string | null },
  ) => void;
}) {
  return (
    <>
      {failures.map((ticket) => {
        const own = printerFor(config, { to: 'station', stationId: ticket.stationId });
        return config.printers
          .filter((printer) => printer.id !== own?.id)
          .map((printer) => (
            <button
              key={`${ticket.stationId}:${printer.id}`}
              type="button"
              className="btn btn-outline btn-pos"
              data-testid="reroute"
              disabled={busy}
              onClick={() => {
                onReroute(ticket, {
                  printerId: printer.id,
                  name: printer.name,
                  fromName: own?.name ?? null,
                });
              }}
            >
              {S.pos.ticket.rerouteTo(ticket.stationName, printer.name)}
            </button>
          ));
      })}
    </>
  );
}
