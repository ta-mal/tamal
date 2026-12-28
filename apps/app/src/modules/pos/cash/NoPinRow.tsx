import type { PosStaff } from '@tamal/api-client';
import { maySeeStaffToday, noPinHint, noPinText, staffWithoutPin } from '../../../local/staffToday';
import { usePosContext } from '../PosContext';

/**
 * #1884 (proposed, recommended default, waiter loop r63): under "Hoy trabajan", a manager reads
 * who is on this location's list with no PIN, so cannot sign in, and what to do. Names only: no
 * PIN, no verifier, no other location's people (the tablet holds its own location's list).
 */
export function NoPinNote({
  staff,
  allowed,
}: {
  staff: readonly PosStaff[] | null | undefined;
  allowed: boolean;
}) {
  const names = allowed ? staffWithoutPin(staff) : [];
  const text = noPinText(names);
  if (text === null) return null;
  return (
    <p className="cash-sub cash-staff cash-nopin" data-testid="cash-no-pin" role="status">
      {text}. {noPinHint(names.length)}
    </p>
  );
}

export function NoPinRow() {
  const pos = usePosContext();
  return (
    <NoPinNote staff={pos?.staff} allowed={pos !== null && maySeeStaffToday(pos.permissions)} />
  );
}
