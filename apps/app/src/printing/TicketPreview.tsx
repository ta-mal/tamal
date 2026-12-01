import { composeTicket, type PrinterProfile, type Ticket } from '@tamal/escpos';
import { useMemo } from 'react';
import { es } from '../strings';
import './ticket-preview.css';

interface TicketPreviewProps {
  ticket: Ticket;
  /** The printer it is laid out for: its paper width and its code page. */
  profile: Pick<PrinterProfile, 'columns' | 'codePage'>;
  /** Read by a screen reader before the lines. Default: "Vista previa del ticket". */
  label?: string;
}

/** The column counts a printer can have (`@tamal/escpos`, `PRINTER_MODELS`): one class each. */
const WIDTHS = new Set([30, 32, 42, 48]);

/**
 * A ticket on the screen as it will be on paper.
 *
 * It renders the very lines the printer gets (`composeTicket`): the same wrapping, the same
 * columns, and the same replacement of a character the printer's code page lacks. Nothing is
 * laid out again here, so the preview cannot disagree with the paper.
 *
 * The page's content security policy allows no inline style, so every size is a class.
 */
export function TicketPreview({ ticket, profile, label }: TicketPreviewProps) {
  const composed = useMemo(() => composeTicket(ticket, profile), [ticket, profile]);
  const columns = WIDTHS.has(composed.columns) ? composed.columns : 48;
  return (
    <div className="ticket-wrap">
      <div
        className={`ticket ticket-${columns}`}
        role="group"
        aria-label={label ?? es.printing.preview}
      >
        {composed.lines.map((line, index) => (
          // A ticket never reorders its lines: the position is the identity.
          <div
            key={index}
            className={['ticket-line', `ticket-${line.size}`, line.bold ? 'ticket-bold' : '']
              .filter(Boolean)
              .join(' ')}
          >
            <span className="ticket-run">
              {' '.repeat(line.pad)}
              {line.invert ? <span className="ticket-invert">{line.text}</span> : line.text}
              {/* An empty line still takes its height. */}
              {line.text === '' && ' '}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
