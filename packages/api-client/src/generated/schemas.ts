/**
 * Generated from packages/api-contracts/openapi/tamal.v1.json.
 * Do not edit: run `pnpm generate:api`.
 */
export type AdjustmentKind = 'opening_balance' | 'manual_adjustment';
/**
 * A quantity, a unit price, a percentage or a rate: a decimal sent as a string ("1.5"), never through a float. Make one with `decimal()`.
 */
export type DecimalString = string & { readonly __orvalBrand: 'DecimalString' };

export interface AdjustmentLine {
  ingredient_id: string;
  /** Opening balance: what there is. Manual: the signed change. */
  qty: DecimalString;
  unit: string;
}

export interface AdjustmentCreate {
  kind: AdjustmentKind;
  /** @minItems 1 */
  lines: AdjustmentLine[];
  location_id: string;
  note?: string | null;
}

export type MovementKind =
  | 'opening_balance'
  | 'purchase'
  | 'purchase_reversal'
  | 'sale'
  | 'sale_return'
  | 'production_in'
  | 'production_out'
  | 'waste'
  | 'count_adjustment'
  | 'manual_adjustment';
export type MovementSource =
  'order_line' | 'purchase' | 'production' | 'waste' | 'count' | 'adjustment';
/**
 * Money: an integer number of centavos. 2800 is $28.00. Make one with `centavos()`.
 */
export type Centavos = number & { readonly __orvalBrand: 'Centavos' };

/**
 * One row of the ledger. Append-only.
 */
export interface StockMovement {
  business_date: string;
  /** None for movements the system makes. */
  created_by?: string | null;
  id: string;
  ingredient_id: string;
  kind: MovementKind;
  location_id: string;
  note?: string | null;
  occurred_at: string;
  /** Signed, in the base unit. A sale is negative. */
  qty_delta: DecimalString;
  source: MovementSource;
  source_id: string;
  unit_cost?: DecimalString | null;
  /** Signed: qty_delta x unit_cost. */
  value?: Centavos | null;
}

export interface AdjustmentResult {
  movements: StockMovement[];
}

/**
 * What happened after a shift's close to what its report counts (since v0.10, #377).
 */
export type AfterCloseKind = 'closed' | 'reopened' | 'cancelled' | 'voided' | 'refunded' | 'paid';
/**
 * One change after a shift's close (since v0.10, #377): the report says it instead of
 * changing silently. `amount` is the payment's (`refunded`, `paid`), the line's gross
 * (`voided`), else 0.
 */
export interface AfterClose {
  /** Centavos, >= 0. */
  amount?: Centavos;
  at: string;
  /** `paid`: the shift whose money (`by_method`, tips, the expected cash) holds the payment (contract 03 section 5.5 rule 3). For a payment that names a shift and was taken after its close, the shift opened on that shift's register (`Shift.device_id`) and open then; with none, the closed shift itself, whose difference then changes by exactly this row. Null: in no shift's money (it names no shift of the location). Else null. */
  drawer_shift_id?: string | null;
  folio: string;
  kind: AfterCloseKind;
  line_id?: string | null;
  order_id: string;
  payment_id?: string | null;
  /** `paid`: the shift the payment names. Else null. */
  shift_id?: string | null;
}

export interface JsonValue {}

/**
 * Figures behind the text, by kind (see docs/tamal/03-api-contract.md).
 */
export type AlertData = { [key: string]: JsonValue };

export type AlertKind =
  'low_stock' | 'price_increase' | 'inventory_variance' | 'margin_breach' | 'cash_difference';
export type AlertSeverity = 'info' | 'warning' | 'urgent';
export type AlertStatus = 'open' | 'acknowledged' | 'resolved';
export type AlertSubjectKind = 'ingredient' | 'menu_item' | 'count' | 'shift';
/**
 * One problem, not one notification: an alert is updated while its condition lasts.
 */
export interface Alert {
  acknowledged_at?: string | null;
  acknowledged_by?: string | null;
  body_es: string;
  /** Figures behind the text, by kind (see docs/tamal/03-api-contract.md). */
  data?: AlertData;
  first_seen_at: string;
  id: string;
  kind: AlertKind;
  last_seen_at: string;
  /** How bad it is, higher is worse. Only to send back in `AlertAck.level`. */
  level?: DecimalString | null;
  location_id: string | null;
  severity: AlertSeverity;
  status: AlertStatus;
  subject_id: string;
  subject_kind: AlertSubjectKind;
  title_es: string;
}

export interface AlertAck {
  /** `Alert.level` of the alert on screen. If it is worse than that by now, it is left `open` and answered as it is. */
  level?: DecimalString | null;
  note?: string | null;
}

/**
 * Since v0.104.0 (#1544, proposed): the allergens a dish can be marked with, in this order
 * (NOM-051's list of declared allergens, plus sesame, mustard and celery). The screen names them
 * in Spanish: Cacahuate, Nueces, Leche, Huevo, Trigo/gluten, Soya, Pescado, Mariscos (crustaceans
 * and molluscs), Ajonjolí, Mostaza, Apio, Sulfitos.
 */
export type Allergen =
  | 'peanut'
  | 'tree_nuts'
  | 'milk'
  | 'egg'
  | 'gluten'
  | 'soy'
  | 'fish'
  | 'shellfish'
  | 'sesame'
  | 'mustard'
  | 'celery'
  | 'sulfites';
export interface Area {
  id: string;
  is_active?: boolean;
  location_id: string;
  /**
   * @minLength 1
   * @maxLength 120
   */
  name: string;
  sort_order?: number;
  version: number;
}

export interface AreaCreate {
  location_id: string;
  /**
   * @minLength 1
   * @maxLength 120
   */
  name: string;
  sort_order?: number;
}

export interface AreaUpdate {
  is_active?: boolean | null;
  name?: string | null;
  sort_order?: number | null;
  version?: number | null;
}

/**
 * Every ingredient is stored in exactly one of these.
 */
export type BaseUnit = 'g' | 'ml' | 'pza';
export interface BodyImportPurchaseCfdi {
  /** CFDI 4.0 XML */
  file: Blob | File;
  location_id: string;
}

export interface BodyImportPurchasePhoto {
  /** JPEG, PNG or PDF */
  file: Blob | File;
  location_id: string;
  supplier_id?: string | null;
}

export interface BodyReadImport {
  /** The .xlsx. */
  file: Blob | File;
}

export type FilePurpose = 'purchase_photo' | 'purchase_cfdi' | 'expense_receipt' | 'waste_photo';
export interface BodyUploadFile {
  file: Blob | File;
  purpose: FilePurpose;
}

export interface CostAfterCancel {
  base_unit: BaseUnit;
  ingredient_id: string;
  name: string;
  /** Per base unit. Null = it has no other cost. */
  unit_cost: DecimalString | null;
}

export interface CancelledExpense {
  /** As it is now, edits included. */
  amount: Centavos;
  category_name: string;
}

/**
 * What `POST /v1/purchases/{id}/reverse` would change, to say it before doing it.
 */
export interface CancelPreview {
  /** Ingredients whose stock would go below zero. */
  below_zero: string[];
  /** Only the ingredients whose cost changes. */
  costs: CostAfterCancel[];
  /** The expenses it made that are still there. Null = without `finance.read`. */
  expenses?: CancelledExpense[] | null;
  /** Ingredients counted since: their stock does not change. */
  stock_stays?: string[];
}

export type CaptureMethod = 'manual' | 'cfdi' | 'photo';
/**
 * Photo captures used this month against the plan's cap.
 */
export interface CaptureUsage {
  cap: number;
  /** @pattern ^[0-9]{4}-[0-9]{2}$ */
  period: string;
  used: number;
}

/**
 * A card terminal of a branch and what its bank keeps. One percentage, credit or debit.
 */
export interface CardTerminal {
  /** The last day it was used. */
  ends_on?: string | null;
  /** What this terminal's bank keeps of each payment, before IVA. */
  fee_pct: DecimalString;
  id: string;
  location_id: string;
  /**
   * @minLength 1
   * @maxLength 120
   */
  name: string;
  starts_on: string;
  version: number;
}

export interface CardTerminalCreate {
  ends_on?: string | null;
  /** Percent points as a decimal string: '34.1' means 34.1 %. */
  fee_pct: DecimalString;
  location_id: string;
  /**
   * @minLength 1
   * @maxLength 120
   */
  name: string;
  starts_on: string;
}

/**
 * What the cards charged on one terminal in a period, and what it keeps.
 */
export interface CardTerminalFee {
  /** Card payments, tips included. */
  charged: Centavos;
  /** charged x fee_pct + IVA. */
  fee: Centavos;
  /** The terminal's; with no terminal, the general card_fee_pct. */
  fee_pct: DecimalString;
  name: string | null;
  /** None = no terminal: none, or two or more, in use that day. */
  terminal_id: string | null;
}

/**
 * Since v0.78.0 (#1399, proposed): a card terminal of the location, for the cashier to say
 * which one a card payment went through. Never its percentage (that is for the back office).
 */
export interface CardTerminalRef {
  /** The last day in use, included; none: still in use. */
  ends_on?: string | null;
  id: string;
  /**
   * @minLength 1
   * @maxLength 120
   */
  name: string;
  starts_on: string;
}

/**
 * A new percentage or new days also change past days, as `card_fee_pct` does.
 */
export interface CardTerminalUpdate {
  ends_on?: string | null;
  fee_pct?: DecimalString | null;
  name?: string | null;
  starts_on?: string | null;
  version?: number | null;
}

/**
 * Something a manager should look at. A flag never blocks a sale that already happened.
 */
export type SyncFlag =
  | 'totals_mismatch'
  | 'unknown_menu_item'
  | 'unknown_staff'
  | 'permission_missing'
  | 'business_date_adjusted'
  | 'shift_closed'
  | 'clock_skew'
  | 'duplicate_folio'
  | 'sync_conflict'
  | 'identity_unverified'
  | 'price_changed'
  | 'reference_redacted'
  | 'device_qr_fact'
  | 'table_cash_cleared'
  | 'duplicate_hand_in'
  | 'tip_not_theirs'
  | 'tip_amount_mismatch'
  | 'tip_paid_self'
  | 'hand_over_unverified'
  | 'sold_out_sent'
  | 'held_on_closed_bill';
export type CashMovementKind =
  'cash_in' | 'cash_out' | 'withdrawal' | 'correction' | 'write_off' | 'tip_payout';
/**
 * Cash that enters or leaves the drawer outside a sale. Append-only.
 */
export interface CashMovement {
  /** Always positive, except a correction: its signed effect on the drawer. */
  amount: Centavos;
  authorization_proof?: string | null;
  authorized_by?: string | null;
  corrects_id?: string | null;
  /** Since v0.93.0 (#1475, proposed): only with `from_staff_id`. The payments at the table of that waiter this receipt receives, by id (it may be empty: a receipt that makes up what an earlier one fell short of). A covered payment reversed later was paid back from the drawer; one no receipt covers is still hers to hand over. Ids that are not her cash at the table of this shift count for nothing. Null: a receipt from before v0.93.0, counted by its amount alone. Since v0.120.0 (#1576, proposed, "propina-tuya") a payment at the table is worth its `amount` to the receipt, never its `tip`: the waiter keeps her cash tips; what a receipt received above the amounts it covers (an older app's, with her tips in it) is no cash the drawer expects. A `tip_payout` names the card payments whose tips it pays (required there, at least one): a tip is paid by the earliest payout that names it, by (`created_at`, id); a payout flagged `permission_missing`, `unknown_staff` or `identity_unverified` pays no tip (its amount still left its drawer); a payout naming a payment another stored payout paid is stored and flagged `duplicate_hand_in`, and its amount still left its drawer. Since v0.123.0 (#1591, proposed): a payout pays only the card tips of the waiter it names, `from_staff_id`: the waiter who held the order when the card payment was made, never read from `assigned_to`. Since v0.127.0 (#1602, proposed): from the hand-overs that count: a `waiter_changed` not marked `unproven` (or vouched for) whose `from` held the order by the ones counted before it, chained from `opened_by`, each time the earliest (by `at`, then id) from whoever holds it (a vouched one counts whoever holds it); each takes effect at its `at`, never before the one before it in the chain. The rest move no tip and flag the order `hand_over_unverified`. A payout of a tip the hand-overs leave in doubt is flagged `tip_not_theirs`: to a waiter who made a marked hand-over of the order from himself, or with a marked one from him dated in his time with the order before the payment, or when a hand-over from his giver to someone else dated at or after his does not count or is dated by the payment, or, in the last time with the order, when `assigned_to` names someone else. Read by every device and the server alike once they hold the order. A payment it names that is not such a tip (another waiter's, another location's, not a card payment or with no tip) stays owed to its waiter, and the payout is flagged `tip_not_theirs` when the server already holds that payment as it arrives. Only payouts are matched against payouts (`duplicate_hand_in`), and receipts against receipts: a payout of a tip is a duplicate when another stored payout pays it, or names it and goes to a waiter who ever held the order (assigned, handed, opened it or rang a line on it). Since v0.161.0 (#1708, proposed, "spei-caja"): a transfer, voucher or `other` payment's tip is paid as a card tip; a `qr` one is not such a tip. */
  covers_payment_ids?: string[] | null;
  created_at: string;
  created_by: string;
  device_id: string;
  /** Makes a cash-out an expense. */
  expense_category_id?: string | null;
  /** Set by the server; ignored on push. */
  flags?: SyncFlag[];
  /** Since v0.94.0 (#1487, proposed): only with `from_staff_id`, and without `covers_payment_ids` (with them: #1511 below). The closed shift of the location whose close left this waiter's cash with her (`ShiftClose.hand_ins_left`), received now in a later shift: the cash enters this movement's drawer (`shift_id`) as any cash-in, it is no hand-in of this shift, and the closed shift's report counts it as received after the close (`HandIn.received_after_close`). A manager's: when neither `created_by` nor `authorized_by` holds `pos.reopen`, it is stored and flagged `permission_missing`; an `authorization_proof` signs `from_staff_id` and this id too. Since v0.96.0 (#1502, proposed) a `write_off` names the closed shift and the waiter too (both required): what it writes off is out of what she still owes there, in no drawer (`shift_id` is the device's open shift it was recorded in), with the same manager's rule and proof. Since v0.98.0 (#1511, proposed, "cualquier-turno"): a `cash_in` that names it WITH `covers_payment_ids` receives a waiter's cash she took at the table in another OPEN shift of the location (the shift her tablet charged into): the cash enters this movement's drawer as any cash-in, it is no hand-in of this shift, and in the named shift the covered payments are hers to hand over no more (`HandIn.pending`); they stay that shift's sales. Not a manager's: `pos.cash_movement` is enough, unless the server holds the named shift closed (then `pos.reopen`, as above). One flagged `permission_missing`, `unknown_staff` or `identity_unverified` still puts its cash in its own drawer but receives nothing in the named shift. It is never counted as received after a close (`HandIn.received_after_close`). A receipt that covers a payment another receipt the server holds already covers is stored and flagged `duplicate_hand_in`; one naming another location's shift is refused `wrong_location`. */
  from_shift_id?: string | null;
  /** Since v0.89.0 (#1449, proposed): only a `cash_in`. The waiter whose cash at the table (`Payment.at_table`) this receives: the cashier's "Recibir". It moves that cash into the drawer's count and takes it off the waiter's "por entregar". Since v0.120.0 (#1576, proposed) also a `tip_payout`: the waiter the drawer paid her card tips to (required there). */
  from_staff_id?: string | null;
  id: string;
  kind: CashMovementKind;
  note?: string | null;
  /**
   * @minLength 1
   * @maxLength 60
   * @pattern ^[a-z0-9_]+$
   */
  reason_code: string;
  shift_id: string;
}

export interface CategoryAmount {
  /** Centavos, >= 0. */
  amount: Centavos;
  category_id: string;
  name: string;
}

/**
 * Since v0.203.0 (#1810, proposed, "corregir-cambio"): a "Corregir cambio" of a cash
 * payment in this drawer, printed under "Cambio corregido".
 */
export interface ChangeFix {
  at: string;
  /** The manager whose PIN allowed it. Named in `staff_names`. */
  authorized_by?: string | null;
  /** Who recorded it. Named in `staff_names`. */
  by: string;
  /** The payment's `change` (0 when none). */
  change: Centavos;
  /** `ChangeFixData.change_given`. */
  change_given: Centavos;
  /** False: the server marked it `unproven` (a cashier's after the server held the shift closed, someone else's without a manager's PIN, or a person it could not prove): it is in no `expected_cash`. Printed "No cuenta", for a manager. */
  counted?: boolean;
  /** `change` - `change_given`: what it adds to `expected_cash` (below 0: the guest got more change than the payment says). 0 when it does not count. */
  difference: Centavos;
  /** The `change_corrected` event. */
  event_id: string;
  folio: string;
  order_id: string;
  payment_id: string;
}

export interface ChangesArea {
  deleted_ids?: string[];
  upserts?: Area[];
}

export interface MenuCategory {
  id: string;
  is_active?: boolean;
  /**
   * @minLength 1
   * @maxLength 120
   */
  name: string;
  parent_id?: string | null;
  sort_order?: number;
  /** Since v0.83.0 (#1236): the food-cost target of the dishes of the category, in percent points ('30' is 30 %), 0 to 100. The effective target of a dish is its own, else its category's, else the restaurant's (`TenantSettings.target_food_cost_pct`); `DishCost.target_source` says which. Null: none set here, the next level applies. On a PATCH, null clears it and leaving it out changes nothing. Set by who may change the menu (`catalog.write`). Read on the back-office routes only: a POS device is sent null. */
  target_food_cost_pct?: DecimalString | null;
  version: number;
}

export interface ChangesMenuCategory {
  deleted_ids?: string[];
  upserts?: MenuCategory[];
}

export type MenuItemKind = 'dish' | 'drink' | 'combo' | 'other';
/**
 * #1728 (proposed, v0.178.0): the mark that keeps a dish sold out, for the "Agotados" list
 * ("Toño · 21:04 · por hoy").
 */
export interface SoldOut {
  /** The person who marked it (the cook of the PIN session or the manager who typed their PIN); null from the back office. */
  by: string | null;
  /** When it ends by itself, decided by the server: the start of the location's next business day after `since` ("Por hoy"). Null: until someone puts it back ("Hasta que lo quite", and every mark of the back office). A device shows the dish for sale from this instant on its estimate of the server's clock, never its own midnight. */
  ends_at: string | null;
  /** The mark's own clock (`changed_at`); null for a mark the back office made before the server kept one. */
  since: string | null;
}

export interface MenuItem {
  /**
   * Since v0.104.0 (#1544, proposed): the allergens the restaurant says the dish contains, once each, in `Allergen` order. Empty: the restaurant has not said; a screen then says it has no allergen information, never that the dish is free of them.
   * @maxItems 12
   */
  allergens?: Allergen[];
  category_id: string;
  /** Since v0.104.0 (#1544, proposed): what the dish has, as the restaurant writes it for the staff ('Tortilla de maíz, cerdo al pastor, piña, cebolla y cilantro'). Trimmed; null: none. */
  description?: string | null;
  /** Without a recipe a sale cannot discount stock. */
  has_recipe?: boolean;
  id: string;
  /** False = archived: hidden, kept for reports. */
  is_active?: boolean;
  /** False = sold out ('86'). Since v0.178.0 (#1728) as of the server's clock when read: a mark "Por hoy" whose `sold_out.ends_at` has passed reads true. */
  is_available?: boolean;
  kind: MenuItemKind;
  /** Since v0.37.0 (#750, proposed): the dish's own price floor, in centavos (per kilo when sold by weight), for an `open_price` item: the tablet refuses a lower typed price, and a POS line whose `price`, or whose price after its money-off options, is under it, or a part of a plate of an item not sold by weight, raises `price_changed` and holds the sale for review (the sale is stored either way). It adds to the 1 peso floor, never lowers it. Null: none set. It counts only while `open_price` is true. Set by who may change the menu (`catalog.write`). */
  min_price?: Centavos | null;
  /** Since v0.24.0 (#477, proposed): the least, in kilos, a POS line of an item sold by weight may weigh, 0.1 for 'Arrachera por kilo'. A new line under it raises `price_changed` and holds the sale for review. From 0.001 (1 g) to 1000. Null: none set, and the 1 g floor stays. It counts only while `sold_by_weight` is true. Set by who may change the menu (`catalog.write`). */
  min_weight_kg?: DecimalString | null;
  /** In the order they are asked. */
  modifier_group_ids?: string[];
  /**
   * @minLength 1
   * @maxLength 120
   */
  name: string;
  /** Since #1930 (proposed, recommended default "platillo-libre"): the item a POS rings a dish that is not on the menu as ("Fuera de menú": the guest asks for something the menu does not have). The app never shows it as a tile or a search result; it offers it from an empty search, with the name the waiter typed (the line's `name`), a typed price (the line's `price`, like `open_price`), a whole quantity and a station (the line's `station_id`). A line of it is checked as an open price (the 1 peso floor, its tax rate, no options, no fraction) and, above the location's `Location.off_menu_pin_above` a unit, needs a manager's proven `OrderLine.price_approval`; without one the sale is stored and raises `price_changed` (never refused). The corte lists its lines apart (`ShiftReport.off_menu_items`). At most one per location's catalog. On the real API none is marked yet (#1937): always false there. */
  off_menu?: boolean;
  /** Since v0.16 (#310): 'precio abierto', priced when it is sold (market fish, the daily special). Its price and quantity are not compared with the menu's (since #746, proposed), but a POS line of it under 1 peso (per kilo when sold by weight) or under its own floor `min_price` (since v0.37.0, #750), or charging less than 1 peso in all, or with another tax rate or option than the catalog's, raises `price_changed` and holds the sale for review; so does a line of any other item at another price than the menu's that day. Set by who may change the menu (`catalog.write`), on the real API too since v0.18 (#462). */
  open_price?: boolean;
  /** With IVA, for the location asked for. */
  price: Centavos;
  /** For kitchen tickets. */
  short_name?: string | null;
  sku?: string | null;
  /** Since v0.18 (#462): 'se vende por peso'. `price` is per kilo, and a POS line of it has its quantity in kilos: 0.35 of 'Arrachera por kilo' at 48000 is 16800. Any quantity from 1 g (0.001) that charges something is fine; the line's `price` is still checked against the menu's (another one, a weight under 0.001 since v0.21, or a weight that charges 0 centavos, raises `price_changed`). A fraction of an item without the mark (or open price) raises it. Set by who may change the menu (`catalog.write`). */
  sold_by_weight?: boolean;
  /** Since v0.178.0 (#1728, proposed): who marked it, when, and when it ends by itself; null while the dish is for sale. */
  sold_out?: SoldOut | null;
  sort_order?: number;
  /** Where its ticket prints. None = nowhere. */
  station_id?: string | null;
  /** Since v0.83.0 (#1236): the food-cost target of the dish, in percent points ('30' is 30 %), 0 to 100. The effective target of a dish is its own, else its category's, else the restaurant's (`TenantSettings.target_food_cost_pct`); `DishCost.target_source` says which. Null: none set here, the next level applies. On a PATCH, null clears it and leaving it out changes nothing. Set by who may change the menu (`catalog.write`). Read on the back-office routes only: a POS device is sent null. */
  target_food_cost_pct?: DecimalString | null;
  /** Fraction as a decimal string: '0.16' means 16 %. From 0 to 9.9999, up to 4 decimals. */
  tax_rate: DecimalString;
  version: number;
}

export interface ChangesMenuItem {
  deleted_ids?: string[];
  upserts?: MenuItem[];
}

/**
 * What choosing a modifier does to the recipe: '+30 ml of oat milk', '-1 tortilla'.
 */
export interface IngredientEffect {
  ingredient_id: string;
  /** In the ingredient's base unit; negative removes. */
  qty_delta: DecimalString;
}

export interface ModifierOption {
  id: string;
  /** Recipe quantities are costing data: `[]` for a caller without `costing.read` (user-token reads; the POS snapshot is a separate question). */
  ingredient_effects?: IngredientEffect[];
  is_active?: boolean;
  /**
   * @minLength 1
   * @maxLength 120
   */
  name: string;
  /** Integer centavos (MXN). */
  price_delta?: Centavos;
  sort_order?: number;
  /** Since v0.171.0 (#1725, proposed, recommended default "combo-por-estacion"): where this option's part of the dish is made ('Sale por: Barra'), so each part of a combo goes to its own station: the drink of a kids' combo to Barra, its dish to Cocina. Null: the item's own station, as before. A station belongs to one location: the POS snapshot sends it only to the devices of that location (null to the others, so the option goes with the item there). The price is the item's and the option's as before: a part has no price of its own. */
  station_id?: string | null;
}

export interface ModifierGroup {
  id: string;
  is_active?: boolean;
  /** @minimum 1 */
  max_select?: number;
  /**
   * 1 or more makes the group required.
   * @minimum 0
   */
  min_select?: number;
  /**
   * @minLength 1
   * @maxLength 120
   */
  name: string;
  options: ModifierOption[];
  version: number;
}

export interface ChangesModifierGroup {
  deleted_ids?: string[];
  upserts?: ModifierGroup[];
}

export type Permission =
  | 'pos.sell'
  | 'pos.pay'
  | 'pos.void'
  | 'pos.discount'
  | 'pos.reopen'
  | 'pos.shift'
  | 'pos.cash_movement'
  | 'pos.kitchen'
  | 'pos.sold_out'
  | 'catalog.read'
  | 'catalog.write'
  | 'staff.manage'
  | 'devices.manage'
  | 'settings.manage'
  | 'inventory.read'
  | 'inventory.write'
  | 'inventory.count'
  | 'inventory.waste'
  | 'purchasing.read'
  | 'purchasing.write'
  | 'costing.read'
  | 'finance.read'
  | 'finance.write'
  | 'reports.read'
  | 'sales.review'
  | 'alerts.read';
/**
 * Lets one paired device check a PIN with no network. Made for that device: it needs the
 * verifier key the device got when it was paired (`PairResponse.verifier_key_b64`), so a
 * copy of the device's database alone tests no guess. `tamal_contracts.pin` has the sums.
 * The PIN itself never leaves the server.
 */
export interface PinVerifier {
  algo?: 'pbkdf2-sha256+device-key';
  /**
   * How many digits the PIN has.
   * @minimum 4
   * @maximum 6
   */
  digits: number;
  /**
   * HMAC-SHA-256(verifier key, 'tamal/pin-verifier/v1' + PBKDF2(PIN)): 32 bytes.
   * @minLength 44
   * @maxLength 44
   * @pattern ^[A-Za-z0-9+/]+={0,2}$
   */
  hash_b64: string;
  /**
   * PBKDF2 rounds. Outside these bounds: refuse it.
   * @minimum 100000
   * @maximum 5000000
   */
  iterations: number;
  /**
   * 16 bytes or more.
   * @minLength 24
   * @pattern ^[A-Za-z0-9+/]+={0,2}$
   */
  salt_b64: string;
}

export type Role = 'owner' | 'admin' | 'manager' | 'cashier' | 'waiter' | 'kitchen' | 'support';
/**
 * A staff member as a POS device sees it (part of the snapshot).
 */
export interface PosStaff {
  /**
   * @minLength 1
   * @maxLength 120
   */
  display_name: string;
  id: string;
  is_active: boolean;
  /** What this person may do on the device, where they are in by PIN: since v0.32 (#648) the same list a PIN session of their role holds (`pin_session_permissions`), never the account's, so an offline tablet holds no `costing.read`, `purchasing.read` or finance permission either. The POS permissions are all there. */
  permissions: Permission[];
  pin: PinVerifier | null;
  role: Role;
}

export interface ChangesPosStaff {
  deleted_ids?: string[];
  upserts?: PosStaff[];
}

export type StationKind = 'kitchen' | 'bar' | 'other';
/**
 * Where tickets are prepared. The printer behind it is configured on each device.
 */
export interface Station {
  id: string;
  is_active?: boolean;
  kind: StationKind;
  location_id: string;
  /**
   * @minLength 1
   * @maxLength 120
   */
  name: string;
  /** TM-2116 (proposed, recommended default "recibe-en-pantalla"): the station reads its tickets on a Cocina screen ("Recibe en pantalla"). A send to it with no printer on the tablet counts as reached while a Cocina screen showing this station was seen by the server less than 2 minutes ago (`PullResponse.station_screens`, server time) and the tablet is online; otherwise the waiter keeps #1130's warning. Off by default. Changed with `PATCH /v1/stations/{id}`, which needs `catalog.write`. */
  receives_on_screen?: boolean;
  version: number;
}

export interface ChangesStation {
  deleted_ids?: string[];
  upserts?: Station[];
}

/**
 * #1923 (proposed, recommended default "apartar-mesa"): a free table kept for a
 * reservation ("Apartada 21:00 · García"). A fact with its own clock (contract section 5.22).
 */
export interface TableHold {
  /** Who changed it last. */
  by?: string | null;
  /** The fact's own clock: the latest one wins. */
  changed_at: string;
  /** True: Apartada. False: the hold was taken off (or seated). */
  held: boolean;
  /** The hour it is kept for, "21:00", in the location's time; null: no hour. */
  held_for?: string | null;
  /** Who it is kept for, a short name; null: none. Personal data: never logged or written to the audit trail. */
  name?: string | null;
}

/**
 * #1923 (proposed): a table out of use ("Fuera de servicio": a broken chair). Its own
 * fact with its own clock, apart from the hold, so who may change it never depends on the hold.
 */
