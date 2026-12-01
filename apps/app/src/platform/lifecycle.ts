import type { AppLifecycle, BackgroundBehaviour, PlatformKind } from './types';

/**
 * Every shell is a web view, and a web view says the same thing in the same way when the app
 * leaves the screen: the page becomes hidden. On iOS and Android that is the app going to
 * the background (the home gesture, the power button, another app); on the desktop, the
 * window minimised or fully covered; in a browser, another tab. `pagehide` is the page being
 * put away for good or frozen, where no "hidden" came first.
 *
 * What differs is what the system does next, and no event tells: it is a fact about each
 * system, written here.
 */
const BACKGROUND: Readonly<Record<PlatformKind, BackgroundBehaviour>> = {
  ios: 'suspended',
  android: 'suspended',
  desktop: 'continues',
  web: 'throttled',
};

export function createLifecycle(kind: PlatformKind): AppLifecycle {
  return {
    background: BACKGROUND[kind],
    onChange(listener) {
      if (typeof document === 'undefined') return () => undefined;
      let inFront = document.visibilityState !== 'hidden';
      const say = (now: boolean) => {
        if (now === inFront) return;
        inFront = now;
        listener(now ? 'foreground' : 'background');
      };
      const onVisibility = () => {
        say(document.visibilityState !== 'hidden');
      };
      const onHide = () => {
        say(false);
      };
      const onShow = () => {
        say(document.visibilityState !== 'hidden');
      };
      document.addEventListener('visibilitychange', onVisibility);
      window.addEventListener('pagehide', onHide);
      window.addEventListener('pageshow', onShow);
      return () => {
        document.removeEventListener('visibilitychange', onVisibility);
        window.removeEventListener('pagehide', onHide);
        window.removeEventListener('pageshow', onShow);
      };
    },
  };
}
