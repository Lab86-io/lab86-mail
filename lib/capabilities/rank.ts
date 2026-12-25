import { CAPABILITIES } from './catalog';
import type {
  Capability,
  CapabilityGroup,
  CapabilityNeed,
  CapabilitySignals,
  RankedCapability,
} from './types';

// Puts the catalogue in order for one user, now. An entry about something that
// is due comes first. An entry that needs a missing connection comes last and
// opens the place where the user connects it.

const CONNECT_HREF: Record<CapabilityNeed, string> = {
  mailbox: '/settings?tab=mailboxes',
  calendar: '/settings?tab=mailboxes',
  drive: '/?view=files',
  slack: '/settings?tab=connections',
  atlassian: '/settings?tab=connections',
  github: '/settings?tab=connections',
  granola: '/settings?tab=connections',
};

interface Candidate {
  entry: Capability;
  missing: CapabilityNeed[];
}

function rankedOf({ entry, missing }: Candidate, signals: CapabilitySignals) {
  const example = missing.length ? null : (entry.example?.(signals) ?? null);
  const score = missing.length ? entry.base - 1000 : entry.base + (example ? 100 + example.urgency : 0);
  const row: RankedCapability = {
    id: entry.id,
    group: entry.group,
    title: entry.title,
    detail: entry.detail,
    button: entry.button,
    state: missing.length ? 'connect' : 'ready',
    missing,
    label: example?.label ?? entry.title,
    personal: Boolean(example),
    start: missing[0] ? { kind: 'open', href: CONNECT_HREF[missing[0]] } : (example?.start ?? entry.start),
  };
  return { row, score, subjectId: example?.subjectId };
}

/**
 * Every entry the user can have, the most useful first. An entry whose server
 * switch is off is not in the list. One item gives its words to one entry
 * only, so the list never says the same thing twice.
 */
export function rankCapabilities(
  signals: CapabilitySignals,
  catalog: readonly Capability[] = CAPABILITIES,
): RankedCapability[] {
  const connected = signals.connected ? new Set(signals.connected) : null;
  let left: Candidate[] = catalog
    .filter((entry) => !entry.flag || signals.flags.includes(entry.flag))
    .map((entry) => ({
      entry,
      missing: connected ? entry.needs.filter((need) => !connected.has(need)) : [],
    }));
  let open = signals;
  const ranked: RankedCapability[] = [];
  while (left.length) {
    const best = left
      .map((candidate) => ({ candidate, ...rankedOf(candidate, open) }))
      .reduce((top, next) => (next.score > top.score ? next : top));
    ranked.push(best.row);
    left = left.filter((candidate) => candidate !== best.candidate);
    if (best.subjectId) {
      const used = best.subjectId;
      open = {
        ...open,
        items: open.items.filter((item) => item.id !== used),
        events: open.events.filter((event) => event.id !== used),
      };
    }
  }
  return ranked;
}

/**
 * The few rows of an empty Ask screen: only entries that work now, and one of
 * each kind before a second of the same kind.
 */
export function suggestCapabilities(ranked: readonly RankedCapability[], limit = 4): RankedCapability[] {
  const ready = ranked.filter((row) => row.state === 'ready');
  const groups = new Set<CapabilityGroup>();
  const first = ready.filter((row) => {
    if (groups.has(row.group)) return false;
    groups.add(row.group);
    return true;
  });
  // The set drops the second copy of a row before the cut, so the limit fills up.
  const chosen = new Set([...new Set([...first, ...ready])].slice(0, Math.max(0, limit)));
  // Rows about the user's own items stay in front of general ones.
  return ready.filter((row) => chosen.has(row));
}