export interface TableService {
  /** Who changed it last. */
  by?: string | null;
  /** The fact's own clock: the latest one wins. */
  changed_at: string;
  /** True: Fuera de servicio. False: back in service. */
  out_of_service: boolean;
}

export interface Table {
  area_id: string;
  /** Since #1923 (proposed): the table's hold, kept with its clock also once taken off; null: never held. Only a POS device sets it (`PUT /v1/pos/tables/{table_id}/marks`). */
  hold?: TableHold | null;
  id: string;
  is_active?: boolean;
  /**
   * @minLength 1
   * @maxLength 20
   */
  label: string;
  seats?: number | null;
  /** Since #1923 (proposed): whether the table is out of service, with its clock; null: never marked (in service). */
  service?: TableService | null;
  sort_order?: number;
  version: number;
}

export interface ChangesTable {
  deleted_ids?: string[];
  upserts?: Table[];
}

/**
 * The closed palette for expense categories and charts (TM-2056). The key travels, never a
 * hex code: each app decides how a color looks. The order is the one new categories take.
 */
export type PaletteColor =
  | 'naranja'
  | 'lila'
  | 'celeste'
  | 'rosa'
  | 'amarillo'
  | 'azul'
  | 'lima'
  | 'arena'
  | 'durazno'
  | 'gris';
/**
 * The color of each concept in the charts. Profit and sales keep their own fixed colors.
 */
export interface ChartColors {
  commissions: PaletteColor;
  dish_cost: PaletteColor;
  expenses: PaletteColor;
  fixed_costs: PaletteColor;
  payroll: PaletteColor;
  supplies: PaletteColor;
}

export interface EqualPart {
  /**
   * @minimum 1
   * @maximum 9999
   */
  part: number;
  /**
   * @minimum 2
   * @maximum 9999
   */
  parts: number;
}

export type FiscalStatus = 'none' | 'requested' | 'stamped' | 'in_global';
export type CheckStatus = 'open' | 'paid';
export interface Totals {
  /** Centavos, >= 0. */
  discount: Centavos;
  /** total - paid. */
  due: Centavos;
  /** total + discount: what it would cost with no discount, with IVA. The sum of the gross of its lines that are not voided. */
  gross: Centavos;
  /** Sum of its payments, without tips, at most 2^53 - 1 (#972). */
  paid: Centavos;
  /** total - tax: the amount without IVA. */
  subtotal: Centavos;
  /** Centavos, >= 0. */
  tax: Centavos;
  /** Sum of the tips of its payments, at most 2^53 - 1 (#972). Not a sale. */
  tip: Centavos;
  /** What the customer owes, with IVA, without tip. */
  total: Centavos;
}

/**
 * One bill. Every order has at least one. The checks of an order and their numbers are
 * one fact, the split: it changes whole, with the clock `Order.changed_at.split`.
 */
export interface Check {
  /** Only when the order is split equal: its position by `seq`, and how many checks the order has. */
  equal_part?: EqualPart | null;
  /** Only moves forward: none, requested, in_global, stamped. */
  fiscal_status?: FiscalStatus;
  id: string;
  /** False: the split of the order no longer includes this check, but a line, a payment or an invoice still points at it, so it stays until nothing does. Set by the server; send it back as it came. */
  in_split?: boolean;
  /** Fixed when the check is created. */
  label?: string | null;
  /**
   * 1, 2, 3... as printed: 'Cuenta 2'. Unique in the order.
   * @minimum 1
   * @maximum 9999
   */
  seq: number;
  /** Computed like the amounts: paid when it has a payment and nothing is due. */
  status: CheckStatus;
  totals: Totals;
}

/**
 * `POST /v1/pos/orders/{order_id}/checks/{check_id}/pay-link` (TM-905): a one-time link to
 * pay one check, made by the server when a tablet prints the pre-check; the tablet prints
 * `url` as the QR. Shown once: the server keeps only the token's hash, and no table secret
 * is ever stored on a tablet. A new link for the same check ends the earlier one at once,
 * except one that already started a checkout: that one keeps reading its own checkout (the
 * guest's page and receipt stay) until `expires_at`, and starts no other.
 * The link is spent when the guest starts a checkout with it: a spent link starts no second
 * checkout (the one same `401`) but still reads its check's bill and its own checkout (so the
 * page follows it) until `expires_at`. A checkout that ends with no payment (declined,
 * cancelled, expired) gives the link back if it is still the check's newest link, so one-time
 * means one payment, not one try (decided by ERMO 2026-12-17). A paid link never comes back:
 * once any checkout on it is captured, even late (after another checkout started on the
 * link), no unpaid checkout gives it back. An unknown, expired,
 * replaced (and unspent) or malformed link gets the one same `401` everywhere, and so does a
 * request that sends both a link and a table token.
 * The link finds its order by the order's id, never by the table, so a moved table or a second
 * order on the table cannot send it to another bill.
 * `amount` is what the check owed on the server's copy (its net due, #1058) when the link
 * was made, for the tablet to show; the guest page charges what is owed when the guest
 * starts, never a number from a tablet or from this field.
 */
export interface CheckPayLink {
  /** Centavos, > 0. */
  amount: Centavos;
  check_id: string;
  created_at: string;
  expires_at: string;
  order_id: string;
  /**
   * What the QR holds: `https://tamal.app/p#<token>`.
   * @maxLength 2048
   * @pattern ^https://tamal\.app/p#[A-Za-z0-9_-]{21}[AQgw]$
   */
  url: string;
}

export interface DenominationCount {
  /**
   * @minimum 0
   * @maximum 9999
   */
  count: number;
  /** 50000 = a $500 bill. */
  denomination: Centavos;
}

/**
 * Since v0.100.0 (#1521, proposed): one payment of a waiter's cash at the table a close
 * lists (`HandInLeft.payments`), with what it is worth.
 */
export interface LeftPayment {
  /** Cash and tip, as the closing device counted it. */
  amount: Centavos;
  payment_id: string;
}

/**
 * Since v0.92.0 (#1474, proposed): cash one waiter still held at the table when a shift was
 * closed: what its corte listed as "Por entregar" for her.
 */
export interface HandInLeft {
  /** Cash and tips she took less what was received. */
  amount: Centavos;
  /** Since v0.100.0 (#1521, proposed): her cash at the table in the shift that the shift's own receipts did not cover, by payment, each with what it is worth: what she still held and what another open shift's drawer had received of it (`CashMovement.from_shift_id` with `covers_payment_ids`), as the closing device knew it. With `short` and `spare` it lets the server and every tablet work out what is left with her once such a receipt the closing device had not pulled arrives, or one is corrected (`tamal_pos_core.left_cash.left_pending`): the corte's `pending` again, from what the close recorded. Null: a close from before v0.100.0, or one that could not list them; `amount` is then what is left. */
  payments?: LeftPayment[] | null;
  /** Since v0.100.0 (#1521): what the shift's own receipts of her cash received below the payments they cover (still hers). Read only with `payments`. */
  short?: Centavos;
  /** Since v0.100.0 (#1521): what the shift's own receipts received above the payments they cover that may make up what another drawer's receipt fell short of. Read only with `payments`. */
  spare?: Centavos;
  staff_id: string;
}

export interface ShiftClose {
  at: string;
  /** Since v0.155.0 (#175): the proof that `authorized_by` typed their PIN for this recount (`tamal_contracts.pin.recount_authorization_message`: the shift, `by`, `counted_cash` and `recount_reason`, at `at`, on the device that pushes it). One that does not check is stored, held and flagged `identity_unverified`. */
  authorization_proof?: string | null;
  /** Since v0.155.0 (#175, proposed, "recontar-pin"): on a recount by the person who closed the shift (the kept close's `by`), the manager who allowed it: someone else who may reopen (`pos.reopen`). The closer saw the expected cash and the difference, so their recount stands only with it and its `authorization_proof`; one without, or allowed by someone who may not reopen, is stored, held (`sync_conflict`) and flagged `permission_missing`, never applied. Since TM-2264 (proposed, "recuento-marcado"): the closer herself, when the server's staff records show no other active person of the location with a PIN who may reopen and she may reopen; the recount then stands and the corte says so. Allowed by herself otherwise, the shift is refused `needs_second_manager` and nothing of it is stored. Null: not a recount, a recount by a manager who did not close the shift, or one sent before v0.155.0. */
  authorized_by?: string | null;
  by: string;
  counted?: DenominationCount[];
  /** Centavos, >= 0. */
  counted_cash: Centavos;
  /** counted_cash - expected_cash. */
  difference: Centavos;
  /** As the device computed it; the server recomputes. */
  expected_cash: Centavos;
  /**
   * Since v0.92.0 (#1474, proposed): the cash each waiter still held at the table (`Payment.at_table`) when the device closed, as its corte listed it, one entry per person. Set once with the close. A close that leaves any is a manager's: when `by` does not hold `pos.reopen`, the shift is stored and flagged `permission_missing`. A waiter's "Mi turno" keeps showing it after the close, until a later shift receives it (`CashMovement.from_shift_id`, since v0.94.0). Empty: nothing left, or a close from before v0.92.0.
   * @maxItems 200
   */
  hand_ins_left?: HandInLeft[];
  /** Since #1998 (proposed, "falta-motivo"): why the count differs from `expected_cash`, as the person who counted said it ("Cambio mal dado"). The app asks it when `difference` is not 0 and requires it past $100.00 either way. A closed shift whose standing close differs is a `cash_difference` alert (section 6) for who holds `reports.read`. A recount by the app keeps the close's note. */
  note?: string | null;
  /** Since v0.43 (#718): the opening float `expected_cash` was summed from, the one that stood on the device when it closed (a clearance it had pulled, else the shift's). Part of the close, so set once with it. A float a person clears after it moves the cash the shift was counted against by the float that stands minus this one. Null: a close from before v0.43; a tablet then takes a float cleared while the shift was open (`resolution.counted_cash` null) as already in `expected_cash`, and one cleared with a count as not. */
  opening_float?: Centavos | null;
  /** Set on a recount: the person who closed the shift, or one who may reopen (`pos.reopen`: a manager), counted the drawer again after the close, and says why. A recount is a later close of the same shift; when it stands is contract 03 section 5.1 rule 6 (since v0.8; since v0.8.1 a recount by another person than the one who made the standing recount holds the shift). */
  recount_reason?: string | null;
}

/**
 * What opened a shift: the fields of `Shift` that are fixed at creation.
 */
export interface ShiftOpening {
  device_id: string;
  opened_at: string;
  opened_by: string;
  /** Centavos, >= 0. */
  opening_float: Centavos;
}

/**
 * One opening or one close the server received for a shift (since v0.8, #293). Set by
 * the server: who pushed it and when, so a person can see both values when two devices
 * disagree. Exactly one of `opening` and `close`.
 */
export interface ShiftReceived {
  close?: ShiftClose | null;
  /** The device whose push brought it. Null: received before v0.8, when the server did not keep who pushed a close. */
  device_id: string | null;
  opening?: ShiftOpening | null;
  /** The server's clock when it arrived. */
  received_at: string;
}

/**
 * How a person cleared a shift's `sync_conflict` (contract 03 section 5.9, since v0.8):
 * the float and the count that stand. Set by the server.
 */
export interface ShiftResolution {
  /** The server's clock. */
  at: string;
  /** The person's account (user id), not a staff id. */
  by: string;
  /** Null: the shift was still open when it was cleared. */
  counted_cash: Centavos | null;
  /** Centavos, >= 0. */
  opening_float: Centavos;
  /** Why, when the person entered an amount no device sent. Since v0.12 (#368) a later clearance that keeps a value this reason justified, with no new reason, keeps it. */
  reason?: string | null;
  /** Since v0.13 (#417): the person's account (user id) who wrote `reason`, kept with it when a later clearance keeps it; `by` is only the latest person. Null exactly when `reason` is null. */
  reason_by?: string | null;
}

export type ShiftStatus = 'open' | 'closed';
/**
 * One cashier's drawer from opening to count ('corte de caja').
 */
export interface Shift {
  business_date: string;
  close?: ShiftClose | null;
  device_id: string;
  flags?: SyncFlag[];
  id: string;
  location_id: string;
  opened_at: string;
  opened_by: string;
  /** Centavos, >= 0. */
  opening_float: Centavos;
  /** The openings and closes the server received for this shift: from each device its first and its latest of each (`SHIFT_RECEIVED_PER_DEVICE`), sorted openings first, then by instant. Set by the server; ignored on push. */
  received?: ShiftReceived[];
  /** The standing recount (since v0.8.1): the last recount that stood without a hold, in the order the server applied them, with the device that pushed it. It counts while the shift is neither held nor resolved with a count; while held, a person can pick it. Kept apart from `received`, so a later value from the same device never pushes it out. Set by the server; ignored on push. */
  recount?: ShiftReceived | null;
  /** How a person cleared its `sync_conflict`. Set by the server; ignored on push. */
  resolution?: ShiftResolution | null;
  status: ShiftStatus;
  updated_at: string;
}

/**
 * Since #2000 (proposed, recommended default (waiter loop r101) "cortes-anteriores"): one row
 * of "Cortes anteriores" (`GET /v1/closed-shifts`): a closed shift and its corte's three figures,
 * the server's own (`ShiftReport.expected_cash`, `counted_cash` and `difference`), so the row
 * says what the corte it opens says.
 */
export interface ClosedShift {
  /** `ShiftReport.cashier_name`: who opened the shift. */
  cashier_name: string;
  /** `ShiftReport.counted_cash`: the count that stands. */
  counted_cash?: Centavos | null;
  /** `ShiftReport.difference`: counted minus expected. */
  difference?: Centavos | null;
  /** `ShiftReport.expected_cash` of the shift. */
  expected_cash: Centavos;
  shift: Shift;
}

export type CogsBasis = 'theoretical' | 'actual';
export interface CostComponent {
  base_unit: BaseUnit;
  cost?: Centavos | null;
  ingredient_id: string;
  is_prepared?: boolean;
  name: string;
  price_changed_on?: string | null;
  /** Quantity as a decimal string, up to 6 decimals. */
  qty_base: DecimalString;
  /** Of the dish's cost. */
  share_pct?: DecimalString | null;
  unit_cost?: DecimalString | null;
}

export type CostConfidence = 'confirmed' | 'estimated' | 'missing';
export interface QtyInUnit {
  /** Quantity as a decimal string, up to 6 decimals. */
  qty: DecimalString;
  unit: string;
}

export interface CountLine {
  base_unit: BaseUnit;
  counted_at?: string | null;
  counted_by?: string | null;
  /** None = not counted yet. */
  counted_qty?: DecimalString | null;
  /** As typed: '3 cajas' + '4 pza'. */
  entries?: QtyInUnit[];
  ingredient_id: string;
  name: string;
  storage_area_id?: string | null;
}

export interface CountProgress {
  counted: number;
  total: number;
}

export type CountStatus = 'open' | 'closed';
/**
 * A physical count. The expected quantity is frozen when it starts and is not shown to
 * the person counting.
 */
export interface Count {
  closed_at?: string | null;
  closed_by?: string | null;
  id: string;
  lines: CountLine[];
  location_id: string;
  note?: string | null;
  progress: CountProgress;
  started_at: string;
  started_by: string;
  status: CountStatus;
  storage_area_ids: string[];
  version: number;
}

export interface CountCreate {
  location_id: string;
  note?: string | null;
  /** [] = the whole location. */
  storage_area_ids?: string[];
}

export interface CountLineInput {
  /** Their sum is the count. [] = clear the line. */
  entries: QtyInUnit[];
  ingredient_id: string;
}

export interface CountLinesSave {
  /**
   * @minItems 1
   * @maxItems 500
   */
  lines: CountLineInput[];
}

export interface CountMetric {
  previous?: number | null;
  value: number;
}

export interface CountSummary {
  closed_at?: string | null;
  /** Set once the count is closed. Null for a caller without `costing.read`. */
  difference_value?: Centavos | null;
  id: string;
  location_id: string;
  progress: CountProgress;
  started_at: string;
  status: CountStatus;
  storage_area_ids: string[];
}

/**
 * One courtesy of a shift's sales (since v0.50.0, #847, proposed): a dish made free, with
 * who gave it and why, so the corte names each one and not only their sum. `amount` is what
 * the courtesy took off the check (the line's `amounts.discount`).
 */
export interface CourtesyItem {
  /** Centavos, >= 0. */
  amount: Centavos;
  at: string;
  /** The manager whose PIN allowed it, when `by` could not. Named in `ShiftReport.staff_names`. */
  authorized_by?: string | null;
  /** Who gave it. Named in `ShiftReport.staff_names`. */
  by: string;
  folio: string;
  line_id: string;
  /**
   * The dish's name when it was sold.
   * @pattern \S
   */
  name: string;
  note?: string | null;
  order_id: string;
  /** Quantity as a decimal string, up to 6 decimals. */
  qty: DecimalString;
  /**
   * @minLength 1
   * @maxLength 60
   * @pattern ^[a-z0-9_]+$
   */
  reason_code: string;
  /** Since TM-1800 (#1800, proposed): the order's `table_label` (Mesa 4), or none. */
  table_label?: string | null;
}

/**
 * Which POS sales of a location count in reports. With no date the server answers
 * `not_set` (ERMO's decision of 2026-12-08, `warn`, docs/decisions/data-model.md).
 */
export type CutoverStatus = 'set' | 'not_set' | 'from_first_pairing';
/**
 * `PUT /v1/sales/cutovers/{location_id}`. The same date again changes nothing.
 */
export interface CutoverUpdate {
  /** The new Tamal start date; null removes it. Required: send null on purpose. */
  cutover_date: string | null;
}

export interface Metric {
  change_pct?: DecimalString | null;
  /** Same span, one period earlier. */
  previous?: Centavos | null;
  /** Integer centavos (MXN). */
  value: Centavos;
}

export interface ItemPerformance {
  food_cost_pct?: DecimalString | null;
  margin?: Centavos | null;
  menu_item_id: string;
  name: string;
  /** Centavos, >= 0. */
  net_sales: Centavos;
  /** Quantity as a decimal string, up to 6 decimals. */
  units: DecimalString;
}

/**
 * The 'pays for itself' number.
 */
export interface DetectedLosses {
  /** False: no closed count in the period, so no variance. */
  has_count: boolean;
  /** Centavos, >= 0. */
  price_increases_caught: Centavos;
  /** Centavos, >= 0. */
  total: Centavos;
  /** Centavos, >= 0. */
  variance_over_tolerance: Centavos;
  /** Centavos, >= 0. */
  waste: Centavos;
}

export interface PctMetric {
  previous?: DecimalString | null;
  value: DecimalString | null;
}

/**
 * How much to trust the numbers, said out loud.
 */
export interface StatementQuality {
  cogs_basis: CogsBasis;
  /** 'Falta la nómina del 1 al 7 de diciembre'. */
  missing_es?: string[];
  /** Share of sales with no recipe behind them. */
  sales_without_recipe_pct: DecimalString;
}

export interface Dashboard {
  average_ticket: Metric;
  bottom_items: ItemPerformance[];
  cost_of_goods: Metric;
  /** Always null: the money lost is in `GET /v1/reports/losses`. */
  detected_losses?: DetectedLosses | null;
  end: string;
  /** The statement's gross_profit (waste subtracted) over its net_sales. */
  gross_margin_pct: PctMetric;
  location_id: string | null;
  net_profit: Metric;
  net_sales: Metric;
  open_alerts: number;
  quality: StatementQuality;
  start: string;
  tickets: CountMetric;
  top_items: ItemPerformance[];
}

/**
 * One void of a business day (since #1970, proposed, recommended default
 * "anulaciones-del-dia"; waiter loop r90): the corte's row (`VoidItem`) plus where it was.
 */
export interface DayVoid {
  /** What those units were worth (the gross). */
  amount: Centavos;
  at: string;
  /** The manager whose PIN allowed it. Named in `ShiftReport.staff_names`. */
  authorized_by?: string | null;
  /** Who took it off. Named in `ShiftReport.staff_names`. */
  by: string;
  folio: string;
  line_id: string;
  /**
   * The dish's name when it was sold.
   * @pattern \S
   */
  name: string;
  note?: string | null;
  order_id: string;
  /** The units the void took: the line's quantity, or what a partial void left out of it (#1309). */
  qty: DecimalString;
  /** Since TM-2049 (#2049, proposed): the void is a quick void (`LineVoid.quick`): its waiter took it back seconds after Enviar with no PIN. Printed "sin PIN · anulación rápida" after who took it off. False on a bill held `permission_missing` (a quick void the server did not exempt is held like any void without its permission, and the device's mark alone is not shown). */
  quick?: boolean;
  /**
   * @minLength 1
   * @maxLength 60
   * @pattern ^[a-z0-9_]+$
   */
  reason_code: string;
  /** The bill's table when it had one ('Mesa 2'), else null. */
  table_label?: string | null;
  /** The kitchen had already made it (waste). */
  was_prepared: boolean;
}

export type DevicePlatform = 'ios' | 'android' | 'macos' | 'windows' | 'web';
export interface Device {
  app_version: string;
  /**
   * 1 to 6 capitals or digits, unique in the location and never reused; starts every folio this device issues.
   * @pattern ^[A-Z0-9]{1,6}$
   */
  folio_prefix: string;
  id: string;
  last_seen_at?: string | null;
  location_id: string;
  /**
   * @minLength 1
   * @maxLength 120
   */
  name: string;
  paired_at: string;
  paired_by: string;
  /** `PairingCode.id` of the QR this device was last paired with, so the manager's phone knows which tablet its QR made. Null for a device paired before v0.31.0. */
  pairing_code_id?: string | null;
  platform: DevicePlatform;
  revoked_at?: string | null;
}

/**
 * TM-2153: a tablet whose clock was off at its latest push (`GET
 * /v1/locations/{id}/device-clocks`). A manager is told, so the tablet is fixed.
 */
export interface DeviceClock {
  /**
   * The device's clock less the server's at its latest push, in milliseconds: positive = ahead, negative = behind.
   * @minimum -10000000000000
   * @maximum 10000000000000
   */
  ahead_ms: number;
  device_id: string;
  /**
   * @minLength 1
   * @maxLength 120
   */
  device_name: string;
  /** The server's clock at that push. */
  seen_at: string;
  /** The person of the device's latest PIN session the server holds (the latest by when the server received it); null: it holds none. */
  staff_id: string | null;
  /** That person's display name, so a manager on a PIN session (who may not list the staff) reads "La tablet de Ana"; null with `staff_id`. */
  staff_name: string | null;
}

/**
 * `PATCH /v1/devices/{id}` (v0.25.0, #325, proposed): the only thing a manager changes about
 * a device is its name; the name is cosmetic, so the last write wins.
 */
export interface DeviceUpdate {
  /**
   * The device's new name ('Barra').
   * @minLength 1
   * @maxLength 120
   * @pattern \S
   */
  name: string;
}

export type DiscountKind = 'percent' | 'amount' | 'courtesy';
/**
 * TM-2277 ("descuento-grupo"): which lines a percent off the whole order covers. A line's
 * group is its `OrderLine.kind`: `drink` is a drink, any other kind is food.
 */
export type DiscountScope = 'food' | 'drinks';
/**
 * On one line or on the whole order. Per-check discounts are line discounts on its lines.
 */
export interface Discount {
  /** Only for kind = amount. */
  amount?: Centavos | null;
  at: string;
  authorization_proof?: string | null;
  authorized_by?: string | null;
  by: string;
  /** Since TM-2111 (proposed, recommended default "tope-descuento", waiter loop r118): only for kind = percent: the most it takes off, in centavos (section 4 rule 5). A tablet sets it when a manager's PIN allows a percent off the whole order: the pesos the PIN sheet showed, the percent of the dishes that counted then. Dishes added later never take it past the cap; a new PIN gives a new cap. Null (or left out, from an older device): no cap, as before. The manager's proof signs it (section 5.7). */
  cap?: Centavos | null;
  kind: DiscountKind;
  note?: string | null;
  /** Only for kind = percent. 0 < percent <= 100. */
  percent?: DecimalString | null;
  /** Since v0.181.0 (#1744, proposed, recommended default "cortesia-por-plato"): only for kind = courtesy on a line: how many of the line's units it makes free (1 of 2 Gringas sent back cold). Null (or left out, from an older device): all of them, as before. It takes `qty` units' even share of the line's gross (money rule 4: `split_evenly`, the first units take the leftover centavo); a line with no more units than that, or whose quantity is not a whole number, is made free whole. A tablet never puts it on a line sold by weight. It means nothing on the order's discount. The manager's proof signs it (section 5.7). */
  qty?: number | null;
  /**
   * @minLength 1
   * @maxLength 60
   * @pattern ^[a-z0-9_]+$
   */
  reason_code: string;
  /** Since TM-2277 (ERMO, 2027-01-01, "descuento-grupo", waiter loop r155): only for kind = percent on the order: the lines it covers, "Solo comida" (`food`: lines whose `kind` is set and is not `drink`) or "Solo bebidas" (`drinks`: lines whose `kind` is `drink`). The percent comes off those lines alone, rounded once, and is shared over them alone (section 4 rule 5); a cap holds it as usual. Null (or left out, from an older device): every line, as before. A line's discount never carries one. The manager's proof signs it (section 5.7). */
  scope?: DiscountScope | null;
}

/**
 * One discount of a shift's sales that is not a dish's courtesy (since TM-1800, #1800,
 * proposed, recommended default "descuentos-en-corte"): a percent or amount off a live line of
 * a closed ticket, or the discount of the whole bill ("Descuento a la cuenta"), with the bill,
 * the reason, who gave it, who allowed it and when. `amount` is what it took off: a line's, its
 * own part (money rule 4, `discount_amount` of its gross); the bill's, what it shared out over
 * the live lines (their `amounts.discount` less their own). The rows plus the dishes'
 * courtesies (`courtesy_items`) are what `ShiftReport.discounts` counts.
 */
export interface DiscountItem {
  /** What it took off the bill. */
  amount: Centavos;
  at: string;
  /** The manager whose PIN allowed it. Named in `ShiftReport.staff_names`. */
  authorized_by?: string | null;
  /** Who gave it. Named in `ShiftReport.staff_names`. */
  by: string;
  folio: string;
  /** `percent` or `amount`; the whole bill's may be a `courtesy` too. */
  kind: DiscountKind;
  /** The dish's line; null: the discount of the whole bill. */
  line_id?: string | null;
  /** The dish's name when it was sold; null for the whole bill. */
  name?: string | null;
  note?: string | null;
  order_id: string;
  /** For kind = percent. */
  percent?: DecimalString | null;
  /**
   * @minLength 1
   * @maxLength 60
   * @pattern ^[a-z0-9_]+$
   */
  reason_code: string;
  /** The order's, or none. */
  table_label?: string | null;
}

/**
 * Where `target_food_cost_pct` comes from (since v0.83.0, #1236).
 */
export type DishCostTargetSource = 'dish' | 'category' | 'restaurant';
export interface DishCost {
  /** None for a dish with no category (since v0.40.0). */
  category_id?: string | null;
  confidence: CostConfidence;
  /** Per portion. None when missing. */
  cost?: Centavos | null;
  /** cost / price_net. */
  food_cost_pct?: DecimalString | null;
  /** price_net - cost. */
  margin?: Centavos | null;
  margin_after_card_fee?: Centavos | null;
  menu_item_id: string;
  name: string;
  over_target: boolean;
  /** Menu price, with IVA. */
  price: Centavos;
  /** Without IVA. */
  price_net: Centavos;
  /** With IVA: the price that hits the target, rounded to a friendly number. */
  suggested_price?: Centavos | null;
  /** The dish's effective target: its own, else its category's, else the restaurant's (since v0.83.0, #1236). */
  target_food_cost_pct: DecimalString;
  /** Where `target_food_cost_pct` comes from (since v0.83.0, #1236). */
  target_source: DishCostTargetSource;
}

/**
 * Where `target_food_cost_pct` comes from (since v0.83.0, #1236).
 */
export type DishCostDetailTargetSource = 'dish' | 'category' | 'restaurant';
export interface DishCostDetail {
  as_of: string;
  /** None for a dish with no category (since v0.40.0). */
  category_id?: string | null;
  components: CostComponent[];
  confidence: CostConfidence;
  /** Per portion. None when missing. */
  cost?: Centavos | null;
  /** cost / price_net. */
  food_cost_pct?: DecimalString | null;
  /** price_net - cost. */
  margin?: Centavos | null;
  margin_after_card_fee?: Centavos | null;
  menu_item_id: string;
  name: string;
  over_target: boolean;
  /** Menu price, with IVA. */
  price: Centavos;
  /** Without IVA. */
  price_net: Centavos;
  recipe_id?: string | null;
  /** With IVA: the price that hits the target, rounded to a friendly number. */
  suggested_price?: Centavos | null;
  /** The dish's effective target: its own, else its category's, else the restaurant's (since v0.83.0, #1236). */
  target_food_cost_pct: DecimalString;
  /** Where `target_food_cost_pct` comes from (since v0.83.0, #1236). */
  target_source: DishCostDetailTargetSource;
}

export type PaymentMethod = 'cash' | 'card' | 'transfer' | 'voucher' | 'other' | 'qr';
/**
 * Since v0.151.0 (#1679, proposed): one "Devolver un platillo" a shift's drawer paid.
 */
