import { useCallback, useEffect, useState } from 'react';
import { connectivity } from './connectivity/store';
import { DeviceApp } from './DeviceApp';
import { ManagerApp } from './manager/ManagerApp';

/**
 * Two doors into one app: `/gerente` is the manager's side (sign in, make a pairing QR); every
 * other path is the tablet (`/p#<code>` is a pairing QR opened by the tablet's camera).
 */
export function App() {
  const [path, setPath] = useState(window.location.pathname);
  useEffect(() => {
    const onPop = () => {
      setPath(window.location.pathname);
    };
    window.addEventListener('popstate', onPop);
    return () => {
      window.removeEventListener('popstate', onPop);
    };
  }, []);
  // One connectivity store for the whole app: it listens to the device's network and to the
  // app coming back to the front.
  useEffect(() => connectivity.start(), []);
  const go = useCallback((to: string) => {
    window.history.pushState(null, '', to);
    setPath(to);
  }, []);

  return path.startsWith('/gerente') ? (
    <ManagerApp
      onBack={() => {
        go('/');
      }}
    />
  ) : (
    <DeviceApp
      onManager={() => {
        go('/gerente');
      }}
    />
  );
}
