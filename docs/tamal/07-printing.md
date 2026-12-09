# 07 - Printing: tickets, printers and the print queue

Date: 2026-12-01. Ticket: #167. What Tamal prints, on which printers, how a ticket gets from a
screen to paper and what happens when it does not. For #166 (send to kitchen), #174 (close and
print the receipt) and #175 (cash shift report), which call this code: section 6.

**Not proven on hardware.** Everything here is tested against printers that are programs
(section 8). No Epson, Star or generic printer has printed a line of it yet: the checks are in
`04-client-stack.md`, section 9, H4 to H12.

## 1. The pieces

```
a document of the contract (Order, ShiftReport)
   │  @tamal/tickets      kitchenTicket, billTicket, receiptTicket, shiftReportTicket, testTicket
   ▼
Ticket                    a layout: text, rows, rules. No printer in it. Plain JSON.
   │  @tamal/escpos       composeTicket(ticket, profile): wrapped and aligned, as lines
   ▼
lines ──► encodeComposed ──► bytes of one printer (ESC/POS or Star Line Mode)
      └─► <TicketPreview>    the same lines on the screen (apps/app/src/printing)

apps/app/src/printing
   service.ts   services.printing: print(), openDrawer(), testPrint()      what a screen calls
   queue.ts     the jobs and their states, saved on the device
   driver.ts    one job as a conversation with the printer
   config.ts    the printers of this device and what each prints
   PrintJobs.tsx, TicketPreview.tsx, systemPrint.tsx                        what a person sees
platform.printer.connect()   open, write, read, close on one connection: Swift, Java, Rust
```

One layout, two renderers: the preview shows the lines the printer gets, including the
replacement of a character the printer's code page lacks, so it cannot disagree with the paper.

## 2. Templates

Pure functions in `packages/tickets`. Each takes whole documents of the contract and a
`TicketContext` (the restaurant's name, the location with its time zone and receipt header,
staff names by id, reason labels by code: all of it is in the POS snapshot).

| Template | Input | Prints |
|---|---|---|
| `kitchenTicket` | the order, a station, the lines to prepare, the lines of that station voided since | The station in big letters, table or channel, folio, time, waiter, guests, the order's note; each line with quantity, every modifier, the note in capitals and the seat. **ADICIÓN** in white on black when the station already has lines of the order; **CANCELACIÓN** and **NO PREPARAR** with the reason for voided lines. No prices. Rings the beeper. |
| `billTicket` | the order, optionally one check, optionally tip suggestions | Business name, legal name, RFC, address, phone; folio, date, table, guests, waiter; the lines that are not voided, with the modifiers that cost something and each line's own discount; discount, TOTAL, subtotal without IVA, IVA; the checks of a split; the footer; "no es un comprobante fiscal". |
| `receiptTicket` | the same, paid | The bill, plus each payment that stands (method, card digits or reference, tip, cash received, change), the tips, what is still due, and the check's fiscal state. `openDrawer` pulses the drawer first. |
| `shiftReportTicket` | a `ShiftReport` | Cashier, dates; sales, IVA, discounts, courtesies, voids, tips, counts of orders; by payment method; each cash movement with its reason, note and who; opening float, expected, counted, the difference named (sobrante, faltante); the count by denomination; two lines to sign. |
| `testTicket` | a printer's name and settings | Every Spanish letter, a ruler exactly as long as the paper is wide, a row with an amount at the right edge, double size, inverted. |

**No template does arithmetic on money.** It prints amounts the document already carries
(`amounts` of a line, `totals`, the fields of a payment, the report), formatted by
`format.ts`, which only moves digits. A test reads every amount on each printed ticket and
checks that it is on the document. Two consequences:

- Tip suggestions are an input (`tipSuggestions`), not computed here. `@tamal/money` has no
  function for them yet: #174 needs one there, with its rounding rule.
- "Consumo" (the sum before the discount) is not printed: `Totals` does not carry it.

A reprint is not a template: the queue sets `copy` on the ticket and the layout adds
**REIMPRESIÓN** at the top and at the bottom of any of them.

Samples of every ticket, built from documents whose amounts `@tamal/money` computed, are in
`packages/tickets/src/samples.ts`; their bytes and their text on four printers are the golden
files in `packages/tickets/src/__golden__/`, and the printers screen shows them.

## 3. Printers

A printer is described by data (`packages/escpos/src/profile.ts`), never by constants in the
encoder. A person picks a brand and a paper; the rest has defaults and sits under "Ajustes
finos".

