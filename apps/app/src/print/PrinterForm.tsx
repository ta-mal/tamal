import { newIdempotencyKey } from '@tamal/api-client';
import { PRINTER_MODELS, type PaperWidth, type PrinterModel } from '@tamal/escpos';
import { useId, useState } from 'react';
import { type PrinterConfig, parseHost, parsePort, RAW_PORT } from './config';
import { P } from './printStrings';

const MODELS = Object.keys(PRINTER_MODELS) as PrinterModel[];
const PAPERS: readonly PaperWidth[] = [80, 58];

/** One printer's name, address, brand and paper: a new one, or an edit of one. */
export function PrinterForm({
  initial,
  label,
  onSave,
  onCancel,
}: {
  initial: PrinterConfig | null;
  label: string;
  onSave: (printer: PrinterConfig) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const [name, setName] = useState(initial?.name ?? '');
  const [host, setHost] = useState(initial?.host ?? '');
  const [port, setPort] = useState(String(initial?.port ?? RAW_PORT));
  const [model, setModel] = useState<PrinterModel>(initial?.settings.model ?? 'epson');
  const [paper, setPaper] = useState<PaperWidth>(initial?.settings.paper ?? 80);
  const [errors, setErrors] = useState<{ name?: string; host?: string; port?: string }>({});

  function submit() {
    const checkedHost = parseHost(host);
    const checkedPort = parsePort(port);
    const next = {
      ...(name.trim() === '' ? { name: P.nameError } : {}),
      ...(checkedHost === null ? { host: P.hostError } : {}),
      ...(checkedPort === null ? { port: P.portError } : {}),
    };
    setErrors(next);
    if (checkedHost === null || checkedPort === null || next.name !== undefined) return;
    onSave({
      id: initial?.id ?? newIdempotencyKey(),
      name: name.trim(),
      host: checkedHost,
      port: checkedPort,
      settings: { model, paper },
    });
  }

  const err = (key: 'name' | 'host' | 'port') =>
    errors[key] === undefined ? undefined : `${id}-${key}-e`;
  return (
    <form
      className="printer-form"
      aria-label={label}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') onCancel();
      }}
    >
      <div className="field">
        <label htmlFor={`${id}-name`}>{P.name}</label>
        <input
          id={`${id}-name`}
          value={name}
          placeholder={P.namePlaceholder}
          aria-invalid={errors.name !== undefined}
          aria-describedby={err('name')}
          onChange={(e) => {
            setName(e.target.value);
          }}
        />
        {errors.name !== undefined && (
          <span id={err('name')} className="field-error">
            {errors.name}
          </span>
        )}
      </div>
      <div className="field">
        <label htmlFor={`${id}-host`}>{P.host}</label>
        <input
          id={`${id}-host`}
          value={host}
          placeholder={P.hostPlaceholder}
          inputMode="decimal"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          aria-invalid={errors.host !== undefined}
          aria-describedby={err('host') ?? `${id}-host-h`}
          onChange={(e) => {
            setHost(e.target.value);
          }}
        />
        <span id={`${id}-host-h`} className="hint">
          {P.hostHelp}
        </span>
        {errors.host !== undefined && (
          <span id={err('host')} className="field-error">
            {errors.host}
          </span>
        )}
      </div>
      <div className="field">
        <label htmlFor={`${id}-port`}>{P.port}</label>
        <input
          id={`${id}-port`}
          value={port}
          inputMode="numeric"
          aria-invalid={errors.port !== undefined}
          aria-describedby={err('port')}
          onChange={(e) => {
            setPort(e.target.value);
          }}
        />
        {errors.port !== undefined && (
          <span id={err('port')} className="field-error">
            {errors.port}
          </span>
        )}
      </div>
      <div className="field">
        <label htmlFor={`${id}-brand`}>{P.brand}</label>
        <select
          id={`${id}-brand`}
          value={model}
          onChange={(e) => {
            setModel(e.target.value as PrinterModel);
          }}
        >
          {MODELS.map((each) => (
            <option key={each} value={each}>
              {P.brands[each]}
            </option>
          ))}
        </select>
      </div>
      <div className="field">
        <label htmlFor={`${id}-paper`}>{P.paper}</label>
        <select
          id={`${id}-paper`}
          value={paper}
          onChange={(e) => {
            setPaper(Number(e.target.value) === 58 ? 58 : 80);
          }}
        >
          {PAPERS.map((each) => (
            <option key={each} value={each}>
              {P.papers[each]}
            </option>
          ))}
        </select>
      </div>
      <div className="row">
        <button type="submit" className="btn btn-primary">
          {initial === null ? P.save : P.saveChanges}
        </button>
        <button type="button" className="btn btn-ghost" onClick={onCancel}>
          {P.cancel}
        </button>
      </div>
    </form>
  );
}
