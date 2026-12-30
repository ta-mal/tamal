import { S } from '../strings';

interface Props {
  /** Locks the tablet (the PIN screen). */
  onLock: () => void;
}

/**
 * "Bloquear" (design 08 section 5.9, TM-2046): locks at once, always, in one tap. The tables stay
 * the person's and their PIN returns them to the screen they left. The hand-over reminder lives
 * on "Mi turno", where leaving really happens (it revises #1245).
 */
export function LeaveButton({ onLock }: Props) {
  return (
    <button type="button" className="btn btn-on-dark" onClick={onLock}>
      {S.home.lock}
    </button>
  );
}
