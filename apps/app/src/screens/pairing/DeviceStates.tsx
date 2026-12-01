import { useState } from 'react';
import { Link } from 'react-router';
import { paths } from '../../app/paths';
import { useServices } from '../../app/services';
import { q } from '../../local/index';
import { useLocal } from '../../local/react';
import { ConnectionBanner } from '../../shell/ConnectionBanner';
import { useDocumentTitle } from '../../shell/ScreenHeader';
import { es } from '../../strings';
import { Button, buttonClass } from '../../ui/Button';
import { Icon } from '../../ui/Icon';
import { EmptyState, ErrorState } from '../../ui/States';
import './pairing.css';

/**
 * The app could not read what it needs to know whether this device is paired: its protected
 * store did not answer, or (a paired device in a browser) its database is held by another
 * tab. Nothing is decided: the device may well be paired, with sales on it. It says so and
 * tries again; it never offers to "start over".
 */
export function StoreErrorScreen({ what }: { what: 'credential' | 'database' }) {
  const { pairing } = useServices();
  const title = what === 'database' ? es.pairing.databaseErrorTitle : es.pairing.storeErrorTitle;
  useDocumentTitle(title);
  return (
    <main className="solo">
      <ErrorState
        level={1}
        title={title}
        onRetry={() => {
          // The database is opened once per run of the app: only a new run opens it again.
          if (what === 'database') window.location.reload();
          else void pairing.start();
        }}
      >
        {what === 'database' ? es.pairing.databaseErrorBody : es.pairing.storeErrorBody}
      </ErrorState>
    </main>
  );
}

/**
 * The server said this device is no longer paired (a manager un-paired it). Nobody can sign
 * in and nothing syncs, and the screen says three things plainly: what happened, that what
 * was not sent is still here, and how to go on.
 *
 * Nothing on the device is deleted, here or anywhere: pairing it again to the same location
 * sends what was waiting.
 */
export function RevokedScreen() {
  const { pairing, toasts } = useServices();
  const pending = useLocal(q.outbox());
  const [checking, setChecking] = useState(false);
  useDocumentTitle(es.pairing.revokedTitle);

  const recheck = () => {
    setChecking(true);
    void pairing
      .recheck()
      .then((answer) => {
        const text = {
          // The pairing store has already put the device back: this screen is about to go.
          paired: es.pairing.restored,
          revoked: es.pairing.stillRevoked,
          unreachable: es.pairing.recheckOffline,
          unknown: es.pairing.recheckUnknown,
        }[answer];
        toasts.show({ text, tone: answer === 'paired' ? 'ok' : 'neutral' });
      })
      .finally(() => {
        setChecking(false);
      });
  };

  const waiting = pending.data?.count;

  return (
    <div className="solo-frame">
      <ConnectionBanner />
      <main className="revoked">
        <EmptyState icon="lock" level={1} title={es.pairing.revokedTitle}>
          {es.pairing.revokedBody}
        </EmptyState>
        <div className="revoked-actions">
          {waiting !== undefined && (
            <p className={waiting > 0 ? 'note note-pending' : 'note'}>
              <Icon name={waiting > 0 ? 'alert' : 'check'} />
              <span>
                {waiting > 0
                  ? es.pairing.revokedPending(waiting)
                  : es.pairing.revokedNothingPending}
              </span>
            </p>
          )}
          <Link
            to={paths.pair}
            className={buttonClass({ variant: 'primary', size: 'lg', block: true })}
          >
            {es.pairing.pairAgain}
          </Link>
          <Button size="lg" block disabled={checking} onClick={recheck}>
            {checking ? es.pairing.rechecking : es.pairing.recheck}
          </Button>
          <Link to={paths.diagnostics} className="btn btn-quiet">
            <Icon name="pulse" />
            {es.account.diagnostics}
          </Link>
        </div>
      </main>
    </div>
  );
}