export interface DishRefund {
  /** `DishRefundData.amount`, as given back. */
  amount: Centavos;
  at: string;
  /** The manager whose PIN allowed it. Named in `staff_names`. */
  authorized_by?: string | null;
  /** The `dish_refunded` event. */
  event_id: string;
  folio: string;
  /** The payment's: a card is given back on its terminal. */
  method: PaymentMethod;
  order_id: string;
  /** It gave back more than was left on its payment or of its dishes, or its amount is not the rule's: stored, flagged `sync_conflict`, for a manager. */
  over?: boolean;
  payment_id: string;
  /** Centavos, >= 0. */
  tip: Centavos;
  /** Since v0.165.0 (#1689, proposed): the server marked its event `unproven`: the manager's PIN proof did not check for this refund's money and dishes, nobody allowed it, or its `authorized_by` lacked `pos.void` (or its person had no PIN session). The money still left the drawer; `authorized_by` is what the device said, not a proven manager. Printed "revisar", for a manager. */
  unverified?: boolean;
}

/**
 * What went wrong, for the app to act on (contract section 2). `too_many_orders` is
 * deprecated since v0.11 (#395): no server answers it, since a move of the Tamal start date
 * is never refused for its size; it is removed in the next breaking change of the contract.
 */
export type ErrorCode =
  | 'unauthenticated'
  | 'device_revoked'
  | 'session_expired'
  | 'forbidden'
  | 'not_found'
  | 'validation_error'
  | 'version_conflict'
  | 'conflict'
  | 'idempotency_conflict'
  | 'plan_limit_reached'
  | 'upgrade_required'
  | 'rate_limited'
  | 'payload_too_large'
  | 'pairing_code_invalid'
  | 'pairing_code_expired'
  | 'pairing_code_used'
  | 'device_id_taken'
  | 'settings_not_saved'
  | 'role_not_allowed'
  | 'cannot_clear_own_hold'
  | 'not_held'
  | 'not_informational'
  | 'sr_sales_on_or_after'
  | 'held_sales_in_range'
  | 'too_many_orders'
  | 'table_token_invalid'
  | 'qr_pay_disabled'
  | 'bill_stale'
  | 'nothing_due'
  | 'checkout_active'
  | 'too_many_checkouts'
  | 'webhook_signature_invalid'
  | 'not_a_qr_payment'
  | 'payment_already_reversed'
  | 'qr_pay_not_ready'
  | 'unavailable'
  | 'internal';
export interface ErrorDetail {
  field?: string | null;
  message: string;
}

export interface ErrorBody {
  code: ErrorCode;
  details?: ErrorDetail[];
  /** For developers, in English. */
  message: string;
  /** For the person using the app, in Mexican Spanish. */
  message_es: string;
  request_id?: string | null;
}

/**
 * The body of every non-2xx answer.
 */
export interface ErrorResponse {
  error: ErrorBody;
}

export interface Expense {
  /** Centavos, > 0. */
  amount: Centavos;
  business_date: string;
  /** Set when it was paid from a POS drawer. */
  cash_movement_id?: string | null;
  category_id: string;
  created_at: string;
  created_by: string;
  description?: string | null;
  id: string;
  location_id: string;
  payment_method: PaymentMethod;
  receipt_file_id?: string | null;
  supplier_id?: string | null;
  version: number;
}

export type ExpenseKind = 'fixed' | 'variable';
export interface ExpenseCategory {
  color: PaletteColor;
  id: string;
  is_active?: boolean;
  kind: ExpenseKind;
  /**
   * @minLength 1
   * @maxLength 120
   */
  name: string;
  version: number;
}

export interface ExpenseCategoryCreate {
  /** None: the first color no category uses; with the ten used, the least used. */
  color?: PaletteColor | null;
  kind?: ExpenseKind;
  /**
   * @minLength 1
   * @maxLength 120
   */
  name: string;
}

export interface ExpenseCategoryUpdate {
  color?: PaletteColor | null;
  is_active?: boolean | null;
  kind?: ExpenseKind | null;
  name?: string | null;
  version?: number | null;
}

export interface ExpenseCreate {
  /** Centavos, > 0. */
  amount: Centavos;
  /** None = today at the location. */
  business_date?: string | null;
  category_id: string;
  description?: string | null;
  location_id: string;
  payment_method: PaymentMethod;
  receipt_file_id?: string | null;
  supplier_id?: string | null;
}

export interface ExpenseUpdate {
  amount?: Centavos | null;
  business_date?: string | null;
  category_id?: string | null;
  description?: string | null;
  payment_method?: PaymentMethod | null;
  receipt_file_id?: string | null;
  supplier_id?: string | null;
  version?: number | null;
}

/**
 * A person entered with their PIN on a device. The device writes one each time, also
 * with no network, and pushes it like any document: it is how the server can tell, when the
 * work arrives, that the person in `by` was really at that device. Append-only.
 */
export interface PinSession {
  device_id: string;
  /** Set by the server; ignored on push. */
  flags?: SyncFlag[];
  id: string;
  /**
   * Made at the moment the PIN is typed (`tamal_contracts.pin.session_message`). The device keeps neither the PIN nor anything it could make another proof with.
   * @minLength 44
   * @maxLength 44
   * @pattern ^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$
   */
  proof: string;
  staff_id: string;
  /** When the PIN was typed, by the device's clock. */
  started_at: string;
}

/**
 * The body of `POST /v1/pos/factura-requests/{id}/done`: a PIN session may not write outside
 * `/v1/pos/*` (contract 5.7), so the manager's PIN session typed on this tablet rides in the
 * body, checked as the cook's is for a sold-out mark.
 */
export interface FacturaDoneIn {
  pin_session: PinSession;
}

export type FacturaFlag = 'rfc_invalid' | 'email_invalid' | 'postal_code_invalid' | 'order_unknown';
export type FacturaStatus = 'pending' | 'done';
/**
 * What a manager reads (`pos.reopen`).
 */
export interface FacturaRequest {
  check_id: string | null;
  done_at: string | null;
  done_by_name: string | null;
  email: string;
  flags: FacturaFlag[];
  /** Null while the server does not know the order. */
  folio: string | null;
  id: string;
  location_id: string;
  name: string | null;
  order_id: string;
  postal_code: string | null;
  requested_at: string;
  requested_by: string | null;
  requested_by_name: string | null;
  rfc: string;
  status: FacturaStatus;
  table_label: string | null;
  tax_regime: string | null;
  /** Centavos: the check's total when `check_id` is given, else the order's. Null when `check_id` names no check of this order (never the order's total instead). */
  total: number | null;
}

/**
 * `applied`: a new id, stored. `unchanged`: the server already had this id and rewrote nothing (the first write wins).
 */
export type FacturaRequestAckOutcome = 'applied' | 'unchanged';
/**
 * Never echoes the personal data.
 */
export interface FacturaRequestAck {
  flags: FacturaFlag[];
  id: string;
  /** `applied`: a new id, stored. `unchanged`: the server already had this id and rewrote nothing (the first write wins). */
  outcome: FacturaRequestAckOutcome;
}

/**
 * The body of the PUT. Only lengths are refused; the format is flagged, never refused.
 */
export interface FacturaRequestIn {
  check_id?: string | null;
  /**
   * Personal data.
   * @minLength 1
   * @maxLength 254
   */
  email: string;
  /** Name or razón social. */
  name?: string | null;
  order_id: string;
  postal_code?: string | null;
  /** By the clock of the tablet. */
  requested_at: string;
  /** The staff member at the tablet. */
  requested_by: string;
  /**
   * Personal data.
   * @minLength 1
   * @maxLength 20
   */
  rfc: string;
  /** A SAT code. */
  tax_regime?: string | null;
}

export type Granularity = 'day' | 'week' | 'month' | 'total';
/**
 * Why a check cannot be paid from the guest page now. The page then says "Pide la cuenta a
 * tu mesero" (or, for `checkout_active`, follows that checkout).
 */
export type GuestPayBlock =
  'disabled' | 'stale' | 'nothing_due' | 'checkout_active' | 'too_many_checkouts';
export interface GuestTipOption {
  /** `pct` percent of the check's `total`, rounded half up (money rule 16). */
  amount: Centavos;
  /** Percent points as a decimal string: '34.1' means 34.1 %. */
  pct: DecimalString;
}

/**
 * One check of the open order. Other payers show only as `paid`: never their method,
 * reference or tip.
 */
export interface GuestCheck {
  can_pay: boolean;
  /** Null exactly when `can_pay`. */
  cannot_pay: GuestPayBlock | null;
  /** When `cannot_pay` is `checkout_active`: its hold's end. */
  checkout_active_until?: string | null;
  /** Centavos, >= 0. */
  discount: Centavos;
  /** What the check still owes: total - paid, less the credit of a check of the table paid above its own due; 0 when that covers it. */
  due: Centavos;
  id: string;
  label?: string | null;
  /** The largest tip this check takes from the guest page: the check's tips stay within `tamal_contracts.money.BIG_TIP_PCT` percent of its total (a bigger one needs a manager's PIN, which the guest page has not). */
  max_tip: Centavos;
  /** Centavos, >= 0. */
  paid: Centavos;
  /**
   * As printed: 'Cuenta 2'.
   * @minimum 1
   * @maximum 9999
   */
  seq: number;
  /** Centavos, >= 0. */
  subtotal: Centavos;
  /** Centavos, >= 0. */
  tax: Centavos;
  /** The restaurant's presets on this check's total, those within `max_tip`. */
  tip_options: GuestTipOption[];
  /** Centavos, >= 0. */
  total: Centavos;
}

/**
 * A line as the guest sees it: never its note, who rang it, or a voided line.
 */
export interface GuestBillLine {
  /** What it costs after discounts, with IVA. */
  amount: Centavos;
  /** The check the line is on; null when the order is split in equal parts, and for a dish with no seat in a split by seat (shared by every check, since v0.75.0). Since v0.131.0 (#1618) also null for a dish some checks share (`share_check_ids`); a check's bill lists it when that check is one of them, with the whole dish's amounts. */
  check_id: string | null;
  /** Its own discount and its share of the order's. */
  discount: Centavos;
  /**
   * The options' names, in order.
   * @items.pattern \S
   */
  modifiers?: string[];
  /**
   * Not empty and not only spaces.
   * @pattern \S
   */
  name: string;
  /** Quantity as a decimal string, up to 6 decimals. */
  qty: DecimalString;
}

export type GuestBillState = 'open' | 'none';
/**
 * `GET /v1/guest/bill`: the table's open bill as the guest may see it, from the server's
 * merged copy. Poll it every `poll_seconds` while the page is open.
 */
export interface GuestBill {
  as_of: string;
  checks?: GuestCheck[];
  currency?: 'MXN';
  /** Centavos, >= 0. */
  discount?: Centavos;
  /** Integer centavos (MXN). */
  due?: Centavos;
  /** False: a tablet may hold changes the server has not got yet; the page shows 'Puede no estar al día' and no check can be paid. */
  fresh: boolean;
  lines?: GuestBillLine[];
  /**
   * @minLength 1
   * @maxLength 120
   */
  location_name: string;
  /** Centavos, >= 0. */
  paid?: Centavos;
  /**
   * @minimum 1
   * @maximum 9999
   */
  poll_seconds?: number;
  /**
   * @minLength 1
   * @maxLength 120
   */
  restaurant_name: string;
  state: GuestBillState;
  /** Centavos, >= 0. */
  subtotal?: Centavos;
  /**
   * Not empty and not only spaces.
   * @pattern \S
   */
  table_label: string;
  /** Centavos, >= 0. */
  tax?: Centavos;
  /** Centavos, >= 0. */
  total?: Centavos;
}

export interface GuestReceipt {
  /** Centavos, > 0. */
  amount: Centavos;
  /**
   * Random, per checkout: names it when the guest asks the restaurant or support. Proof of payment is the tablet's 'Pagado por QR', never this code.
   * @pattern ^[A-Z0-9]{6}$
   */
  code: string;
  paid_at: string;
  /**
   * @minLength 1
   * @maxLength 120
   */
  restaurant_name: string;
  /**
   * Not empty and not only spaces.
   * @pattern \S
   */
  table_label: string;
  /** Centavos, >= 0. */
  tip: Centavos;
}

/**
 * One attempt to pay one check. `capturing`: the payment is already in the order and the
 * provider is asked to capture it.
 */
export type QrCheckoutState =
  'open' | 'authorized' | 'capturing' | 'captured' | 'cancelled' | 'expired' | 'failed';
export interface GuestCheckout {
  /** Applied to the check. Without the tip. */
  amount: Centavos;
  check_id: string;
  /** The provider's hosted page, on the provider's domain, while `open`. */
  checkout_url: string | null;
  hold_until: string;
  id: string;
  /** Once `captured`. */
  receipt: GuestReceipt | null;
  state: QrCheckoutState;
  /** Centavos, >= 0. */
  tip: Centavos;
}

/**
 * `POST /v1/guest/checkouts`. The amount is not sent: the server charges what the check
 * still owes on its own copy (its `due` less the table's credit, #1058).
 */
export interface GuestCheckoutStart {
  check_id: string;
  /** Centavos, >= 0. */
  tip?: Centavos;
}

/**
 * The answer to a start: the checkout, and the key that alone reads its receipt later.
 * A repeat under the same `Idempotency-Key` gets the same answer.
 */
export interface GuestCheckoutStarted {
  checkout: GuestCheckout;
  /**
   * 128 random bits in base64url (22 characters), given only to the browser that started the checkout: it alone may read the receipt.
   * @pattern ^[A-Za-z0-9_-]{21}[AQgw]$
   */
  receipt_key: string;
}

/**
 * Since v0.79.0 (#1250, proposed): a waiter's cash at the table, one line per person. Since
 * v0.89.0 (#1449, proposed) it is the cash of the shift's money with `Payment.at_table`, and
 * it is NOT in `expected_cash` until the cashier receives it (`CashMovement.from_staff_id`):
 * what is still to hand over is `amount + tips - received` (never below 0; the report lists
 * it as a line, never as a shortage). Still in `by_method` and `tips`: it is a sale. Since
 * v0.120.0 (#1576, proposed, "propina-tuya") she keeps her cash tips: `pending` and `received`
 * count only the cash for sales (`amount`), never `tips`.
 */
export interface HandIn {
  /** Cash applied to checks, tips left out. */
  amount: Centavos;
  count: number;
  /** Since v0.93.0 (#1475, #1485, proposed): what she still has to hand over: her cash at the table no receipt covers (`CashMovement.covers_payment_ids`) and that is not reversed (since #1824; before, one reversed on the register counted as a refund the drawer paid and stayed hers), plus what receipts fell short of the payments they cover, less what receipts from before v0.93.0 received. Null: a report from before v0.93.0 (`amount + tips - received`). Since v0.120.0 (#1576) each payment counts its amount alone: her cash tips are hers. */
  pending?: Centavos | null;
  /** Since v0.89.0: what the cashier has received from this person in this shift (`cash_in` with `from_staff_id`, its corrections applied), in `expected_cash` up to what she took at the table (a refund after it takes the rest back out). */
  received?: Centavos;
  /** Since v0.94.0 (#1487, proposed): what later shifts received from her of what she still had to hand over here (`CashMovement.from_shift_id` naming this shift, its corrections applied), at most that; already out of `pending`. In the later drawer's `expected_cash`, never in this one's. */
  received_after_close?: Centavos;
  /** Since v0.99.0 (#1522, proposed): what other open shifts' drawers received of her cash in this shift (`CashMovement.from_shift_id` with `covers_payment_ids`, their corrections applied; never one the server flagged as not a cashier's or a correction flagged as not a manager's), never below 0. In those drawers' `expected_cash`, never in this one's; already out of `pending`. */
  received_elsewhere?: Centavos;
  /** Since #1824 (proposed, recommended default "revertido-no-se-entrega"): what this shift's receipts received from her of her cash at the table that was reversed since (each payment worth its `amount`), her cash of another open shift its receipts received (`CashMovement.from_shift_id`, naming her) included. A receipt counts only for a reversed payment it names and made before that reversal (`created_at` before the reversal's `at`); never more than what those receipts took in (their corrections applied) after the live payments they name, so a receipt never gives back cash it took in for a live payment. That cash is in this drawer, so the drawer gives it back: it is out of `expected_cash` and in no `pending`. The rest of such a payment, and a reversed payment no receipt covers, went back to the guest from her hand: in no `pending` and out of no `expected_cash`, whoever reversed it on whatever device. A closed shift's close keeps what it counted: a reversal after it (by its `at`, or stored by the server after the close) gives nothing back. */
  reverted?: Centavos;
  staff_id: string;
  /** Centavos, >= 0. */
  tips: Centavos;
  /** Since v0.96.0 (#1502, proposed): what a manager wrote off of what she still had to hand over here (`CashMovementKind.write_off` naming this shift), at most what `received_after_close` left of it; already out of `pending`. In no drawer. */
  written_off?: Centavos;
}

/**
 * The answer of the one operation that needs no token: the server is there.
 */
export interface Health {
  api_version: string;
  min_app_version: string;
  server_time: string;
  status?: 'ok';
}

/**
 * What holds a `held` order: the first of its flags, in this order, or the merge.
 */
export type HoldCause =
  | 'permission_missing'
  | 'sync_conflict'
  | 'identity_unverified'
  | 'price_changed'
  | 'merged_into'
  | 'totals_mismatch';
/**
 * A row of "Insumos", as it was read or as the person corrected it: text, not yet valid.
 */
export interface IngredientImportRow {
  /**
   * Pesos per `unit`, without IVA.
   * @maxLength 200
   */
  cost?: string;
  /**
   * In `unit`. Empty = no minimum.
   * @maxLength 200
   */
  min_qty?: string;
  /** @maxLength 200 */
  name?: string;
  /**
   * Its row in the spreadsheet.
   * @minimum 1
   */
  row: number;
  /**
   * kg, l or pza (also g or ml).
   * @maxLength 200
   */
  unit?: string;
  /** For an ingredient you already have: take this row's cost. */
  use_file_cost?: boolean;
  /**
   * Above 1, to 100. Empty = 100.
   * @maxLength 200
   */
  yield_pct?: string;
}

/**
 * A row of "Recetas": one ingredient of one dish.
 */
export interface RecipeImportRow {
  /**
   * As the menu names it.
   * @maxLength 200
   */
  dish?: string;
  /** @maxLength 200 */
  ingredient?: string;
  /**
   * For one portion.
   * @maxLength 200
   */
  qty?: string;
  /**
   * Its row in the spreadsheet.
   * @minimum 1
   */
  row: number;
  /** @maxLength 200 */
  unit?: string;
}

/**
 * What would be saved. A row that is left out is not imported.
 */
export interface ImportDraft {
  /** @maxItems 1000 */
  ingredients?: IngredientImportRow[];
  /** @maxItems 5000 */
  recipes?: RecipeImportRow[];
}

/**
 * An ingredient you already have. Its cost stays unless the row says `use_file_cost`.
 */
export interface ImportExisting {
  base_unit: BaseUnit;
  /** Per base unit. */
  current_cost?: DecimalString | null;
  /** Per base unit. */
  file_cost?: DecimalString | null;
  ingredient_id: string;
  name: string;
  row: number;
}

export type ImportProblemCode =
  | 'missing'
  | 'unknown_unit'
  | 'other_unit'
  | 'not_a_number'
  | 'out_of_range'
  | 'repeated'
  | 'unknown_dish'
  | 'unknown_ingredient'
  | 'not_allowed';
export type ImportSheet = 'ingredients' | 'recipes';
export interface ImportProblem {
  code: ImportProblemCode;
  /** The field of the row to correct, e.g. `unit`. */
  field: string;
  message_es: string;
  row: number;
  sheet: ImportSheet;
  /** What was written. */
  value?: string;
}

/**
 * The draft with what is wrong in it. Nothing is saved while `problems` is not empty.
 */
export interface ImportCheck {
  changed_ingredients: number;
  draft: ImportDraft;
  /** Only those whose cost differs. */
  existing: ImportExisting[];
  new_ingredients: number;
  problems: ImportProblem[];
  /** Dishes that get a recipe or a new version of it. */
  recipes: number;
  /** Dishes that already have another recipe: this one replaces it. */
  replaced_recipes?: string[];
}

export interface ImportCreate {
  draft: ImportDraft;
  /** The minimums are for this location. */
  location_id: string;
}

export interface ImportResult {
  changed_ingredients: number;
  /** To undo it. */
  id: string;
  new_ingredients: number;
  recipes: number;
}

export interface StatementLines {
  /** Centavos, >= 0. */
  card_fees: Centavos;
  /** card_fees by card terminal, the parts add up to it exactly. Empty with no card payments. */
  card_fees_by_terminal: CardTerminalFee[];
  /** Centavos, >= 0. */
  cost_of_goods: Centavos;
  /** Centavos, >= 0. */
  discounts: Centavos;
  /** Centavos, >= 0. */
  expenses: Centavos;
  expenses_by_category: CategoryAmount[];
  /** net_sales - cost_of_goods - waste_value - inventory_shortage. Exactly. */
  gross_profit: Centavos;
  /** What the stock counts found missing, at cost; negative when they found more. A cost of sales on its own line: gross_profit subtracts it. Waste is not in it. */
  inventory_shortage: Centavos;
  net_margin_pct?: DecimalString | null;
  /** gross_profit - expenses - payroll - card_fees. Exactly. */
  net_profit: Centavos;
  /** Without IVA, after discounts. */
  net_sales: Centavos;
  /** Centavos, >= 0. */
  payroll: Centavos;
  /** Centavos, >= 0. */
  tips: Centavos;
  /** Food thrown away, a dish voided after it was cooked included. A cost of sales, its own line: it is not in cost_of_goods, and gross_profit subtracts both. */
  waste_value: Centavos;
}

export interface StatementPeriod {
  end: string;
  lines: StatementLines;
  quality: StatementQuality;
  start: string;
}

export interface IncomeStatement {
  /** Business day of the location's first sale (imported ones too), or of its first expense or payroll when it never sold; it may be before `start`. With several locations, of the last one to start by `end`: one that starts later is left out. None = none had started by `end`. */
  data_since?: string | null;
  end: string;
  granularity: Granularity;
  /** None = every location the user can see. */
  location_id?: string | null;
  periods: StatementPeriod[];
  start: string;
  total: StatementPeriod;
}

/**
 * Per location: where it is stored and when to reorder.
 */
export interface StockLevel {
  location_id: string;
  /** Order up to this. */
  max_qty?: DecimalString | null;
  /** Reorder when on hand drops below this. */
  min_qty?: DecimalString | null;
  storage_area_id?: string | null;
  /** None = the tenant's default. */
  tolerance_pct?: DecimalString | null;
}

/**
 * How the ingredient is bought: 'caja' = 12 pza, 'costal' = 25000 g.
 */
export interface PurchaseUnit {
  is_default?: boolean;
  /**
   * @minLength 1
   * @maxLength 120
   */
  name: string;
  /** How many base units one of these holds. Above 0. */
  qty_base: DecimalString;
}

export interface Ingredient {
  base_unit: BaseUnit;
  /** The last receipt's total included 16 % IVA: the form starts ticked. */
  buys_with_iva?: boolean;
  category?: string | null;
  /** Pesos per base unit today, without IVA. Null for a caller without `costing.read`. */
  current_cost?: DecimalString | null;
  default_supplier_id?: string | null;
  id: string;
  is_active?: boolean;
  /** True: made in-house by a sub-recipe. */
  is_prepared?: boolean;
  levels?: StockLevel[];
  /**
   * @minLength 1
   * @maxLength 120
   */
  name: string;
  purchase_units?: PurchaseUnit[];
  version: number;
  /** Usable share after cleaning and trimming. 100 = all. */
  yield_pct: DecimalString;
}

export interface IngredientCreate {
  base_unit: BaseUnit;
  category?: string | null;
  default_supplier_id?: string | null;
  levels?: StockLevel[];
  /**
   * @minLength 1
   * @maxLength 120
   */
  name: string;
  purchase_units?: PurchaseUnit[];
  /** Pesos per base unit, without IVA, above 0: becomes today's price. Null = leave the cost alone. Not for a prepared ingredient, whose cost is its recipe's. */
  unit_cost?: DecimalString | null;
  yield_pct?: DecimalString | null;
}

export type PriceSource = 'purchase' | 'cfdi' | 'photo' | 'manual' | 'import';
export interface IngredientPricePoint {
  /** Against the point before it. */
  change_pct?: DecimalString | null;
  effective_from: string;
  purchase_id?: string | null;
  source: PriceSource;
  supplier_id?: string | null;
  supplier_name?: string | null;
  /** Pesos per base unit, without IVA. */
  unit_price: DecimalString;
}

export interface IngredientUpdate {
  category?: string | null;
  default_supplier_id?: string | null;
  is_active?: boolean | null;
  levels?: StockLevel[] | null;
  name?: string | null;
  purchase_units?: PurchaseUnit[] | null;
  /** Pesos per base unit, without IVA, above 0: becomes today's price. Null = leave the cost alone. Not for a prepared ingredient, whose cost is its recipe's. */
  unit_cost?: DecimalString | null;
  version?: number | null;
  yield_pct?: DecimalString | null;
}

/**
 * What the server holds for the dish at the location after the request, which may not be
 * what the request asked for: a later change already stood.
 */
export interface ItemAvailability {
  /** True: this request is the change that stands. False: a change with a later `changed_at` stands and this one was kept out; the tablet shows `is_available`. */
  applied: boolean;
  /** The clock of the change that stands; null when the back office set it before the server kept one (v0.58). */
  changed_at: string | null;
  is_available: boolean;
  menu_item_id: string;
  /** Since v0.178.0 (#1728, proposed): the mark that keeps the dish sold out (who, since when, when it ends by itself), as the menu document carries it; null when `is_available`. `is_available` is as of the server's clock: a mark "Por hoy" of an earlier business day that arrives late reads true. */
  sold_out?: SoldOut | null;
}

/**
 * #1728 (proposed, v0.178.0, recommended default "agotado-por-hoy"): how long a mark
 * "agotado" lasts.
 */
export type SoldOutUntil = 'day_end' | 'removed';
/**
 * A mark of one dish at the device's location, said by one of two ways, never both:
 *
 * - a manager's PIN typed on the tablet that asks: `authorization_proof` signs
 *   `authorization_message(authorized_by, device, proof_subject(is_available), menu_item_id,
 *   changed_at)`. The person needs `pos.sold_out` (since v0.145.0; `pos.void` before, and every
 *   role that holds `pos.void` holds it);
 * - since v0.145.0 (#1664, proposed): `pin_session`, the PIN session of the person at the
 *   screen, who holds `pos.sold_out` (a cook on Cocina). Its proof must check with this
 *   device's keys, it must name this device, `changed_at` must be at or after its `started_at`
 *   and within the PIN session's 12 hours, and the server's clock as it arrives must still be
 *   within them (plus the clock skew tolerance). Else `403`.
 */
export interface ItemAvailabilityRequest {
  authorization_proof?: string | null;
  /** The manager who typed their PIN; with `authorization_proof`. */
  authorized_by?: string | null;
  /** When the PIN was typed, by the device's clock: the fact's own clock. The change with the latest one wins. At an equal clock, sold out wins. An instant ahead of the server's clock by more than the clock skew tolerance is refused (422), never moved, so a wrong tablet clock cannot pin a dish for good. */
  changed_at: string;
  /** False: sold out ('agotado'). True: back ('hay'). */
  is_available: boolean;
  /** Since v0.145.0 (#1664, proposed): the PIN session of the person who marks, in place of a manager's `authorized_by` and proof. Its `flags` are ignored. */
  pin_session?: PinSession | null;
  /** Since v0.178.0 (#1728, proposed): how long a sold-out mark lasts. `day_end` ("Por hoy", the default and what an older app's mark means): until the start of the location's next business day, by the server. `removed` ("Hasta que lo quite"): until someone puts it back; a manager's proof signs `item_sold_out_kept`. Ignored when `is_available` is true. */
  until?: SoldOutUntil;
}

/**
 * Since v0.109.0 (#1547, proposed): the guest who eats this dish has an allergy, marked with
 * the note sheet's "Alergia" chips. Part of what the line is: set once with the line and fixed
 * like its note (a dish nobody sent yet is changed by a line that replaces it; a sent one is
 * voided and ordered again). The kitchen ticket and the Cocina screen show it apart from the
 * note. Neither field set reads as `other`: an allergy, which one in the note.
 */
export interface LineAllergy {
  /**
   * The allergens of the fixed list it is about (the dish's own, picked by the waiter), once each, in `Allergen` order.
   * @maxItems 12
   */
  allergens?: Allergen[];
  /** "Otra": an allergy the list does not have; the line's `note` says which. Since v0.222.0 (#1775, proposed): the kitchen bar names it with the note ("ALERGIA: FRESA"), and the note is not repeated under it. */
  other?: boolean;
}

export interface LineAmounts {
  /** Line discount + its share of the order's. */
  discount: Centavos;
  /** qty x (unit price + modifiers), with IVA. */
  gross: Centavos;
  /** gross - discount, with IVA. 0 when voided. */
  net: Centavos;
  /** The IVA inside `net`. */
  tax: Centavos;
}

/**
 * The clocks of a line: when each fact that can change was last changed, by the clock of
 * the device that changed it. Empty means "as created". The later change wins, fact by fact.
 */
