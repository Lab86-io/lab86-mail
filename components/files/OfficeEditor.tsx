'use client';

import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Download, History, Loader2, X } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { useClientStore } from '@/lib/client-state';
import { type EditorUiMode, uiModeToggleLabel } from '@/lib/documents/collabora-chrome';
import { googleFileDeepLinkUrl } from '@/lib/documents/deep-link';
import { GOOGLE_DOC_MIME } from '@/lib/documents/google-write-policy';
import type { OfficeFile } from '@/lib/documents/office-service';
import { CollaboraFrame, type CollaboraHandle, type CollaboraSession } from './CollaboraFrame';
import { DocumentSaveStatus } from './DocumentSaveStatus';
import { useWordEditorEdits } from './useWordEditorEdits';

interface OfficeMetadata {
  title: string;
  extension: 'docx' | 'xlsx' | 'pptx';
  currentRevision: number;
  versions: Array<{ revision: number; recovery: boolean; createdAt: number }>;
  google?: { connectionId?: string; fileId: string; syncedRevision: number };
  aiEdit?: OfficeFile['aiEdit'];
}
interface OfficeInstance {
  destroyEditor: () => void;
}
type OfficeWindow = Window & {
  DocsAPI?: { DocEditor: new (id: string, config: Record<string, unknown>) => OfficeInstance };
};
const scripts = new Map<string, Promise<void>>();

function loadOffice(server: string) {
  const source = `${server}/web-apps/apps/api/documents/api.js`;
  if (!scripts.has(source))
    scripts.set(
      source,
      new Promise<void>((resolve, reject) => {
        const script = document.createElement('script');
        script.src = source;
        script.async = true;
        const timer = setTimeout(() => {
          scripts.delete(source);
          script.remove();
          reject(new Error('The Office service did not respond.'));
        }, 20_000);
        script.onload = () => {
          clearTimeout(timer);
          resolve();
        };
        script.onerror = () => {
          clearTimeout(timer);
          scripts.delete(source);
          script.remove();
          reject(new Error('The Office service could not be loaded.'));
        };
        document.head.appendChild(script);
      }),
    );
  return scripts.get(source)!;
}

