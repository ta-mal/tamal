import { type SyntheticEvent, useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router';
import { paths } from '../../app/paths';
import { useServices } from '../../app/services';
import { useConnectionStatus } from '../../connectivity/useConnectivity';
import { q } from '../../local/index';
import { useLocal, useSync } from '../../local/react';
import type { SyncState } from '../../local/sync';
import {
  type PairedDevice as PairedDeviceInfo,
  type PairFailure,
  PairingError,
} from '../../pairing/pairing';
import { usePairing } from '../../pairing/usePairing';
import { ConnectionBanner } from '../../shell/ConnectionBanner';
import { useDocumentTitle } from '../../shell/ScreenHeader';
import { es } from '../../strings';
import { Button } from '../../ui/Button';
import { TextField } from '../../ui/Field';
import { Icon } from '../../ui/Icon';
import { LoadingState } from '../../ui/States';
import { StoreErrorScreen } from './DeviceStates';
import '../lock/lock.css';
import './pairing.css';

/**
 * Pairing this device (#141), at `/vincular`. Three moments, one screen:
 *
 * 1. **The code.** A manager's six digits and a name for the device.
 * 2. **The first download.** The device is paired; its menu, tables and people are coming.
 *    A device that was closed, or lost its network, in the middle of this opens here again
 *    and goes on by itself: there is nothing to type twice.
 * 3. **Ready.** Everything needed to sell is on the device.
 *
 * It is also where a device that was un-paired is paired again.
 */
export function PairingScreen() {
  const state = usePairing();
  if (state.status === 'loading') {
    return (
      <div className="solo">
        <LoadingState />
      </div>
    );
  }
  if (state.status === 'unavailable') return <StoreErrorScreen what={state.what} />;
  if (state.status === 'paired' && !state.revoked) return <PairedDevice device={state.device} />;
  return <CodeForm lostData={state.status === 'unpaired' && state.lostData} />;
}

/**
 * A paired device on the pairing screen: its first download, unless it already had its data
 * when the screen opened. Then there is nothing to do here, and it goes to its lock screen.
 */
function PairedDevice({ device }: { device: PairedDeviceInfo }) {
  const sync = useSync();
  const held = useLocal(q.status());
  const [openedReady, setOpenedReady] = useState<boolean | null>(null);
  // Decided once, by the first look at what the device holds.
  if (openedReady === null && !held.isPending) {
    setOpenedReady(held.data?.snapshotAt != null && held.data.location?.id === device.locationId);
  }
  if (openedReady === null) {
    return (
      <div className="solo">
        <LoadingState />
      </div>
    );
  }
  if (openedReady) return <Navigate to={paths.signIn} replace />;
  return <Preparing device={device} sync={sync} />;
}

// ---- 1. the code ------------------------------------------------------------------------------

function CodeForm({ lostData }: { lostData: boolean }) {
  const { pairing, platform } = useServices();
  const connection = useConnectionStatus();
  const pending = useLocal(q.outbox());
  const held = useLocal(q.status());
  const [code, setCode] = useState('');
  const [name, setName] = useState<string>(es.pairing.defaultNames[platform.kind]);
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<PairFailure | null>(null);
  useDocumentTitle(es.pairing.title);

  const complete = /^[0-9]{6}$/.test(code) && name.trim() !== '';
  const waitingChanges = pending.data?.count ?? 0;

  const submit = (event: SyntheticEvent) => {
    event.preventDefault();
    if (!complete || sending) return;
    setSending(true);
    setFailure(null);
    // When it works the device is paired, and this screen shows the download instead.
    pairing
      .pair({ code, name })
      .catch((error: unknown) => {
        setFailure(error instanceof PairingError ? error.reason : 'failed');
        // A code that did not work is typed again, not corrected: most are one-time.
        if (!(error instanceof PairingError) || error.reason !== 'offline') setCode('');
      })
      .finally(() => {
        setSending(false);
      });
  };

  return (
    <div className="solo-frame">
      <ConnectionBanner />
      <main className="lock pair">
        <header className="lock-head">
          <span className="mark mark-lg" aria-hidden="true">
            t
          </span>
          <h1>{es.pairing.title}</h1>
          <p className="muted">{es.pairing.lead}</p>
        </header>

        <form className="pair-form" onSubmit={submit} noValidate>
          {lostData && (
            <p className="note">
              <Icon name="info" />
              <span>{es.pairing.lostData}</span>
            </p>
          )}
          {waitingChanges > 0 && (
            <p className="note">
              <Icon name="info" />
              <span>
                {es.pairing.pendingWarning(waitingChanges, held.data?.location?.name ?? null)}
              </span>
            </p>
          )}

          <div className="pair-code">
            <TextField
              label={es.pairing.codeLabel}
              hint={es.pairing.codeHint}
              value={code}
              inputMode="numeric"
              pattern="[0-9]*"
              // A code is typed once and thrown away: nothing should offer to remember it.
              autoComplete="one-time-code"
              autoCorrect="off"
              spellCheck={false}
              maxLength={6}
              enterKeyHint="next"
              onChange={(event) => {
                setCode(event.target.value.replace(/\D/g, '').slice(0, 6));
                setFailure(null);
              }}
            />
          </div>
          <TextField
            label={es.pairing.nameLabel}
            hint={es.pairing.nameHint}
            value={name}
            maxLength={60}
            autoComplete="off"
            enterKeyHint="go"
            onChange={(event) => {
              setName(event.target.value);
            }}
          />

          <div role="alert">
            {failure !== null && (
              <p className="note note-danger">
                <Icon name="alert" />
                <span>{es.pairing.errors[failure]}</span>
              </p>
            )}
          </div>

          <Button
            type="submit"
            variant="primary"
            size="lg"
            block
            disabled={!complete || sending || connection === 'offline'}
          >
            {sending && <span className="spinner" aria-hidden="true" />}
            {sending ? es.pairing.submitting : es.pairing.submit}
          </Button>
        </form>

        <footer className="lock-foot">
          {/* TEMPORARY: the account login of #140 goes behind this; today it is the demo. */}
          <Link to={paths.signIn} className="btn btn-quiet">
            <Icon name="users" />
            {es.pairing.account}
          </Link>
          <Link to={paths.diagnostics} className="btn btn-quiet">
            <Icon name="pulse" />
            {es.account.diagnostics}
          </Link>
        </footer>
      </main>
    </div>
  );
}

// ---- 2 and 3. the first download, and ready ---------------------------------------------------

type StepState = 'done' | 'now' | 'next' | 'stopped';

interface StepProps {
  state: StepState;
  title: string;
  detail?: string | undefined;
}

function Step({ state, title, detail }: StepProps) {
  const label = {
    done: es.pairing.stepDone,
    now: es.pairing.stepNow,
    next: es.pairing.stepNext,
    stopped: es.pairing.stepStopped,
  }[state];
  return (
    <li className={`pair-step is-${state}`}>
      <span className="pair-step-mark" aria-hidden="true">
        {state === 'done' && <Icon name="check" />}
        {state === 'now' && <span className="spinner" />}
        {state === 'stopped' && <Icon name="cloudOff" />}
      </span>
      <span className="pair-step-text">
        <b>
          {title}
          <span className="sr-only">: {label}</span>
        </b>
        {detail !== undefined && <small>{detail}</small>}
      </span>
    </li>
  );
}

/** What is stopping the download, in words, or null while it is simply going on. */
function problemText(sync: SyncState): string | null {
  switch (sync.problem) {
    case 'unreachable':
      return es.pairing.waitingNetwork;
    case 'upgradeRequired':
      return es.pairing.upgradeRequired;
    case 'otherLocation':
      return es.pairing.otherLocation;
    case 'failed':
      return es.pairing.downloadFailed;
    // `unauthenticated`: the pairing store checks it and, if so, shows the un-paired screen.
    default:
      return null;
  }
}

function Preparing({ device, sync }: { device: PairedDeviceInfo; sync: SyncState }) {
  const services = useServices();
  const navigate = useNavigate();
  const counts = useLocal(q.counts());
  const ready = sync.hasSnapshot === true;
  const problem = ready ? null : problemText(sync);
  useDocumentTitle(ready ? es.pairing.readyTitle : es.pairing.preparingTitle);

  return (
    <div className="solo-frame">
      <ConnectionBanner />
      <main className="lock pair">
        <header className="lock-head">
          <span className="mark mark-lg" aria-hidden="true">
            t
          </span>
          <h1>{ready ? es.pairing.readyTitle : es.pairing.preparingTitle}</h1>
          {ready && <p className="muted">{es.pairing.readyBody}</p>}
        </header>

        <div className="pair-progress">
          <ol className="pair-steps" aria-label={es.pairing.stepsLabel}>
            <Step
              state="done"
              title={es.pairing.stepPaired}
              detail={es.pairing.stepPairedDetail(device.name, device.folioPrefix)}
            />
            <Step
              state={ready ? 'done' : problem === null ? 'now' : 'stopped'}
              title={es.pairing.stepDownload}
              detail={
                ready
                  ? counts.data === undefined
                    ? undefined
                    : es.pairing.stepDownloadDone(
                        counts.data.menuItems,
                        counts.data.tables,
                        counts.data.staff,
                      )
                  : problem === null
                    ? es.pairing.stepDownloadBusy
                    : undefined
              }
            />
            <Step state={ready ? 'done' : 'next'} title={es.pairing.stepReady} />
          </ol>

          {/* No value while it downloads: the bar moves but promises no percentage. */}
          <progress
            className="pair-bar"
            aria-label={es.pairing.progressLabel}
            {...(ready ? { value: 1, max: 1 } : problem === null ? {} : { value: 0, max: 1 })}
          />

          <div role="status">
            {problem !== null && (
              <p className="note">
                <Icon name="cloudOff" />
                <span>{problem}</span>
              </p>
            )}
          </div>

          {ready ? (
            <Button
              variant="primary"
              size="lg"
              block
              onClick={() => void navigate(paths.signIn, { replace: true })}
            >
              {es.pairing.continue}
            </Button>
          ) : (
            problem !== null && (
              <Button
                size="lg"
                block
                disabled={sync.phase !== 'idle'}
                onClick={() => {
                  services.connectivity.checkNow();
                  void services.sync.syncNow();
                }}
              >
                {es.pairing.retry}
              </Button>
            )
          )}
        </div>

        {/* Keeps the block above in the middle of a tall screen. */}
        <div className="lock-foot" />
      </main>
    </div>
  );
}
