import type { InfiniteData, QueryClient } from '@tanstack/react-query';
import { editSeen, readLastSeen } from '@/lib/shell/last-seen';

// An archive or a trash takes its rows off the screen before the server
// answers. The rows are in two places: the search pages, and the last-seen copy
// that stands in until the live answer comes. When a move fails, a new read can
// fail for the same reason, so the rows go back by hand.

interface Page<T> {
  items?: T[];
}

/** The last-seen copies that are short only because rows left here. A live answer is another array. */
const shortened = new WeakSet<object>();

/**
 * Takes the rows of `keys` out of the lists. The answer puts the rows that did
 * not move back. A list that got new data in between keeps that data.
 */
export function takeRowsOut<T>({
  client,
  keys,
  rowKey,
  seen,
}: {
  client: QueryClient;
  keys: readonly string[];
  rowKey: (row: T) => string;
  /** The last-seen copy, only while it is what the list shows. */
  seen?: { key: string; rows: T[]; toDisk?: (rows: T[]) => T[] | null };
}): (failed: readonly string[]) => void {
  const leaving = new Set(keys);
  if (seen) {
    const rest = seen.rows.filter((row) => !leaving.has(rowKey(row)));
    shortened.add(rest);
    editSeen(seen.key, rest, seen.toDisk);
  }
  const taken: Array<{ queryKey: readonly unknown[]; page: number; row: T }> = [];
  for (const [queryKey, data] of client.getQueriesData<InfiniteData<Page<T>>>({ queryKey: ['search'] })) {
    if (!data?.pages) continue;
    data.pages.forEach((page, index) => {
      for (const row of page.items ?? [])
        if (leaving.has(rowKey(row))) taken.push({ queryKey, page: index, row });
    });
    client.setQueryData<InfiniteData<Page<T>>>(queryKey, {
      ...data,
      pages: data.pages.map((page) => ({
        ...page,
        items: (page.items ?? []).filter((row) => !leaving.has(rowKey(row))),
      })),
    });
  }

  return (failed) => {
    const back = new Set(failed);
    const kept = seen && readLastSeen<T[]>(seen.key);
    if (seen && kept && shortened.has(kept)) {
      const here = new Set(kept.map(rowKey));
      const full = [...kept, ...seen.rows.filter((row) => back.has(rowKey(row)) && !here.has(rowKey(row)))];
      shortened.add(full);
      editSeen(seen.key, full, seen.toDisk);
    }
    for (const { queryKey, page, row } of taken) {
      const key = rowKey(row);
      if (!back.has(key)) continue;
      client.setQueryData<InfiniteData<Page<T>>>(queryKey, (now) => {
        if (!now?.pages.length || now.pages.some((one) => one.items?.some((item) => rowKey(item) === key)))
          return now;
        // The list sorts its rows, so the place inside the page does not matter.
        const at = Math.min(page, now.pages.length - 1);
        return {
          ...now,
          pages: now.pages.map((one, index) =>
            index === at ? { ...one, items: [...(one.items ?? []), row] } : one,
          ),
        };
      });
    }
  };
}
