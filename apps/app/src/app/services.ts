import { type ApiClient, createApiClient } from '@tamal/api-client';
import type { QueryClient } from '@tanstack/react-query';
import { createContext, useContext } from 'react';
import { getApiBaseUrl } from '../config';
import {
  type Connectivity,
  connectionStatus,
  createConnectivity,
  observeApi,
} from '../connectivity/connectivity';
import { createQueryClient, followConnectivity } from '../data/queries';
import { createDemoPairing, type DevicePairing } from '../local/demoPairing';
import { createLocalStore, type LocalStore } from '../local/index';
import { createPusher, type Pusher } from '../local/push';
import { connectLocalQueries } from '../local/react';
import { createSyncEngine, type SyncEngine } from '../local/sync';
import { getPlatform, type Platform } from '../platform';
import { createPrinting, type Printing } from '../printing/service';
import { createDemoAuth, type DemoAuthProvider } from '../session/demoAuth';
import { createSession, type Session } from '../session/session';
import { es } from '../strings';
import { createToasts, type Toasts } from '../ui/toasts';

/**
 * The parts of the app that exist once and that everything else shares, built in one place
 * so it is plain what depends on what. Components reach them with `useServices()`; code
 * outside React (the sync loop of #142) receives the ones it needs.
 */
export interface Services {
  platform: Platform;
  /** The contract's client. Every call carries the session's token and reports connectivity. */
  api: ApiClient;
  /** TEMPORARY provider (demo roles). #140 and #141 put theirs here. */
  auth: DemoAuthProvider;
  session: Session;
  connectivity: Connectivity;
  queryClient: QueryClient;
  toasts: Toasts;
  /** The local database of the POS: what its screens read and write (docs/tamal/06-local-data.md). */
  local: LocalStore;
  /** Keeps `local` in step with the server. */
  sync: SyncEngine;
  /** TEMPORARY: which location this device sells at. #141 puts the real pairing here. */
  pairing: DevicePairing;
  /** Every ticket goes through here: the printers of this device and the print queue (#167). */
  printing: Printing;
  /** Sends what was sold on this device to the server, and says how that is going (#143). */
  pusher: Pusher;
}

export function createServices(): Services {
  const platform = getPlatform();
  const toasts = createToasts();

  // The client asks the provider for a token on every call, and the provider asks the client
  // who a token belongs to. Each gets a function, so neither needs the other to exist first.
  const auth = createDemoAuth({
    secrets: platform.secrets,
    prefs: platform.prefs,
    fetchMe: () => api.call('getMe'),
    startAs: import.meta.env.VITE_DEMO_ROLE,
  });
  const connectivity: Connectivity = createConnectivity({
    probe: () => api.call('getMe', { timeoutMs: 5000 }),
  });
  const api = observeApi(
    createApiClient({
      baseUrl: getApiBaseUrl,
      getToken: auth.getToken,
      appVersion: platform.app.version,
      timeoutMs: 8000,
    }),
    connectivity.reportApi,
  );

  const session = createSession(auth);
  const queryClient = createQueryClient();
  followConnectivity(connectivity);

  // The server is back: ask who this is again, because a role may have changed meanwhile.
  let wasOnline = true;
  connectivity.subscribe(() => {
    const online = connectionStatus(connectivity.getState()) === 'online';
    if (online && !wasOnline) void refreshSession();
    wasOnline = online;
  });

  // Someone else is using the app now: nothing read for the last person may be shown.
  let userId: string | null = null;
  session.subscribe(() => {
    const state = session.getState();
    const next = state.status === 'signedIn' ? state.user.id : null;
    if (next !== userId) queryClient.clear();
    userId = next;
  });

  async function refreshSession(): Promise<void> {
    if ((await session.refresh()) === 'ended') {
      toasts.show({ text: es.signIn.sessionEnded, tone: 'error' });
    }
  }

  // The POS reads and writes the device, never the network. Opening the database waits until
  // something asks for it, so a person who only uses the ERP never loads SQLite.
  const local = createLocalStore({ open: () => platform.openDatabase() });
  const pairing = createDemoPairing(platform.prefs, local);
  const sync = createSyncEngine({
    api,
    local,
    connectivity,
    context: pairing.context,
    onContextChange: pairing.subscribe,
    lifecycle: platform.lifecycle,
  });
  connectLocalQueries(local, queryClient);

  // #143: what was sold here goes to the server, in the sync engine's own lane (push, then
  // pull). It only knows the session layer as "ask who this is again" (`AuthProvider`).
  const pusher = createPusher({ api, local, auth });
  sync.setPusher(pusher);

  // TEMPORARY, with the demo sign-in: a device is "paired" to the location of the first
  // person who signs in with a POS role. #141 pairs it for real.
  session.subscribe(() => {
    const state = session.getState();
    if (state.status !== 'signedIn' || state.user.location === null) return;
    if (!state.user.permissions.some((permission) => permission.startsWith('pos.'))) return;
    if (pairing.context() !== null) return;
    // A database that cannot be opened is said by the screens that read it, not here.
    void pairing.connect(state.user.location.id).catch(() => undefined);
  });

  const printing = createPrinting({
    platform,
    toasts,
    // #143: a ticket that failed, went elsewhere or was printed again is part of its order.
    recordTicket: (staffId, orderId, kind, what) =>
      local.actingAs(staffId).recordTicket(orderId, kind, what),
  });

  return {
    platform,
    api,
    auth,
    session,
    connectivity,
    queryClient,
    toasts,
    local,
    sync,
    pairing,
    printing,
    pusher,
  };
}

/** Starts what runs for the life of the app. Called once, before the first render. */
export function startServices(services: Services): void {
  services.connectivity.start();
  services.sync.start();
  services.printing.start();
  void services.session.start().then(async () => {
    // What the device remembered opened the app; now check it with the server, quietly.
    if ((await services.session.refresh()) === 'ended') {
      services.toasts.show({ text: es.signIn.sessionEnded, tone: 'error' });
    }
  });
}

export const ServicesContext = createContext<Services | null>(null);

export function useServices(): Services {
  const services = useContext(ServicesContext);
  if (services === null) throw new Error('useServices needs <ServicesContext> above it.');
  return services;
}
