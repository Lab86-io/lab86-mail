'use client';

import { type UseQueryResult, useConvexAuth, useQuery_experimental as useQuery } from 'convex/react';
import { ArrowUpRight, Check, ChevronRight, Ellipsis, Search, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import { ItemMenu } from '@/components/item-actions/ItemMenu';
import { api } from '@/convex/_generated/api';
import type { Id } from '@/convex/_generated/dataModel';
import { useSurfaceReady } from '@/hooks/use-surface-ready';
import { useClientStore } from '@/lib/client-state';
import { agentItemSubject } from '@/lib/item-actions/subjects';
import { sendAgentCommand } from '@/lib/mail/agent-client';
import {
  type AgentCommand,
  type AgentDefinition,
  type AgentDesk,
  type AgentItem,
  agentDefinition,
  agentStatusLabels,
  definitionProblem,
  type MailAgent,
  needsReview,
} from '@/lib/mail/agents';

export { sendAgentCommand } from '@/lib/mail/agent-client';

import styles from './agents.module.css';

const templates: Omit<AgentDefinition, 'accountId'>[] = [
  {
    name: 'Vendor quotes',
    sender: '',
    subject: 'quote',
    instruction:
      'Compare new quotes. Identify the quoted price and lead time. Draft a reply asking about any missing terms.',
    action: 'reply',
    fields: ['Vendor', 'Price', 'Lead time'],
  },
  {
    name: 'Requests for review',
    sender: '',
    subject: 'review',
    instruction:
      'Look for a request for me to review something. Propose a task with the deliverable and deadline.',
    action: 'task',
    fields: ['Requested by', 'Deliverable', 'Deadline'],
  },
  {
    name: 'Invoice tracker',
    sender: '',
    subject: 'invoice',
    instruction:
      'Track incoming invoices. Extract the amount, currency and due date. Flag any missing details in the summary.',
    action: 'track',
    fields: ['Vendor', 'Total', 'Due date'],
  },
  {
    name: 'Meeting prep',
    sender: '',
    subject: 'agenda',
    instruction:
      'Identify the decision for this meeting. Propose checking my calendar, related mail and project files for commitments, conflicts and open questions.',
    action: 'research',
    fields: ['Decision', 'When', 'Who'],
  },
  {
    name: 'Promises and changes',
    sender: '',
    subject: '',
    instruction:
      'Track explicit promises and deadlines from this sender. Quote the commitment and flag changes to earlier dates or terms. Leave unconfirmed details blank.',
    action: 'track',
    fields: ['Owner', 'Commitment', 'Due date'],
  },
  {
    name: 'Meeting follow-through',
    sender: '',
    subject: 'recap',
    instruction:
      'Identify decisions and named owners in the recap. Propose checking the meeting, previous promises and current tasks for changes, missing owners and unresolved next steps.',
    action: 'research',
    fields: ['Decision', 'Owner', 'Deadline'],
  },
  { name: '', sender: '', subject: '', instruction: '', action: 'track', fields: [] },
];
const actions = {
  reply: 'Prepare a reply',
  task: 'Propose a task',
  research: 'Propose research',
  track: 'Track only',
};
const modes = ['Review', 'Table', 'Board'] as const;
type Mode = (typeof modes)[number];
type Run = (cmd: AgentCommand) => Promise<boolean>;
export function openAgentWork(id: string) {
  const state = useClientStore.getState();
  state.setPrimaryView('albatrosses');
  state.setSelectedWorkId(id);
}
function ask(agent?: MailAgent) {
  const store = useClientStore.getState();
  store.setChatScope({ kind: 'global' });
  store.setAssistantPresentation('split');
  store.askAssistant(
    agent
      ? `What needs my attention in the “${agent.name}” tracker and why? Use mail_agent_desk with agentId ${JSON.stringify(agent._id)}. Cite the emails. Do not take any action.`
      : 'Help me set up an inbox agent. Ask what mail to watch, what to track and what to prepare for my approval.',
  );
}
function Setup({
  accounts,
  busy,
  run,
  initial,
}: {
  accounts: AgentDesk['accounts'];
  busy: boolean;
  run: Run;
  initial?: MailAgent;
}) {
  const [rule, set] = useState<AgentDefinition>(() => ({
    ...(initial ?? templates[0]),
    accountId: initial?.accountId ?? accounts[0]?.accountId ?? '',
    name: initial ? `${initial.name} copy` : templates[0].name,
  }));
  const [columns, setColumns] = useState(rule.fields.join(', '));
  const [error, report] = useState('');
  const exampleValues = new Map(
    Object.entries({
      vendor: 'North Print',
      price: '$450',
      'lead time': '7 days',
      total: '$450',
      'due date': 'May 25',
      'requested by': 'Sam',
      deliverable: 'Print proofs',
      deadline: 'May 25',
    }),
  );
  const preview = [
    ...new Set(
      columns
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean),
    ),
  ].slice(0, 4);
  function update(patch: Partial<AgentDefinition>) {
    set({ ...rule, ...patch });
    report('');
  }
  return (
    <div className={styles.setup}>
      <section>
        <h2>What should I watch?</h2>
        <p>Choose a starting point or describe a job in chat.</p>
        <div className={styles.templates}>
          {templates.map((t) => {
            return (
              <button
                type="button"
                key={t.name}
                aria-pressed={t.name === rule.name}
                onClick={() => {
                  update(t);
                  setColumns(t.fields.join(', '));
                }}
              >
                <span>
                  {t.name || 'Start from scratch'}
                  <small>{t.name ? actions[t.action] : 'Choose your own columns'}</small>
                </span>
                <ChevronRight size={14} />
              </button>
            );
          })}
        </div>
        <button type="button" onClick={() => ask()}>
          Set up in chat
        </button>
        {preview.length > 0 && (
          <div className={styles.preview}>
            <small>Example row</small>
            <dl>
              {preview.map((name) => (
                <div key={name}>
                  <dt>{name}</dt>
                  <dd>{exampleValues.get(name.toLowerCase()) ?? '—'}</dd>
                </div>
              ))}
            </dl>
            <small>
              {rule.action === 'track'
                ? 'Added to your tracker'
                : rule.action === 'task'
                  ? 'Task waits for approval'
                  : rule.action === 'research'
                    ? 'Investigation waits for approval'
                    : 'Reply waits for approval'}
            </small>
          </div>
        )}
      </section>
      {accounts.length === 0 ? (
        <p>Connect a mailbox in Settings to start an agent.</p>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const parsed = agentDefinition.safeParse({
              ...rule,
              fields: columns
                .split(',')
                .map((c) => c.trim())
                .filter(Boolean),
            });
            if (!parsed.success)
              return report(
                'Check your name, instructions and columns. Use up to four columns of 36 characters each.',
              );
            const problem = definitionProblem(parsed.data);
            if (problem) return report(problem);
            void run({ op: 'create', rule: parsed.data });
          }}
        >
          <div className={styles.two}>
            <label>
              Agent name
              <input
                required
                maxLength={70}
                value={rule.name}
                onChange={(e) => update({ name: e.target.value })}
              />
            </label>
            <label>
              Mailbox
              <select value={rule.accountId} onChange={(e) => update({ accountId: e.target.value })}>
                {accounts.map((a) => (
                  <option key={a.accountId} value={a.accountId}>
                    {a.email}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className={styles.two}>
            <label>
              Sender or domain
              <input
                placeholder="example.com"
                maxLength={254}
                value={rule.sender}
                onChange={(e) => update({ sender: e.target.value })}
              />
            </label>
            <label>
              Subject contains
              <input
                placeholder="invoice"
                maxLength={120}
                value={rule.subject}
                onChange={(e) => update({ subject: e.target.value })}
              />
            </label>
          </div>
          <small>Set at least one filter. When both are set, both must match.</small>
          <label>
            Instructions
            <textarea
              required
              rows={4}
              maxLength={800}
              value={rule.instruction}
              onChange={(e) => update({ instruction: e.target.value })}
            />
          </label>
          <label>
            Tracker columns
            <input
              placeholder="Company, Amount, Due date"
              value={columns}
              onChange={(e) => {
                setColumns(e.target.value);
                report('');
              }}
            />
          </label>
          <small>Up to four, separated by commas.</small>
          <div className={styles.strip}>
            {(Object.keys(actions) as AgentDefinition['action'][]).map((action) => (
              <button
                type="button"
                key={action}
                aria-pressed={rule.action === action}
                onClick={() => update({ action })}
              >
                {actions[action]}
              </button>
            ))}
          </div>
          <p>
            Matching new messages go to the model provider. You approve each reply, task or investigation.
          </p>
          {error && <p role="alert">{error}</p>}
          <button className={styles.primary} disabled={busy} type="submit">
            Start agent
          </button>
        </form>
      )}
    </div>
  );
}

/** The decision has its own buttons for these. */
const DECISION_BUTTONS = ['review', 'retry', 'dismiss', 'open_work'] as const;

export function Decision({
  item,
  agent,
  account,
  paused,
  busy,
  run,
  open,
  close,
}: {
  item: AgentItem;
  agent: MailAgent;
  account?: string;
  paused: boolean;
  busy: boolean;
  run: Run;
  open: () => void;
  close: () => void;
}) {
  const [text, edit] = useState(item.text ?? '');
  const target = { itemId: item._id, version: item.updatedAt };
  const reply = agent.action === 'reply';
  const research = agent.action === 'research';
  const ready = item.status === 'ready';
  return (
    <article className={styles.detail}>
      <div className={styles.bar}>
        <span className={styles.state}>
          {agent.name} · {agentStatusLabels[item.status]}
        </span>
        <span className="inline-flex items-center gap-1">
          <ItemMenu
            item={agentItemSubject(item)}
            exclude={DECISION_BUTTONS}
            trigger={
              <button type="button" aria-label={`More actions for ${item.subject || item.sender}`}>
                <Ellipsis size={16} />
              </button>
            }
          />
          <button type="button" onClick={close} aria-label="Close details">
            <X size={16} />
          </button>
        </span>
      </div>
      <h2>{item.subject || '(no subject)'}</h2>
      <p>
        {item.sender} · {new Date(item.receivedAt).toLocaleString()}
      </p>
      {item.summary && <div className={styles.summary}>{item.summary}</div>}
      {(item.values || item.previous) && (
        <dl>
          {agent.fields.map((label, i) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>
                {item.previous && (item.previous.values[i] ?? '') !== (item.values?.[i] ?? '') && (
                  <>
                    <s>{item.previous.values[i] || '—'}</s> →{' '}
                  </>
                )}
                {item.values?.[i] || '—'}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {item.facts?.length
        ? item.facts.map((fact) => (
            <blockquote key={fact.quote}>
              <strong className="capitalize">{fact.kind}</strong> “{fact.quote}”
            </blockquote>
          ))
        : item.excerpt && <blockquote>{item.excerpt}</blockquote>}
      <button type="button" onClick={open}>
        Open email
        <ArrowUpRight size={13} />
      </button>
      {ready ? (
        <div className={styles.editor}>
          <label>
            {research
              ? 'What should I investigate?'
              : reply
                ? `Reply to ${item.sender}`
                : 'New task on your default board'}
            {reply && <small>From {account ?? 'disconnected mailbox'}</small>}
            <textarea
              rows={reply || research ? 4 : 2}
              value={text}
              maxLength={research ? 2000 : reply ? 4000 : 240}
              onChange={(e) => edit(e.target.value)}
              disabled={busy}
            />
          </label>
          {research && (
            <small>
              Reads this thread and connected sources in the background. Open Work to follow progress, ask
              questions and see the findings.
            </small>
          )}
          {paused && <p>Resume this agent and background checks to approve.</p>}
          <div className={styles.strip}>
            <button
              type="button"
              className={styles.primary}
              disabled={busy || paused || !account || !text.trim()}
              onClick={() =>
                void run(
                  research ? { op: 'delegate', decision: target, text } : { op: 'approve', ...target, text },
                )
              }
            >
              {research ? 'Approve & investigate' : reply ? 'Approve & send' : 'Approve & create task'}
            </button>
            <button type="button" disabled={busy} onClick={() => void run({ op: 'dismiss', ...target })}>
              Dismiss
            </button>
          </div>
        </div>
      ) : (
        <>
          {item.text && <p className={styles.summary}>{item.text}</p>}
          {item.receipt && <strong>{item.receipt}</strong>}
          {item.workId && (
            <button type="button" onClick={() => openAgentWork(item.workId!)}>
              Open investigation <ArrowUpRight size={13} />
            </button>
          )}
          {item.status === 'failed' && (
            <button
              type="button"
              disabled={busy || paused}
              onClick={() => void run({ op: 'retry', ...target })}
            >
              Retry analysis
            </button>
          )}
          {item.status === 'uncertain' && (
            <>
              <p>
                Check {reply ? 'Sent' : 'your board'} before acting again. This action will not run twice.
              </p>
              <button type="button" disabled={busy} onClick={() => void run({ op: 'close', ...target })}>
                I checked the result
              </button>
            </>
          )}
          {['failed', 'tracked'].includes(item.status) && (
            <button type="button" disabled={busy} onClick={() => void run({ op: 'dismiss', ...target })}>
              Dismiss
            </button>
          )}
        </>
      )}
    </article>
  );
}
function group(row: AgentItem) {
  if (needsReview(row.status)) return 'Needs review';
  if (['queued', 'reading', 'executing', 'tracked'].includes(row.status)) return 'In progress';
  return 'History';
}
function Tracker({
  rows,
  agent,
  agents,
  select,
  mode,
  selected,
}: {
  rows: AgentItem[];
  agent?: MailAgent;
  agents: MailAgent[];
  select: (id: string) => void;
  mode: Mode;
  selected?: string;
}) {
  const card = (row: AgentItem) => (
    <button
      type="button"
      key={row._id}
      className={styles.card}
      onClick={() => select(row._id)}
      aria-pressed={selected === row._id}
    >
      <span>
        <b>{agents.find((a) => a._id === row.agentId)?.name}</b>
        <time>
          {new Date(row.receivedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
        </time>
      </span>
      <strong>{row.subject || '(no subject)'}</strong>
      <small>{row.summary || row.sender}</small>
      <em>{agentStatusLabels[row.status]}</em>
    </button>
  );
  if (mode === 'Board')
    return (
      <div className={styles.board}>
        {['Needs review', 'In progress', 'History'].map((label) => {
          const items = rows.filter((r) => group(r) === label);
          return (
            <section key={label}>
              <h3>
                {label} · {items.length}
              </h3>
              {items.map(card)}
            </section>
          );
        })}
      </div>
    );
  if (mode === 'Table')
    return (
      <div className={styles.table}>
        <table>
          <thead>
            <tr>
              <th>Conversation</th>
              <th>Status</th>
              {agent ? agent.fields.map((f) => <th key={f}>{f}</th>) : <th>Agent</th>}
              <th>Received</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row._id}>
                <td>
                  <button type="button" onClick={() => select(row._id)}>
                    {row.subject || '(no subject)'}
                  </button>
                  <small>{row.sender}</small>
                </td>
                <td>{agentStatusLabels[row.status]}</td>
                {agent ? (
                  agent.fields.map((f, i) => <td key={f}>{row.values?.[i] || '—'}</td>)
                ) : (
                  <td>{agents.find((a) => a._id === row.agentId)?.name}</td>
                )}
                <td>{new Date(row.receivedAt).toLocaleDateString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  return <div className={styles.list}>{rows.map(card)}</div>;
}
export function AgentWorkspace({
  data: all,
  scoped,
  send = sendAgentCommand,
  open,
  onFilter,
  filter,
}: {
  data: AgentDesk;
  scoped?: UseQueryResult<AgentDesk>;
  send?: typeof sendAgentCommand;
  open: (item: AgentItem) => void;
  filter: string;
  onFilter: (id: string) => void;
}) {
  const [mode, view] = useState<Mode>('Review');
  const [selected, select] = useState('');
  const [setup, configure] = useState<true | MailAgent | null>(null);
  const [search, find] = useState('');
  const [busy, wait] = useState(false);
  const [info, tell] = useState('');
  const [error, warn] = useState('');
  const [removing, confirm] = useState(false);
  // The global result is capped. It can supply the picker while the selected
  // agent loads, but it cannot establish the review count or an empty state.
  const data = scoped?.status === 'success' ? scoped.data : all;
  const waiting = scoped && scoped.status !== 'success';
  const { agents, accounts, items } = data;
  const agent = agents.find((a) => a._id === filter);
  const byId = (id: string) => agents.find((a) => a._id === id);
  const email = (a: MailAgent) => accounts.find((c) => c.accountId === a.accountId)?.email;
  const watched = new Set(all.monitors?.map((m) => m.workId));
  const recent = (all.recentWork ?? []).filter((w) => !watched.has(w.workId));
  const hasWork = !!(recent.length || watched.size);
  const creating = !!setup || (!agents.length && !hasWork);
  const activeCount = data.paused ? 0 : agents.filter((a) => a.status === 'active').length;
  const visible = (waiting ? [] : items).filter(
    (i) =>
      (!agent || i.agentId === agent._id) &&
      [i.subject, i.sender, i.summary, ...(i.values ?? []), ...(i.facts ?? []).map((f) => f.quote)]
        .join(' ')
        .toLowerCase()
        .includes(search.trim().toLowerCase()),
  );
  const review = visible.filter((i) => needsReview(i.status));
  const rows = mode === 'Review' ? review : visible;
  const detail = visible.find((i) => i._id === selected);
  const owner = detail && byId(detail.agentId);
  function switchAgent(id: string) {
    onFilter(id);
    select('');
    find('');
    confirm(false);
    tell('');
    warn('');
    configure(null);
  }
  const run: Run = async (cmd) => {
    wait(true);
    warn('');
    tell('');
    try {
      const result = await send(cmd);
      if (cmd.op === 'create') {
        switchAgent(result.agentId ?? '');
        view(cmd.rule.action === 'track' ? 'Table' : 'Review');
      }
      if (cmd.op === 'remove') switchAgent('');
      if (result.workId) openAgentWork(result.workId);
      tell(
        result.queued !== undefined
          ? `${result.queued} new matches queued from the last 20 messages.`
          : (result.receipt ?? (cmd.op === 'create' ? 'Agent started.' : '')),
      );
      return true;
    } catch (e) {
      warn(e instanceof Error ? e.message : 'Could not confirm the change.');
      return false;
    } finally {
      wait(false);
    }
  };
  return (
    <main className={styles.desk} data-reading={!!detail && !creating}>
      <header className={styles.bar}>
        <div>
          <h1>Agents</h1>
          <p>
            {creating
              ? 'Turn incoming mail into decisions and live trackers.'
              : !agents.length
                ? null
                : waiting
                  ? 'Review and track incoming mail.'
                  : `${review.length} to review · ${activeCount} active ${activeCount === 1 ? 'agent' : 'agents'}`}
          </p>
        </div>
        {(!!agents.length || hasWork) && (
          <button
            type="button"
            className={styles.primary}
            disabled={busy}
            onClick={() => {
              configure(creating ? null : true);
              warn('');
              tell('');
            }}
          >
            {creating ? 'Cancel' : 'New agent'}
          </button>
        )}
      </header>
      {!agent && !setup && !!recent.length && (
        <section className={styles.recent} aria-label="Recent work">
          <h3>Recent work</h3>
          {recent.map((work) => (
            <button type="button" key={work.workId} onClick={() => openAgentWork(work.workId)}>
              <small>{work.status}</small>
              <span>{work.title}</span>
              <ArrowUpRight size={14} />
            </button>
          ))}
        </section>
      )}
      {!agent && !setup && !!all.monitors?.length && (
        <section className={styles.recent} aria-label="Watching for changes">
          <h3>Watching for changes</h3>
          {all.monitors.map((m) => (
            <div key={m.workId} className={styles.watch}>
              <button type="button" onClick={() => openAgentWork(m.workId)}>
                <small>
                  {all.recentWork?.find((w) => w.workId === m.workId)?.status ?? 'Watching'} · {m.remaining}{' '}
                  left · until {new Date(m.until).toLocaleDateString()}
                </small>
                <span>{m.title}</span>
              </button>
              <button
                type="button"
                disabled={busy}
                aria-label={`Stop watching ${m.title}`}
                onClick={() => void run({ op: 'stopMonitoring', workId: m.workId })}
              >
                Stop watching
              </button>
            </div>
          ))}
        </section>
      )}
      {data.paused && <p role="status">Background checks are paused in Settings.</p>}
      {error && <p role="alert">{error}</p>}
      {info && <p role="status">{info}</p>}
      {creating ? (
        <Setup
          accounts={accounts}
          busy={busy}
          run={run}
          initial={setup && setup !== true ? setup : undefined}
        />
      ) : !agents.length ? null : (
        <>
          <nav className={styles.agents} aria-label="Inbox agents">
            <button type="button" aria-pressed={!agent} onClick={() => switchAgent('')}>
              All agents
            </button>
            {agents.map((a) => (
              <button type="button" key={a._id} aria-pressed={a === agent} onClick={() => switchAgent(a._id)}>
                <span data-active={a.status === 'active' && !data.paused} />
                {a.name}
                {a.status !== 'active' && <small>{a.status === 'paused' ? 'Paused' : 'Proposal'}</small>}
              </button>
            ))}
          </nav>
          {agent && (
            <section className={styles.rule}>
              <div className={styles.bar}>
                <h2>{agent.name}</h2>
                <div className={styles.strip}>
                  <button type="button" onClick={() => ask(agent)}>
                    Ask
                  </button>
                  <button type="button" disabled={busy} onClick={() => configure(agent)}>
                    Duplicate
                  </button>
                  {agent.status === 'active' ? (
                    <>
                      <button
                        type="button"
                        disabled={busy || data.paused}
                        onClick={() => void run({ op: 'scan', agentId: agent._id })}
                      >
                        Check last 20
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void run({ op: 'pause', agentId: agent._id })}
                      >
                        Pause
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        className={styles.primary}
                        disabled={busy}
                        onClick={() => void run({ op: 'activate', agentId: agent._id })}
                      >
                        {agent.status === 'paused' ? 'Resume' : 'Start agent'}
                      </button>
                      <button type="button" aria-label="Remove agent" onClick={() => confirm(true)}>
                        <Trash2 size={14} />
                      </button>
                    </>
                  )}
                </div>
              </div>
              <p>{agent.instruction}</p>
              <small>
                {[
                  email(agent) ?? 'Disconnected',
                  agent.sender && `From ${agent.sender}`,
                  agent.subject && `Subject contains “${agent.subject}”`,
                  actions[agent.action],
                  agent.fields.join(' · '),
                ]
                  .filter(Boolean)
                  .join('  /  ')}
              </small>
              {agent.status === 'proposed' && (
                <p>
                  Starting sends matching new mail to the model provider. Each reply, task or investigation
                  needs your approval.
                </p>
              )}
              {removing && (
                <div className={styles.strip}>
                  Remove this agent and its history?
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void run({ op: 'remove', agentId: agent._id })}
                  >
                    Remove
                  </button>
                  <button type="button" onClick={() => confirm(false)}>
                    Keep
                  </button>
                </div>
              )}
            </section>
          )}
          <div className={styles.bar} data-views>
            <div className={styles.strip}>
              {modes.map((m) => {
                return (
                  <button
                    type="button"
                    key={m}
                    aria-pressed={m === mode}
                    onClick={() => {
                      view(m);
                      select('');
                    }}
                  >
                    {m}
                  </button>
                );
              })}
            </div>
            <label className={styles.search}>
              <Search size={14} />
              <input
                type="search"
                aria-label="Find in tracker"
                placeholder="Find in tracker"
                value={search}
                onChange={(e) => find(e.target.value)}
              />
            </label>
          </div>
          {!waiting && data.more && (
            <small>
              Showing up to 100 recent reviews and 100 other updates. Select an agent to narrow results.
            </small>
          )}
          <div className={styles.work} data-detail={!!detail}>
            {scoped?.status === 'error' ? (
              <div className={styles.empty} role="alert">
                <h2>Could not load this agent’s decisions</h2>
                <p>Open all agents and select this agent again to retry.</p>
                <button type="button" onClick={() => switchAgent('')}>
                  Open all agents
                </button>
              </div>
            ) : scoped?.status === 'pending' ? (
              <p role="status">Loading decisions…</p>
            ) : rows.length ? (
              <Tracker {...{ rows, agent, agents, select, mode, selected }} />
            ) : (
              <div className={styles.empty}>
                <Check size={20} />
                <h2>
                  {search ? 'No results' : mode === 'Review' ? 'No decisions waiting' : 'No tracker rows yet'}
                </h2>
                <p>
                  {search
                    ? 'Try another sender or value.'
                    : agent?.status === 'active'
                      ? 'Matching mail will appear here. You can also check the last 20 messages.'
                      : 'Choose an agent to see its instructions and controls.'}
                </p>
                {mode === 'Review' && visible.length > 0 && (
                  <button type="button" onClick={() => view('Table')}>
                    See {visible.length} tracker updates
                    <ChevronRight size={14} />
                  </button>
                )}
              </div>
            )}
            {detail && owner && (
              <Decision
                key={detail._id + detail.updatedAt}
                item={detail}
                agent={owner}
                account={email(owner)}
                paused={data.paused || owner.status !== 'active'}
                busy={busy}
                run={run}
                open={() => open(detail)}
                close={() => select('')}
              />
            )}
          </div>
        </>
      )}
    </main>
  );
}
export function AgentSurface() {
  const { isAuthenticated, isLoading } = useConvexAuth();
  const [requestedAgent, setFilter] = useState('');
  const result = useQuery({
    query: api.mailAgents.desk,
    args: isAuthenticated ? {} : 'skip',
  });
  // A newly created agent may arrive after the mutation responds. Only scope
  // to IDs in the live desk, so a removed agent immediately falls back to all.
  const filter =
    result.status === 'success' && result.data.agents.some((a) => a._id === requestedAgent)
      ? requestedAgent
      : '';
  const needsScope = isAuthenticated && filter && result.status === 'success' && result.data.more;
  const filtered = useQuery({
    query: api.mailAgents.desk,
    args: needsScope ? { agentId: filter as Id<'mailAgents'> } : 'skip',
  });
  useSurfaceReady('agents', result.status === 'success');
  if (result.status === 'error')
    return (
      <div className="p-6" role="alert">
        Could not load agents.{' '}
        <button type="button" onClick={() => window.location.reload()}>
          Reload
        </button>
      </div>
    );
  if (result.status !== 'success')
    return (
      <p className="p-6">{isLoading || isAuthenticated ? 'Loading agents…' : 'Sign in to use agents.'}</p>
    );
  return (
    <AgentWorkspace
      data={result.data}
      scoped={needsScope ? filtered : undefined}
      filter={filter}
      onFilter={setFilter}
      open={(item) => {
        const store = useClientStore.getState();
        store.setThreadAccount(item.accountId);
        store.setSelectedThread(item.threadId);
      }}
    />
  );
}
