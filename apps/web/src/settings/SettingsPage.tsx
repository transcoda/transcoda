import { useId } from 'react';
import { Redirect } from 'wouter';
import { useCan } from '../auth/use-auth.ts';
import { Icon } from '../components/Icon.tsx';
import { NotFound } from '../components/NotFound.tsx';
import { GuardedLink } from '../lib/navigation.tsx';
import { usePageTitle } from '../lib/page-title.ts';
import { usePhone } from '../lib/use-phone.ts';
import { SETTINGS_SECTIONS, type SettingsSection, type SettingsSubPage } from './sections.ts';

const hrefOf = (s: SettingsSection) => `/settings/${s.id}`;

/**
 * The current section (or its sub-page) under its h2 (the page's h1 is "Settings"). Beside the
 * nav the h2 is for screen readers only: the highlighted nav item already names the section. A
 * sub-page (Licences) is not in the nav, so its h2 shows under a breadcrumb back to its section
 * (a phone has its own back link); on a phone the h2 is the page's title.
 */
function SectionBody({
  section,
  visibleTitle,
  parent,
}: {
  section: SettingsSection | SettingsSubPage;
  visibleTitle: boolean;
  /** A sub-page's section: a breadcrumb back to it goes above the h2. */
  parent?: SettingsSection | undefined;
}) {
  const id = useId();
  const { Component } = section;
  return (
    <section className="settings-section" aria-labelledby={id}>
      {parent ? (
        <nav aria-label="Breadcrumb" className="settings-crumbs">
          <GuardedLink href={hrefOf(parent)} className="settings-crumb-link">
            {parent.title}
          </GuardedLink>
          <span aria-hidden="true">/</span>
        </nav>
      ) : null}
      <h2 id={id} className={visibleTitle ? undefined : 'sr-only'}>
        {section.title}
      </h2>
      <Component />
    </section>
  );
}

/**
 * Settings: a sub-nav beside the current section (640 px and wider). On a phone `/settings` is the
 * list of sections and each section has a way back to it. `/settings` on a wider window opens the
 * first section the role may use; an unknown section goes back to `/settings`. A sub-page
 * (`/settings/about/licenses`) replaces its section's body and keeps the section current; an
 * unknown one goes back to the section.
 */
export function SettingsPage({
  section,
  sub,
}: {
  section?: string | undefined;
  sub?: string | undefined;
}) {
  const phone = usePhone();
  const can = useCan();
  // A section the role can't use is not listed, and its URL is not found.
  const sections = SETTINGS_SECTIONS.filter((s) => !s.permission || can(s.permission));
  const current = sections.find((s) => s.id === section);
  const first = sections[0];
  const subPage = current?.subs?.find((p) => p.id === sub);
  usePageTitle(current ? current.title : 'Settings');

  // Keyed: wouter's Redirect navigates on mount only, and one may follow the other.
  if (section !== undefined && !current) {
    return <NotFound backHref="/settings" backLabel="Back to settings" />;
  }
  if (current && sub !== undefined && !subPage) {
    return <Redirect key="section" to={hrefOf(current)} replace />;
  }

  if (!current) {
    if (!phone && first) return <Redirect key="first" to={hrefOf(first)} replace />;
    return (
      <div className="page settings-page">
        <div className="page-head">
          <h1>Settings</h1>
        </div>
        <ul className="settings-list" aria-label="Settings">
          {sections.map((s) => (
            <li key={s.id} className="settings-list-item">
              <GuardedLink href={hrefOf(s)} className="settings-list-link">
                <Icon name={s.icon} />
                <span>{s.title}</span>
                <span className="settings-list-chevron">
                  <Icon name="chevron-right" />
                </span>
              </GuardedLink>
            </li>
          ))}
        </ul>
      </div>
    );
  }

  if (phone) {
    return (
      <div className="page settings-page">
        <h1 className="sr-only">Settings</h1>
        {subPage ? (
          <GuardedLink href={hrefOf(current)} className="settings-back">
            <span aria-hidden="true">‹</span> {current.title}
          </GuardedLink>
        ) : (
          <GuardedLink href="/settings" className="settings-back">
            <span aria-hidden="true">‹</span> Settings
          </GuardedLink>
        )}
        <SectionBody section={subPage ?? current} visibleTitle />
      </div>
    );
  }

  return (
    <div className="page settings-page">
      <div className="page-head">
        <h1>Settings</h1>
      </div>
      <div className="settings-layout">
        <nav className="settings-nav" aria-label="Settings">
          {sections.map((s) => {
            const here = s.id === current.id;
            return (
              <GuardedLink
                key={s.id}
                href={hrefOf(s)}
                className={here ? 'settings-nav-item is-active' : 'settings-nav-item'}
                // On a sub-page the section is current, but its link is not this page.
                aria-current={here ? (subPage ? 'true' : 'page') : undefined}
              >
                <Icon name={s.icon} />
                <span>{s.title}</span>
              </GuardedLink>
            );
          })}
        </nav>
        <SectionBody
          section={subPage ?? current}
          visibleTitle={subPage !== undefined}
          parent={subPage ? current : undefined}
        />
      </div>
    </div>
  );
}
