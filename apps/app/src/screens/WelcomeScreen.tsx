import { S } from '../strings';
import { Shell } from '../ui/Shell';
import type { UnpairedReason } from '../device/tablet';

interface Props {
  /** Set when a manager un-paired this tablet, or the server forgot it. */
  unpaired: UnpairedReason | null;
  onScan: () => void;
  onManager: () => void;
}

/** A tablet that is not paired: scan the manager's QR. */
export function WelcomeScreen({ unpaired, onScan, onManager }: Props) {
  const title =
    unpaired === 'revoked'
      ? S.unpaired.revoked
      : unpaired === 'unknown'
        ? S.unpaired.unknown
        : S.welcome.title;
  return (
    <Shell center>
      <section className="welcome stack" aria-labelledby="welcome-title">
        <QrTiles />
        <h1 id="welcome-title" className="display">
          {title}
        </h1>
        <p className="lead">{unpaired === null ? S.welcome.body : S.unpaired.body}</p>
        <div className="row">
          <button type="button" className="btn btn-primary btn-pos" onClick={onScan}>
            {unpaired === null ? S.welcome.scan : S.unpaired.again}
          </button>
          <button type="button" className="btn btn-ghost btn-pos" onClick={onManager}>
            {S.welcome.manager}
          </button>
        </div>
      </section>
    </Shell>
  );
}

/** A QR finder pattern drawn as tiles: the one picture on the screen, and what to look for. */
function QrTiles() {
  return (
    <div className="qr-tiles" aria-hidden="true">
      {Array.from({ length: 49 }, (_, i) => {
        const r = Math.floor(i / 7);
        const c = i % 7;
        const ring = r === 0 || r === 6 || c === 0 || c === 6;
        const core = r >= 2 && r <= 4 && c >= 2 && c <= 4;
        return <i key={i} className={ring || core ? 'on' : undefined} />;
      })}
    </div>
  );
}
