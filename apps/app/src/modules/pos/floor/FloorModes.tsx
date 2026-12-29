import { S } from '../../../strings';

export type FloorMode = 'mine' | 'all' | 'open';

/**
 * "Mis mesas / Todas / Abiertas" (TM-1890) share the areas' row (a phone's row scrolls sideways):
 * one row before the first table, not two. `shown` is the chip that is lit.
 */
export function FloorModes({
  shown,
  openCount,
  onChoose,
}: {
  shown: FloorMode;
  openCount: number;
  onChoose: (mode: FloorMode) => void;
}) {
  const chip = (mode: FloorMode, text: string, count?: number) => (
    <button
      type="button"
      className="pos-chip"
      aria-pressed={shown === mode}
      onClick={() => {
        onChoose(mode);
      }}
    >
      {text}
      {count === undefined ? null : (
        <>
          {' '}
          <small>{count}</small>
        </>
      )}
    </button>
  );
  return (
    <div className="pos-floor-mode" role="group" aria-label={S.pos.floor.show}>
      {chip('mine', S.pos.floor.mine)}
      {chip('all', S.pos.floor.everyone)}
      {chip('open', S.pos.floor.open, openCount)}
    </div>
  );
}
