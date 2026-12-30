import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import {
  type ChartColors,
  type ExpenseCategory,
  isApiError,
  type PaletteColor,
  type TenantSettings,
} from '@tamal/api-client';
import type { AdminContextValue } from '../modules/admin/AdminContext';
import { useServerData } from '../modules/admin/kit';
import { CategoryPanel } from '../modules/erp/finance/expenses/CategoryPanel';
import { categoryColor, noAnswer } from '../modules/erp/finance/expenses/expenses';
import { EXPENSES_ES } from '../modules/erp/finance/expenses/expensesStrings';
import { CategoryChip } from '../ui/CategoryChip';
import { COLOR_NAMES, ColorPicker } from '../ui/ColorPicker';
import { Icon } from '../ui/Icon';
import { Spinner } from '../ui/Shell';
import { SlidePanel } from '../ui/SlidePanel';

const T = EXPENSES_ES.types;

type Concept = keyof ChartColors;
const CONCEPTS = Object.keys(T.concepts) as Concept[];

const inOrder = (all: readonly ExpenseCategory[]) =>
  [...all].sort(
    (a, b) =>
      Number(b.is_active !== false) - Number(a.is_active !== false) ||
      a.name.localeCompare(b.name, 'es'),
  );

/**
 * "Tipos de gasto y colores" (#2057): the restaurant's types of expense, and the colour of each
 * concept in the charts (`chart_colors`).
 */
