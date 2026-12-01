import { Navigate } from 'react-router';
import { paths } from '../app/paths';
import { q } from '../local/index';
import { useLocal } from '../local/react';
import type { PairedDevice } from '../pairing/pairing';
import { usePairing } from '../pairing/usePairing';
import { LoadingState } from '../ui/States';
import { LockScreen } from './lock/LockScreen';
import { RevokedScreen, StoreErrorScreen } from './pairing/DeviceStates';
import { SignInScreen } from './SignInScreen';

/**
 * What `/entrar` shows, which depends on what this device is (#141):
 *
 * - a paired device with its data: the lock screen (who are you, and your PIN);
 * - a paired device whose first download is not on it yet: back to `/vincular`, which shows
 *   the download and goes on with it;
 * - a device the server no longer knows: what happened, and how to pair it again;
 * - a device that is not paired: the account sign-in (#140; today, TEMPORARY, the demo roles).
 */
export function EntryScreen() {
  const pairing = usePairing();
  if (pairing.status === 'loading') return <Waiting />;
  if (pairing.status === 'unavailable') return <StoreErrorScreen what={pairing.what} />;
  if (pairing.status === 'unpaired') return <SignInScreen />;
  if (pairing.revoked) return <RevokedScreen />;
  return <PairedEntry device={pairing.device} />;
}

/**
 * A paired device. Whether it can sell is read from the device itself (does it hold the
 * snapshot of its location?), not from the network: a POS opens with no connection.
 */
function PairedEntry({ device }: { device: PairedDevice }) {
  const held = useLocal(q.status());
  if (held.isPending) return <Waiting />;
  const ready = held.data?.snapshotAt != null && held.data.location?.id === device.locationId;
  // A database that cannot be read is said by the lock screen, which reads it too.
  if (!ready && held.error === null) return <Navigate to={paths.pair} replace />;
  return <LockScreen device={device} />;
}

function Waiting() {
  return (
    <div className="solo">
      <LoadingState />
    </div>
  );
}