export interface LineChangedAt {
  /** Clock of `check_id`. */
  check?: string | null;
  /** Clock of `discount`. Set it too when removing the discount. */
  discount?: string | null;
  /** Since v0.166.0 (#1714): clock of `held`. Set it too when releasing the hold. */
  hold?: string | null;
}

export type LineMatch = 'matched' | 'suggested' | 'unmatched';
/**
 * A chosen option, copied onto the line so the sale survives later menu edits.
 */
export interface LineModifier {
  group_id: string;
  /**
   * Not empty and not only spaces.
   * @pattern \S
   */
  name: string;
  option_id: string;
  /** Integer centavos (MXN). */
  price_delta?: Centavos;
  /**
   * How many times the option was taken.
   * @minimum 1
   * @maximum 9999
   */
  qty?: number;
  /** Since v0.171.0 (#1725, proposed, recommended default "combo-por-estacion"): the station this part of the dish goes to, copied from `ModifierOption.station_id` when the line was sold, only when it is another than the station the line goes to on that device (its own when the device knows it, else the first kitchen station). Null: the part goes with the line, as before. Each station a line's options name gets its own `sent` event naming the line, and its ticket shows the line's name with only those options (the line's own station shows the rest). A `kitchen_ready` or `line_remade` whose `data.station_id` is one of these stations is about that part only; one with any other station is about the line's own part. The line is ready once every part is (`tamal_pos_core.kitchen_ready_lines`). Part of what the line is: fixed. The price, IVA and money of the line do not change. */
  station_id?: string | null;
}

/**
 * Since v0.38.0 (#750, proposed): a manager allowed this line's open price under the dish's
 * floor (`MenuItem.min_price`, or the 1 peso floor). The manager typed their PIN on the device
 * for this one line and price (`tamal_contracts.pin.price_authorization_message`, message
 * version v2 since v0.39.0, #791, proposed: the line's id, `at` and the line's `price`); the
 * server checks the proof like a void's. Set once with the line
 * and fixed like its price. `by` is the line's `created_by`.
 *
 * Since #1930 (proposed): also a manager's allowance of a dish not on the menu
 * (`MenuItem.off_menu`) above `Location.off_menu_pin_above` a unit, with the same message.
 */
export interface LinePriceApproval {
  at: string;
  /**
   * HMAC-SHA-256 in base64: proof that a PIN was typed.
   * @minLength 44
   * @maxLength 44
   * @pattern ^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$
   */
  authorization_proof: string;
  authorized_by: string;
  /** Since v0.42.0 (#796, proposed): the server checked this approval's proof (and that its person may discount) when it first received the line. The server's, like `flags`: a device never sets it, and what a push brings is ignored. Set once with the line; it lets another device's later push check the line again without checking a proof made with the first device's key. */
  server_verified?: boolean;
}

export interface LineVoid {
  at: string;
  authorization_proof?: string | null;
  authorized_by?: string | null;
  by: string;
  note?: string | null;
  /** Since TM-2049 (#2049, proposed, recommended default "anulacion-rapida"): the waiter who sent the dish took it back seconds after Enviar, before the kitchen or bar started it, with no manager's PIN and no "¿Ya se preparó?" (`was_prepared` false, `authorized_by` null). The device's word: the server exempts it from `pos.void` only when its own rule holds (section 5.1 rule 2h, `tamal_pos_core.quick_void`); otherwise it is stored and flagged `permission_missing`, never refused. Part of the void: set once with it. False (or absent, an older device): an ordinary void. */
  quick?: boolean;
  /**
   * @minLength 1
   * @maxLength 60
   * @pattern ^[a-z0-9_]+$
   */
  reason_code: string;
  /** True: the kitchen already made it, so inventory counts it as waste. Since v0.28.3 (#612): always false for a void a table merge makes (dated exactly at the order's `merged_out` event); the server stores it so whatever was sent. */
  was_prepared: boolean;
}

/**
 * What is printed at the top and bottom of a receipt.
 */
export interface ReceiptHeader {
  address?: string | null;
  footer?: string | null;
  legal_name?: string | null;
  phone?: string | null;
  /** The postal code the sale is issued from ('lugar de expedición'), as an invoice needs it. */
  place_of_issue?: string | null;
  rfc?: string | null;
  /** The tax regime: its code in the SAT's catalog (c_RegimenFiscal), the same one an invoice carries. */
  tax_regime?: string | null;
  /** The name people know the place by ('nombre comercial'): the first line of a receipt. None: the location's name is printed. */
  trade_name?: string | null;
}

export interface Location {
  address?: string | null;
  /** Sales before this local time belong to the previous business date. */
  business_day_cutoff: string;
  /**
   * @items.minimum 1
   * @items.maximum 7
   */
  closed_weekdays?: number[];
  id: string;
  /**
   * @minLength 1
   * @maxLength 120
   */
  name: string;
  /** Since #1930 (proposed, recommended default "platillo-libre"): the most a dish not on the menu (`MenuItem.off_menu`) may cost a unit, with IVA, without a manager's PIN. Up to it any waiter rings it; above it the tablet asks a manager's PIN (`OrderLine.price_approval`), and a line pushed above it without a proven one is stored and raises `price_changed`. The same value everywhere until it is stored per location: 30000 ($300.00). */
  off_menu_pin_above?: Centavos;
  /** The one-tap notes of the POS note sheet ('Sin cebolla'), in order. Up to 12, 1 to 40 characters, no comma. Empty: the app offers its starter list. */
  quick_notes?: string[];
  receipt?: ReceiptHeader;
  /** The POS order shows the seat strip (1, 2, 3...) and the split by seat. */
  seats_enabled?: boolean;
  timezone: string;
  version: number;
  /** Since v0.79.0 (#1250, proposed): waiters of this location may take payments at the table ('Los meseros pueden cobrar'). Off: a waiter holds no `pos.pay`. On: the app and the push check treat a waiter as holding `pos.pay`, and only that. Her cash counts in the cashier tablet's open shift (`ShiftReport.hand_ins`). */
  waiters_collect?: boolean;
}

export interface LocationCreate {
  address?: string | null;
  business_day_cutoff?: string;
  /**
   * @items.minimum 1
   * @items.maximum 7
   */
  closed_weekdays?: number[];
  /**
   * @minLength 1
   * @maxLength 120
   */
  name: string;
  quick_notes?: string[];
  receipt?: ReceiptHeader;
  seats_enabled?: boolean;
  timezone: string;
  waiters_collect?: boolean;
}

/**
 * A location's Tamal start date (`GET /v1/sales/cutovers`): before it the location's
 * Soft Restaurant data counts; from it on, its Tamal sales do.
 */
export interface LocationCutover {
  /** Whether the caller may set, move or remove it: an owner or admin only (ERMO's decision of 2026-12-08, docs/decisions/pos-sync.md); the server answers it. */
  can_set: boolean;
  /** Why not, in plain Spanish. Set exactly when `can_set` is false. */
  cannot_set_es?: string | null;
  /** The date a person set. Null: none set (`status` says what counts). */
  cutover_date: string | null;
  /** The business date its first tablet was paired. Null: none yet. */
  first_paired_on: string | null;
  location_id: string;
  /** The first business date whose POS sales count in reports. Null: none count. Equals `cutover_date` when one is set. */
  pos_counts_from: string | null;
  /** Since v0.11: what the app shows while the re-count runs, in plain Spanish (`recounting_es()`). Set exactly when `recounting_from` is. */
  recounting_es?: string | null;
  /** Since v0.11: the first day still being re-counted after a move of the date, as the server finds it when it answers; since v0.13.1 only days that have POS orders count, so days before the tablets sold are not named. Sales totals leave the pending days out and detail that includes them may still change until it is done (usually seconds; a re-count cut short is finished by the hourly job). Null: nothing left to re-count up to the location's business today. */
  recounting_from?: string | null;
  /** Since v0.11: the last day still being re-counted, never after the location's business today (later days have no sales yet). Set exactly when `recounting_from` is, and not before it. */
  recounting_to?: string | null;
  /** The last business date with Soft Restaurant sales loaded. A new date must be after it (`409 sr_sales_on_or_after` otherwise). Null: none loaded. */
  sr_sales_until: string | null;
  status: CutoverStatus;
  /** What the app shows while it matters, in plain Spanish: set when no POS sale counts (`not_set`), or when they count from a date nobody chose. */
  warning_es?: string | null;
}

export interface LocationRef {
  id: string;
  /**
   * @minLength 1
   * @maxLength 120
   */
  name: string;
}

export interface LocationUpdate {
  address?: string | null;
  business_day_cutoff?: string | null;
  closed_weekdays?: number[] | null;
  name?: string | null;
  /** Send `[]` to go back to the app's starter list. */
  quick_notes?: string[] | null;
  receipt?: ReceiptHeader | null;
  seats_enabled?: boolean | null;
  timezone?: string | null;
  /** Send it to get a 409 instead of overwriting. */
  version?: number | null;
  waiters_collect?: boolean | null;
}

/**
 * An ingredient, its branches added together.
 */
export interface LossLine {
  base_unit: BaseUnit;
  ingredient_id: string;
  /**
   * @minLength 1
   * @maxLength 120
   */
  name: string;
  /** In the base unit: missing (what was found again off) or wasted. */
  qty: DecimalString;
  /** In how many counts, or in how many waste entries. */
  times: number;
  /** Centavos, >= 0. */
  value: Centavos;
}

export interface LossPart {
  lines: LossLine[];
  /** The sum of its lines. */
  value: Centavos;
}

/**
 * A purchase that raised an ingredient's cost 20 % or more.
 */
export interface PriceRiseLine {
  base_unit: BaseUnit;
  /** Of `qty`, what was missing in a count or wasted since: in the other parts already, so not in `value`. */
  counted_elsewhere_qty: DecimalString;
  document_date: string;
  ingredient_id: string;
  /**
   * @minLength 1
   * @maxLength 120
   */
  name: string;
  /** Pesos per unit as a decimal string (not centavos), net of IVA. */
  new_unit_cost: DecimalString;
  /** The ingredient's cost just before it. */
  old_unit_cost: DecimalString;
  purchase_id: string;
  /** Bought and paid, in the base unit. */
  qty: DecimalString;
  /** What was paid over the old cost for `qty` - `counted_elsewhere_qty`. */
  value: Centavos;
}

export interface PriceRisePart {
  lines: PriceRiseLine[];
  /** The sum of its lines. */
  value: Centavos;
}

/**
 * Money lost between two days, each peso once (contract section 4). Most money first.
 */
export interface LossReport {
  /** Closed a count in these days. */
  counted_location_ids: string[];
  end: string;
  location_id: string | null;
  price_rises: PriceRisePart;
  /** Null while no location has a count. */
  shortage: LossPart | null;
  start: string;
  /** The sum of the three parts; null while no location has a count. */
  total: Centavos | null;
  /** Did not: what is missing there is not known, so the total is not complete. */
  uncounted_location_ids: string[];
  /** The income statement's `waste_value` of the same days. */
  waste: LossPart;
}

export type SessionKind = 'account' | 'pin';
export interface TenantRef {
  id: string;
  /**
   * @minLength 1
   * @maxLength 120
   */
  name: string;
}

export interface UserRef {
  email?: string | null;
  id: string;
  /**
   * @minLength 1
   * @maxLength 120
   */
  name: string;
}

/**
 * The answer to 'who am I and what may I see'. The app builds its navigation from this.
 */
export interface Me {
  all_locations: boolean;
  /** For a PIN session: the device it was opened on. */
  device_id?: string | null;
  locations: LocationRef[];
  /** What this session may call. A PIN session has its role's permissions less the ones that need an account (`PIN_SESSION_EXCLUDED_PERMISSIONS`; since v0.30 `costing.read` too, so no dish cost or margin) and, since v0.29, less the back-office writes it does not make (`PIN_SESSION_HELD_WRITES`): it reads. */
  permissions: Permission[];
  role: Role;
  session?: SessionKind;
  /** Set when this login is also a POS person. */
  staff_id?: string | null;
  tenant: TenantRef;
  /** For a PIN session: the staff member (their staff id and first name). */
  user: UserRef;
}

export interface MenuCategoryCreate {
  /**
   * @minLength 1
   * @maxLength 120
   */
  name: string;
  parent_id?: string | null;
  sort_order?: number;
}

export interface MenuCategoryUpdate {
  is_active?: boolean | null;
  name?: string | null;
  parent_id?: string | null;
  sort_order?: number | null;
  /** Since v0.83.0 (#1236): the food-cost target of the dishes of the category, in percent points ('30' is 30 %), 0 to 100. The effective target of a dish is its own, else its category's, else the restaurant's (`TenantSettings.target_food_cost_pct`); `DishCost.target_source` says which. Null: none set here, the next level applies. On a PATCH, null clears it and leaving it out changes nothing. Set by who may change the menu (`catalog.write`). Read on the back-office routes only: a POS device is sent null. */
  target_food_cost_pct?: DecimalString | null;
  version?: number | null;
}

export interface MenuItemCreate {
  /**
   * Since v0.104.0 (#1544, proposed): the allergens the restaurant says the dish contains, once each, in `Allergen` order. Empty: the restaurant has not said; a screen then says it has no allergen information, never that the dish is free of them.
   * @maxItems 12
   */
  allergens?: Allergen[];
  category_id: string;
  /** Since v0.104.0 (#1544, proposed): what the dish has, as the restaurant writes it for the staff ('Tortilla de maíz, cerdo al pastor, piña, cebolla y cilantro'). Trimmed; null: none. */
  description?: string | null;
  kind?: MenuItemKind;
  /** None = the same price everywhere. */
  location_id?: string | null;
  /** Since v0.37.0 (#750, proposed): the dish's own price floor, in centavos (per kilo when sold by weight), for an `open_price` item: the tablet refuses a lower typed price, and a POS line whose `price`, or whose price after its money-off options, is under it, or a part of a plate of an item not sold by weight, raises `price_changed` and holds the sale for review (the sale is stored either way). It adds to the 1 peso floor, never lowers it. Null: none set. It counts only while `open_price` is true. Set by who may change the menu (`catalog.write`). */
  min_price?: Centavos | null;
  /** Since v0.24.0 (#477, proposed): the least, in kilos, a POS line of an item sold by weight may weigh, 0.1 for 'Arrachera por kilo'. A new line under it raises `price_changed` and holds the sale for review. From 0.001 (1 g) to 1000. Null: none set, and the 1 g floor stays. It counts only while `sold_by_weight` is true. Set by who may change the menu (`catalog.write`). */
  min_weight_kg?: DecimalString | null;
  modifier_group_ids?: string[];
  /**
   * @minLength 1
   * @maxLength 120
   */
  name: string;
  /** Since v0.16 (#310): 'precio abierto', priced when it is sold (market fish, the daily special). Its price and quantity are not compared with the menu's (since #746, proposed), but a POS line of it under 1 peso (per kilo when sold by weight) or under its own floor `min_price` (since v0.37.0, #750), or charging less than 1 peso in all, or with another tax rate or option than the catalog's, raises `price_changed` and holds the sale for review; so does a line of any other item at another price than the menu's that day. Set by who may change the menu (`catalog.write`), on the real API too since v0.18 (#462). */
  open_price?: boolean;
  /** Centavos, >= 0. */
  price: Centavos;
  short_name?: string | null;
  sku?: string | null;
  /** Since v0.18 (#462): 'se vende por peso'. `price` is per kilo, and a POS line of it has its quantity in kilos: 0.35 of 'Arrachera por kilo' at 48000 is 16800. Any quantity from 1 g (0.001) that charges something is fine; the line's `price` is still checked against the menu's (another one, a weight under 0.001 since v0.21, or a weight that charges 0 centavos, raises `price_changed`). A fraction of an item without the mark (or open price) raises it. Set by who may change the menu (`catalog.write`). */
  sold_by_weight?: boolean;
  sort_order?: number;
  station_id?: string | null;
  /** None = the tenant's default. */
  tax_rate?: DecimalString | null;
}

export interface MenuItemUpdate {
  /** Since v0.104.0 (#1544, proposed): the allergens the restaurant says the dish contains, once each, in `Allergen` order. Empty: the restaurant has not said; a screen then says it has no allergen information, never that the dish is free of them. The whole list: `[]` clears it; never null. */
  allergens?: Allergen[] | null;
  category_id?: string | null;
  /** Since v0.104.0 (#1544, proposed): what the dish has, as the restaurant writes it for the staff ('Tortilla de maíz, cerdo al pastor, piña, cebolla y cilantro'). Trimmed; null: none. A null clears it. */
  description?: string | null;
  is_active?: boolean | null;
  is_available?: boolean | null;
  kind?: MenuItemKind | null;
  /** Which location the new price, tax rate, station and is_available are for. None: the item's own location, or every location for an item every location sells. */
  location_id?: string | null;
  /** Since v0.37.0 (#750, proposed): the dish's own price floor, in centavos (per kilo when sold by weight), for an `open_price` item: the tablet refuses a lower typed price, and a POS line whose `price`, or whose price after its money-off options, is under it, or a part of a plate of an item not sold by weight, raises `price_changed` and holds the sale for review (the sale is stored either way). It adds to the 1 peso floor, never lowers it. Null: none set. It counts only while `open_price` is true. Set by who may change the menu (`catalog.write`). */
  min_price?: Centavos | null;
  /** Since v0.24.0 (#477, proposed): the least, in kilos, a POS line of an item sold by weight may weigh, 0.1 for 'Arrachera por kilo'. A new line under it raises `price_changed` and holds the sale for review. From 0.001 (1 g) to 1000. Null: none set, and the 1 g floor stays. It counts only while `sold_by_weight` is true. Set by who may change the menu (`catalog.write`). */
  min_weight_kg?: DecimalString | null;
  modifier_group_ids?: string[] | null;
  name?: string | null;
  /** Since v0.16 (#310): 'precio abierto', priced when it is sold (market fish, the daily special). Its price and quantity are not compared with the menu's (since #746, proposed), but a POS line of it under 1 peso (per kilo when sold by weight) or under its own floor `min_price` (since v0.37.0, #750), or charging less than 1 peso in all, or with another tax rate or option than the catalog's, raises `price_changed` and holds the sale for review; so does a line of any other item at another price than the menu's that day. Set by who may change the menu (`catalog.write`), on the real API too since v0.18 (#462). */
  open_price?: boolean | null;
  price?: Centavos | null;
  short_name?: string | null;
  sku?: string | null;
  /** Since v0.18 (#462): 'se vende por peso'. `price` is per kilo, and a POS line of it has its quantity in kilos: 0.35 of 'Arrachera por kilo' at 48000 is 16800. Any quantity from 1 g (0.001) that charges something is fine; the line's `price` is still checked against the menu's (another one, a weight under 0.001 since v0.21, or a weight that charges 0 centavos, raises `price_changed`). A fraction of an item without the mark (or open price) raises it. Set by who may change the menu (`catalog.write`). */
  sold_by_weight?: boolean | null;
  sort_order?: number | null;
  station_id?: string | null;
  /** Since v0.83.0 (#1236): the food-cost target of the dish, in percent points ('30' is 30 %), 0 to 100. The effective target of a dish is its own, else its category's, else the restaurant's (`TenantSettings.target_food_cost_pct`); `DishCost.target_source` says which. Null: none set here, the next level applies. On a PATCH, null clears it and leaving it out changes nothing. Set by who may change the menu (`catalog.write`). Read on the back-office routes only: a POS device is sent null. */
  target_food_cost_pct?: DecimalString | null;
  tax_rate?: DecimalString | null;
  version?: number | null;
}

export interface MethodTotal {
  /** Centavos, >= 0. */
  amount: Centavos;
  count: number;
  method: PaymentMethod;
  /** Centavos, >= 0. */
  tips: Centavos;
}

export interface ModifierOptionInput {
  /** Omit to create a new option. */
  id?: string | null;
  ingredient_effects?: IngredientEffect[];
  is_active?: boolean;
  /**
   * @minLength 1
   * @maxLength 120
   */
  name: string;
  /** Integer centavos (MXN). */
  price_delta?: Centavos;
  sort_order?: number;
  /** Since v0.171.0 (#1725, proposed, recommended default "combo-por-estacion"): where this option's part of the dish is made ('Sale por: Barra'), so each part of a combo goes to its own station: the drink of a kids' combo to Barra, its dish to Cocina. Null: the item's own station, as before. A station belongs to one location: the POS snapshot sends it only to the devices of that location (null to the others, so the option goes with the item there). The price is the item's and the option's as before: a part has no price of its own. One of the tenant's stations, else `422 options`; null or left out: the item's station. */
  station_id?: string | null;
}

export interface ModifierGroupCreate {
  /** @minimum 1 */
  max_select?: number;
  /** @minimum 0 */
  min_select?: number;
  /**
   * @minLength 1
   * @maxLength 120
   */
  name: string;
  /** @minItems 1 */
  options: ModifierOptionInput[];
}

export interface ModifierGroupUpdate {
  is_active?: boolean | null;
  max_select?: number | null;
  min_select?: number | null;
  name?: string | null;
  /** The full list. An existing option left out is deactivated. */
  options?: ModifierOptionInput[] | null;
  version?: number | null;
}

/**
 * A sale that changed shift after a shift's count (since v0.17, #383): something the server
 * received after it stored the shift's close (a payment from a tablet that was offline, a shift
 * it did not have yet, or an end from a tablet whose clock is behind) moved it, by the rules of
 * contract 03 section 5.5. A sale counts in one shift only; this row says where it went, or
 * where it came from. No money moves: its payments stay in the drawers that took them.
 */
export interface MovedSale {
  /** The sale: the order's `totals.total` when it is closed, else 0 (cancelled or reopened). */
  amount: Centavos;
  folio: string;
  /** The shift the sale counted in when the server stored this shift's close: this shift, for a sale that left it. Null: it was in no shift's sale then (it ended where no shift was open and a payment into this shift came later, or the server had no end of it yet: an offline tablet's sale, ended by the close, pushed after it). */
  from_shift_id: string | null;
  order_id: string;
  /** Who opened the other shift (`to_shift_id` for a sale that left, `from_shift_id` for one that came in); `staff_names` has the name when the server knows the person. Null: there is no other shift. */
  other_cashier_id?: string | null;
  /** The shift it counts in now: this shift, for a sale that came in. Null: in no shift's sale now. */
  to_shift_id: string | null;
}

/**
 * Since #1930 (proposed, recommended default "platillo-libre"): a dish not on the
 * menu the corte's sales sold (lines of the `MenuItem.off_menu` item that count: not voided,
 * not superseded), one row per name and unit price, so the owner sees what guests asked for
 * and can add it to the menu.
 */
export interface OffMenuItem {
  /** What they charged (their net, with IVA). */
  amount: Centavos;
  /**
   * The name the waiter typed.
   * @pattern \S
   */
  name: string;
  /** The unit price typed, with IVA. */
  price: Centavos;
  /** The units sold at that name and price. */
  qty: DecimalString;
}

export type OrderChannel = 'dine_in' | 'takeout' | 'counter' | 'delivery';
/**
 * Since v0.205.0 (#1822, proposed, recommended default "mesas-abiertas"): one order of the
 * shift's location open at the corte's cut: the shift's close, or now while it is open. Open at
 * the cut: opened by then, not merged into another, and its latest `closed`, `cancelled` or
 * `reopened` event by then (by instant to the millisecond, then id) is a reopen, or it has none
 * and had not ended by then (`closed_at`, `cancelled_at`); while the shift is open, `status`
 * open. So a closed shift's list does not change when a later shift closes the table. Its sale
 * counts in no shift yet; the corte lists it so the cashier sees what is still owed. In no sum
 * of the money.
 */
export interface OpenOrder {
  channel: OrderChannel;
  /** `total` - `paid`, never below 0. */
  due: Centavos;
  folio: string;
  /** The order's, as it is now. */
  name?: string | null;
  opened_at: string;
  order_id: string;
  /** The `amount` of every payment of the order, in any shift, live at the cut: taken by then and not reversed by then. While the shift is open, every live payment. */
  paid: Centavos;
  /** The order's, as it is now. */
  table_label?: string | null;
  /** The order's `totals.total` now. */
  total: Centavos;
}

/**
 * The clocks of an order: when each fact that can change was last changed, by the clock
 * of the device that changed it. Empty means "as created". The later change wins, fact by
 * fact, so a device that never saw a change of table cannot undo it by changing the note.
 */
export interface OrderChangedAt {
  /** Clock of `assigned_to`. */
  assigned_to?: string | null;
  /** Clock of `channel`. */
  channel?: string | null;
  /** Clock of `discount`. Set it too when removing the discount. */
  discount?: string | null;
  /** Clock of `guests`. */
  guests?: string | null;
  /** Clock of `name`. Set it too when clearing the name. */
  name?: string | null;
  /** Clock of `note`. */
  note?: string | null;
  /** Since v0.160.0 (#1649): clock of `pickup_at`. Set it too when going back to "Ahora". */
  pickup?: string | null;
  /** Clock of the split: `split_mode`, which checks are `in_split` and their `seq`. */
  split?: string | null;
  /** Clock of `table_id` and `table_label`. */
  table?: string | null;
}

export type OrderEventKind =
  | 'opened'
  | 'sent'
  | 'table_changed'
  | 'waiter_changed'
  | 'split_changed'
  | 'merged_in'
  | 'merged_out'
  | 'precheck_printed'
  | 'closed'
  | 'receipt_printed'
  | 'print_failed'
  | 'print_rerouted'
  | 'reprinted'
  | 'reopened'
  | 'cancelled'
  | 'discount_removed'
  | 'qr_checkout_started'
  | 'qr_checkout_ended'
  | 'kitchen_ready'
  | 'served'
  | 'allergy_checked'
  | 'event_vouched'
  | 'line_remade'
  | 'kitchen_recalled'
  | 'dish_refunded'
  | 'kitchen_fired'
  | 'change_corrected'
  | 'table_allergy'
  | 'picked_up'
  | 'kitchen_moved'
  | 'walked_out';
export type OrderEventData = { [key: string]: JsonValue };

/**
 * The trail of an order. Append-only.
 */
export interface OrderEvent {
  at: string;
  authorization_proof?: string | null;
  authorized_by?: string | null;
  by: string;
  data?: OrderEventData;
  device_id: string;
  id: string;
  kind: OrderEventKind;
  note?: string | null;
  reason_code?: string | null;
  /** Since v0.117.0 (#1575, proposed): the server could not prove this event's person when it first received it: no PIN session of `by` on the device that pushed it (or no proof of its `authorized_by`; section 5.7). The server's, like `flags`: a device never sets it, and what a push brings is ignored. Set once with the event, never changed. A Cocina screen, the waiter's order and the floor's tile count no `kitchen_ready` or `allergy_checked` marked so: a modified tablet cannot pass a forged cook's id for the kitchen's. False on an event the device made and the server has not answered yet. Since v0.121.0 (#1580, proposed): a `served` marked so does not count either; any of the three counts again once an `event_vouched` of the order that is not marked names it; and an `event_vouched` whose `authorized_by` is missing or lacked `pos.void` when it arrived is marked too. Since v0.127.0 (#1602, proposed): so is a `waiter_changed` whose `by` is neither its `data.from` nor its `data.to`, when neither `by` nor `authorized_by` held `pos.reopen` as it arrived, or whose `at` is later than the server's clock as it arrived, past the clock skew tolerance; a marked hand-over counts toward who held the order (whose card tips are whose) only once an `event_vouched` of the order that is not marked names it. Since v0.165.0 (#1689, proposed): so is a `dish_refunded` whose `authorized_by` is missing or lacked `pos.void` when it arrived; a marked refund still counts as given (the money went) and its corte row says `unverified`. */
  unproven?: boolean;
  /** Since v0.129.0 (#1597, proposed): on a `line_remade`, what the dish thrown away cost: the remade line's dish at its recipe cost per portion (per kilo when sold by weight) on the order's business date, times the line's quantity, rounded once. The server's, like `unproven`: set once when the server first stores the event, never changed, and what a push brings is ignored. Null: the dish has no recipe cost, the event is no remake, or the server has not answered yet. */
  waste_cost?: Centavos | null;
}

/**
 * One thing sold. What it is (item, quantity, price, modifiers, note, seat) never changes
 * after creation. To change a line nobody sent yet, add another that names it
 * (`replaces_line_id`); to change one a station received, void it and add another.
 */
