# 07 - Printing: tickets, printers and the print queue

Date: 2026-12-14. Ticket: #167. What Tamal prints, on which printers, and how a ticket gets from a
screen to paper. This describes what is on main; the list of what is not built yet is section 8.

**Not proven on hardware.** Everything here is tested against printers that are programs
(`apps/app/src/print/transport.testing.ts`). No Epson, Star or generic printer has printed a line
of it yet: the real-printer checks (H4 to H12 in `04-client-stack.md`) are still to do.

## 1. The pieces

```
a document of the contract (Order, ShiftReport)
   │  @tamal/tickets      kitchenTicket, billTicket, receiptTicket, shiftReportTicket, testTicket
   ▼
Ticket                    a layout: text, rows, rules. No printer in it. Plain JSON.
   │  @tamal/escpos       composeTicket + encodeTicket(ticket, profile): the bytes of one printer
   ▼
apps/app/src/print
   queue.ts       the seam the POS prints through: PrintDriver.print(job) -> ok | why not
   routing.ts     the driver the POS gets: finds the printer, encodes, hands bytes to the transport
   transport.ts   PrinterTransport: bytes to host:port. The native shell provides it (H2)
   config.ts      the printers of THIS device and what each prints (localStorage)
   jobQueue.ts    tickets nobody waits on: held, retried, a reprint marked as a copy
   PrintersScreen, PrinterForm, PrintJobs      what a person sees
```

The ticket templates, the encoders and the golden files are in `packages/tickets` and
`packages/escpos`; their rules (accents, 58 and 80 mm, Epson, Star, generic) are in those
packages' tests, not repeated here.

## 2. The printers of a device

A printer's address is a fact of the restaurant's network, and whether a device reaches it is a
fact of that device. So the printers live on the device (`localStorage`, key
`tamal.print.config`), not on the server: the contract's `Station` says the printer behind it is
configured on each device, and has no printer anywhere.

Per printer: a name, an address (an IPv4 address or a name like `cocina.local`; nothing else is
accepted), a port (9100 by default), a brand (Epson, Star in ESC/POS mode, Star in its own mode,
other) and a paper (80 or 58 mm). Everything else (columns, code page, cut, drawer pin) takes the
brand's default (`resolveProfile`).

Assignments: each station of the tablet's location has one printer or none; "Cuenta y recibos" has
one printer or none. A value read back from storage that is not understood is dropped, never
thrown.

The screen is **Impresoras**, a place of the POS family, for whoever holds `pos.void` (owner,
admin, manager). The printers belong to the tablet and a PIN session never holds
`devices.manage`, which is why it is not under Dispositivos. In the manager's browser the place
says the printers are set up on each tablet.

"Probar impresión" prints the test page (every Spanish letter, a ruler as long as the printer's
columns, an amount at the right edge, big and inverted text) on that printer, whatever it is
assigned to, and says why in words when it does not come out.

## 3. How a ticket reaches a printer

`createRoutingDriver` is the driver of the POS seam (`setPrintDriver`, installed at start):

1. A station's ticket goes to the printer assigned to that station; the bill, the receipt and the
   shift report (`job.document`) go to the "Cuenta y recibos" printer.
2. No printer for it, or a printer but no transport (a browser): `no_printer`, nothing sent.
3. A device with no printer set up at all keeps using the shell's own `window.tamalPrinter`.
4. The ticket is laid out for that printer's paper and encoded in its commands; the transport sends
   the bytes and answers ok or why (`paper_out`, `offline`, `cover_open`, `timeout`).
5. A job id that went out is not sent again: a retry after a late answer must not print twice or
   pulse the cash drawer twice. A job that failed is not remembered, so its retry goes out.
   (The transport of the native shell must do the same: it is part of its contract, see
   `transport.ts`.)

The kitchen ticket ("Enviar"), the bill and the receipt keep their callers' rules (`orderStore.ts`):
the caller waits for the outcome, marks lines sent or records `precheck_printed`,
`receipt_printed` or `print_failed` only when paper came out. They do not go through the queue,
because a ticket held for later would be printed twice by the next "Enviar".

## 4. The queue

`jobQueue.ts` is for tickets nobody waits on. Today: the corte ("Imprimir corte", after closing a
shift) and the reprints of the screen "Impresiones". A job is saved on the device
(`tamal.print.queue`) and is in one state:

| State       | Means                                  | Then                                          |
| ----------- | -------------------------------------- | --------------------------------------------- |
| `waiting`   | its turn, or a retry already scheduled |                                               |
| `printing`  | the driver has it                      |                                               |
| `printed`   | the printer took it                    | final                                         |
| `failed`    | nothing reached the paper              | a person retries or discards                  |
| `uncertain` | some of it may be on paper             | a person confirms it or reprints it as a copy |

- One job at a time, in order. A job id the queue already has changes nothing.
- A printer that does not answer (`offline`, `paper_out`, `cover_open`): the job waits and is tried
  again after 2, 10, 30 and 60 seconds, then it is `failed`. `no_printer` is `failed` at once.
- A `timeout` is `uncertain`: the printer may have printed. The queue never sends it again.
- The app closes while a job is `printing`: on the next start it is `uncertain`. A job held for more
  than 10 minutes when the app starts is `failed` ("stale"): it does not come out by itself in the
  middle of a service.
- A reprint is a new job (`<id>:copy:<n>`) whose ticket is marked `copy` (REIMPRESIÓN at the top and
  the bottom) and never opens the cash drawer.
- The screen lists the last 50 jobs with the actions that fit their state: Reintentar, Sí salió bien,
  Reimprimir como copia, Descartar, and Reintentar todas.

## 5. The transport (what the native shell must provide)

A browser cannot open a raw TCP connection. The shell sets `window.tamalPrinterTransport` with
`send({ host, port, bytes, jobId })`, which answers `{ ok: true }` or `{ ok: false, reason }` and
never throws for a printer that does not answer. The shell also decides which addresses it may open (never loopback, link-local or public ones) and installs the object where page scripts cannot overwrite it (`# TODO: #167` in `transport.ts`). Tests and the browser tests plug in a fake. Until a
shell provides one, the printers screen saves printers and assignments and says tests need the
tablet's app.

## 6. Reading what the paper says (before a job built, end of job not)

The transport may have `readStatus({ host, port })`, answering the printer's status
(`PrinterStatus` of `@tamal/escpos`, or null when it stays silent). The routing driver asks it
before every job and for `ready()`: paper out, cover open, or offline (a fault counts as offline)
sends nothing and answers that reason, so the red note names it. A shell that cannot read it
leaves it out, and a silent printer or a failed read never blocks a job. The native shell
(H2) builds the bytes and the read; the fake transport has a `status` to set in tests.

Not built: asking after the job and the completion mark. Until then `ok` means the transport
handed the printer the whole job.

## 7. Words people read

Spanish (Mexico), in `apps/app/src/print/printStrings.ts`, each set marked as a proposed DECISION
(`docs/decisions/pos-sync.md`).

## 8. Not built yet

- The native transport and printer plugin (`capacitor-printer`): waits on the Android tablet check H2.
- Real-printer checks H4 to H12 (Star and Epson, accents, drawer).
- Opening the cash drawer on a cash payment is in the receipt ticket (`openDrawer`) and the routing
  driver sends it; it has not been tried on a drawer.
- Asking the printer for the end of a job (section 6; its state before a job is built).
- Sending a held job to another printer; printing by itself when a printer comes back after the retries ended (about a minute and a half).
- Finding printers on the network by themselves: an address is typed.
- A printer permission in the contract, and printers shared between tablets.
