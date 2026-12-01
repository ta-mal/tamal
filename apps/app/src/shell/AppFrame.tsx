import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router';
import { paths } from '../app/paths';
import { destinationsFor } from '../modules/access';
import { ModuleLoadError } from '../modules/ModuleRoute';
import { PrintAttention } from '../printing/PrintJobs';
import { useSessionState } from '../session/useSession';
import type { SessionUser } from '../session/types';
import { es } from '../strings';
import { ErrorBoundary } from '../ui/ErrorBoundary';
import { ErrorState, LoadingState } from '../ui/States';
import { ToastSlot } from '../ui/ToastSlot';
import { ConnectionBanner } from './ConnectionBanner';
import { Navigation } from './Navigation';
import { OutboxSheet } from './OutboxStatus';

/**
 * Says the name of the new screen to a screen reader after a navigation. A web page that
 * swaps its content says nothing by itself; this reads the document's title, which every
 * screen sets, whenever it changes.
 */
function RouteAnnouncer() {
  const [title, setTitle] = useState('');
  useEffect(() => {
    const element = document.querySelector('title');
    if (!element) return;
    const observer = new MutationObserver(() => {
      setTitle(document.title);
    });
    observer.observe(element, { childList: true, characterData: true, subtree: true });
    return () => {
      observer.disconnect();
    };
  }, []);
  return (
    <div className="sr-only" aria-live="polite" aria-atomic="true">
      {title}
    </div>
  );
}

function Frame({ user }: { user: SessionUser }) {
  const location = useLocation();
  const main = useRef<HTMLElement>(null);
  const destinations = useMemo(() => destinationsFor(user.permissions), [user.permissions]);

  // After a navigation the keyboard continues from the new screen, not from the menu that
  // was tapped. Not on the first screen: nobody navigated yet.
  const firstPath = useRef(location.pathname);
  useEffect(() => {
    if (firstPath.current === location.pathname) return;
    firstPath.current = '';
    main.current?.focus({ preventScroll: true });
  }, [location.pathname]);

  return (
    <div className="frame">
      <a
        className="skip-link"
        href="#contenido"
        onClick={(event) => {
          // Not a real jump: inside a shell the part after # is the route.
          event.preventDefault();
          main.current?.focus();
        }}
      >
        {es.nav.skip}
      </a>
      <Navigation destinations={destinations} user={user} />
      <div className="main">
        <ConnectionBanner />
        {/* A ticket that did not print is said here, on every screen (printing/PrintJobs.tsx). */}
        <PrintAttention />
        {/* What waits to reach the server, and why: the list behind the header's button (#143). */}
        <OutboxSheet />
        <main id="contenido" ref={main} tabIndex={-1} className="screen">
          {/* One broken screen leaves the navigation standing; going elsewhere clears it. */}
          <ErrorBoundary
            resetKey={location.pathname}
            fallback={(error, reset) =>
              error instanceof ModuleLoadError ? (
                // Its file did not arrive (no network, or a newer version replaced it): only
                // loading the app again can fetch it.
                <ErrorState
                  level={1}
                  title={es.states.loadFailedTitle}
                  retryLabel={es.states.reload}
                  onRetry={() => {
                    window.location.reload();
                  }}
                >
                  {es.states.loadFailedBody}
                </ErrorState>
              ) : (
                <ErrorState level={1} onRetry={reset} />
              )
            }
          >
            <Suspense fallback={<LoadingState />}>
              <Outlet />
            </Suspense>
          </ErrorBoundary>
        </main>
        {/* Messages appear at the bottom of the screen's area, clear of the navigation. */}
        <ToastSlot of="frame" />
      </div>
      <RouteAnnouncer />
    </div>
  );
}

/**
 * The frame every screen of a signed-in person lives in: the navigation (a bottom bar on a
 * phone, a rail from a tablet up), the connection bar and the screen itself.
 */
export function AppFrame() {
  const state = useSessionState();
  const location = useLocation();
  if (state.status !== 'signedIn') {
    // Remember where they were going: the sign-in screen sends them there afterwards.
    return <Navigate to={paths.signIn} replace state={{ from: location.pathname }} />;
  }
  return <Frame user={state.user} />;
}
