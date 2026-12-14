import type { UnpairedReason } from '../device/tablet';
import { useSyncState } from '../local/store';
import { S } from '../strings';
import { Shell } from '../ui/Shell';
import { StatusPanel } from '../ui/StatusPanel';

interface Props {
  /** Set when a manager un-paired this tablet, or the server forgot it. */
  unpaired: UnpairedReason | null;
  /** Opened from a pairing link whose code is damaged or cut. */
  badLink: boolean;
  onScan: () => void;
  /** A register with no camera types the manager's code instead (#319). */
  onType: () => void;
  onManager: () => void;
}

/** A tablet that is not paired: scan the manager's QR. */
export function WelcomeScreen({ unpaired, badLink, onScan, onType, onManager }: Props) {
  const [title, lead] = badLink
    ? [S.pairing.titles.invalid, S.scan.notTamal]
    : unpaired === 'revoked'
      ? [S.unpaired.revoked, S.unpaired.body]
      : unpaired === 'unknown'
        ? [S.unpaired.unknown, S.unpaired.body]
        : [S.welcome.title, S.welcome.body];
  const { leftover } = useSyncState();
  return (
    <Shell center>
      <StatusPanel title={title} lead={lead} tone={badLink ? 'error' : 'primary'}>
        {leftover && (
          <p role="alert" className="notice" data-testid="leftover">
            {S.unpaired.leftover}
          </p>
        )}
        <button type="button" className="btn btn-primary btn-pos" onClick={onScan}>
          {badLink ? S.pairing.otherQr : unpaired === null ? S.welcome.scan : S.unpaired.again}
        </button>
        <button type="button" className="btn btn-outline btn-pos" onClick={onType}>
          {S.welcome.noCamera}
        </button>
        <button type="button" className="btn btn-outline btn-pos" onClick={onManager}>
          {S.welcome.manager}
        </button>
      </StatusPanel>
    </Shell>
  );
}
