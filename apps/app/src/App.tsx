import { useCallback, useEffect, useState } from 'react';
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
