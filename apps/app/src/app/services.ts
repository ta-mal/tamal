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
import { createLocalStore, type LocalStore, tags } from '../local/index';
import { createPusher, type Pusher } from '../local/push';
import { connectLocalQueries } from '../local/react';
import { createSyncEngine, type SyncEngine } from '../local/sync';
import { createPairing, type DevicePairing, devicePlatformOf } from '../pairing/pairing';
import { type AutoLock, createAutoLock } from '../pin/autoLock';
import { createPinAuth } from '../pin/pinAuth';
import { getPlatform, type Platform } from '../platform';
import { createUnprotectedSecretStore } from '../platform/storage';
import { createPrinting, type Printing } from '../printing/service';
import { type AppAuth, createAppAuth } from '../session/appAuth';
import { createDemoAuth } from '../session/demoAuth';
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
  /**
   * How people get in: a staff PIN on a paired device (`auth.pin`, #141) and, TEMPORARY,
   * the demo roles of the mock API where the account login of #140 will be.
   */
  auth: AppAuth;
  session: Session;
  connectivity: Connectivity;
  queryClient: QueryClient;
  toasts: Toasts;
  /** The local database of the POS: what its screens read and write (docs/tamal/06-local-data.md). */
  local: LocalStore;
  /** Keeps `local` in step with the server. */
  sync: SyncEngine;
  /** Which location this device sells at, and the credential that proves it (#141). */
  pairing: DevicePairing;
  /** Locks a PIN session that was left alone (#141). */
  autoLock: AutoLock;
  /** Every ticket goes through here: the printers of this device and the print queue (#167). */
  printing: Printing;
  /** Sends what was sold on this device to the server, and says how that is going (#143). */
  pusher: Pusher;
}

export function createServices(): Services {
  const platform = getPlatform();
  const toasts = createToasts();

  // The POS reads and writes the device, never the network. Opening the database waits until
  // something asks for it, so a person who only uses the ERP never loads SQLite.
  const local = createLocalStore({ open: () => platform.openDatabase() });

  // ---- #141: the pairing of this device and the two ways in --------------------------------
  // The client asks the provider for a token on every call, and the providers ask the client
  // (who a token belongs to, trading a pairing code). Each gets a function, so none needs the
  // others to exist first.
  const pairing = createPairing({
    secrets: platform.secrets,
    prefs: platform.prefs,
    local,
    api: () => api,
    serverUrl: getApiBaseUrl,
    // Set by the browser tests of the iPhone's engine and by nothing else (`prefs.ts`).
    acceptsVolatileDatabase: () => platform.prefs.get('testVolatileDatabase') === '1',
    platform: devicePlatformOf(platform.kind, navigator.userAgent),
    appVersion: platform.app.version,
  });
  const auth = createAppAuth({
    // TEMPORARY: the demo roles of the mock API, until the account login of #140. The demo
    // role is not a secret, so it stays out of the Keychain: plain storage, as before.
    demo: createDemoAuth({
      secrets: createUnprotectedSecretStore(platform.prefs),
      prefs: platform.prefs,
      fetchMe: () => api.call('getMe'),
      startAs: import.meta.env.VITE_DEMO_ROLE,
    }),
    pin: createPinAuth({ local, pairing, prefs: platform.prefs }),
    pairing,
  });
  // ---- end of #141 --------------------------------------------------------------------------

  const connectivity: Connectivity = createConnectivity({
    probe: () => api.call('getMe', { timeoutMs: 5000 }),
  });
  const api = observeApi(
    createApiClient({
      baseUrl: getApiBaseUrl,
      // `deviceAuth` is the pairing's token and `userAuth` the account's: `session/appAuth.ts`.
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

  const sync = createSyncEngine({
    api,
    local,
    connectivity,
    // The device syncs for its location whoever is at the screen, also while it is locked.
    context: pairing.context,
    onContextChange: pairing.subscribe,
    lifecycle: platform.lifecycle,
  });
  connectLocalQueries(local, queryClient);

  // #143: what was sold here goes to the server, in the sync engine's own lane (push, then
  // pull). It only knows the session layer as "ask who this is again" (`AuthProvider`).
  const pusher = createPusher({ api, local, auth });
  sync.setPusher(pusher);

  // ---- #141: what follows from the pairing and from a PIN session ---------------------------
  const isPinSession = (): boolean => {
    const state = session.getState();
    return state.status === 'signedIn' && state.user.via === 'pin';
  };

  // The server refused this device's token: the pairing checks once more and, if it is so,
  // marks the device as un-paired (`pairing.ts`).
  pairing.watch(sync);

  // A device that stops being a usable POS (un-paired by a manager), or that just became one
  // (a code was typed while a demo person was signed in), shows its lock screen.
  let paired = false;
  pairing.subscribe(() => {
    const state = pairing.getState();
    const now = state.status === 'paired' && !state.revoked;
    const becamePos = now && !paired;
    paired = now;
    const signedIn = session.getState().status === 'signedIn';
    if (signedIn && ((!now && isPinSession()) || (becamePos && !isPinSession()))) {
      void session.signOut();
    }
  });

  // The staff list changed on the device (a sync brought it): a person whose PIN was changed
  // or who was deactivated is signed out, and a new role takes effect.
  local.subscribe((changed) => {
    if (!isPinSession()) return;
    if (changed.has(tags.catalog('staff')) || changed.has(tags.everything)) void refreshSession();
  });

  const autoLock = createAutoLock({
    isLockable: isPinSession,
    lock: () => {
      void session.signOut();
    },
  });
  // A person who just entered starts with a full count, whatever the last one left. Only a
  // new person: the session being checked again in the background is nobody touching.
  let countedFor: string | null = null;
  session.subscribe(() => {
    const state = session.getState();
    const who = state.status === 'signedIn' ? state.user.id : null;
    if (who !== null && who !== countedFor) autoLock.touch();
    countedFor = who;
  });

  // TEMPORARY, with the demo sign-in: a device that is not paired adopts the location of the
  // first demo person who signs in with a POS role, so the app can be seen with data.
  session.subscribe(() => {
    const state = session.getState();
    if (state.status !== 'signedIn' || state.user.location === null) return;
    if (state.user.via === 'pin') return;
    if (!state.user.permissions.some((permission) => permission.startsWith('pos.'))) return;
    if (pairing.context() !== null || pairing.getState().status !== 'unpaired') return;
    // A database that cannot be opened is said by the screens that read it, not here.
    void pairing.connect(state.user.location.id).catch(() => undefined);
  });
  // ---- end of #141 --------------------------------------------------------------------------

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
    autoLock,
    printing,
    pusher,
  };
}

/** Starts what runs for the life of the app. Called once, before the first render. */
export function startServices(services: Services): void {
  services.connectivity.start();
  // Reads the protected store: is this device paired? The session and the sync wait for it.
  void services.pairing.start();
  services.sync.start();
  services.printing.start();
  services.autoLock.start();
  // The waits of the PIN pad are saved as they run down, and when the app is put away.
  setInterval(services.auth.pin.checkpoint, 5000);
  document.addEventListener('visibilitychange', services.auth.pin.checkpoint);
  window.addEventListener('pagehide', services.auth.pin.checkpoint);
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