| Brand in the app | Commands | 80 mm | 58 mm | Code page (number) | Its own beeper |
|---|---|---|---|---|---|
| Epson | ESC/POS | 42, or 48 | 30, or 32 | PC850 (2), PC858 (19), Windows-1252 (16), PC437 (0) | the drawer pulse [E2] |
| Star, ESC/POS mode | ESC/POS | 48, or 42 | 32, or 30 | the same numbers [S1] | `ESC GS BEL` |
| Star, its own mode | Star Line Mode (StarPRNT) | 48, or 42 | 32, or 30 | PC858 (4), Windows-1252 (32), PC437 (1) [S2] | `ESC GS BEL` |
| Other brand | ESC/POS, after `FS .` | 48, or 42 | 32, or 30 | as Epson | `ESC B n t` (unverified) |

- **Columns.** An Epson TM-T88 prints 42 characters on 80 mm paper and a TM-T20 prints 48
  [E2]. The default for Epson is 42: a 48-character line on a 42-column printer breaks in two,
  while 42 on a 48-column printer only leaves a margin. The test page's ruler shows which.
- **Accents.** Text is encoded one byte per character in the chosen code page. A character
  the page lacks becomes its replacement ("€" to "EUR"), then the same letter without its
  accent ("Á" to "A" on PC437), then "?": a column is never lost. "Sin acentos" sends no byte
  above 0x7E and no code page command at all: the choice that always prints something legible.
- **Cut.** Partial (`GS V 66 0`), full (`GS V 65 0`) or none (four lines of feed for the tear
  bar). Star: `ESC d 3`, `ESC d 2`.
- **Drawer.** `ESC p m 25 250` on pin 2 or 5; Star: `BEL` or `SUB`. Sent before the text.
- **Beeper.** After the cut, on kitchen tickets and the test page, on a printer set to have
  one. "Other brand" uses `ESC B 3 2`, which is in the manuals of low-cost kitchen printers
  and in neither Epson's nor Star's reference: off by default, and check H5 tries it.
- **`FS .`** (leave the two-byte character mode) is sent to "Other brand" only: without it a
  printer made for the Chinese market prints two accented letters as one Chinese character.
  If a stray "." appears at the top of a ticket on some model, that model ignores `FS`: note it.

Commands were checked on 2026-12-01 against the makers' own documents: [E1], [E2], [S1], [S2].
Each command in `encode.ts` and `status.ts` names its page.

## 4. One job is a conversation

A network printer takes a job with its cover open. So `driver.ts` never trusts "the bytes
left"; on one connection it:

1. **asks the printer how it is** (`DLE EOT 1` to `4`; Star: `ESC ACK SOH`). A problem it
   reports (no paper, cover open, error, paused) stops the job before a byte of it is sent;
2. **sends the job and a mark**: a command the printer only answers after working through
   everything before it (`GS r 1`; Star: `ESC GS ETX`, which waits for the motor to stop);
3. **waits for the mark's answer**: it came, the ticket is `printed`;
4. **asks again when it did not come**: the printer is fine, the ticket is `sent` (this
   printer does not confirm); it has a problem or went silent, the ticket is `uncertain`.

A printer that never answers the first question is not an error: it gets the job without the
mark and the ticket is `sent`. It is not asked again for two minutes, so it costs no wait on
every ticket. The same for a printer that reports its state and never confirms a job: it is
waited for once, and for two minutes its tickets go without the mark and are `sent` at once.
Its state is still asked before each one, so no paper still stops a ticket. A Star printer on Ethernet may wrap each answer in its own envelope [S1 6-2-5]:
the parsers accept both forms, from the published format, untested on a real one (H5).

## 5. The queue: states, and what a person sees

`queue.ts`. Every ticket is a job, saved on the device, in exactly one state.

| State | Means | Then |
|---|---|---|
| `queued` | waiting its turn: one job at a time per printer, in order | |
| `printing` | the conversation is open | |
| `retrying` | the printer could not be reached, nothing was sent; one more try in 1.5 s | |
| `printed` | the printer confirmed the whole job | final |
| `sent` | every byte taken by a printer that cannot confirm | final |
| `failed` | **nothing reached the paper**, for sure | a person retries, reroutes or discards |
| `uncertain` | **some or all of it may be on paper** | a person looks, then confirms or reprints as a copy |
| `cancelled` | a person discarded it | final |

Two rules make it safe. Only a job of which nothing was sent is sent again by the app itself,
and only once more. And the state is saved as `printing` before the first byte goes, so an
app that dies mid-ticket wakes up with that job `uncertain`, never `queued`.