export interface OrderLine {
  /** Since v0.109.0 (#1547, proposed): the dish is for a guest with an allergy. Set once with the line and fixed like the note. Absent or null: none marked (an older device cannot mark one; its note may still say it). */
  allergy?: LineAllergy | null;
  amounts: LineAmounts;
  changed_at?: LineChangedAt;
  check_id: string;
  created_at: string;
  created_by: string;
  device_id: string;
  discount?: Discount | null;
  /** Since v0.166.0 (#1714, proposed, recommended default "en-espera"): the waiter holds this dish back to send it later ("En espera": the main course after the starters). It can change: it has its own clock, `changed_at.hold`, the later change wins. It means something only while the line is unsent and counts (not voided, not superseded): once `sent_at` is set it holds nothing (`tamal_pos_core.line_hold`). The kitchen never sees a held dish until it is sent. A device's plain Enviar leaves it out; "Enviar en espera" sends it. False (or absent, from an older device): not held. */
  held?: boolean;
  id: string;
  /** Since TM-2277 ("descuento-grupo"): the item's kind when it was sold (`MenuItem.kind`), which puts the line in a group for a percent off the whole order (`Discount.scope`: `drink` is a drink, any other kind is food). Null (or left out, from an older device): in neither group. Set once; the server checks it against the menu when it first receives the line, like its price (`price_changed`). */
  kind?: MenuItemKind | null;
  menu_item_id: string;
  modifiers?: LineModifier[];
  /**
   * The item's name when it was sold.
   * @pattern \S
   */
  name: string;
  note?: string | null;
  /** With IVA, without modifiers. */
  price: Centavos;
  /** Since v0.38.0 (#750, proposed): the manager's approval of an open price under the dish's floor. Set once with the line. A line under the floor with a proven approval is stored without `price_changed`; without one (or with one the server cannot prove: `identity_unverified`) it is held as before. Never refuses the sale. */
  price_approval?: LinePriceApproval | null;
  /** Above 0. Decimal for items sold by weight. */
  qty: DecimalString;
  /** The line this one was made to replace (another quantity, other options): how a line that was not sent yet is changed. Part of what the line is: fixed. */
  replaces_line_id?: string | null;
  /** Since v0.64.0 (#1261, proposed): the round this line went out in. The device makes one id per "Enviar" and stamps it, with `sent_at`, on every line that tap sends (every station). Set once and travels with `sent_at`: the earliest `sent_at` stands, and its round id with it (the same instant: the smaller id). "Repetir" and the round headers group by it. Absent or null (a line from before, or sent by an older device): the app groups it by the time of `sent_at`, as before. */
  round_id?: string | null;
  seat?: number | null;
  /** When it was sent to its station. The earliest one stands. */
  sent_at?: string | null;
  /**
   * Since v0.131.0 (#1618, proposed): the checks that share this dish in equal parts (a botana two guests split), 2 to 20, `check_id` among them; each pays its part of the dish's total, IVA and discount, the checks taken by `seq` and the first taking the leftover centavos (money rule 9). Since v0.163.0 (#1695, proposed): the dishes that exactly the same checks share are one pool, divided once (seats grouped by 'Juntar cuentas' pay equal parts to the centavo). Empty: the dish is on `check_id` alone. Read in every split but an equal one (where every check shares everything). Part of the line's `check` fact: it changes with `check_id`, under the clock `changed_at.check`. Each id once; the server keeps them in id order.
   * @maxItems 20
   */
  share_check_ids?: string[];
  /** The item's short name when it was sold (`MenuItem.short_name`): what a kitchen ticket prints. None: the ticket prints `name`. */
  short_name?: string | null;
  /** Since v0.36.0 (#760, proposed): whether the item was sold by weight when the line was created (`MenuItem.sold_by_weight`): true, `qty` is kilos, also a whole number the server wrote back as '2'; false, a count. Set once on the device and fixed like the name and price. Absent or null (a line from before v0.36.0): unknown, read it as a weight when the menu says the item is sold by weight, else as a count. */
  sold_by_weight?: boolean | null;
  station_id?: string | null;
  /** Computed, like the amounts: the line that counts in this one's place, when lines replaced one another. A superseded line counts for nothing, like a voided one, and is not sent to a station. */
  superseded_by?: string | null;
  /** Fraction as a decimal string: '0.16' means 16 %. From 0 to 9.9999, up to 4 decimals. */
  tax_rate: DecimalString;
  /** The earliest one stands. */
  void?: LineVoid | null;
}

export interface PaymentReversal {
  at: string;
  authorization_proof?: string | null;
  authorized_by?: string | null;
  by: string;
  /** Since v0.93.0 (#1485, proposed): the device the reversal was made on. Set by the server: a reversal it does not hold yet gets the device whose push brought it, whatever was sent. Part of the reversal, so set once with it. Since #1824 (proposed) it no longer decides where a waiter's cash at the table (`Payment.at_table`) went back from: one no receipt covers went back from her hand, one received from the drawer that received it (section 5.5). Null: a reversal from before v0.93.0. Since v0.108.0 (#1560, proposed): once the server holds a reversal, its stamp (a null one too) stays even when a later push brings a different reversal of the payment with an earlier `at` that replaces it; such a reversal from another device than the stamped one (any, for a null stamp; since #1829, any, its own included, when either is a `change_method` reversal) flags the order `totals_mismatch`. */
  device_id?: string | null;
  note?: string | null;
  /**
   * @minLength 1
   * @maxLength 60
   * @pattern ^[a-z0-9_]+$
   */
  reason_code: string;
}

/**
 * Since v0.46.0 (#858, proposed): a manager allowed this payment's big tip (the live tips
 * of its check over `tamal_contracts.money.BIG_TIP_PCT` percent of the check's total). The
 * manager typed their PIN on the device for this payment and tip
 * (`tamal_contracts.pin.tip_authorization_message`, at the payment's `created_at`); the server
 * checks the proof like a void's, and the person needs `pos.discount`. Set once with the
 * payment. The server never refuses a payment for it: without a valid one it stores it and
 * flags `permission_missing` or `identity_unverified`.
 */
export interface TipApproval {
  /**
   * HMAC-SHA-256 in base64: proof that a PIN was typed.
   * @minLength 44
   * @maxLength 44
   * @pattern ^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$
   */
  authorization_proof: string;
  authorized_by: string;
}

/**
 * Money received for one check. Never edited: a mistake is fixed with a reversal.
 */
export interface Payment {
  /** Applied to the check. Does not include the tip. */
  amount: Centavos;
  /** Since v0.89.0 (#1449, proposed): a waiter took this cash at the table (`Location.waiters_collect`). It belongs to the shift's cashier only once the waiter hands it over: until a `cash_in` with `from_staff_id` receives it, it is in no `expected_cash` and no shortage (section 5.5). Set once, by the device; only for cash. The server keeps it only on a payment of a waiter of a location whose waiters collect, else stores the payment as plain drawer cash. */
  at_table?: boolean;
  change?: Centavos | null;
  check_id: string;
  created_at: string;
  created_by: string;
  device_id: string;
  id: string;
  method: PaymentMethod;
  /** Card last digits, transfer ref. */
  reference?: string | null;
  /** Since #1829 (proposed, recommended default "cambiar-forma-de-pago"): this payment replaces that one in a "Cambiar forma de pago" on a closed bill, which is never reopened. The tablet writes both facts: the replaced payment's `reversal` (`reason_code` `change_method`, a manager in `authorized_by` with the PIN proof; its `at` is when it changed) and this payment, of the same check, `amount`, `tip` and `shift_id`, another method, `created_at` the replaced payment's own (to the millisecond: the guest paid then) and `created_by` the reversal's `by`. Such a whole change is no payment reversed while the order stood closed (`sync_conflict`); anything short of it still is (section 5.19). Set once with the payment. Null: a payment that replaces none. */
  replaces_payment_id?: string | null;
  /** The earliest one stands. */
  reversal?: PaymentReversal | null;
  shift_id: string;
  /** Cash handed over (amount + tip + change). */
  tendered?: Centavos | null;
  /** Since v0.78.0 (#1399, proposed): the card terminal the cashier said was used (`PosSettings.card_terminals`). Only for a card payment, and only asked when the branch has two or more terminals in use that day. Never refuses a sale: an unknown or ended terminal is stored and the payment is counted as if it had none. */
  terminal_id?: string | null;
  /** Centavos, >= 0. */
  tip?: Centavos;
  /** Since v0.46.0 (#858): a manager's PIN for a big tip. */
  tip_approval?: TipApproval | null;
}

export type SplitMode = 'none' | 'by_item' | 'equal' | 'by_seat';
export type OrderStatus = 'open' | 'closed' | 'cancelled';
export interface Order {
  /** The waiter the order belongs to now. */
  assigned_to: string;
  business_date: string;
  /** Required when cancelled. */
  cancelled_at?: string | null;
  changed_at?: OrderChangedAt;
  channel: OrderChannel;
  /** @minItems 1 */
  checks: Check[];
  /** Required when closed. A reopened order may keep it. */
  closed_at?: string | null;
  /** The device that opened it. */
  device_id: string;
  discount?: Discount | null;
  events?: OrderEvent[];
  /** Set by the server; ignored on push. */
  flags?: SyncFlag[];
  /**
   * Human number, issued by the device: its prefix + a counter ('A-0042').
   * @minLength 1
   * @maxLength 20
   * @pattern \S
   */
  folio: string;
  guests?: number | null;
  id: string;
  lines?: OrderLine[];
  location_id: string;
  merged_into_order_id?: string | null;
  /** Since v0.60.0 (#1246): the optional name a waiter gives an order with no table (takeout, bar, 'Sin mesa'), up to 40 characters of free text typed by staff. Shown on the order's card, header, bill and kitchen ticket. It can change: it has its own clock, `changed_at.name`. */
  name?: string | null;
  note?: string | null;
  opened_at: string;
  opened_by: string;
  payments?: Payment[];
  /** Since v0.160.0 (#1649, proposed, recommended default "para-cuando"): when the guest comes for a take-out ('¿Para cuándo?'), by the clock of the device that set it. Null: now (the dishes go to the kitchen when sent, as before). It can change: it has its own clock, `changed_at.pickup`. While it is set on a take-out (only a take-out is ever held), the sent dishes are held from the kitchen until `pickup_due_at` less `KITCHEN_LEAD_MINUTES` on the server's clock, or a `kitchen_fired` event (`tamal_pos_core.pickup.held_from_kitchen`). */
  pickup_at?: string | null;
  /** Since v0.160.0 (#1649): the server's, ignored on push. `pickup_at` put on the server's clock: moved by how far the clock of the device whose push brought that `pickup_at` was from the server's at that push (`PushRequest.sent_at` against the receive time), worked out once when the server first holds that change and kept while it stands. Null: no `pickup_at`, or the server has not answered for it yet (a device that changes `pickup_at` writes null here): the dishes stay held until it has. */
  pickup_due_at?: string | null;
  /**
   * @minimum 0
   * @maximum 9999
   */
  reopen_count?: number;
  split_mode?: SplitMode;
  status: OrderStatus;
  table_id?: string | null;
  table_label?: string | null;
  totals: Totals;
  /** Device clock at the last local change of anything in the order. It decides nothing in a merge: the clocks in `changed_at` do. */
  updated_at: string;
}

/**
 * One row of the back-office order list.
 */
export interface OrderSummary {
  assigned_to: string;
  business_date: string;
  channel: OrderChannel;
  closed_at?: string | null;
  flags?: SyncFlag[];
  folio: string;
  has_discount: boolean;
  id: string;
  location_id: string;
  opened_at: string;
  reopen_count: number;
  status: OrderStatus;
  table_label?: string | null;
  /** Centavos, >= 0. */
  tip: Centavos;
  /** Centavos, >= 0. */
  total: Centavos;
  voided_lines: number;
}

/**
 * Since TM-2168 (proposed, recommended default; #1991): one closed bill of the shift's sales
 * that still owes: a dish another tablet rang after the bill was charged and closed (the server
 * keeps it and flags the order `sync_conflict`, 5.3), or a take-out handed out with "Entregar
 * sin cobrar". Its sale counts in `net_sales`; only what was paid is in the money. Read as the
 * order is now, so a bill charged later drops off a reprint.
 */
export interface OwingOrder {
  channel: OrderChannel;
  /** The order's `closed_at`. */
  closed_at?: string | null;
  /** The order's `totals.due` now, above 0. */
  due: Centavos;
  folio: string;
  /** A take-out with a `picked_up` event: it went to its guest unpaid. */
  handed_out?: boolean;
  /** The order's, as it is now. */
  name?: string | null;
  order_id: string;
  /** The order's `totals.paid` now. */
  paid: Centavos;
  /** The order's, as it is now. */
  table_label?: string | null;
  /** The order's `totals.total` now. */
  total: Centavos;
}

export interface PageAlert {
  items: Alert[];
  next_cursor?: string | null;
}

export type ReviewAction = 'clear' | 'acknowledge';
/**
 * Why an order is in the list. Only `held` and `merged_away` ask a person to act.
 */
export type ReviewReason =
  | 'held'
  | 'merged_away'
  | 'payments_differ'
  | 'unknown_item'
  | 'refused'
  | 'out_of_window'
  | 'out_of_bounds'
  | 'missing'
  | 'stale'
  | 'before_cutover';
/**
 * One POS order whose sales facts are held, not whole, or worth a look
 * (`GET /v1/sales/review`). Sorted by business date, then order id.
 */
export interface SalesReviewItem {
  /** What a person can do with this row: `clear` for `held`, `acknowledge` for `merged_away`, null for every other reason (no click changes it). */
  action: ReviewAction | null;
  business_date: string;
  /** Whether the caller may take `action` on this row, from their own account (never a PIN session). Who may (ERMO's decision of 2026-12-08, `ownerdate`, docs/decisions/pos-sync.md): an owner or admin; a manager acknowledges any `merged_away` row and clears a hold except one they took part in, one no proven PIN is behind, or any while no staff row at the location is linked to their account (`cannot_clear_own_hold`, contract 5.9); other roles never. The server answers it per row, so the app greys the button out instead of guessing. Always false when `action` is null. */
  can_act: boolean;
  /** Why the caller may not, in plain Spanish. Set exactly when `action` is set and `can_act` is false. */
  cannot_act_es?: string | null;
  /** The order's version as the list showed it. Send it back to clear or acknowledge: if the order changed since, the answer is `409 version_conflict` and nothing is approved unseen. */
  change_seq: Centavos;
  /** What the reports count for it today (its last clean version). Null: the reports do not have it at all. */
  counted_total: Centavos | null;
  folio: string;
  /** Set exactly when `reason` is `held`. */
  held_because?: HoldCause | null;
  /** Since v0.8 the list also has `shift` rows. */
  kind?: 'order';
  /** Since v0.20 (#457): for a closed order held `merged_into`, the order a clearance moves its lines into now: the end of its merge chain (A into B into C gives C), when that order's sale counts at the same location. Null: a clearance keeps the lines in this order (no such order), and always for any other row. Send it back in `SalesReviewDecision.lines_go_to_order_id`. */
  lines_go_to_order_id?: string | null;
  location_id: string;
  /** The order it went into: set for `held_because` `merged_into` and for `merged_away`, null otherwise. */
  merged_into_order_id?: string | null;
  order_id: string;
  /** Its live payments now, without tips. */
  paid: Centavos;
  reason: ReviewReason;
  status: OrderStatus;
  /** The order's total now, with IVA, no tip. */
  total: Centavos;
  /**
   * Why it is in the list, in plain Spanish.
   * @minLength 1
   * @maxLength 300
   */
  why_es: string;
}

export type ShiftReviewItemHeldBecause = 'sync_conflict' | 'totals_mismatch';
/**
 * A cash shift held because devices sent another opening or close (`sync_conflict`,
 * since v0.8, #293). Listed with the orders in `GET /v1/sales/review`, by business date;
 * cleared through the same `clear`, with `SalesReviewDecision.shift`. Every value a device
 * sent is in `received`, with who pushed it and when.
 */
export interface ShiftReviewItem {
  action?: 'clear';
  business_date: string;
  /** As `SalesReviewItem.can_act`. */
  can_act: boolean;
  /** Why the caller may not. Set exactly when `can_act` is false. */
  cannot_act_es?: string | null;
  /** The order's version as the list showed it. Send it back to clear or acknowledge: if the order changed since, the answer is `409 version_conflict` and nothing is approved unseen. */
  change_seq: Centavos;
  /** The count that stands today, the same way. Null: the shift is open. */
  counted_cash: Centavos | null;
  held_because?: ShiftReviewItemHeldBecause;
  kind?: 'shift';
  location_id: string;
  /** The float that stands today: the last resolution's, else the kept one. */
  opening_float: Centavos;
  reason?: 'held';
  /** Every opening and close the server received for the shift: its `received`, and its standing recount (`Shift.recount`, since v0.8.1) when `received` no longer has it. */
  received: ShiftReceived[];
  shift_id: string;
  status: ShiftStatus;
  /**
   * Why it is in the list, in plain Spanish.
   * @minLength 1
   * @maxLength 300
   */
  why_es: string;
}

export interface PageAnnotatedUnionSalesReviewItemShiftReviewItemFieldInfoAnnotationNoneTypeRequiredTrueDiscriminatorKind {
  items: (SalesReviewItem | ShiftReviewItem)[];
  next_cursor?: string | null;
}

export interface PageArea {
  items: Area[];
  next_cursor?: string | null;
}

export interface PageCardTerminal {
  items: CardTerminal[];
  next_cursor?: string | null;
}

export interface PageClosedShift {
  items: ClosedShift[];
  next_cursor?: string | null;
}

export interface PageCountSummary {
  items: CountSummary[];
  next_cursor?: string | null;
}

export interface PageDevice {
  items: Device[];
  next_cursor?: string | null;
}

export interface PageDishCost {
  items: DishCost[];
  next_cursor?: string | null;
}

export interface PageExpenseCategory {
  items: ExpenseCategory[];
  next_cursor?: string | null;
}

export interface PageExpense {
  items: Expense[];
  next_cursor?: string | null;
}

export interface PageFacturaRequest {
  items: FacturaRequest[];
  next_cursor?: string | null;
}

export interface PageIngredientPricePoint {
  items: IngredientPricePoint[];
  next_cursor?: string | null;
}

export interface PageIngredient {
  items: Ingredient[];
  next_cursor?: string | null;
}

export interface PageLocationCutover {
  items: LocationCutover[];
  next_cursor?: string | null;
}

export interface PageLocation {
  items: Location[];
  next_cursor?: string | null;
}

export interface PageMenuCategory {
  items: MenuCategory[];
  next_cursor?: string | null;
}

export interface PageMenuItem {
  items: MenuItem[];
  next_cursor?: string | null;
}

export interface PageModifierGroup {
  items: ModifierGroup[];
  next_cursor?: string | null;
}

export interface PageOrderSummary {
  items: OrderSummary[];
  next_cursor?: string | null;
}

export type PayrollArea = 'kitchen' | 'floor' | 'bar' | 'admin';
/**
 * Payroll as an amount. Tamal does not calculate payroll.
 */
export interface PayrollEntry {
  /** Centavos, > 0. */
  amount: Centavos;
  area?: PayrollArea | null;
  id: string;
  location_id: string;
  note?: string | null;
  period_end: string;
  period_start: string;
  version: number;
}

export interface PagePayrollEntry {
  items: PayrollEntry[];
  next_cursor?: string | null;
}

export interface ProductionBatch {
  /** Rows of the stock ledger. Empty for a caller without `costing.read`. */
  consumed: StockMovement[];
  created_by: string;
  /** Quantity as a decimal string, up to 6 decimals. */
  expected_qty: DecimalString;
  id: string;
  /** The prepared ingredient that was produced. */
  ingredient_id: string;
  location_id: string;
  note?: string | null;
  produced_at: string;
  /** Quantity as a decimal string, up to 6 decimals. */
  produced_qty: DecimalString;
  recipe_id: string;
  /** Cost of what was consumed / produced. Null for a caller without `costing.read`. */
  unit_cost?: DecimalString | null;
}

export interface PageProductionBatch {
  items: ProductionBatch[];
  next_cursor?: string | null;
}

export type PurchaseStatus = 'draft' | 'confirmed' | 'reversed';
export interface PurchaseOrderDelivery {
  /** `POST /v1/purchases/{id}/reverse` undoes it: what it brought is pending again. */
  purchase_id: string;
  received_at: string;
  status: PurchaseStatus;
  /** Centavos, >= 0. */
  total: Centavos;
}

export interface PurchaseOrderLine {
  base_unit: BaseUnit;
  /** What came over what was ordered, in the base unit. */
  extra_base: DecimalString;
  id: string;
  ingredient_id: string;
  ingredient_name: string;
  /** Still to come, in the base unit. 0 once cancelled. */
  pending_base: DecimalString;
  /** As it was ordered, in `unit`. */
  qty: DecimalString;
  /** What was ordered, in the ingredient's base unit. */
  qty_base: DecimalString;
  /** Of the deliveries that stand, in the base unit. Once an invoice was saved over one (`same_goods`), what that invoice brought. */
  received_base: DecimalString;
  unit: string;
}

export type PurchaseOrderStatus = 'pending' | 'received' | 'cancelled';
/**
 * What was asked of a supplier. It moves no stock, no price and no money: its deliveries do.
 */
export interface PurchaseOrder {
  cancelled_at?: string | null;
  cancelled_by?: string | null;
  created_at: string;
  created_by: string;
  /** The oldest first, the reversed ones too. One whose invoice was saved over it (`same_goods`) is that invoice. */
  deliveries: PurchaseOrderDelivery[];
  id: string;
  lines: PurchaseOrderLine[];
  location_id: string;
  status: PurchaseOrderStatus;
  supplier_id?: string | null;
  supplier_name?: string | null;
}

export interface PagePurchaseOrder {
  items: PurchaseOrder[];
  next_cursor?: string | null;
}

export interface PurchasedGood {
  ingredient_id: string;
  /** Of all its lines, in the ingredient's base unit. */
  qty: DecimalString;
}

export interface PurchaseSummary {
  capture: CaptureMethod;
  document_date: string;
  folio?: string | null;
  /** What it brings in, to see that the same goods are not saved twice. */
  goods?: PurchasedGood[];
  id: string;
  /** To name and find a purchase with no supplier. */
  ingredient_names?: string[];
  location_id: string;
  /** As in `Purchase`: the order it is a delivery of. */
  purchase_order_id?: string | null;
  status: PurchaseStatus;
  supplier_id?: string | null;
  supplier_name?: string | null;
  /** Centavos, >= 0. */
  total: Centavos;
  unmatched_lines: number;
}

export interface PagePurchaseSummary {
  items: PurchaseSummary[];
  next_cursor?: string | null;
}

export interface RecipeLine {
  /** This line's share of the cost of one batch. */
  cost?: Centavos | null;
  id: string;
  /** A raw ingredient or a prepared one (sub-recipe). */
  ingredient_id: string;
  /** Quantity as a decimal string, up to 6 decimals. */
  qty: DecimalString;
  /** The same quantity in the ingredient's base unit. */
  qty_base: DecimalString;
  unit: string;
  yield_override_pct?: DecimalString | null;
}

export type RecipeStatus = 'draft' | 'confirmed';
export type RecipeTargetKind = 'menu_item' | 'ingredient';
export interface Recipe {
  /** Pesos per portion or unit. */
  cost_per_yield_unit?: DecimalString | null;
  effective_from: string;
  effective_to?: string | null;
  id: string;
  lines: RecipeLine[];
  /** 1, 2, 3... A change makes a new one. */
  recipe_version: number;
  status: RecipeStatus;
  target_id: string;
  target_kind: RecipeTargetKind;
  target_name: string;
  version: number;
  /** Portions for a dish; base units produced for a sub-recipe (2000 ml). */
  yield_qty: DecimalString;
}

export interface PageRecipe {
  items: Recipe[];
  next_cursor?: string | null;
}

export type RecurringPeriod = 'weekly' | 'biweekly' | 'monthly';
export type Proration = 'open_days' | 'calendar_days';
/**
 * A fixed cost entered once and spread over its days.
 */
export interface RecurringExpense {
  /** Per period. */
  amount: Centavos;
  category_id: string;
  ends_on?: string | null;
  id: string;
  location_id: string;
  /**
   * @minLength 1
   * @maxLength 120
   */
  name: string;
  period: RecurringPeriod;
  proration: Proration;
  starts_on: string;
  version: number;
}

export interface PageRecurringExpense {
  items: RecurringExpense[];
  next_cursor?: string | null;
}

export interface SalesGoalDay {
  /** The day's sales goal, without IVA. */
  amount: Centavos;
  /**
   * 1 = Monday ... 7 = Sunday.
   * @minimum 1
   * @maximum 7
   */
  weekday: number;
}

/**
 * A branch's goals by weekday. A weekday that is not listed has no goal.
 */
export interface SalesGoalWeek {
  goals: SalesGoalDay[];
  location_id: string;
}

export interface PageSalesGoalWeek {
  items: SalesGoalWeek[];
  next_cursor?: string | null;
}

export interface PageShift {
  items: Shift[];
  next_cursor?: string | null;
}

/**
 * A person who uses the POS. Not necessarily someone with a login.
 */
export interface Staff {
  /**
   * First name only: this is personal data.
   * @minLength 1
   * @maxLength 120
   */
  display_name: string;
  /** Whether the caller may change this person: every location they work at is in the caller's scope and the caller's role may touch theirs (only an owner touches an owner; a manager only cashier, waiter and kitchen). A screen hides its edit buttons when false; the server still refuses the write. */
  editable: boolean;
  has_pin: boolean;
  id: string;
  is_active: boolean;
  location_ids: string[];
  role: Role;
  user_id?: string | null;
  version: number;
}

export interface PageStaff {
  items: Staff[];
  next_cursor?: string | null;
}

export interface PageStation {
  items: Station[];
  next_cursor?: string | null;
}

export type StockStatus = 'ok' | 'below_min' | 'negative' | 'no_level';
export interface StockItem {
  base_unit: BaseUnit;
  ingredient_id: string;
  last_counted_at?: string | null;
  max_qty?: DecimalString | null;
  min_qty?: DecimalString | null;
  name: string;
  /** Theoretical: the sum of the ledger. */
  on_hand: DecimalString;
  status: StockStatus;
  storage_area_id?: string | null;
  /** Null for a caller without `costing.read`. */
  unit_cost?: DecimalString | null;
  /** Null for a caller without `costing.read`. */
  value?: Centavos | null;
}

export interface PageStockItem {
  items: StockItem[];
  next_cursor?: string | null;
}

export interface PageStockMovement {
  items: StockMovement[];
  next_cursor?: string | null;
}

export type StorageAreaKind = 'kitchen' | 'bar' | 'storeroom' | 'other';
/**
 * A shelf, fridge or room that is counted as one block.
 */
export interface StorageArea {
  id: string;
  is_active?: boolean;
  kind: StorageAreaKind;
  location_id: string;
  /**
   * @minLength 1
   * @maxLength 120
   */
  name: string;
  sort_order?: number;
  version: number;
}

export interface PageStorageArea {
  items: StorageArea[];
  next_cursor?: string | null;
}

/**
 * A live payment of one of the location's orders that names no shift of the location
 * (since v0.9, #292): another location's shift, or an id no shift has. Its money went into no
 * drawer of the location, so it is in no number of a shift report.
 */
export interface StrayPayment {
  /** Centavos, >= 0. */
  amount: Centavos;
  folio: string;
  method: PaymentMethod;
  order_id: string;
  payment_id: string;
  /** The shift it names: another location's, or none. */
  shift_id: string;
  /** Centavos, >= 0. */
  tip: Centavos;
}

export interface PageStrayPayment {
  items: StrayPayment[];
  next_cursor?: string | null;
}

export type SupplierKind = 'cfdi' | 'market' | 'other';
export interface Supplier {
  contact_name?: string | null;
  /**
   * @items.minimum 1
   * @items.maximum 7
   */
  delivery_days?: number[];
  id: string;
  is_active?: boolean;
  kind: SupplierKind;
  /**
   * @minLength 1
   * @maxLength 120
   */
  name: string;
  notes?: string | null;
  phone?: string | null;
  rfc?: string | null;
  version: number;
}

export interface PageSupplier {
  items: Supplier[];
  next_cursor?: string | null;
}

/**
 * Which tables of a location have a live token (never the token).
 */
export interface TablePayTokenStatus {
  created_at: string;
  table_id: string;
}

export interface PageTablePayTokenStatus {
  items: TablePayTokenStatus[];
  next_cursor?: string | null;
}

export interface PageTable {
  items: Table[];
  next_cursor?: string | null;
}

export type WasteSource = 'erp' | 'pos' | 'void';
export type WasteSubjectKind = 'ingredient' | 'menu_item';
export interface WasteEntry {
  business_date: string;
  created_by: string | null;
  id: string;
  location_id: string;
  note?: string | null;
  occurred_at: string;
  photo_file_id?: string | null;
  /** Quantity as a decimal string, up to 6 decimals. */
  qty: DecimalString;
  /**
   * @minLength 1
   * @maxLength 60
   * @pattern ^[a-z0-9_]+$
   */
  reason_code: string;
  source: WasteSource;
  subject_id: string;
  subject_kind: WasteSubjectKind;
  subject_name: string;
  unit: string;
  /** What it cost, at today's cost. Null for a caller without `costing.read`. */
  value?: Centavos | null;
}

export interface PageWasteEntry {
  items: WasteEntry[];
  next_cursor?: string | null;
}

export interface PairRequest {
  /**
   * The app's version: not blank, at most 64 characters.
   * @minLength 1
   * @maxLength 64
   * @pattern \S
   */
  app_version: string;
  code: string;
  /** Generated once by the device and kept forever. The same code from the same `device_id` with the same `retry_secret` pairs again until the code expires, so a lost answer does not spend the code. A `device_id` already paired (to another location or restaurant, or still paired here) gets `409 device_id_taken`: the device makes a new id and tries again with the same code. */
  device_id: string;
  /** Ignored since v0.5: the device's name comes from the code (`PairingCodeCreate.device_name`). */
  name?: string | null;
  platform: DevicePlatform;
  /**
   * 32 random bytes as 43 base64url characters, made by the device for this code and kept until an answer arrives. Every repeat of the request carries the same one: the server keeps its SHA-256 when the code is spent, and pairs the same `device_id` again only with the same secret. Never logged; never shown.
   * @pattern ^[A-Za-z0-9_-]{43}$
   */
  retry_secret: string;
}

