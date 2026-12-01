import { type Device, isApiError, type LocationRef, type PairingCode } from '@tamal/api-client';
import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useState } from 'react';
import { useServices } from '../../../app/services';
import { apiQuery } from '../../../data/queries';
import { usePairing } from '../../../pairing/usePairing';
import { usePermissions, useUser } from '../../../session/useSession';
import { moduleLabel, sectionText } from '../../../shell/labels';
import { Panes } from '../../../shell/Panes';
import { ScreenHeader } from '../../../shell/ScreenHeader';
import { es, formatTime } from '../../../strings';
import { Button } from '../../../ui/Button';
import { SelectField } from '../../../ui/Field';
import { Icon } from '../../../ui/Icon';
import { Sheet } from '../../../ui/Sheet';
import { ErrorState, LoadingState } from '../../../ui/States';
import { modulePath, visibleSections } from '../../access';
import { SectionList, usePlace } from '../../ModulePlaceholder';
import { moduleById } from '../../registry';
import '../../../printing/print-jobs.css';
import '../printers/printers.css';
import './paired.css';

/**
 * `/dispositivos/vinculados` (#141): the devices that may sell at the restaurant. A manager
 * makes the code that pairs a new one, and un-pairs one that was lost or sold.
 *
 * This is the back office: it asks the server with the person's account (`devices.manage`),
 * not with a device token. A device learns it was un-paired the next time it syncs.
 */

/** "9:42", "0:07": what is left of a code, to the second. */
function clock(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

// ---- the code for a new device -----------------------------------------------------------------

type CodeState =
  | { step: 'idle' }
  | { step: 'asking' }
  | { step: 'ready'; code: PairingCode }
  | { step: 'failed'; reason: string | null };

function CodeSheet({
  locations,
  onClose,
}: {
  locations: readonly LocationRef[];
  onClose: () => void;
}) {
  const { api } = useServices();
  const [locationId, setLocationId] = useState(locations[0]?.id ?? '');
  const [state, setState] = useState<CodeState>({ step: 'idle' });
  const [now, setNow] = useState(() => Date.now());

  const generate = useCallback(() => {
    if (locationId === '') return;
    setState({ step: 'asking' });
    api.call('createPairingCode', { body: { location_id: locationId } }).then(
      (code) => {
        setNow(Date.now());
        setState({ step: 'ready', code });
      },
      (error: unknown) => {
        setState({ step: 'failed', reason: isApiError(error) ? error.messageEs : null });
      },
    );
  }, [api, locationId]);

  // The time left counts down while a code is on screen.
  const counting = state.step === 'ready';
  useEffect(() => {
    if (!counting) return;
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => {
      clearInterval(timer);
    };
  }, [counting]);

  const left = state.step === 'ready' ? Date.parse(state.code.expires_at) - now : 0;
  const expired = state.step === 'ready' && left <= 0;

  return (
    <Sheet
      open
      onClose={onClose}
      title={es.pairedDevices.codeTitle}
      footer={
        state.step === 'ready' ? (
          <Button variant="primary" block onClick={onClose}>
            {es.pairedDevices.done}
          </Button>
        ) : (
          <Button
            variant="primary"
            block
            disabled={state.step === 'asking' || locationId === ''}
            onClick={generate}
          >
            {state.step === 'asking' ? es.pairedDevices.generating : es.pairedDevices.generate}
          </Button>
        )
      }
    >
      {state.step !== 'ready' && locations.length > 1 && (
        <SelectField
          label={es.pairedDevices.codeLocation}
          value={locationId}
          options={locations.map((location) => ({ value: location.id, label: location.name }))}
          onChange={setLocationId}
        />
      )}
      {state.step !== 'ready' && (
        <p className="note">
          <Icon name="info" />
          <span>{es.pairedDevices.codeOnce}</span>
        </p>
      )}

      {state.step === 'ready' && (
        <div className="pair-code-show">
          <p className="muted">{es.pairedDevices.codeLead}</p>
          {/* Shown in two groups of three; read out digit by digit. */}
          <p className="pair-code-digits">
            <span aria-hidden="true">{state.code.code.slice(0, 3)}</span>
            <span aria-hidden="true">{state.code.code.slice(3)}</span>
            <span className="sr-only">{es.pairedDevices.codeSpoken(state.code.code)}</span>
          </p>
          <p className={expired ? 'note note-danger' : 'note'} role="status">
            <Icon name={expired ? 'alert' : 'info'} />
            <span className="num">
              {expired
                ? es.pairedDevices.codeExpired
                : `${es.pairedDevices.codeExpires(clock(left))} ${es.pairedDevices.codeOnce}`}
            </span>
          </p>
          <Button block onClick={generate}>
            {es.pairedDevices.newCode}
          </Button>
        </div>
      )}

      <div role="alert">
        {state.step === 'failed' && (
          <p className="note note-danger">
            <Icon name="alert" />
            <span>
              {es.pairedDevices.codeFailed}
              {state.reason === null ? '' : ` ${state.reason}`}
            </span>
          </p>
        )}
      </div>
    </Sheet>
  );
}

// ---- un-pairing one ----------------------------------------------------------------------------

function UnpairSheet({ device, onClose }: { device: Device; onClose: () => void }) {
  const { api, toasts, queryClient } = useServices();
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);

  const unpair = () => {
    setSending(true);
    setFailed(false);
    api.call('revokeDevice', { path: { id: device.id } }).then(
      () => {
        toasts.show({ text: es.pairedDevices.unpaired(device.name), tone: 'ok' });
        void queryClient.invalidateQueries({ queryKey: ['listDevices'] });
        onClose();
      },
      () => {
        setFailed(true);
        setSending(false);
      },
    );
  };

  return (
    <Sheet
      open
      onClose={onClose}
      title={es.pairedDevices.unpairTitle(device.name)}
      footer={
        <>
          <Button onClick={onClose}>{es.pairedDevices.keep}</Button>
          {/* Its own look: the solid red of `btn-danger` is too light for its text in dark. */}
          <button type="button" className="btn btn-unpair" disabled={sending} onClick={unpair}>
            {sending ? es.pairedDevices.unpairing : es.pairedDevices.unpairConfirm}
          </button>
        </>
      }
    >
      <p>{es.pairedDevices.unpairBody}</p>
      <p className="note">
        <Icon name="info" />
        <span>{es.pairedDevices.unpairLost}</span>
      </p>
      <div role="alert">
        {failed && (
          <p className="note note-danger">
            <Icon name="alert" />
            <span>{es.pairedDevices.unpairFailed}</span>
          </p>
        )}
      </div>
    </Sheet>
  );
}

