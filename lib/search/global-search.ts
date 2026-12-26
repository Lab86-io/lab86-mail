import { type ContentItem, sourceLink } from '../content/contract';
import { readFilePage } from '../files/library-client';
import { compareMailRelevance } from '../mail/search/ranking';
import { truncateText } from '../shared/text';
import type { PrimaryView } from '../shared/types';

export type SearchScope = 'all' | 'mail' | 'files' | 'calendar';
export const SEARCH_SCOPES: ReadonlyArray<{ id: SearchScope; label: string }> = [
  { id: 'all', label: 'Everything' },
  { id: 'mail', label: 'Mail' },
  { id: 'files', label: 'Files' },
  { id: 'calendar', label: 'Calendar' },
];
export interface CalendarSearchTarget {
  accountId: string;
  calendarId: string;
  eventId: string;
  startIso: string;
}
export type SearchTarget =
  | { kind: 'page'; view: PrimaryView }
  | { kind: 'settings' }
  | { kind: 'narrative'; id?: string }
  | { kind: 'mail'; account: string; threadId: string }
  | { kind: 'document'; documentId: string }
  | { kind: 'google'; connectionId: string; fileId: string; mimeType: string }
  | { kind: 'external'; url: string }
  | { kind: 'calendar'; event: CalendarSearchTarget };
export interface SearchResult {
  id: string;
  title: string;
  detail: string;
  target: SearchTarget;
  timestamp?: number;
  searchRelevance?: number;
  searchOrder?: 'recent' | 'relevance';
  searchRank?: number;
  contentSource?: string;
}
export interface SearchGroup {
  items: SearchResult[];
  warnings: string[];
}

export async function searchIndexedContent(
  query: string,
  semantic: boolean,
  signal?: AbortSignal,
  fetcher = fetch,
): Promise<SearchGroup> {
  const response = await fetcher(
    `/api/content?view=search&q=${encodeURIComponent(query)}&semantic=${semantic}`,
    { signal, cache: 'no-store' },
  );
  if (!response.ok) throw new Error('Indexed content could not be searched.');
  const data = await response.json();
  if (!Array.isArray(data.items)) throw new Error('Indexed content returned an incomplete response.');
  const items: SearchResult[] = data.items.flatMap((item: ContentItem) => {
    const url = sourceLink(item);
    if (!url || item.source === 'mail') return [];
    const target: SearchTarget =
      item.source === 'document'
        ? { kind: 'document', documentId: item.externalId }
        : { kind: 'external', url };
    return [
      {
        id: ['google_drive', 'onedrive'].includes(item.source)
          ? `cloud:${item.connectionId}:${item.externalId}`
          : item.source === 'document'
            ? `document:${item.externalId}`
            : `content:${item._id}`,
        contentSource: item.source,
        title: item.title,
        detail: `${item.source.replaceAll('_', ' ')}: ${truncateText(item.text, 200)}${item.partial ? ' (part of the file)' : ''}`,
        timestamp: item.modifiedAt,
        target,
      },
    ];
  });
  return {
    items,
    warnings: data.semanticUnavailable ? ['Search by meaning is unavailable; showing text matches.'] : [],
  };
}

export function mergeSearchItems(...lists: SearchResult[][]): SearchResult[] {
  const result = new Map<string, SearchResult>();
  for (const item of lists.flat()) {
    const key = item.target.kind === 'document' ? `document:${item.target.documentId}` : item.id;
    if (!result.has(key)) result.set(key, item);
  }
  return [...result.values()];
}
export function isIndexedFile(item: SearchResult) {
  return ['document', 'attachment', 'google_drive', 'onedrive'].includes(item.contentSource || '');
}

export const SEARCH_PAGES: SearchResult[] = [
  {
    id: 'page:narrative',
    title: 'Narrative',
    detail: 'Your history, ongoing threads and source evidence',
    target: { kind: 'narrative' },
  },
  {
    id: 'page:today',
    title: 'Home',
    detail: 'What needs you today, and your schedule',
    target: { kind: 'page', view: 'today' },
  },
  {
    id: 'page:agents',
    title: 'Agents',
    detail: 'Review decisions and track incoming mail',
    target: { kind: 'page', view: 'agents' },
  },
  {
    id: 'page:albatrosses',
    title: 'Albatrosses',
    detail: 'Work and plans',
    target: { kind: 'page', view: 'albatrosses' },
  },
  { id: 'page:mail', title: 'Inbox', detail: 'Your mail', target: { kind: 'page', view: 'mail' } },
  {
    id: 'page:chat',
    title: 'Ask',
    detail: 'Chat with Albatross beside your page',
    target: { kind: 'page', view: 'chat' },
  },
  {
    id: 'page:notifications',
    title: 'Notifications',
    detail: 'What needs you, and updates',
    target: { kind: 'page', view: 'notifications' },
  },
  {
    id: 'page:calendar',
    title: 'Calendar',
    detail: 'Events and schedule',
    target: { kind: 'page', view: 'calendar' },
  },
  {
    id: 'page:files',
    title: 'Files',
    detail: 'Documents and connected drives',
    target: { kind: 'page', view: 'files' },
  },
  {
    id: 'page:areas',
    title: 'Areas',
    detail: 'Briefs and area inboxes',
    target: { kind: 'page', view: 'areas' },
  },
  {
    id: 'page:activity',
    title: 'Activity',
    detail: 'Recent updates and history',
    target: { kind: 'page', view: 'activity' },
  },
  {
    id: 'page:settings',
    title: 'Settings',
    detail: 'Accounts, connections and preferences',
    target: { kind: 'settings' },
  },
];

