import { useState } from 'react';
import { alertEnabled, setAlertEnabled } from '../../../local/readyAlert';
import { S } from '../../../strings';

/**
 * TM-2108: the switch for the chime and buzz of a ready dish, on by default and kept on this
 * tablet (not with her account).
 */
export function ReadyAlertSwitch() {
  const [on, setOn] = useState(() => alertEnabled());
  const T = S.pos.readyNotice;
  return (
    <div className="mine-card mine-alert" data-testid="mine-ready-alert">
      <label className="mine-alert-row">
        <input
          type="checkbox"
          role="switch"
          checked={on}
          onChange={(event) => {
            setAlertEnabled(event.target.checked);
            setOn(event.target.checked);
          }}
        />
        <strong>{T.switchLabel}</strong>
      </label>
      <p className="mine-hint">{T.switchHint}</p>
    </div>
  );
}