export function ExpenseColors({
  admin,
  saved,
  onPanel,
}: {
  admin: AdminContextValue;
  /** The restaurant's settings, saved beside this: the colours are read again, on their version. */
  saved: TenantSettings | null;
  /** A panel is open over the page, or no more. */
  onPanel: (open: boolean) => void;
}) {
  const { api, onExpired } = admin;
  const [open, setOpen] = useState<'new' | ExpenseCategory | null>(null);
  const [concept, setConcept] = useState<Concept | null>(null);
  const { data, failed, reload, change } = useServerData(
    async () => {
      const [categories, settings] = await Promise.all([
        api.listAll('listExpenseCategories', { query: { include_inactive: true } }),
        api.call('getSettings'),
      ]);
      return { categories, settings };
    },
    saved,
    onExpired,
    T.loadError,
  );
  const typing = open !== null || concept !== null;
  useEffect(() => {
    onPanel(typing);
  }, [typing, onPanel]);
  return (
    <section className="card card-glass stack type-colors" aria-labelledby="type-colors-title">
      <h2 id="type-colors-title" className="title">
        {T.title}
      </h2>
      {failed !== null && (
        <>
          <p className="notice notice-error" role="alert">
            {failed}
          </p>
          <button type="button" className="btn btn-outline" onClick={reload}>
            {EXPENSES_ES.retry}
          </button>
        </>
      )}
      {data === null ? (
        failed === null && <Spinner />
      ) : (
        <>
          <div className="type-colors-head">
            <h3>{T.types}</h3>
            <button
              type="button"
              className="btn btn-outline"
              onClick={() => {
                setOpen('new');
              }}
            >
              + {T.add}
            </button>
          </div>
          <ul className="type-colors-list" aria-label={T.types}>
            {inOrder(data.categories).map((c) => (
              <li key={c.id}>
                <button
                  type="button"
                  onClick={() => {
                    setOpen(c);
                  }}
                >
                  <CategoryChip name={c.name} color={categoryColor(c)} />
                  <small>{c.is_active === false ? T.inactive : T.kinds[c.kind]}</small>
                  <Icon name="open" />
                </button>
              </li>
            ))}
          </ul>
          <h3>{T.charts}</h3>
          <ul className="type-colors-list" aria-label={T.charts}>
            {CONCEPTS.map((each) => {
              const color = data.settings.chart_colors[each];
              return (
                <li key={each}>
                  <button
                    type="button"
                    onClick={() => {
                      setConcept(each);
                    }}
                  >
                    <CategoryChip name={T.concepts[each]} color={categoryColor({ color })} />
                    <small>{COLOR_NAMES[color]}</small>
                    <Icon name="open" />
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}
      {open !== null && data !== null && (
        <CategoryPanel
          admin={admin}
          category={open === 'new' ? undefined : open}
          all={data.categories}
          onSaved={(saved) => {
            change((d) => ({
              ...d,
              categories: [...d.categories.filter((c) => c.id !== saved.id), saved],
            }));
            setOpen(null);
            toast.success(T.saved);
          }}
          onStale={reload}
          onClose={() => {
            setOpen(null);
          }}
        />
      )}
      {concept !== null && data !== null && (
        <ConceptPanel
          admin={admin}
          concept={concept}
          settings={data.settings}
          saved={saved}
          onSaved={(settings) => {
            change((d) => ({ ...d, settings }));
            setConcept(null);
            toast.success(T.colorSaved);
          }}
          onStale={reload}
          onClose={() => {
            setConcept(null);
          }}
        />
      )}
    </section>
  );
}

/** The colour of one concept. The API takes the six together, so the other five go as they are. */
function ConceptPanel({
  admin,
  concept,
  settings: opened,
  saved,
  onSaved,
  onStale,
  onClose,
}: {
  admin: AdminContextValue;
  concept: Concept;
  settings: TenantSettings;
  /** The form beside, saved while this was open. */
  saved: TenantSettings | null;
  onSaved: (settings: TenantSettings) => void;
  onStale: () => void;
  onClose: () => void;
}) {
  const { api, onExpired } = admin;
  /** As the server has them: read again after a conflict. */
  const [known, setKnown] = useState(opened);
  // The form's own save only moved the version on. With other colours in it, someone else
  // changed them: the old version stays, so the server refuses and it is told.
  const settings =
    saved !== null &&
    saved.version > known.version &&
    CONCEPTS.every((each) => saved.chart_colors[each] === known.chart_colors[each])
      ? saved
      : known;
  const [color, setColor] = useState<PaletteColor>(opened.chart_colors[concept]);
  const [saving, setSaving] = useState(false);
  /** The last save had no answer: it may be stored, so the same one goes again. */
  const [doubt, setDoubt] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const dirty = color !== settings.chart_colors[concept];

  const save = async () => {
    setSaving(true);
    setFailure(null);
    try {
      const chart_colors = { ...settings.chart_colors, [concept]: color };
      onSaved(
        await api.call('updateSettings', { body: { chart_colors, version: settings.version } }),
      );
    } catch (error) {
      if (noAnswer(error)) {
        setDoubt(true);
        setFailure(T.unknown);
      } else if (isApiError(error)) {
        if (error.status === 401) onExpired();
        else if (error.code === 'version_conflict') {
          const now = await api.call('getSettings').catch(() => null);
          if (now?.chart_colors[concept] === color) {
            onSaved(now); // the save before this one did get there
            return;
          }
          setFailure(now === null && doubt ? T.unknown : error.messageEs);
          if (now !== null) {
            // this very colour was changed, or may have been put back over the save in doubt:
            // theirs is shown, and nothing goes over it unseen
            if (doubt || now.chart_colors[concept] !== settings.chart_colors[concept])
              setColor(now.chart_colors[concept]);
            setKnown(now);
            setDoubt(false);
            onStale();
          }
        } else setFailure(error.messageEs);
      }
    }
    setSaving(false);
  };

  return (
    <SlidePanel
      title={T.concepts[concept]}
      dirty={dirty}
      busy={saving}
      onClose={() => {
        if (doubt) onStale();
        onClose();
      }}
      footer={
        <>
          {failure !== null && (
            <p className="field-error" role="alert">
              {failure}
            </p>
          )}
          <button
            type="button"
            className="btn btn-primary"
            disabled={saving || !dirty}
            onClick={() => {
              void save();
            }}
          >
            {saving ? EXPENSES_ES.sheet.saving : EXPENSES_ES.sheet.save}
          </button>
        </>
      }
    >
      <fieldset className="color-form" disabled={saving || doubt}>
        <ColorPicker label={T.color} value={color} onChange={setColor} />
      </fieldset>
    </SlidePanel>
  );
}