export function matchesSearch(text: string, query: string) {
  const haystack = text.toLocaleLowerCase();
  return query
    .trim()
    .toLocaleLowerCase()
    .split(/\s+/)
    .every((word) => haystack.includes(word));
}

export function searchPages(query: string) {
  return SEARCH_PAGES.filter((page) => matchesSearch(`${page.title} ${page.detail}`, query));
}

/** Provider-returned links are still untrusted navigation input. */
export function safeSearchUrl(value: string | undefined) {
  if (!value) return null;
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

export type SearchTool = <T>(name: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<T>;

export async function searchMail(
  query: string,
  accounts: Array<{ accountId: string; email: string }>,
  tool: SearchTool,
  signal?: AbortSignal,
): Promise<SearchGroup> {
  if (!accounts.length) return { items: [], warnings: ['Connect a mailbox in Settings to search mail.'] };
  const results = await Promise.allSettled(
    accounts.map(async (account) => {
      const data = await tool<{
        items: Array<{
          _id: string;
          subject?: string;
          fromAddress?: string;
          snippet?: string;
          lastDate?: number;
          searchRank?: number;
          contentSource?: string;
          searchRelevance?: number;
          searchOrder?: 'recent' | 'relevance';
        }>;
      }>('search_threads', { account: account.accountId, query, max: 32 }, signal);
      return data.items.map(
        (item, index): SearchResult => ({
          id: `mail:${account.accountId}:${item._id}`,
          title: item.subject || '(no subject)',
          detail: [item.fromAddress, account.email, item.snippet].filter(Boolean).join(', '),
          target: { kind: 'mail', account: account.accountId, threadId: item._id },
          timestamp: item.lastDate,
          searchRank: item.searchRank ?? index,
          searchRelevance: item.searchRelevance,
          searchOrder: item.searchOrder,
        }),
      );
    }),
  );
  signal?.throwIfAborted();
  return {
    items: results
      .flatMap((result) => (result.status === 'fulfilled' ? result.value : []))
      .sort((a, b) => compareMailRelevance({ ...a, lastDate: a.timestamp }, { ...b, lastDate: b.timestamp }))
      .slice(0, 16),
    warnings: results.flatMap((result, index) =>
      result.status === 'rejected'
        ? [`Could not search ${accounts[index].email}. Try again or check its connection in Settings.`]
        : [],
    ),
  };
}

export interface SearchCalendarEvent extends CalendarSearchTarget {
  title: string;
  endIso: string;
  allDay?: boolean;
  location?: string;
}
export async function searchCalendar(
  query: string,
  tool: SearchTool,
  signal?: AbortSignal,
): Promise<SearchGroup> {
  const data = await tool<{ events: SearchCalendarEvent[] }>(
    'calendar_search_events',
    { query, limit: 12 },
    signal,
  );
  const events = data?.events;
  if (
    !Array.isArray(events) ||
    events.some(
      (event) =>
        !event ||
        ['accountId', 'calendarId', 'eventId', 'title', 'startIso', 'endIso'].some(
          (key) => typeof (event as any)[key] !== 'string',
        ) ||
        (event.location !== undefined && typeof event.location !== 'string'),
    )
  )
    throw new Error('Calendar search returned an incomplete response. Please try again.');
  return {
    items: events.map((event) => ({
      id: `calendar:${event.accountId}:${event.calendarId}:${event.eventId}`,
      title: event.title || '(untitled event)',
      detail: event.location || 'Calendar event',
      timestamp: Date.parse(event.startIso),
      target: { kind: 'calendar', event },
    })),
    warnings: [],
  };
}

export interface SearchCloudFile {
  id: string;
  name: string;
  provider: string;
  connectionId?: string;
  mimeType?: string;
  webUrl?: string;
  isFolder: boolean;
}
export function cloudFileResult(file: SearchCloudFile): SearchResult | null {
  // Folders open in their provider. Files without an openable destination must
  // not become dead keyboard targets.
  const googleNative =
    !file.isFolder &&
    file.provider === 'google_drive' &&
    file.connectionId &&
    [
      'application/vnd.google-apps.document',
      'application/vnd.google-apps.spreadsheet',
      'application/vnd.google-apps.presentation',
    ].includes(file.mimeType || '');
  const url = safeSearchUrl(file.webUrl);
  if (!googleNative && !url) return null;
  return {
    id: `cloud:${file.connectionId || file.provider}:${file.id}`,
    title: file.name,
    detail: `${file.provider === 'google_drive' ? 'Google Drive' : 'OneDrive'}${file.isFolder ? ' folder' : ''}`,
    target: googleNative
      ? { kind: 'google', connectionId: file.connectionId!, fileId: file.id, mimeType: file.mimeType! }
      : { kind: 'external', url: url! },
  };
}
export async function searchCloudFiles(
  query: string,
  tool: SearchTool,
  signal?: AbortSignal,
): Promise<SearchGroup> {
  const data = await tool<{ files: SearchCloudFile[]; errors?: unknown[]; hasMore?: boolean }>(
    'cloud_file_search',
    { query, limit: 12 },
    signal,
  );
  if (
    !Array.isArray(data?.files) ||
    data.files.some(
      (file) =>
        !file ||
        ['id', 'name', 'provider'].some((key) => typeof (file as any)[key] !== 'string') ||
        typeof file.isFolder !== 'boolean' ||
        ['connectionId', 'mimeType', 'webUrl'].some(
          (key) => (file as any)[key] !== undefined && typeof (file as any)[key] !== 'string',
        ),
    )
  )
    throw new Error('File search returned an incomplete response. Please try again.');
  return {
    items: data.files.map(cloudFileResult).filter((item): item is SearchResult => item !== null),
    warnings: [
      ...(data.errors?.length
        ? ['Some connected drives could not be searched. Check their connections in Files.']
        : []),
      ...(data.hasMore
        ? ['More matches are available. Refine your search or browse the drive in Files.']
        : []),
    ],
  };
}

export function localFileResults(
  query: string,
  documents: Array<{ documentId: string; title: string; kind: string }>,
  uploads: Array<{ id: string; name: string; url?: string }>,
): SearchResult[] {
  return [
    ...documents
      .filter((doc) => matchesSearch(doc.title, query))
      .map(
        (doc): SearchResult => ({
          id: `document:${doc.documentId}`,
          title: doc.title,
          detail: `Albatross ${doc.kind}`,
          target: { kind: 'document', documentId: doc.documentId },
        }),
      ),
    ...uploads
      .filter((file) => matchesSearch(file.name, query) && safeSearchUrl(file.url))
      .map(
        (file): SearchResult => ({
          id: `upload:${file.id}`,
          title: file.name,
          detail: 'Uploaded file',
          target: { kind: 'external', url: safeSearchUrl(file.url)! },
        }),
      ),
  ].slice(0, 12);
}

/** Bounded metadata retrieval, with an explicit notice when a large library remains. */
export async function searchFileLibrary(
  query: string,
  signal?: AbortSignal,
  read = readFilePage,
): Promise<SearchGroup> {
  const results = await Promise.allSettled(
    ['documents', 'uploads'].map(async (kind) => {
      let cursor: string | null | undefined;
      const items: SearchResult[] = [];
      for (let page = 0; page < 4; page += 1) {
        signal?.throwIfAborted();
        const params = new URLSearchParams({ kind, search: query });
        if (cursor) params.set('cursor', cursor);
        const data = await read(`/api/files/library?${params}`, signal);
        for (const file of data.items) {
          const documentId = (file as { documentId?: string }).documentId;
          const url = safeSearchUrl(file.webUrl);
          if (!documentId && !url) continue;
          items.push({
            id: `${kind}:${file.id}`,
            title: file.name,
            detail: documentId ? 'Albatross document' : 'Uploaded file',
            target: documentId ? { kind: 'document', documentId } : { kind: 'external', url: url! },
            timestamp: file.modifiedAt,
          });
        }
        cursor = data.nextCursor;
        if (!cursor || items.length >= 12) break;
      }
      return { items, hasMore: Boolean(cursor) };
    }),
  );
  signal?.throwIfAborted();
  const items = [
    ...new Map(
      results
        .flatMap((result) => (result.status === 'fulfilled' ? result.value.items : []))
        .map((item) => [item.id, item]),
    ).values(),
  ];
  return {
    items: items.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0)).slice(0, 12),
    warnings: [
      ...(results.some((result) => result.status === 'rejected')
        ? ['Some library files could not be searched. Retry or open Files.']
        : []),
      ...(items.length > 12 || results.some((result) => result.status === 'fulfilled' && result.value.hasMore)
        ? ['Showing a limited set of library matches. Open Files to continue through older files.']
        : []),
    ],
  };
}

export function searchFilePath(target: Extract<SearchTarget, { kind: 'document' | 'google' }>) {
  const params = new URLSearchParams({ view: 'files' });
  if (target.kind === 'document') params.set('document', target.documentId);
  else {
    params.set('provider', 'google_drive');
    params.set('connection', target.connectionId);
    params.set('file', target.fileId);
    params.set('mime', target.mimeType);
  }
  return `/?${params}`;
}
/** Retry every contributing source even if one query rejects immediately. */
export async function retrySearchQueries(queries: Array<{ refetch: () => unknown }>) {
  return Promise.allSettled(queries.map((query) => Promise.resolve().then(() => query.refetch())));
}
