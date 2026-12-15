/**
 * The Tamal API for TypeScript.
 *
 * - The models, as types: `import type { MenuItem, Order, Me } from '@tamal/api-client'`.
 *   They are generated from `packages/api-contracts/openapi/tamal.v1.json` into
 *   `src/generated/` (`pnpm generate:api`; a test fails when they are stale). Never edit them
 *   and never retype a model by hand.
 * - `createApiClient`: one typed `fetch` wrapper for every operation (`client.ts`).
 * - `centavos` and `decimal`: the only way to make money and decimal values (`wire.ts`).
 * - `canCall`, `hasPermission`, `ROLE_PERMISSIONS`: what a role may see (`permissions.ts`).
 */
export type * from './generated/schemas';
export type { OperationName, OperationTypes } from './generated/operations';
export {
  API_VERSION,
  type AuthScheme,
  OPERATION_ACCESS,
  type OperationAccess,
  PERMISSIONS,
  ROLE_PERMISSIONS,
  ROLES,
} from './generated/contract';

export {
  type ApiClient,
  type ApiClientConfig,
  type CallArgs,
  type CallOptions,
  createApiClient,
  type IdempotentOperation,
  type ItemOf,
  MOCK_API_BASE_URL,
  newIdempotencyKey,
  type PagedOperation,
  type ResponseOf,
  type TokenProvider,
} from './client';
export {
  ApiError,
  type ApiErrorCode,
  clientError,
  type ClientErrorCode,
  isApiError,
} from './errors';
export {
  canCall,
  hasPermission,
  permissionOf,
  permissionsOfRole,
  roleHasPermission,
} from './permissions';
export { centavos, decimal, isCentavos, isDecimalString } from './wire';
