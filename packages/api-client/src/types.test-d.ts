import { describe, expectTypeOf, it } from 'vitest';
import {
  type ApiClient,
  type ApiError,
  type Centavos,
  centavos,
  type CashMovement,
  type DecimalString,
  decimal,
  type ErrorCode,
  type IdempotentOperation,
  type Ingredient,
  type Location,
  type Me,
  type MenuItem,
  type MenuItemCreate,
  type OperationName,
  type Order,
  type OrderEventKind,
  type OrderLine,
  type OrderSummary,
  type PagedOperation,
  type Permission,
  PERMISSIONS,
  type PosSnapshot,
  type PosStaff,
  type PullResponse,
  type PushResponse,
  type Role,
  ROLE_PERMISSIONS,
  ROLES,
  type ShiftReport,
  type Totals,
} from './index';

/**
 * Tests of the types themselves. `tsc` runs them (`pnpm typecheck`): a wrong `expectTypeOf`, or
 * a `@ts-expect-error` over code that compiles, is a type error. Nothing here is executed,
 * which is why the file is named `.test-d.ts`: Vitest leaves those to the compiler.
 */

declare const api: ApiClient;
declare const newItem: MenuItemCreate;

describe('money and decimals', () => {
  it('types every amount as centavos', () => {
    expectTypeOf<MenuItem['price']>().toEqualTypeOf<Centavos>();
    expectTypeOf<OrderLine['unit_price']>().toEqualTypeOf<Centavos>();
    expectTypeOf<Totals['total']>().toEqualTypeOf<Centavos>();
    expectTypeOf<Totals['due']>().toEqualTypeOf<Centavos>();
    expectTypeOf<CashMovement['amount']>().toEqualTypeOf<Centavos>();
  });

  it('types quantities, unit prices, percentages and rates as decimal strings', () => {
    expectTypeOf<OrderLine['qty']>().toEqualTypeOf<DecimalString>();
    expectTypeOf<OrderLine['tax_rate']>().toEqualTypeOf<DecimalString>();
    expectTypeOf<MenuItem['tax_rate']>().toEqualTypeOf<DecimalString>();
    expectTypeOf<Ingredient['yield_pct']>().toEqualTypeOf<DecimalString>();
  });

  it('reads money as a number and a decimal as a string', () => {
    expectTypeOf<Centavos>().toExtend<number>();
    expectTypeOf<DecimalString>().toExtend<string>();
  });

  it('refuses a plain number as money and a plain string as a decimal', () => {
    expectTypeOf<number>().not.toExtend<Centavos>();
    expectTypeOf<string>().not.toExtend<DecimalString>();
    expectTypeOf<Centavos>().not.toExtend<DecimalString>();

    // @ts-expect-error 28 could be pesos: say centavos(2800)
    newItem.price = 28;
    // @ts-expect-error 0.16 went through a float: say decimal('0.16')
    newItem.tax_rate = 0.16;
    // @ts-expect-error any text is not a decimal: say decimal('0.16')
    newItem.tax_rate = '0.16';
    // @ts-expect-error a rate is not money
    newItem.price = decimal('0.16');
    newItem.price = centavos(2800);
    newItem.tax_rate = decimal('0.16');
  });

  it('makes them with centavos() and decimal()', () => {
    expectTypeOf(centavos).returns.toEqualTypeOf<Centavos>();
    expectTypeOf(decimal).returns.toEqualTypeOf<DecimalString>();
    expectTypeOf(decimal).parameter(0).toEqualTypeOf<string>();
  });
});

