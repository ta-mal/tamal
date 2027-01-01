/**
 * The money rules of Tamal, for the client: every amount of an order, exactly as the server
 * computes it (docs/tamal/03-api-contract.md section 4), with no network. See the README.
 *
 * Pure functions on the types of `@tamal/api-client`. Only its types are imported, so this
 * package brings no code with it and runs in a browser, a webview or Node.
 */
export {
  allocate,
  BIG_TIP_PCT,
  isBigTip,
  checkStatus,
  computeOrder,
  counts,
  courtesyUnitsOf,
  discountAmount,
  type ExpectedCash,
  expectedCash,
  heldAtCap,
  lineGross,
  orderDiscountBase,
  type LineShare,
  lineShares,
  shareParts,
  roundHalfUp,
  splitEvenly,
  taxIncluded,
  type TipSuggestion,
  tipSuggestions,
  totalsMatch,
} from './money';
export {
  type BillAfterRefunds,
  billAfterRefunds,
  cappedSum,
  cashDifference,
  chargedOf,
  type CashTendered,
  changeDue,
  countedCash,
  negateCentavos,
  sumCentavos,
} from './cash';
export {
  amountLeft,
  billBalance,
  creditOfChecks,
  type CreditShare,
  creditShares,
  netDuesOf,
} from './credit';
export { type DecimalLimits, MONEY_LIMITS, MoneyError } from './exact';
export { isUsdRate, USD_RATE_LIMITS, usdValue } from './usd';
