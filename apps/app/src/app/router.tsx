import { lazy, Suspense } from 'react';
import {
  createBrowserRouter,
  createHashRouter,
  Navigate,
  Outlet,
  type RouteObject,
} from 'react-router';
import { SELFTEST_PRINTER } from '../config';
import { homePath } from '../modules/access';
import { lazyModule, ModuleRoute } from '../modules/ModuleRoute';
import { MODULES } from '../modules/registry';
import { usePairing } from '../pairing/usePairing';
import type { Platform } from '../platform';
import { EntryScreen } from '../screens/EntryScreen';
import { PairingScreen } from '../screens/pairing/PairingScreen';
import { CrashScreen, NoModulesScreen, NotFoundScreen } from '../screens/StatusScreens';
import { useSessionState } from '../session/useSession';
import { AppFrame } from '../shell/AppFrame';
import { LoadingState } from '../ui/States';
import { Toaster } from '../ui/Toaster';
import { paths } from './paths';
import { useServices } from './services';

/**
 * The map of the app:
 *
 *   /                 to the person's first screen, or to the sign-in
 *   /entrar           a paired device: who are you, and your PIN (#141). Any other: the
 *                     account sign-in (#140; today, choose a demo role)
 *   /vincular         pairing this device with a manager's code, and its first download
 *   /diagnostico      the device check; on a paired device, behind a PIN
 *   /<module>/...     one per module of the registry, inside the frame, for whoever may see it
 *
 * A module owns everything under its address: its `index.tsx` has its own <Routes>.
 */

const DiagnosticsScreen = lazy(async () => ({
  default: (await import('../screens/diagnostics/DiagnosticsScreen')).DiagnosticsScreen,
}));

/** Above every route: waits for the saved session to be read, and holds the toasts. */
function Root() {
  const { toasts } = useServices();
  const state = useSessionState();
  return (
    <>
      {state.status === 'restoring' ? (
        <div className="solo">
          <LoadingState />
        </div>
      ) : (
        <Suspense
          fallback={
            <div className="solo">
              <LoadingState />
            </div>
          }
        >
          <Outlet />
        </Suspense>
      )}
      <Toaster toasts={toasts} />
    </>
  );
}

/** The bare address: decides where this person starts. */
function Home() {
  const { platform } = useServices();
  const state = useSessionState();
  const pairing = usePairing();
  // A verification build runs the device check by itself, with no one to tap (CI).
  if (SELFTEST_PRINTER !== undefined) return <Navigate to={paths.diagnostics} replace />;
  if (state.status !== 'signedIn') {
    // #141: an installed app that is not paired yet opens on the pairing screen (which also
    // has the way to an account). A browser opens on the account sign-in (which also has the
    // way to pair): there the app is first the back office. A paired device: its lock screen.
    const firstScreen =
      pairing.status === 'unpaired' && platform.kind !== 'web' ? paths.pair : paths.signIn;
    return <Navigate to={firstScreen} replace />;
  }
  const home = homePath(state.user.permissions);
  return home === null ? <NoModulesScreen /> : <Navigate to={home} replace />;
}

/**
 * #141: the device check on a paired device is behind a PIN. It shows the device's data and
 * can save a test order, which is not for whoever picks up a locked tablet. A device that is
 * not paired (or was un-paired) keeps it open: it is where the server's address is set.
 */
function DiagnosticsDoor() {
  const state = useSessionState();
  const pairing = usePairing();
  const locked = pairing.status === 'paired' && !pairing.revoked && state.status !== 'signedIn';
  return locked ? <Navigate to={paths.signIn} replace /> : <DiagnosticsScreen />;
}

const routes: RouteObject[] = [
  {
    element: <Root />,
    // Only reached when something outside every screen breaks: the frame catches the rest.
    ErrorBoundary: CrashScreen,
    children: [
      { index: true, element: <Home /> },
      // #141: `/entrar` is the lock screen on a paired device and the account sign-in on any
      // other (`EntryScreen`); `/vincular` pairs the device.
      { path: paths.signIn, element: <EntryScreen /> },
      { path: paths.pair, element: <PairingScreen /> },
      { path: paths.diagnostics, element: <DiagnosticsDoor /> },
      {
        element: <AppFrame />,
        children: [
          ...MODULES.map((module) => {
            const Module = lazyModule(module);
            return {
              path: `${module.path}/*`,
              element: (
                <ModuleRoute module={module}>
                  <Module />
                </ModuleRoute>
              ),
            };
          }),
          { path: '*', element: <NotFoundScreen /> },
        ],
      },
    ],
  },
];

/**
 * A browser gets real addresses. Inside a shell the page is a local file with no server to
 * answer for `/inventario`, so there the route lives after the `#`.
 */
export function createAppRouter(urlStyle: Platform['urlStyle']) {
  return urlStyle === 'hash' ? createHashRouter(routes) : createBrowserRouter(routes);
}
