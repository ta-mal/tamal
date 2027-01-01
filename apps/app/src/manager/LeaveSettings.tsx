import { S } from '../strings';
import { SlidePanel } from '../ui/SlidePanel';

/** Asked on the ways out of Ajustes with something typed (not on "Volver sin guardar": it says so).
 * `sent`: it went to the server and nobody knows yet if it is stored. */
export function LeaveSettings({
  sent,
  onLeave,
  onStay,
}: {
  sent: boolean;
  onLeave: () => void;
  onStay: () => void;
}) {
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
      <p>{sent ? S.settings.leaveSent : S.panel.leaveText}</p>
    </SlidePanel>
  );
}
