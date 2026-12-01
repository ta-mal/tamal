import { type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, useId } from 'react';
import { Icon } from './Icon';
import './forms.css';

/**
 * Form fields: a label above, the control (never smaller than a finger, 16 px text so iOS
 * does not zoom), then a hint or what is wrong with the value. The label, the hint and the
 * error are tied to the control, so a screen reader reads them with it.
 *
 * Only what the first real form of the app needed (#167). The UI kit (#134) takes it from here.
 */

interface FieldText {
  label: string;
  /** One line under the control: what to type, where to find it. */
  hint?: string | undefined;
  /** What is wrong with the value. Shown instead of the hint, and read out at once. */
  error?: string | null | undefined;
}

function Described({
  id,
  label,
  hint,
  error,
  children,
}: FieldText & { id: string; children: ReactNode }) {
  return (
    <div className="form-field">
      <label htmlFor={id}>{label}</label>
      {children}
      {error != null ? (
        <small id={`${id}-note`} className="form-error" role="alert">
          {error}
        </small>
      ) : (
        hint !== undefined && <small id={`${id}-note`}>{hint}</small>
      )}
    </div>
  );
}

const noteOf = (id: string, hint: string | undefined, error: string | null | undefined) =>
  hint !== undefined || error != null ? `${id}-note` : undefined;

type TextFieldProps = FieldText & Omit<InputHTMLAttributes<HTMLInputElement>, 'id' | 'className'>;

export function TextField({ label, hint, error, ...input }: TextFieldProps) {
  const id = useId();
  return (
    <Described id={id} label={label} hint={hint} error={error}>
      <input
        type="text"
        {...input}
        id={id}
        className="form-input"
        aria-invalid={error != null}
        aria-describedby={noteOf(id, hint, error)}
      />
    </Described>
  );
}

/**
 * The frame of a `<select class="form-input form-select">`: the control is drawn by the app
 * (some engines ignore the height of their own), and the arrow sits on top of it. The list
 * that opens is still the system's.
 */
export function SelectBox({ children }: { children: ReactNode }) {
  return (
    <span className="form-select-box">
      {children}
      <Icon name="chevron" />
    </span>
  );
}

type SelectFieldProps<T extends string> = FieldText &
  Omit<SelectHTMLAttributes<HTMLSelectElement>, 'id' | 'className' | 'value' | 'onChange'> & {
    value: T;
    options: readonly { value: T; label: string }[];
    onChange: (value: T) => void;
  };

export function SelectField<T extends string>({
  label,
  hint,
  error,
  value,
  options,
  onChange,
  ...select
}: SelectFieldProps<T>) {
  const id = useId();
  return (
    <Described id={id} label={label} hint={hint} error={error}>
      <SelectBox>
        <select
          {...select}
          id={id}
          className="form-input form-select"
          value={value}
          aria-describedby={noteOf(id, hint, error)}
          onChange={(event) => {
            onChange(event.target.value as T);
          }}
        >
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </SelectBox>
    </Described>
  );
}