export function OfficeEditor({
  documentId,
  onClose,
  host = 'files',
  onChat,
}: {
  documentId: string;
  onClose: () => void;
  /** 'thread': inside an Albatross thread, whose chat sits beside the editor (docs/albatross-document-handoff.md). */
  host?: 'files' | 'thread';
  /** The thread's chat; replaces the global assistant in the thread. */
  onChat?: () => void;
}) {
  const id = `office-${useId().replace(/[^a-z0-9]/giu, '')}`;
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [changed, setChanged] = useState(false);
  const [history, setHistory] = useState(false);
  const [retry, setRetry] = useState(0);
  const [collabora, setCollabora] = useState<CollaboraSession | null>(null);
  const [saving, setSaving] = useState(false);
  const [title, setTitle] = useState('');
  const [editingTitle, setEditingTitle] = useState(false);
  const [paused, setPaused] = useState(false);
  // The mode the editor last confirmed; the toggle's pressed state follows the reply.
  const [uiMode, setUiMode] = useState<EditorUiMode>('classic');
  const editOverlay = useRef<HTMLDivElement>(null);
  const collaboraRef = useRef<CollaboraHandle>(null);
  const savingRef = useRef(false);
  const initialRevision = useRef<number | null>(null);
  const file = useQuery({
    queryKey: ['office-document', documentId],
    queryFn: async () => {
      const response = await fetch(`/api/office/${documentId}`, { cache: 'no-store' });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'This Office file could not be opened.');
      return result.document as OfficeMetadata;
    },
    refetchInterval: 5000,
  });
  const aiBusy = useWordEditorEdits({
    request: file.data?.aiEdit,
    session: collabora,
    ready: ready && !saving,
    save: async () => {
      if (!collaboraRef.current) throw new Error('The word processor is not ready.');
      // An AI edit needs the latest bytes on the server, but an unchanged
      // document must not become a new revision (OFF-1).
      return collaboraRef.current.save({ skipIfUnmodified: true });
    },
    pause: () => {
      setPaused(true);
      setReady(false);
    },
    resume: () => {
      setCollabora(null);
      setPaused(false);
      setReady(false);
      setRetry((value) => value + 1);
      void file.refetch();
    },
    onError: setError,
  });
  useEffect(() => {
    if (!editingTitle && file.data) setTitle(file.data.title.replace(/\.(docx|xlsx|pptx)$/i, ''));
  }, [file.data, editingTitle]);
  const rename = async (value: string) => {
    const clean = value.trim();
    try {
      if (clean && clean !== file.data?.title.replace(/\.(docx|xlsx|pptx)$/i, '')) {
        const response = await fetch(`/api/office/${encodeURIComponent(documentId)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: clean }),
        });
        if (!response.ok) throw new Error('The file name could not be saved.');
        await file.refetch();
      }
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Rename failed.');
    } finally {
      setEditingTitle(false);
    }
  };
  useEffect(() => {
    if (aiBusy) editOverlay.current?.focus();
  }, [aiBusy]);
  useEffect(() => {
    if (file.data && initialRevision.current === null) initialRevision.current = file.data.currentRevision;
  }, [file.data]);
  useEffect(() => {
    if (file.data?.extension !== 'docx') return;
    useClientStore.getState().setAssistantDocument({
      id: documentId,
      title: file.data.title,
      kind: 'doc',
      provider: 'office',
      revision: file.data.currentRevision,
      dirty: changed || saving,
    });
    return () => {
      const state = useClientStore.getState();
      if (state.assistantDocument?.provider === 'office' && state.assistantDocument.id === documentId)
        state.setAssistantDocument(null);
    };
  }, [documentId, file.data?.extension, file.data?.title, file.data?.currentRevision, changed, saving]);

  // An Office copy of a Google Doc (made before Docs moved to the Albatross
  // editor) saves only here. Its Google save would need the full `drive`
  // scope, so the original Doc opens in the Albatross editor instead.
  const googleDocCopy = Boolean(file.data?.google) && file.data?.extension === 'docx';
  const googleSync = Boolean(file.data?.google) && !googleDocCopy;
  const openOriginalDoc = () => {
    const google = file.data?.google;
    if (!google?.connectionId) return;
    if (
      (changed || saving || aiBusy) &&
      !window.confirm('The editor may still be saving this copy. Open the original Google Doc?')
    )
      return;
    window.history.pushState(
      window.history.state,
      '',
      googleFileDeepLinkUrl(
        { connectionId: google.connectionId, fileId: google.fileId, mimeType: GOOGLE_DOC_MIME },
        window.location.href,
      ),
    );
    window.dispatchEvent(new Event('lab86-mail:files-navigate'));
  };

  const close = () => {
    if (
      (changed || saving || aiBusy) &&
      !window.confirm(
        'The editor may still be saving. Stay here to save, or leave and check History for the saved copy. Leave editor?',
      )
    )
      return;
    onClose();
  };
  const openAlbatross = useCallback(
    () => (onChat ? onChat() : useClientStore.getState().setAssistantPresentation('split')),
    [onChat],
  );
  const toggleUiMode = () =>
    collaboraRef.current?.setUiMode(uiMode === 'notebookbar' ? 'classic' : 'notebookbar');
  const themedChrome = Boolean(collabora?.chrome?.enabled);

  useEffect(() => {
    void retry; // An explicit retry starts a fresh, document-bound session.
    let disposed = false;
    let editor: OfficeInstance | undefined;
    const controller = new AbortController();
    setReady(false);
    setError(null);
    setUiMode('classic');
    void (async () => {
      try {
        const response = await fetch(`/api/office/${documentId}/session`, {
          method: 'POST',
          signal: controller.signal,
        });
        const session = await response.json();
        if (!response.ok) throw new Error(session.error || 'Office could not start.');
        if (disposed) return;
        if (session.provider === 'collabora') {
          setCollabora(session);
          return;
        }
        await loadOffice(session.serverUrl);
        if (disposed) return;
        const api = (window as OfficeWindow).DocsAPI;
        if (!api) throw new Error('Office did not expose an editor.');
        editor = new api.DocEditor(id, {
          ...session.config,
          events: {
            onDocumentReady: () => setReady(true),
            onDocumentStateChange: (event: { data?: boolean }) => {
              if (event.data) setChanged(true);
            },
            onError: () =>
              setError(
                'Office reported an error. Keep this window open and download a recovery copy from the editor if necessary.',
              ),
          },
        });
      } catch (reason) {
        if (!disposed) setError(reason instanceof Error ? reason.message : 'Office could not open.');
      }
    })();
    return () => {
      disposed = true;
      controller.abort();
      editor?.destroyEditor();
    };
  }, [documentId, id, retry]);

  useEffect(() => {
    if (!changed && !saving && !aiBusy) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [changed, saving, aiBusy]);

  const save = async () => {
    if (!collaboraRef.current || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setError(null);
    try {
      const saveId = await collaboraRef.current.save();
      if (googleSync) {
        const response = await fetch(`/api/office/${documentId}/google`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ saveId }),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'Google could not save your edits.');
      }
      await file.refetch();
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Save failed.');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  return (
    <section
      aria-label="Office editing workspace"
      className="flex h-full min-h-0 flex-col bg-[var(--color-bg)]"
    >
      <TooltipProvider>
        <header className="flex min-h-14 shrink-0 items-center gap-2 border-b border-[var(--color-border)] px-3">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={host === 'thread' ? 'Close the document' : 'Back to Files'}
                onClick={close}
              >
                <ArrowLeft className="size-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">
              {host === 'thread' ? 'Close the document' : 'Back to Files'}
            </TooltipContent>
          </Tooltip>
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <input
              aria-label="File name"
              value={title}
              placeholder="Opening document…"
              disabled={!file.data || aiBusy}
              onFocus={() => setEditingTitle(true)}
              onChange={(event) => setTitle(event.target.value)}
              onBlur={(event) => void rename(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.currentTarget.blur();
              }}
              style={{ fieldSizing: 'content' }}
              className="min-w-0 max-w-full rounded-sm bg-transparent text-base font-medium outline-none focus-visible:ring-1 focus-visible:ring-[var(--color-accent)] sm:text-[12px]"
            />
            <DocumentSaveStatus
              applying={aiBusy}
              saving={saving || !file.data}
              error={Boolean(error || file.error)}
              recovered={false}
              dirty={changed}
              googleBehind={Boolean(
                googleSync &&
                  file.data?.google &&
                  file.data.google.syncedRevision < file.data.currentRevision,
              )}
            />
          </div>
          {collabora ? (
            <Button size="sm" disabled={!ready || saving || aiBusy} onClick={() => void save()}>
              {saving ? 'Saving…' : googleSync ? 'Save to Google' : 'Save'}
            </Button>
          ) : null}
          {googleDocCopy && file.data?.google?.connectionId ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button variant="outline" size="sm" onClick={openOriginalDoc}>
                  Open original
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">
                Open the Google Doc in the Albatross editor. That editor saves your edits to Google.
              </TooltipContent>
            </Tooltip>
          ) : null}
          <Tooltip>
            <TooltipTrigger asChild>
              <Button asChild variant="outline" size="icon-sm">
                <a aria-label="Download the saved copy" href={`/api/office/${documentId}/content`}>
                  <Download className="size-4" />
                </a>
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">Download the saved copy</TooltipContent>
          </Tooltip>
          <Button
            variant="outline"
            size="sm"
            aria-pressed={history}
            aria-label="Show history"
            onClick={() => setHistory((value) => !value)}
          >
            <History className="size-4 sm:hidden" />
            <span className="hidden sm:inline">History</span>
          </Button>
          {themedChrome ? (
            <Button
              variant="outline"
              size="sm"
              aria-pressed={uiMode === 'notebookbar'}
              aria-label={uiMode === 'notebookbar' ? 'Show the compact toolbar' : 'Show all tools'}
              disabled={!ready || aiBusy}
              onClick={toggleUiMode}
            >
              {uiModeToggleLabel(uiMode)}
            </Button>
          ) : null}
          {file.data?.extension === 'docx' && host !== 'thread' ? (
            <Button variant="outline" size="sm" onClick={openAlbatross} aria-label="Edit with Albatross">
              Albatross
            </Button>
          ) : null}
        </header>
      </TooltipProvider>
      {error || file.error ? (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-2 border-b border-[var(--color-border)] px-4 py-3 text-xs"
        >
          <span className="flex-1">{error || file.error?.message}</span>
          {!ready ? (
            <Button
              variant="outline"
              size="xs"
              onClick={() => {
                setRetry((value) => value + 1);
                void file.refetch();
              }}
            >
              Retry editor
            </Button>
          ) : null}
        </div>
      ) : null}
      <div className="relative flex min-h-0 flex-1">
        <div className="relative min-w-0 flex-1" inert={aiBusy}>
          {collabora && !paused ? (
            <CollaboraFrame
              ref={collaboraRef}
              session={collabora}
              onReady={setReady}
              onModified={setChanged}
              onError={setError}
              onUiMode={setUiMode}
              onAlbatross={openAlbatross}
            />
          ) : (
            <div id={id} className="h-full" />
          )}
          {!ready && !error ? (
            <div
              role="status"
              className="pointer-events-none absolute inset-0 flex items-center justify-center gap-2 bg-[var(--color-bg)] text-xs"
            >
              <Loader2 className="size-4 animate-spin" />
              Opening Office editor…
            </div>
          ) : null}
        </div>
        {aiBusy ? (
          <div
            ref={editOverlay}
            tabIndex={-1}
            role="status"
            className="absolute inset-0 z-10 flex items-center justify-center gap-2 bg-[var(--color-bg)]/90 text-xs outline-none"
          >
            <Loader2 className="size-4 animate-spin" /> Applying Albatross edit…
          </div>
        ) : null}
        {history ? (
          <aside
            aria-label="History"
            className="absolute inset-0 z-10 overflow-auto border-l border-[var(--color-border)] bg-[var(--color-bg)] p-3 sm:static sm:w-72"
          >
            <header className="flex items-center justify-between text-xs font-medium">
              History
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label="Close history"
                onClick={() => setHistory(false)}
              >
                <X className="size-3.5" />
              </Button>
            </header>
            <p className="mt-2 text-xs text-[var(--color-text-muted)]">
              If two saves conflict, Albatross keeps both.
            </p>
            {file.data?.versions.map((version) => (
              <div key={version.revision} className="border-b border-[var(--color-border)] py-3 text-xs">
                <p className="flex items-center justify-between gap-2">
                  <time dateTime={new Date(version.createdAt).toISOString()}>
                    {new Date(version.createdAt).toLocaleString([], {
                      dateStyle: 'medium',
                      timeStyle: 'medium',
                    })}
                  </time>
                  <span className="text-[var(--color-text-muted)]">
                    {version.revision === 1
                      ? 'Original'
                      : version.recovery
                        ? 'Second copy'
                        : version.revision === file.data.currentRevision
                          ? 'Current'
                          : null}
                  </span>
                </p>
                <Button asChild className="mt-2" variant="outline" size="xs">
                  <a href={`/api/office/${documentId}/content?revision=${version.revision}`}>
                    Download version
                  </a>
                </Button>
              </div>
            ))}
          </aside>
        ) : null}
      </div>
    </section>
  );
}
