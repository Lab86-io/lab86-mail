import { SETTINGS_TABS, type SettingsTabId } from './teach-ui';

/* The settings rail groups the tabs by who they serve. SETTINGS_TABS stays the
 * source of ids and labels and of the deep-link contract; this file adds the
 * one-line purpose under each label and the group each tab sits in. */

export type SettingsGroupId = 'workspace' | 'behavior' | 'you';

export interface SettingsGroup {
  id: SettingsGroupId;
  label: string;
}

export const SETTINGS_GROUPS: ReadonlyArray<SettingsGroup> = [
  { id: 'workspace', label: 'Workspace' },
  { id: 'behavior', label: 'Behavior' },
  { id: 'you', label: 'You' },
];

export interface SettingsTabMeta {
  group: SettingsGroupId;
  /** One line, under the label. What the tab changes. */
  description: string;
}

export const SETTINGS_TAB_META: Record<SettingsTabId, SettingsTabMeta> = {
  jev: { group: 'behavior', description: 'Mail classification, relevance, and corrections.' },
  mailboxes: { group: 'workspace', description: 'Accounts, sync, and the search index.' },
  connections: { group: 'workspace', description: 'Tools that feed the brief and search.' },
  areas: { group: 'workspace', description: 'Where your mail and work belong.' },
  sending: { group: 'behavior', description: 'Undo window, signatures, replies, and your voice.' },
  notifications: { group: 'behavior', description: 'Check-ins, mail alerts, and quiet hours.' },
  orders: { group: 'behavior', description: 'What runs on its own, with a pause for each.' },
  brief: { group: 'behavior', description: 'When the brief arrives, and weekends.' },
  ai: { group: 'behavior', description: 'Models, keys, and your plan.' },
  narrative: { group: 'behavior', description: 'How the brief reads.' },
  appearance: { group: 'you', description: 'Palette, type, and corners.' },
  abilities: { group: 'you', description: 'Start something from what is open now.' },
  shortcuts: { group: 'you', description: 'Every key that moves you.' },
  advanced: { group: 'you', description: 'Optional surfaces, off by default.' },
  personal: { group: 'you', description: 'What Albatross types into forms for you.' },
  secure: { group: 'you', description: 'What Albatross uses on sites and never shows.' },
  account: { group: 'you', description: 'Sign-in, sessions, and deletion.' },
};

export interface SettingsNavItem {
  id: SettingsTabId;
  label: string;
  description: string;
}

/** Where the tab bar sits and where the active tab sits in it, in pixels. */
export interface TabStripGeometry {
  scrollLeft: number;
  /** The strip's visible width (clientWidth) and its full width (scrollWidth). */
  clientWidth: number;
  scrollWidth: number;
  /** Left edges on screen (getBoundingClientRect), and the tab's width. */
  stripLeft: number;
  tabLeft: number;
  tabWidth: number;
}

/**
 * The scroll position that puts the active tab in the middle of the phone's
 * horizontal tab bar, clamped to the ends. Null when the bar does not scroll
 * (the vertical rail from md up) or the tab is already in the middle.
 */
export function settingsTabScrollLeft(geometry: TabStripGeometry): number | null {
  const max = geometry.scrollWidth - geometry.clientWidth;
  if (max <= 0) return null;
  const tabStart = geometry.scrollLeft + (geometry.tabLeft - geometry.stripLeft);
  const centered = tabStart - (geometry.clientWidth - geometry.tabWidth) / 2;
  const target = Math.round(Math.min(max, Math.max(0, centered)));
  return target === Math.round(geometry.scrollLeft) ? null : target;
}

/**
 * The rail, in group order, each group in SETTINGS_TABS order. `hidden` names
 * the tabs the server turned off for this user (Passwords and IDs behind its
 * flag); they leave the rail.
 */
export function settingsNavGroups(
  hidden: ReadonlyArray<SettingsTabId> = [],
): ReadonlyArray<SettingsGroup & { items: SettingsNavItem[] }> {
  return SETTINGS_GROUPS.map((group) => ({
    ...group,
    items: SETTINGS_TABS.filter(
      (tab) => SETTINGS_TAB_META[tab.id].group === group.id && !hidden.includes(tab.id),
    ).map((tab) => ({
      id: tab.id,
      label: tab.label,
      description: SETTINGS_TAB_META[tab.id].description,
    })),
  }));
}
