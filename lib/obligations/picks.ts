// The rows of Home when the items carry a recommendation
// (docs/recommendations.md). Pure: the server already chose the place, the
// order, and the items of one matter, so this file only reads them.

import type { ObligationView } from './contract';
import type { NeedsYouEntry, NeedsYouExtraLike, NeedsYouGroup } from './groups';

export interface PickedRow<T extends NeedsYouExtraLike = NeedsYouExtraLike> {
  entry: NeedsYouEntry<T>;
  /** The other items about the same matter. Done closes them with the row. */
  others: ObligationView[];
  /** Due now or today, or late. */
  urgent: boolean;
}

export interface PickedRows<T extends NeedsYouExtraLike = NeedsYouExtraLike> {
  rows: PickedRow<T>[];
  /** Open matters that stay on the full page. */
  rest: number;
}

/**
 * The picks of Home, or null when no open item has a recommendation (an
 * older server): the caller then keeps its own order.
 *
 * What is due leads. A question from an Albatross follows what is due today,
 * and then the rest of the picks follow in their rank.
 */
export function pickedRows<T extends NeedsYouExtraLike>(
  groups: readonly NeedsYouGroup<T>[],
): PickedRows<T> | null {
  const urgentIds = new Set<string>();
  const extras: NeedsYouEntry<T>[] = [];
  const open: Array<Extract<NeedsYouEntry<T>, { type: 'obligation' }>> = [];
  for (const group of groups) {
    if (group.id === 'closed_today') continue;
    for (const entry of group.entries) {
      if (group.id === 'now' || group.id === 'today') urgentIds.add(entry.id);
      if (entry.type === 'obligation') open.push(entry);
      else if (group.id !== 'waiting') extras.push(entry);
    }
  }
  if (!open.some((entry) => entry.obligation.recommendation)) return null;
  const byId = new Map(open.map((entry) => [entry.id, entry.obligation]));
  const joined = new Set(open.flatMap(({ obligation }) => obligation.recommendation?.related ?? []));
  const rankOf = (obligation: ObligationView) => obligation.recommendation?.rank ?? Number.MAX_SAFE_INTEGER;
  // An item without a recommendation is newer than the last one of the server: it shows.
  const picks = open
    .filter(
      ({ id, obligation }) =>
        !joined.has(id) && (obligation.recommendation ? obligation.recommendation.place === 'home' : true),
    )
    .sort((a, b) => rankOf(a.obligation) - rankOf(b.obligation));
  // A new time-sensitive notice is in Now also when its words say "by Friday". That
  // date gives its place here. A limit of today is still due today.
  const tomorrowAt = groups[0]?.tomorrowAt ?? 0;
  const isUrgent = ({ id, pushLevel, kind, recommendation }: ObligationView) =>
    urgentIds.has(id) &&
    !(
      kind === 'change' &&
      pushLevel === 'time_sensitive' &&
      recommendation?.due &&
      recommendation.due.at > tomorrowAt
    );
  const rows = picks.map((entry): PickedRow<T> => {
    // An answer to an invitation does not prepare the meeting: that item gets its own row after the answer.
    const others = (entry.obligation.recommendation?.related ?? [])
      .flatMap((id) => byId.get(id) ?? [])
      .filter((other) => entry.obligation.kind !== 'rsvp' || other.kind === 'rsvp');
    return {
      entry,
      others,
      // The due time of the lead is the earliest one of its matter.
      urgent: isUrgent(entry.obligation) || (!entry.obligation.recommendation?.due && others.some(isUrgent)),
    };
  });
  const lastUrgent = rows.reduce((last, row, index) => (row.urgent ? index : last), -1);
  // The page puts the urgent rows first. The rank has that order already, so a
  // row above an urgent one keeps its place.
  for (const row of rows.slice(0, lastUrgent)) row.urgent = true;
  const mine = extras.map((entry): PickedRow<T> => ({ entry, others: [], urgent: urgentIds.has(entry.id) }));
  rows.splice(lastUrgent + 1, 0, ...mine);
  return {
    rows,
    rest: open.filter(({ id, obligation }) => !joined.has(id) && obligation.recommendation?.place === 'list')
      .length,
  };
}
