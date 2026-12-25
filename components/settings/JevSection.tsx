'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { ContentSettings } from '@/components/settings/ContentSettings';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { type JevCorrection, type JevPreferences } from '@/lib/jev/contract';

export interface JevSettingsState {
  preferences: JevPreferences;
  corrections: JevCorrection[];
  configured: boolean;
  configurationMessage: string | null;
  model: string;
  classifier: ClassifierSettings;
  revision: number;
}
export interface ClassifierSettings {
  selectedId: string;
  revision: number;
  canChange: boolean;
  options: Array<{
    id: string;
    label: string;
    vendor: string;
    description: string;
    status: 'evaluated' | 'experimental';
    configured: boolean;
  }>;
}
export async function settingsRequest(body?: unknown) {
  const response = await fetch(
    '/api/jev/settings',
    body
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
      : { cache: 'no-store' },
  );
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) throw new Error(result?.error || 'Mail sorting settings could not load.');
  return result;
}
const controls: Array<{
  key: Exclude<keyof JevPreferences, 'followUpDays'>;
  label: string;
  description?: string;
}> = [
  {
    key: 'enabled',
    label: 'Sort incoming mail',
    description: 'Marks what needs a reply, what needs an action, and what waits for someone else.',
  },
  {
    key: 'briefAccountChanges',
    label: 'Payment problems and cancellations in the Brief',
  },
  {
    key: 'briefNewsletters',
    label: 'Newsletters in the Brief',
  },
  {
    key: 'briefPromotions',
    label: 'Offers and event invitations in the Brief',
  },
  {
    key: 'searchRelevance',
    label: 'Best matches first in search',
    description: 'Off puts the newest mail first.',
  },
  {
    key: 'showExplanations',
    label: 'Show why mail needs attention',
    description: 'In the More menu of a thread.',
  },
];

