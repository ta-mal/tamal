import {
  type Beeper,
  type CodePage,
  codePagesOf,
  columnChoices,
  type CutMode,
  type PaperWidth,
  PRINTER_MODELS,
  type PrinterModel,
  resolveProfile,
} from '@tamal/escpos';
import { type SubmitEvent, useId, useState } from 'react';
import { parseHost, parsePort, type PrinterConfig, RAW_PORT } from '../../../printing/config';
import { es } from '../../../strings';
import { Button } from '../../../ui/Button';
import { SelectField, TextField } from '../../../ui/Field';
import { Icon } from '../../../ui/Icon';
import { Sheet } from '../../../ui/Sheet';
import { uuidv7 } from '../../../uuid';

/**
 * Adding or changing one printer of this device: what it is called, where it is on the
 * network and what kind it is. Everything else has a sensible default and sits under
 * "Ajustes finos", because the test print is what tells whether it needs changing.
 */

interface PrinterFormProps {
  open: boolean;
  /** The printer being changed, or null for a new one. */
  printer: PrinterConfig | null;
  /** The other printers of the device: two cannot share an address. */
  others: readonly PrinterConfig[];
  onSave: (printer: PrinterConfig) => void;
  onRemove: (printer: PrinterConfig) => void;
  onClose: () => void;
}

interface Draft {
  name: string;
  host: string;
  port: string;
  model: PrinterModel;
  paper: PaperWidth;
  columns: string;
  codePage: CodePage;
  cut: CutMode;
  drawerPin: '2' | '5';
  beeper: Beeper;
}

function draftOf(printer: PrinterConfig | null): Draft {
  const settings = printer?.settings ?? { model: 'epson', paper: 80 };
  const profile = resolveProfile(settings);
  return {
    name: printer?.name ?? '',
    host: printer?.target.host ?? '',
    port: String(printer?.target.port ?? RAW_PORT),
    model: settings.model,
    paper: settings.paper,
    columns: String(profile.columns),
    codePage: profile.codePage,
    cut: profile.cut,
    drawerPin: profile.drawerPin === 5 ? '5' : '2',
    beeper: settings.beeper ?? 'none',
  };
}

const MODELS = Object.keys(PRINTER_MODELS) as PrinterModel[];
const CUTS: readonly CutMode[] = ['partial', 'full', 'none'];
const BEEPERS: readonly Beeper[] = ['none', 'builtin', 'drawer-port'];

/**
 * The form in its sheet. Give it a new `key` each time it is opened: it then starts from the
 * printer as it is saved, not from what was typed and abandoned the last time.
 */
