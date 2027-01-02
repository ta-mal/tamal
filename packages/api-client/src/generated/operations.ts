/**
 * Generated from packages/api-contracts/openapi/tamal.v1.json.
 * Do not edit: run `pnpm generate:api`.
 */
import type {
  AcknowledgeSalesReviewHeaders,
  AdjustmentCreate,
  AdjustmentResult,
  Alert,
  AlertAck,
  Area,
  AreaCreate,
  AreaUpdate,
  BodyImportPurchaseCfdi,
  BodyImportPurchasePhoto,
  BodyReadImport,
  BodyUploadFile,
  CaptureUsage,
  CardTerminal,
  CardTerminalCreate,
  CardTerminalUpdate,
  CheckPayLink,
  ClearHeldSaleHeaders,
  Count,
  CountCreate,
  CountLinesSave,
  CreateAreaHeaders,
  CreateCardTerminalHeaders,
  CreateExpenseCategoryHeaders,
  CreateExpenseHeaders,
  CreateImportHeaders,
  CreateIngredientHeaders,
  CreateLocationHeaders,
  CreateMenuCategoryHeaders,
  CreateMenuItemHeaders,
  CreateModifierGroupHeaders,
  CreatePayrollEntryHeaders,
  CreateProductionBatchHeaders,
  CreatePurchaseHeaders,
  CreatePurchaseOrderHeaders,
  CreateQuickCountHeaders,
  CreateReceiptHeaders,
  CreateRecurringExpenseHeaders,
  CreateStaffMemberHeaders,
  CreateStationHeaders,
  CreateStockAdjustmentHeaders,
  CreateStorageAreaHeaders,
  CreateSupplierHeaders,
  CreateTableHeaders,
  CreateTablePayTokenHeaders,
  CreateWasteHeaders,
  CutoverUpdate,
  Dashboard,
  Device,
  DeviceClock,
  DeviceUpdate,
  DishCostDetail,
  ErrorResponse,
  Expense,
  ExpenseCategory,
  ExpenseCategoryCreate,
  ExpenseCategoryUpdate,
  ExpenseCreate,
  ExpenseUpdate,
  FacturaDoneIn,
  FacturaRequest,
  FacturaRequestAck,
  FacturaRequestIn,
  GetDashboardParams,
  GetDishCostParams,
  GetIncomeStatementParams,
  GetIngredientPriceHistoryParams,
  GetLossesParams,
  GetMenuItemParams,
  GetPosSnapshotParams,
  GetReorderSuggestionsParams,
  GetSalesReportParams,
  GetVoidsReportParams,
  Health,
  ImportCheck,
  ImportCreate,
  ImportDraft,
  ImportResult,
  IncomeStatement,
  Ingredient,
  IngredientCreate,
  IngredientUpdate,
  ItemAvailability,
  ItemAvailabilityRequest,
  ListAlertsParams,
  ListAreasParams,
  ListCardTerminalsParams,
  ListClosedShiftsParams,
  ListCountsParams,
  ListDevicesParams,
  ListDishCostsParams,
  ListExpenseCategoriesParams,
  ListExpensesParams,
  ListFacturaRequestsParams,
  ListIngredientsParams,
  ListLocationsParams,
  ListMenuCategoriesParams,
  ListMenuItemsParams,
  ListModifierGroupsParams,
  ListOrdersParams,
  ListPayrollEntriesParams,
  ListProductionBatchesParams,
  ListPurchaseOrdersParams,
  ListPurchasesParams,
  ListRecipesParams,
  ListRecurringExpensesParams,
  ListSalesGoalsParams,
  ListSalesReviewParams,
  ListShiftsParams,
  ListStaffParams,
  ListStationsParams,
  ListStockMovementsParams,
  ListStockParams,
  ListStorageAreasParams,
  ListStrayPaymentsParams,
  ListSuppliersParams,
  ListTablePayTokensParams,
  ListTablesParams,
  ListWasteParams,
  Location,
  LocationCreate,
  LocationCutover,
  LocationUpdate,
  LossReport,
  Me,
  MenuCategory,
  MenuCategoryCreate,
  MenuCategoryUpdate,
  MenuItem,
  MenuItemCreate,
  MenuItemUpdate,
  ModifierGroup,
  ModifierGroupCreate,
  ModifierGroupUpdate,
  Order,
  PageAlert,
  PageAnnotatedUnionSalesReviewItemShiftReviewItemFieldInfoAnnotationNoneTypeRequiredTrueDiscriminatorKind,
  PageArea,
  PageCardTerminal,
  PageClosedShift,
  PageCountSummary,
  PageDevice,
  PageDishCost,
  PageExpense,
  PageExpenseCategory,
  PageFacturaRequest,
  PageIngredient,
  PageIngredientPricePoint,
  PageLocation,
  PageLocationCutover,
  PageMenuCategory,
  PageMenuItem,
  PageModifierGroup,
  PageOrderSummary,
  PagePayrollEntry,
  PageProductionBatch,
  PagePurchaseOrder,
  PagePurchaseSummary,
  PageRecipe,
  PageRecurringExpense,
  PageSalesGoalWeek,
  PageShift,
  PageStaff,
  PageStation,
  PageStockItem,
  PageStockMovement,
  PageStorageArea,
  PageStrayPayment,
  PageSupplier,
  PageTable,
  PageTablePayTokenStatus,
  PageWasteEntry,
  PairRequest,
  PairResponse,
  PairingCode,
  PairingCodeCreate,
  PairingCodeInfo,
  PairingCodeLookup,
  PaymentAccount,
  PaymentAccountConnect,
  PaymentAccountOnboarding,
  PaymentAccountUpdate,
  PayrollEntry,
  PayrollEntryCreate,
  PayrollEntryUpdate,
  PinSession,
  PinSet,
  PosSnapshot,
  ProductionBatch,
  ProductionCreate,
  PullPosChangesParams,
  PullResponse,
  Purchase,
  PurchaseConfirm,
  PurchaseCreate,
  PurchaseImportResult,
  PurchaseOrder,
  PurchaseOrderCreate,
  PurchaseOrderReceipt,
  PurchaseUpdate,
  PushPosChangesHeaders,
  PushRequest,
  PushResponse,
  QrPayStatus,
  QrRefund,
  QrRefundRequest,
  QuickCountCreate,
  ReceiptCreate,
  ReceivePurchaseOrderHeaders,
  Recipe,
  RecipeUpsert,
  RecurringExpense,
  RecurringExpenseCreate,
  RecurringExpenseUpdate,
  RefundQrPaymentHeaders,
  ReorderSuggestions,
  SalesGoalWeek,
  SalesGoalWeekPut,
  SalesReport,
  SalesReviewDecision,
  SalesReviewResult,
  ShiftReport,
  Staff,
  StaffCreate,
  StaffSession,
  StaffTodayList,
  StaffUpdate,
  StartCountHeaders,
  Station,
  StationCreate,
  StationUpdate,
  StorageArea,
  StorageAreaCreate,
  StorageAreaUpdate,
  StoredFile,
  Supplier,
  SupplierCreate,
  SupplierUpdate,
  Table,
  TableCreate,
  TableMarkRequest,
  TableMarks,
  TablePayToken,
  TableUpdate,
  TabletStatusList,
  TenantSettings,
  TenantSettingsUpdate,
  UpsertRecipeHeaders,
  Variance,
  VoidsReport,
  WasteCreate,
  WasteEntry,
} from './schemas';

