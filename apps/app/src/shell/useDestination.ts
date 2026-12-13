import { useCallback, useState } from 'react';
import type { Destination } from '../modules/access';
import { S } from '../strings';

export interface DestinationState {
  /** The place on screen: the one chosen, else `preferred`, else the first. Null with none. */
  current: Destination | null;
  go: (key: string) => void;
  /** True once the person chose a place: its screen takes the keyboard focus. */
  moved: boolean;
  /** Back to the start, as after signing out. */
  reset: () => void;
}

/**
 * Which place of the navigation is on screen. Worked out on every render from the places the
 * person may see, so a place that disappears (fewer permissions after `GET /v1/me` answers)
 * can never stay on screen.
 */
export function useDestination(
  destinations: readonly Destination[],
  preferred?: string,
): DestinationState {
  const [chosen, setChosen] = useState<string | null>(null);
  const [moved, setMoved] = useState(false);
  const current =
    destinations.find((d) => d.key === chosen) ??
    destinations.find((d) => d.key === preferred) ??
    destinations[0] ??
    null;
  const go = useCallback((key: string) => {
    setChosen(key);
    setMoved(true);
  }, []);
  const reset = useCallback(() => {
    setChosen(null);
    setMoved(false);
  }, []);
  return { current, go, moved, reset };
}

/** A place's name in the navigation: a POS entry by its section, any other by its module. */
export function destinationLabel(destination: Destination): string {
  const text = S.modules[destination.module.id];
  if (destination.module.navigation === 'sections') {
    return text.sections[destination.sections[0]?.id ?? '']?.label ?? text.label;
  }
  return text.label;
}
