import type { Permission } from '@transcoda/shared';
import type { ComponentType } from 'react';
import type { IconName } from '../components/Icon.tsx';
import { AboutSection } from './AboutSection.tsx';
import { AccountSection } from './AccountSection.tsx';
import { AuditSection } from './AuditSection.tsx';
import { GeneralSection } from './GeneralSection.tsx';
import { LicencesSection } from './LicencesSection.tsx';
import { PluginsSection } from './PluginsSection.tsx';
import { QueueSection } from './QueueSection.tsx';
import { RecycleSection } from './RecycleSection.tsx';
import { TokensSection } from './TokensSection.tsx';
import { UsersSection } from './UsersSection/UsersSection.tsx';
import { WorkersSection } from './WorkersSection/WorkersSection.tsx';

/** A page inside a section (`/settings/<section>/<id>`): the sub-nav keeps its section current. */
export interface SettingsSubPage {
  id: string;
  title: string;
  Component: ComponentType;
}

/** One Settings section: its URL segment (`/settings/<id>`), its title (the h2) and its body. */
export interface SettingsSection {
  id: string;
  title: string;
  icon: IconName;
  Component: ComponentType;
  subs?: readonly SettingsSubPage[] | undefined;
  /** What the role needs to see the section (the server refuses its changes without it); none: everyone. */
  permission?: Permission | undefined;
}

/**
 * The sections, in the design's order: General, Queue and engine, Workers, Recycle, Plugins, Users, Account,
 * API tokens, Audit log, About. `/settings` opens the first one.
 */
export const SETTINGS_SECTIONS: readonly SettingsSection[] = [
  {
    id: 'general',
    title: 'General',
    icon: 'settings',
    Component: GeneralSection,
    permission: 'settings:write',
  },
  {
    id: 'queue',
    title: 'Queue and engine',
    icon: 'jobs',
    Component: QueueSection,
    permission: 'settings:write',
  },
  {
    id: 'workers',
    title: 'Workers',
    icon: 'server',
    Component: WorkersSection,
    permission: 'settings:write',
  },
  {
    id: 'recycle',
    title: 'Recycle',
    icon: 'trash',
    Component: RecycleSection,
    permission: 'settings:write',
  },
  {
    id: 'plugins',
    title: 'Plugins',
    icon: 'plugins',
    Component: PluginsSection,
    permission: 'plugins:manage',
  },
  {
    id: 'users',
    title: 'Users',
    icon: 'users',
    Component: UsersSection,
    permission: 'users:manage',
  },
  { id: 'account', title: 'Account', icon: 'user', Component: AccountSection },
  { id: 'api-tokens', title: 'API tokens', icon: 'key', Component: TokensSection },
  {
    id: 'audit-log',
    title: 'Audit log',
    icon: 'history',
    Component: AuditSection,
    permission: 'audit:read',
  },
  {
    id: 'about',
    title: 'About',
    icon: 'info',
    Component: AboutSection,
    subs: [{ id: 'licenses', title: 'Open-source licenses', Component: LicencesSection }],
  },
];