// ---- the screen --------------------------------------------------------------------------------

export function PairedDevicesScreen() {
  const module = moduleById('devices');
  const sections = visibleSections(module, usePermissions());
  const text = sectionText(module, { id: 'paired' });
  const place = usePlace();
  const user = useUser();
  const { api } = useServices();
  const pairing = usePairing();
  const devices = useQuery(apiQuery(api, 'listDevices'));
  const [codeOpen, setCodeOpen] = useState(false);
  const [unpairing, setUnpairing] = useState<Device | null>(null);
  const thisDeviceId = pairing.status === 'paired' ? pairing.device.deviceId : null;

  const main = (
    <div className="pane-pad printers">
      <section className="printers-list" aria-labelledby="paired-title">
        <div className="printers-head">
          <div className="panel-text">
            <h2 id="paired-title">{es.pairedDevices.listTitle}</h2>
            <p>{text.description}</p>
          </div>
          <Button
            variant="primary"
            icon="plus"
            onClick={() => {
              setCodeOpen(true);
            }}
          >
            {es.pairedDevices.add}
          </Button>
        </div>

        {devices.isPending ? (
          <LoadingState />
        ) : devices.isError ? (
          <ErrorState onRetry={() => void devices.refetch()}>
            {es.pairedDevices.loadFailed}
          </ErrorState>
        ) : devices.data.items.length === 0 ? (
          <div className="panel printers-empty">
            <span className="state-icon">
              <Icon name="tablet" />
            </span>
            <h3>{es.pairedDevices.emptyTitle}</h3>
            <p>{es.pairedDevices.emptyBody}</p>
          </div>
        ) : (
          <ul className="printer-cards" aria-label={es.pairedDevices.listLabel}>
            {devices.data.items.map((device) => (
              <li key={device.id} className="panel paired-device" aria-label={device.name}>
                <div className="printer-head">
                  <span className="panel-icon">
                    <Icon name="tablet" />
                  </span>
                  <div className="panel-text">
                    <h3>{device.name}</h3>
                    <p className="printer-meta">
                      {es.pairedDevices.detail(
                        es.pairedDevices.platforms[device.platform],
                        device.folio_prefix,
                      )}
                    </p>
                    <p className="printer-meta">
                      {device.last_seen_at == null
                        ? es.pairedDevices.neverSeen
                        : es.pairedDevices.lastSeen(formatTime(device.last_seen_at))}
                    </p>
                  </div>
                  {device.revoked_at != null ? (
                    <span className="status-pill status-pill-danger">
                      {es.pairedDevices.revoked}
                    </span>
                  ) : (
                    device.id === thisDeviceId && (
                      <span className="status-pill status-pill-ok">
                        {es.pairedDevices.thisDevice}
                      </span>
                    )
                  )}
                </div>
                {device.revoked_at == null && (
                  <div className="paired-actions">
                    <Button
                      aria-label={es.pairedDevices.unpairLabel(device.name)}
                      onClick={() => {
                        setUnpairing(device);
                      }}
                    >
                      {es.pairedDevices.unpair}
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );

  return (
    <>
      <ScreenHeader
        title={text.label}
        wideTitle={moduleLabel(module)}
        subtitle={place}
        {...(sections.length > 1
          ? { back: { to: modulePath(module), label: es.common.back } }
          : {})}
      />
      <Panes
        {...(sections.length > 1
          ? {
              listLabel: es.placeholder.sectionsTitle,
              list: <SectionList module={module} sections={sections} />,
            }
          : {})}
        main={main}
      />
      {codeOpen && (
        <CodeSheet
          locations={user.locations}
          onClose={() => {
            setCodeOpen(false);
          }}
        />
      )}
      {unpairing !== null && (
        <UnpairSheet
          device={unpairing}
          onClose={() => {
            setUnpairing(null);
          }}
        />
      )}
    </>
  );
}
