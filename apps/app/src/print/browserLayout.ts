import { composeTicket, type ComposedLine, type Ticket } from '@tamal/escpos';
import { qrPath } from '../manager/qrPath';

/**
 * A ticket laid out for the browser's print dialog (TM-1406): the same lines the thermal
 * printer would get (`composeTicket`, so wrapping, columns and the copy marks are the same),
 * as plain monospace text on 80 mm paper.
 *
 * `@tamal/tickets` stays the one place that decides what a ticket says; this file only decides
 * how a composed line looks on a page. The page rules are in `browserPrint.css`.
 */

/** Characters per line on 80 mm paper: what an Epson TM prints, and what the CSS is sized for. */
export const PAPER_COLUMNS = 42;

/** The lines of a ticket for the page. Windows-1252 has the ñ and the accents. */
export function pageLines(ticket: Ticket, columns: number = PAPER_COLUMNS): ComposedLine[] {
  return composeTicket(ticket, { columns, codePage: 'cp1252' }).lines;
}

/** The CSS classes of one line: bold, double height or width, white on black. */
export function lineClass(line: ComposedLine): string {
  const names = ['pl'];
  if (line.bold) names.push('pl-bold');
  if (line.size === 'tall' || line.size === 'big') names.push('pl-tall');
  if (line.size === 'wide' || line.size === 'big') names.push('pl-wide');
  if (line.invert) names.push('pl-invert');
  return names.join(' ');
}

/** What the page would show as text, one line each: for tests and for the test stub. */
export function pageText(ticket: Ticket, columns: number = PAPER_COLUMNS): string {
  return pageLines(ticket, columns)
    .map((line) => (line.qr === undefined ? ' '.repeat(line.pad) + line.text : `[QR] ${line.qr}`))
    .join('\n');
}

const SVG = 'http://www.w3.org/2000/svg';

function qrNode(doc: Document, data: string): Element {
  const { size, path } = qrPath(data);
  const svg = doc.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', `0 0 ${String(size)} ${String(size)}`);
  svg.setAttribute('class', 'pl-qr');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'QR');
  const shape = doc.createElementNS(SVG, 'path');
  shape.setAttribute('d', path);
  shape.setAttribute('shape-rendering', 'crispEdges');
  svg.appendChild(shape);
  return svg;
}

/** The element the print dialog prints: one ticket, lines in order. */
export function ticketElement(doc: Document, ticket: Ticket): HTMLElement {
  const root = doc.createElement('div');
  root.className = 'print-ticket';
  root.dataset.kind = ticket.kind;
  root.dataset.title = ticket.title;
  for (const line of pageLines(ticket)) {
    if (line.qr !== undefined) {
      const wrap = doc.createElement('div');
      wrap.className = 'pl pl-qrwrap';
      wrap.appendChild(qrNode(doc, line.qr));
      root.appendChild(wrap);
      continue;
    }
    const node = doc.createElement('div');
    node.className = lineClass(line);
    node.style.paddingLeft = `${String(line.pad)}ch`;
    // An empty line still takes its height.
    node.textContent = line.text === '' ? '\u00a0' : line.text;
    root.appendChild(node);
  }
  return root;
}
