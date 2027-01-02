import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  canCall,
  centavos,
  decimal,
  hasPermission,
  isCentavos,
  isDecimalString,
  OPERATION_ACCESS,
  permissionOf,
  PERMISSIONS,
  permissionsOfRole,
  ROLE_PERMISSIONS,
  roleHasPermission,
  ROLES,
} from './index';

describe('the generated files', () => {
  // The same promise as the Python side makes for the OpenAPI file: change the contract and
  // forget to regenerate, and this fails. Fix: `pnpm generate:api`.
  it('are what the OpenAPI file gives today', () => {
    const script = fileURLToPath(new URL('../scripts/generate.mjs', import.meta.url));
    const check = spawnSync(process.execPath, [script, '--check'], { encoding: 'utf8' });
    // The script's own message says which file is stale and how to fix it.
    expect(check.status, check.stderr || check.stdout).toBe(0);
  }, 60_000);

  // TM-1931: the contract version is counted from note files once a PR is on main (`GET
  // /v1/health`). A number in these files would make every contract PR rewrite them and clash.
  it('name no contract version, so two contract PRs never clash on them', () => {
    const dir = fileURLToPath(new URL('./generated/', import.meta.url));
    for (const name of readdirSync(dir).filter((file) => file.endsWith('.ts'))) {
      const text = readFileSync(path.join(dir, name), 'utf8');
      expect(text, name).not.toMatch(/\(contract \d+\.\d+\.\d+\)/);
      expect(text, name).not.toMatch(/API_VERSION/);
    }
  });
});

describe('centavos', () => {
  it('accepts whole numbers', () => {
    expect(centavos(2800)).toBe(2800);
    expect(centavos(0)).toBe(0);
    expect(centavos(-150)).toBe(-150);
  });

  it('refuses what cannot be money', () => {
    expect(() => centavos(28.5)).toThrow(RangeError);
    expect(() => centavos(Number.NaN)).toThrow(RangeError);
    expect(() => centavos(Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(() => centavos(2 ** 53)).toThrow(RangeError);
    expect(isCentavos('2800')).toBe(false);
    expect(isCentavos(0.1 + 0.2)).toBe(false);
  });
});

describe('decimal', () => {
  it('accepts the plain decimals of the contract', () => {
    for (const text of ['1.5', '0.168', '34.1', '0.16', '100', '-2.25', '0']) {
      expect(decimal(text)).toBe(text);
    }
  });

  it('refuses everything else', () => {
    for (const text of ['', '1,5', '1.', '.5', '1e3', ' 1.5', '+1', 'NaN', '1.5 kg']) {
      expect(() => decimal(text)).toThrow(RangeError);
    }
    expect(isDecimalString(1.5)).toBe(false);
    expect(isDecimalString('1.5\n')).toBe(false);
  });
});

describe('permissions', () => {
  it('says what each operation needs', () => {
    expect(permissionOf('createMenuItem')).toBe('catalog.write');
    expect(permissionOf('getIncomeStatement')).toBe('finance.read');
    expect(permissionOf('getMe')).toBeNull();
    expect(permissionOf('pushPosChanges')).toBeNull();
  });

  it('says which token each operation carries', () => {
    expect(OPERATION_ACCESS.getMe.auth).toBe('userAuth');
    expect(OPERATION_ACCESS.getPosSnapshot.auth).toBe('deviceAuth');
    expect(OPERATION_ACCESS.pairDevice.auth).toBeNull();
    // Everything under /v1/pos is a device's, and nothing else is.
    const device = Object.entries(OPERATION_ACCESS)
      .filter(([, access]) => access.auth === 'deviceAuth')
      .map(([name]) => name);
    expect(device.sort()).toEqual([
      'createCheckPayLink',
      'getPosShiftReport',
      'getPosSnapshot',
      'getQrRefund',
      'markFacturaRequestDone',
      'pullPosChanges',
      'pushPosChanges',
      'putFacturaRequest',
      'refundQrPayment',
      'setItemAvailability',
      'setTableMark',
      'startPinSession',
    ]);
    // #870: the guest page's routes and the provider's webhook are not the app's.
    const notTheApps = Object.keys(OPERATION_ACCESS).filter((name) => /guest|webhook/i.test(name));
    expect(notTheApps).toEqual([]);
    // Needs no token at all: pairing (the code is the credential) and "is the server there".
    const open = Object.entries(OPERATION_ACCESS)
      .filter(([, access]) => access.auth === null)
      .map(([name]) => name);
    expect(open.sort()).toEqual(['getHealth', 'lookUpPairingCode', 'pairDevice']);
  });

  it('decides what to show from the list the API gave', () => {
    const waiter = permissionsOfRole('waiter');
    expect(canCall(waiter, 'listMenuItems')).toBe(true);
    expect(canCall(waiter, 'createMenuItem')).toBe(false);
    expect(canCall(waiter, 'getIncomeStatement')).toBe(false);
    expect(canCall([], 'getMe')).toBe(true);
    expect(hasPermission(['pos.sell'], 'pos.void')).toBe(false);
    expect(hasPermission([], null)).toBe(true);
  });

  it('knows the roles of the contract', () => {
    expect(Object.keys(ROLE_PERMISSIONS).sort()).toEqual([...ROLES].sort());
    expect([...ROLE_PERMISSIONS.owner].sort()).toEqual([...PERMISSIONS].sort());
    expect(roleHasPermission('manager', 'pos.void')).toBe(true);
    expect(roleHasPermission('manager', 'finance.read')).toBe(false);
    expect(roleHasPermission('cashier', 'pos.pay')).toBe(true);
    expect(roleHasPermission('waiter', 'pos.pay')).toBe(false);
    for (const role of ROLES) {
      for (const permission of ROLE_PERMISSIONS[role]) {
        expect(PERMISSIONS).toContain(permission);
      }
    }
  });
});