export function JevSettingsPanel({
  state,
  busy,
  error,
  onSave,
  onReprocess,
  onSelectClassifier,
}: {
  state: JevSettingsState;
  busy: boolean;
  error?: string;
  onSave: (preferences: JevPreferences, corrections: JevCorrection[], onSuccess?: () => void) => void;
  onReprocess: () => void;
  onSelectClassifier: (classifierId: string) => void;
}) {
  const [scope, setScope] = useState<JevCorrection['scope']>('sender');
  const [match, setMatch] = useState('');
  const [brief, setBrief] = useState<JevCorrection['brief']>('exclude');
  const normalizedMatch = scope === 'thread' ? match.trim() : match.trim().toLowerCase();
  const matchingCorrection = state.corrections.find(
    (rule) => rule.scope === scope && rule.match === normalizedMatch && !rule.accountId,
  );
  const selectClass =
    'rounded-[var(--radius-control)] border border-[var(--color-border)] bg-[var(--color-bg-elevated)] px-2 py-2 text-sm';
  return (
    <section aria-labelledby="jev-heading" className="space-y-6">
      <header>
        <h2 id="jev-heading" className="text-[17px] font-semibold tracking-tight">
          Mail sorting
        </h2>
      </header>
      {state.classifier.canChange ? (
        <ClassifierPicker
          classifier={state.classifier}
          busy={busy}
          selectClass={selectClass}
          onSelect={onSelectClassifier}
        />
      ) : null}
      {!state.configured && (
        <p
          role="status"
          className="rounded-[var(--radius-card)] border border-[var(--color-border)] p-4 text-sm"
        >
          {state.configurationMessage}{' '}
          <Link href="/settings?tab=ai" className="underline">
            Open Intelligence settings
          </Link>
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-[var(--color-danger)]">
          {error}
        </p>
      )}
      <div className="divide-y divide-[var(--color-border)] overflow-hidden rounded-[var(--radius-card)] border border-[var(--color-border)] bg-[var(--color-bg-elevated)]">
        {controls.map((control) => (
          <div key={control.key} className="flex items-center justify-between gap-5 px-4 py-4">
            <label htmlFor={`jev-${control.key}`} className="min-w-0">
              <span className="block text-sm font-medium">{control.label}</span>
              {control.description ? (
                <span
                  id={`jev-${control.key}-help`}
                  className="mt-1 block text-xs leading-relaxed text-[var(--color-text-muted)]"
                >
                  {control.description}
                </span>
              ) : null}
            </label>
            <Switch
              id={`jev-${control.key}`}
              aria-label={control.label}
              aria-describedby={control.description ? `jev-${control.key}-help` : undefined}
              checked={state.preferences[control.key]}
              disabled={busy}
              onCheckedChange={(checked) =>
                onSave({ ...state.preferences, [control.key]: checked }, state.corrections)
              }
            />
          </div>
        ))}
        <div className="flex items-center justify-between gap-5 px-4 py-4">
          <label htmlFor="jev-follow-up" className="text-sm">
            Remind me about unanswered mail after
          </label>
          <select
            id="jev-follow-up"
            className={selectClass}
            value={state.preferences.followUpDays}
            disabled={busy}
            onChange={(event) =>
              onSave(
                {
                  ...state.preferences,
                  followUpDays: Number(event.target.value) as JevPreferences['followUpDays'],
                },
                state.corrections,
              )
            }
          >
            {[1, 3, 7, 14].map((days) => (
              <option key={days} value={days}>
                {days} {days === 1 ? 'day' : 'days'}
              </option>
            ))}
          </select>
        </div>
      </div>
      <Button
        variant="outline"
        size="sm"
        disabled={busy || !state.configured || !state.preferences.enabled}
        onClick={onReprocess}
      >
        Sort recent mail again
      </Button>
      <ContentSettings />
      <section aria-labelledby="jev-corrections" className="space-y-3">
        <h3 id="jev-corrections" className="text-sm font-medium">
          Always in or out of the Brief
        </h3>
        <p className="text-xs text-[var(--color-text-muted)]">
          Mail that you keep out stays in your mailbox and in search.
        </p>
        {state.corrections.length ? (
          <ul className="divide-y divide-[var(--color-border)] rounded-[var(--radius-control)] border border-[var(--color-border)]">
            {state.corrections.map((rule) => (
              <li key={rule.id} className="flex items-center justify-between gap-3 p-3 text-sm">
                <div className="min-w-0">
                  <span className="block truncate">{rule.match}</span>
                  <span className="text-xs text-[var(--color-text-muted)]">
                    {rule.brief === 'exclude' ? 'Kept out' : 'Included'}
                  </span>
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  aria-label={`Remove correction for ${rule.match}`}
                  onClick={() =>
                    onSave(
                      state.preferences,
                      state.corrections.filter((item) => item.id !== rule.id),
                    )
                  }
                >
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        ) : null}
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (!match.trim()) return;
            onSave(
              state.preferences,
              [
                ...state.corrections.filter((rule) => rule.id !== matchingCorrection?.id),
                {
                  id: matchingCorrection?.id || crypto.randomUUID(),
                  scope,
                  match: normalizedMatch,
                  brief,
                },
              ],
              () => {
                setMatch('');
                setScope('sender');
                setBrief('exclude');
              },
            );
          }}
        >
          <label className="space-y-1 text-xs">
            Kind
            <select
              aria-label="Correction scope"
              className={`${selectClass} block`}
              value={scope}
              disabled={busy}
              onChange={(event) => setScope(event.target.value as JevCorrection['scope'])}
            >
              <option value="sender">Sender address</option>
              <option value="list">Mailing list</option>
              <option value="thread">One thread</option>
            </select>
          </label>
          <label htmlFor="jev-correction-value" className="min-w-40 flex-1 space-y-1 text-xs">
            Exact value
            <Input
              id="jev-correction-value"
              aria-label="Correction value"
              required
              value={match}
              disabled={busy}
              maxLength={500}
              placeholder={
                scope === 'sender'
                  ? 'athletics@example.edu'
                  : scope === 'list'
                    ? 'newsletter.example.edu'
                    : 'Thread identifier'
              }
              onChange={(event) => setMatch(event.target.value)}
            />
          </label>
          <label className="space-y-1 text-xs">
            Brief
            <select
              aria-label="Correction behavior"
              className={`${selectClass} block`}
              value={brief}
              disabled={busy}
              onChange={(event) => setBrief(event.target.value as JevCorrection['brief'])}
            >
              <option value="exclude">Keep out</option>
              <option value="include">Include</option>
            </select>
          </label>
          <Button
            type="submit"
            size="sm"
            disabled={busy || !match.trim() || (state.corrections.length >= 100 && !matchingCorrection)}
          >
            Add
          </Button>
        </form>
      </section>
    </section>
  );
}

function ClassifierPicker({
  classifier,
  busy,
  selectClass,
  onSelect,
}: {
  classifier: ClassifierSettings;
  busy: boolean;
  selectClass: string;
  onSelect: (classifierId: string) => void;
}) {
  return (
    <div className="space-y-2 rounded-[var(--radius-card)] border border-[var(--color-border)] bg-[var(--color-bg-elevated)] px-4 py-4">
      <div className="flex items-center justify-between gap-5">
        <label htmlFor="classifier-model" className="min-w-0">
          <span className="block text-sm font-medium">Sorting model</span>
          <span className="mt-1 block text-xs text-[var(--color-text-muted)]">
            For every account on this server. A change sorts the last 30 days again.
          </span>
        </label>
        <select
          id="classifier-model"
          className={selectClass}
          value={classifier.selectedId}
          disabled={busy}
          onChange={(event) => onSelect(event.target.value)}
        >
          {classifier.options.map((option) => (
            <option key={option.id} value={option.id} disabled={!option.configured}>
              {option.label}
              {option.configured ? '' : ' (not configured)'}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}

export function JevSection() {
  const client = useQueryClient();
  const [notice, setNotice] = useState('');
  const query = useQuery<JevSettingsState>({
    queryKey: ['jev-settings'],
    queryFn: () => settingsRequest(),
    refetchInterval: 15_000,
  });
  const save = useMutation({
    mutationFn: settingsRequest,
    onSuccess: async (_data, variables: any) => {
      setNotice(
        variables.action === 'reprocess'
          ? 'Albatross sorts your recent mail again. This can take some minutes.'
          : variables.action === 'selectClassifier'
            ? 'Model changed. Albatross sorts recent mail again.'
            : 'Settings saved.',
      );
      await client.invalidateQueries({ queryKey: ['jev-settings'] });
      await Promise.all(
        ['threads', 'thread', 'daily-report', 'search', 'global-search'].map((key) =>
          client.invalidateQueries({ queryKey: [key] }),
        ),
      );
    },
  });
  if (query.isPending)
    return (
      <p role="status" className="text-sm text-[var(--color-text-muted)]">
        Loading mail sorting…
      </p>
    );
  if (query.isError || !query.data)
    return (
      <div role="alert">
        <p>Mail sorting settings could not load.</p>
        <Button variant="outline" onClick={() => query.refetch()}>
          Try again
        </Button>
      </div>
    );
  return (
    <>
      <JevSettingsPanel
        state={query.data}
        busy={save.isPending}
        error={save.error?.message}
        onSave={(preferences, corrections, onSuccess) =>
          save.mutate(
            { action: 'save', preferences, corrections, revision: query.data.revision },
            { onSuccess },
          )
        }
        onReprocess={() => save.mutate({ action: 'reprocess' })}
        onSelectClassifier={(classifierId) =>
          save.mutate({
            action: 'selectClassifier',
            classifierId,
            revision: query.data.classifier.revision,
          })
        }
      />
      <p role="status" aria-live="polite" className="mt-3 text-xs text-[var(--color-text-muted)]">
        {notice}
      </p>
    </>
  );
}
