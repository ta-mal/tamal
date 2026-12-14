import { type SyntheticEvent, useEffect, useRef, useState } from 'react';
import { typedCodeFromInput } from '../device/pairingLink';
import { S } from '../strings';
import { Shell } from '../ui/Shell';

interface Props {
  onCode: (code: string) => void;
  onCancel: () => void;
}

/**
 * A register with no camera: the manager's phone shows a code (`K7QM-4XD2`) and it is typed here.
 * Nothing is sent until the text can be a code (contract 5.8, #319).
 */
export function TypeCodeScreen({ onCode, onCancel }: Props) {
  const [text, setText] = useState('');
  const [problem, setProblem] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
  }, []);

  function submit(e: SyntheticEvent) {
    e.preventDefault();
    const code = typedCodeFromInput(text);
    if (code === null) {
      setProblem(true);
      input.current?.focus();
      return;
    }
    onCode(code);
  }

  return (
    <Shell center>
      <form className="stack narrow" aria-labelledby="type-title" onSubmit={submit} noValidate>
        <h1 id="type-title" className="title">
          {S.typeCode.title}
        </h1>
        <p className="lead">{S.typeCode.hint}</p>
        <div className="field">
          <label htmlFor="typed-code">{S.typeCode.label}</label>
          <input
            id="typed-code"
            ref={input}
            className="mono"
            maxLength={12}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            placeholder={S.typeCode.placeholder}
            value={text}
            aria-invalid={problem}
            aria-describedby={problem ? 'typed-code-error' : undefined}
            onChange={(e) => {
              setText(e.target.value);
              setProblem(false);
            }}
          />
          {problem && (
            <span id="typed-code-error" className="field-error" role="alert">
              {S.typeCode.notACode}
            </span>
          )}
        </div>
        <div className="row">
          <button type="submit" className="btn btn-primary btn-pos">
            {S.typeCode.next}
          </button>
          <button type="button" className="btn btn-outline btn-pos" onClick={onCancel}>
            {S.typeCode.cancel}
          </button>
        </div>
      </form>
    </Shell>
  );
}