export function PrinterForm({
  open,
  printer,
  others,
  onSave,
  onRemove,
  onClose,
}: PrinterFormProps) {
  const [draft, setDraft] = useState(() => draftOf(printer));
  /** Errors are shown once the person has tried to save, not while they are still typing. */
  const [tried, setTried] = useState(false);
  const [removing, setRemoving] = useState(false);
  const formId = useId();
  const paperId = useId();
  const text = es.printers.form;

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    setDraft((current) => ({ ...current, [key]: value }));
  };

  /** A change of brand or paper puts the choices that depend on it back to their defaults. */
  const setKind = (model: PrinterModel, paper: PaperWidth) => {
    const profile = resolveProfile({ model, paper });
    setDraft((current) => ({
      ...current,
      model,
      paper,
      columns: String(profile.columns),
      codePage: codePagesOf(model).includes(current.codePage) ? current.codePage : profile.codePage,
    }));
  };

  const name = draft.name.trim();
  const host = parseHost(draft.host);
  const port = parsePort(draft.port);
  const taken =
    host === null || port === null
      ? undefined
      : others.find((other) => other.target.host === host && other.target.port === port);
  const errors = {
    name: name === '' ? text.nameRequired : null,
    host: host === null ? text.hostInvalid : taken ? text.hostTaken(taken.name) : null,
    port: port === null ? text.portInvalid : null,
  };

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    setTried(true);
    if (host === null || port === null || name === '' || taken !== undefined) return;
    onSave({
      id: printer?.id ?? uuidv7(),
      name,
      target: { transport: 'tcp', host, port },
      settings: {
        model: draft.model,
        paper: draft.paper,
        columns: Number(draft.columns),
        codePage: draft.codePage,
        cut: draft.cut,
        drawerPin: draft.drawerPin === '5' ? 5 : 2,
        beeper: draft.beeper,
      },
    });
  };

  if (removing && printer !== null) {
    return (
      <Sheet
        open={open}
        onClose={onClose}
        title={text.removeConfirm(printer.name)}
        footer={
          <>
            <Button
              onClick={() => {
                setRemoving(false);
              }}
            >
              {text.removeNo}
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                onRemove(printer);
              }}
            >
              {text.removeYes}
            </Button>
          </>
        }
      >
        <p>{text.removeBody}</p>
      </Sheet>
    );
  }

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={printer === null ? es.printers.add : es.printers.editing(printer.name)}
      footer={
        <Button type="submit" form={formId} variant="primary">
          {text.save}
        </Button>
      }
    >
      <form id={formId} className="printer-form" noValidate onSubmit={submit}>
        <TextField
          label={text.name}
          placeholder={text.namePlaceholder}
          value={draft.name}
          maxLength={40}
          autoComplete="off"
          error={tried ? errors.name : null}
          onChange={(event) => {
            set('name', event.target.value);
          }}
        />
        <div className="form-row">
          <TextField
            label={text.host}
            hint={text.hostHint}
            placeholder="192.168.1.50"
            value={draft.host}
            inputMode="url"
            autoCapitalize="none"
            autoCorrect="off"
            autoComplete="off"
            spellCheck={false}
            error={tried ? errors.host : null}
            onChange={(event) => {
              set('host', event.target.value);
            }}
          />
          <TextField
            label={text.port}
            hint={text.portHint}
            value={draft.port}
            inputMode="numeric"
            autoComplete="off"
            error={tried ? errors.port : null}
            onChange={(event) => {
              set('port', event.target.value);
            }}
          />
        </div>
        <SelectField
          label={text.model}
          value={draft.model}
          options={MODELS.map((model) => ({ value: model, label: es.printers.models[model] }))}
          onChange={(model) => {
            setKind(model, draft.paper);
          }}
        />
        <fieldset className="field">
          <legend id={paperId}>{text.paper}</legend>
          <div className="segmented" role="group" aria-labelledby={paperId}>
            {([80, 58] as const).map((paper) => (
              <button
                key={paper}
                type="button"
                aria-pressed={draft.paper === paper}
                onClick={() => {
                  setKind(draft.model, paper);
                }}
              >
                {paper === 80 ? text.paper80 : text.paper58}
              </button>
            ))}
          </div>
        </fieldset>

        <details className="printer-advanced">
          <summary>
            {text.advanced}
            <Icon name="chevron" />
          </summary>
          <div className="printer-advanced-body">
            <SelectField
              label={text.columns}
              hint={text.columnsHint}
              value={draft.columns}
              options={columnChoices(draft.model, draft.paper).map((columns) => ({
                value: String(columns),
                label: text.columnsOption(columns),
              }))}
              onChange={(columns) => {
                set('columns', columns);
              }}
            />
            <SelectField
              label={text.codePage}
              hint={text.codePageHint}
              value={draft.codePage}
              options={codePagesOf(draft.model).map((page) => ({
                value: page,
                label: text.codePages[page],
              }))}
              onChange={(page) => {
                set('codePage', page);
              }}
            />
            <SelectField
              label={text.cut}
              value={draft.cut}
              options={CUTS.map((cut) => ({ value: cut, label: text.cuts[cut] }))}
              onChange={(cut) => {
                set('cut', cut);
              }}
            />
            <SelectField
              label={text.drawer}
              value={draft.drawerPin}
              options={(['2', '5'] as const).map((pin) => ({
                value: pin,
                label: text.drawerPins[pin],
              }))}
              onChange={(pin) => {
                set('drawerPin', pin);
              }}
            />
            <SelectField
              label={text.beeper}
              value={draft.beeper}
              options={BEEPERS.map((beeper) => ({ value: beeper, label: text.beepers[beeper] }))}
              onChange={(beeper) => {
                set('beeper', beeper);
              }}
            />
          </div>
        </details>

        {printer !== null && (
          <Button
            variant="quiet"
            icon="trash"
            onClick={() => {
              setRemoving(true);
            }}
          >
            {text.remove}
          </Button>
        )}
      </form>
    </Sheet>
  );
}
