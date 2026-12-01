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
import type { Platform } from '../platform';
import { SignInScreen } from '../screens/SignInScreen';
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
 *   /entrar           the sign-in (today: choose a demo role)
 *   /diagnostico      the device check, open to anyone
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
  const state = useSessionState();
  // A verification build runs the device check by itself, with no one to tap (CI).
  if (SELFTEST_PRINTER !== undefined) return <Navigate to={paths.diagnostics} replace />;
  if (state.status !== 'signedIn') return <Navigate to={paths.signIn} replace />;
  const home = homePath(state.user.permissions);
  return home === null ? <NoModulesScreen /> : <Navigate to={home} replace />;
}

const routes: RouteObject[] = [
  {
    element: <Root />,
    // Only reached when something outside every screen breaks: the frame catches the rest.
    ErrorBoundary: CrashScreen,
    children: [
      { index: true, element: <Home /> },
      { path: paths.signIn, element: <SignInScreen /> },
      { path: paths.diagnostics, element: <DiagnosticsScreen /> },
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