export interface PairResponse {
  device: Device;
  /** Bearer token for /v1/pos/*. It does not expire: it stops working when the device is un-paired or paired again. Keep it in the device's protected store. */
  device_token: string;
  location: LocationRef;
  tenant: TenantRef;
  /**
   * 32 random bytes, for this device only. PIN verifiers and PIN proofs need it. Keep it in the protected store beside the token: never in the database, a preference, a log or a backup.
   * @minLength 44
   * @maxLength 44
   * @pattern ^[A-Za-z0-9+/]+={0,2}$
   */
  verifier_key_b64: string;
}

/**
 * How a new device gets its code (v0.44.0, #319, proposed).
 */
export type PairingWay = 'qr' | 'typed';
/**
 * A pairing QR or typed code: good for 5 minutes and for one device.
 */
export interface PairingCode {
  code: string;
  expires_at: string;
  /** Names this code (not the code itself: it pairs no one). The device paired with it has it as `Device.pairing_code_id`. */
  id: string;
  location_id: string;
  /** `way` qr: the exact text to draw as the QR, `https://tamal.app/p#` + `code`; the server makes it, so a client never builds it. `way` typed: null, nothing to draw; show `code` to be typed. */
  qr_text?: string | null;
  /** What was asked for. */
  way?: PairingWay;
}

export interface PairingCodeCreate {
  /**
   * The new device's name, chosen on the manager's phone ('Caja 2').
   * @minLength 1
   * @maxLength 120
   * @pattern \S
   */
  device_name: string;
  location_id: string;
  /** `qr` (default): a token drawn as a QR. `typed` (v0.44.0, #319, proposed): a short code to type, for a register with no camera. Both pair one device in 5 minutes. */
  way?: PairingWay;
}

/**
 * What a pairing code is for, so the device can show it before the code is spent.
 */
export interface PairingCodeInfo {
  expires_at: string;
  location: LocationRef;
  tenant: TenantRef;
}

export interface PairingCodeLookup {
  code: string;
}

/**
 * What keeps a location from turning pay-at-table on.
 */
export type QrPayBlocker = 'account_not_ready' | 'old_app_devices' | 'tables_without_token';
export type PaymentProvider = 'stripe' | 'mercado_pago';
export type PaymentAccountStatus = 'not_connected' | 'pending' | 'ready' | 'restricted';
/**
 * The location's own account at the provider: the money goes there, never through Tamal.
 */
export interface PaymentAccount {
  /** Empty: pay-at-table can be turned on. */
  blockers?: QrPayBlocker[];
  location_id: string;
  provider?: PaymentProvider | null;
  qr_pay_enabled: boolean;
  status: PaymentAccountStatus;
}

export interface PaymentAccountConnect {
  provider?: PaymentProvider;
}

/**
 * Where the owner connects or creates the account, on the provider's domain. The return
 * address is the server's own, never one the caller sends. With an account already connected
 * the link is for that same account (to finish or update its details): this route never
 * replaces it (support does, audited).
 */
export interface PaymentAccountOnboarding {
  account: PaymentAccount;
  /**
   * @maxLength 2048
   * @pattern ^https://[^\s]+$
   */
  onboarding_url: string;
}

export interface PaymentAccountUpdate {
  qr_pay_enabled: boolean;
}

export interface PayrollEntryCreate {
  /** Centavos, > 0. */
  amount: Centavos;
  area?: PayrollArea | null;
  location_id: string;
  note?: string | null;
  period_end: string;
  period_start: string;
}

export interface PayrollEntryUpdate {
  amount?: Centavos | null;
  area?: PayrollArea | null;
  note?: string | null;
  period_end?: string | null;
  period_start?: string | null;
  version?: number | null;
}

export interface PinSet {
  /**
   * 4 to 6 digits. Write-only.
   * @pattern ^[0-9]{4,6}$
   */
  pin: string;
}

/**
 * One entry of a pick list (void reasons, waste reasons, ...).
 */
export interface ReasonOption {
  /**
   * @minLength 1
   * @maxLength 60
   * @pattern ^[a-z0-9_]+$
   */
  code: string;
  /**
   * @minLength 1
   * @maxLength 120
   */
  label_es: string;
}

/**
 * The slice of the settings a device needs to sell offline.
 */
export interface PosSettings {
  /** Since v0.78.0 (#1399): this location's card terminals, ended ones too (never deleted), oldest first; the device offers the ones in use on the order's business day. A change is a `settings` change in a pull. */
  card_terminals?: CardTerminalRef[];
  cash_movement_reasons: ReasonOption[];
  currency?: 'MXN';
  /** Fraction as a decimal string: '0.16' means 16 %. From 0 to 9.9999, up to 4 decimals. */
  default_tax_rate: DecimalString;
  discount_reasons: ReasonOption[];
  /** Below this the API answers 426 Upgrade Required. */
  min_app_version: string;
  prices_include_tax?: true;
  /**
   * Freshness gate: the POS devices seen in this window must all be fresh.
   * @minimum 60
   * @maximum 86400
   */
  qr_pay_device_window_seconds?: number;
  /** Guests may pay this location's tables by QR. */
  qr_pay_enabled?: boolean;
  /**
   * Freshness gate: a device is fresh when it pulled this recently and said its outbox was empty.
   * @minimum 10
   * @maximum 3600
   */
  qr_pay_fresh_seconds?: number;
  /**
   * How long a guest's checkout holds a check.
   * @minimum 60
   * @maximum 1800
   */
  qr_pay_hold_seconds?: number;
  /** The location's system actor ('Pago con QR'): `created_by` and `by` of the facts the server makes. Null until the location has one. */
  qr_system_actor_id?: string | null;
  /** The location's system device ('QR'): `device_id` of the facts the server makes. The app trusts a QR event only when it comes from this device. */
  qr_system_device_id?: string | null;
  tip_presets_pct: DecimalString[];
  void_reasons: ReasonOption[];
  waste_reasons: ReasonOption[];
}

/**
 * Everything a device needs to work at one location from now on, also when it starts in
 * the middle of a shift: the catalog, what is open, and what the open shifts are made of.
 */
export interface PosSnapshot {
  areas: Area[];
  /** Every cash movement of `open_shifts`, and since v0.94.0 (#1487) every receipt that names one of `left_shifts` (`CashMovement.from_shift_id`), and since v0.98.0 (#1511) every receipt that names one of `open_shifts` (another drawer received a waiter's cash of that shift), each with the corrections of those receipts. */
  cash_movements: CashMovement[];
  /** Where the snapshot stands in the location's sequence of changes: the first pull starts here and misses nothing. */
  cursor: string;
  generated_at: string;
  /** Since v0.94.0 (#1487, proposed): the location's closed shifts, closed at most `LEFT_SHIFTS_DAYS` days before the server's clock, whose close left a waiter's cash with her (`ShiftClose.hand_ins_left`); since v0.95.0 (#1496) also an older one whose left cash is not all received yet (an amount in `hand_ins_left` above what the receipts of the location that name it received, their corrections applied; at most `LEFT_SHIFTS_OWED_MAX` of those, the latest closed first). With the receipts that name them (in `cash_movements`) a device shows what is still to receive: the next cashier's Caja and the waiter's "Mi turno". A device keeps a closed shift as long (it prunes one closed longer ago whose cash was all received, and keeps the receipts of one it keeps), so a snapshot and the pulls hold the same. */
  left_shifts?: Shift[];
  location: Location;
  menu_categories: MenuCategory[];
  menu_items: MenuItem[];
  modifier_groups: ModifierGroup[];
  open_orders: Order[];
  open_shifts: Shift[];
  /** Since v0.10 (#380): the location's shifts that are not open and that a payment of `open_orders` or `shift_orders` names, by id. With `open_shifts` they are every shift those orders were paid into, so a device's own shift report lists no false stray and decides each sale as the server does. Since v0.14 (#408) it also holds the closed shift that is the drawer of a payment taken after its shift's close (section 5.5 rule 3), so a device that starts in an earlier-opened shift of the register picks the server's drawer. Since v0.19 (#410) that drawer is counted in the location's open days (`location.closed_weekdays`), which the device uses for its own sum too. Since v0.23 (#410), when no shift of the register was open as the payment was taken, the drawer is the first one opened after it. */
  payment_shifts?: Shift[];
  settings: PosSettings;
  /** Every order that is no longer open (closed or cancelled) and has a payment for one of `open_shifts`. With `open_orders` they are all the payments of those shifts: enough to work out their expected cash, and to reprint a receipt. Since v0.97.0 (#1507, proposed) also every order no longer open whose `business_date` is the location's business today (its `business_day_cutoff` applied), whatever shift it was paid in: a waiter's "Mi turno" counts her day's sales and tips, so they stay after a cashier closes the shift. `payment_shifts` names the closed shifts they were paid into. Since TM-1844 (proposed) the days are the last 7 business days, today and the 6 before: a device keeps such an order for those 7 days (a waiter finds a regular's last order in "Cuentas cerradas"), then drops it. */
  shift_orders: Order[];
  staff: PosStaff[];
  stations: Station[];
  tables: Table[];
  tenant: TenantRef;
}

export interface ProductionCreate {
  location_id: string;
  note?: string | null;
  /** What actually came out, not what the recipe says. */
  produced: QtyInUnit;
  produced_at?: string | null;
  /** A sub-recipe. */
  recipe_id: string;
}

export interface PullChanges {
  areas?: ChangesArea;
  cash_movements?: CashMovement[];
  /** The location, whole, when its name, time zone, day cutoff, receipt header, address or closed weekdays changed (since v0.19 a device counts a register's next drawer with `closed_weekdays`, #410). */
  location?: Location | null;
  menu_categories?: ChangesMenuCategory;
  menu_items?: ChangesMenuItem;
  modifier_groups?: ChangesModifierGroup;
  /** Whole merged documents, open or not. */
  orders?: Order[];
  settings?: PosSettings | null;
  shifts?: Shift[];
  staff?: ChangesPosStaff;
  stations?: ChangesStation;
  tables?: ChangesTable;
}

/**
 * TM-2116: a Cocina screen showing a station, as the server last saw it pull.
 */
export interface StationScreen {
  /** The server's clock when it answered that pull. */
  seen_at: string;
  station_id: string;
}

export interface PullResponse {
  changes: PullChanges;
  /** Where this page ends: the next pull starts here. Keep it only together with the changes of the page. */
  cursor: string;
  /** True: call again right away with the new cursor. */
  has_more: boolean;
  /** True: the cursor is too old. Push your outbox, then take a snapshot. */
  reset_required?: boolean;
  server_time: string;
  /** TM-2116 (proposed, recommended default "recibe-en-pantalla"): for each station of the location a Cocina screen has shown, when the server last answered a pull of that screen (`screen_station_id`), on the server's clock. A station with `receives_on_screen` counts a send with no printer as reached while that is less than 2 minutes before `server_time`. Empty when no screen was seen. */
  station_screens?: StationScreen[];
}

export interface PurchaseLine {
  /** The ingredient's. */
  base_unit?: BaseUnit | null;
  /** As the supplier wrote it. */
  description: string;
  /** Not an ingredient: saved (in a draft, to be saved) as an expense. */
  expense_category_id?: string | null;
  expense_category_name?: string | null;
  id: string;
  ingredient_id?: string | null;
  ingredient_name?: string | null;
  /** A draft's: the ingredient's cost now, per base unit. */
  last_unit_cost?: DecimalString | null;
  /** Without IVA. */
  line_total: Centavos;
  match: LineMatch;
  /** Against the ingredient's last price. */
  price_change_pct?: DecimalString | null;
  /** Quantity as a decimal string, up to 6 decimals. */
  qty: DecimalString;
  /** In the ingredient's base unit, once matched. */
  qty_base?: DecimalString | null;
  /** What one `unit` holds, in the ingredient's base unit (a 10 kg box = 10000). Null = it has to be asked. */
  qty_per_unit?: DecimalString | null;
  unit: string;
  /** Pesos per `unit`, without IVA. */
  unit_price: DecimalString;
}

export interface Purchase {
  /** Only `GET /v1/purchases/{id}` of a confirmed purchase. */
  cancel?: CancelPreview | null;
  capture: CaptureMethod;
  cfdi_uuid?: string | null;
  confirmed_at?: string | null;
  confirmed_by?: string | null;
  created_by: string;
  document_date: string;
  /** The XML or the photo it came from. */
  file_id?: string | null;
  /** The invoice's own number, e.g. A-1042. */
  folio?: string | null;
  id: string;
  lines: PurchaseLine[];
  location_id: string;
  note?: string | null;
  /** The order this purchase is a delivery of. Null on the invoice saved over one: the order's `deliveries` name it. */
  purchase_order_id?: string | null;
  received_at?: string | null;
  reverses_purchase_id?: string | null;
  status: PurchaseStatus;
  /** Centavos, >= 0. */
  subtotal: Centavos;
  /** None until a draft's supplier is known. */
  supplier_id?: string | null;
  supplier_name?: string | null;
  /** Centavos, >= 0. */
  tax: Centavos;
  /** Centavos, >= 0. */
  total: Centavos;
  version: number;
}

/**
 * What a line of a draft is: an ingredient, an expense, or (neither) something left out, which
 * counts in the total and nowhere else.
 */
export interface PurchaseLineDecision {
  expense_category_id?: string | null;
  ingredient_id?: string | null;
  line_id: string;
  /** What one `unit` of the line holds, in the ingredient's base unit. Needed when the unit is not one of the ingredient's. */
  qty_per_unit?: DecimalString | null;
}

export interface PurchaseConfirmOrderLine {
  line_id: string;
  /** Quantity as a decimal string, up to 6 decimals. */
  received_base: DecimalString;
}

/**
 * The order an invoice is a delivery of, as the person saw it: `409` when it is not so now.
 */
export interface PurchaseConfirmOrder {
  /** With something pending, of the invoice's location and of its supplier or of none. Any other is `404`. */
  id: string;
  /**
   * Every line of the order with the `received_base` it was read with.
   * @minItems 1
   * @maxItems 500
   */
  lines: PurchaseConfirmOrderLine[];
}

/**
 * Everything the person decided, saved in one step and learned for the supplier's next one.
 */
export interface PurchaseConfirm {
  /**
   * Every line of the draft, once.
   * @minItems 1
   * @maxItems 500
   */
  lines: PurchaseLineDecision[];
  /** Where the person reviewed it. A draft uploaded again at another location moves there; then this answers 409 and saves nothing. */
  location_id?: string | null;
  /** How it was paid. Needed when a line is an expense. */
  payment_method?: PaymentMethod | null;
  /** The order this invoice is a delivery of: its goods that the order asked for count as received, the others only enter the stock. Null = of none. With a `same_goods` that is a delivery of an order, only that order (`422` for another): the invoice already counts for it, and naming it is what makes a change of it meanwhile a `409`. One already cancelled when the person saw it is not named. */
  purchase_order?: PurchaseConfirmOrder | null;
  /**
   * Purchases typed by hand that brought these same goods: cancelled in the same step, or nothing is saved. 409 when the invoice was already saved and one still stands, or one does not stand any more: cancelled meanwhile, or another invoice took it. 422 for one of another supplier. Of a purchase that has more than this invoice brings, only that part is cancelled: the rest stays as it was, as a purchase of its own. What this invoice brings counts for the orders they were deliveries of, also an ingredient of the order that nobody typed.
   * @maxItems 100
   */
  same_goods?: string[];
}

export interface PurchaseLineInput {
  description?: string | null;
  /** Omit for a new line. */
  id?: string | null;
  ingredient_id?: string | null;
  /** Quantity as a decimal string, up to 6 decimals. */
  qty: DecimalString;
  /** Learn 'this supplier's description means this ingredient'. */
  remember_alias?: boolean;
  unit: string;
  /** Pesos per unit as a decimal string (not centavos), net of IVA. */
  unit_price: DecimalString;
}

export interface PurchaseCreate {
  document_date?: string | null;
  lines?: PurchaseLineInput[];
  location_id: string;
  note?: string | null;
  supplier_id?: string | null;
  /** None = computed from the lines. */
  tax?: Centavos | null;
}

export interface PurchaseImportResult {
  /** This invoice was already saved: `purchase` is that one and nothing was made. */
  already_saved?: boolean;
  /** Of the last invoice with an expense, to preselect it. */
  last_payment_method?: PaymentMethod | null;
  purchase: Purchase;
  /** Only for photo captures. */
  usage?: CaptureUsage | null;
  /** In Spanish, for the person reviewing. */
  warnings?: string[];
}

export interface PurchaseOrderLineInput {
  /** A bought ingredient, not a prepared one. */
  ingredient_id: string;
  /** Above 0. */
  qty: DecimalString;
  unit: string;
}

export interface PurchaseOrderCreate {
  /**
   * Each ingredient once.
   * @minItems 1
   * @maxItems 500
   */
  lines: PurchaseOrderLineInput[];
  location_id: string;
  /** None = nobody said who sells it. */
  supplier_id?: string | null;
}

export interface PurchaseOrderReceiptLine {
  /** True: `paid` includes 16 % IVA, which is taken out of the cost. */
  includes_iva?: boolean;
  /** The order's line. */
  line_id: string;
  /** The total paid for it. 0 = a gift: stock rises and the cost stays as it was. */
  paid: Centavos;
  /** What came, above 0. It can be more than what is pending. */
  qty: DecimalString;
  /** Any unit of the ingredient, not only the one ordered. */
  unit: string;
}

/**
 * One delivery. A line that did not come is left out.
 */
export interface PurchaseOrderReceipt {
  /**
   * Each line of the order at most once.
   * @minItems 1
   * @maxItems 500
   */
  lines: PurchaseOrderReceiptLine[];
}

export interface PurchaseUnitQty {
  /** Quantity as a decimal string, up to 6 decimals. */
  qty: DecimalString;
  unit_name: string;
}

/**
 * Drafts only. A confirmed purchase is corrected with a reversal.
 */
export interface PurchaseUpdate {
  document_date?: string | null;
  /** The full list of lines. */
  lines?: PurchaseLineInput[] | null;
  note?: string | null;
  supplier_id?: string | null;
  tax?: Centavos | null;
  version?: number | null;
}

export type PushEntity = 'pin_session' | 'order' | 'shift' | 'cash_movement';
export type PushOutcome = 'applied' | 'merged' | 'unchanged' | 'rejected';
/**
 * Why a pushed document was not stored. Each one is a bug in the client, a device in the
 * wrong place or a manager's act the server does not allow yet, never a sale the server did
 * not like.
 */
export type PushRejection =
  'wrong_location' | 'wrong_device' | 'out_of_range' | 'invalid' | 'needs_second_manager';
/**
 * The envelope is checked strictly: an error in it, or a document with no readable `id`,
 * answers 422 for the whole push. Each document is then checked on its own: one that does
 * not pass the models comes back `rejected` with code `invalid`, and the rest is merged.
 */
export interface PushRequest {
  /** @maxItems 200 */
  cash_movements?: CashMovement[];
  device_id: string;
  location_id: string;
  /** @maxItems 200 */
  orders?: Order[];
  /**
   * The PIN sessions the documents of this push were written in, when the server does not have them yet. They are taken first.
   * @maxItems 200
   */
  pin_sessions?: PinSession[];
  sent_at: string;
  /** @maxItems 50 */
  shifts?: Shift[];
}

export interface PushResult {
  /** Why it was rejected. Null for any other outcome. */
  code?: PushRejection | null;
  entity: PushEntity;
  flags?: SyncFlag[];
  id: string;
  /** The same in words, for a developer. Not for a screen. For `invalid`: the fields that failed and the rule each broke. It may name ids and field names the device sent, never free-text values such as names or notes. */
  message?: string | null;
  outcome: PushOutcome;
}

/**
 * One result per document. There is no cursor here on purpose: a push never moves a
 * device's place in the sequence of changes. The next pull, from the cursor the device
 * already holds, brings back what it pushed, merged, and everything else that changed.
 */
export interface PushResponse {
  results: PushResult[];
  server_time: string;
}

/**
 * A `qr` payment of an order marked `device_qr_fact` (since v0.53.0, #950, proposed): a
 * device made it, and only the server may. The corte lists it apart ("en revisión") with who
 * entered it, and counts it in no money (`by_method`, `tips`, the expected cash).
 */
export interface QrInReview {
  /** Centavos, >= 0. */
  amount: Centavos;
  created_at: string;
  /** Who entered it (named in `staff_names`). */
  created_by: string;
  /** Since v0.54.0 (#954, proposed): the device that wrote it, so a name a device forged shows against the tablet it came from. */
  device_id: string;
  folio: string;
  order_id: string;
  payment_id: string;
  /** Centavos, >= 0. */
  tip: Centavos;
}

/**
 * Since v0.48.0 (#900, proposed): only whether pay at the table is on at the location, for
 * anyone who may read the catalog (a manager, who has no `settings.manage`). Never the account.
 */
export interface QrPayStatus {
  location_id: string;
  qr_pay_enabled: boolean;
}

export type QrRefundState = 'requested' | 'refunded' | 'failed';
/**
 * At most one live refund per payment: a later request, whatever its `Idempotency-Key`,
 * answers the one that is `requested` or `refunded` and asks the provider nothing. After a
 * `failed` one, a new request starts a new refund. The provider's idempotency key is `id`.
 */
export interface QrRefund {
  /** The payment's amount; the tip goes back too. */
  amount: Centavos;
  id: string;
  order_id: string;
  payment_id: string;
  requested_at: string;
  state: QrRefundState;
  /** Centavos, >= 0. */
  tip: Centavos;
}

/**
 * A manager's full refund of a QR payment, from a tablet (contract section 9). The manager
 * types their PIN for it on the device that asks: `authorization_proof` signs
 * `authorization_message(authorized_by, device, "qr_refund", payment_id, at)`.
 */
export interface QrRefundRequest {
  /** When the PIN was typed; within 5 minutes of now. */
  at: string;
  /**
   * HMAC-SHA-256 in base64: proof that a PIN was typed.
   * @minLength 44
   * @maxLength 44
   * @pattern ^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$
   */
  authorization_proof: string;
  authorized_by: string;
  note?: string | null;
}

/**
 * A whole count in one step: what is typed replaces what the system says.
 */
export interface QuickCountCreate {
  /** Client-generated, so a retry is not a duplicate. */
  id?: string | null;
  /**
   * One per ingredient, with entries. An ingredient not listed is left alone.
   * @minItems 1
   * @maxItems 500
   */
  lines: CountLineInput[];
  location_id: string;
}

/**
 * Since TM-1800 (#1800, proposed): how many discounts (or courtesies) of one reason a
 * shift's sales gave, and what they took off, every one counted, listed or not.
 */
export interface ReasonTotal {
  /** Centavos, >= 0. */
  amount: Centavos;
  /**
   * @minimum 1
   * @maximum 9999
   */
  count: number;
  /**
   * @minLength 1
   * @maxLength 60
   * @pattern ^[a-z0-9_]+$
   */
  reason_code: string;
}

/**
 * One ingredient arrived: what came and what was paid for all of it.
 */
export interface ReceiptCreate {
  /** Client-generated, so a retry is not a duplicate. */
  id?: string | null;
  /** True: `paid` includes 16 % IVA, which is taken out of the cost. */
  includes_iva?: boolean;
  /** A bought ingredient, not a prepared one. */
  ingredient_id: string;
  location_id: string;
  /** The total paid. 0 = a gift: stock rises and the cost stays as it was. */
  paid: Centavos;
  /** Above 0. */
  qty: DecimalString;
  unit: string;
}

export interface RecipeLineInput {
  ingredient_id: string;
  /** Quantity as a decimal string, up to 6 decimals. */
  qty: DecimalString;
  unit: string;
  yield_override_pct?: DecimalString | null;
}

/**
 * Creates the first recipe of a target, or a new version of it from `effective_from`.
 */
export interface RecipeUpsert {
  /** None = today at the location. */
  effective_from?: string | null;
  /** @minItems 1 */
  lines: RecipeLineInput[];
  /** The `recipe_version` the sender saw (0: the target had no recipe). When the recipe is now another one the answer is `409 version_conflict` and nothing is saved. Not sent: saved as before. The same recipe again writes nothing and answers the stored one, whatever this says. */
  recipe_version?: number | null;
  status?: RecipeStatus;
  target_id: string;
  target_kind: RecipeTargetKind;
  /** Quantity as a decimal string, up to 6 decimals. */
  yield_qty: DecimalString;
}

export interface RecurringExpenseCreate {
  /** Centavos, > 0. */
  amount: Centavos;
  category_id: string;
  ends_on?: string | null;
  location_id: string;
  /**
   * @minLength 1
   * @maxLength 120
   */
  name: string;
  period?: RecurringPeriod;
  proration?: Proration;
  starts_on: string;
}

/**
 * Changing the amount closes this one at `applies_from` and starts a new one.
 */
export interface RecurringExpenseUpdate {
  amount?: Centavos | null;
  applies_from?: string | null;
  category_id?: string | null;
  ends_on?: string | null;
  name?: string | null;
  version?: number | null;
}

/**
 * One remake the corte counts (since v0.153.0, #1686, proposed): a `line_remade` event that
 * `ShiftReport.remakes_count` counts, each once, whether or not it replaced a ticket still open
 * in Cocina (#1673).
 */
export interface RemakeItem {
  at: string;
  /** A manager's PIN, when one was given. Named too. */
  authorized_by?: string | null;
  /** Who asked for it. Named in `ShiftReport.staff_names`. */
  by: string;
  event_id: string;
  folio: string;
  line_id: string;
  /**
   * The remade dish's name when it was sold.
   * @pattern \S
   */
  name: string;
  /** What changes. */
  note?: string | null;
  order_id: string;
  /** Quantity as a decimal string, up to 6 decimals. */
  qty: DecimalString;
  /** The quick reason (`REMAKE_REASONS`), or none. */
  reason_code?: string | null;
  /** The event's `waste_cost`; null: no recipe cost (yet). */
  waste_cost?: Centavos | null;
}

export interface ReorderLine {
  estimated_cost?: Centavos | null;
  ingredient_id: string;
  last_unit_price?: DecimalString | null;
  max_qty?: DecimalString | null;
  /** Quantity as a decimal string, up to 6 decimals. */
  min_qty: DecimalString;
  name: string;
  /** Quantity as a decimal string, up to 6 decimals. */
  on_hand: DecimalString;
  /** Still to come of the location's orders, in the base unit. */
  on_order?: DecimalString;
  /** Rounded up to whole units. */
  suggested_purchase?: PurchaseUnitQty | null;
  /** In the base unit: up to the maximum, less what is on order. */
  suggested_qty: DecimalString;
}

export interface ReorderGroup {
  estimated_total?: Centavos | null;
  lines: ReorderLine[];
  /** Ready to paste into a message to the supplier. */
  share_text_es: string;
  /** None = ingredients with no usual supplier. */
  supplier_id?: string | null;
  supplier_name?: string | null;
}

export interface ReorderSuggestions {
  generated_at: string;
  groups: ReorderGroup[];
  location_id: string;
}

/**
 * One payment of the shift's drawer that was reversed (since v0.153.0, #1686, proposed): a
 * "Revertir cobro" with a manager's PIN, or a "Deshacer cobro" (`reason_code` `undo_charge`, no
 * PIN, #1287). A reversal before the close leaves the payment out of the money; one after it
 * keeps it there and `after_close` lists it too. Read from the documents alone.
 */
export interface ReversedPayment {
  /** Centavos, >= 0. */
  amount: Centavos;
  /** The reversal's `at`. */
  at: string;
  /** The manager whose PIN allowed it; null for a no-PIN undo. Named too. */
  authorized_by?: string | null;
  /** Who reversed it. Named in `ShiftReport.staff_names`. */
  by: string;
  /** Who took the payment. Named in `ShiftReport.staff_names`. */
  charged_by: string;
  folio: string;
  method: PaymentMethod;
  note?: string | null;
  order_id: string;
  payment_id: string;
  /**
   * @minLength 1
   * @maxLength 60
   * @pattern ^[a-z0-9_]+$
   */
  reason_code: string;
  /** Centavos, >= 0. */
  tip: Centavos;
  /** The waiter a payout had already paid its tip (`tips_paid_reversed_items`), or null. Named in `ShiftReport.staff_names`. */
  tip_paid_to?: string | null;
}

export type ReviewOutcome = 'cleared' | 'acknowledged';
/**
 * The whole week: a weekday left out loses its goal; an empty list clears the branch.
 */
export interface SalesGoalWeekPut {
  /** @maxItems 7 */
  goals: SalesGoalDay[];
}

export type SalesGroupBy =
  'day' | 'hour' | 'item' | 'category' | 'staff' | 'payment_method' | 'channel';
