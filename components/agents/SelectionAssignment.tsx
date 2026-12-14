'use client';

import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { sendAgentCommand } from '@/lib/mail/agent-client';

type Row = { linkId: string; subject: string };
export function SelectionAssignment({
  areaId,
  rows,
  onStarted,
  disabled,
}: {
  areaId: string;
  rows: Row[];
  onStarted: (id: string) => void;
  disabled: boolean;
}) {
  const [editing, setEditing] = useState<Row[] | null>(null);
  const [text, setText] = useState('');
  const [limit, setLimit] = useState(0);
  const [budget, setBudget] = useState<1 | 3 | 5>(1);
  const [related, setRelated] = useState(false);
  const [prepare, setPrepare] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const last = useRef<{ key: string; id: string } | null>(null);
  const opening = useRef(0);
  useEffect(
    () => () => {
      opening.current++;
    },
    [],
  );
  async function start() {
    if (!editing || busy || !text.trim()) return;
    const token = opening.current;
    const selection = { areaId, linkIds: editing.map((row) => row.linkId), limit, budget, related, prepare };
    const key = JSON.stringify([selection, text.trim()]);
    if (last.current?.key !== key) last.current = { key, id: crypto.randomUUID() };
    setBusy(true);
    setError('');
    try {
      const result = await sendAgentCommand({
        op: 'work',
        requestId: last.current.id,
        text: text.trim(),
        selection,
      });
      if (!result.workId) throw Error('Check Work before retrying.');
      last.current = null;
      if (opening.current === token) {
        setEditing(null);
        setText('');
        setLimit(0);
        setBudget(1);
        setRelated(false);
        setPrepare(false);
        onStarted(result.workId);
      }
    } catch (e) {
      if (opening.current === token) setError(e instanceof Error ? e.message : 'Check Work before retrying.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open={!!editing}
      onOpenChange={(open) => {
        opening.current++;
        setEditing(open ? rows : null);
        if (open) {
          setLimit(0);
          setBudget(1);
          setPrepare(false);
          setRelated(false);
        }
        setError('');
      }}
    >
      <DialogTrigger asChild>
        <Button size="sm" variant="outline" disabled={disabled || busy}>
          Investigate
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Investigate selected mail</DialogTitle>
          <DialogDescription>
            Start with these conversations and supported attachments. Results stay in Work. Nothing is sent or
            shared.
          </DialogDescription>
        </DialogHeader>
        <ul className="max-h-28 overflow-auto divide-y text-sm">
          {editing?.map((row) => (
            <li key={row.linkId} className="truncate py-1">
              {row.subject || 'No subject'}
            </li>
          ))}
        </ul>
        <label className="grid gap-2 text-sm">
          What decision are you trying to make?
          <textarea
            className="rounded-lg border bg-transparent p-3"
            rows={3}
            maxLength={2000}
            disabled={busy}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Compare prices, exclusions and delivery dates. Which offer should we choose?"
          />
        </label>
        <label className="flex items-center justify-between gap-3 text-sm">
          When mail changes
          <select
            value={limit}
            disabled={busy}
            className="rounded-md border bg-[var(--color-bg)] p-2"
            onChange={(e) => setLimit(Number(e.target.value))}
          >
            <option value={0}>Run once</option>
            {[1, 3, 5].map((n) => (
              <option key={n} value={n}>
                Up to {n} more {n === 1 ? 'check' : 'checks'} in 7 days
              </option>
            ))}
          </select>
        </label>
        <fieldset disabled={busy} className="grid gap-2 text-sm">
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={related} onChange={(e) => setRelated(e.target.checked)} />
            Also check related mail, calendar, tasks and files
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={prepare} onChange={(e) => setPrepare(e.target.checked)} />
            Allow new private files on the first pass
          </label>
          <label className="flex items-center justify-between">
            Estimated budget per check
            <select
              className="rounded-md border bg-[var(--color-bg)] p-2"
              value={budget}
              onChange={(e) => setBudget(Number(e.target.value) as 1 | 3 | 5)}
            >
              {[1, 3, 5].map((n) => (
                <option value={n} key={n}>
                  $ {n}
                </option>
              ))}
            </select>
          </label>
          <span className="text-xs text-[var(--color-text-muted)]">
            Up to {limit + 1} {limit ? 'checks' : 'check'}. The current model call may finish over budget.
          </span>
        </fieldset>
        {error && (
          <p role="alert" className="text-sm">
            {error}
          </p>
        )}
        <Button disabled={busy || !text.trim()} onClick={() => void start()}>
          {busy ? 'Starting…' : limit ? 'Start and watch for changes' : 'Start investigation'}
        </Button>
      </DialogContent>
    </Dialog>
  );
}
