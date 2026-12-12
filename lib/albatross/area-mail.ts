import type { AlbatrossConfirmationRef } from '@/convex/albatrossModel';

export interface AreaMailListRow {
  providerThreadId: string;
  latestMessageId?: string | null;
  accountId: string;
  subject: string;
  fromAddress: string;
  lastDate: number;
  snippet: string;
  unread: boolean;
  starred?: boolean;
  needsReply?: boolean;
}

export function areaMailRowKey(row: Pick<AreaMailListRow, 'accountId' | 'providerThreadId'>) {
  return `${row.accountId}:${row.providerThreadId}`;
}

export function areaMailRowVersion(row: Pick<AreaMailListRow, 'lastDate' | 'latestMessageId'>) {
  return `${row.lastDate}:${row.latestMessageId || ''}`;
}

export function filterAreaMailRows<T extends AreaMailListRow>(
  rows: T[],
  input: {
    query?: string;
    filter?: AreaMailFilter;
    unreadOnly?: boolean;
    hiddenVersions?: ReadonlyMap<string, string>;
  },
) {
  const query = (input.query || '').trim().toLowerCase();
  return rows
    .filter((row) => {
      if (input.hiddenVersions?.get(areaMailRowKey(row)) === areaMailRowVersion(row)) return false;
      if ((input.unreadOnly || input.filter === 'unread') && !row.unread) return false;
      if (input.filter === 'starred' && !row.starred) return false;
      if (input.filter === 'needsReply' && !row.needsReply) return false;
      if (!query) return true;
      return `${row.fromAddress} ${row.subject} ${row.snippet}`.toLowerCase().includes(query);
    })
    .sort(
      (left, right) =>
        right.lastDate - left.lastDate || areaMailRowKey(left).localeCompare(areaMailRowKey(right)),
    );
}

export function selectedVisibleAreaMailRows<T extends AreaMailListRow>(rows: T[], selectedKeys: string[]) {
  const selected = new Set(selectedKeys);
  return rows.filter((row) => selected.has(areaMailRowKey(row)));
}

export function areaMailMoveReason(sourceAreaName: string, destinationAreaName: string) {
  return `Moved by the user from ${sourceAreaName} to ${destinationAreaName}.`;
}

export function areaMailMoveConfirmation(input: {
  sourceAreaId: string;
  destinationAreaId: string;
  accountId: string;
  threadId: string;
  sourceAreaName: string;
  destinationAreaName: string;
  confirmedAt: number;
  confirmedBy: string;
}): AlbatrossConfirmationRef {
  const identity = [
    String(input.confirmedAt),
    input.sourceAreaId,
    input.destinationAreaId,
    input.accountId,
    input.threadId,
  ].join(':');
  return {
    kind: 'userConfirmation',
    id: `area-mail-move:${identity}`,
    confirmedAt: input.confirmedAt,
    confirmedBy: input.confirmedBy,
    prompt: `Move this mail thread from ${input.sourceAreaName} to ${input.destinationAreaName}.`,
    sourceRefId: input.threadId,
  };
}

export const AREA_MAIL_FILTERS = ['all', 'unread', 'needsReply', 'starred'] as const;
export type AreaMailFilter = (typeof AREA_MAIL_FILTERS)[number];
export const AREA_MAIL_SELECTION_LIMIT = 12;

export function uniqueAreaMailRows<T extends AreaMailListRow & { linkStatus: string }>(rows: T[]): T[] {
  const unique = new Map<string, T>();
  for (const row of rows) {
    const key = areaMailRowKey(row);
    const previous = unique.get(key);
    if (!previous || (previous.linkStatus !== 'verified' && row.linkStatus === 'verified')) {
      unique.set(key, row);
    }
  }
  return [...unique.values()];
}