export interface SalesRow {
  /** Centavos, >= 0. */
  discounts: Centavos;
  /** Dish refunds in centavos, excluding returned tips. For day, hour, staff, payment_method and item with item_refunds_by_date=true, each row and the total keep sales in net_sales and refunds on their own business date here (bills up to 7 days older). Here `net_sales - dish_refunds` is the corte's "Venta neta (con IVA)". By default item keeps the tablet ranking. Only the total carries accepted refunds of those bills and rows already exclude them. Null in every other grouping. */
  dish_refunds?: Centavos | null;
  /** For day, the business date (`2026-12-27`), as `label`. */
  key: string;
  label: string;
  /** Centavos, >= 0. */
  net_sales: Centavos;
  /** For payment_method, a closed bill counts once in each method that one of its standing payments names (not reversed, no QR in review), even when a late discount leaves that payment no sale, and once in the total. `unpaid` counts the bills with a balance and the $0 bills (a courtesy) that no standing payment names. */
  tickets?: number | null;
  tips?: Centavos | null;
  /** For item with item_refunds_by_date=true, paid units sold in the requested business dates less returns of those units within the same dates. Returns of earlier sales affect dish_refunds only. By default item keeps the tablet ranking. */
  units?: DecimalString | null;
  /** Centavos, >= 0. */
  voids_amount: Centavos;
  voids_count: number;
  /** Since TM-1994: what those bills still owe; never in `net_sales` (by `item`, it comes off each of their dishes' money in proportion). Null elsewhere. */
  walkouts_amount?: Centavos | null;
  /** Since TM-1994 (#1994, proposed, recommended default "fuga-gerente"): only on the total of a POS day's sales (`group_by` `hour`, `staff`, `payment_method`, `item` or `day`) and on each `day` row (that day's): the closed bills a guest left without paying (`walked_out`). Null elsewhere. */
  walkouts_count?: number | null;
}

export interface SalesReport {
  end: string;
  group_by: SalesGroupBy;
  location_id: string | null;
  rows: SalesRow[];
  start: string;
  total: SalesRow;
}

/**
 * What a person decides for a held shift: the float and the count that stand. Pick one
 * of the values in `ShiftReviewItem.received`, or enter another one with a `reason`.
 */
export interface ShiftDecision {
  /** Required for a closed shift; null for an open one (`422` otherwise). */
  counted_cash: Centavos | null;
  /** Centavos, >= 0. */
  opening_float: Centavos;
  /** Required when an amount is none a device sent (`422` otherwise). */
  reason?: string | null;
}

/**
 * The body of a clear or an acknowledge: the version of the order the person saw.
 */
export interface SalesReviewDecision {
  /** The order's version as the list showed it. Send it back to clear or acknowledge: if the order changed since, the answer is `409 version_conflict` and nothing is approved unseen. */
  change_seq: Centavos;
  /** Since v0.20 (#457): the row's `lines_go_to_order_id` as the person saw it (null included), for a clear. When sent and the order's lines would now go elsewhere (the merge chain or the order at its end changed), the answer is `409 version_conflict` and nothing is approved: show the row again. Not sent (apps before v0.20, which show only `merged_into_order_id`): a clear whose lines would go to another order than that one (down a chain) is refused the same way. */
  lines_go_to_order_id?: string | null;
  /** Since v0.8: set exactly to clear a `shift` row; the path then carries the shift's id. Null for an order. */
  shift?: ShiftDecision | null;
}

export interface SalesReviewResult {
  order_id: string;
  outcome: ReviewOutcome;
  /** The row the list shows for this order now, when it still has one (for example `payments_differ` after a clearance). Null: it left the list. */
  still_listed?: SalesReviewItem | null;
}

/**
 * The name of every staff id in this report: who opened and who closed the shift, who recorded and who authorized each cash movement, and (since v0.17) each `moved_sales` row's `other_cashier_id`. An id the server does not know is left out.
 */
export type ShiftReportStaffNames = { [key: string]: string };

/**
 * Since TM-2298 (proposed, recommended default (blind loop r160)): what the drawer still owes
 * one waiter of `ShiftReport.tips_owed_to_waiters`: the owed tips of the payments whose waiter
 * (who held the table when it was paid, `tip_payout.waiter_at`) she is. So the close can say
 * "Debes $25.50 de propinas a Ana".
 */
export interface WaiterTipsOwed {
  /** Centavos, >= 0. */
  amount: Centavos;
  /** The waiter. Named in `ShiftReport.staff_names`. */
  staff_id: string;
}

/**
 * A tip paid to a waiter and no longer earned (since v0.136.0, #1592, proposed, recommended
 * default "pagada-sin-ganar"): a standing `tip_payout` paid it (`tip_payout.pays`, the earliest
 * that pays it), and its payment was reversed or refunded, before or after the payout. The
 * payout stands and the cash it paid out stays out of its drawer; the tip is owed to nobody
 * again. A manager decides whether the waiter gives it back. Read from the documents alone, so
 * any order of arrival ends the same.
 */
export interface TipPaidReversed {
  folio: string;
  method: PaymentMethod;
  order_id: string;
  payment_id: string;
  /** The `tip_payout` movement that paid the tip. */
  payout_id: string;
  /** The payment's `reversal.at`; since v0.151.0 (#1679), for a tip given back by a dish refund, the earliest such refund's `at`. */
  reversed_at: string;
  /** The waiter the payout paid (`CashMovement.from_staff_id`). Named in `ShiftReport.staff_names`. */
  staff_id: string;
  /** Centavos, >= 0. */
  tip: Centavos;
}

/**
 * One void the corte counts (since v0.153.0, #1686, proposed, recommended default
 * "corte-con-detalle"): a dish taken off after a station got it, on an order of the shift's
 * sales, with who took it off, who allowed it and why, so a manager can ask about each one and
 * not only their sum (`ShiftReport.voids_count`, `voids_amount` count the same rows).
 */
export interface VoidItem {
  /** What those units were worth (the gross). */
  amount: Centavos;
  at: string;
  /** The manager whose PIN allowed it. Named in `ShiftReport.staff_names`. */
  authorized_by?: string | null;
  /** Who took it off. Named in `ShiftReport.staff_names`. */
  by: string;
  folio: string;
  line_id: string;
  /**
   * The dish's name when it was sold.
   * @pattern \S
   */
  name: string;
  note?: string | null;
  order_id: string;
  /** The units the void took: the line's quantity, or what a partial void left out of it (#1309). */
  qty: DecimalString;
  /** Since TM-2049 (#2049, proposed): the void is a quick void (`LineVoid.quick`): its waiter took it back seconds after Enviar with no PIN. Printed "sin PIN · anulación rápida" after who took it off. False on a bill held `permission_missing` (a quick void the server did not exempt is held like any void without its permission, and the device's mark alone is not shown). */
  quick?: boolean;
  /**
   * @minLength 1
   * @maxLength 60
   * @pattern ^[a-z0-9_]+$
   */
  reason_code: string;
  /** The kitchen had already made it (waste). */
  was_prepared: boolean;
}

/**
 * Since TM-1994 (#1994, proposed, "fuga-gerente"): a bill a guest left without paying
 * ("Se fue sin pagar"), printed under "Se fueron sin pagar". Never charged to the waiter.
 */
export interface Walkout {
  /** What the bill still owes (`totals.due`), up to the walkout's signed `data.amount`: no sale, not in `net_sales`. */
  amount: Centavos;
  at: string;
  /** The manager whose PIN allowed it. Named in `staff_names`. */
  authorized_by?: string | null;
  /** The `walked_out` event. */
  event_id: string;
  folio: string;
  note?: string | null;
  order_id: string;
  /** What its standing payments collected before the guest left (in the sales). */
  paid: Centavos;
  table_label?: string | null;
  /** Who held the table when it closed. Named in `staff_names`, for the manager's information only: nothing is charged to the waiter. */
  waiter_id: string;
}

/**
 * What prints at the end of a shift, computed by the server from what was synced.
 *
 * Since v0.9 (#358) an order's sale (its ticket, sales, tax, discounts, courtesies and voids)
 * counts in one shift only, the shift of its closing payment (contract 03 section 5.5, "Which
 * shift a sale counts in"), while the money (tips, `by_method`, the expected cash) is each
 * shift's own payments'. `paid_not_in_sales` and `sales_paid_elsewhere` are the difference.
 * Since v0.10 (#377) the sale is decided when the order first ends and never moves; a
 * payment reversed after the shift's close stays in its money, and `after_close` lists every
 * change after the close. A payment taken after a shift's close is in the money of the
 * drawer that took it: the shift opened next on that register and open then, else the closed
 * shift itself (`AfterClose.drawer_shift_id`); the next shift lists it in
 * `paid_into_closed`. Since v0.21.1 (#472) the server's report counts an order merged into
 * another that a manager cleared with no line of its own left (they count in the other order,
 * or were voided) as no ticket and no sale, as the day's sales do; its payments stay in the
 * money (`by_method`, `tips`, the expected cash) and in `paid_not_in_sales`. A tablet's own
 * sum knows no clearance.
 */
export interface ShiftReport {
  /**
   * Since v0.10 (#377): what changed after the shift's close, by `at`: the first close, a reopen, cancel or kitchen void of an order whose sale is the shift's; a payment in the shift's drawer reversed (kept in the money above when it was taken by the close, as counted); a payment taken after the close into the shift or for one of its sales (`drawer_shift_id`: whose money it is in). Empty while the shift is open. Since v0.12 (#384) at most 50: the rows that touch the counted cash first, then the rest, the kinds taking turns in each (`SHIFT_REPORT_LIST_MAX`); `after_close_omitted` counts the rest.
   * @maxItems 50
   */
  after_close?: AfterClose[];
  /**
   * Since v0.12 (#384): how many changes beyond the 50 listed are left out of `after_close`. Every number above still counts them.
   * @minimum 0
   */
  after_close_omitted?: number;
  by_method: MethodTotal[];
  cash_movements: CashMovement[];
  cashier_name: string;
  /**
   * Since v0.203.0 (#1810): per cash payment of this drawer, the correction that counts, and every one the server marked (`counted` false), by `at` (then the event's id). At most 50: the marked ones first, then the biggest `difference` either way; `change_fix_items_omitted` counts the rest.
   * @maxItems 50
   */
  change_fix_items?: ChangeFix[];
  /**
   * Since v0.203.0 (#1810): how many corrections beyond the 50 are left out.
   * @minimum 0
   */
  change_fix_items_omitted?: number;
  /** Since v0.203.0 (#1810, proposed, recommended default "corregir-cambio"): what the counted change corrections of this drawer's cash payments add to `expected_cash` (the sum of their `difference`; below 0 when guests got more change than the payments say). Printed "Cambio corregido". */
  change_fixed?: Centavos;
  /** The count that stands (since v0.8): the resolution's; else, while held, the kept close's; else the standing recount's (`shift.recount`, since v0.8.1), or the close's. Null: still open. */
  counted_cash?: Centavos | null;
  /** Centavos, >= 0. */
  courtesies: Centavos;
  /**
   * Since v0.50.0 (#847, proposed): each courtesy that counts in `courtesies` (a live line of a closed ticket of this shift's sales, its discount a courtesy), with the person and the reason, by `at` (then the line's id). At most 50: the biggest `amount` first, then the earliest, listed in `at` order; `courtesy_items_omitted` counts the rest. `courtesies` still counts every one.
   * @maxItems 50
   */
  courtesy_items?: CourtesyItem[];
  /**
   * Since v0.50.0 (#847): how many courtesies beyond the 50 listed are left out of `courtesy_items`. `courtesies` still counts them.
   * @minimum 0
   */
  courtesy_items_omitted?: number;
  /** Since TM-1800 (#1800, proposed): every courtesy that `courtesies` counts, listed or not, summed by reason, the biggest first (then the code). They add up to `courtesies`. */
  courtesy_reasons?: ReasonTotal[];
  difference?: Centavos | null;
  /**
   * Since TM-1800 (#1800, proposed): each discount of this shift's closed tickets that is not a dish's courtesy, by `at` (then the order's id, then the line's; the whole bill's first). At most 50: the biggest `amount` first, then the earliest, listed in `at` order; `discount_items_omitted` counts the rest.
   * @maxItems 50
   */
  discount_items?: DiscountItem[];
  /**
   * Since TM-1800 (#1800): how many discounts beyond the 50 listed are left out of `discount_items`.
   * @minimum 0
   */
  discount_items_omitted?: number;
  /** Since TM-1800 (#1800, proposed): every row of `discount_items`, listed or not, summed by reason, the biggest first (then the code). With `courtesies` they add up to `discounts`. */
  discount_reasons?: ReasonTotal[];
  /** Centavos, >= 0. */
  discounts: Centavos;
  /**
   * Since v0.151.0 (#1679): each refund in `dish_refunds`, by `at` (then the event's id). At most 50: the biggest `amount` + `tip` are kept, listed in that order; `dish_refund_items_omitted` counts the rest.
   * @maxItems 50
   */
  dish_refund_items?: DishRefund[];
  /**
   * Since v0.151.0 (#1679): how many refunds beyond the 50 listed are left out.
   * @minimum 0
   */
  dish_refund_items_omitted?: number;
  /** Since v0.151.0 (#1679): the tips those refunds gave back too. */
  dish_refund_tips?: Centavos;
  /** Since v0.151.0 (#1679, proposed, recommended default "devolver-platillo"): what this drawer gave back for dishes refunded on closed bills (`dish_refunded`), whose drawer is this shift's, by any method. The sale stays where it was (`net_sales`); this says what of it went back. A cash one is out of `expected_cash` (with its tip); a card one was given back on the terminal. Printed "Devoluciones". */
  dish_refunds?: Centavos;
  /** opening float + cash payments (amount + tip) + cash in - cash out - withdrawals + corrections. */
  expected_cash: Centavos;
  /**
   * Since v0.79.0 (#1250, proposed): the cash payments in this shift's money (the ones `by_method` counts) taken by a person other than the one who opened the shift, on a device other than the one that opened it (a waiter's cash at the table), one line per person by `staff_id`, with their name in `staff_names`. Already in `by_method` and `expected_cash`. At most 50, the biggest `amount` + `tips`, then the lowest `staff_id`; `hand_ins_omitted` counts the rest.
   * @maxItems 50
   */
  hand_ins?: HandIn[];
  /**
   * Since v0.79.0 (#1250): how many hand-in lines beyond the 50 listed are left out of `hand_ins`.
   * @minimum 0
   */
  hand_ins_omitted?: number;
  /**
   * The location of the shift, as printed.
   * @minLength 1
   * @maxLength 120
   */
  location_name: string;
  /**
   * Since v0.17 (#383): of a closed shift, the sales that changed shift after the server stored its close, by when the order first ended: one that counted here and now counts in another shift (`to_shift_id`), and one that counted in another shift and now counts here (`from_shift_id`). The numbers above count each sale where it is now; no money moved. Empty while the shift is open, and in a tablet's own sum (it knows nothing received after the count). At most 50, the biggest `amount`, then the earliest; `moved_sales_omitted` counts the rest.
   * @maxItems 50
   */
  moved_sales?: MovedSale[];
  /**
   * Since v0.17 (#383): how many moved sales beyond the 50 listed are left out of `moved_sales`.
   * @minimum 0
   */
  moved_sales_omitted?: number;
  /** With IVA, after discounts, without tips. */
  net_sales: Centavos;
  /**
   * Since #1930 (proposed): the dishes not on the menu the shift's sales sold, printed "Fuera de menú" with name, quantity and amount. One row per name and unit price, the biggest `amount` first, then the name. At most 50; `off_menu_items_omitted` counts the rest. Their money is in `net_sales` already.
   * @maxItems 50
   */
  off_menu_items?: OffMenuItem[];
  /**
   * Since #1930: how many rows beyond the 50 listed are left out.
   * @minimum 0
   */
  off_menu_items_omitted?: number;
  /**
   * Since v0.205.0 (#1822, proposed): the location's orders open at the corte's cut (`OpenOrder`), by `opened_at` then id. At most 50, the biggest `due` kept, listed in order; `open_orders_count` counts every one.
   * @maxItems 50
   */
  open_orders?: OpenOrder[];
  /**
   * Since v0.205.0 (#1822): how many such orders, listed or not.
   * @minimum 0
   * @maximum 9999
   */
  open_orders_count?: number;
  /** Since v0.205.0 (#1822): the `due` of every such order, listed or not: what is still to charge. In no sum of the money. */
  open_orders_due?: Centavos;
  /** The float that stands (since v0.8): the resolution's, else the shift's. While the shift is held (`sync_conflict`) it is the kept one; `shift.received` has every one a device sent. */
  opening_float: Centavos;
  orders_cancelled: number;
  orders_closed: number;
  orders_reopened: number;
  /** Since TM-2278 (proposed, recommended default "salida-aviso", Retiro's rule above): the Salidas (`cash_out` movements of this shift) the corte marks, by id in their text order: on a corte whose `expected_cash` is below 0, each one whose amount, less what its corrections gave back, is at least how far it is below 0 (the drawer would not be below 0 without it), whatever its flags. Empty while `expected_cash` is 0 or more. A Salida of more than the drawer held is stored, never refused; the corte marks it under its line. Read from the documents alone, so any order of arrival ends the same. */
  over_drawer_cash_outs?: string[];
  /**
   * Since TM-2168 (proposed; #1991): the shift's closed bills that still owe (`OwingOrder`), by `closed_at` then id. Printed "Cuentas cerradas con saldo". At most 50, the biggest `due` kept, listed in order; `owing_orders_count` counts every one.
   * @maxItems 50
   */
  owing_orders?: OwingOrder[];
  /**
   * Since TM-2168: how many such bills, listed or not.
   * @minimum 0
   * @maximum 9999
   */
  owing_orders_count?: number;
  /** Since TM-2168: the `due` of every such bill, listed or not. Already in `net_sales`; in no sum of the money. */
  owing_orders_due?: Centavos;
  /**
   * Since v0.10 (review R2-M1 of #377): the payments in this shift's money that name an earlier shift of its register and were taken after that shift's close, while this one was open, by `at` (kind `paid`, `shift_id` the closed shift). Their cash went into this drawer, so they are in `by_method`, tips and the expected cash; the closed shift's `after_close` lists each too. Since v0.12 (#384) at most 50, the biggest `amount`, then the earliest; `paid_into_closed_omitted` counts the rest.
   * @maxItems 50
   */
  paid_into_closed?: AfterClose[];
  /**
   * Since v0.12 (#384): how many such payments beyond the 50 listed are left out of `paid_into_closed`. Every number above still counts them.
   * @minimum 0
   */
  paid_into_closed_omitted?: number;
  /** Since v0.9: live payments of this shift (`amount`, without tips) for orders whose sale is not in `net_sales`: closed in another shift, still open, or cancelled. In `by_method` and the expected cash. Since v0.10 a payment reversed after the shift's close counts here and in the money as live, and so does one in `paid_into_closed` (it is in this shift's drawer). */
  paid_not_in_sales?: Centavos;
  /** Since v0.205.0 (#1822, proposed): the part of `paid_not_in_sales` whose order was open at the corte's cut (`OpenOrder`): a table paid in part, by seat or ahead, in this drawer. Printed "Cobros a cuenta de mesas abiertas"; the rest of `paid_not_in_sales` is "Cobros de ventas de otros cortes". */
  paid_on_open_orders?: Centavos;
  /**
   * Since v0.53.0 (#950, proposed): the `qr` payments of the shift's money that belong to an order marked `device_qr_fact` (a device made them; section 5.10), by `created_at` then id. They are in no money above (`by_method`, `tips`, `expected_cash`, `paid_not_in_sales`, `sales_paid_elsewhere`); the sale of their order still counts. At most 50, the biggest `amount` + `tip` kept, listed in order; `qr_in_review_omitted` counts the rest.
   * @maxItems 50
   */
  qr_in_review?: QrInReview[];
  /** Since v0.53.0 (#950): the `amount` (without tips) of every payment in review, listed or not. */
  qr_in_review_amount?: Centavos;
  /**
   * Since v0.53.0 (#950): how many such payments beyond the 50 listed are left out of `qr_in_review`. `qr_in_review_amount` still counts them.
   * @minimum 0
   */
  qr_in_review_omitted?: number;
  /** Since v0.54.0 (#954, proposed): the tips of every payment in review, listed or not. */
  qr_in_review_tips?: Centavos;
  /**
   * Since v0.153.0 (#1686, proposed): each remake `remakes_count` counts, by `at` (then the event's id). At most 50: the biggest `waste_cost` first (none counts 0), then the earliest, listed in `at` order; `remake_items_omitted` counts the rest.
   * @maxItems 50
   */
  remake_items?: RemakeItem[];
  /**
   * Since v0.153.0 (#1686): how many remakes beyond the 50 listed are left out.
   * @minimum 0
   */
  remake_items_omitted?: number;
  /** Since v0.129.0 (#1597): the sum of their `waste_cost`: what the dishes thrown away cost at their recipe cost. */
  remakes_cost?: Centavos;
  /**
   * Since v0.129.0 (#1597, proposed): the dishes remade with "Rehacer" on the orders of this shift's sales (the `line_remade` events that name a line of their order), each once.
   * @minimum 0
   */
  remakes_count?: number;
  /**
   * Since v0.129.0 (#1597): of `remakes_count`, those with no `waste_cost` (no recipe cost, or not answered by the server yet), printed "sin costo registrado".
   * @minimum 0
   */
  remakes_without_cost?: number;
  /**
   * Since v0.153.0 (#1686, proposed): each of them, by `at` (then the payment's id). At most 50: the biggest `amount` + `tip` first, then the earliest, listed in `at` order; `reversed_payments_omitted` counts the rest.
   * @maxItems 50
   */
  reversed_payments?: ReversedPayment[];
  /** Since v0.153.0 (#1686): their `amount` (without tips), every one. */
  reversed_payments_amount?: Centavos;
  /**
   * Since v0.153.0 (#1686, proposed): the payments of this shift's drawer that were reversed, whenever (before the close they are in no money; after it they stay in it). Printed "Cobros revertidos" with their sum.
   * @minimum 0
   */
  reversed_payments_count?: number;
  /**
   * Since v0.153.0 (#1686): how many beyond the 50 listed are left out.
   * @minimum 0
   */
  reversed_payments_omitted?: number;
  /** Since v0.137.0 (#1656, proposed, recommended default "retiro-fuerte"): the cash this shift's drawer took to the safe: its `withdrawal` movements with the reason `SAFE_DROP_REASON`, whatever their flags, each less what its corrections gave back (never below 0). Already in `expected_cash`. The corte prints them apart from bank deposits and other cash outs, "Retiros a caja fuerte". */
  safe_drops?: Centavos;
  /** Since v0.137.0 (#1656, proposed): on a corte with drops to the safe, how far `expected_cash` is below 0 (0 with no drop, or when it is not below 0): more cash left the drawer than it held, by a drop of more than the drawer held or by any other cash out; it blames no one movement. A drop is stored, never refused; the corte's drops section flags this amount. Read from the documents alone, so any order of arrival ends the same. */
  safe_drops_over?: Centavos;
  /** Since v0.9: live payments of other shifts (`amount`) for the orders in `net_sales`. Not in `by_method` nor the expected cash. Since v0.10 also this shift's own live payments taken after its close that the register's next shift holds (`after_close`, `drawer_shift_id`). */
  sales_paid_elsewhere?: Centavos;
  shift: Shift;
  /** The name of every staff id in this report: who opened and who closed the shift, who recorded and who authorized each cash movement, and (since v0.17) each `moved_sales` row's `other_cashier_id`. An id the server does not know is left out. */
  staff_names: ShiftReportStaffNames;
  /**
   * Since v0.9 (#292): live payments of this location's orders of the shift's business date that name no shift of the location, by `created_at`. In no number above; every report of the location's shifts of that date lists them. Since v0.12 (#384) at most 50, the biggest (`amount` + `tip`), then the earliest; `stray_payments_omitted` counts the rest.
   * @maxItems 50
   */
  stray_payments?: StrayPayment[];
  /**
   * Since v0.12 (#384): how many stray payments beyond the 50 listed are left out of `stray_payments`. Like the listed ones, in no number. Since v0.26 (#416) `GET /v1/shifts/{id}/stray-payments` lists every one, page by page, in the order the 50 are kept, so its first page of 50 is this list.
   * @minimum 0
   */
  stray_payments_omitted?: number;
  /** Centavos, >= 0. */
  tax: Centavos;
  /** Centavos, >= 0. */
  tips: Centavos;
  /** Since TM-2298 (proposed, recommended default (blind loop r160)): the tips of this shift's money that waiters took in cash at the table (`Payment.at_table`) and keep (#1576): the sum of every `hand_ins` row's `tips`, listed or not. Printed "Propina en efectivo (se la quedó el mesero)" under the tips, before "Pagadas a meseros" and "Por pagar a meseros", so the block adds up: where every tip is a waiter's and paid out in this drawer, `tips` = this + `tips_paid_to_waiters` + `tips_owed_to_waiters`. The paper prints what is left apart (see `tips_paid_outside`; a cash tip of a counter sale stays in the drawer). */
  tips_kept_by_waiters?: Centavos;
  /**
   * Since TM-2298 (proposed, recommended default (blind loop r160)): `tips_owed_to_waiters` by waiter, one row per waiter owed more than 0, the biggest `amount` first (then the staff id as text). At most 50; `tips_owed_by_waiter_omitted` counts the rest. Empty where waiters do not collect. The close names them ("Debes $25.50 de propinas a Ana").
   * @maxItems 50
   */
  tips_owed_by_waiter?: WaiterTipsOwed[];
  /**
   * Since TM-2298: how many waiters beyond the 50 listed are left out of `tips_owed_by_waiter`. `tips_owed_to_waiters` still counts them.
   * @minimum 0
   */
  tips_owed_by_waiter_omitted?: number;
  /** Since v0.133.0 (#1632, proposed, recommended default "como-tarjeta"): where waiters collect at the table (`Location.waiters_collect`, else 0), the tips of this shift's money (`by_method`'s payments) the drawer owes a waiter and no standing payout of any drawer paid: card tips (#1576), and cash tips taken into the drawer (not `Payment.at_table`) on a table by someone other than the waiter who held the table when it was paid (`tip_payout.owed_by_drawer`; since v0.158.0, #1693, the table the order had when it was paid, by its `table_changed` events, not `Order.table_id`). Printed "Por pagar a meseros" under the tips. A cash one is still in `expected_cash` (the cash is in the drawer until it is paid out). Since v0.161.0 (#1708, proposed, recommended default "spei-caja"): transfer, voucher and `other` tips too, as card tips (the restaurant holds that money; the drawer pays the waiter in cash); a `qr` tip is not owed. */
  tips_owed_to_waiters?: Centavos;
  /** Since TM-2298 (proposed, skeptic review round 1): of `tips_paid_to_waiters`, what this drawer's payouts paid of tips that are not in `tips` (each tip paid by the earliest standing payout of any drawer that pays it, `tip_payout.tips_paid_of`): tips of another shift's money, or of a payment reversed before this close; and what a payout paid beyond the tips it pays when it names a payment the server does not hold for this corte (another shift's, unpriced). Printed under the tips, taken off, as "Fuera de este corte" "(otro turno o revertidas)". */
  tips_paid_outside?: Centavos;
  /** Since v0.136.0 (#1592, proposed, recommended default "pagada-sin-ganar"): the tips of this shift's payments (those whose drawer is this shift's) that a standing payout of any drawer paid to the waiter and that were reversed or refunded since, whichever arrived first: paid, but no longer earned. Never owed again and never taken back by itself; a manager decides. Every one, not only those the list below keeps. Printed "Pagadas y revertidas" under the tips, each by waiter and folio. */
  tips_paid_reversed?: Centavos;
  /**
   * Since v0.136.0 (#1592): each tip in `tips_paid_reversed`, by `reversed_at` (then the payment's id). At most 50: the biggest `tips` are kept, listed in that order; `tips_paid_reversed_omitted` counts the rest.
   * @maxItems 50
   */
  tips_paid_reversed_items?: TipPaidReversed[];
  /**
   * Since v0.136.0 (#1592): how many tips beyond the 50 listed are left out of `tips_paid_reversed_items`. `tips_paid_reversed` still counts them.
   * @minimum 0
   */
  tips_paid_reversed_omitted?: number;
  /** Since v0.133.0 (#1632, proposed): the `tip_payout` movements of this shift (`cash_movements`), whatever their flags: the tips this drawer paid out to waiters (#1576, #1632), printed "Pagadas a meseros" under the tips. Already in `expected_cash`. */
  tips_paid_to_waiters?: Centavos;
  /** Since TM-2298 (proposed, skeptic review round 2): of `tips_paid_to_waiters`, what this drawer's payouts paid that pays no tip at all: a payout to a waiter who did not earn the tips it names (`tip_not_theirs`), one held as not a cashier's, a second payout of tips already paid (`duplicate_hand_in`), or what a payout paid beyond the tips it pays, all of whose payments the server holds. Printed under the tips, taken off, as "Pagadas sin propina" "(revisa el pago a mesero)". With `tips_paid_outside` the tip block adds up; what is left is "Otras". */
  tips_paid_unmatched?: Centavos;
  /**
   * Since v0.153.0 (#1686, proposed): each void `voids_count` counts, with the dish, the reason, who took it off and who allowed it, by `at` (then the line's id). At most 50: the biggest `amount` first, then the earliest, listed in `at` order; `void_items_omitted` counts the rest.
   * @maxItems 50
   */
  void_items?: VoidItem[];
  /**
   * Since v0.153.0 (#1686): how many voids beyond the 50 listed are left out.
   * @minimum 0
   */
  void_items_omitted?: number;
  /** Centavos, >= 0. */
  voids_amount: Centavos;
  voids_count: number;
  /**
   * Since TM-1994: each walkout in `walkouts_amount`, by `at` (then the event's id). At most 50: the biggest `amount` are kept, listed in that order; `walkout_items_omitted` counts the rest.
   * @maxItems 50
   */
  walkout_items?: Walkout[];
  /**
   * Since TM-1994: how many walkouts beyond the 50 listed are left out.
   * @minimum 0
   */
  walkout_items_omitted?: number;
  /** Since TM-1994: what those bills still owe: left out of `net_sales` (and its share of IVA out of `tax`), in no money. Printed "Se fueron sin pagar: N · $X". Never charged to the waiter. */
  walkouts_amount?: Centavos;
  /**
   * Since TM-1994 (#1994, proposed, recommended default "fuga-gerente"): the closed bills whose sale is this shift's with a counted walkout (`walked_out`, `tamal_pos_core.walkout`). They are in `orders_closed` too.
   * @minimum 0
   */
  walkouts_count?: number;
}

