import { useId } from 'react';
import type { PaletteColor } from '@tamal/api-client';
import './category.css';
import { Icon } from './Icon';

/** The ten colours a restaurant chooses from, in the palette's order, and what each is called. */
export const COLOR_NAMES: Record<PaletteColor, string> = {
  naranja: 'Naranja',
  lila: 'Lila',
  celeste: 'Celeste',
  rosa: 'Rosa',
  amarillo: 'Amarillo',
  azul: 'Azul',
  lima: 'Lima',
  arena: 'Arena',
  durazno: 'Durazno',
  gris: 'Gris',
};
export const COLORS = Object.keys(COLOR_NAMES) as PaletteColor[];

/** One of the ten colours: each says its name, and the chosen one has a mark. */
export function ColorPicker({
  label,
  value,
  onChange,
}: {
  label: string;
  value: PaletteColor;
  onChange: (color: PaletteColor) => void;
}) {
  const name = useId();
  return (
    <div className="color-picker" role="radiogroup" aria-label={label}>
      {COLORS.map((color) => (
        <label key={color}>
          <input
            type="radio"
            className="sr-only"
            name={name}
            checked={color === value}
            onChange={() => {
              onChange(color);
            }}
          />
          <span className="color-swatch" style={{ background: `var(--palette-${color})` }}>
            {color === value && <Icon name="check" />}
          </span>
          {COLOR_NAMES[color]}
        </label>
      ))}
    </div>
  );
}
