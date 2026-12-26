'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';

export async function contentRequest(view = 'settings', body?: unknown) {
  const response = await fetch(
    `/api/content?view=${view}`,
    body
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
      : { cache: 'no-store' },
  );
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new Error(data?.error || 'Content could not load.');
  return data;
}
const sourceNames: Record<string, string> = {
  __mail: 'Mail',
  __mcp: 'Connected tools',
  __document: 'Albatross documents',
};
export function ContentSettings() {
  const client = useQueryClient();
  const state = useQuery({
    queryKey: ['content-settings'],
    queryFn: () => contentRequest(),
    refetchInterval: 15_000,
  });
  const change = useMutation({
    mutationFn: (body: { operation: 'preferences' | 'sync'; [key: string]: unknown }) =>
      contentRequest('settings', body),
    onSuccess: () => client.invalidateQueries({ queryKey: ['content-settings'] }),
  });
  return (
    <section aria-labelledby="content-heading" className="space-y-3">
      <h3 id="content-heading" className="text-sm font-medium">
        Connected tools and drafts
      </h3>
      {state.error || change.error ? (
        <p role="alert" className="text-sm text-[var(--color-danger)]">
          {(state.error || change.error)?.message}
        </p>
      ) : null}
      {state.isLoading ? (
        <p role="status" className="text-sm">
          Loading…
        </p>
      ) : null}
      {state.data ? (
        <>
          <div className="divide-y divide-[var(--color-border)] rounded-[var(--radius-control)] border border-[var(--color-border)]">
            {(
              [
                { key: 'enabled', title: 'Search and use what your connected tools contain' },
                { key: 'prepare', title: 'Prepare drafts for you on Home' },
              ] as const
            ).map(({ key, title }) => (
              <label
                key={key}
                htmlFor={`content-${key}`}
                className="flex items-center justify-between gap-4 p-3 text-sm"
              >
                {title}
                <Switch
                  id={`content-${key}`}
                  aria-label={title}
                  checked={state.data.preferences[key]}
                  disabled={change.isPending}
                  onCheckedChange={(checked) =>
                    change.mutate({ operation: 'preferences', ...state.data.preferences, [key]: checked })
                  }
                />
              </label>
            ))}
          </div>
          <ul className="space-y-1 text-xs">
            {state.data.connections
              .filter((row: any) => row.connectionId !== '__cycle' && row.error)
              .map((row: any) => (
                <li key={row.connectionId} className="text-[var(--color-danger)]">
                  {row.displayName || sourceNames[row.connectionId] || 'A connected tool'}: {row.error}
                </li>
              ))}
          </ul>
        </>
      ) : null}
      <Button
        variant="outline"
        size="sm"
        disabled={change.isPending || state.data?.preferences.enabled === false}
        onClick={() => change.mutate({ operation: 'sync' })}
      >
        Update now
      </Button>
      {change.isSuccess ? (
        <p role="status" className="text-xs text-[var(--color-text-muted)]">
          {change.variables?.operation === 'sync' ? 'Albatross reads your connected tools now.' : 'Saved.'}
        </p>
      ) : null}
    </section>
  );
}
