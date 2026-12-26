'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { contentRequest } from '@/components/settings/ContentSettings';
import { Button } from '@/components/ui/button';
import type { PreparedDraft } from '@/lib/content/contract';
import { DANGER_TEXT } from '@/lib/problem-text';
import { cn } from '@/lib/utils';

export interface PreparationView {
  _id: string;
  revision: number;
  draft?: PreparedDraft;
  workId?: string;
  userNotes: string;
  userFiles?: PreparedDraft['files'];
  needsRefresh: boolean;
  preparedAt?: number;
  updatedAt: number;
  error?: string;
  sources: Array<{
    _id: string;
    title: string;
    url?: string;
    source: string;
    modifiedAt: number;
    partial: boolean;
  }>;
}
function downloadFile(file: PreparedDraft['files'][number]) {
  const url = URL.createObjectURL(
    new Blob([file.content], {
      type: file.name.endsWith('.csv') ? 'text/csv;charset=utf-8' : 'text/plain;charset=utf-8',
    }),
  );
  const link = document.createElement('a');
  link.href = url;
  link.download = file.name;
  link.hidden = true;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function PreparedWorkCard({
  item,
  busy,
  onChange,
}: {
  item: PreparationView;
  busy: boolean;
  onChange: (body: any) => Promise<unknown>;
}) {
  const [open, setOpen] = useState(false);
  const [notes, setNotes] = useState(item.userNotes);
  const [files, setFiles] = useState(item.userFiles || item.draft?.files || []);
  const [dirty, setDirty] = useState(false);
  const [filesDirty, setFilesDirty] = useState(false);
  const draft = item.draft;
  useEffect(() => {
    if (!dirty) {
      setNotes(item.userNotes);
      setFiles(item.userFiles || item.draft?.files || []);
    }
  }, [item.userNotes, item.userFiles, item.draft, dirty]);
  const action = async (operation: string, extra = {}) => {
    try {
      await onChange({ operation, id: item._id, revision: item.revision, ...extra });
      if (operation === 'edit') {
        setDirty(false);
        setFilesDirty(false);
      }
    } catch {
      /* Parent renders the error while local edits remain. */
    }
  };
  return (
    <article className="border-t border-[var(--color-border)] py-4">
      <h3 className="text-[15px] font-medium">{draft?.title || 'Preparing a draft…'}</h3>
      {draft ? <p className="mt-2 text-[13px] leading-relaxed">{draft.situation}</p> : null}
      {item.needsRefresh ? (
        <p className="mt-2 text-[12px] text-[var(--color-warning)]">
          The sources changed after this draft. Refresh it first.
        </p>
      ) : null}
      {item.error ? (
        <p role="status" className="mt-2 text-xs text-[var(--color-text-muted)]">
          {item.error}
        </p>
      ) : null}
      <div className="mt-3 flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={!draft}
          onClick={() => setOpen(!open)}
          aria-expanded={open}
        >
          {open ? 'Close review' : 'Review draft'}
        </Button>
        <Button
          size="sm"
          disabled={busy || !draft || item.needsRefresh || dirty}
          onClick={() => action('adopt')}
        >
          {item.workId ? 'Add to work' : 'Save to Work'}
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => action('dismiss')}>
          Dismiss
        </Button>
        {item.needsRefresh || item.error ? (
          <Button size="sm" variant="ghost" disabled={busy || dirty} onClick={() => action('refresh')}>
            Refresh
          </Button>
        ) : null}
      </div>
      {open && draft ? (
        <div className="mt-4 space-y-4 text-[13px] leading-relaxed">
          {(
            [
              ['Background', draft.background],
              ['What it means', draft.assessment],
              ['Next step', draft.recommendation],
            ] as const
          ).map(([label, text]) => (
            <div key={label}>
              <h4 className="font-medium">{label}</h4>
              <p className="mt-1 whitespace-pre-wrap text-[var(--color-text-muted)]">{text}</p>
            </div>
          ))}
          {draft.questions.length ? (
            <div>
              <h4 className="font-medium">Questions to settle</h4>
              <ul className="mt-1 list-disc space-y-1 pl-4">
                {draft.questions.map((q) => (
                  <li key={q}>{q}</li>
                ))}
              </ul>
            </div>
          ) : null}
          <label className="block space-y-2">
            <span className="font-medium">Your answers and notes</span>
            <textarea
              value={notes}
              maxLength={10_000}
              onChange={(event) => {
                setNotes(event.target.value);
                setDirty(true);
              }}
              className="min-h-24 w-full rounded-md border border-[var(--color-border)] bg-[var(--color-bg-elevated)] p-3"
            />
          </label>
          {files.map((file, i) => (
            <div key={file.name} className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor={`draft-${item._id}-${i}`} className="font-medium">
                  {file.name}
                </label>
                <Button size="sm" variant="ghost" onClick={() => downloadFile(file)}>
                  Download
                </Button>
              </div>
              <textarea
                id={`draft-${item._id}-${i}`}
                value={file.content}
                maxLength={30_000}
                onChange={(event) => {
                  setFiles(
                    files.map((f, index) => (index === i ? { ...f, content: event.target.value } : f)),
                  );
                  setDirty(true);
                  setFilesDirty(true);
                }}
                className="min-h-48 w-full rounded-md border border-[var(--color-border)] bg-[var(--color-bg-elevated)] p-3 font-mono text-xs"
              />
            </div>
          ))}
          <Button
            size="sm"
            variant="outline"
            disabled={busy || !dirty}
            onClick={() => action('edit', { notes, ...(filesDirty ? { files } : {}) })}
          >
            Save edits
          </Button>
          {dirty ? (
            <p role="status" className="text-xs text-[var(--color-text-muted)]">
              Save your edits first.
            </p>
          ) : null}
          <div>
            <h4 className="font-medium">Sources</h4>
            <ul className="mt-2 space-y-2">
              {draft.evidence.map((e) => {
                const source = item.sources.find((s) => s._id === e.sourceId);
                return (
                  <li key={`${e.sourceId}-${e.quote}`}>
                    <span className="text-xs">
                      {source?.url ? (
                        <a className="underline" href={source.url} target="_blank" rel="noreferrer">
                          {source.title}
                        </a>
                      ) : (
                        source?.title || 'Source'
                      )}
                      {source?.partial ? ' (read in part)' : ''}
                    </span>
                    <blockquote className="mt-1 border-l-2 border-[var(--color-border)] pl-3 text-xs text-[var(--color-text-muted)]">
                      {e.quote}
                    </blockquote>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      ) : null}
    </article>
  );
}
/** The server text is for a log. A person needs the fact and a way on. */
export function PreparedWorkProblem({ saving, onRetry }: { saving: boolean; onRetry: () => void }) {
  return (
    <div role="alert" className={cn('mb-3 flex flex-wrap items-center gap-3 text-sm', DANGER_TEXT)}>
      {saving ? 'Albatross could not save that change. Try it again.' : 'Prepared work did not load.'}
      {saving ? null : (
        <Button type="button" size="xs" variant="outline" onClick={onRetry}>
          Try again
        </Button>
      )}
    </div>
  );
}
export function PreparedWork({ compact = false }: { compact?: boolean } = {}) {
  const client = useQueryClient();
  const state = useQuery({
    queryKey: ['brief-preparations'],
    queryFn: () => contentRequest('brief'),
    refetchInterval: 30_000,
  });
  const change = useMutation({
    mutationFn: (body: unknown) => contentRequest('brief', body),
    // The section shows its own error line.
    meta: { errorToast: false },
    // A draft that changed in another window comes back with its new version.
    onError: () => client.invalidateQueries({ queryKey: ['brief-preparations'] }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ['brief-preparations'] });
      await client.invalidateQueries({ queryKey: ['albatross'] });
    },
  });
  if (!state.data?.items?.length && !state.error && !change.isSuccess && !change.error) return null;
  const content = (
    <>
      {state.error || change.error ? (
        <PreparedWorkProblem saving={Boolean(change.error)} onRetry={() => void state.refetch()} />
      ) : null}
      {(state.data?.items || []).map((item: PreparationView) => (
        <PreparedWorkCard
          key={item._id}
          item={item}
          busy={change.isPending}
          onChange={(body) => change.mutateAsync(body)}
        />
      ))}
      {change.isSuccess ? (
        <p role="status" className="text-xs text-[var(--color-text-muted)]">
          {change.data?.result?.workId ? (
            <a
              className="underline"
              href={`/?view=albatrosses&work=${encodeURIComponent(change.data.result.workId)}`}
            >
              Saved. Open it in Work.
            </a>
          ) : (
            'Saved.'
          )}
        </p>
      ) : null}
    </>
  );
  if (compact) {
    const count = state.data?.items?.length ?? 0;
    if (!count) return content;
    return (
      <details
        className="group border-b border-[var(--color-border)]"
        open={state.error || change.error ? true : undefined}
      >
        <summary className="cursor-pointer py-3 text-[13.5px] font-medium text-[var(--color-accent)]">
          Review {count} prepared {count === 1 ? 'draft' : 'drafts'}
        </summary>
        {content}
      </details>
    );
  }
  return (
    <section aria-labelledby="prepared-work-heading" className="mx-auto mt-8 w-full max-w-[620px] px-1">
      <h2 id="prepared-work-heading" className="mb-3 text-[17px] font-semibold">
        Prepared for you
      </h2>
      {content}
    </section>
  );
}
