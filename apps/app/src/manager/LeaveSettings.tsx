import { S } from '../strings';
import { SlidePanel } from '../ui/SlidePanel';

/** Asked on every way out of Ajustes with something typed and not saved. */
export function LeaveSettings({ onLeave, onStay }: { onLeave: () => void; onStay: () => void }) {
  return (
    <SlidePanel
      title={S.panel.leaveTitle}
      onClose={onStay}
      footer={
        <>
          <button type="button" className="btn btn-outline" onClick={onLeave}>
            {S.panel.leave}
          </button>
          <button type="button" className="btn btn-primary" onClick={onStay}>
            {S.panel.stay}
          </button>
        </>
      }
    >
      <p>{S.panel.leaveText}</p>
    </SlidePanel>
  );
}
