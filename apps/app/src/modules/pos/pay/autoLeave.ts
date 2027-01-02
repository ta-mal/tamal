/**
 * Whether Cobrado closes itself after "Exacto" (#1136): a clean receipt, nothing to tell, and no
 * "Pide factura" form open (#1904), so a guest's data typed there never vanishes mid-way.
 */
export function leavesByItself(
  quickClosed: boolean,
  receiptClean: boolean,
  facturaOpen: boolean,
): boolean {
  return quickClosed && receiptClean && !facturaOpen;
}
