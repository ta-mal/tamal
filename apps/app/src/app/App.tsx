import { QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import { RouterProvider } from 'react-router/dom';
import { CrashScreen } from '../screens/StatusScreens';
import { ErrorBoundary } from '../ui/ErrorBoundary';
import { createAppRouter } from './router';
import { type Services, ServicesContext } from './services';

/**
 * The whole app: what every screen can reach (services, server data), the app container that
 * every layout rule measures, and the router that decides which screen is on.
 */
export function App({ services }: { services: Services }) {
  const [router] = useState(() => createAppRouter(services.platform.urlStyle));
  return (
    <div className="app">
      <ErrorBoundary fallback={() => <CrashScreen />}>
        <ServicesContext value={services}>
          <QueryClientProvider client={services.queryClient}>
            <RouterProvider router={router} />
          </QueryClientProvider>
        </ServicesContext>
      </ErrorBoundary>
    </div>
  );
}
