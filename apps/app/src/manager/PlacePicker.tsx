import type { LocationRef } from '@tamal/api-client';
import { S } from '../strings';

/** Asked once after sign-in when the account has more than one location. */
export function PlacePicker({
  locations,
  onPick,
}: {
  locations: readonly LocationRef[];
  onPick: (id: string) => void;
}) {
  return (
    <section className="card card-glass stack narrow" aria-labelledby="place-title">
      <h1 id="place-title" className="title">
        {S.manager.pickPlaceTitle}
      </h1>
      <p>{S.manager.pickPlaceHint}</p>
      <div className="stack-actions">
        {locations.map((l) => (
          <button
            key={l.id}
            type="button"
            className="btn btn-outline btn-pos"
            onClick={() => {
              onPick(l.id);
            }}
          >
            {l.name}
          </button>
        ))}
      </div>
    </section>
  );
}
