import type {
  AfterCloseKind,
  Allergen,
  CashMovementKind,
  DiscountKind,
  FiscalStatus,
  OrderChannel,
  PaymentMethod,
} from '@tamal/api-client';

/**
 * Every word Tamal prints, in Mexican Spanish. Paper has its own wording (short, upper case
 * where it must be read from a metre away), so it lives here and not with the app's screens.
 */
export const paper = {
  copy: 'REIMPRESIÓN',

  channel: {
    dine_in: 'Mesa',
    takeout: 'Para llevar',
    counter: 'Mostrador',
    delivery: 'A domicilio',
  } satisfies Record<OrderChannel, string>,
  table: (label: string) => `Mesa ${label}`,
  guests: (count: number) => `${count} pers.`,
  folio: (folio: string) => `Folio ${folio}`,

  kitchen: {
    title: (station: string, destination: string, folio: string) =>
      `Comanda ${station} · ${destination} · ${folio}`,
    addition: 'ADICIÓN',
    // DECISION (proposed, 2026-12-16, #1038): the header of a copy sent because nobody knew
    // whether the first came out (design 5.3).
    firstMayBeMissing: 'Si no llegó la primera, prepárala',
    voidTitle: 'CANCELACIÓN',
    voidSection: 'NO PREPARAR',
    waiter: (name: string) => `Mesero: ${name}`,
    orderNote: (note: string) => `Nota: ${note}`,
    // DECISION (proposed, recommended default "nota-de-mesa", #1883): the table's note prints at
    // the top, under the table. Text: "NOTA DE MESA: Silla para bebé" ("NOTA: …" with no table).
    tableNote: (note: string, table: boolean) => `${table ? 'NOTA DE MESA' : 'NOTA'}: ${note}`,
    seat: (seat: number) => `Comensal ${seat}`,
    reason: (label: string) => `Motivo: ${label}`,
    wasPrepared: 'Ya estaba preparado',
    voidedBy: (name: string) => `Canceló: ${name}`,
    sentAt: (time: string) => `Enviado ${time}`,
    // DECISION (proposed, recommended default "para-cuando", 2026-12-26, #1649): a take-out for
    // later prints the time the guest comes, in big letters under the header.
    pickup: (time: string) => `RECOGE ${time}`,
    // DECISION (proposed, recommended default, design addition ERMO to confirm, 2026-12-25,
    // #1547): a ticket with a dish marked "Alergia" opens with an inverted banner, and the dish
    // carries its allergy inverted under it (the printers have no red).
    allergyBanner: '!! ALERGIA !!',
    // DECISION (proposed, recommended default "platillo-libre", waiter loop r78, #1930): a dish
    // the menu does not have, under its name (the cook sees why the name is the waiter's).
    offMenu: 'FUERA DE MENÚ',
    allergy: (what: string) => `ALERGIA: ${what}`,
    allergyOther: 'otra (ver nota)',
    allergyAndOther: (names: string) => `${names} y otra (ver nota)`,
    // DECISION (proposed, recommended default, waiter loop r39, 2026-12-27, #1775): "otra" with a
    // note prints the note in the bar ("ALERGIA: FRESA"), and a table's allergy prints under
    // every dish of the table; a table mark that names nothing says to ask.
    allergyUnnamed: 'pregunta al mesero',
    // DECISION (proposed, recommended default "rehacer-libre", 2026-12-26, #1597): a dish sent
    // again with "Rehacer" opens with an inverted REHACER, says what changes and who asked.
    remake: 'REHACER',
    remakeChange: (what: string) => `CAMBIO: ${what}`,
    remakeReason: (why: string) => `Motivo: ${why}`,
    remakeBy: (name: string) => `Pidió: ${name}`,
    // DECISION (proposed, recommended default, waiter loop r22, 2026-12-26, #1673): a remake that
    // replaces a ticket still open in Cocina says so right under REHACER.
    remakeReplaces: 'REEMPLAZA al anterior',
    // DECISION (proposed, recommended default "pasar-a-estacion", waiter loop r47, 2026-12-27,
    // #1811): a dish the cook moved from another station opens with where it came from, inverted.
    movedFrom: (station: string) =>
      station === '' ? 'DE OTRA ESTACIÓN' : `PASÓ DE ${station.toLocaleUpperCase('es-MX')}`,
    /** The quick reasons of a remake (`tamal_contracts.pos.REMAKE_REASONS`), as chips and on paper. */
    remakeReasons: {
      cliente: 'Lo pidió el cliente',
      mal_hecho: 'Salió mal',
      accidente: 'Se cayó',
    } as Readonly<Record<string, string>>,
    /** A remake's reason code in words: a code the list does not have is shown as it came. */
    remakeReasonOf: (code: string): string =>
      Object.hasOwn(paper.kitchen.remakeReasons, code)
        ? (paper.kitchen.remakeReasons[code] ?? code)
        : code,
    allergen: {
      peanut: 'Cacahuate',
      tree_nuts: 'Nueces',
      milk: 'Leche',
      egg: 'Huevo',
      gluten: 'Trigo/gluten',
      soy: 'Soya',
      fish: 'Pescado',
      shellfish: 'Mariscos',
      sesame: 'Ajonjolí',
      mustard: 'Mostaza',
      celery: 'Apio',
      sulfites: 'Sulfitos',
    } satisfies Record<Allergen, string>,
  },

  bill: {
    titleBill: (destination: string, folio: string) => `Cuenta · ${destination} · ${folio}`,
    titleReceipt: (destination: string, folio: string) => `Ticket · ${destination} · ${folio}`,
    bill: 'PRECUENTA',
    receipt: 'TICKET DE VENTA',
    rfc: (rfc: string) => `RFC ${rfc}`,
    phone: (phone: string) => `Tel. ${phone}`,
    servedBy: (name: string) => `Atendió ${name}`,
    checkOf: (seq: number, count: number) => `Cuenta ${seq} de ${count}`,
    check: (seq: number) => `Cuenta ${seq}`,
    checkPart: (part: number, parts: number) => `Cuenta ${part}/${parts}`,
    note: (note: string) => `Nota: ${note}`,
    discount: 'Descuento',
    discountPercent: (percent: string) => `Descuento ${percent}`,
    discountKind: {
      percent: 'Descuento',
      amount: 'Descuento',
      courtesy: 'Cortesía',
    } satisfies Record<DiscountKind, string>,
    // DECISION (proposed, recommended default "cortesia-por-plato", #1744): a courtesy on some of
    // a dish's units, under "2 Gringa de pastor": "Cortesía 1 de 2".
    courtesyOf: (units: number, of: number) => `Cortesía ${units} de ${of}`,
    total: 'TOTAL',
    tableTotal: 'Total de la mesa',
    // DECISION (proposed, recommended default, #1289, named in #1429): on a check split by seat,
    // the row that holds this check's part of the dishes with no seat, named like any dish:
    // "Tacos de bistec (compartido entre 3)".
    sharedPart: (names: string, checks: number) => `${names} (compartido entre ${checks})`,
    // DECISION (proposed, recommended default, #1618): a dish two or more checks share prints on
    // each check's bill as its part, in plain characters every printer has: "1/2 Guacamole",
    // "1/3 de 2 Guacamole".
    sharePart: (parts: number, qty: string | null) =>
      qty === null ? `1/${parts}` : `1/${parts} de ${qty}`,
    // DECISION (proposed, recommended default, #1429): the bill of a check split by seat is
    // titled with its seat ("Asiento 2"), as the strip and Cobrar name it.
    seat: (seat: number) => `Asiento ${seat}`,
    // DECISION (proposed, recommended default "platillo-libre", #1930): under a dish the menu
    // does not have, so the guest reads why its name is not the menu's.
    offMenu: 'Fuera de menú',
    subtotal: 'Subtotal sin IVA',
    tax: 'IVA incluido',
    taxAt: (rate: string) => `IVA ${rate} incluido`,
    tipSuggested: 'Propina sugerida (no incluida)',
    // DECISION (proposed, 2026-12-17, #905): the pre-check's one-time pay link, and the line
    // printed instead when it could not be made.
    payQr: 'Escanea para pagar',
    payQrOff: 'Sin QR por ahora: pide a tu mesero que te cobre.',
    method: {
      cash: 'Efectivo',
      card: 'Tarjeta',
      transfer: 'Transferencia',
      voucher: 'Vales',
      other: 'Otro',
      // DECISION (proposed, 2026-12-14, #870): a payment the guest made by QR at the table.
      qr: 'Pago con QR',
    } satisfies Record<PaymentMethod, string>,
    tip: 'Propina',
    tendered: 'Recibido',
    change: 'Cambio',
    // DECISION (proposed, recommended default, 2026-12-27, #1787 "propina-en-cuenta-cerrada"):
    // a tipped payment with nothing handed over prints what it charged; a receipt reprinted after
    // a dish refund prints what was given back and what the bill is worth now.
    charged: 'Cobrado',
    refunded: 'Devuelto',
    totalNow: 'TOTAL ACTUAL',
    tips: 'Propinas',
    paid: 'Pagado',
    due: 'Por pagar',
    // DECISION (proposed, 2026-12-17, #1058): what another check of the table was paid above its
    // own due, taken off this check.
    credit: 'Abonado en otra cuenta',
    fiscal: {
      none: 'Este ticket no es un comprobante fiscal.',
      requested: 'Factura solicitada. Este ticket no es un comprobante fiscal.',
      stamped: 'Esta cuenta ya fue facturada (CFDI).',
      in_global: 'Incluida en la factura global del día.',
    } satisfies Record<FiscalStatus, string>,
  },

  shift: {
    title: (cashier: string, date: string) => `Corte de caja · ${cashier} · ${date}`,
    heading: 'CORTE DE CAJA',
    partial: 'TURNO ABIERTO: CORTE PARCIAL',
    inReview: 'EN REVISIÓN: CORTE NO DEFINITIVO',
    cashier: 'Cajero',
    businessDate: 'Día de venta',
    opened: 'Apertura',
    closed: 'Cierre',
    // Wording proposed (#1510), not yet approved: a corte closed by someone else than who opened.
    closedBy: 'Cerró',
    sales: 'VENTAS',
    netSales: 'Venta neta (con IVA)',
    tax: 'IVA incluido',
    discounts: 'Descuentos',
    courtesies: 'Cortesías',
    // Wording proposed (#847), not yet approved.
    courtesyReason: (reason: string) => `Motivo: ${reason}`,
    courtesyBy: (name: string) => `Dio ${name}`,
    // DECISION (proposed, recommended default "descuentos-en-corte", 2026-12-27, #1800): each
    // discount and courtesy under its total, summed by reason first, with who gave it and when.
    givenBy: (name: string, time: string) => `Dio ${name} ${time}`,
    reasonTotal: (reason: string, count: number) => `${reason} (${count})`,
    courtesiesInDiscounts: (count: number) => `Cortesías (${count})`,
    discountWhole: 'Toda la cuenta',
    courtesyValue: 'Cortesía',
    discountCase: (bill: string, what: string) => `${bill} ${what}`,
    discountReason: (reason: string, value: string) => `Motivo: ${reason} · ${value}`,
    voids: (count: number) => `Cancelaciones (${count})`,
    // DECISION (proposed, recommended default "rehacer-libre", 2026-12-26, #1597): the dishes
    // remade with "Rehacer", at what the dishes thrown away cost.
    remakes: (count: number) => `Rehechos (${count}), costo`,
    remakesWithoutCost: (count: number) =>
      count === 1 ? '  1 sin costo registrado' : `  ${count} sin costo registrado`,
    // DECISION (proposed, recommended default "corte-con-detalle", 2026-12-26, #1686): each void,
    // remake and reversed payment under its total, with who did it, who allowed it and when.
    caseDish: (folio: string, qty: string, name: string) => `${folio} ${qty} ${name}`,
    wasPrepared: 'Ya se preparó (merma)',
    voidedBy: (name: string, time: string) => `Canceló ${name} ${time}`,
    remakeBy: (name: string, time: string) => `Pidió ${name} ${time}`,
    remakeChange: (what: string) => `Cambio: ${what}`,
    remakeNoCost: 'sin costo',
    // DECISION (proposed, recommended default "platillo-libre", #1930): the dishes the guests
    // asked for that are not on the menu, with how many were sold and what they charged.
    offMenu: 'Fuera de menú',
    offMenuDish: (qty: string, name: string) => `${qty} x ${name}`,
    reversed: (count: number) => `Cobros revertidos (${count})`,
    reversedBy: (name: string, time: string) => `Revirtió ${name} ${time}`,
    chargedBy: (name: string) => `Cobró ${name}`,
    noManagerPin: 'Sin PIN de gerente',
    reversedTipPaid: (name: string) => `Su propina ya se pagó a ${name}`,
    /** A reversal's reason (the app's "Revertir cobro" list, and "Deshacer cobro"). */
    reversalReasons: {
      charged_wrong: 'Se cobró mal',
      wrong_method: 'Método de pago equivocado',
      customer_changed: 'El cliente cambió de forma de pago',
      card_failed: 'El pago con tarjeta no pasó',
      other: 'Otro motivo',
      undo_charge: 'Cobro deshecho al momento',
    } as Readonly<Record<string, string>>,
    tips: 'Propinas',
    // DECISION (proposed, recommended default "como-tarjeta", 2026-12-26, #1632): what the
    // drawer paid out to waiters of their tips, and what it still owes them.
    tipsPaidToWaiters: 'Pagadas a meseros',
    tipsOwedToWaiters: 'Por pagar a meseros',
    // DECISION (proposed, recommended default (blind loop r160), 2027-01-02, TM-2298): the cash
    // tips the waiters kept come first, so the block adds up; what is left prints as "Otras".
    // Each label fits a 32-column row; its note goes on the line under it.
    tipsKeptByWaiters: 'Propina en efectivo',
    tipsKeptByWaitersNote: '(se la quedó el mesero)',
    tipsPaidOutside: 'Fuera de este corte',
    tipsPaidOutsideNote: '(otro turno o revertidas)',
    tipsPaidUnmatched: 'Pagadas sin propina',
    tipsPaidUnmatchedNote: '(revisa el pago a mesero)',
    tipsOther: 'Otras',
    tipsOtherNote: '(caja, devolución, etc.)',
    // DECISION (proposed, recommended default "pagada-sin-ganar", 2026-12-26, #1592): tips paid
    // to waiters whose payment was refunded or reversed since; the manager decides.
    tipsPaidReversed: 'Pagadas y revertidas',
    tipsPaidReversedNote: 'Ya las tienen; decide el gerente si las devuelven.',
    ordersClosed: 'Cuentas cerradas',
    ordersCancelled: 'Cuentas canceladas',
    ordersReopened: 'Cuentas reabiertas',
    byMethod: 'POR FORMA DE PAGO',
    methodCount: (method: string, count: number) => `${method} (${count})`,
    methodTips: 'Propinas',
    // Wording proposed (D21), not yet approved.
    cardNoReference: (count: number) => `Tarjeta sin referencia (${count})`,
    // DECISION (proposed, recommended default (waiter loop r64), 2026-12-28, #1888): what each
    // delivery app pays, already in "Otro" above, one row per app under its own heading.
    deliveryApps: 'Apps de reparto (en Otro)',
    paidNotInSales: 'Cobros de ventas de otros cortes',
    salesPaidElsewhere: 'Ventas cobradas en otro turno',
    // DECISION (proposed, recommended default "mesas-abiertas", 2026-12-27, #1822): the tables
    // open at the cut at the top of the corte; their cobros apart from other cortes'; "Venta
    // neta" less this drawer's refunds; and a block where the sales and the money add up.
    openOrders: (count: number, due: string) => `Mesas abiertas: ${count} · ${due} pendientes`,
    openOrderPaid: (paid: string, total: string) => `Cobrado ${paid} de ${total}`,
    openOrdersNote: 'Su venta cuenta en el corte en que se cierren.',
    // DECISION (proposed, recommended default, 2026-12-29, #2168): the closed bills that still
    // owe (a dish rung after the bill was charged, a take-out handed out unpaid), after the open
    // tables.
    owingOrders: (count: number, due: string) => `Cuentas cerradas con saldo: ${count} · ${due}`,
    owingHandedOut: 'Entregada sin cobrar',
    owingOrdersNote: 'Ya cuentan en la venta; falta cobrarlas.',
    paidOnOpenOrders: 'Cobros a cuenta de mesas abiertas',
    closedSales: 'Ventas de cuentas cerradas',
    taxClosedSales: 'IVA de cuentas cerradas',
    tieOut: 'CUADRE DE COBROS',
    tieOutRefundTips: 'Propinas devueltas',
    tieOutRest: 'Diferencia por revisar',
    tieOutTotal: 'Total cobrado neto',
    // Wording proposed (#950), not yet approved.
    // Wording proposed (#1250), not yet approved.
    // Wording proposed (#1449), not yet approved: the cash a waiter took at the table is in the
    // expected cash only once the cashier received it, and what is still to hand over is no
    // shortage.
    handIns: 'EFECTIVO DE MESEROS',
    handInsNote:
      'Entra al efectivo esperado cuando se recibe. Lo que falta por entregar no es faltante.',
    handInRow: (name: string, count: number) => `${name} (${count})`,
    handInReceived: 'Recibido',
    handInReceivedLater: 'Recibido en otro turno',
    // #1522 (proposed): what another open shift's drawer received of her cash in this shift
    handInReceivedElsewhere: 'Recibido en otra caja',
    handInPending: (name: string) => `Por entregar: ${name}`,
    handInReason: 'Entrega de mesero',
    // #1576 (proposed, "propina-tuya"): the reason of a payout of a waiter's card tips
    tipPayoutReason: 'Pago a mesero',
    // #1502 (proposed, "dar-por-perdido"): what a manager wrote off; never counted as owed
    handInWrittenOff: 'Dado por perdido',
    // #1824 (proposed, "revertido-no-se-entrega"): what she handed over of payments reversed
    // since; the drawer gives it back (out of the expected cash)
    handInReverted: 'De cobros revertidos',
    writeOffReason: {
      write_off_left: 'Ya no trabaja aquí',
      write_off_mistake: 'Se anotó por error',
    },
    qrInReview: 'COBROS QR EN REVISIÓN',
    qrInReviewNote: 'No se cuentan como cobrados.',
    qrInReviewTotal: 'Total en revisión',
    qrInReviewTips: 'Propinas en revisión',
    afterClose: 'DESPUÉS DEL CIERRE',
    afterCloseKind: {
      closed: 'Cerrada',
      reopened: 'Reabierta',
      cancelled: 'Cancelada',
      voided: 'Línea cancelada',
      refunded: 'Devolución',
      paid: 'Pago',
    } satisfies Record<AfterCloseKind, string>,
    drawerHere: 'Entró a esta caja',
    drawerElsewhere: 'Entró a otra caja',
    drawerNone: 'No entró a ninguna caja',
    // DECISION (proposed, recommended default "devolver-platillo", 2026-12-26, #1679): the dishes
    // refunded on closed bills, one line each; "revisar" when the refund gave back more than was left
    // (#1689: or when no manager's PIN for it was proven).
    refunds: 'Devoluciones',
    refundTip: 'Propina devuelta',
    refundReview: 'revisar',
    // DECISION (proposed, 2026-12-28, #1994): the bills a guest left without paying ("fuga-
    // gerente"): the count and what they still owe (in no sale), then one line each with the
    // table, folio, waiter (information only: nothing is charged to the waiter), the amount,
    // what was paid and the manager who allowed it.
    walkouts: (count: number, amount: string) => `SE FUERON SIN PAGAR: ${count} · ${amount}`,
    walkoutPaid: (amount: string) => `(cobrado ${amount})`,
    walkoutAuthorized: (name: string) => `autorizó ${name}`,
    walkoutsMore: (count: number) => `+${count} más`,
    // DECISION (proposed, recommended default "corregir-cambio", 2026-12-27, #1810): the change a
    // cashier says she really gave on a cash sale, one line each, with what it moved in the drawer
    changeFixed: 'Cambio corregido',
    changeFixLine: (who: string, time: string, change: string, given: string) =>
      `${who} ${time} · cambio ${change}, dio ${given}`,
    changeFixAuthorized: (name: string) => `autorizó ${name}`,
    changeFixNotCounted: 'No cuenta: falta el PIN de un gerente',
    strays: 'PAGOS SIN TURNO DE ESTA SUCURSAL',
    strayTip: 'Propina',
    omitted: (count: number) => `Y ${count} más sin listar`,
    // #1656 (proposed, "retiro-fuerte"): drops to the safe, apart from deposits and cash outs
    safeDrops: 'RETIROS A CAJA FUERTE',
    safeDropReason: 'Retiro a caja fuerte',
    // DECISION (proposed, recommended default "cambiar-extras", 2026-12-27, #1831): the reason a
    // change of extras on a sent dish that lowered the price reads with on the corte.
    changeExtrasReason: 'Cambió extras',
    safeDropsTotal: 'Total a caja fuerte',
    safeDropsNote: 'Salió del cajón y quedó en la caja fuerte. No es un gasto.',
    safeDropsOver: (amount: string) =>
      `El efectivo esperado quedó ${amount} bajo cero: salió más efectivo del que había. Revisa los retiros y las salidas.`,
    // DECISION (proposed, recommended default, 2027-01-01, TM-2278 "salida-aviso"): a Salida of
    // more than the drawer held is marked under its line, as the drops are above; it says what
    // the rule proves (without it the drawer would not be below zero), never when it happened
    cashOutOver: (amount: string) =>
      `Revisa esta salida: sin ella el efectivo esperado no quedaría bajo cero (quedó ${amount} bajo cero).`,
    // #175 (proposed, "recontar-pin"): the first count beside every recount of the drawer
    counts: 'CONTEOS DEL CAJÓN',
    firstCount: (time: string) => `Primer conteo ${time}`,
    recount: (time: string) => `Nuevo conteo ${time}`,
    countedBy: (name: string) => `Contó ${name}`,
    recountApproved: (name: string, time: string) => `Autorizó ${name} a las ${time}`,
    recountNoPin: 'Sin PIN de gerente',
    // TM-2264 (proposed, "recuento-marcado"): the only manager with a PIN allowed her own recount
    recountAlone: (name: string) => `Recontado sin segundo gerente · ${name}`,
    // review of #175: a recount that does not stand names its manager without vouching for them
    recountUnconfirmed: (name: string) => `PIN de ${name} sin confirmar`,
    recountReason: (reason: string) => `Por qué: ${reason}`,
    recountNotCounted: 'No cuenta: en revisión',
    recountSet: 'No cuenta',
    movements: 'MOVIMIENTOS DE EFECTIVO',
    noMovements: 'Sin movimientos.',
    movement: {
      cash_in: 'Entrada',
      cash_out: 'Salida',
      withdrawal: 'Retiro',
      correction: 'Corrección',
      write_off: 'Dado por perdido',
      // #1576 (proposed, "propina-tuya"): the cashier paid a waiter her tips from the drawer
      // (#1632: card tips and cash tips taken at the register, so the line names no method)
      tip_payout: 'Propinas pagadas a mesero',
    } satisfies Record<CashMovementKind, string>,
    by: (name: string) => `Registró ${name}`,
    authorizedBy: (name: string) => `Autorizó ${name}`,
    // #1758 (proposed, "pago-sin-corregir"): a correction of a tip payout counts nowhere
    payoutFixIgnored: 'No cuenta: un pago de propinas no se corrige',
    // #1760 (proposed, "corrige-su-cajon"): nor one that corrects no movement of this drawer
    fixElsewhere: 'No cuenta: corrige un movimiento que este cajón no tiene',
    paidIntoClosed: 'COBROS A TURNOS CERRADOS',
    movedSales: 'VENTAS MOVIDAS DESPUÉS DEL CIERRE',
    // Wording proposed in contract 03 section 5.5 rule 8, not yet approved.
    movedSale: {
      to: (amount: string, who: string) => `Venta de ${amount} movida al turno de ${who}`,
      toOther: (amount: string) => `Venta de ${amount} movida a otro turno`,
      toNone: (amount: string) => `Venta de ${amount} movida: ya no cuenta en ningún turno`,
      from: (amount: string, who: string) => `Venta de ${amount} movida desde el turno de ${who}`,
      fromOther: (amount: string) => `Venta de ${amount} movida desde otro turno`,
      fromNone: (amount: string) => `Venta de ${amount} movida a este turno`,
    },
    drawer: 'EFECTIVO EN CAJA',
    openingFloat: 'Fondo inicial',
    expected: 'Efectivo esperado',
    counted: 'Efectivo contado',
    over: 'Sobrante',
    short: 'Faltante',
    exact: 'Sin diferencia',
    count: 'CONTEO',
    countLine: (count: number, denomination: string) => `${count} x ${denomination}`,
    note: (note: string) => `Nota: ${note}`,
    signCashier: 'Firma de quien entrega',
    signManager: 'Firma de quien recibe',
    printed: (when: string) => `Impreso ${when}`,
  },

  test: {
    title: (printer: string) => `Prueba de impresión · ${printer}`,
    heading: 'PRUEBA DE IMPRESIÓN',
    accents: 'Acentos: á é í ó ú ü ñ Á É Í Ó Ú Ü Ñ ¿? ¡!',
    sample: 'Año nuevo, ¿más piña? ¡Sí!',
    rulerHelp:
      'La regla de arriba debe llenar un solo renglón. Si se parte en dos, elige menos columnas. Si sobra margen a la derecha, elige más.',
    amount: 'Columnas alineadas',
    big: 'GRANDE',
    inverted: 'INVERTIDO',
    end: 'Si lees esto completo y el papel se cortó, la impresora está lista.',
  },
};
