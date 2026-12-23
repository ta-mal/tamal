# Printing from the browser (web pilot setup)

Status: proposed, recommended default (TM-1406). ERMO decided on 2026-12-22 to pilot on the web before the native shell and the printer check (H2) exist. A browser cannot open a connection to a network printer, so this is the way to paper meanwhile: the app lays the ticket out on an 80 mm page and opens the computer's print dialog. `packages/tickets` still decides what a ticket says; the app only decides how a line looks on a page (`apps/app/src/print/browserLayout.ts`, `browserPrint.css`).

The native shell, when it exists, wins: a device with the shell's transport or driver never prints through the browser.

## What prints

- The comanda of each station, when the waiter taps "Enviar".
- The bill ("Cuenta"), the receipt and the corte.

Which of these come out on a computer is that computer's own setting (Impresoras, "Imprimir desde el navegador"; it needs a paired computer): "Imprimir en esta computadora", one box per station, and "Cuenta y recibos". The kitchen computer prints "Cocina"; the bar's prints "Barra". A computer where the setting is off prints nothing and sends as before.

## Two ways to run it

1. **With the dialog (any browser).** Each send to the kitchen opens the print dialog with the comanda; the cook or waiter chooses the printer once (the browser remembers it) and taps Imprimir. One dialog per station's ticket. In the dialog choose the paper size of the receipt printer (80 mm) and set margins to "None" and "Headers and footers" off.
2. **Without the dialog (Chrome or Edge in kiosk printing).** Start the browser with `--kiosk-printing`: `window.print()` then goes straight to the computer's **default** printer.
   - Windows: add `--kiosk-printing` to the end of the shortcut's "Target" (after `chrome.exe`).
   - macOS: `open -na "Google Chrome" --args --kiosk-printing`.
   - Set the receipt printer as the computer's default printer, with its paper set to 80 mm.
   - In the app tick "Esta computadora imprime sin preguntar". The app cannot tell whether the browser runs this way; the box only adds a short pause between tickets so the printer's queue takes them one by one.

Limits to know:

- With `--kiosk-printing` every ticket of the computer goes to one printer (the default). Two printers at one computer (kitchen and bar) need the dialog, or one computer per printer.
- The browser never says whether paper came out, so a send counts as printed once the browser was asked. The Cocina screen shows every sent ticket until someone taps "Listo", so a ticket that did not come out is still seen.
- Use Chrome or Edge, with or without the dialog. Firefox has no kiosk printing flag, and Firefox and Safari were not checked with a real printer: they may read the page after `print()` returns.
- A station added to the location later prints on every computer that has the setting on, until its box is unticked there (#1409).
- Print one test page first: "Probar impresión" on the same screen. Check the paper width, the ñ and the accents.
