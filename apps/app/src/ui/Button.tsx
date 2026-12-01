import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { Icon, type IconName } from './Icon';

export type ButtonVariant = 'primary' | 'secondary' | 'quiet' | 'danger';

interface ButtonLook {
  /** primary: the next action, one per view. secondary: the default. quiet: no box. */
  variant?: ButtonVariant;
  /** lg is for the one action a thumb reaches for all day (56 px tall). */
  size?: 'md' | 'lg';
  /** Takes the full width of its container. */
  block?: boolean;
}

/** The classes of a button, for a link that must look like one (`<Link className={...}>`). */
export function buttonClass({
  variant = 'secondary',
  size = 'md',
  block = false,
}: ButtonLook = {}): string {
  return ['btn', `btn-${variant}`, size === 'lg' ? 'btn-lg' : '', block ? 'btn-block' : '']
    .filter(Boolean)
    .join(' ');
}

interface ButtonProps extends ButtonLook, ButtonHTMLAttributes<HTMLButtonElement> {
  icon?: IconName;
  children: ReactNode;
}

/** A button with words on it. Never smaller than a finger (48 px). */
export function Button({ variant, size, block, icon, children, type, ...rest }: ButtonProps) {
  return (
    <button
      type={type ?? 'button'}
      {...rest}
      className={buttonClass({
        ...(variant === undefined ? {} : { variant }),
        ...(size === undefined ? {} : { size }),
        ...(block === undefined ? {} : { block }),
      })}
    >
      {icon !== undefined && <Icon name={icon} />}
      {children}
    </button>
  );
}

interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon: IconName;
  /** What it does, for a screen reader and as a tooltip: an icon alone says nothing. */
  label: string;
}

/** A button that is only an icon: 48 px square, with a spoken name. */
export function IconButton({ icon, label, type, ...rest }: IconButtonProps) {
  return (
    <button type={type ?? 'button'} {...rest} className="icon-btn" aria-label={label} title={label}>
      <Icon name={icon} />
    </button>
  );
}