| What happens | State | What the person sees |
|---|---|---|
| Printer off, or a wrong address that nobody has | `failed` after two tries (about 7 s) | "La impresora no respondió. Revisa que esté encendida y conectada a la red." |
| Wrong address or port that something else has | `failed` | "La impresora rechazó la conexión. Revisa que la dirección y el puerto…" |
| The tablet is off the Wi-Fi | `failed` | "Este dispositivo no alcanza a la impresora. Revisa que esté en el Wi-Fi del restaurante." (on iOS, also where to allow the local network) |
| No paper, cover open, error, paused, before the job | `failed` at the first try | the cause, by name; the printer's card says "Sin papel" or "Tapa abierta" |
| The paper ends, the printer stalls or hangs up mid-ticket | `uncertain` | "Revisa el papel": "Puede haber salido incompleto" |
| The app closes mid-ticket | `uncertain` on the next start | "La app se cerró mientras se imprimía." |
| A ticket still waiting when the app was closed over 10 minutes ago | `failed` (`stale`) | it does not come out by itself in the middle of a service |
| No printer assigned to that station on this device | `failed` | "No hay una impresora asignada en este dispositivo." |
| A browser | `failed` | "Un navegador no puede conectarse…" and "Imprimir con el sistema" |

Wherever the person is in the app: a message at once, a red bar above the screen that stays
("1 ticket sin imprimir. Revisar") and the sheet "Impresiones" with every job. There: retry;
send to another printer (the ticket is laid out again for that printer's paper); reprint as a
copy; "Sí salió bien"; discard; and the ticket itself on the screen, so it can be read out to
the kitchen with no printer at all. The bar is in the frame, not in the printers screen: a
waiter who cannot open "Dispositivos" still has to know.

When a printer cannot be reached, the jobs behind it fail at once for ten seconds instead of
each waiting for its own timeout. A retry by a person, or a look at the printer that finds it
back, lifts that.

Not built: printing by itself when a printer comes back. A person retries (one button for all
of them). Whether waiting tickets should come out alone when someone loads paper is a
question for the pilots.

## 6. How #166, #174 and #175 call it

```ts
const { printing } = useServices();

// #166: one ticket per station for the lines of this "enviar"
const job = printing.print({
  ticket: kitchenTicket({ order, station, lines, voided, sentAt, context }),
  route: { to: 'station', stationId: station.id },
  dedupeKey: `${order.id}:${sendEventId}:${station.id}`, // a double tap prints once
  source: { orderId: order.id, lineIds: lines.map((line) => line.id).join(',') },
});
const settled = await printing.queue.whenSettled(job.id);
if (settled.state === 'printed' || settled.state === 'sent') markAsSent(lines);
// else: nothing is marked as sent, and the person already sees why.

// A job a person retries or confirms an hour later settles again: listen for that too.
printing.queue.onSettled((job) => { /* job.source says which lines */ });

// #174
printing.print({ ticket: billTicket({ order, printedAt, context }), route: { to: 'receipts' } });
printing.print({
  ticket: receiptTicket({ order, checkId, printedAt, context, openDrawer: paidInCash }),
  route: { to: 'receipts' },
});
printing.openDrawer(); // the drawer alone

// #175
printing.print({
  ticket: shiftReportTicket({ report, printedAt, context }),
  route: { to: 'receipts' },
});
```

- `print` never throws and never waits. A problem is a state of the job.
- `printed` and `sent` both mean "done" for the caller. `failed` and `uncertain` mean "do not
  mark anything": the person decides, and `onSettled` tells the caller what they decided.
- To show a ticket before printing it (the bill on the pay screen):
  `<TicketPreview ticket={ticket} profile={resolveProfile(printer.settings)} />`.
- Routing an order's lines to stations is #166's. A reprint on request is
  `printing.queue.reprint(jobId)`: it carries the copy mark.
- The order events `sent`, `precheck_printed` and `receipt_printed` are the caller's to write.

## 7. Where the configuration lives

**On the device**, in `platform.prefs` (`config.ts`: the printers, station to printer, the
receipts printer), and so does the queue. Why not on the server:

- A printer's address is a fact of the restaurant's network, and whether a device reaches it
  is a fact of that device. The contract says so: "the printer behind [a station] is
  configured on each device" (`Station`), and it has no printer anywhere.
- Devices route differently on purpose: the cashier's PC prints receipts beside it.
- Printing has to work with no network and before a device is paired.

`platform.prefs` is the webview's storage: the simplest thing every shell has, and enough for
a list of printers. The queue deserves better (unsynced jobs are worth more than a
preference): `PrintQueueStore` and `PrinterConfigStore` are the two small interfaces to move
onto the local database of #142, and no screen changes when they do.

**What the contract lacked.** Contract v0.3 (TM-257; `03-api-contract.md`, section 5.6) closed
items 2 to 5: the events `print_failed`, `print_rerouted` and `reprinted`
(`recordTicket` in `@tamal/pos-documents`; writing them when a job fails or is reprinted is
still to do), `OrderLine.short_name` (the kitchen ticket prints it, and the `shortNames` input
is gone), `ReceiptHeader.trade_name` and `tax_regime`, `Totals.gross` (the "Importe" row above
a discount), `tipSuggestions` in `@tamal/money`, and `ShiftReport.location_name` and
`staff_names`. Item 1 and the place of issue are still open. The list as it was reported:

1. No copy of a device's printers on the server: a replaced or re-paired tablet is set up by
   hand again, and one device cannot start from another's list. A `printers` field on
   `Device`, opaque to the server, would do.
2. No order event for a ticket that did not print, was rerouted or was reprinted
   (`OrderEventKind` has `sent`, `precheck_printed`, `receipt_printed`): the server never
   learns that the kitchen got a ticket late or twice.
3. `OrderLine` does not carry the item's `short_name`: a kitchen ticket takes it from today's
   menu (an optional input) or prints the full name.
4. `ReceiptHeader` has no trade name, tax regime or place of issue; the name at the top is
   the tenant's. `Totals` has no amount before discounts. No tip suggestion in `@tamal/money`.
5. `ShiftReport` names the cashier but not who recorded each cash movement (ids only), and has
   no location name: both come from the snapshot.

## 8. What works where, and the tests

| | Network printer | USB, Bluetooth | System print dialog |
|---|---|---|---|
| iPhone, iPad | yes (Network.framework) | not built | not offered |
| Android | yes (`java.net.Socket`) | not built | not offered |
| Windows, macOS | yes (Rust `std::net`) | not built | not offered yet |
| Browser | impossible | impossible without WebUSB | yes: the on-screen ticket, "Imprimir con el sistema" |

In a browser the printers screen says so first, offers no printer to add, and prints through
the system's dialog from the preview; the app then asks whether the ticket came out, because
nothing can tell it.

**USB and Bluetooth.** `PrinterTarget` is a union with one member, `tcp`. Everything above
`platform.printer.connect()` is the same for any transport. Each one needs a member with its
address, discovery in the form, and `connect` in the shells: Android USB host API and classic
Bluetooth serial (a few dozen lines each); Windows through the installed driver's spooler in
raw mode, where reading back is limited, so jobs would mostly be `sent`; iOS only Bluetooth
LE or MFi-approved models (`04-client-stack.md`, 4.1).

**Tests.** `pnpm check`: the layout and both command sets; status parsers; each template's
golden bytes and text on four printers and at every column count; the driver and the queue
against a fake printer on a real TCP port that goes silent, runs out of paper, opens its cover,
stalls, hangs up or is switched off; the configuration. Native: the same conversation in Swift
(XCTest), Java (JUnit) and Rust, each against its own answering printer; the desktop builds
hold it end to end in CI (`scripts/desktop-smoke.mjs`). `pnpm test:e2e`: the printers screen in
Chromium and WebKit inside a fake shell that plays the native side, every failure above as a
person meets it, the four sizes, the keyboard, axe-core in both themes, and the browser's own
version of the screen.

## Sources

Checked on 2026-12-01.

- [E1] Epson, ESC/POS Command Reference (ESC @, ESC R, ESC t, ESC E, GS !, GS B, ESC d, GS V,
  ESC p, DLE EOT, GS r): https://download4.epson.biz/sec_pubs/pos/reference_en/escpos/
- [E2] Epson, TM-T88V Technical Reference Guide, rev. E (characters per line, code pages,
  buzzer and drawer kick connector): https://files.support.epson.com/pdf/pos/bulk/tmt88v_trg_reve.pdf
- [S1] Star Micronics, Line Thermal Printer ESC/POS Mode Command Specifications, rev. 2.52:
  https://starmicronics.com/support/Mannualfolder/escpos_cm_en.pdf
- [S2] Star Micronics, STAR Line Mode Command Specifications, rev. 1.80:
  https://starmicronics.com/support/Mannualfolder/starline_cm_en.pdf

[E1] is the canonical reference and is where to look a command up, but its site answered
"403 Forbidden" to a program on the day. The ESC/POS commands were therefore checked page by
page against [S1], Star's own description of the same commands, and against [E2]. A detail
that only an Epson printer has should be read against [E1] by a person before it is trusted.
