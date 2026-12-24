import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { S } from '../strings';
import type { ModuleId, ModuleScreenProps } from './types';

/**
 * What a module shows until its screens are built: its name, that it is being built, and what
 * each section the person may open will do. A module entry lists its sections beside the one
 * chosen (one pane on a phone, two from a tablet up); a POS entry is one section.
 *
 * `built` holds the screens that exist, by section id: the pane shows that screen instead of
 * "not built yet".
 */
export function ModulePlaceholder({
  moduleId,
  sections,
  headingLevel,
  focus,
  section: picked,
  onSection,
  built = {},
  glass = false,
  untitled = [],
  bare = [],
}: ModuleScreenProps & {
  built?: Readonly<Record<string, ReactNode>>;
  /** Frosted-glass pane: ERP and admin only; the POS stays solid (DESIGN.md). */
  glass?: boolean;
  /** Sections whose screen carries its own title (tabs): no card heading above it. */
  untitled?: readonly string[];
  /** Modules whose one screen carries its own section tabs: no list of sections beside it. */
  bare?: readonly ModuleId[];
}) {
  const text = S.modules[moduleId];
  const single =
    sections.length === 1 &&
    (moduleId === 'pos' || moduleId === 'printers' || moduleId === 'kitchen');
  const noList = single || bare.includes(moduleId);
  const title = single ? (text.sections[sections[0]?.id ?? '']?.label ?? text.label) : text.label;
  const [chosen, setChosen] = useState(sections[0]?.id ?? '');
  const section = sections.find((s) => s.id === (picked ?? chosen)) ?? sections[0];
  const sectionText = section === undefined ? undefined : text.sections[section.id];
  const heading = useRef<HTMLHeadingElement>(null);
  const id = useId();

  useEffect(() => {
    if (focus) heading.current?.focus();
  }, [focus]);

  const Title = headingLevel === 1 ? 'h1' : 'h2';
  const Sub = headingLevel === 1 ? 'h2' : 'h3';
  return (
    <section className="module" aria-labelledby={`${id}-title`} data-module={moduleId}>
      <header className="module-head">
        <span className="mod-square" aria-hidden="true" />
        <Title id={`${id}-title`} className="title" tabIndex={-1} ref={heading}>
          {title}
        </Title>
        {(section === undefined || built[section.id] === undefined) && (
          <span className="chip chip-neutral">{S.shell.building}</span>
        )}
        {/* #1432: a screen with one section is titled once; its lead would say the same words. */}
        {!single && <p className="module-lead">{text.description}</p>}
      </header>
      <div
        className={noList ? 'panes' : onSection ? 'panes has-list rail-owned' : 'panes has-list'}
      >
        {!noList && (
          <ul
            className={onSection ? 'pane pane-list rail-owned' : 'pane pane-list'}
            aria-label={S.shell.sectionsOf(text.label)}
          >
            {sections.map((s) => (
              <li key={s.id}>
                <button
                  type="button"
                  className="section-item"
                  aria-pressed={s.id === section?.id}
                  onClick={() => {
                    setChosen(s.id);
                    onSection?.(s.id);
                  }}
                >
                  {text.sections[s.id]?.label}
                </button>
              </li>
            ))}
          </ul>
        )}
        {sectionText !== undefined && (
          <div className={glass ? 'pane pane-main card card-glass' : 'pane pane-main card'}>
            {!single && !untitled.includes(section?.id ?? '') && (
              <Sub className="pane-title">{sectionText.label}</Sub>
            )}
            {section !== undefined && built[section.id] !== undefined ? (
              built[section.id]
            ) : (
              <>
                <p className="hint">{S.shell.notYet}</p>
                <p>{sectionText.description}</p>
              </>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
