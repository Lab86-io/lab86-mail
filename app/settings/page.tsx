'use client';

// Two-column settings: a left rail of section tabs, one section in the pane.
// Research (Albatross contract): Mobbin/Perplexity settings
// (mobbin.com/screens/01930a76-50aa-48a9-bc02-b5eceefa17d0) and Mobbin/Melio
// settings (mobbin.com/screens/ac45719a-952f-44c6-9bcc-ce8ce1580b36) — text-only
// tab rails on the left, a single focused content pane on the right.

import { UserButton, useClerk, useUser } from '@clerk/nextjs';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useConvexAuth, useMutation as useConvexMutation, useQuery as useConvexQuery } from 'convex/react';
import { Check, Loader2, MoreHorizontal, Pencil, Search } from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import {
  createContext,
  type ReactNode,
  Suspense,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { toast } from 'sonner';
import { useSecureDetails } from '@/components/ai-elements/use-secure-details';
import { TeachAreas } from '@/components/albatross/TeachAreas';
import { CapabilityList } from '@/components/capabilities/CapabilityList';
import { CAPABILITIES_TITLE } from '@/components/capabilities/WhatAlbatrossCanDo';
import { ConnectionLogo, ProviderLogo } from '@/components/icons/provider-logos';
import { NarrativeSettings } from '@/components/narrative/Narrative';
import { NeedsYouAlertsSettings } from '@/components/needs-you/NeedsYouAlertsSettings';
import { CommandPalette } from '@/components/palette/CommandPalette';
import { EXPORT_DESCRIPTION, ExportBeforeDelete, ExportDataButton } from '@/components/settings/AccountData';
import { AccountPlanRow } from '@/components/settings/AccountPlan';
import { AiSection } from '@/components/settings/AiSection';
import { BriefSection } from '@/components/settings/BriefSection';
import { ContactsStatusLine } from '@/components/settings/ContactsStatusLine';
import { JevSection } from '@/components/settings/JevSection';
import {
  McpConnectionIdentity,
  McpConnectionTitle,
  McpReconnectNote,
  McpStaleNote,
  McpSyncProblemNote,
} from '@/components/settings/McpConnectionNotes';
import { PersonalDetailsSection } from '@/components/settings/PersonalDetailsSection';
import { SavedRepliesSettings } from '@/components/settings/SavedRepliesSettings';
import { SecureDetailsSection } from '@/components/settings/SecureDetailsSection';
import { SignatureSettings } from '@/components/settings/SignatureSettings';
import { StandingOrdersSection } from '@/components/settings/StandingOrdersSection';
import { useFilesSurface, useSetFilesSurface } from '@/components/settings/surfaces';
import { VoiceProfileSettings } from '@/components/settings/VoiceProfileSettings';
import { WithoutNeedsYou } from '@/components/settings/WithoutNeedsYou';
import { SHORTCUTS } from '@/components/shell/ShortcutsSheet';
import { ThemePanel, useApplyThemeExtras } from '@/components/shell/ThemePanel';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DotGridGlow } from '@/components/ui/dot-grid-glow';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { api } from '@/convex/_generated/api';
import { SECURE_COPY } from '@/lib/albatross/secure-view';
import { settingsNavGroups, settingsTabScrollLeft } from '@/lib/albatross/settings-nav';
import { type SettingsTabId, settingsTabFromSearch } from '@/lib/albatross/teach-ui';
import { signOutAndClearStorage } from '@/lib/auth/sign-out-storage';
import { useClientStore } from '@/lib/client-state';
import type { ContactAccountStatus } from '@/lib/contacts/lookup';
import { mcpConnectionDisplay, mcpConnectRowCopy, mcpConnectRows } from '@/lib/mcp/connection-display';
import {
  initialNotificationForm,
  type NotificationPreferences,
  notificationPreferenceInput,
} from '@/lib/notifications/preferences';
import { abandonBrowserPush, enableBrowserPush } from '@/lib/notifications/web-push-client';
import { DEFAULT_UNDO_SEND_SECONDS, UNDO_SEND_CHOICES } from '@/lib/shared/sending';
import { cn } from '@/lib/utils';

// useSearchParams needs a Suspense boundary for static generation.
export default function SettingsPage() {
  return (
    <Suspense fallback={null}>
      <SettingsPageBody />
    </Suspense>
  );
}

const TAB_SECTIONS: Record<SettingsTabId, () => ReactNode> = {
  jev: () => <JevSection />,
  appearance: () => (
    <section>
      <SectionHeading title="Appearance" />
      <ThemePanel inline />
    </section>
  ),
  mailboxes: () => <MailboxesSection />,
  connections: () => <ConnectionsSection />,
  areas: () => <TeachAreas />,
  sending: () => (
    <>
      <SendingSection />
      <SignatureSettings />
      <SavedRepliesSettings />
      <VoiceProfileSettings />
    </>
  ),
  // Mail alerts render inside the section, so quiet hours read its saved zone.
  notifications: () => <NotificationsSection />,
  orders: () => <StandingOrdersSection />,
  brief: () => <BriefSection />,
  ai: () => <AiSection heading={<SectionHeading title="Intelligence" />} />,
  narrative: () => <NarrativeSettings />,
  abilities: () => (
    <section>
      <SectionHeading title={CAPABILITIES_TITLE} />
      <CapabilityList />
    </section>
  ),
  shortcuts: () => <ShortcutsSection />,
  advanced: () => <AdvancedSection />,
  personal: () => <PersonalDetailsTab />,
  secure: () => <SecureDetailsSection />,
  account: () => <AccountSection />,
};

/** The account name feeds the legal-name hint (S23); without Clerk there is none. */
function PersonalDetailsTab() {
  const { user } = useUser();
  return <PersonalDetailsSection accountName={user?.fullName ?? null} />;
}

