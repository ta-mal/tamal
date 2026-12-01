import { API_VERSION } from '@tamal/api-client';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { paths } from '../app/paths';
import { useServices } from '../app/services';
import type { SessionUser } from '../session/types';
import { es } from '../strings';
import { Icon, type IconName } from '../ui/Icon';
import { Sheet } from '../ui/Sheet';
import { getThemeChoice, setThemeChoice, type ThemeChoice } from '../ui/theme';

const THEMES: readonly { choice: ThemeChoice; icon: IconName }[] = [
  { choice: 'system', icon: 'monitor' },
  { choice: 'light', icon: 'sun' },
  { choice: 'dark', icon: 'moon' },
];

interface AccountMenuProps {
  open: boolean;
  onClose: () => void;
  user: SessionUser;
}

/** Who is using the app, and what belongs to the person and the device, not to a module. */
export function AccountMenu({ open, onClose, user }: AccountMenuProps) {
  const { session, platform } = useServices();
  const navigate = useNavigate();
  const [theme, setTheme] = useState(getThemeChoice);

  const signOut = async () => {
    onClose();
    await session.signOut();
    await navigate(paths.signIn, { replace: true });
  };

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={user.name}
      subtitle={es.account.subtitle(es.roles[user.role], user.tenant.name)}
    >
      <p className="note">
        <Icon name="info" />
        <span>{es.account.roleNote}</span>
      </p>

      <fieldset className="field">
        <legend>{es.account.theme}</legend>
        <div className="segmented">
          {THEMES.map(({ choice, icon }) => (
            <button
              key={choice}
              type="button"
              aria-pressed={theme === choice}
              onClick={() => {
                setThemeChoice(choice);
                setTheme(choice);
              }}
            >
              <Icon name={icon} />
              {es.account.themes[choice]}
            </button>
          ))}
        </div>
      </fieldset>

      <ul className="row-list">
        <li>
          <Link to={paths.diagnostics} className="row-link" onClick={onClose}>
            <span className="row-icon">
              <Icon name="pulse" />
            </span>
            <span className="row-text">
              <b>{es.account.diagnostics}</b>
            </span>
            <Icon name="chevron" className="row-chevron" />
          </Link>
        </li>
        <li>
          <button type="button" className="row-link" onClick={() => void signOut()}>
            <span className="row-icon">
              <Icon name="signOut" />
            </span>
            <span className="row-text">
              <b>{es.account.signOut}</b>
            </span>
          </button>
        </li>
      </ul>

      <p className="fine-print">
        {es.account.about(platform.app.version, API_VERSION, es.platforms[platform.kind])}
      </p>
    </Sheet>
  );
}
