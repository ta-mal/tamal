import { ApiError, type Role, ROLES, type Staff } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { S } from '../../strings';
import { checkPin, clearsPin, isPinTaken, peopleAt, rolesYouMayGive } from './staff';

const person = (
  id: string,
  display_name: string,
  role: Role,
  location_ids: string[] = ['loc-a'],
  is_active = true,
): Staff => ({
  id,
  display_name,
  role,
  location_ids,
  is_active,
  has_pin: true,
  version: 1,
  editable: true,
});

describe('the note after a person with a PIN moves out of this place (TM-737)', () => {
  const say = S.admin.staff.savedMovedNoPin;
  it('says "su otra sucursal" when there is one other place', () => {
    expect(say('Beto', 1)).toBe(
      'Se guardaron los cambios de Beto, que ya no está en esta sucursal. Su PIN se borró: ponle uno nuevo desde su otra sucursal.',
    );
  });
  it('says "una de sus otras sucursales" when there are two or more', () => {
    expect(say('Beto', 2)).toBe(
      'Se guardaron los cambios de Beto, que ya no está en esta sucursal. Su PIN se borró: ponle uno nuevo desde una de sus otras sucursales.',
    );
  });
});

describe('who may give which role (the API rule of 20261212235000_staff_writes.sql)', () => {
  it('an owner gives every role but support', () => {
    expect(rolesYouMayGive('owner')).toEqual([
      'owner',
      'admin',
      'manager',
      'cashier',
      'waiter',
      'kitchen',
    ]);
  });

  it('an admin gives the same but never owner', () => {
    expect(rolesYouMayGive('admin')).toEqual(['admin', 'manager', 'cashier', 'waiter', 'kitchen']);
  });

  it('a manager gives only cashier, waiter and kitchen', () => {
    expect(rolesYouMayGive('manager')).toEqual(['cashier', 'waiter', 'kitchen']);
  });

  it('nobody gives support, and a role without staff.manage gives nothing', () => {
    for (const role of ROLES) expect(rolesYouMayGive(role)).not.toContain('support');
    expect(rolesYouMayGive('cashier')).toEqual([]);
    expect(rolesYouMayGive('waiter')).toEqual([]);
    expect(rolesYouMayGive('kitchen')).toEqual([]);
    expect(rolesYouMayGive('support')).toEqual([]);
  });
});

describe('the people of one location', () => {
  it('lists the active people linked to it, by name, numbers in order', () => {
    const staff = [
      person('1', 'Beto', 'cashier'),
      person('2', 'ana', 'waiter'),
      person('3', 'Chuy', 'kitchen', ['loc-b']),
      person('4', 'Dora', 'waiter', ['loc-a', 'loc-b']),
      person('5', 'Elsa', 'waiter', ['loc-a'], false),
      person('6', 'Mesero 10', 'waiter'),
      person('7', 'Mesero 2', 'waiter'),
    ];
    expect(peopleAt(staff, 'loc-a').map((p) => p.id)).toEqual(['2', '1', '4', '7', '6']);
    expect(peopleAt(staff, 'loc-b').map((p) => p.id)).toEqual(['3', '4']);
  });

  it('lists the deactivated ones of that location when asked (TM-694)', () => {
    const staff = [
      person('1', 'Beto', 'cashier'),
      person('5', 'Elsa', 'waiter', ['loc-a'], false),
      person('8', 'Abel', 'waiter', ['loc-a'], false),
      person('9', 'Zoe', 'waiter', ['loc-b'], false),
    ];
    expect(peopleAt(staff, 'loc-a', 'inactive').map((p) => p.id)).toEqual(['8', '5']);
    expect(peopleAt(staff, 'loc-a', 'active').map((p) => p.id)).toEqual(['1']);
  });
});

describe('adding a location removes the PIN (TM-694)', () => {
  it('is true only for a person with a PIN who gets a place they did not have', () => {
    const withPin = person('1', 'Beto', 'cashier', ['a']);
    expect(clearsPin(withPin, ['a', 'b'])).toBe(true);
    expect(clearsPin(withPin, ['b'])).toBe(true);
    expect(clearsPin(withPin, ['a'])).toBe(false);
    expect(clearsPin({ ...withPin, location_ids: ['a', 'b'] }, ['a'])).toBe(false);
    expect(clearsPin({ ...withPin, has_pin: false }, ['a', 'b'])).toBe(false);
  });
});

describe('a PIN typed twice', () => {
  it('takes 4 to 6 digits typed the same twice', () => {
    expect(checkPin('1234', '1234')).toBe('ok');
    expect(checkPin('123456', '123456')).toBe('ok');
  });

  it('refuses anything that is not 4 to 6 digits', () => {
    for (const pin of ['', '123', '1234567', '12a4', ' 1234', '１２３４', '12.4']) {
      expect(checkPin(pin, pin)).toBe('format');
    }
  });

  it('refuses two different PINs', () => {
    expect(checkPin('1234', '1243')).toBe('mismatch');
    expect(checkPin('1234', '')).toBe('mismatch');
  });
});

describe('a PIN a colleague already uses', () => {
  const answer = (status: number, field: string | null) =>
    new ApiError({
      operation: 'setStaffPin',
      code: status === 409 ? 'conflict' : 'validation_error',
      status,
      message: 'x',
      messageEs: 'x',
      details: field === null ? [] : [{ field, message: 'taken' }],
    });

  it('is a 409 that names the pin field', () => {
    expect(isPinTaken(answer(409, 'pin'))).toBe(true);
  });

  it('is not any other conflict or error', () => {
    expect(isPinTaken(answer(409, null))).toBe(false);
    expect(isPinTaken(answer(422, 'pin'))).toBe(false);
    expect(isPinTaken(new Error('boom'))).toBe(false);
  });
});
