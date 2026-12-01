import { type Permission, PERMISSIONS } from '@tamal/api-client';
import { Navigate, NavLink, Route, Routes, useParams } from 'react-router';
import { NotFoundScreen } from '../screens/StatusScreens';
import { usePermissions, useUser } from '../session/useSession';
import { moduleLabel, sectionText } from '../shell/labels';
import { Panes } from '../shell/Panes';
import { ScreenHeader } from '../shell/ScreenHeader';
import { es } from '../strings';
import { Icon } from '../ui/Icon';
import { EmptyState } from '../ui/States';
import { modulePath, sectionPath, visibleSections } from './access';
import type { ModuleDefinition, SectionDefinition } from './types';

/**
 * What a module shows until its screens are built: its sections, and for each one what the
 * screen will do and what this person's role may do there. No data, no pretend buttons.
 *
 * It is also the frame's worked example: a list pane, a main pane and a supporting pane that
 * become one, two or three by the width of the app (`Panes`).
 *
 * A ticket that builds a module's first real screen replaces the placeholder route of that
 * section in the module's `index.tsx` (docs/tamal/05-app-shell.md).
 */

/** The area of the contract a permission belongs to: `inventory.count` is in `inventory`. */
function areaOf(permission: Permission): string {
  return permission.slice(0, permission.indexOf('.'));
}

/** Whose data the screen shows: "Taquería · Centro". The subtitle of a screen's header. */
export function usePlace(): string {
  const user = useUser();
  return [user.tenant.name, user.location?.name].filter(Boolean).join(' · ');
}

/** The sections of a module as a list to choose from: the list pane of every screen of it. */
export function SectionList({ module, sections }: PlaceholderParts) {
  return (
    <ul className="row-list">
      {sections.map((section) => {
        const text = sectionText(module, section);
        return (
          <li key={section.id}>
            <NavLink to={sectionPath(module, section)} className="row-link">
              <span className="row-icon">
                <Icon name={section.icon} />
              </span>
              <span className="row-text">
                <b>{text.label}</b>
                <small>{text.description}</small>
              </span>
              <Icon name="chevron" className="row-chevron" />
            </NavLink>
          </li>
        );
      })}
    </ul>
  );
}

/** What this person may do in the module's part of the contract. */
function Access({ module }: { module: ModuleDefinition }) {
  const user = useUser();
  const areas = new Set(module.sections.flatMap((section) => section.anyOf.map(areaOf)));
  // In the contract's order, so the list reads the same for every role.
  const held = PERMISSIONS.filter(
    (permission) => areas.has(areaOf(permission)) && user.permissions.includes(permission),
  );
  return (
    <div className="pane-pad">
      <h2 className="pane-title">{es.placeholder.accessTitle}</h2>
      <p className="muted">{es.placeholder.accessLead(es.roles[user.role])}</p>
      <ul className="check-list">
        {held.map((permission) => (
          <li key={permission}>
            <Icon name="check" />
            {es.permissions[permission]}
          </li>
        ))}
      </ul>
    </div>
  );
}

interface SectionBodyProps {
  module: ModuleDefinition;
  section: SectionDefinition;
  /** False where the bar above already says the section's name at every width. */
  titled: boolean;
}

function SectionBody({ module, section, titled }: SectionBodyProps) {
  const text = sectionText(module, section);
  return (
    <div className="pane-pad placeholder">
      <span className="pill pill-pending">{es.placeholder.tag}</span>
      {/* On a phone the bar above carries this name; from a tablet up it names the module. */}
      {titled && <h2 className="from-tablet">{text.label}</h2>}
      <p className="muted">{es.placeholder.lead}</p>
      <p>{text.description}</p>
    </div>
  );
}

interface PlaceholderParts {
  module: ModuleDefinition;
  /** The sections this person may see. Never empty: `ModuleRoute` checked. */
  sections: readonly SectionDefinition[];
}

/** The module's own address on a phone: its sections, to choose one. */
function ModuleIndex({ module, sections }: PlaceholderParts) {
  const place = usePlace();
  return (
    <>
      <ScreenHeader title={moduleLabel(module)} subtitle={place} />
      <Panes
        phone="list"
        listLabel={es.placeholder.sectionsTitle}
        list={<SectionList module={module} sections={sections} />}
        main={
          <EmptyState icon={module.icon} title={es.placeholder.chooseTitle}>
            {es.placeholder.chooseBody}
          </EmptyState>
        }
        asideLabel={es.placeholder.accessTitle}
        aside={<Access module={module} />}
      />
    </>
  );
}

function SectionScreen({ module, sections }: PlaceholderParts) {
  const { sectionPath: current } = useParams();
  const place = usePlace();
  const section = sections.find((candidate) => candidate.path === current);
  // Not a section, or not one this person may see: the same answer, so nothing leaks.
  if (section === undefined) return <NotFoundScreen />;

  const text = sectionText(module, section);
  // A list to choose from only makes sense with more than one thing to choose.
  const withList = module.navigation === 'module' && sections.length > 1;
  return (
    <>
      <ScreenHeader
        title={text.label}
        wideTitle={module.navigation === 'module' ? moduleLabel(module) : text.label}
        subtitle={place}
        {...(withList ? { back: { to: modulePath(module), label: es.common.back } } : {})}
      />
      <Panes
        {...(withList
          ? {
              listLabel: es.placeholder.sectionsTitle,
              list: <SectionList module={module} sections={sections} />,
            }
          : {})}
        main={
          <SectionBody module={module} section={section} titled={module.navigation === 'module'} />
        }
        asideLabel={es.placeholder.accessTitle}
        aside={<Access module={module} />}
      />
    </>
  );
}

export function ModulePlaceholder({ module }: { module: ModuleDefinition }) {
  const sections = visibleSections(module, usePermissions());
  const [first] = sections;
  // Nothing to choose between: go straight to the only place there is.
  const skipIndex = module.navigation === 'sections' || sections.length === 1;
  return (
    <Routes>
      <Route
        index
        element={
          skipIndex && first !== undefined ? (
            <Navigate to={sectionPath(module, first)} replace />
          ) : (
            <ModuleIndex module={module} sections={sections} />
          )
        }
      />
      <Route path=":sectionPath" element={<SectionScreen module={module} sections={sections} />} />
      <Route path="*" element={<NotFoundScreen />} />
    </Routes>
  );
}