export interface StaffCreate {
  /**
   * @minLength 1
   * @maxLength 120
   */
  display_name: string;
  /** @minItems 1 */
  location_ids: string[];
  pin?: string | null;
  role: Role;
}

/**
 * What the server gives for a PIN session it verified: a short-lived token for the
 * operations outside `/v1/pos/*` that this person may call.
 */
export interface StaffSession {
  expires_at: string;
  permissions: Permission[];
  session_id: string;
  staff_id: string;
  /** Bearer token, used where `userAuth` is asked for. */
  token: string;
}

/**
 * Since v0.169.0 (#1736, proposed, recommended default "caja-con-fondo"): a person who
 * typed their PIN on a device of the location during its business day (a PIN session, the
 * POS's sign-in). Names a person, never money.
 */
export interface StaffToday {
  /**
   * @minLength 1
   * @maxLength 120
   */
  display_name: string;
  role: Role;
  /** Their first PIN session of the business day, by the device's clock. */
  since: string;
  staff_id: string;
}

/**
 * Since v0.169.0 (#1736, proposed, "caja-con-fondo"): who works today at a location (a
 * manager's "Hoy trabajan" on Caja), the first in first; a tie by name, then id.
 */
export interface StaffTodayList {
  /** The location's business day now (its time zone and `business_day_cutoff`). */
  business_date: string;
  /** @maxItems 500 */
  items: StaffToday[];
  location_id: string;
}

export interface StaffUpdate {
  display_name?: string | null;
  is_active?: boolean | null;
  location_ids?: string[] | null;
  role?: Role | null;
  version?: number | null;
}

export interface StationCreate {
  kind?: StationKind;
  location_id: string;
  /**
   * @minLength 1
   * @maxLength 120
   */
  name: string;
}

export interface StationUpdate {
  is_active?: boolean | null;
  kind?: StationKind | null;
  name?: string | null;
  /** TM-2116: "Recibe en pantalla" on or off. */
  receives_on_screen?: boolean | null;
  version?: number | null;
}

export interface StorageAreaCreate {
  kind?: StorageAreaKind;
  location_id: string;
  /**
   * @minLength 1
   * @maxLength 120
   */
  name: string;
  sort_order?: number;
}

export interface StorageAreaUpdate {
  is_active?: boolean | null;
  kind?: StorageAreaKind | null;
  name?: string | null;
  sort_order?: number | null;
  version?: number | null;
}

export interface StoredFile {
  created_at: string;
  id: string;
  mime: string;
  purpose: FilePurpose;
  sha256: string;
  size_bytes: number;
  /** Short-lived signed link to download it. */
  url?: string | null;
}

export interface SupplierCreate {
  contact_name?: string | null;
  /**
   * @items.minimum 1
   * @items.maximum 7
   */
  delivery_days?: number[];
  kind?: SupplierKind;
  /**
   * @minLength 1
   * @maxLength 120
   */
  name: string;
  notes?: string | null;
  phone?: string | null;
  rfc?: string | null;
}

export interface SupplierUpdate {
  contact_name?: string | null;
  delivery_days?: number[] | null;
  is_active?: boolean | null;
  kind?: SupplierKind | null;
  name?: string | null;
  notes?: string | null;
  phone?: string | null;
  rfc?: string | null;
  version?: number | null;
}

export interface TableCreate {
  area_id: string;
  /**
   * @minLength 1
   * @maxLength 20
   */
  label: string;
  seats?: number | null;
  sort_order?: number;
}

/**
 * Which fact of the table a request changes.
 */
export type TableMarkKind = 'hold' | 'out_of_service';
/**
 * One change of one fact of one table of the device's location.
 */
export interface TableMarkRequest {
  /** When the person tapped, by the device's estimate of the server's clock: the fact's own clock. More than 5 minutes ahead of the server's clock: `422`. */
  changed_at: string;
  /** Only with `kind: hold` and `on: true`: "21:00", or null for no hour. */
  held_for?: string | null;
  kind: TableMarkKind;
  /** Only with `kind: hold` and `on: true`: a short name (at most 24 characters once trimmed), or null. */
  name?: string | null;
  /** hold: true Apartada, false Quitar apartado. out_of_service: true Fuera de servicio, false Volver a servicio. */
  on: boolean;
  /** The PIN session of the person at the screen, on this device. Its `flags` are ignored. */
  pin_session: PinSession;
}

/**
 * What the server holds for the table after the request, which may not be what it asked
 * for: a change with a later clock already stood.
 */
export interface TableMarks {
  /** True: this request's change is the one that stands. False: a later change of the same fact stands; the tablet shows what this answer holds. */
  applied: boolean;
  hold: TableHold | null;
  service: TableService | null;
  table_id: string;
}

/**
 * A table's new token, shown once: the server keeps only its hash. Creating one ends the
 * table's earlier token at once (a rotation).
 */
export interface TablePayToken {
  created_at: string;
  table_id: string;
  /**
   * 128 random bits in base64url without padding (22 characters). The server keeps only its SHA-256.
   * @pattern ^[A-Za-z0-9_-]{21}[AQgw]$
   */
  token: string;
  /**
   * What the QR holds: `https://tamal.app/m#<token>`.
   * @maxLength 2048
   * @pattern ^https://[^\s]+$
   */
  url: string;
}

export interface TableUpdate {
  area_id?: string | null;
  is_active?: boolean | null;
  label?: string | null;
  seats?: number | null;
  sort_order?: number | null;
  version?: number | null;
}

/**
 * One paired device of the location (an un-paired one is left out).
 */
export interface TabletStatus {
  /** The server heard from it within `connected_within_seconds` of `server_time`, by the server's clock (never the tablet's). */
  connected: boolean;
  /** When the server last heard from it (written at most once a minute); null when never since it was paired. */
  last_seen_at: string | null;
  /**
   * @minLength 1
   * @maxLength 120
   */
  name: string;
  /** The device the caller's PIN session's token was given through; always false for an account. */
  this_device: boolean;
  /** What its latest pull said it had not sent yet (`outbox_count`); null when the server does not know: no pull said it since the pairing or since its last push. */
  unsent: number | null;
}

/**
 * The location's paired devices, by name.
 */
export interface TabletStatusList {
  /**
   * How recent `last_seen_at` must be for `connected`.
   * @minimum 1
   */
  connected_within_seconds: number;
  /** @maxItems 100 */
  items: TabletStatus[];
  location_id: string;
  /** The server's clock when it answered. */
  server_time: string;
}

export interface TenantSettings {
  /** What the bank keeps of each card payment. */
  card_fee_pct: DecimalString;
  cash_movement_reasons: ReasonOption[];
  chart_colors: ChartColors;
  currency?: 'MXN';
  /** IVA applied to new menu items. */
  default_tax_rate: DecimalString;
  discount_reasons: ReasonOption[];
  prices_include_tax?: true;
  /** Percent points as a decimal string: '34.1' means 34.1 %. */
  target_food_cost_pct: DecimalString;
  tip_presets_pct: DecimalString[];
  /** Default tolerance of a count difference. */
  variance_tolerance_pct: DecimalString;
  version: number;
  void_reasons: ReasonOption[];
  waste_reasons: ReasonOption[];
}

export interface TenantSettingsUpdate {
  card_fee_pct?: DecimalString | null;
  cash_movement_reasons?: ReasonOption[] | null;
  /** All six concepts: it replaces the saved ones. */
  chart_colors?: ChartColors | null;
  /** IVA 16 % ('0.16') or the border zone's 8 % ('0.08') only. */
  default_tax_rate?: DecimalString | null;
  discount_reasons?: ReasonOption[] | null;
  target_food_cost_pct?: DecimalString | null;
  tip_presets_pct?: DecimalString[] | null;
  variance_tolerance_pct?: DecimalString | null;
  /** Send it to get a 409 instead of overwriting. */
  version?: number | null;
  void_reasons?: ReasonOption[] | null;
  waste_reasons?: ReasonOption[] | null;
}

export interface VarianceGroup {
  /** Integer centavos (MXN). */
  difference_value: Centavos;
  name: string;
  /** Integer centavos (MXN). */
  over_tolerance_value: Centavos;
  storage_area_id: string | null;
}

export interface VarianceLine {
  base_unit: BaseUnit;
  /** Quantity as a decimal string, up to 6 decimals. */
  counted_qty: DecimalString;
  /** counted - expected. Negative = missing. */
  difference_qty: DecimalString;
  difference_value?: Centavos | null;
  /** Quantity as a decimal string, up to 6 decimals. */
  expected_qty: DecimalString;
  ingredient_id: string;
  name: string;
  over_tolerance: boolean;
  storage_area_id?: string | null;
  /** Percent points as a decimal string: '34.1' means 34.1 %. */
  tolerance_pct: DecimalString;
  unit_cost?: DecimalString | null;
  /** Waste recorded since the last count (already explained). */
  waste_qty: DecimalString;
}

/**
 * Theoretical versus real for one closed count.
 */
export interface Variance {
  by_area: VarianceGroup[];
  closed_at: string;
  count_id: string;
  /** Integer centavos (MXN). */
  counted_value: Centavos;
  /** Integer centavos (MXN). */
  difference_value: Centavos;
  /** Integer centavos (MXN). */
  expected_value: Centavos;
  lines: VarianceLine[];
  location_id: string;
  /** Only the differences beyond tolerance. */
  over_tolerance_value: Centavos;
}

/**
 * The name of each person `items` names (`by`, `authorized_by`).
 */
export type VoidsReportStaffNames = { [key: string]: string };

/**
 * `GET /v1/reports/voids` (since #1970, proposed): every dish taken off after a
 * station got it on the bills of business days `start` to `end`, open bills too, with who took
 * it off, who allowed it and why, so a manager answers "who voided what, who approved it" after
 * the bill is paid. Worked out from the bills' set-once voids (`tamal_pos_core.day_voids`).
 */
export interface VoidsReport {
  /** What they were worth (the gross), capped. */
  amount: Centavos;
  /**
   * Every void of the days, listed or not.
   * @minimum 0
   * @maximum 9999
   */
  count: number;
  end: string;
  /** Oldest first, at most 200: the most recent are kept. */
  items: DayVoid[];
  /**
   * The voids left out of `items`.
   * @minimum 0
   * @maximum 9999
   */
  items_omitted: number;
  location_id: string;
  /** The name of each person `items` names (`by`, `authorized_by`). */
  staff_names: VoidsReportStaffNames;
  start: string;
}

export interface WasteCreate {
  /** Client-generated, so a retry is not a duplicate. */
  id?: string | null;
  location_id: string;
  note?: string | null;
  occurred_at?: string | null;
  photo_file_id?: string | null;
  /** Quantity as a decimal string, up to 6 decimals. */
  qty: DecimalString;
  /**
   * @minLength 1
   * @maxLength 60
   * @pattern ^[a-z0-9_]+$
   */
  reason_code: string;
  subject_id: string;
  subject_kind: WasteSubjectKind;
  /** For a dish: 'pza' (portions). */
  unit: string;
}

export type ListAlertsParams = {
  /** None = every location you can see. */
  location_id?: string | null;
  status?: AlertStatus | null;
  kind?: AlertKind | null;
  /**
   * @minimum 1
   * @maximum 200
   */
  limit?: number;
  /** `next_cursor` of the previous page. */
  cursor?: string | null;
};

export type ListClosedShiftsParams = {
  location_id?: string | null;
  /** First business date. */
  start?: string | null;
  /** Last business date. */
  end?: string | null;
  /**
   * @minimum 1
   * @maximum 20
   */
  limit?: number;
  /** `next_cursor` of the previous page. */
  cursor?: string | null;
};

export type ListDishCostsParams = {
  /** The location to answer for. */
  location_id: string;
  category_id?: string | null;
  /** Only dishes above the target food cost. */
  over_target?: boolean | null;
  /**
   * @minimum 1
   * @maximum 200
   */
  limit?: number;
  /** `next_cursor` of the previous page. */
  cursor?: string | null;
};

export type GetDishCostParams = {
  /** The location to answer for. */
  location_id: string;
  /** None = today. */
  as_of?: string | null;
};

export type ListDevicesParams = {
  location_id?: string | null;
  /** `true`: leave out un-paired devices (`revoked_at` set) (#653). */
  active?: boolean;
  /**
   * @minimum 1
   * @maximum 200
   */
  limit?: number;
  /** `next_cursor` of the previous page. */
  cursor?: string | null;
};

export type ListFacturaRequestsParams = {
  /**
   * @minimum 1
   * @maximum 200
   */
  limit?: number;
  /** `next_cursor` of the previous page. */
  cursor?: string | null;
  location_id?: string | null;
  status?: FacturaStatus;
};

export type ListCardTerminalsParams = {
  /** Also return ended ones. */
  include_inactive?: boolean;
  location_id?: string | null;
  /**
   * @minimum 1
   * @maximum 200
   */
  limit?: number;
  /** `next_cursor` of the previous page. */
  cursor?: string | null;
};

export type CreateCardTerminalHeaders = {
  /** Send the same key when you retry a create; the first answer is replayed. */
  'idempotency-key'?: string | null;
};

export type ListExpenseCategoriesParams = {
  /**
   * @minimum 1
   * @maximum 200
   */
  limit?: number;
  /** `next_cursor` of the previous page. */
  cursor?: string | null;
  /** Also return archived rows. */
  include_inactive?: boolean;
};

export type CreateExpenseCategoryHeaders = {
  /** Send the same key when you retry a create; the first answer is replayed. */
  'idempotency-key'?: string | null;
};

export type ListExpensesParams = {
  /** Also return archived rows. */
  include_inactive?: boolean;
  location_id?: string | null;
  /** First business date, inclusive. */
  start?: string | null;
  /** Last business date, inclusive. */
  end?: string | null;
  category_id?: string | null;
  /**
   * @minimum 1
   * @maximum 200
   */
  limit?: number;
  /** `next_cursor` of the previous page. */
  cursor?: string | null;
};

export type CreateExpenseHeaders = {
  /** Send the same key when you retry a create; the first answer is replayed. */
  'idempotency-key'?: string | null;
};

export type GetIncomeStatementParams = {
  /** First business date, inclusive. */
  start: string;
  /** Last business date, inclusive. */
  end: string;
  /** None = every location you can see. */
  location_id?: string | null;
  granularity?: Granularity;
};

export type ListPayrollEntriesParams = {
  /** Also return archived rows. */
  include_inactive?: boolean;
  location_id?: string | null;
  /** Entries that end on or after it. */
  start?: string | null;
  /** Entries that start on or before it. */
  end?: string | null;
  /**
   * @minimum 1
   * @maximum 200
   */
  limit?: number;
  /** `next_cursor` of the previous page. */
  cursor?: string | null;
};

export type CreatePayrollEntryHeaders = {
  /** Send the same key when you retry a create; the first answer is replayed. */
  'idempotency-key'?: string | null;
};

export type ListRecurringExpensesParams = {
  /** Also return archived rows. */
  include_inactive?: boolean;
  location_id?: string | null;
  /** Running on this date. */
  active_on?: string | null;
  /**
   * @minimum 1
   * @maximum 200
   */
  limit?: number;
  /** `next_cursor` of the previous page. */
  cursor?: string | null;
};

export type CreateRecurringExpenseHeaders = {
  /** Send the same key when you retry a create; the first answer is replayed. */
  'idempotency-key'?: string | null;
};

export type ListSalesGoalsParams = {
  /** None = every location you can see. */
  location_id?: string | null;
  /**
   * @minimum 1
   * @maximum 200
   */
  limit?: number;
  /** `next_cursor` of the previous page. */
  cursor?: string | null;
};

export type ListAreasParams = {
  /**
   * @minimum 1
   * @maximum 200
   */
  limit?: number;
  /** `next_cursor` of the previous page. */
  cursor?: string | null;
  /** Also return archived rows. */
  include_inactive?: boolean;
};

export type CreateAreaHeaders = {
  /** Send the same key when you retry a create; the first answer is replayed. */
  'idempotency-key'?: string | null;
};

export type ListTablesParams = {
  /**
   * @minimum 1
   * @maximum 200
   */
  limit?: number;
  /** `next_cursor` of the previous page. */
  cursor?: string | null;
  /** Also return archived rows. */
  include_inactive?: boolean;
};

export type CreateTableHeaders = {
  /** Send the same key when you retry a create; the first answer is replayed. */
  'idempotency-key'?: string | null;
};

export type ListIngredientsParams = {
  /**
   * @minimum 1
   * @maximum 200
   */
  limit?: number;
  /** `next_cursor` of the previous page. */
  cursor?: string | null;
  /** Also return archived rows. */
  include_inactive?: boolean;
};

export type CreateIngredientHeaders = {
  /** Send the same key when you retry a create; the first answer is replayed. */
  'idempotency-key'?: string | null;
};

export type CreateImportHeaders = {
  /** Send the same key when you retry a create; the first answer is replayed. */
  'idempotency-key'?: string | null;
};

export type GetIngredientPriceHistoryParams = {
  /**
   * @minimum 1
   * @maximum 200
   */
  limit?: number;
  /** `next_cursor` of the previous page. */
  cursor?: string | null;
};

export type CreateStockAdjustmentHeaders = {
  /** Send the same key when you retry a create; the first answer is replayed. */
  'idempotency-key'?: string | null;
};

export type ListCountsParams = {
  /** The location to answer for. */
  location_id: string;
  status?: CountStatus | null;
  /**
   * @minimum 1
   * @maximum 200
   */
  limit?: number;
  /** `next_cursor` of the previous page. */
  cursor?: string | null;
};

export type StartCountHeaders = {
  /** Send the same key when you retry a create; the first answer is replayed. */
  'idempotency-key'?: string | null;
};

export type ListStockMovementsParams = {
  /** The location to answer for. */
  location_id: string;
  ingredient_id?: string | null;
  kind?: MovementKind | null;
  start?: string | null;
  end?: string | null;
  /** The last to happen first. By default, as they were written. */
  newest_first?: boolean;
  /**
   * @minimum 1
   * @maximum 200
   */
  limit?: number;
  /** `next_cursor` of the previous page. */
  cursor?: string | null;
};

export type ListProductionBatchesParams = {
  /** The location to answer for. */
  location_id: string;
  /**
   * @minimum 1
   * @maximum 200
   */
  limit?: number;
  /** `next_cursor` of the previous page. */
  cursor?: string | null;
};

export type CreateProductionBatchHeaders = {
  /** Send the same key when you retry a create; the first answer is replayed. */
  'idempotency-key'?: string | null;
};

export type CreateQuickCountHeaders = {
  /** Send the same key when you retry a create; the first answer is replayed. */
  'idempotency-key'?: string | null;
};

export type CreateReceiptHeaders = {
  /** Send the same key when you retry a create; the first answer is replayed. */
  'idempotency-key'?: string | null;
};

export type ListStockParams = {
  /** The location to answer for. */
  location_id: string;
  storage_area_id?: string | null;
  status?: StockStatus | null;
  /**
   * @minimum 1
   * @maximum 200
   */
  limit?: number;
  /** `next_cursor` of the previous page. */
  cursor?: string | null;
};

export type ListWasteParams = {
  /** The location to answer for. */
  location_id: string;
  start?: string | null;
  end?: string | null;
  /**
   * @minimum 1
   * @maximum 200
   */
  limit?: number;
  /** `next_cursor` of the previous page. */
  cursor?: string | null;
};

export type CreateWasteHeaders = {
  /** Send the same key when you retry a create; the first answer is replayed. */
  'idempotency-key'?: string | null;
};

export type ListLocationsParams = {
  /**
   * @minimum 1
   * @maximum 200
   */
  limit?: number;
  /** `next_cursor` of the previous page. */
  cursor?: string | null;
  /** Also return archived rows. */
  include_inactive?: boolean;
};

export type CreateLocationHeaders = {
  /** Send the same key when you retry a create; the first answer is replayed. */
  'idempotency-key'?: string | null;
};

export type ListTablePayTokensParams = {
  /**
   * @minimum 1
   * @maximum 200
   */
  limit?: number;
  /** `next_cursor` of the previous page. */
  cursor?: string | null;
};

export type CreateTablePayTokenHeaders = {
  /** Send the same key when you retry a create; the first answer is replayed. */
  'idempotency-key'?: string | null;
};

export type ListMenuCategoriesParams = {
  /**
   * @minimum 1
   * @maximum 200
   */
  limit?: number;
  /** `next_cursor` of the previous page. */
  cursor?: string | null;
  /** Also return archived rows. */
  include_inactive?: boolean;
};

export type CreateMenuCategoryHeaders = {
  /** Send the same key when you retry a create; the first answer is replayed. */
  'idempotency-key'?: string | null;
};

export type ListMenuItemsParams = {
  location_id?: string | null;
  category_id?: string | null;
  /** Search by name. */
  q?: string | null;
  include_inactive?: boolean;
  /**
   * @minimum 1
   * @maximum 200
   */
  limit?: number;
  /** `next_cursor` of the previous page. */
  cursor?: string | null;
};

export type CreateMenuItemHeaders = {
  /** Send the same key when you retry a create; the first answer is replayed. */
  'idempotency-key'?: string | null;
};

export type GetMenuItemParams = {
  location_id?: string | null;
};

export type ListModifierGroupsParams = {
  include_inactive?: boolean;
  /**
   * @minimum 1
   * @maximum 200
   */
  limit?: number;
  /** `next_cursor` of the previous page. */
  cursor?: string | null;
};

export type CreateModifierGroupHeaders = {
  /** Send the same key when you retry a create; the first answer is replayed. */
  'idempotency-key'?: string | null;
};

export type ListOrdersParams = {
  location_id?: string | null;
  /** First business date. */
  start?: string | null;
  /** Last business date. */
  end?: string | null;
  status?: OrderStatus | null;
  staff_id?: string | null;
  /** Only orders with sync flags. */
  flagged?: boolean | null;
  /** Only orders at this table (since v0.9). */
  table_id?: string | null;
  /**
   * @minimum 1
   * @maximum 200
   */
  limit?: number;
  /** `next_cursor` of the previous page. */
  cursor?: string | null;
};

export type RefundQrPaymentHeaders = {
  /** Send the same key when you retry a create; the first answer is replayed. */
  'idempotency-key'?: string | null;
};

export type GetPosSnapshotParams = {
  location_id: string;
};

export type PullPosChangesParams = {
  location_id: string;
  /** From the snapshot or from the last pull. */
  cursor: string;
  /**
   * The most changes one page may carry.
   * @minimum 1
   * @maximum 500
   */
  limit?: number;
  /** Documents waiting in the device's outbox. */
  outbox_count?: number | null;
  /** When the oldest of them was made; null or absent when none waits. */
  outbox_oldest_at?: string | null;
  /** TM-2116: the station whose Cocina screen this device shows now; absent when it shows none. The server notes its own clock for that station (`station_screens`). */
  screen_station_id?: string | null;
};

export type PushPosChangesHeaders = {
  /** One key for one set of documents: send the same key every time you try to push the same documents. It stands for the documents, not for the bytes: `sent_at` changes on every try and is not compared. */
  'idempotency-key'?: string | null;
};

export type ListPurchaseOrdersParams = {
  /** None = every location you can see. */
  location_id?: string | null;
  status?: PurchaseOrderStatus | null;
  supplier_id?: string | null;
  /**
   * @minimum 1
   * @maximum 200
   */
  limit?: number;
  /** `next_cursor` of the previous page. */
  cursor?: string | null;
};

export type CreatePurchaseOrderHeaders = {
  /** Send the same key when you retry a create; the first answer is replayed. */
  'idempotency-key'?: string | null;
};

export type ReceivePurchaseOrderHeaders = {
  /** Send the same key when you retry a create; the first answer is replayed. */
  'idempotency-key'?: string | null;
};

export type ListPurchasesParams = {
  /** None = every location you can see. */
  location_id?: string | null;
  status?: PurchaseStatus | null;
  supplier_id?: string | null;
  /** An invoice: only what was typed by hand of an order, still stands, and may be its goods. Of its location, and of its supplier or of an order that names none. */
  deliveries_for?: string | null;
  start?: string | null;
  end?: string | null;
  /**
   * @minimum 1
   * @maximum 200
   */
  limit?: number;
  /** `next_cursor` of the previous page. */
  cursor?: string | null;
};

export type CreatePurchaseHeaders = {
  /** Send the same key when you retry a create; the first answer is replayed. */
  'idempotency-key'?: string | null;
};

export type GetReorderSuggestionsParams = {
  /** The location to answer for. */
  location_id: string;
};

export type ListRecipesParams = {
  target_kind?: RecipeTargetKind | null;
  target_id?: string | null;
  /** The version in effect that day. None = today. */
  as_of?: string | null;
  /**
   * @minimum 1
   * @maximum 200
   */
  limit?: number;
  /** `next_cursor` of the previous page. */
  cursor?: string | null;
};

export type UpsertRecipeHeaders = {
  /** Send the same key when you retry a create; the first answer is replayed. */
  'idempotency-key'?: string | null;
};

export type GetDashboardParams = {
  /** First business date, inclusive. */
  start: string;
  /** Last business date, inclusive. */
  end: string;
  /** None = every location you can see. */
  location_id?: string | null;
};

export type GetLossesParams = {
  /** First business date, inclusive. */
  start: string;
  /** Last business date, inclusive. */
  end: string;
  /** None = every location you can see. */
  location_id?: string | null;
};

export type GetSalesReportParams = {
  group_by: SalesGroupBy;
  /** First business date, inclusive. Left out with `end`: today. */
  start?: string | null;
  /** Last business date, inclusive. Left out with `start`: today. */
  end?: string | null;
  /** None = every location you can see. */
  location_id?: string | null;
  /** For item, report refunds on their business date separately from sales. Default keeps the tablet ranking. Other groupings ignore this flag. */
  item_refunds_by_date?: boolean;
};

export type GetVoidsReportParams = {
  /** First business date, inclusive. Left out with `end`: today. */
  start?: string | null;
  /** Last business date, inclusive. Left out with `start`: today. */
  end?: string | null;
  /** None = every location you can see. */
  location_id?: string | null;
};

export type ListSalesReviewParams = {
  /** Omit for every location the caller sees. */
  location_id?: string | null;
  /** First business date. */
  start?: string | null;
  /** Last business date. */
  end?: string | null;
  /** Also list POS sales from before the Tamal start date. */
  include_before_cutover?: boolean;
  /**
   * @minimum 1
   * @maximum 200
   */
  limit?: number;
  /** `next_cursor` of the previous page. */
  cursor?: string | null;
};

export type AcknowledgeSalesReviewHeaders = {
  /** Send the same key when you retry a create; the first answer is replayed. */
  'idempotency-key'?: string | null;
};

export type ClearHeldSaleHeaders = {
  /** Send the same key when you retry a create; the first answer is replayed. */
  'idempotency-key'?: string | null;
};

export type ListShiftsParams = {
  location_id?: string | null;
  start?: string | null;
  end?: string | null;
  status?: ShiftStatus | null;
  /**
   * @minimum 1
   * @maximum 200
   */
  limit?: number;
  /** `next_cursor` of the previous page. */
  cursor?: string | null;
};

export type ListStrayPaymentsParams = {
  /**
   * @minimum 1
   * @maximum 200
   */
  limit?: number;
  /** `next_cursor` of the previous page. */
  cursor?: string | null;
};

export type ListStaffParams = {
  /**
   * @minimum 1
   * @maximum 200
   */
  limit?: number;
  /** `next_cursor` of the previous page. */
  cursor?: string | null;
  /** Also return archived rows. */
  include_inactive?: boolean;
};

export type CreateStaffMemberHeaders = {
  /** Send the same key when you retry a create; the first answer is replayed. */
  'idempotency-key'?: string | null;
};

export type ListStationsParams = {
  /**
   * @minimum 1
   * @maximum 200
   */
  limit?: number;
  /** `next_cursor` of the previous page. */
  cursor?: string | null;
  /** Also return archived rows. */
  include_inactive?: boolean;
};

export type CreateStationHeaders = {
  /** Send the same key when you retry a create; the first answer is replayed. */
  'idempotency-key'?: string | null;
};

export type ListStorageAreasParams = {
  /**
   * @minimum 1
   * @maximum 200
   */
  limit?: number;
  /** `next_cursor` of the previous page. */
  cursor?: string | null;
  /** Also return archived rows. */
  include_inactive?: boolean;
};

export type CreateStorageAreaHeaders = {
  /** Send the same key when you retry a create; the first answer is replayed. */
  'idempotency-key'?: string | null;
};

export type ListSuppliersParams = {
  /**
   * @minimum 1
   * @maximum 200
   */
  limit?: number;
  /** `next_cursor` of the previous page. */
  cursor?: string | null;
  /** Also return archived rows. */
  include_inactive?: boolean;
};

export type CreateSupplierHeaders = {
  /** Send the same key when you retry a create; the first answer is replayed. */
  'idempotency-key'?: string | null;
};
