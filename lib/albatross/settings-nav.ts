import { SETTINGS_TABS, type SettingsTabId } from './teach-ui';

/* The settings rail groups the tabs by who they serve. SETTINGS_TABS stays the
 * source of ids and labels and of the deep-link contract; this file adds the
 * group each tab sits in. The label is enough to choose a tab. */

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

export const SETTINGS_TAB_GROUP: Record<SettingsTabId, SettingsGroupId> = {
  mailboxes: 'workspace',
  connections: 'workspace',
  areas: 'workspace',
  jev: 'behavior',
  sending: 'behavior',
  notifications: 'behavior',
  orders: 'behavior',
  brief: 'behavior',
  ai: 'behavior',
  narrative: 'behavior',
  appearance: 'you',
  abilities: 'you',
  shortcuts: 'you',
  advanced: 'you',
  personal: 'you',
  secure: 'you',
  account: 'you',
};

export interface SettingsNavItem {
  id: SettingsTabId;
  label: string;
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
      (tab) => SETTINGS_TAB_GROUP[tab.id] === group.id && !hidden.includes(tab.id),
    ).map(({ id, label }) => ({ id, label })),
  }));
}