describe('the shapes the app is built on', () => {
  it('knows who is logged in', () => {
    expectTypeOf<Me['role']>().toEqualTypeOf<Role>();
    expectTypeOf<Me['permissions']>().toEqualTypeOf<Permission[]>();
    expectTypeOf<PosStaff['permissions']>().toEqualTypeOf<Permission[]>();
  });

  it('keeps the enums as closed lists', () => {
    expectTypeOf<Order['status']>().toEqualTypeOf<'open' | 'closed' | 'cancelled'>();
    expectTypeOf<'owner'>().toExtend<Role>();
    expectTypeOf<'chef'>().not.toExtend<Role>();
    expectTypeOf<'pos.sell'>().toExtend<Permission>();
  });

  it('has the snapshot a device stores', () => {
    expectTypeOf<PosSnapshot['menu_items']>().toEqualTypeOf<MenuItem[]>();
    expectTypeOf<PosSnapshot['open_orders']>().toEqualTypeOf<Order[]>();
    expectTypeOf<PosSnapshot['cursor']>().toBeString();
    // What an open shift is made of travels with it (contract 0.3).
    expectTypeOf<PosSnapshot['shift_orders']>().toEqualTypeOf<Order[]>();
    expectTypeOf<PosSnapshot['cash_movements']>().toEqualTypeOf<CashMovement[]>();
  });

  it('gives no cursor with a push: only a snapshot and a pull move a device', () => {
    expectTypeOf<PushResponse>().not.toHaveProperty('cursor');
    expectTypeOf<PullResponse['cursor']>().toBeString();
    expectTypeOf<NonNullable<PullResponse['changes']['location']>>().toEqualTypeOf<Location>();
  });

  it('carries what a ticket prints', () => {
    expectTypeOf<Order['totals']['gross']>().toEqualTypeOf<Centavos>();
    expectTypeOf<'print_failed' | 'print_rerouted' | 'reprinted'>().toExtend<OrderEventKind>();
    expectTypeOf<ShiftReport['staff_names']>().toEqualTypeOf<Record<string, string>>();
    expectTypeOf<ShiftReport['location_name']>().toBeString();
  });

  it('lists every role and every permission of the contract, and no other', () => {
    expectTypeOf<(typeof ROLES)[number]>().toEqualTypeOf<Role>();
    expectTypeOf<(typeof PERMISSIONS)[number]>().toEqualTypeOf<Permission>();
    expectTypeOf<keyof typeof ROLE_PERMISSIONS>().toEqualTypeOf<Role>();
  });
});

describe('a call', () => {
  it('answers with the type of the operation', () => {
    expectTypeOf(api.call('getMe')).resolves.toEqualTypeOf<Me>();
    expectTypeOf(api.call('getMenuItem', { path: { id: 'x' } })).resolves.toEqualTypeOf<MenuItem>();
    expectTypeOf(api.call('archiveMenuItem', { path: { id: 'x' } })).resolves.toBeVoid();
    expectTypeOf(
      api.call('getPosSnapshot', { query: { location_id: 'x' } }),
    ).resolves.toEqualTypeOf<PosSnapshot>();
  });

  it('asks for what the operation needs', () => {
    // @ts-expect-error the path needs an id
    void api.call('getMenuItem');
    // @ts-expect-error a snapshot is for one location
    void api.call('getPosSnapshot');
    // @ts-expect-error a create needs its body
    void api.call('createMenuCategory', {});
    // @ts-expect-error the price is centavos, not a number
    void api.call('createMenuItem', { body: { name: 'Taco', category_id: 'c', price: 28 } });
    // @ts-expect-error not an operation of the contract
    void api.call('getEverything');
    // @ts-expect-error getMe takes no query
    void api.call('getMe', { query: { limit: 1 } });

    void api.call('createMenuItem', {
      body: { name: 'Taco', category_id: 'c', price: centavos(2800) },
    });
    void api.call('listMenuItems');
    void api.call('listMenuItems', { query: { q: 'taco', cursor: null } });
  });

  it('takes an Idempotency-Key only where the contract does', () => {
    expectTypeOf<'createMenuCategory'>().toExtend<IdempotentOperation>();
    expectTypeOf<'createExpense'>().toExtend<IdempotentOperation>();
    expectTypeOf<'getMe'>().not.toExtend<IdempotentOperation>();
    // A push takes one too since contract 0.4: the key stands for its documents.
    expectTypeOf<'pushPosChanges'>().toExtend<IdempotentOperation>();
    expectTypeOf<'pullPosChanges'>().not.toExtend<IdempotentOperation>();

    void api.call('createMenuCategory', { body: { name: 'Postres' }, idempotencyKey: 'k' });
    // @ts-expect-error a read is not retried with a key
    void api.call('getMe', { idempotencyKey: 'k' });
  });

  it('pages only through lists', () => {
    expectTypeOf<'listOrders'>().toExtend<PagedOperation>();
    expectTypeOf<'getMe'>().not.toExtend<PagedOperation>();
    expectTypeOf<'pullPosChanges'>().not.toExtend<PagedOperation>();
    expectTypeOf(api.listAll('listMenuItems')).resolves.toEqualTypeOf<MenuItem[]>();
    expectTypeOf(api.listAll('listOrders')).resolves.toEqualTypeOf<OrderSummary[]>();

    // @ts-expect-error getMe is not a list
    void api.listAll('getMe');
    // @ts-expect-error getMe is not a list
    void api.pages('getMe');
  });

  it('fails with one error, whose code is the contract’s or the client’s own', () => {
    expectTypeOf<ErrorCode>().toExtend<ApiError['code']>();
    expectTypeOf<'timeout' | 'network_error'>().toExtend<ApiError['code']>();
    expectTypeOf<ApiError['operation']>().toEqualTypeOf<OperationName>();
  });
});