export const operations = {
  acknowledgeAlert: {
    operationId: 'acknowledge_alert',
    operationName: 'acknowledgeAlert',
    method: 'POST',
    path: '/v1/alerts/{id}/ack',
    url: '/v1/alerts/{id}/ack',
    route: 'POST /v1/alerts/:id/ack',
    tag: 'alerts',
    tags: ['Alerts'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  acknowledgeSalesReview: {
    operationId: 'acknowledge_sales_review',
    operationName: 'acknowledgeSalesReview',
    method: 'POST',
    path: '/v1/sales/review/{order_id}/acknowledge',
    url: '/v1/sales/review/{order_id}/acknowledge',
    route: 'POST /v1/sales/review/:orderId/acknowledge',
    tag: 'sales-review',
    tags: ['Sales review'],
    pathParams: [
      {
        name: 'order_id',
        key: 'orderId',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  archiveArea: {
    operationId: 'archive_area',
    operationName: 'archiveArea',
    method: 'DELETE',
    path: '/v1/floor/areas/{id}',
    url: '/v1/floor/areas/{id}',
    route: 'DELETE /v1/floor/areas/:id',
    tag: 'floor-and-stations',
    tags: ['Floor and stations'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  archiveExpense: {
    operationId: 'archive_expense',
    operationName: 'archiveExpense',
    method: 'DELETE',
    path: '/v1/finance/expenses/{id}',
    url: '/v1/finance/expenses/{id}',
    route: 'DELETE /v1/finance/expenses/:id',
    tag: 'finance',
    tags: ['Finance'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  archiveExpenseCategory: {
    operationId: 'archive_expense_category',
    operationName: 'archiveExpenseCategory',
    method: 'DELETE',
    path: '/v1/finance/expense-categories/{id}',
    url: '/v1/finance/expense-categories/{id}',
    route: 'DELETE /v1/finance/expense-categories/:id',
    tag: 'finance',
    tags: ['Finance'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  archiveIngredient: {
    operationId: 'archive_ingredient',
    operationName: 'archiveIngredient',
    method: 'DELETE',
    path: '/v1/ingredients/{id}',
    url: '/v1/ingredients/{id}',
    route: 'DELETE /v1/ingredients/:id',
    tag: 'inventory',
    tags: ['Inventory'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  archiveMenuCategory: {
    operationId: 'archive_menu_category',
    operationName: 'archiveMenuCategory',
    method: 'DELETE',
    path: '/v1/menu/categories/{id}',
    url: '/v1/menu/categories/{id}',
    route: 'DELETE /v1/menu/categories/:id',
    tag: 'menu',
    tags: ['Menu'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  archiveMenuItem: {
    operationId: 'archive_menu_item',
    operationName: 'archiveMenuItem',
    method: 'DELETE',
    path: '/v1/menu/items/{id}',
    url: '/v1/menu/items/{id}',
    route: 'DELETE /v1/menu/items/:id',
    tag: 'menu',
    tags: ['Menu'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  archiveModifierGroup: {
    operationId: 'archive_modifier_group',
    operationName: 'archiveModifierGroup',
    method: 'DELETE',
    path: '/v1/menu/modifier-groups/{id}',
    url: '/v1/menu/modifier-groups/{id}',
    route: 'DELETE /v1/menu/modifier-groups/:id',
    tag: 'menu',
    tags: ['Menu'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  archivePayrollEntry: {
    operationId: 'archive_payroll_entry',
    operationName: 'archivePayrollEntry',
    method: 'DELETE',
    path: '/v1/finance/payroll/{id}',
    url: '/v1/finance/payroll/{id}',
    route: 'DELETE /v1/finance/payroll/:id',
    tag: 'finance',
    tags: ['Finance'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  archiveRecurringExpense: {
    operationId: 'archive_recurring_expense',
    operationName: 'archiveRecurringExpense',
    method: 'DELETE',
    path: '/v1/finance/recurring-expenses/{id}',
    url: '/v1/finance/recurring-expenses/{id}',
    route: 'DELETE /v1/finance/recurring-expenses/:id',
    tag: 'finance',
    tags: ['Finance'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  archiveStaffMember: {
    operationId: 'archive_staff_member',
    operationName: 'archiveStaffMember',
    method: 'DELETE',
    path: '/v1/staff/{id}',
    url: '/v1/staff/{id}',
    route: 'DELETE /v1/staff/:id',
    tag: 'staff-and-devices',
    tags: ['Staff and devices'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  archiveStation: {
    operationId: 'archive_station',
    operationName: 'archiveStation',
    method: 'DELETE',
    path: '/v1/stations/{id}',
    url: '/v1/stations/{id}',
    route: 'DELETE /v1/stations/:id',
    tag: 'floor-and-stations',
    tags: ['Floor and stations'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  archiveStorageArea: {
    operationId: 'archive_storage_area',
    operationName: 'archiveStorageArea',
    method: 'DELETE',
    path: '/v1/storage-areas/{id}',
    url: '/v1/storage-areas/{id}',
    route: 'DELETE /v1/storage-areas/:id',
    tag: 'inventory',
    tags: ['Inventory'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  archiveSupplier: {
    operationId: 'archive_supplier',
    operationName: 'archiveSupplier',
    method: 'DELETE',
    path: '/v1/suppliers/{id}',
    url: '/v1/suppliers/{id}',
    route: 'DELETE /v1/suppliers/:id',
    tag: 'purchasing',
    tags: ['Purchasing'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  archiveTable: {
    operationId: 'archive_table',
    operationName: 'archiveTable',
    method: 'DELETE',
    path: '/v1/floor/tables/{id}',
    url: '/v1/floor/tables/{id}',
    route: 'DELETE /v1/floor/tables/:id',
    tag: 'floor-and-stations',
    tags: ['Floor and stations'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  cancelPurchaseOrder: {
    operationId: 'cancel_purchase_order',
    operationName: 'cancelPurchaseOrder',
    method: 'POST',
    path: '/v1/purchase-orders/{id}/cancel',
    url: '/v1/purchase-orders/{id}/cancel',
    route: 'POST /v1/purchase-orders/:id/cancel',
    tag: 'purchasing',
    tags: ['Purchasing'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  checkImport: {
    operationId: 'check_import',
    operationName: 'checkImport',
    method: 'POST',
    path: '/v1/ingredients/import/check',
    url: '/v1/ingredients/import/check',
    route: 'POST /v1/ingredients/import/check',
    tag: 'inventory',
    tags: ['Inventory'],
    pathParams: [],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  clearHeldSale: {
    operationId: 'clear_held_sale',
    operationName: 'clearHeldSale',
    method: 'POST',
    path: '/v1/sales/review/{order_id}/clear',
    url: '/v1/sales/review/{order_id}/clear',
    route: 'POST /v1/sales/review/:orderId/clear',
    tag: 'sales-review',
    tags: ['Sales review'],
    pathParams: [
      {
        name: 'order_id',
        key: 'orderId',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  closeCount: {
    operationId: 'close_count',
    operationName: 'closeCount',
    method: 'POST',
    path: '/v1/inventory/counts/{id}/close',
    url: '/v1/inventory/counts/{id}/close',
    route: 'POST /v1/inventory/counts/:id/close',
    tag: 'inventory',
    tags: ['Inventory'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  confirmPurchase: {
    operationId: 'confirm_purchase',
    operationName: 'confirmPurchase',
    method: 'POST',
    path: '/v1/purchases/{id}/confirm',
    url: '/v1/purchases/{id}/confirm',
    route: 'POST /v1/purchases/:id/confirm',
    tag: 'purchasing',
    tags: ['Purchasing'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: false,
    },
    mock: null,
    deprecated: false,
  },
  connectPaymentAccount: {
    operationId: 'connect_payment_account',
    operationName: 'connectPaymentAccount',
    method: 'POST',
    path: '/v1/locations/{id}/payment-account',
    url: '/v1/locations/{id}/payment-account',
    route: 'POST /v1/locations/:id/payment-account',
    tag: 'pay-at-the-table',
    tags: ['Pay at the table'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  createArea: {
    operationId: 'create_area',
    operationName: 'createArea',
    method: 'POST',
    path: '/v1/floor/areas',
    url: '/v1/floor/areas',
    route: 'POST /v1/floor/areas',
    tag: 'floor-and-stations',
    tags: ['Floor and stations'],
    pathParams: [],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  createCardTerminal: {
    operationId: 'create_card_terminal',
    operationName: 'createCardTerminal',
    method: 'POST',
    path: '/v1/finance/card-terminals',
    url: '/v1/finance/card-terminals',
    route: 'POST /v1/finance/card-terminals',
    tag: 'finance',
    tags: ['Finance'],
    pathParams: [],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  createCheckPayLink: {
    operationId: 'create_check_pay_link',
    operationName: 'createCheckPayLink',
    method: 'POST',
    path: '/v1/pos/orders/{order_id}/checks/{check_id}/pay-link',
    url: '/v1/pos/orders/{order_id}/checks/{check_id}/pay-link',
    route: 'POST /v1/pos/orders/:orderId/checks/:checkId/pay-link',
    tag: 'pay-at-the-table',
    tags: ['Pay at the table'],
    pathParams: [
      {
        name: 'order_id',
        key: 'orderId',
      },
      {
        name: 'check_id',
        key: 'checkId',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  createExpense: {
    operationId: 'create_expense',
    operationName: 'createExpense',
    method: 'POST',
    path: '/v1/finance/expenses',
    url: '/v1/finance/expenses',
    route: 'POST /v1/finance/expenses',
    tag: 'finance',
    tags: ['Finance'],
    pathParams: [],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  createExpenseCategory: {
    operationId: 'create_expense_category',
    operationName: 'createExpenseCategory',
    method: 'POST',
    path: '/v1/finance/expense-categories',
    url: '/v1/finance/expense-categories',
    route: 'POST /v1/finance/expense-categories',
    tag: 'finance',
    tags: ['Finance'],
    pathParams: [],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  createImport: {
    operationId: 'create_import',
    operationName: 'createImport',
    method: 'POST',
    path: '/v1/ingredients/import',
    url: '/v1/ingredients/import',
    route: 'POST /v1/ingredients/import',
    tag: 'inventory',
    tags: ['Inventory'],
    pathParams: [],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  createIngredient: {
    operationId: 'create_ingredient',
    operationName: 'createIngredient',
    method: 'POST',
    path: '/v1/ingredients',
    url: '/v1/ingredients',
    route: 'POST /v1/ingredients',
    tag: 'inventory',
    tags: ['Inventory'],
    pathParams: [],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  createLocation: {
    operationId: 'create_location',
    operationName: 'createLocation',
    method: 'POST',
    path: '/v1/locations',
    url: '/v1/locations',
    route: 'POST /v1/locations',
    tag: 'settings',
    tags: ['Settings'],
    pathParams: [],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  createMenuCategory: {
    operationId: 'create_menu_category',
    operationName: 'createMenuCategory',
    method: 'POST',
    path: '/v1/menu/categories',
    url: '/v1/menu/categories',
    route: 'POST /v1/menu/categories',
    tag: 'menu',
    tags: ['Menu'],
    pathParams: [],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  createMenuItem: {
    operationId: 'create_menu_item',
    operationName: 'createMenuItem',
    method: 'POST',
    path: '/v1/menu/items',
    url: '/v1/menu/items',
    route: 'POST /v1/menu/items',
    tag: 'menu',
    tags: ['Menu'],
    pathParams: [],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  createModifierGroup: {
    operationId: 'create_modifier_group',
    operationName: 'createModifierGroup',
    method: 'POST',
    path: '/v1/menu/modifier-groups',
    url: '/v1/menu/modifier-groups',
    route: 'POST /v1/menu/modifier-groups',
    tag: 'menu',
    tags: ['Menu'],
    pathParams: [],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  createPairingCode: {
    operationId: 'create_pairing_code',
    operationName: 'createPairingCode',
    method: 'POST',
    path: '/v1/devices/pairing-codes',
    url: '/v1/devices/pairing-codes',
    route: 'POST /v1/devices/pairing-codes',
    tag: 'staff-and-devices',
    tags: ['Staff and devices'],
    pathParams: [],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  createPayrollEntry: {
    operationId: 'create_payroll_entry',
    operationName: 'createPayrollEntry',
    method: 'POST',
    path: '/v1/finance/payroll',
    url: '/v1/finance/payroll',
    route: 'POST /v1/finance/payroll',
    tag: 'finance',
    tags: ['Finance'],
    pathParams: [],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  createProductionBatch: {
    operationId: 'create_production_batch',
    operationName: 'createProductionBatch',
    method: 'POST',
    path: '/v1/inventory/production',
    url: '/v1/inventory/production',
    route: 'POST /v1/inventory/production',
    tag: 'inventory',
    tags: ['Inventory'],
    pathParams: [],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  createPurchase: {
    operationId: 'create_purchase',
    operationName: 'createPurchase',
    method: 'POST',
    path: '/v1/purchases',
    url: '/v1/purchases',
    route: 'POST /v1/purchases',
    tag: 'purchasing',
    tags: ['Purchasing'],
    pathParams: [],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  createPurchaseOrder: {
    operationId: 'create_purchase_order',
    operationName: 'createPurchaseOrder',
    method: 'POST',
    path: '/v1/purchase-orders',
    url: '/v1/purchase-orders',
    route: 'POST /v1/purchase-orders',
    tag: 'purchasing',
    tags: ['Purchasing'],
    pathParams: [],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  createQuickCount: {
    operationId: 'create_quick_count',
    operationName: 'createQuickCount',
    method: 'POST',
    path: '/v1/inventory/quick-counts',
    url: '/v1/inventory/quick-counts',
    route: 'POST /v1/inventory/quick-counts',
    tag: 'inventory',
    tags: ['Inventory'],
    pathParams: [],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  createReceipt: {
    operationId: 'create_receipt',
    operationName: 'createReceipt',
    method: 'POST',
    path: '/v1/inventory/receipts',
    url: '/v1/inventory/receipts',
    route: 'POST /v1/inventory/receipts',
    tag: 'inventory',
    tags: ['Inventory'],
    pathParams: [],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  createRecurringExpense: {
    operationId: 'create_recurring_expense',
    operationName: 'createRecurringExpense',
    method: 'POST',
    path: '/v1/finance/recurring-expenses',
    url: '/v1/finance/recurring-expenses',
    route: 'POST /v1/finance/recurring-expenses',
    tag: 'finance',
    tags: ['Finance'],
    pathParams: [],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  createStaffMember: {
    operationId: 'create_staff_member',
    operationName: 'createStaffMember',
    method: 'POST',
    path: '/v1/staff',
    url: '/v1/staff',
    route: 'POST /v1/staff',
    tag: 'staff-and-devices',
    tags: ['Staff and devices'],
    pathParams: [],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  createStation: {
    operationId: 'create_station',
    operationName: 'createStation',
    method: 'POST',
    path: '/v1/stations',
    url: '/v1/stations',
    route: 'POST /v1/stations',
    tag: 'floor-and-stations',
    tags: ['Floor and stations'],
    pathParams: [],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  createStockAdjustment: {
    operationId: 'create_stock_adjustment',
    operationName: 'createStockAdjustment',
    method: 'POST',
    path: '/v1/inventory/adjustments',
    url: '/v1/inventory/adjustments',
    route: 'POST /v1/inventory/adjustments',
    tag: 'inventory',
    tags: ['Inventory'],
    pathParams: [],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  createStorageArea: {
    operationId: 'create_storage_area',
    operationName: 'createStorageArea',
    method: 'POST',
    path: '/v1/storage-areas',
    url: '/v1/storage-areas',
    route: 'POST /v1/storage-areas',
    tag: 'inventory',
    tags: ['Inventory'],
    pathParams: [],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  createSupplier: {
    operationId: 'create_supplier',
    operationName: 'createSupplier',
    method: 'POST',
    path: '/v1/suppliers',
    url: '/v1/suppliers',
    route: 'POST /v1/suppliers',
    tag: 'purchasing',
    tags: ['Purchasing'],
    pathParams: [],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  createTable: {
    operationId: 'create_table',
    operationName: 'createTable',
    method: 'POST',
    path: '/v1/floor/tables',
    url: '/v1/floor/tables',
    route: 'POST /v1/floor/tables',
    tag: 'floor-and-stations',
    tags: ['Floor and stations'],
    pathParams: [],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  createTablePayToken: {
    operationId: 'create_table_pay_token',
    operationName: 'createTablePayToken',
    method: 'POST',
    path: '/v1/locations/{id}/tables/{table_id}/pay-token',
    url: '/v1/locations/{id}/tables/{table_id}/pay-token',
    route: 'POST /v1/locations/:id/tables/:tableId/pay-token',
    tag: 'pay-at-the-table',
    tags: ['Pay at the table'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
      {
        name: 'table_id',
        key: 'tableId',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  createWaste: {
    operationId: 'create_waste',
    operationName: 'createWaste',
    method: 'POST',
    path: '/v1/inventory/waste',
    url: '/v1/inventory/waste',
    route: 'POST /v1/inventory/waste',
    tag: 'inventory',
    tags: ['Inventory'],
    pathParams: [],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  getArea: {
    operationId: 'get_area',
    operationName: 'getArea',
    method: 'GET',
    path: '/v1/floor/areas/{id}',
    url: '/v1/floor/areas/{id}',
    route: 'GET /v1/floor/areas/:id',
    tag: 'floor-and-stations',
    tags: ['Floor and stations'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  getCaptureUsage: {
    operationId: 'get_capture_usage',
    operationName: 'getCaptureUsage',
    method: 'GET',
    path: '/v1/purchasing/capture-usage',
    url: '/v1/purchasing/capture-usage',
    route: 'GET /v1/purchasing/capture-usage',
    tag: 'purchasing',
    tags: ['Purchasing'],
    pathParams: [],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  getClosedShift: {
    operationId: 'get_closed_shift',
    operationName: 'getClosedShift',
    method: 'GET',
    path: '/v1/closed-shifts/{id}',
    url: '/v1/closed-shifts/{id}',
    route: 'GET /v1/closed-shifts/:id',
    tag: 'orders-and-shifts',
    tags: ['Orders and shifts'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  getCount: {
    operationId: 'get_count',
    operationName: 'getCount',
    method: 'GET',
    path: '/v1/inventory/counts/{id}',
    url: '/v1/inventory/counts/{id}',
    route: 'GET /v1/inventory/counts/:id',
    tag: 'inventory',
    tags: ['Inventory'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  getCountVariance: {
    operationId: 'get_count_variance',
    operationName: 'getCountVariance',
    method: 'GET',
    path: '/v1/inventory/counts/{id}/variance',
    url: '/v1/inventory/counts/{id}/variance',
    route: 'GET /v1/inventory/counts/:id/variance',
    tag: 'inventory',
    tags: ['Inventory'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  getCutover: {
    operationId: 'get_cutover',
    operationName: 'getCutover',
    method: 'GET',
    path: '/v1/sales/cutovers/{location_id}',
    url: '/v1/sales/cutovers/{location_id}',
    route: 'GET /v1/sales/cutovers/:locationId',
    tag: 'sales-review',
    tags: ['Sales review'],
    pathParams: [
      {
        name: 'location_id',
        key: 'locationId',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  getDashboard: {
    operationId: 'get_dashboard',
    operationName: 'getDashboard',
    method: 'GET',
    path: '/v1/reports/dashboard',
    url: '/v1/reports/dashboard',
    route: 'GET /v1/reports/dashboard',
    tag: 'reports',
    tags: ['Reports'],
    pathParams: [],
    queryParams: ['start', 'end', 'location_id'],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: false,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  getDishCost: {
    operationId: 'get_dish_cost',
    operationName: 'getDishCost',
    method: 'GET',
    path: '/v1/costing/dishes/{menu_item_id}',
    url: '/v1/costing/dishes/{menu_item_id}',
    route: 'GET /v1/costing/dishes/:menuItemId',
    tag: 'costing',
    tags: ['Costing'],
    pathParams: [
      {
        name: 'menu_item_id',
        key: 'menuItemId',
      },
    ],
    queryParams: ['location_id', 'as_of'],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: false,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  getExpense: {
    operationId: 'get_expense',
    operationName: 'getExpense',
    method: 'GET',
    path: '/v1/finance/expenses/{id}',
    url: '/v1/finance/expenses/{id}',
    route: 'GET /v1/finance/expenses/:id',
    tag: 'finance',
    tags: ['Finance'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  getExpenseCategory: {
    operationId: 'get_expense_category',
    operationName: 'getExpenseCategory',
    method: 'GET',
    path: '/v1/finance/expense-categories/{id}',
    url: '/v1/finance/expense-categories/{id}',
    route: 'GET /v1/finance/expense-categories/:id',
    tag: 'finance',
    tags: ['Finance'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  getFile: {
    operationId: 'get_file',
    operationName: 'getFile',
    method: 'GET',
    path: '/v1/files/{id}',
    url: '/v1/files/{id}',
    route: 'GET /v1/files/:id',
    tag: 'files',
    tags: ['Files'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  getHealth: {
    operationId: 'get_health',
    operationName: 'getHealth',
    method: 'GET',
    path: '/v1/health',
    url: '/v1/health',
    route: 'GET /v1/health',
    tag: 'session',
    tags: ['Session'],
    pathParams: [],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  getImportTemplate: {
    operationId: 'get_import_template',
    operationName: 'getImportTemplate',
    method: 'GET',
    path: '/v1/ingredients/import/template',
    url: '/v1/ingredients/import/template',
    route: 'GET /v1/ingredients/import/template',
    tag: 'inventory',
    tags: ['Inventory'],
    pathParams: [],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  getIncomeStatement: {
    operationId: 'get_income_statement',
    operationName: 'getIncomeStatement',
    method: 'GET',
    path: '/v1/finance/income-statement',
    url: '/v1/finance/income-statement',
    route: 'GET /v1/finance/income-statement',
    tag: 'finance',
    tags: ['Finance'],
    pathParams: [],
    queryParams: ['start', 'end', 'location_id', 'granularity'],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: false,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  getIngredient: {
    operationId: 'get_ingredient',
    operationName: 'getIngredient',
    method: 'GET',
    path: '/v1/ingredients/{id}',
    url: '/v1/ingredients/{id}',
    route: 'GET /v1/ingredients/:id',
    tag: 'inventory',
    tags: ['Inventory'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  getIngredientPriceHistory: {
    operationId: 'get_ingredient_price_history',
    operationName: 'getIngredientPriceHistory',
    method: 'GET',
    path: '/v1/ingredients/{id}/price-history',
    url: '/v1/ingredients/{id}/price-history',
    route: 'GET /v1/ingredients/:id/price-history',
    tag: 'costing',
    tags: ['Costing'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: ['limit', 'cursor'],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: false,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  getLocation: {
    operationId: 'get_location',
    operationName: 'getLocation',
    method: 'GET',
    path: '/v1/locations/{id}',
    url: '/v1/locations/{id}',
    route: 'GET /v1/locations/:id',
    tag: 'settings',
    tags: ['Settings'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  getLocationTablets: {
    operationId: 'get_location_tablets',
    operationName: 'getLocationTablets',
    method: 'GET',
    path: '/v1/locations/{id}/tablets',
    url: '/v1/locations/{id}/tablets',
    route: 'GET /v1/locations/:id/tablets',
    tag: 'staff-and-devices',
    tags: ['Staff and devices'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  getLosses: {
    operationId: 'get_losses',
    operationName: 'getLosses',
    method: 'GET',
    path: '/v1/reports/losses',
    url: '/v1/reports/losses',
    route: 'GET /v1/reports/losses',
    tag: 'reports',
    tags: ['Reports'],
    pathParams: [],
    queryParams: ['start', 'end', 'location_id'],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: false,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  getMe: {
    operationId: 'get_me',
    operationName: 'getMe',
    method: 'GET',
    path: '/v1/me',
    url: '/v1/me',
    route: 'GET /v1/me',
    tag: 'session',
    tags: ['Session'],
    pathParams: [],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  getMenuCategory: {
    operationId: 'get_menu_category',
    operationName: 'getMenuCategory',
    method: 'GET',
    path: '/v1/menu/categories/{id}',
    url: '/v1/menu/categories/{id}',
    route: 'GET /v1/menu/categories/:id',
    tag: 'menu',
    tags: ['Menu'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  getMenuItem: {
    operationId: 'get_menu_item',
    operationName: 'getMenuItem',
    method: 'GET',
    path: '/v1/menu/items/{id}',
    url: '/v1/menu/items/{id}',
    route: 'GET /v1/menu/items/:id',
    tag: 'menu',
    tags: ['Menu'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: ['location_id'],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: false,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  getModifierGroup: {
    operationId: 'get_modifier_group',
    operationName: 'getModifierGroup',
    method: 'GET',
    path: '/v1/menu/modifier-groups/{id}',
    url: '/v1/menu/modifier-groups/{id}',
    route: 'GET /v1/menu/modifier-groups/:id',
    tag: 'menu',
    tags: ['Menu'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  getOrder: {
    operationId: 'get_order',
    operationName: 'getOrder',
    method: 'GET',
    path: '/v1/orders/{id}',
    url: '/v1/orders/{id}',
    route: 'GET /v1/orders/:id',
    tag: 'orders-and-shifts',
    tags: ['Orders and shifts'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  getPaymentAccount: {
    operationId: 'get_payment_account',
    operationName: 'getPaymentAccount',
    method: 'GET',
    path: '/v1/locations/{id}/payment-account',
    url: '/v1/locations/{id}/payment-account',
    route: 'GET /v1/locations/:id/payment-account',
    tag: 'pay-at-the-table',
    tags: ['Pay at the table'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  getPayrollEntry: {
    operationId: 'get_payroll_entry',
    operationName: 'getPayrollEntry',
    method: 'GET',
    path: '/v1/finance/payroll/{id}',
    url: '/v1/finance/payroll/{id}',
    route: 'GET /v1/finance/payroll/:id',
    tag: 'finance',
    tags: ['Finance'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  getPosShiftReport: {
    operationId: 'get_pos_shift_report',
    operationName: 'getPosShiftReport',
    method: 'GET',
    path: '/v1/pos/shifts/{id}/report',
    url: '/v1/pos/shifts/{id}/report',
    route: 'GET /v1/pos/shifts/:id/report',
    tag: 'pos-sync',
    tags: ['POS sync'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  getPosSnapshot: {
    operationId: 'get_pos_snapshot',
    operationName: 'getPosSnapshot',
    method: 'GET',
    path: '/v1/pos/snapshot',
    url: '/v1/pos/snapshot',
    route: 'GET /v1/pos/snapshot',
    tag: 'pos-sync',
    tags: ['POS sync'],
    pathParams: [],
    queryParams: ['location_id'],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: false,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  getPurchase: {
    operationId: 'get_purchase',
    operationName: 'getPurchase',
    method: 'GET',
    path: '/v1/purchases/{id}',
    url: '/v1/purchases/{id}',
    route: 'GET /v1/purchases/:id',
    tag: 'purchasing',
    tags: ['Purchasing'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  getPurchaseOrder: {
    operationId: 'get_purchase_order',
    operationName: 'getPurchaseOrder',
    method: 'GET',
    path: '/v1/purchase-orders/{id}',
    url: '/v1/purchase-orders/{id}',
    route: 'GET /v1/purchase-orders/:id',
    tag: 'purchasing',
    tags: ['Purchasing'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  getQrPayStatus: {
    operationId: 'get_qr_pay_status',
    operationName: 'getQrPayStatus',
    method: 'GET',
    path: '/v1/locations/{id}/qr-pay',
    url: '/v1/locations/{id}/qr-pay',
    route: 'GET /v1/locations/:id/qr-pay',
    tag: 'pay-at-the-table',
    tags: ['Pay at the table'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  getQrRefund: {
    operationId: 'get_qr_refund',
    operationName: 'getQrRefund',
    method: 'GET',
    path: '/v1/pos/qr-payments/{payment_id}/refund',
    url: '/v1/pos/qr-payments/{payment_id}/refund',
    route: 'GET /v1/pos/qr-payments/:paymentId/refund',
    tag: 'pay-at-the-table',
    tags: ['Pay at the table'],
    pathParams: [
      {
        name: 'payment_id',
        key: 'paymentId',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  getRecipe: {
    operationId: 'get_recipe',
    operationName: 'getRecipe',
    method: 'GET',
    path: '/v1/recipes/{id}',
    url: '/v1/recipes/{id}',
    route: 'GET /v1/recipes/:id',
    tag: 'inventory',
    tags: ['Inventory'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  getRecurringExpense: {
    operationId: 'get_recurring_expense',
    operationName: 'getRecurringExpense',
    method: 'GET',
    path: '/v1/finance/recurring-expenses/{id}',
    url: '/v1/finance/recurring-expenses/{id}',
    route: 'GET /v1/finance/recurring-expenses/:id',
    tag: 'finance',
    tags: ['Finance'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  getReorderSuggestions: {
    operationId: 'get_reorder_suggestions',
    operationName: 'getReorderSuggestions',
    method: 'GET',
    path: '/v1/purchasing/reorder-suggestions',
    url: '/v1/purchasing/reorder-suggestions',
    route: 'GET /v1/purchasing/reorder-suggestions',
    tag: 'purchasing',
    tags: ['Purchasing'],
    pathParams: [],
    queryParams: ['location_id'],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: false,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  getSalesReport: {
    operationId: 'get_sales_report',
    operationName: 'getSalesReport',
    method: 'GET',
    path: '/v1/reports/sales',
    url: '/v1/reports/sales',
    route: 'GET /v1/reports/sales',
    tag: 'reports',
    tags: ['Reports'],
    pathParams: [],
    queryParams: ['group_by', 'start', 'end', 'location_id', 'item_refunds_by_date'],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: false,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  getSettings: {
    operationId: 'get_settings',
    operationName: 'getSettings',
    method: 'GET',
    path: '/v1/settings',
    url: '/v1/settings',
    route: 'GET /v1/settings',
    tag: 'settings',
    tags: ['Settings'],
    pathParams: [],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  getShiftReport: {
    operationId: 'get_shift_report',
    operationName: 'getShiftReport',
    method: 'GET',
    path: '/v1/shifts/{id}',
    url: '/v1/shifts/{id}',
    route: 'GET /v1/shifts/:id',
    tag: 'orders-and-shifts',
    tags: ['Orders and shifts'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  getStaffMember: {
    operationId: 'get_staff_member',
    operationName: 'getStaffMember',
    method: 'GET',
    path: '/v1/staff/{id}',
    url: '/v1/staff/{id}',
    route: 'GET /v1/staff/:id',
    tag: 'staff-and-devices',
    tags: ['Staff and devices'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  getStaffToday: {
    operationId: 'get_staff_today',
    operationName: 'getStaffToday',
    method: 'GET',
    path: '/v1/locations/{id}/staff-today',
    url: '/v1/locations/{id}/staff-today',
    route: 'GET /v1/locations/:id/staff-today',
    tag: 'staff-and-devices',
    tags: ['Staff and devices'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  getStation: {
    operationId: 'get_station',
    operationName: 'getStation',
    method: 'GET',
    path: '/v1/stations/{id}',
    url: '/v1/stations/{id}',
    route: 'GET /v1/stations/:id',
    tag: 'floor-and-stations',
    tags: ['Floor and stations'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  getStorageArea: {
    operationId: 'get_storage_area',
    operationName: 'getStorageArea',
    method: 'GET',
    path: '/v1/storage-areas/{id}',
    url: '/v1/storage-areas/{id}',
    route: 'GET /v1/storage-areas/:id',
    tag: 'inventory',
    tags: ['Inventory'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  getSupplier: {
    operationId: 'get_supplier',
    operationName: 'getSupplier',
    method: 'GET',
    path: '/v1/suppliers/{id}',
    url: '/v1/suppliers/{id}',
    route: 'GET /v1/suppliers/:id',
    tag: 'purchasing',
    tags: ['Purchasing'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  getTable: {
    operationId: 'get_table',
    operationName: 'getTable',
    method: 'GET',
    path: '/v1/floor/tables/{id}',
    url: '/v1/floor/tables/{id}',
    route: 'GET /v1/floor/tables/:id',
    tag: 'floor-and-stations',
    tags: ['Floor and stations'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  getVoidsReport: {
    operationId: 'get_voids_report',
    operationName: 'getVoidsReport',
    method: 'GET',
    path: '/v1/reports/voids',
    url: '/v1/reports/voids',
    route: 'GET /v1/reports/voids',
    tag: 'reports',
    tags: ['Reports'],
    pathParams: [],
    queryParams: ['start', 'end', 'location_id'],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: false,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  importPurchaseCfdi: {
    operationId: 'import_purchase_cfdi',
    operationName: 'importPurchaseCfdi',
    method: 'POST',
    path: '/v1/purchases/import/cfdi',
    url: '/v1/purchases/import/cfdi',
    route: 'POST /v1/purchases/import/cfdi',
    tag: 'purchasing',
    tags: ['Purchasing'],
    pathParams: [],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'multipart/form-data',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  importPurchasePhoto: {
    operationId: 'import_purchase_photo',
    operationName: 'importPurchasePhoto',
    method: 'POST',
    path: '/v1/purchases/import/photo',
    url: '/v1/purchases/import/photo',
    route: 'POST /v1/purchases/import/photo',
    tag: 'purchasing',
    tags: ['Purchasing'],
    pathParams: [],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'multipart/form-data',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  listAlerts: {
    operationId: 'list_alerts',
    operationName: 'listAlerts',
    method: 'GET',
    path: '/v1/alerts',
    url: '/v1/alerts',
    route: 'GET /v1/alerts',
    tag: 'alerts',
    tags: ['Alerts'],
    pathParams: [],
    queryParams: ['location_id', 'status', 'kind', 'limit', 'cursor'],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: false,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  listAreas: {
    operationId: 'list_areas',
    operationName: 'listAreas',
    method: 'GET',
    path: '/v1/floor/areas',
    url: '/v1/floor/areas',
    route: 'GET /v1/floor/areas',
    tag: 'floor-and-stations',
    tags: ['Floor and stations'],
    pathParams: [],
    queryParams: ['limit', 'cursor', 'include_inactive'],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: false,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  listCardTerminals: {
    operationId: 'list_card_terminals',
    operationName: 'listCardTerminals',
    method: 'GET',
    path: '/v1/finance/card-terminals',
    url: '/v1/finance/card-terminals',
    route: 'GET /v1/finance/card-terminals',
    tag: 'finance',
    tags: ['Finance'],
    pathParams: [],
    queryParams: ['include_inactive', 'location_id', 'limit', 'cursor'],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: false,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  listClosedShifts: {
    operationId: 'list_closed_shifts',
    operationName: 'listClosedShifts',
    method: 'GET',
    path: '/v1/closed-shifts',
    url: '/v1/closed-shifts',
    route: 'GET /v1/closed-shifts',
    tag: 'orders-and-shifts',
    tags: ['Orders and shifts'],
    pathParams: [],
    queryParams: ['location_id', 'start', 'end', 'limit', 'cursor'],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: false,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  listCounts: {
    operationId: 'list_counts',
    operationName: 'listCounts',
    method: 'GET',
    path: '/v1/inventory/counts',
    url: '/v1/inventory/counts',
    route: 'GET /v1/inventory/counts',
    tag: 'inventory',
    tags: ['Inventory'],
    pathParams: [],
    queryParams: ['location_id', 'status', 'limit', 'cursor'],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: false,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  listCutovers: {
    operationId: 'list_cutovers',
    operationName: 'listCutovers',
    method: 'GET',
    path: '/v1/sales/cutovers',
    url: '/v1/sales/cutovers',
    route: 'GET /v1/sales/cutovers',
    tag: 'sales-review',
    tags: ['Sales review'],
    pathParams: [],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  listDeviceClocks: {
    operationId: 'list_device_clocks',
    operationName: 'listDeviceClocks',
    method: 'GET',
    path: '/v1/locations/{id}/device-clocks',
    url: '/v1/locations/{id}/device-clocks',
    route: 'GET /v1/locations/:id/device-clocks',
    tag: 'staff-and-devices',
    tags: ['Staff and devices'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  listDevices: {
    operationId: 'list_devices',
    operationName: 'listDevices',
    method: 'GET',
    path: '/v1/devices',
    url: '/v1/devices',
    route: 'GET /v1/devices',
    tag: 'staff-and-devices',
    tags: ['Staff and devices'],
    pathParams: [],
    queryParams: ['location_id', 'active', 'limit', 'cursor'],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: false,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  listDishCosts: {
    operationId: 'list_dish_costs',
    operationName: 'listDishCosts',
    method: 'GET',
    path: '/v1/costing/dishes',
    url: '/v1/costing/dishes',
    route: 'GET /v1/costing/dishes',
    tag: 'costing',
    tags: ['Costing'],
    pathParams: [],
    queryParams: ['location_id', 'category_id', 'over_target', 'limit', 'cursor'],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: false,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  listExpenseCategories: {
    operationId: 'list_expense_categories',
    operationName: 'listExpenseCategories',
    method: 'GET',
    path: '/v1/finance/expense-categories',
    url: '/v1/finance/expense-categories',
    route: 'GET /v1/finance/expense-categories',
    tag: 'finance',
    tags: ['Finance'],
    pathParams: [],
    queryParams: ['limit', 'cursor', 'include_inactive'],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: false,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  listExpenses: {
    operationId: 'list_expenses',
    operationName: 'listExpenses',
    method: 'GET',
    path: '/v1/finance/expenses',
    url: '/v1/finance/expenses',
    route: 'GET /v1/finance/expenses',
    tag: 'finance',
    tags: ['Finance'],
    pathParams: [],
    queryParams: [
      'include_inactive',
      'location_id',
      'start',
      'end',
      'category_id',
      'limit',
      'cursor',
    ],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: false,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  listFacturaRequests: {
    operationId: 'list_factura_requests',
    operationName: 'listFacturaRequests',
    method: 'GET',
    path: '/v1/factura-requests',
    url: '/v1/factura-requests',
    route: 'GET /v1/factura-requests',
    tag: 'pos-sync',
    tags: ['POS sync'],
    pathParams: [],
    queryParams: ['limit', 'cursor', 'location_id', 'status'],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: false,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  listIngredients: {
    operationId: 'list_ingredients',
    operationName: 'listIngredients',
    method: 'GET',
    path: '/v1/ingredients',
    url: '/v1/ingredients',
    route: 'GET /v1/ingredients',
    tag: 'inventory',
    tags: ['Inventory'],
    pathParams: [],
    queryParams: ['limit', 'cursor', 'include_inactive'],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: false,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  listLocations: {
    operationId: 'list_locations',
    operationName: 'listLocations',
    method: 'GET',
    path: '/v1/locations',
    url: '/v1/locations',
    route: 'GET /v1/locations',
    tag: 'settings',
    tags: ['Settings'],
    pathParams: [],
    queryParams: ['limit', 'cursor', 'include_inactive'],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: false,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  listMenuCategories: {
    operationId: 'list_menu_categories',
    operationName: 'listMenuCategories',
    method: 'GET',
    path: '/v1/menu/categories',
    url: '/v1/menu/categories',
    route: 'GET /v1/menu/categories',
    tag: 'menu',
    tags: ['Menu'],
    pathParams: [],
    queryParams: ['limit', 'cursor', 'include_inactive'],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: false,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  listMenuItems: {
    operationId: 'list_menu_items',
    operationName: 'listMenuItems',
    method: 'GET',
    path: '/v1/menu/items',
    url: '/v1/menu/items',
    route: 'GET /v1/menu/items',
    tag: 'menu',
    tags: ['Menu'],
    pathParams: [],
    queryParams: ['location_id', 'category_id', 'q', 'include_inactive', 'limit', 'cursor'],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: false,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  listModifierGroups: {
    operationId: 'list_modifier_groups',
    operationName: 'listModifierGroups',
    method: 'GET',
    path: '/v1/menu/modifier-groups',
    url: '/v1/menu/modifier-groups',
    route: 'GET /v1/menu/modifier-groups',
    tag: 'menu',
    tags: ['Menu'],
    pathParams: [],
    queryParams: ['include_inactive', 'limit', 'cursor'],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: false,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  listOrders: {
    operationId: 'list_orders',
    operationName: 'listOrders',
    method: 'GET',
    path: '/v1/orders',
    url: '/v1/orders',
    route: 'GET /v1/orders',
    tag: 'orders-and-shifts',
    tags: ['Orders and shifts'],
    pathParams: [],
    queryParams: [
      'location_id',
      'start',
      'end',
      'status',
      'staff_id',
      'flagged',
      'table_id',
      'limit',
      'cursor',
    ],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: false,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  listPayrollEntries: {
    operationId: 'list_payroll_entries',
    operationName: 'listPayrollEntries',
    method: 'GET',
    path: '/v1/finance/payroll',
    url: '/v1/finance/payroll',
    route: 'GET /v1/finance/payroll',
    tag: 'finance',
    tags: ['Finance'],
    pathParams: [],
    queryParams: ['include_inactive', 'location_id', 'start', 'end', 'limit', 'cursor'],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: false,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  listProductionBatches: {
    operationId: 'list_production_batches',
    operationName: 'listProductionBatches',
    method: 'GET',
    path: '/v1/inventory/production',
    url: '/v1/inventory/production',
    route: 'GET /v1/inventory/production',
    tag: 'inventory',
    tags: ['Inventory'],
    pathParams: [],
    queryParams: ['location_id', 'limit', 'cursor'],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: false,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  listPurchaseOrders: {
    operationId: 'list_purchase_orders',
    operationName: 'listPurchaseOrders',
    method: 'GET',
    path: '/v1/purchase-orders',
    url: '/v1/purchase-orders',
    route: 'GET /v1/purchase-orders',
    tag: 'purchasing',
    tags: ['Purchasing'],
    pathParams: [],
    queryParams: ['location_id', 'status', 'supplier_id', 'limit', 'cursor'],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: false,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  listPurchases: {
    operationId: 'list_purchases',
    operationName: 'listPurchases',
    method: 'GET',
    path: '/v1/purchases',
    url: '/v1/purchases',
    route: 'GET /v1/purchases',
    tag: 'purchasing',
    tags: ['Purchasing'],
    pathParams: [],
    queryParams: [
      'location_id',
      'status',
      'supplier_id',
      'deliveries_for',
      'start',
      'end',
      'limit',
      'cursor',
    ],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: false,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  listRecipes: {
    operationId: 'list_recipes',
    operationName: 'listRecipes',
    method: 'GET',
    path: '/v1/recipes',
    url: '/v1/recipes',
    route: 'GET /v1/recipes',
    tag: 'inventory',
    tags: ['Inventory'],
    pathParams: [],
    queryParams: ['target_kind', 'target_id', 'as_of', 'limit', 'cursor'],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: false,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  listRecurringExpenses: {
    operationId: 'list_recurring_expenses',
    operationName: 'listRecurringExpenses',
    method: 'GET',
    path: '/v1/finance/recurring-expenses',
    url: '/v1/finance/recurring-expenses',
    route: 'GET /v1/finance/recurring-expenses',
    tag: 'finance',
    tags: ['Finance'],
    pathParams: [],
    queryParams: ['include_inactive', 'location_id', 'active_on', 'limit', 'cursor'],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: false,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  listSalesGoals: {
    operationId: 'list_sales_goals',
    operationName: 'listSalesGoals',
    method: 'GET',
    path: '/v1/finance/sales-goals',
    url: '/v1/finance/sales-goals',
    route: 'GET /v1/finance/sales-goals',
    tag: 'finance',
    tags: ['Finance'],
    pathParams: [],
    queryParams: ['location_id', 'limit', 'cursor'],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: false,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  listSalesReview: {
    operationId: 'list_sales_review',
    operationName: 'listSalesReview',
    method: 'GET',
    path: '/v1/sales/review',
    url: '/v1/sales/review',
    route: 'GET /v1/sales/review',
    tag: 'sales-review',
    tags: ['Sales review'],
    pathParams: [],
    queryParams: ['location_id', 'start', 'end', 'include_before_cutover', 'limit', 'cursor'],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: false,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  listShifts: {
    operationId: 'list_shifts',
    operationName: 'listShifts',
    method: 'GET',
    path: '/v1/shifts',
    url: '/v1/shifts',
    route: 'GET /v1/shifts',
    tag: 'orders-and-shifts',
    tags: ['Orders and shifts'],
    pathParams: [],
    queryParams: ['location_id', 'start', 'end', 'status', 'limit', 'cursor'],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: false,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  listStaff: {
    operationId: 'list_staff',
    operationName: 'listStaff',
    method: 'GET',
    path: '/v1/staff',
    url: '/v1/staff',
    route: 'GET /v1/staff',
    tag: 'staff-and-devices',
    tags: ['Staff and devices'],
    pathParams: [],
    queryParams: ['limit', 'cursor', 'include_inactive'],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: false,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  listStations: {
    operationId: 'list_stations',
    operationName: 'listStations',
    method: 'GET',
    path: '/v1/stations',
    url: '/v1/stations',
    route: 'GET /v1/stations',
    tag: 'floor-and-stations',
    tags: ['Floor and stations'],
    pathParams: [],
    queryParams: ['limit', 'cursor', 'include_inactive'],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: false,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  listStock: {
    operationId: 'list_stock',
    operationName: 'listStock',
    method: 'GET',
    path: '/v1/inventory/stock',
    url: '/v1/inventory/stock',
    route: 'GET /v1/inventory/stock',
    tag: 'inventory',
    tags: ['Inventory'],
    pathParams: [],
    queryParams: ['location_id', 'storage_area_id', 'status', 'limit', 'cursor'],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: false,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  listStockMovements: {
    operationId: 'list_stock_movements',
    operationName: 'listStockMovements',
    method: 'GET',
    path: '/v1/inventory/movements',
    url: '/v1/inventory/movements',
    route: 'GET /v1/inventory/movements',
    tag: 'inventory',
    tags: ['Inventory'],
    pathParams: [],
    queryParams: [
      'location_id',
      'ingredient_id',
      'kind',
      'start',
      'end',
      'newest_first',
      'limit',
      'cursor',
    ],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: false,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  listStorageAreas: {
    operationId: 'list_storage_areas',
    operationName: 'listStorageAreas',
    method: 'GET',
    path: '/v1/storage-areas',
    url: '/v1/storage-areas',
    route: 'GET /v1/storage-areas',
    tag: 'inventory',
    tags: ['Inventory'],
    pathParams: [],
    queryParams: ['limit', 'cursor', 'include_inactive'],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: false,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  listStrayPayments: {
    operationId: 'list_stray_payments',
    operationName: 'listStrayPayments',
    method: 'GET',
    path: '/v1/shifts/{id}/stray-payments',
    url: '/v1/shifts/{id}/stray-payments',
    route: 'GET /v1/shifts/:id/stray-payments',
    tag: 'orders-and-shifts',
    tags: ['Orders and shifts'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: ['limit', 'cursor'],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: false,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  listSuppliers: {
    operationId: 'list_suppliers',
    operationName: 'listSuppliers',
    method: 'GET',
    path: '/v1/suppliers',
    url: '/v1/suppliers',
    route: 'GET /v1/suppliers',
    tag: 'purchasing',
    tags: ['Purchasing'],
    pathParams: [],
    queryParams: ['limit', 'cursor', 'include_inactive'],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: false,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  listTablePayTokens: {
    operationId: 'list_table_pay_tokens',
    operationName: 'listTablePayTokens',
    method: 'GET',
    path: '/v1/locations/{id}/pay-tokens',
    url: '/v1/locations/{id}/pay-tokens',
    route: 'GET /v1/locations/:id/pay-tokens',
    tag: 'pay-at-the-table',
    tags: ['Pay at the table'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: ['limit', 'cursor'],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: false,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  listTables: {
    operationId: 'list_tables',
    operationName: 'listTables',
    method: 'GET',
    path: '/v1/floor/tables',
    url: '/v1/floor/tables',
    route: 'GET /v1/floor/tables',
    tag: 'floor-and-stations',
    tags: ['Floor and stations'],
    pathParams: [],
    queryParams: ['limit', 'cursor', 'include_inactive'],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: false,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  listWaste: {
    operationId: 'list_waste',
    operationName: 'listWaste',
    method: 'GET',
    path: '/v1/inventory/waste',
    url: '/v1/inventory/waste',
    route: 'GET /v1/inventory/waste',
    tag: 'inventory',
    tags: ['Inventory'],
    pathParams: [],
    queryParams: ['location_id', 'start', 'end', 'limit', 'cursor'],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: false,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  lookUpPairingCode: {
    operationId: 'look_up_pairing_code',
    operationName: 'lookUpPairingCode',
    method: 'POST',
    path: '/v1/devices/pairing-codes/lookup',
    url: '/v1/devices/pairing-codes/lookup',
    route: 'POST /v1/devices/pairing-codes/lookup',
    tag: 'staff-and-devices',
    tags: ['Staff and devices'],
    pathParams: [],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  markFacturaRequestDone: {
    operationId: 'mark_factura_request_done',
    operationName: 'markFacturaRequestDone',
    method: 'POST',
    path: '/v1/pos/factura-requests/{id}/done',
    url: '/v1/pos/factura-requests/{id}/done',
    route: 'POST /v1/pos/factura-requests/:id/done',
    tag: 'pos-sync',
    tags: ['POS sync'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  pairDevice: {
    operationId: 'pair_device',
    operationName: 'pairDevice',
    method: 'POST',
    path: '/v1/devices/pair',
    url: '/v1/devices/pair',
    route: 'POST /v1/devices/pair',
    tag: 'staff-and-devices',
    tags: ['Staff and devices'],
    pathParams: [],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  pullPosChanges: {
    operationId: 'pull_pos_changes',
    operationName: 'pullPosChanges',
    method: 'GET',
    path: '/v1/pos/sync/pull',
    url: '/v1/pos/sync/pull',
    route: 'GET /v1/pos/sync/pull',
    tag: 'pos-sync',
    tags: ['POS sync'],
    pathParams: [],
    queryParams: [
      'location_id',
      'cursor',
      'limit',
      'outbox_count',
      'outbox_oldest_at',
      'screen_station_id',
    ],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: false,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  pushPosChanges: {
    operationId: 'push_pos_changes',
    operationName: 'pushPosChanges',
    method: 'POST',
    path: '/v1/pos/sync/push',
    url: '/v1/pos/sync/push',
    route: 'POST /v1/pos/sync/push',
    tag: 'pos-sync',
    tags: ['POS sync'],
    pathParams: [],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  putFacturaRequest: {
    operationId: 'put_factura_request',
    operationName: 'putFacturaRequest',
    method: 'PUT',
    path: '/v1/pos/factura-requests/{id}',
    url: '/v1/pos/factura-requests/{id}',
    route: 'PUT /v1/pos/factura-requests/:id',
    tag: 'pos-sync',
    tags: ['POS sync'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  readImport: {
    operationId: 'read_import',
    operationName: 'readImport',
    method: 'POST',
    path: '/v1/ingredients/import/read',
    url: '/v1/ingredients/import/read',
    route: 'POST /v1/ingredients/import/read',
    tag: 'inventory',
    tags: ['Inventory'],
    pathParams: [],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'multipart/form-data',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  receivePurchaseOrder: {
    operationId: 'receive_purchase_order',
    operationName: 'receivePurchaseOrder',
    method: 'POST',
    path: '/v1/purchase-orders/{id}/receipts',
    url: '/v1/purchase-orders/{id}/receipts',
    route: 'POST /v1/purchase-orders/:id/receipts',
    tag: 'purchasing',
    tags: ['Purchasing'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  refundQrPayment: {
    operationId: 'refund_qr_payment',
    operationName: 'refundQrPayment',
    method: 'POST',
    path: '/v1/pos/qr-payments/{payment_id}/refund',
    url: '/v1/pos/qr-payments/{payment_id}/refund',
    route: 'POST /v1/pos/qr-payments/:paymentId/refund',
    tag: 'pay-at-the-table',
    tags: ['Pay at the table'],
    pathParams: [
      {
        name: 'payment_id',
        key: 'paymentId',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  renameDevice: {
    operationId: 'rename_device',
    operationName: 'renameDevice',
    method: 'PATCH',
    path: '/v1/devices/{id}',
    url: '/v1/devices/{id}',
    route: 'PATCH /v1/devices/:id',
    tag: 'staff-and-devices',
    tags: ['Staff and devices'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  reopenAlert: {
    operationId: 'reopen_alert',
    operationName: 'reopenAlert',
    method: 'DELETE',
    path: '/v1/alerts/{id}/ack',
    url: '/v1/alerts/{id}/ack',
    route: 'DELETE /v1/alerts/:id/ack',
    tag: 'alerts',
    tags: ['Alerts'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  replaceSalesGoals: {
    operationId: 'replace_sales_goals',
    operationName: 'replaceSalesGoals',
    method: 'PUT',
    path: '/v1/finance/sales-goals/{location_id}',
    url: '/v1/finance/sales-goals/{location_id}',
    route: 'PUT /v1/finance/sales-goals/:locationId',
    tag: 'finance',
    tags: ['Finance'],
    pathParams: [
      {
        name: 'location_id',
        key: 'locationId',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  reversePurchase: {
    operationId: 'reverse_purchase',
    operationName: 'reversePurchase',
    method: 'POST',
    path: '/v1/purchases/{id}/reverse',
    url: '/v1/purchases/{id}/reverse',
    route: 'POST /v1/purchases/:id/reverse',
    tag: 'purchasing',
    tags: ['Purchasing'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  revokeDevice: {
    operationId: 'revoke_device',
    operationName: 'revokeDevice',
    method: 'DELETE',
    path: '/v1/devices/{id}',
    url: '/v1/devices/{id}',
    route: 'DELETE /v1/devices/:id',
    tag: 'staff-and-devices',
    tags: ['Staff and devices'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  revokeTablePayToken: {
    operationId: 'revoke_table_pay_token',
    operationName: 'revokeTablePayToken',
    method: 'DELETE',
    path: '/v1/locations/{id}/tables/{table_id}/pay-token',
    url: '/v1/locations/{id}/tables/{table_id}/pay-token',
    route: 'DELETE /v1/locations/:id/tables/:tableId/pay-token',
    tag: 'pay-at-the-table',
    tags: ['Pay at the table'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
      {
        name: 'table_id',
        key: 'tableId',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  saveCountLines: {
    operationId: 'save_count_lines',
    operationName: 'saveCountLines',
    method: 'PUT',
    path: '/v1/inventory/counts/{id}/lines',
    url: '/v1/inventory/counts/{id}/lines',
    route: 'PUT /v1/inventory/counts/:id/lines',
    tag: 'inventory',
    tags: ['Inventory'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  setCutover: {
    operationId: 'set_cutover',
    operationName: 'setCutover',
    method: 'PUT',
    path: '/v1/sales/cutovers/{location_id}',
    url: '/v1/sales/cutovers/{location_id}',
    route: 'PUT /v1/sales/cutovers/:locationId',
    tag: 'sales-review',
    tags: ['Sales review'],
    pathParams: [
      {
        name: 'location_id',
        key: 'locationId',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  setItemAvailability: {
    operationId: 'set_item_availability',
    operationName: 'setItemAvailability',
    method: 'PUT',
    path: '/v1/pos/menu-items/{menu_item_id}/availability',
    url: '/v1/pos/menu-items/{menu_item_id}/availability',
    route: 'PUT /v1/pos/menu-items/:menuItemId/availability',
    tag: 'pos-sync',
    tags: ['POS sync'],
    pathParams: [
      {
        name: 'menu_item_id',
        key: 'menuItemId',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  setStaffPin: {
    operationId: 'set_staff_pin',
    operationName: 'setStaffPin',
    method: 'PUT',
    path: '/v1/staff/{id}/pin',
    url: '/v1/staff/{id}/pin',
    route: 'PUT /v1/staff/:id/pin',
    tag: 'staff-and-devices',
    tags: ['Staff and devices'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  setTableMark: {
    operationId: 'set_table_mark',
    operationName: 'setTableMark',
    method: 'PUT',
    path: '/v1/pos/tables/{table_id}/marks',
    url: '/v1/pos/tables/{table_id}/marks',
    route: 'PUT /v1/pos/tables/:tableId/marks',
    tag: 'pos-sync',
    tags: ['POS sync'],
    pathParams: [
      {
        name: 'table_id',
        key: 'tableId',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  startCount: {
    operationId: 'start_count',
    operationName: 'startCount',
    method: 'POST',
    path: '/v1/inventory/counts',
    url: '/v1/inventory/counts',
    route: 'POST /v1/inventory/counts',
    tag: 'inventory',
    tags: ['Inventory'],
    pathParams: [],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  startPinSession: {
    operationId: 'start_pin_session',
    operationName: 'startPinSession',
    method: 'POST',
    path: '/v1/pos/sessions',
    url: '/v1/pos/sessions',
    route: 'POST /v1/pos/sessions',
    tag: 'pos-sync',
    tags: ['POS sync'],
    pathParams: [],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  undoCount: {
    operationId: 'undo_count',
    operationName: 'undoCount',
    method: 'DELETE',
    path: '/v1/inventory/counts/{id}',
    url: '/v1/inventory/counts/{id}',
    route: 'DELETE /v1/inventory/counts/:id',
    tag: 'inventory',
    tags: ['Inventory'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  undoImport: {
    operationId: 'undo_import',
    operationName: 'undoImport',
    method: 'DELETE',
    path: '/v1/ingredients/import/{id}',
    url: '/v1/ingredients/import/{id}',
    route: 'DELETE /v1/ingredients/import/:id',
    tag: 'inventory',
    tags: ['Inventory'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  undoWaste: {
    operationId: 'undo_waste',
    operationName: 'undoWaste',
    method: 'DELETE',
    path: '/v1/inventory/waste/{id}',
    url: '/v1/inventory/waste/{id}',
    route: 'DELETE /v1/inventory/waste/:id',
    tag: 'inventory',
    tags: ['Inventory'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: null,
    mock: null,
    deprecated: false,
  },
  updateArea: {
    operationId: 'update_area',
    operationName: 'updateArea',
    method: 'PATCH',
    path: '/v1/floor/areas/{id}',
    url: '/v1/floor/areas/{id}',
    route: 'PATCH /v1/floor/areas/:id',
    tag: 'floor-and-stations',
    tags: ['Floor and stations'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  updateCardTerminal: {
    operationId: 'update_card_terminal',
    operationName: 'updateCardTerminal',
    method: 'PATCH',
    path: '/v1/finance/card-terminals/{id}',
    url: '/v1/finance/card-terminals/{id}',
    route: 'PATCH /v1/finance/card-terminals/:id',
    tag: 'finance',
    tags: ['Finance'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  updateExpense: {
    operationId: 'update_expense',
    operationName: 'updateExpense',
    method: 'PATCH',
    path: '/v1/finance/expenses/{id}',
    url: '/v1/finance/expenses/{id}',
    route: 'PATCH /v1/finance/expenses/:id',
    tag: 'finance',
    tags: ['Finance'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  updateExpenseCategory: {
    operationId: 'update_expense_category',
    operationName: 'updateExpenseCategory',
    method: 'PATCH',
    path: '/v1/finance/expense-categories/{id}',
    url: '/v1/finance/expense-categories/{id}',
    route: 'PATCH /v1/finance/expense-categories/:id',
    tag: 'finance',
    tags: ['Finance'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  updateIngredient: {
    operationId: 'update_ingredient',
    operationName: 'updateIngredient',
    method: 'PATCH',
    path: '/v1/ingredients/{id}',
    url: '/v1/ingredients/{id}',
    route: 'PATCH /v1/ingredients/:id',
    tag: 'inventory',
    tags: ['Inventory'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  updateLocation: {
    operationId: 'update_location',
    operationName: 'updateLocation',
    method: 'PATCH',
    path: '/v1/locations/{id}',
    url: '/v1/locations/{id}',
    route: 'PATCH /v1/locations/:id',
    tag: 'settings',
    tags: ['Settings'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  updateMenuCategory: {
    operationId: 'update_menu_category',
    operationName: 'updateMenuCategory',
    method: 'PATCH',
    path: '/v1/menu/categories/{id}',
    url: '/v1/menu/categories/{id}',
    route: 'PATCH /v1/menu/categories/:id',
    tag: 'menu',
    tags: ['Menu'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  updateMenuItem: {
    operationId: 'update_menu_item',
    operationName: 'updateMenuItem',
    method: 'PATCH',
    path: '/v1/menu/items/{id}',
    url: '/v1/menu/items/{id}',
    route: 'PATCH /v1/menu/items/:id',
    tag: 'menu',
    tags: ['Menu'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  updateModifierGroup: {
    operationId: 'update_modifier_group',
    operationName: 'updateModifierGroup',
    method: 'PATCH',
    path: '/v1/menu/modifier-groups/{id}',
    url: '/v1/menu/modifier-groups/{id}',
    route: 'PATCH /v1/menu/modifier-groups/:id',
    tag: 'menu',
    tags: ['Menu'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  updatePaymentAccount: {
    operationId: 'update_payment_account',
    operationName: 'updatePaymentAccount',
    method: 'PATCH',
    path: '/v1/locations/{id}/payment-account',
    url: '/v1/locations/{id}/payment-account',
    route: 'PATCH /v1/locations/:id/payment-account',
    tag: 'pay-at-the-table',
    tags: ['Pay at the table'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  updatePayrollEntry: {
    operationId: 'update_payroll_entry',
    operationName: 'updatePayrollEntry',
    method: 'PATCH',
    path: '/v1/finance/payroll/{id}',
    url: '/v1/finance/payroll/{id}',
    route: 'PATCH /v1/finance/payroll/:id',
    tag: 'finance',
    tags: ['Finance'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  updatePurchase: {
    operationId: 'update_purchase',
    operationName: 'updatePurchase',
    method: 'PATCH',
    path: '/v1/purchases/{id}',
    url: '/v1/purchases/{id}',
    route: 'PATCH /v1/purchases/:id',
    tag: 'purchasing',
    tags: ['Purchasing'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  updateRecurringExpense: {
    operationId: 'update_recurring_expense',
    operationName: 'updateRecurringExpense',
    method: 'PATCH',
    path: '/v1/finance/recurring-expenses/{id}',
    url: '/v1/finance/recurring-expenses/{id}',
    route: 'PATCH /v1/finance/recurring-expenses/:id',
    tag: 'finance',
    tags: ['Finance'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  updateSettings: {
    operationId: 'update_settings',
    operationName: 'updateSettings',
    method: 'PATCH',
    path: '/v1/settings',
    url: '/v1/settings',
    route: 'PATCH /v1/settings',
    tag: 'settings',
    tags: ['Settings'],
    pathParams: [],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  updateStaffMember: {
    operationId: 'update_staff_member',
    operationName: 'updateStaffMember',
    method: 'PATCH',
    path: '/v1/staff/{id}',
    url: '/v1/staff/{id}',
    route: 'PATCH /v1/staff/:id',
    tag: 'staff-and-devices',
    tags: ['Staff and devices'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  updateStation: {
    operationId: 'update_station',
    operationName: 'updateStation',
    method: 'PATCH',
    path: '/v1/stations/{id}',
    url: '/v1/stations/{id}',
    route: 'PATCH /v1/stations/:id',
    tag: 'floor-and-stations',
    tags: ['Floor and stations'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  updateStorageArea: {
    operationId: 'update_storage_area',
    operationName: 'updateStorageArea',
    method: 'PATCH',
    path: '/v1/storage-areas/{id}',
    url: '/v1/storage-areas/{id}',
    route: 'PATCH /v1/storage-areas/:id',
    tag: 'inventory',
    tags: ['Inventory'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  updateSupplier: {
    operationId: 'update_supplier',
    operationName: 'updateSupplier',
    method: 'PATCH',
    path: '/v1/suppliers/{id}',
    url: '/v1/suppliers/{id}',
    route: 'PATCH /v1/suppliers/:id',
    tag: 'purchasing',
    tags: ['Purchasing'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  updateTable: {
    operationId: 'update_table',
    operationName: 'updateTable',
    method: 'PATCH',
    path: '/v1/floor/tables/{id}',
    url: '/v1/floor/tables/{id}',
    route: 'PATCH /v1/floor/tables/:id',
    tag: 'floor-and-stations',
    tags: ['Floor and stations'],
    pathParams: [
      {
        name: 'id',
        key: 'id',
      },
    ],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  uploadFile: {
    operationId: 'upload_file',
    operationName: 'uploadFile',
    method: 'POST',
    path: '/v1/files',
    url: '/v1/files',
    route: 'POST /v1/files',
    tag: 'files',
    tags: ['Files'],
    pathParams: [],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'multipart/form-data',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
  upsertRecipe: {
    operationId: 'upsert_recipe',
    operationName: 'upsertRecipe',
    method: 'POST',
    path: '/v1/recipes',
    url: '/v1/recipes',
    route: 'POST /v1/recipes',
    tag: 'inventory',
    tags: ['Inventory'],
    pathParams: [],
    queryParams: [],
    serialization: {
      explode: [],
      arrayFormat: [],
      deepObject: [],
      explodeOnly: true,
    },
    body: {
      contentType: 'application/json',
      required: true,
    },
    mock: null,
    deprecated: false,
  },
} as const;

export type OperationName = keyof typeof operations;

/** The request and response types of every operation. `response` is the payload type. */
export type OperationTypes = {
  acknowledgeAlert: {
    pathParams: { id: string };
    query: never;
    body: AlertAck;
    headers: never;
    response: Alert;
    error: ErrorResponse;
  };
  acknowledgeSalesReview: {
    pathParams: { orderId: string };
    query: never;
    body: SalesReviewDecision;
    headers: AcknowledgeSalesReviewHeaders;
    response: SalesReviewResult;
    error: ErrorResponse;
  };
  archiveArea: {
    pathParams: { id: string };
    query: never;
    body: never;
    headers: never;
    response: void;
    error: ErrorResponse;
  };
  archiveExpense: {
    pathParams: { id: string };
    query: never;
    body: never;
    headers: never;
    response: void;
    error: ErrorResponse;
  };
  archiveExpenseCategory: {
    pathParams: { id: string };
    query: never;
    body: never;
    headers: never;
    response: void;
    error: ErrorResponse;
  };
  archiveIngredient: {
    pathParams: { id: string };
    query: never;
    body: never;
    headers: never;
    response: void;
    error: ErrorResponse;
  };
  archiveMenuCategory: {
    pathParams: { id: string };
    query: never;
    body: never;
    headers: never;
    response: void;
    error: ErrorResponse;
  };
  archiveMenuItem: {
    pathParams: { id: string };
    query: never;
    body: never;
    headers: never;
    response: void;
    error: ErrorResponse;
  };
  archiveModifierGroup: {
    pathParams: { id: string };
    query: never;
    body: never;
    headers: never;
    response: void;
    error: ErrorResponse;
  };
  archivePayrollEntry: {
    pathParams: { id: string };
    query: never;
    body: never;
    headers: never;
    response: void;
    error: ErrorResponse;
  };
  archiveRecurringExpense: {
    pathParams: { id: string };
    query: never;
    body: never;
    headers: never;
    response: void;
    error: ErrorResponse;
  };
  archiveStaffMember: {
    pathParams: { id: string };
    query: never;
    body: never;
    headers: never;
    response: void;
    error: ErrorResponse;
  };
  archiveStation: {
    pathParams: { id: string };
    query: never;
    body: never;
    headers: never;
    response: void;
    error: ErrorResponse;
  };
  archiveStorageArea: {
    pathParams: { id: string };
    query: never;
    body: never;
    headers: never;
    response: void;
    error: ErrorResponse;
  };
  archiveSupplier: {
    pathParams: { id: string };
    query: never;
    body: never;
    headers: never;
    response: void;
    error: ErrorResponse;
  };
  archiveTable: {
    pathParams: { id: string };
    query: never;
    body: never;
    headers: never;
    response: void;
    error: ErrorResponse;
  };
  cancelPurchaseOrder: {
    pathParams: { id: string };
    query: never;
    body: never;
    headers: never;
    response: PurchaseOrder;
    error: ErrorResponse;
  };
  checkImport: {
    pathParams: never;
    query: never;
    body: ImportDraft;
    headers: never;
    response: ImportCheck;
    error: ErrorResponse;
  };
  clearHeldSale: {
    pathParams: { orderId: string };
    query: never;
    body: SalesReviewDecision;
    headers: ClearHeldSaleHeaders;
    response: SalesReviewResult;
    error: ErrorResponse;
  };
  closeCount: {
    pathParams: { id: string };
    query: never;
    body: never;
    headers: never;
    response: Variance;
    error: ErrorResponse;
  };
  confirmPurchase: {
    pathParams: { id: string };
    query: never;
    body: PurchaseConfirm | null;
    headers: never;
    response: Purchase;
    error: ErrorResponse;
  };
  connectPaymentAccount: {
    pathParams: { id: string };
    query: never;
    body: PaymentAccountConnect;
    headers: never;
    response: PaymentAccountOnboarding;
    error: ErrorResponse;
  };
  createArea: {
    pathParams: never;
    query: never;
    body: AreaCreate;
    headers: CreateAreaHeaders;
    response: Area;
    error: ErrorResponse;
  };
  createCardTerminal: {
    pathParams: never;
    query: never;
    body: CardTerminalCreate;
    headers: CreateCardTerminalHeaders;
    response: CardTerminal;
    error: ErrorResponse;
  };
  createCheckPayLink: {
    pathParams: { orderId: string; checkId: string };
    query: never;
    body: never;
    headers: never;
    response: CheckPayLink;
    error: ErrorResponse;
  };
  createExpense: {
    pathParams: never;
    query: never;
    body: ExpenseCreate;
    headers: CreateExpenseHeaders;
    response: Expense;
    error: ErrorResponse;
  };
  createExpenseCategory: {
    pathParams: never;
    query: never;
    body: ExpenseCategoryCreate;
    headers: CreateExpenseCategoryHeaders;
    response: ExpenseCategory;
    error: ErrorResponse;
  };
  createImport: {
    pathParams: never;
    query: never;
    body: ImportCreate;
    headers: CreateImportHeaders;
    response: ImportResult;
    error: ErrorResponse;
  };
  createIngredient: {
    pathParams: never;
    query: never;
    body: IngredientCreate;
    headers: CreateIngredientHeaders;
    response: Ingredient;
    error: ErrorResponse;
  };
  createLocation: {
    pathParams: never;
    query: never;
    body: LocationCreate;
    headers: CreateLocationHeaders;
    response: Location;
    error: ErrorResponse;
  };
  createMenuCategory: {
    pathParams: never;
    query: never;
    body: MenuCategoryCreate;
    headers: CreateMenuCategoryHeaders;
    response: MenuCategory;
    error: ErrorResponse;
  };
  createMenuItem: {
    pathParams: never;
    query: never;
    body: MenuItemCreate;
    headers: CreateMenuItemHeaders;
    response: MenuItem;
    error: ErrorResponse;
  };
  createModifierGroup: {
    pathParams: never;
    query: never;
    body: ModifierGroupCreate;
    headers: CreateModifierGroupHeaders;
    response: ModifierGroup;
    error: ErrorResponse;
  };
  createPairingCode: {
    pathParams: never;
    query: never;
    body: PairingCodeCreate;
    headers: never;
    response: PairingCode;
    error: ErrorResponse;
  };
  createPayrollEntry: {
    pathParams: never;
    query: never;
    body: PayrollEntryCreate;
    headers: CreatePayrollEntryHeaders;
    response: PayrollEntry;
    error: ErrorResponse;
  };
  createProductionBatch: {
    pathParams: never;
    query: never;
    body: ProductionCreate;
    headers: CreateProductionBatchHeaders;
    response: ProductionBatch;
    error: ErrorResponse;
  };
  createPurchase: {
    pathParams: never;
    query: never;
    body: PurchaseCreate;
    headers: CreatePurchaseHeaders;
    response: Purchase;
    error: ErrorResponse;
  };
  createPurchaseOrder: {
    pathParams: never;
    query: never;
    body: PurchaseOrderCreate;
    headers: CreatePurchaseOrderHeaders;
    response: PurchaseOrder;
    error: ErrorResponse;
  };
  createQuickCount: {
    pathParams: never;
    query: never;
    body: QuickCountCreate;
    headers: CreateQuickCountHeaders;
    response: Count;
    error: ErrorResponse;
  };
  createReceipt: {
    pathParams: never;
    query: never;
    body: ReceiptCreate;
    headers: CreateReceiptHeaders;
    response: Purchase;
    error: ErrorResponse;
  };
  createRecurringExpense: {
    pathParams: never;
    query: never;
    body: RecurringExpenseCreate;
    headers: CreateRecurringExpenseHeaders;
    response: RecurringExpense;
    error: ErrorResponse;
  };
  createStaffMember: {
    pathParams: never;
    query: never;
    body: StaffCreate;
    headers: CreateStaffMemberHeaders;
    response: Staff;
    error: ErrorResponse;
  };
  createStation: {
    pathParams: never;
    query: never;
    body: StationCreate;
    headers: CreateStationHeaders;
    response: Station;
    error: ErrorResponse;
  };
  createStockAdjustment: {
    pathParams: never;
    query: never;
    body: AdjustmentCreate;
    headers: CreateStockAdjustmentHeaders;
    response: AdjustmentResult;
    error: ErrorResponse;
  };
  createStorageArea: {
    pathParams: never;
    query: never;
    body: StorageAreaCreate;
    headers: CreateStorageAreaHeaders;
    response: StorageArea;
    error: ErrorResponse;
  };
  createSupplier: {
    pathParams: never;
    query: never;
    body: SupplierCreate;
    headers: CreateSupplierHeaders;
    response: Supplier;
    error: ErrorResponse;
  };
  createTable: {
    pathParams: never;
    query: never;
    body: TableCreate;
    headers: CreateTableHeaders;
    response: Table;
    error: ErrorResponse;
  };
  createTablePayToken: {
    pathParams: { id: string; tableId: string };
    query: never;
    body: never;
    headers: CreateTablePayTokenHeaders;
    response: TablePayToken;
    error: ErrorResponse;
  };
  createWaste: {
    pathParams: never;
    query: never;
    body: WasteCreate;
    headers: CreateWasteHeaders;
    response: WasteEntry;
    error: ErrorResponse;
  };
  getArea: {
    pathParams: { id: string };
    query: never;
    body: never;
    headers: never;
    response: Area;
    error: ErrorResponse;
  };
  getCaptureUsage: {
    pathParams: never;
    query: never;
    body: never;
    headers: never;
    response: CaptureUsage;
    error: ErrorResponse;
  };
  getClosedShift: {
    pathParams: { id: string };
    query: never;
    body: never;
    headers: never;
    response: ShiftReport;
    error: ErrorResponse;
  };
  getCount: {
    pathParams: { id: string };
    query: never;
    body: never;
    headers: never;
    response: Count;
    error: ErrorResponse;
  };
  getCountVariance: {
    pathParams: { id: string };
    query: never;
    body: never;
    headers: never;
    response: Variance;
    error: ErrorResponse;
  };
  getCutover: {
    pathParams: { locationId: string };
    query: never;
    body: never;
    headers: never;
    response: LocationCutover;
    error: ErrorResponse;
  };
  getDashboard: {
    pathParams: never;
    query: GetDashboardParams;
    body: never;
    headers: never;
    response: Dashboard;
    error: ErrorResponse;
  };
  getDishCost: {
    pathParams: { menuItemId: string };
    query: GetDishCostParams;
    body: never;
    headers: never;
    response: DishCostDetail;
    error: ErrorResponse;
  };
  getExpense: {
    pathParams: { id: string };
    query: never;
    body: never;
    headers: never;
    response: Expense;
    error: ErrorResponse;
  };
  getExpenseCategory: {
    pathParams: { id: string };
    query: never;
    body: never;
    headers: never;
    response: ExpenseCategory;
    error: ErrorResponse;
  };
  getFile: {
    pathParams: { id: string };
    query: never;
    body: never;
    headers: never;
    response: StoredFile;
    error: ErrorResponse;
  };
  getHealth: {
    pathParams: never;
    query: never;
    body: never;
    headers: never;
    response: Health;
    error: ErrorResponse;
  };
  getImportTemplate: {
    pathParams: never;
    query: never;
    body: never;
    headers: never;
    response: Blob;
    error: ErrorResponse;
  };
  getIncomeStatement: {
    pathParams: never;
    query: GetIncomeStatementParams;
    body: never;
    headers: never;
    response: IncomeStatement;
    error: ErrorResponse;
  };
  getIngredient: {
    pathParams: { id: string };
    query: never;
    body: never;
    headers: never;
    response: Ingredient;
    error: ErrorResponse;
  };
  getIngredientPriceHistory: {
    pathParams: { id: string };
    query: GetIngredientPriceHistoryParams;
    body: never;
    headers: never;
    response: PageIngredientPricePoint;
    error: ErrorResponse;
  };
  getLocation: {
    pathParams: { id: string };
    query: never;
    body: never;
    headers: never;
    response: Location;
    error: ErrorResponse;
  };
  getLocationTablets: {
    pathParams: { id: string };
    query: never;
    body: never;
    headers: never;
    response: TabletStatusList;
    error: ErrorResponse;
  };
  getLosses: {
    pathParams: never;
    query: GetLossesParams;
    body: never;
    headers: never;
    response: LossReport;
    error: ErrorResponse;
  };
  getMe: {
    pathParams: never;
    query: never;
    body: never;
    headers: never;
    response: Me;
    error: ErrorResponse;
  };
  getMenuCategory: {
    pathParams: { id: string };
    query: never;
    body: never;
    headers: never;
    response: MenuCategory;
    error: ErrorResponse;
  };
  getMenuItem: {
    pathParams: { id: string };
    query: GetMenuItemParams;
    body: never;
    headers: never;
    response: MenuItem;
    error: ErrorResponse;
  };
  getModifierGroup: {
    pathParams: { id: string };
    query: never;
    body: never;
    headers: never;
    response: ModifierGroup;
    error: ErrorResponse;
  };
  getOrder: {
    pathParams: { id: string };
    query: never;
    body: never;
    headers: never;
    response: Order;
    error: ErrorResponse;
  };
  getPaymentAccount: {
    pathParams: { id: string };
    query: never;
    body: never;
    headers: never;
    response: PaymentAccount;
    error: ErrorResponse;
  };
  getPayrollEntry: {
    pathParams: { id: string };
    query: never;
    body: never;
    headers: never;
    response: PayrollEntry;
    error: ErrorResponse;
  };
  getPosShiftReport: {
    pathParams: { id: string };
    query: never;
    body: never;
    headers: never;
    response: ShiftReport;
    error: ErrorResponse;
  };
  getPosSnapshot: {
    pathParams: never;
    query: GetPosSnapshotParams;
    body: never;
    headers: never;
    response: PosSnapshot;
    error: ErrorResponse;
  };
  getPurchase: {
    pathParams: { id: string };
    query: never;
    body: never;
    headers: never;
    response: Purchase;
    error: ErrorResponse;
  };
  getPurchaseOrder: {
    pathParams: { id: string };
    query: never;
    body: never;
    headers: never;
    response: PurchaseOrder;
    error: ErrorResponse;
  };
  getQrPayStatus: {
    pathParams: { id: string };
    query: never;
    body: never;
    headers: never;
    response: QrPayStatus;
    error: ErrorResponse;
  };
  getQrRefund: {
    pathParams: { paymentId: string };
    query: never;
    body: never;
    headers: never;
    response: QrRefund;
    error: ErrorResponse;
  };
  getRecipe: {
    pathParams: { id: string };
    query: never;
    body: never;
    headers: never;
    response: Recipe;
    error: ErrorResponse;
  };
  getRecurringExpense: {
    pathParams: { id: string };
    query: never;
    body: never;
    headers: never;
    response: RecurringExpense;
    error: ErrorResponse;
  };
  getReorderSuggestions: {
    pathParams: never;
    query: GetReorderSuggestionsParams;
    body: never;
    headers: never;
    response: ReorderSuggestions;
    error: ErrorResponse;
  };
  getSalesReport: {
    pathParams: never;
    query: GetSalesReportParams;
    body: never;
    headers: never;
    response: SalesReport;
    error: ErrorResponse;
  };
  getSettings: {
    pathParams: never;
    query: never;
    body: never;
    headers: never;
    response: TenantSettings;
    error: ErrorResponse;
  };
  getShiftReport: {
    pathParams: { id: string };
    query: never;
    body: never;
    headers: never;
    response: ShiftReport;
    error: ErrorResponse;
  };
  getStaffMember: {
    pathParams: { id: string };
    query: never;
    body: never;
    headers: never;
    response: Staff;
    error: ErrorResponse;
  };
  getStaffToday: {
    pathParams: { id: string };
    query: never;
    body: never;
    headers: never;
    response: StaffTodayList;
    error: ErrorResponse;
  };
  getStation: {
    pathParams: { id: string };
    query: never;
    body: never;
    headers: never;
    response: Station;
    error: ErrorResponse;
  };
  getStorageArea: {
    pathParams: { id: string };
    query: never;
    body: never;
    headers: never;
    response: StorageArea;
    error: ErrorResponse;
  };
  getSupplier: {
    pathParams: { id: string };
    query: never;
    body: never;
    headers: never;
    response: Supplier;
    error: ErrorResponse;
  };
  getTable: {
    pathParams: { id: string };
    query: never;
    body: never;
    headers: never;
    response: Table;
    error: ErrorResponse;
  };
  getVoidsReport: {
    pathParams: never;
    query: GetVoidsReportParams;
    body: never;
    headers: never;
    response: VoidsReport;
    error: ErrorResponse;
  };
  importPurchaseCfdi: {
    pathParams: never;
    query: never;
    body: BodyImportPurchaseCfdi;
    headers: never;
    response: PurchaseImportResult;
    error: ErrorResponse;
  };
  importPurchasePhoto: {
    pathParams: never;
    query: never;
    body: BodyImportPurchasePhoto;
    headers: never;
    response: PurchaseImportResult;
    error: ErrorResponse;
  };
  listAlerts: {
    pathParams: never;
    query: ListAlertsParams;
    body: never;
    headers: never;
    response: PageAlert;
    error: ErrorResponse;
  };
  listAreas: {
    pathParams: never;
    query: ListAreasParams;
    body: never;
    headers: never;
    response: PageArea;
    error: ErrorResponse;
  };
  listCardTerminals: {
    pathParams: never;
    query: ListCardTerminalsParams;
    body: never;
    headers: never;
    response: PageCardTerminal;
    error: ErrorResponse;
  };
  listClosedShifts: {
    pathParams: never;
    query: ListClosedShiftsParams;
    body: never;
    headers: never;
    response: PageClosedShift;
    error: ErrorResponse;
  };
  listCounts: {
    pathParams: never;
    query: ListCountsParams;
    body: never;
    headers: never;
    response: PageCountSummary;
    error: ErrorResponse;
  };
  listCutovers: {
    pathParams: never;
    query: never;
    body: never;
    headers: never;
    response: PageLocationCutover;
    error: ErrorResponse;
  };
  listDeviceClocks: {
    pathParams: { id: string };
    query: never;
    body: never;
    headers: never;
    response: DeviceClock[];
    error: ErrorResponse;
  };
  listDevices: {
    pathParams: never;
    query: ListDevicesParams;
    body: never;
    headers: never;
    response: PageDevice;
    error: ErrorResponse;
  };
  listDishCosts: {
    pathParams: never;
    query: ListDishCostsParams;
    body: never;
    headers: never;
    response: PageDishCost;
    error: ErrorResponse;
  };
  listExpenseCategories: {
    pathParams: never;
    query: ListExpenseCategoriesParams;
    body: never;
    headers: never;
    response: PageExpenseCategory;
    error: ErrorResponse;
  };
  listExpenses: {
    pathParams: never;
    query: ListExpensesParams;
    body: never;
    headers: never;
    response: PageExpense;
    error: ErrorResponse;
  };
  listFacturaRequests: {
    pathParams: never;
    query: ListFacturaRequestsParams;
    body: never;
    headers: never;
    response: PageFacturaRequest;
    error: ErrorResponse;
  };
  listIngredients: {
    pathParams: never;
    query: ListIngredientsParams;
    body: never;
    headers: never;
    response: PageIngredient;
    error: ErrorResponse;
  };
  listLocations: {
    pathParams: never;
    query: ListLocationsParams;
    body: never;
    headers: never;
    response: PageLocation;
    error: ErrorResponse;
  };
  listMenuCategories: {
    pathParams: never;
    query: ListMenuCategoriesParams;
    body: never;
    headers: never;
    response: PageMenuCategory;
    error: ErrorResponse;
  };
  listMenuItems: {
    pathParams: never;
    query: ListMenuItemsParams;
    body: never;
    headers: never;
    response: PageMenuItem;
    error: ErrorResponse;
  };
  listModifierGroups: {
    pathParams: never;
    query: ListModifierGroupsParams;
    body: never;
    headers: never;
    response: PageModifierGroup;
    error: ErrorResponse;
  };
  listOrders: {
    pathParams: never;
    query: ListOrdersParams;
    body: never;
    headers: never;
    response: PageOrderSummary;
    error: ErrorResponse;
  };
  listPayrollEntries: {
    pathParams: never;
    query: ListPayrollEntriesParams;
    body: never;
    headers: never;
    response: PagePayrollEntry;
    error: ErrorResponse;
  };
  listProductionBatches: {
    pathParams: never;
    query: ListProductionBatchesParams;
    body: never;
    headers: never;
    response: PageProductionBatch;
    error: ErrorResponse;
  };
  listPurchaseOrders: {
    pathParams: never;
    query: ListPurchaseOrdersParams;
    body: never;
    headers: never;
    response: PagePurchaseOrder;
    error: ErrorResponse;
  };
  listPurchases: {
    pathParams: never;
    query: ListPurchasesParams;
    body: never;
    headers: never;
    response: PagePurchaseSummary;
    error: ErrorResponse;
  };
  listRecipes: {
    pathParams: never;
    query: ListRecipesParams;
    body: never;
    headers: never;
    response: PageRecipe;
    error: ErrorResponse;
  };
  listRecurringExpenses: {
    pathParams: never;
    query: ListRecurringExpensesParams;
    body: never;
    headers: never;
    response: PageRecurringExpense;
    error: ErrorResponse;
  };
  listSalesGoals: {
    pathParams: never;
    query: ListSalesGoalsParams;
    body: never;
    headers: never;
    response: PageSalesGoalWeek;
    error: ErrorResponse;
  };
  listSalesReview: {
    pathParams: never;
    query: ListSalesReviewParams;
    body: never;
    headers: never;
    response: PageAnnotatedUnionSalesReviewItemShiftReviewItemFieldInfoAnnotationNoneTypeRequiredTrueDiscriminatorKind;
    error: ErrorResponse;
  };
  listShifts: {
    pathParams: never;
    query: ListShiftsParams;
    body: never;
    headers: never;
    response: PageShift;
    error: ErrorResponse;
  };
  listStaff: {
    pathParams: never;
    query: ListStaffParams;
    body: never;
    headers: never;
    response: PageStaff;
    error: ErrorResponse;
  };
  listStations: {
    pathParams: never;
    query: ListStationsParams;
    body: never;
    headers: never;
    response: PageStation;
    error: ErrorResponse;
  };
  listStock: {
    pathParams: never;
    query: ListStockParams;
    body: never;
    headers: never;
    response: PageStockItem;
    error: ErrorResponse;
  };
  listStockMovements: {
    pathParams: never;
    query: ListStockMovementsParams;
    body: never;
    headers: never;
    response: PageStockMovement;
    error: ErrorResponse;
  };
  listStorageAreas: {
    pathParams: never;
    query: ListStorageAreasParams;
    body: never;
    headers: never;
    response: PageStorageArea;
    error: ErrorResponse;
  };
  listStrayPayments: {
    pathParams: { id: string };
    query: ListStrayPaymentsParams;
    body: never;
    headers: never;
    response: PageStrayPayment;
    error: ErrorResponse;
  };
  listSuppliers: {
    pathParams: never;
    query: ListSuppliersParams;
    body: never;
    headers: never;
    response: PageSupplier;
    error: ErrorResponse;
  };
  listTablePayTokens: {
    pathParams: { id: string };
    query: ListTablePayTokensParams;
    body: never;
    headers: never;
    response: PageTablePayTokenStatus;
    error: ErrorResponse;
  };
  listTables: {
    pathParams: never;
    query: ListTablesParams;
    body: never;
    headers: never;
    response: PageTable;
    error: ErrorResponse;
  };
  listWaste: {
    pathParams: never;
    query: ListWasteParams;
    body: never;
    headers: never;
    response: PageWasteEntry;
    error: ErrorResponse;
  };
  lookUpPairingCode: {
    pathParams: never;
    query: never;
    body: PairingCodeLookup;
    headers: never;
    response: PairingCodeInfo;
    error: ErrorResponse;
  };
  markFacturaRequestDone: {
    pathParams: { id: string };
    query: never;
    body: FacturaDoneIn;
    headers: never;
    response: FacturaRequest;
    error: ErrorResponse;
  };
  pairDevice: {
    pathParams: never;
    query: never;
    body: PairRequest;
    headers: never;
    response: PairResponse;
    error: ErrorResponse;
  };
  pullPosChanges: {
    pathParams: never;
    query: PullPosChangesParams;
    body: never;
    headers: never;
    response: PullResponse;
    error: ErrorResponse;
  };
  pushPosChanges: {
    pathParams: never;
    query: never;
    body: PushRequest;
    headers: PushPosChangesHeaders;
    response: PushResponse;
    error: ErrorResponse;
  };
  putFacturaRequest: {
    pathParams: { id: string };
    query: never;
    body: FacturaRequestIn;
    headers: never;
    response: FacturaRequestAck;
    error: ErrorResponse;
  };
  readImport: {
    pathParams: never;
    query: never;
    body: BodyReadImport;
    headers: never;
    response: ImportCheck;
    error: ErrorResponse;
  };
  receivePurchaseOrder: {
    pathParams: { id: string };
    query: never;
    body: PurchaseOrderReceipt;
    headers: ReceivePurchaseOrderHeaders;
    response: Purchase;
    error: ErrorResponse;
  };
  refundQrPayment: {
    pathParams: { paymentId: string };
    query: never;
    body: QrRefundRequest;
    headers: RefundQrPaymentHeaders;
    response: QrRefund;
    error: ErrorResponse;
  };
  renameDevice: {
    pathParams: { id: string };
    query: never;
    body: DeviceUpdate;
    headers: never;
    response: Device;
    error: ErrorResponse;
  };
  reopenAlert: {
    pathParams: { id: string };
    query: never;
    body: never;
    headers: never;
    response: Alert;
    error: ErrorResponse;
  };
  replaceSalesGoals: {
    pathParams: { locationId: string };
    query: never;
    body: SalesGoalWeekPut;
    headers: never;
    response: SalesGoalWeek;
    error: ErrorResponse;
  };
  reversePurchase: {
    pathParams: { id: string };
    query: never;
    body: never;
    headers: never;
    response: Purchase;
    error: ErrorResponse;
  };
  revokeDevice: {
    pathParams: { id: string };
    query: never;
    body: never;
    headers: never;
    response: void;
    error: ErrorResponse;
  };
  revokeTablePayToken: {
    pathParams: { id: string; tableId: string };
    query: never;
    body: never;
    headers: never;
    response: void;
    error: ErrorResponse;
  };
  saveCountLines: {
    pathParams: { id: string };
    query: never;
    body: CountLinesSave;
    headers: never;
    response: Count;
    error: ErrorResponse;
  };
  setCutover: {
    pathParams: { locationId: string };
    query: never;
    body: CutoverUpdate;
    headers: never;
    response: LocationCutover;
    error: ErrorResponse;
  };
  setItemAvailability: {
    pathParams: { menuItemId: string };
    query: never;
    body: ItemAvailabilityRequest;
    headers: never;
    response: ItemAvailability;
    error: ErrorResponse;
  };
  setStaffPin: {
    pathParams: { id: string };
    query: never;
    body: PinSet;
    headers: never;
    response: void;
    error: ErrorResponse;
  };
  setTableMark: {
    pathParams: { tableId: string };
    query: never;
    body: TableMarkRequest;
    headers: never;
    response: TableMarks;
    error: ErrorResponse;
  };
  startCount: {
    pathParams: never;
    query: never;
    body: CountCreate;
    headers: StartCountHeaders;
    response: Count;
    error: ErrorResponse;
  };
  startPinSession: {
    pathParams: never;
    query: never;
    body: PinSession;
    headers: never;
    response: StaffSession;
    error: ErrorResponse;
  };
  undoCount: {
    pathParams: { id: string };
    query: never;
    body: never;
    headers: never;
    response: void;
    error: ErrorResponse;
  };
  undoImport: {
    pathParams: { id: string };
    query: never;
    body: never;
    headers: never;
    response: void;
    error: ErrorResponse;
  };
  undoWaste: {
    pathParams: { id: string };
    query: never;
    body: never;
    headers: never;
    response: void;
    error: ErrorResponse;
  };
  updateArea: {
    pathParams: { id: string };
    query: never;
    body: AreaUpdate;
    headers: never;
    response: Area;
    error: ErrorResponse;
  };
  updateCardTerminal: {
    pathParams: { id: string };
    query: never;
    body: CardTerminalUpdate;
    headers: never;
    response: CardTerminal;
    error: ErrorResponse;
  };
  updateExpense: {
    pathParams: { id: string };
    query: never;
    body: ExpenseUpdate;
    headers: never;
    response: Expense;
    error: ErrorResponse;
  };
  updateExpenseCategory: {
    pathParams: { id: string };
    query: never;
    body: ExpenseCategoryUpdate;
    headers: never;
    response: ExpenseCategory;
    error: ErrorResponse;
  };
  updateIngredient: {
    pathParams: { id: string };
    query: never;
    body: IngredientUpdate;
    headers: never;
    response: Ingredient;
    error: ErrorResponse;
  };
  updateLocation: {
    pathParams: { id: string };
    query: never;
    body: LocationUpdate;
    headers: never;
    response: Location;
    error: ErrorResponse;
  };
  updateMenuCategory: {
    pathParams: { id: string };
    query: never;
    body: MenuCategoryUpdate;
    headers: never;
    response: MenuCategory;
    error: ErrorResponse;
  };
  updateMenuItem: {
    pathParams: { id: string };
    query: never;
    body: MenuItemUpdate;
    headers: never;
    response: MenuItem;
    error: ErrorResponse;
  };
  updateModifierGroup: {
    pathParams: { id: string };
    query: never;
    body: ModifierGroupUpdate;
    headers: never;
    response: ModifierGroup;
    error: ErrorResponse;
  };
  updatePaymentAccount: {
    pathParams: { id: string };
    query: never;
    body: PaymentAccountUpdate;
    headers: never;
    response: PaymentAccount;
    error: ErrorResponse;
  };
  updatePayrollEntry: {
    pathParams: { id: string };
    query: never;
    body: PayrollEntryUpdate;
    headers: never;
    response: PayrollEntry;
    error: ErrorResponse;
  };
  updatePurchase: {
    pathParams: { id: string };
    query: never;
    body: PurchaseUpdate;
    headers: never;
    response: Purchase;
    error: ErrorResponse;
  };
  updateRecurringExpense: {
    pathParams: { id: string };
    query: never;
    body: RecurringExpenseUpdate;
    headers: never;
    response: RecurringExpense;
    error: ErrorResponse;
  };
  updateSettings: {
    pathParams: never;
    query: never;
    body: TenantSettingsUpdate;
    headers: never;
    response: TenantSettings;
    error: ErrorResponse;
  };
  updateStaffMember: {
    pathParams: { id: string };
    query: never;
    body: StaffUpdate;
    headers: never;
    response: Staff;
    error: ErrorResponse;
  };
  updateStation: {
    pathParams: { id: string };
    query: never;
    body: StationUpdate;
    headers: never;
    response: Station;
    error: ErrorResponse;
  };
  updateStorageArea: {
    pathParams: { id: string };
    query: never;
    body: StorageAreaUpdate;
    headers: never;
    response: StorageArea;
    error: ErrorResponse;
  };
  updateSupplier: {
    pathParams: { id: string };
    query: never;
    body: SupplierUpdate;
    headers: never;
    response: Supplier;
    error: ErrorResponse;
  };
  updateTable: {
    pathParams: { id: string };
    query: never;
    body: TableUpdate;
    headers: never;
    response: Table;
    error: ErrorResponse;
  };
  uploadFile: {
    pathParams: never;
    query: never;
    body: BodyUploadFile;
    headers: never;
    response: StoredFile;
    error: ErrorResponse;
  };
  upsertRecipe: {
    pathParams: never;
    query: never;
    body: RecipeUpsert;
    headers: UpsertRecipeHeaders;
    response: Recipe;
    error: ErrorResponse;
  };
};
