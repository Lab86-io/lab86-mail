'use client';

import { useId, useState } from 'react';
import { useCapabilities, useStartCapability } from '@/components/capabilities/use-capabilities';
import { Button } from '@/components/ui/button';
import {
  type CapabilityStart,
  capabilityConnections,
  capabilitySections,
  firstRows,
  type RankedCapability,
} from '@/lib/capabilities';

/** One verb, large, and what stands behind it. */
function Section({ label, children }: { label: string; children: React.ReactNode }) {
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      className="grid gap-x-8 gap-y-3 border-t border-[var(--color-border)] py-6 first:border-t-0 first:pt-0 last:pb-0 sm:grid-cols-[8rem_minmax(0,1fr)]"
    >
      <h3 id={id} className="font-display text-[22px] leading-7 text-[var(--color-accent)]">
        {label}
      </h3>
      {children}
    </section>
  );
}

function Row({
  title,
  detail,
  button,
  describe,
  onStart,
}: {
  title: string;
  detail: string;
  button: string;
  /** The accessible name of the button when its words repeat in the list. */
  describe?: string;
  onStart: () => void;
}) {
  return (
    <li className="flex items-start justify-between gap-x-4 sm:gap-x-6">
      <div className="min-w-0 flex-1">
        <p className="text-pretty text-[14px] font-medium leading-snug text-[var(--color-text)]">{title}</p>
        <p className="mt-0.5 text-pretty text-[12.5px] leading-normal text-[var(--color-text-muted)]">
          {detail}
        </p>
      </div>
      <Button size="sm" variant="outline" aria-label={describe} onClick={onStart}>
        {button}
      </Button>
    </li>
  );
}

export function CapabilityListView({
  rows,
  loading = false,
  onStart,
}: {
  rows: readonly RankedCapability[];
  loading?: boolean;
  onStart: (start: CapabilityStart) => void;
}) {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const connections = capabilityConnections(rows);
  const connect = connections.length ? (
    <Section key="connect" label="Connect">
      <ul className="flex min-w-0 flex-col gap-4">
        {connections.map(({ href, names, detail }) => (
          <Row
            key={href}
            title={`${names.charAt(0).toUpperCase()}${names.slice(1)}`}
            detail={detail}
            button="Connect"
            describe={`Connect ${names}`}
            onStart={() => onStart({ kind: 'open', href })}
          />
        ))}
      </ul>
    </Section>
  ) : null;
  // Without a mailbox the connection is the first step, so it leads the list.
  const connectFirst = connections[0]?.href === '/settings?tab=mailboxes';
  return (
    <div aria-busy={loading} data-capabilities="">
      {connectFirst ? connect : null}
      {capabilitySections(rows).map(({ id, label, rows: ready }) => {
        const shown = open.has(id) ? ready : ready.slice(0, firstRows(ready.length));
        const hidden = ready.length - shown.length;
        return (
          <Section key={id} label={label}>
            <div className="min-w-0">
              <ul className="flex flex-col gap-4">
                {shown.map((row) => (
                  <Row
                    key={row.id}
                    title={row.label}
                    detail={row.detail}
                    button={row.button}
                    describe={`${row.button}: ${row.label}`}
                    onStart={() => onStart(row.start)}
                  />
                ))}
              </ul>
              {hidden > 0 ? (
                <Button
                  size="sm"
                  variant="ghost"
                  className="-ml-3 mt-2"
                  aria-label={`Show ${hidden} more under ${label}`}
                  onClick={() => setOpen((current) => new Set(current).add(id))}
                >
                  Show {hidden} more
                </Button>
              ) : null}
            </div>
          </Section>
        );
      })}
      {connectFirst ? null : connect}
    </div>
  );
}

/** The whole list with live data. `onStarted` closes the dialog that holds it. */
export function CapabilityList({ onStarted }: { onStarted?: () => void }) {
  const { rows, loading } = useCapabilities();
  const start = useStartCapability();
  return (
    <CapabilityListView
      rows={rows}
      loading={loading}
      onStart={(next) => {
        onStarted?.();
        start(next);
      }}
    />
  );
}
