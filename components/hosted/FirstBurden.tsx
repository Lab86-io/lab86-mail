'use client';

import { useQuery } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { Companion } from '@/components/companion/Companion';
import { providerDisplayName } from '@/components/icons/provider-logos';
import { Button } from '@/components/ui/button';
import { ONBOARDING_DISMISSED_STORAGE_KEY } from './onboarding-state';
import './first-burden.css';

interface NylasAccount {
  accountId: string;
  email: string;
  provider: 'google' | 'microsoft' | 'icloud' | 'imap';
}

interface NylasCapability {
  provider: NylasAccount['provider'];
  label: string;
  visible: boolean;
  connectable: boolean;
  reason?: string;
}

async function fetchJson(url: string) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Request failed: ${response.status}`);
  return response.json();
}

/**
 * First run, inverted.
 *
 * It used to ask for a mailbox, then a model provider, then a normal model and
 * a fast model with per-token prices — all before the product knew a single
 * thing about the person. That order makes the north star's own rule
 * impossible: you cannot ask for only the context an outcome needs if you do
 * not yet know the outcome.
 *
 * So: name one thing you keep meaning to handle. Everything else follows from
 * it, and every request afterwards can say what it is for.
 */
export function FirstBurden() {
  const router = useRouter();
  const [text, setText] = useState('');
  const [stage, setStage] = useState<'ask' | 'saving' | 'connect'>('ask');
  const [error, setError] = useState<string | null>(null);
  const [workId, setWorkId] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const { data: nylas } = useQuery({
    queryKey: ['nylas-status'],
    queryFn: async () =>
      fetchJson('/api/nylas/status') as Promise<{
        accounts?: NylasAccount[];
        capabilities?: NylasCapability[];
      }>,
    retry: false,
    refetchInterval: stage === 'connect' ? 4000 : false,
  });
  const accounts = nylas?.accounts || [];
  const capabilities = (nylas?.capabilities || []).filter((item) => item.visible);

  useEffect(() => {
    if (stage === 'ask') textareaRef.current?.focus();
  }, [stage]);

  const finish = () => {
    try {
      window.localStorage.setItem(ONBOARDING_DISMISSED_STORAGE_KEY, '1');
    } catch {}
    router.replace(workId ? `/?view=albatrosses&work=${encodeURIComponent(workId)}` : '/?view=today');
  };

  const save = async () => {
    const raw = text.trim();
    if (!raw || stage === 'saving') return;
    setStage('saving');
    setError(null);
    try {
      const response = await fetch('/api/albatross/capture', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          rawText: raw,
          source: 'text',
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || 'Could not save that.');
      const ids = Array.isArray(body.workIds) ? body.workIds.map(String) : [];
      setWorkId(ids[0] || null);
      // Albatross starts working on it immediately; the connection request
      // below is an offer, not a gate.
      for (const id of ids) {
        void fetch(`/api/albatross/work/${encodeURIComponent(id)}/advance`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }),
        });
      }
      setStage('connect');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save that.');
      setStage('ask');
    }
  };

  if (stage === 'connect') {
    return (
      <div className="first-burden" data-stage="connect">
        <div className="first-burden__line">
          <Companion pose="done" size={76} className="first-burden__bird" />
          <h1 className="first-burden__title">Albatross has it.</h1>
        </div>
        <section className="first-burden__card">
          <h2 className="text-[15px] font-semibold">Connect a mailbox</h2>
          <p className="mt-1 text-[13.5px] leading-relaxed text-[var(--color-text-muted)]">
            Most of what you carry arrives by email. With a mailbox, Albatross finds the request and the
            replies itself, and it sees when this is done.
          </p>
          {accounts.length ? (
            <p className="mt-4 rounded-ui bg-[var(--color-success-soft)] px-3 py-2 text-[13px] text-[var(--color-text)]">
              {accounts[0].email} is connected.
            </p>
          ) : (
            <div className="mt-4 flex flex-wrap gap-2">
              {capabilities.map((capability) => (
                <Button
                  key={capability.provider}
                  asChild={capability.connectable}
                  variant="outline"
                  disabled={!capability.connectable}
                  title={capability.reason}
                >
                  {capability.connectable ? (
                    <a href={`/api/nylas/connect?provider=${capability.provider}&redirectTo=/welcome`}>
                      Connect {providerDisplayName(capability.provider)}
                    </a>
                  ) : (
                    <span>{providerDisplayName(capability.provider)}</span>
                  )}
                </Button>
              ))}
            </div>
          )}
        </section>
        <div className="first-burden__below">
          <p className="pl-[12px]">
            {accounts.length ? '' : 'Albatross works on this now, with or without a mailbox.'}
          </p>
          <Button
            type="button"
            variant={accounts.length ? 'default' : 'ghost'}
            onClick={finish}
            className="-mr-3"
          >
            {accounts.length ? 'See what Albatross found' : 'Connect later'}
          </Button>
        </div>
      </div>
    );
  }

  const typed = text.trim().length;
  const saving = stage === 'saving';
  return (
    <div className="first-burden" data-stage="ask">
      <div className="first-burden__line">
        <Companion
          pose={saving ? 'think' : typed ? 'listen' : 'rest'}
          progress={Math.min(1, typed / 90)}
          size={76}
          className="first-burden__bird"
        />
        <h1 className="first-burden__title">What is one thing you keep meaning to handle?</h1>
      </div>
      <div className="first-burden__card first-burden__field">
        <textarea
          ref={textareaRef}
          value={text}
          disabled={saving}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
              event.preventDefault();
              void save();
            }
          }}
          placeholder="My passport is expired, and I travel next month…"
          aria-label="The thing you keep meaning to handle"
          className="min-h-24 w-full resize-none bg-transparent text-[16px] leading-relaxed text-[var(--color-text)] outline-none placeholder:text-[var(--color-text-muted)]"
        />
        <div className="flex justify-end">
          <Button type="button" disabled={!typed || saving} onClick={() => void save()}>
            {saving ? 'Handing over…' : 'Hand it over'}
          </Button>
        </div>
      </div>
      {error ? (
        <p role="alert" className="mt-3 px-[17px] text-[13px] text-[var(--color-danger)]">
          {error}
        </p>
      ) : null}
      <div className="first-burden__below">
        <p className="pl-[12px]">You do not need to organize it first.</p>
        <Button type="button" variant="ghost" onClick={finish} className="-mr-3 text-inherit">
          Do this later
        </Button>
      </div>
    </div>
  );
}