// Surfaces that are not part of the product's spine. The board is one: a place
// the user has to maintain, which is the opposite of what Albatross is for.
// It stays available for the people who want it, and off by default.
function AdvancedSection() {
  const boardEnabled = useClientStore((s) => s.boardSurfaceEnabled);
  const setBoardEnabled = useClientStore((s) => s.setBoardSurfaceEnabled);
  const filesEnabled = useFilesSurface();
  const setFiles = useSetFilesSurface();
  return (
    <section>
      <SectionHeading title="Advanced" />
      <SettingsCard>
        <SettingsRow
          id="files-surface"
          label="Show Files"
          description="Links to a document open it either way."
          control={
            <Switch
              id="files-surface"
              checked={filesEnabled}
              disabled={setFiles.isPending}
              onCheckedChange={(on) => setFiles.mutate(on)}
            />
          }
        />
        <SettingsRow
          id="board-surface"
          label="Show the board"
          description="Your tasks in columns."
          control={<Switch id="board-surface" checked={boardEnabled} onCheckedChange={setBoardEnabled} />}
        />
      </SettingsCard>
    </section>
  );
}

/** Opens another settings tab from inside a section, the way the rail does. */
const OpenSettingsTab = createContext<(tab: SettingsTabId) => void>(() => {});

function SettingsPageBody() {
  useApplyThemeExtras();
  const searchParams = useSearchParams();
  // Local state owns the active tab; the URL mirrors it (replaceState, no
  // navigation) so /settings?tab=areas deep-links and refresh keeps its place.
  const [tab, setTab] = useState<SettingsTabId>(() => settingsTabFromSearch(searchParams.get('tab')));
  useEffect(() => {
    const connected = searchParams.get('mcp_connected');
    const error = searchParams.get('mcp_error');
    if (connected) toast.success(`${connected} connected`);
    if (error) toast.error(error);
    if (connected || error) {
      setTab('connections');
      window.history.replaceState(null, '', '/settings?tab=connections');
    }
  }, [searchParams]);
  const selectTab = (next: SettingsTabId) => {
    setTab(next);
    window.history.replaceState(null, '', `/settings?tab=${next}`);
  };
  // Passwords and IDs is behind a server flag: off for this user, the tab
  // leaves the rail and a deep link to it lands on Personal details.
  const secure = useSecureDetails();
  const hiddenTabs = useMemo<SettingsTabId[]>(
    () => (secure.data && !secure.data.enabled ? ['secure'] : []),
    [secure.data],
  );
  useEffect(() => {
    if (tab !== 'secure' || !hiddenTabs.includes('secure')) return;
    setTab('personal');
    window.history.replaceState(null, '', '/settings?tab=personal');
  }, [tab, hiddenTabs]);
  // On a phone the tabs are one horizontal bar. Bring the active tab into view
  // on load (a deep link can name the last tab) and each time it changes.
  const navRef = useRef<HTMLElement>(null);
  const tabScrolled = useRef(false);
  useEffect(() => {
    const nav = navRef.current;
    const active = nav?.querySelector<HTMLElement>(`[data-settings-tab="${tab}"]`);
    if (!nav || !active) return;
    const strip = nav.getBoundingClientRect();
    const item = active.getBoundingClientRect();
    const left = settingsTabScrollLeft({
      scrollLeft: nav.scrollLeft,
      clientWidth: nav.clientWidth,
      scrollWidth: nav.scrollWidth,
      stripLeft: strip.left,
      tabLeft: item.left,
      tabWidth: item.width,
    });
    const smooth = tabScrolled.current && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    tabScrolled.current = true;
    if (left !== null) nav.scrollTo({ left, behavior: smooth ? 'smooth' : 'auto' });
  }, [tab]);

  return (
    <main className="app-paper relative min-h-dvh text-[var(--color-text)]">
      <DotGridGlow />
      <CommandPalette />
      <div className="relative z-10 mx-auto max-w-5xl px-5 py-8 sm:py-12">
        <header className="relative mb-8">
          <button
            type="button"
            onClick={() => useClientStore.getState().setPaletteOpen(true)}
            aria-label="Search everything"
            title="Search everything (⌘/Ctrl F or /)"
            className="absolute right-0 top-0 flex items-center gap-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-elevated)] px-3 py-2 text-[12px] text-[var(--color-text-muted)] hover:text-[var(--color-text)]"
          >
            Search
          </button>
          <Link
            href="/"
            className="mb-5 inline-flex items-center gap-1.5 text-[12.5px] text-[var(--color-text-muted)] transition-colors hover:text-[var(--color-text)]"
          >
            Back to Albatross
          </Link>
          <h1 className="text-[26px] font-semibold tracking-tight">Settings</h1>
        </header>
        <div className="flex flex-col gap-6 md:grid md:grid-cols-[210px_minmax(0,1fr)] md:gap-10">
          {/* Mobile: a horizontal scroller above the pane; md+: a sticky left
              rail in three groups. Text only, per the Albatross rail contract. */}
          <nav
            ref={navRef}
            aria-label="Settings sections"
            className="-mx-5 flex gap-1 overflow-x-auto px-5 md:sticky md:top-8 md:mx-0 md:flex-col md:gap-5 md:self-start md:overflow-visible md:px-0"
          >
            {settingsNavGroups(hiddenTabs).map((group) => (
              <div key={group.id} className="flex shrink-0 gap-1 md:flex-col md:gap-0.5">
                <span className="hidden px-3 pb-1 text-[11px] font-medium text-[var(--color-text-faint)] md:block">
                  {group.label}
                </span>
                {group.items.map((item) => {
                  const active = tab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      data-settings-tab={item.id}
                      onClick={() => selectTab(item.id)}
                      aria-current={active ? 'page' : undefined}
                      className={cn(
                        'shrink-0 rounded-lg px-3 py-1.5 text-left text-[13px] leading-tight transition-colors md:w-full md:py-2',
                        active
                          ? 'bg-[var(--color-accent-soft)] font-medium text-[var(--color-accent)]'
                          : 'text-[var(--color-text-muted)] hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-text)]',
                      )}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>
            ))}
          </nav>
          <div className="min-w-0">
            <OpenSettingsTab.Provider value={selectTab}>{TAB_SECTIONS[tab]()}</OpenSettingsTab.Provider>
          </div>
        </div>
      </div>
    </main>
  );
}

function SectionHeading({
  title,
  badge,
  aside,
}: {
  title: string;
  badge?: ReactNode;
  /** Only a state that changes what the user does next: a save in progress. */
  aside?: ReactNode;
}) {
  return (
    <div className="mb-5 flex flex-wrap items-center justify-between gap-x-6 gap-y-1">
      <div className="flex min-w-0 items-center gap-2">
        <h2 className="text-[17px] font-semibold tracking-tight">{title}</h2>
        {badge}
      </div>
      {aside ? <span className="shrink-0 text-[11.5px] text-[var(--color-text-muted)]">{aside}</span> : null}
    </div>
  );
}

// The shared shape of a settings group: one card, one row per choice, the
// label and its consequence on the left, the control on the right.
function SettingsCard({
  children,
  tone = 'default',
  className,
}: {
  children: ReactNode;
  tone?: 'default' | 'danger';
  className?: string;
}) {
  return (
    <div
      className={cn(
        'divide-y divide-[var(--color-border)] rounded-xl border bg-[var(--color-bg-elevated)] shadow-[var(--shadow-soft)]',
        tone === 'danger' ? 'border-[var(--color-danger)]/30' : 'border-[var(--color-border)]',
        className,
      )}
    >
      {children}
    </div>
  );
}

function SettingsRow({
  id,
  label,
  description,
  hint,
  control,
  disabled,
}: {
  id?: string;
  label: ReactNode;
  description?: ReactNode;
  /** A live read-out under the description: a status, a warning, a result. */
  hint?: ReactNode;
  control?: ReactNode;
  disabled?: boolean;
}) {
  return (
    <div
      className={cn(
        'flex flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 py-3',
        disabled && 'opacity-55',
      )}
    >
      <div className="min-w-0 flex-1 basis-60">
        {id ? (
          <Label htmlFor={id} className="text-[13px] font-medium">
            {label}
          </Label>
        ) : (
          <p className="text-[13px] font-medium">{label}</p>
        )}
        {description ? (
          <p className="mt-0.5 text-[11.5px] leading-relaxed text-[var(--color-text-muted)]">{description}</p>
        ) : null}
        {hint ? <div className="mt-1 text-[11px] text-[var(--color-text-faint)]">{hint}</div> : null}
      </div>
      {control ? <div className="flex shrink-0 items-center gap-2">{control}</div> : null}
    </div>
  );
}

// A small "Beta" pill for features that ship but aren't proven against real
// external services yet (the connectors haven't been verified end-to-end).
function BetaBadge() {
  return (
    <Badge
      variant="outline"
      className="border-amber-500/40 bg-amber-500/10 text-[10px] font-semibold text-amber-600 dark:text-amber-400"
    >
      Beta
    </Badge>
  );
}

// ---------------------------------------------------------------------------
// Keyboard shortcuts (moved here from the rail's footer sheet)
// ---------------------------------------------------------------------------

function ShortcutsSection() {
  const [query, setQuery] = useState('');
  const needle = query.trim().toLowerCase();
  const rows = needle
    ? SHORTCUTS.filter(
        ([keys, label]) =>
          label.toLowerCase().includes(needle) || keys.some((key) => key.toLowerCase().includes(needle)),
      )
    : SHORTCUTS;
  return (
    <section>
      <SectionHeading title="Keyboard shortcuts" />
      <div className="relative mb-3 max-w-xs">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-[var(--color-text-faint)]" />
        <Input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Find a shortcut"
          aria-label="Find a shortcut"
          className="h-8 pl-8 text-[12.5px]"
        />
      </div>
      <SettingsCard>
        {rows.length ? (
          <div className="grid grid-cols-1 gap-x-10 gap-y-1.5 p-4 text-[13px] sm:grid-cols-2">
            {rows.map(([keys, label]) => (
              <div key={label} className="flex items-center justify-between gap-3 py-0.5">
                <span className="text-[var(--color-text-muted)]">{label}</span>
                <span className="flex shrink-0 items-center gap-1">
                  {keys.map((k) => (
                    <kbd
                      key={k}
                      className="rounded border border-[var(--color-border)] bg-[var(--color-bg-subtle)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--color-text)]"
                    >
                      {k}
                    </kbd>
                  ))}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <p className="px-4 py-6 text-center text-[12.5px] text-[var(--color-text-muted)]">
            No shortcut matches “{query.trim()}”.
          </p>
        )}
      </SettingsCard>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------

function SendingSection() {
  const qc = useQueryClient();
  const { data } = useQuery({
    queryKey: ['prefs'],
    queryFn: async () => (await fetchJson('/api/prefs')).prefs as { undoSendSeconds: number },
  });
  const undoSendSeconds = data?.undoSendSeconds ?? DEFAULT_UNDO_SEND_SECONDS;

  const save = useMutation({
    mutationFn: async (seconds: number) => postJson('/api/prefs', { undoSendSeconds: seconds }),
    onSuccess: () => {
      toast.success('Saved');
      qc.invalidateQueries({ queryKey: ['prefs'] });
    },
    onError: (err: any) => toast.error(err?.message || 'Could not save'),
  });

  return (
    <section>
      <SectionHeading title="Sending" aside={save.isPending ? 'Saving…' : undefined} />
      <SettingsCard>
        <SettingsRow
          label="Undo send window"
          description="Scheduled sends do not use it."
          control={
            <Select value={String(undoSendSeconds)} onValueChange={(value) => save.mutate(Number(value))}>
              <SelectTrigger size="sm" className="w-36" aria-label="Undo send window">
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="end">
                {UNDO_SEND_CHOICES.map((option) => (
                  <SelectItem key={option.value} value={String(option.value)}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          }
        />
      </SettingsCard>
    </section>
  );
}

function NotificationsSection() {
  const { isAuthenticated } = useConvexAuth();
  const remote = useConvexQuery(api.albatrossNotifications.getPreferences, isAuthenticated ? {} : 'skip') as
    | NotificationPreferences
    | undefined;
  const savePreferences = useConvexMutation(api.albatrossNotifications.savePreferences);
  const [prefs, setPrefs] = useState<NotificationPreferences | null>(null);
  // The last saved shape. Dirty means the form differs from it.
  const [baseline, setBaseline] = useState<NotificationPreferences | null>(null);
  const [saving, setSaving] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushMessage, setPushMessage] = useState<string | null>(null);
  const deviceTimezone = useMemo(() => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC', []);
  const timezones = useMemo(() => {
    try {
      const intl = Intl as unknown as { supportedValuesOf?: (key: string) => string[] };
      return intl.supportedValuesOf?.('timeZone') ?? [];
    } catch {
      return [];
    }
  }, []);

  // With nothing saved yet, the device zone is saved at once. The check-in,
  // the brief, and quiet hours then read one saved zone.
  const seeding = useRef(false);
  useEffect(() => {
    if (!remote || prefs) return;
    const { form, seed } = initialNotificationForm(remote, deviceTimezone);
    setPrefs(form);
    setBaseline(form);
    if (!seed || seeding.current) return;
    seeding.current = true;
    savePreferences(seed).catch(() => {
      // Not saved: the zone shows as an unsaved change, with Save.
      setBaseline({ ...form, timezone: remote.timezone });
    });
  }, [deviceTimezone, prefs, remote, savePreferences]);

  const update = <K extends keyof NotificationPreferences>(key: K, value: NotificationPreferences[K]) => {
    setPrefs((current) => (current ? { ...current, [key]: value } : current));
  };
  const dirty = Boolean(
    prefs &&
      baseline &&
      JSON.stringify(notificationPreferenceInput(prefs)) !==
        JSON.stringify(notificationPreferenceInput(baseline)),
  );

  const save = async () => {
    if (!prefs) return;
    setSaving(true);
    try {
      await savePreferences(notificationPreferenceInput(prefs));
      setBaseline(prefs);
      toast.success('Notification preferences saved');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not save notification preferences');
    } finally {
      setSaving(false);
    }
  };

  // This browser is subscribed. The evening check-in reads the flag too.
  const rememberWebPush = async () => {
    if (!prefs) return;
    const before = prefs.webPushEnabled;
    const next = { ...prefs, webPushEnabled: true };
    setPrefs(next);
    try {
      await savePreferences(notificationPreferenceInput(next));
    } catch (error) {
      // Only this field goes back: other edits in the form stay.
      setPrefs((current) => (current ? { ...current, webPushEnabled: before } : current));
      throw error;
    }
    setBaseline((current) => (current ? { ...current, webPushEnabled: true } : current));
  };

  const enablePush = async () => {
    if (!prefs || pushBusy) return;
    setPushBusy(true);
    setPushMessage(null);
    try {
      const { created } = await enableBrowserPush();
      try {
        await rememberWebPush();
      } catch (error) {
        if (created) await abandonBrowserPush();
        throw error;
      }
      setPushMessage('This browser now shows alerts.');
    } catch (error) {
      setPushMessage(error instanceof Error ? error.message : 'Could not enable alerts in this browser.');
    } finally {
      setPushBusy(false);
    }
  };

  if (!prefs) return <p className="text-[12.5px] text-[var(--color-text-muted)]">Loading preferences…</p>;

  const zoneOptions = timezones.includes(prefs.timezone) ? timezones : [prefs.timezone, ...timezones];

  return (
    <section>
      <SectionHeading title="Notifications" />
      <SettingsCard>
        <SettingsRow
          id="checkin-enabled"
          label="Evening check-in"
          description="Asks what you finished today."
          control={
            <Switch
              id="checkin-enabled"
              checked={prefs.eveningCheckinEnabled}
              onCheckedChange={(value) => update('eveningCheckinEnabled', value)}
            />
          }
        />
        <SettingsRow
          id="checkin-time"
          label="Check-in time"
          disabled={!prefs.eveningCheckinEnabled}
          control={
            <Input
              id="checkin-time"
              className="w-36"
              type="time"
              value={prefs.eveningCheckinLocalTime}
              onChange={(event) => update('eveningCheckinLocalTime', event.target.value)}
            />
          }
        />
        <SettingsRow
          id="checkin-timezone"
          label="Timezone"
          description="The check-in, the brief, and quiet hours use it."
          hint={
            prefs.timezone === deviceTimezone ? null : (
              <button
                type="button"
                className="underline underline-offset-2 hover:text-[var(--color-text)]"
                onClick={() => update('timezone', deviceTimezone)}
              >
                Use this device’s zone ({deviceTimezone.replaceAll('_', ' ')})
              </button>
            )
          }
          control={
            zoneOptions.length > 1 ? (
              <Select value={prefs.timezone} onValueChange={(value) => update('timezone', value)}>
                <SelectTrigger id="checkin-timezone" size="sm" className="w-60">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent align="end" className="max-h-72">
                  {zoneOptions.map((zone) => (
                    <SelectItem key={zone} value={zone}>
                      {zone.replaceAll('_', ' ')}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <Input
                id="checkin-timezone"
                className="w-60"
                value={prefs.timezone}
                onChange={(event) => update('timezone', event.target.value)}
              />
            )
          }
        />
      </SettingsCard>

      <SettingsCard className="mt-4">
        <SettingsRow
          id="inapp-enabled"
          label="Notifications in the app"
          control={
            <Switch
              id="inapp-enabled"
              checked={prefs.inAppEnabled}
              onCheckedChange={(value) => update('inAppEnabled', value)}
            />
          }
        />
        <WithoutNeedsYou>
          <SettingsRow
            label="Alerts in this browser"
            hint={pushMessage}
            control={
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={pushBusy}
                onClick={() => void enablePush()}
              >
                {pushBusy ? 'Enabling…' : 'Enable'}
              </Button>
            }
          />
        </WithoutNeedsYou>
        <SettingsRow
          id="fallback-enabled"
          label="Email me if I do not answer the check-in"
          control={
            <Switch
              id="fallback-enabled"
              checked={prefs.emailFallbackEnabled}
              onCheckedChange={(value) => update('emailFallbackEnabled', value)}
            />
          }
        />
        <SettingsRow
          id="fallback-delay"
          label="Wait before the email"
          disabled={!prefs.emailFallbackEnabled}
          control={
            <>
              <Input
                id="fallback-delay"
                className="w-24"
                type="number"
                min={15}
                max={1440}
                step={15}
                disabled={!prefs.emailFallbackEnabled}
                value={prefs.emailFallbackDelayMinutes}
                onChange={(event) => update('emailFallbackDelayMinutes', Number(event.target.value) || 90)}
              />
              <span className="text-[11.5px] text-[var(--color-text-muted)]">minutes</span>
            </>
          }
        />
      </SettingsCard>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Button disabled={saving || !dirty} onClick={() => void save()}>
          {saving ? 'Saving…' : 'Save changes'}
        </Button>
        {dirty ? (
          <Button variant="ghost" disabled={saving} onClick={() => baseline && setPrefs(baseline)}>
            Discard
          </Button>
        ) : null}
      </div>
      <NeedsYouAlertsSettings
        timezone={baseline?.timezone ?? prefs.timezone}
        remote={remote}
        onBrowserPushEnabled={rememberWebPush}
      />
    </section>
  );
}

// ---------------------------------------------------------------------------
// Mailboxes
// ---------------------------------------------------------------------------

interface SyncState {
  accountId: string;
  status: string;
  corpusReady: boolean;
  error?: string;
}

function MailboxesSection() {
  const qc = useQueryClient();
  const { data: nylas } = useQuery({
    queryKey: ['nylas-status'],
    queryFn: async () => fetchJson('/api/nylas/status'),
    refetchInterval: (query) =>
      (query.state.data?.syncStates || []).some(
        (s: SyncState) => !s.corpusReady && s.status !== 'error' && s.status !== 'idle',
      ) ||
      (query.state.data?.contacts || []).some(
        (c: ContactAccountStatus) => c.state === 'syncing' || c.state === 'pending',
      )
        ? 15_000
        : false,
  });

  const disconnect = useMutation({
    mutationFn: async (accountId: string) => postJson('/api/nylas/disconnect', { accountId }),
    onSuccess: () => {
      toast.success('Account disconnected');
      qc.invalidateQueries({ queryKey: ['nylas-status'] });
      qc.invalidateQueries({ queryKey: ['accounts'] });
    },
    onError: (err: any) => toast.error(err?.message || 'Could not disconnect account'),
  });
  const saveAlias = useMutation({
    mutationFn: async ({ accountId, displayName }: { accountId: string; displayName: string }) =>
      patchJson('/api/nylas/account', { accountId, displayName }),
    onSuccess: () => {
      toast.success('Alias saved');
      qc.invalidateQueries({ queryKey: ['nylas-status'] });
      qc.invalidateQueries({ queryKey: ['accounts'] });
    },
    onError: (err: any) => toast.error(err?.message || 'Could not save alias'),
  });
  const resyncMail = useMutation({
    mutationFn: async (accountId: string) => postJson('/api/mail/resync', { accountId }),
    onSuccess: () => {
      toast.success('Download started. You can keep using this mailbox.');
      qc.invalidateQueries({ queryKey: ['nylas-status'] });
    },
    onError: (err: any) => toast.error(err?.message || 'Could not start the download'),
  });
  const resyncCalendar = useMutation({
    mutationFn: async (accountId: string) => postJson('/api/calendar/resync', { accountId }),
    onSuccess: () => toast.success('Calendar refresh started'),
    onError: (err: any) => toast.error(err?.message || 'Could not refresh the calendar'),
  });
  const resyncContacts = useMutation({
    mutationFn: async (accountId: string) => postJson('/api/contacts/resync', { accountId }),
    onSuccess: () => {
      toast.success('Contacts refresh started');
      qc.invalidateQueries({ queryKey: ['nylas-status'] });
    },
    onError: (err: any) => toast.error(err?.message || 'Could not refresh the contacts'),
  });

  const accounts: any[] = nylas?.accounts || [];
  const syncByAccount = new Map<string, SyncState>(
    ((nylas?.syncStates || []) as SyncState[]).map((s) => [s.accountId, s]),
  );
  const contactsByAccount = new Map<string, ContactAccountStatus>(
    ((nylas?.contacts || []) as ContactAccountStatus[]).map((c) => [c.accountId, c]),
  );
  const capabilities = (nylas?.capabilities || []).filter((c: any) => c.visible);
  const icloud = capabilities.find((c: any) => c.provider === 'icloud');

  return (
    <section>
      <SectionHeading title="Mailboxes" />
      <div className="space-y-2.5">
        {accounts.map((account) => (
          <MailboxCard
            key={account.accountId}
            account={account}
            sync={syncByAccount.get(account.accountId)}
            contacts={contactsByAccount.get(account.accountId)}
            onSaveAlias={(displayName) => saveAlias.mutate({ accountId: account.accountId, displayName })}
            onResyncMail={() => resyncMail.mutate(account.accountId)}
            onResyncCalendar={() => resyncCalendar.mutate(account.accountId)}
            onResyncContacts={() => resyncContacts.mutate(account.accountId)}
            onDisconnect={() => {
              if (window.confirm(`Disconnect ${account.email}? Its mail is removed from Albatross.`)) {
                disconnect.mutate(account.accountId);
              }
            }}
            busy={disconnect.isPending || saveAlias.isPending}
          />
        ))}
        {!accounts.length ? (
          <div className="rounded-xl border border-dashed border-[var(--color-border)] px-4 py-6 text-center text-[13px] text-[var(--color-text-muted)]">
            No mailboxes yet. Connect one below.
          </div>
        ) : null}
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        {capabilities.map((capability: any) => (
          <Button
            key={capability.provider}
            variant="outline"
            size="sm"
            asChild={capability.connectable}
            disabled={!capability.connectable}
            className="gap-2"
          >
            {capability.connectable ? (
              <a href={`/api/nylas/connect?provider=${capability.provider}`}>Connect {capability.label}</a>
            ) : (
              <span>{capability.label}</span>
            )}
          </Button>
        ))}
      </div>
      {icloud ? (
        <p className="mt-2 text-[11.5px] text-[var(--color-text-muted)]">
          {icloud.connectable
            ? 'iCloud needs an app-specific password — create one at appleid.apple.com, then connect.'
            : icloud.reason}
        </p>
      ) : null}
    </section>
  );
}

function MailboxCard({
  account,
  sync,
  contacts,
  onSaveAlias,
  onResyncMail,
  onResyncCalendar,
  onResyncContacts,
  onDisconnect,
  busy,
}: {
  account: any;
  sync?: SyncState;
  contacts?: ContactAccountStatus;
  onSaveAlias: (displayName: string) => void;
  onResyncMail: () => void;
  onResyncCalendar: () => void;
  onResyncContacts: () => void;
  onDisconnect: () => void;
  busy: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [alias, setAlias] = useState(account.displayName || '');
  const connected = account.status === 'connected';
  // Re-running OAuth on the same address upserts the existing grant with the
  // connector's current scope list — this is how an account picks up newly
  // added scopes (e.g. calendar) without being removed first. The account id
  // lets a direct Google account reconnect directly (lib/google/connect.ts).
  const reconnectHref = `/api/nylas/connect?provider=${account.provider}&account=${encodeURIComponent(account.accountId)}&redirectTo=/settings`;

  return (
    <div className="flex items-center gap-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-elevated)] px-4 py-3 shadow-[var(--shadow-soft)]">
      <div className="grid size-9 shrink-0 place-items-center rounded-lg border border-[var(--color-control-border)] bg-[var(--color-control)] shadow-[var(--shadow-control)]">
        <ProviderLogo provider={account.provider} className="size-4.5" />
      </div>
      <div className="min-w-0 flex-1">
        {editing ? (
          <form
            className="flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              onSaveAlias(alias);
              setEditing(false);
            }}
          >
            <Input
              value={alias}
              onChange={(event) => setAlias(event.target.value)}
              placeholder="Alias (e.g. Work)"
              className="h-7 w-44 text-[13px]"
              autoFocus
            />
            <Button type="submit" size="sm" variant="outline" className="h-7 px-2">
              <Check className="size-3" />
            </Button>
          </form>
        ) : (
          <div className="flex items-center gap-1.5">
            <span className="truncate text-[13.5px] font-medium">{account.displayName || account.email}</span>
            <button
              type="button"
              onClick={() => setEditing(true)}
              className="grid size-5 place-items-center rounded text-[var(--color-text-faint)] hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-text)]"
              title="Rename mailbox"
            >
              <Pencil className="size-3" />
            </button>
          </div>
        )}
        {account.displayName && account.displayName !== account.email ? (
          <div className="truncate text-[11.5px] text-[var(--color-text-muted)]">{account.email}</div>
        ) : null}
        <SyncStatusLine
          sync={sync}
          connected={connected}
          reconnectHref={account.status === 'error' ? reconnectHref : undefined}
        />
        {connected ? <ContactsStatusLine status={contacts} reconnectHref={reconnectHref} /> : null}
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            size="icon-sm"
            variant="outline"
            disabled={busy}
            className="shrink-0 text-[var(--color-text-muted)] hover:text-[var(--color-text)]"
            title="Account actions"
          >
            <MoreHorizontal className="size-3.5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuItem onSelect={() => onResyncMail()} className="text-[12.5px]">
            Download mail again
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => onResyncCalendar()} className="text-[12.5px]">
            Refresh calendar
          </DropdownMenuItem>
          {connected ? (
            <DropdownMenuItem onSelect={() => onResyncContacts()} className="text-[12.5px]">
              Refresh contacts
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem asChild className="text-[12.5px]">
            <a href={reconnectHref}>Reconnect</a>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onSelect={() => onDisconnect()}
            className="text-[12.5px] text-[var(--color-danger)] focus:text-[var(--color-danger)]"
          >
            Remove account & data
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

function SyncStatusLine({
  sync,
  connected,
  reconnectHref,
}: {
  sync?: SyncState;
  connected: boolean;
  reconnectHref?: string;
}) {
  if (reconnectHref) {
    return (
      <div className="mt-1 text-[11px] font-medium text-[var(--color-danger)]">
        New mail has stopped. Sign in again to continue.{' '}
        <a href={reconnectHref} className="underline">
          Reconnect
        </a>
      </div>
    );
  }
  if (!connected) {
    return <div className="mt-1 text-[11px] font-medium text-[var(--color-danger)]">Disconnected</div>;
  }
  if (!sync || sync.status === 'idle') {
    return <div className="mt-1 text-[11px] text-[var(--color-text-faint)]">Waiting for the first mail</div>;
  }
  if (sync.status === 'error') {
    return (
      <div className="mt-1 text-[11px] font-medium text-[var(--color-danger)]">
        Mail did not update. {sync.error || 'Albatross tries again by itself.'}
      </div>
    );
  }
  // A mailbox that works says nothing. Only a mailbox that needs time or a
  // sign-in has a line here.
  if (sync.corpusReady) return null;
  return (
    <div className="mt-1 flex items-center gap-1.5 text-[11px] text-[var(--color-accent)]">
      <Loader2 className="size-3 animate-spin" />
      Getting your mail. Search is not complete yet.
    </div>
  );
}

// ---------------------------------------------------------------------------
// Connections (connected tools)
// ---------------------------------------------------------------------------

type McpServer = 'github' | 'bitbucket' | 'jira' | 'slack' | 'granola';

interface McpConnectionRow {
  connectionId: string;
  server: McpServer;
  serverUrl: string;
  authKind?: 'token' | 'oauth';
  // `error` means the saved sign-in failed and the user must reconnect.
  status: 'connected' | 'disconnected' | 'error';
  displayName?: string;
  scopes: string[];
  includeInBrief: boolean;
  includeInSearch: boolean;
  lastSyncedAt?: number;
  error?: string;
  lastSyncError?: string;
  lastSyncErrorAt?: number;
  lastSyncOkAt?: number;
  syncStatus?: 'idle' | 'syncing' | 'ready' | 'error';
  accountEmail?: string;
  workspaceName?: string;
  syncError?: string;
}

interface McpServerInfo {
  id: McpServer;
  label: string;
  tokenLabel: string;
  tokenHelp: string;
  connectMode: 'token' | 'oauth';
  /** True when the user can connect several accounts (one Slack connection per workspace). */
  multipleAccounts?: boolean;
}

function ConnectionsSection() {
  const qc = useQueryClient();
  const [tokenInputs, setTokenInputs] = useState<Record<string, string>>({});
  const [nameInputs, setNameInputs] = useState<Record<string, string>>({});

  const { data } = useQuery({
    queryKey: ['mcp-status'],
    queryFn: async () => fetchJson('/api/mcp/status'),
  });

  const connect = useMutation({
    mutationFn: async ({
      server,
      token,
      displayName,
    }: {
      server: McpServer;
      token: string;
      displayName?: string;
    }) => postJson('/api/mcp/connect', { server, token, displayName }),
    onSuccess: (result, variables) => {
      if (result?.validation?.ok === false) {
        toast.error(`Saved, but validation failed: ${result.validation.error || 'check the token'}`);
      } else {
        toast.success('Connected');
      }
      setTokenInputs((prev) => ({ ...prev, [variables.server]: '' }));
      setNameInputs((prev) => ({ ...prev, [variables.server]: '' }));
      qc.invalidateQueries({ queryKey: ['mcp-status'] });
    },
    onError: (err: any) => toast.error(err?.message || 'Could not connect'),
  });

  const resync = useMutation({
    mutationFn: async (connectionId: string) => postJson('/api/mcp/resync', { connectionId }),
    onSuccess: (result) => {
      if (result?.result?.ok === false) {
        toast.error(result.result.error || 'Refresh failed');
      } else {
        toast.success('Refreshed');
      }
      qc.invalidateQueries({ queryKey: ['mcp-status'] });
    },
    onError: (err: any) => toast.error(err?.message || 'Could not start the refresh'),
  });

  const disconnect = useMutation({
    mutationFn: async (connectionId: string) => postJson('/api/mcp/disconnect', { connectionId }),
    onSuccess: () => {
      toast.success('Disconnected');
      qc.invalidateQueries({ queryKey: ['mcp-status'] });
    },
    onError: (err: any) => toast.error(err?.message || 'Could not disconnect'),
  });

  const toggle = useMutation({
    mutationFn: async (body: { connectionId: string; includeInBrief?: boolean; includeInSearch?: boolean }) =>
      postJson('/api/mcp/toggle', body),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['mcp-status'] }),
    onError: (err: any) => toast.error(err?.message || 'Could not update'),
  });

  const connections: McpConnectionRow[] = data?.connections || [];
  const servers: McpServerInfo[] = data?.servers || [];
  // A connected server leaves the connect list, except a server that allows
  // several accounts (Slack): its row then adds one more workspace.
  const connectRows = mcpConnectRows(servers, connections);

  return (
    <section>
      <SectionHeading title="Connections" badge={<BetaBadge />} />
      <div className="space-y-2.5">
        {connections.map((connection) => {
          const display = mcpConnectionDisplay(connection, servers);
          return (
            <div
              key={connection.connectionId}
              className="rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-elevated)] px-4 py-3 shadow-[var(--shadow-soft)]"
            >
              <div className="flex items-center gap-3">
                <div className="grid size-9 shrink-0 place-items-center rounded-lg border border-[var(--color-control-border)] bg-[var(--color-control)] shadow-[var(--shadow-control)]">
                  <ConnectionLogo server={connection.server} className="size-4.5" />
                </div>
                <div className="min-w-0 flex-1">
                  <McpConnectionTitle display={display} />
                  {connection.status === 'error' ? (
                    <McpReconnectNote connection={connection} />
                  ) : connection.status === 'connected' ? (
                    <>
                      <McpStaleNote lastSyncedAt={connection.lastSyncedAt} />
                      <McpSyncProblemNote connection={connection} />
                    </>
                  ) : (
                    <div className="mt-1 text-[11px] font-medium text-[var(--color-danger)]">
                      Disconnected
                    </div>
                  )}
                  <McpConnectionIdentity display={display} />
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => resync.mutate(connection.connectionId)}
                    disabled={resync.isPending}
                    className="text-[var(--color-text-muted)] hover:text-[var(--color-text)]"
                  >
                    Refresh
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      if (window.confirm(`Disconnect ${display.nickname || display.label}?`)) {
                        disconnect.mutate(connection.connectionId);
                      }
                    }}
                    disabled={disconnect.isPending}
                    className="border-[var(--color-danger)]/30 bg-[var(--color-danger-soft)]/60 text-[var(--color-danger)] hover:border-[var(--color-danger)]/45 hover:bg-[var(--color-danger-soft)] hover:text-[var(--color-danger)]"
                  >
                    Disconnect
                  </Button>
                </div>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-[var(--color-border)] pt-3">
                <div className="flex items-center gap-2 text-[12.5px] text-[var(--color-text-muted)]">
                  <Switch
                    id={`brief-${connection.connectionId}`}
                    checked={connection.includeInBrief}
                    onCheckedChange={(checked) =>
                      toggle.mutate({ connectionId: connection.connectionId, includeInBrief: checked })
                    }
                  />
                  <Label
                    htmlFor={`brief-${connection.connectionId}`}
                    className="text-[12.5px] font-normal text-[var(--color-text-muted)]"
                  >
                    In daily brief
                  </Label>
                </div>
                <div className="flex items-center gap-2 text-[12.5px] text-[var(--color-text-muted)]">
                  <Switch
                    id={`search-${connection.connectionId}`}
                    checked={connection.includeInSearch}
                    onCheckedChange={(checked) =>
                      toggle.mutate({ connectionId: connection.connectionId, includeInSearch: checked })
                    }
                  />
                  <Label
                    htmlFor={`search-${connection.connectionId}`}
                    className="text-[12.5px] font-normal text-[var(--color-text-muted)]"
                  >
                    In search
                  </Label>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {connectRows.length ? (
        <div className="mt-4 space-y-2.5">
          {connectRows.map((row) => {
            const { server } = row;
            const token = tokenInputs[server.id] || '';
            if (server.connectMode === 'oauth') {
              const copy = mcpConnectRowCopy(row);
              return (
                <div
                  key={server.id}
                  className="rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-elevated)] px-4 py-3 shadow-[var(--shadow-soft)]"
                >
                  <div className="flex items-center gap-3">
                    <div className="grid size-9 shrink-0 place-items-center rounded-lg border border-[var(--color-control-border)] bg-[var(--color-control)] shadow-[var(--shadow-control)]">
                      <ConnectionLogo server={server.id} className="size-4.5" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <span className="text-[13.5px] font-medium">{copy.title}</span>
                      <p className="mt-0.5 text-[11px] leading-snug text-[var(--color-text-muted)]">
                        {copy.help}
                      </p>
                    </div>
                    <Button asChild size="sm" variant="outline">
                      <a href={`/api/mcp/oauth/start?server=${encodeURIComponent(server.id)}`}>Connect</a>
                    </Button>
                  </div>
                </div>
              );
            }
            return (
              <form
                key={server.id}
                onSubmit={(event) => {
                  event.preventDefault();
                  if (!token.trim()) return;
                  connect.mutate({
                    server: server.id,
                    token: token.trim(),
                    displayName: nameInputs[server.id]?.trim() || undefined,
                  });
                }}
                className="rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-elevated)] px-4 py-3 shadow-[var(--shadow-soft)]"
              >
                <div className="flex items-center gap-2">
                  <div className="grid size-7 shrink-0 place-items-center rounded-md border border-[var(--color-control-border)] bg-[var(--color-control)] shadow-[var(--shadow-control)]">
                    <ConnectionLogo server={server.id} className="size-3.5" />
                  </div>
                  <span className="text-[13.5px] font-medium">{server.label}</span>
                </div>
                <div className="mt-2.5 grid gap-2 sm:grid-cols-2">
                  <div className="space-y-1">
                    <Label className="text-[12px]">{server.tokenLabel}</Label>
                    <Input
                      value={token}
                      onChange={(event) =>
                        setTokenInputs((prev) => ({ ...prev, [server.id]: event.target.value }))
                      }
                      placeholder={server.tokenLabel}
                      type="password"
                      autoComplete="off"
                      spellCheck={false}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-[12px]">Display name (optional)</Label>
                    <Input
                      value={nameInputs[server.id] || ''}
                      onChange={(event) =>
                        setNameInputs((prev) => ({ ...prev, [server.id]: event.target.value }))
                      }
                      placeholder="e.g. Work"
                    />
                  </div>
                </div>
                <p className="mt-1.5 text-[11px] text-[var(--color-text-muted)]">{server.tokenHelp}</p>
                <div className="mt-2.5">
                  <Button
                    type="submit"
                    size="sm"
                    variant="outline"
                    disabled={!token.trim() || connect.isPending}
                  >
                    {connect.isPending ? 'Connecting…' : 'Connect'}
                  </Button>
                </div>
              </form>
            );
          })}
        </div>
      ) : null}

      {!connections.length && !connectRows.length ? (
        <div className="rounded-xl border border-dashed border-[var(--color-border)] px-4 py-6 text-center text-[13px] text-[var(--color-text-muted)]">
          No connected tools available yet.
        </div>
      ) : null}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Account
// ---------------------------------------------------------------------------

function AccountSection() {
  const secure = useSecureDetails();
  const qc = useQueryClient();
  const openTab = useContext(OpenSettingsTab);
  const clerkEnabled = Boolean(process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY);
  const { user } = useUser();
  const clerk = useClerk();
  const [confirmText, setConfirmText] = useState('');

  const deleteAccount = useMutation({
    mutationFn: async () => check(await fetch('/api/account', { method: 'DELETE' })),
    onSuccess: () => {
      toast.success('Account deletion started');
      qc.clear();
      window.location.href = '/';
    },
    onError: (err: any) => toast.error(err?.message || 'Could not delete account'),
  });

  if (!clerkEnabled) return null;
  const email = user?.primaryEmailAddress?.emailAddress ?? null;
  const name = user?.fullName || user?.firstName || null;
  const confirmed = confirmText.trim().toLowerCase() === 'delete';

  return (
    <section>
      <SectionHeading title="Account" />
      <SettingsCard>
        <SettingsRow
          label={name || email || 'Your account'}
          description={name && email ? email : undefined}
          control={<UserButton appearance={{ elements: { avatarBox: 'size-8' } }} />}
        />
        <AccountPlanRow
          onOpenBilling={() => {
            openTab('ai');
            window.scrollTo({ top: 0 });
          }}
        />
        <SettingsRow
          label="Profile and security"
          description="Name, email addresses, passkeys, and signed-in devices."
          control={
            <Button type="button" size="sm" variant="outline" onClick={() => clerk.openUserProfile()}>
              Open profile
            </Button>
          }
        />
        <SettingsRow
          label="Sign out"
          description="This browser only."
          control={
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void signOutAndClearStorage(clerk.signOut, { redirectUrl: '/sign-in' })}
            >
              Sign out
            </Button>
          }
        />
      </SettingsCard>

      <SettingsCard className="mt-4">
        <SettingsRow label="Export my data" description={EXPORT_DESCRIPTION} control={<ExportDataButton />} />
      </SettingsCard>

      <SettingsCard tone="danger" className="mt-4">
        <SettingsRow
          label="Delete everything"
          description="Removes your mail, your settings, and your account from Albatross. This cannot be undone."
          control={
            <AlertDialog
              onOpenChange={(open) => {
                if (!open) setConfirmText('');
              }}
            >
              <AlertDialogTrigger asChild>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={deleteAccount.isPending}
                  className="shrink-0 border-[var(--color-danger)]/30 bg-[var(--color-danger-soft)]/60 text-[var(--color-danger)] hover:border-[var(--color-danger)]/45 hover:bg-[var(--color-danger-soft)] hover:text-[var(--color-danger)]"
                >
                  {deleteAccount.isPending ? 'Deleting…' : 'Delete account'}
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Delete your Albatross account?</AlertDialogTitle>
                  <AlertDialogDescription>
                    This removes your mail, your settings, and your account from Albatross. It cannot be
                    undone.
                    {secure.data?.enabled ? ` ${SECURE_COPY.deleteAccountLine}` : ''} Type{' '}
                    <span className="font-mono font-medium text-[var(--color-text)]">delete</span> to confirm.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <ExportBeforeDelete />
                <Input
                  value={confirmText}
                  onChange={(event) => setConfirmText(event.target.value)}
                  placeholder="delete"
                  aria-label="Type delete to confirm"
                  autoComplete="off"
                  spellCheck={false}
                />
                <AlertDialogFooter>
                  <AlertDialogCancel>Keep my account</AlertDialogCancel>
                  <AlertDialogAction
                    disabled={!confirmed || deleteAccount.isPending}
                    onClick={() => deleteAccount.mutate()}
                    className="bg-[var(--color-danger)] text-white hover:bg-[var(--color-danger)]/90"
                  >
                    Delete everything
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          }
        />
      </SettingsCard>
    </section>
  );
}

// ---------------------------------------------------------------------------

async function fetchJson(url: string) {
  return check(await fetch(url, { cache: 'no-store' }));
}

async function postJson(url: string, body: any) {
  return check(
    await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );
}

async function patchJson(url: string, body: any) {
  return check(
    await fetch(url, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );
}

async function check(res: Response) {
  const data = await res.json().catch(() => null);
  if (!res.ok || data?.ok === false) throw new Error(data?.error || `Request failed (${res.status})`);
  return data;
}
